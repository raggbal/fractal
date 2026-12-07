// canvas — キャンバス（.canvas）の webview 本体（spec 20261201-1713-canvas）
//
// 依存: window.CanvasModel（src/shared/canvas-model.js — item / edge の正典）、
//       window.CanvasRender（canvas-render.js）、window.NOTES_COLOR_PALETTE（任意）。
//
// 使い方: FractalCanvas.init({ container, host, content, messages, imageBaseUri, initialView, newCanvasDefaults })
//   host（hostBridge）に期待するメソッド・受け取るメッセージは README 相当として下の HOST BRIDGE を参照。
//
// ── HOST BRIDGE（webview → host）──
//   host.saveCanvas(jsonText, baseHash)               編集のたび（debounce 300ms）。readOnly では呼ばない。
//                                                     baseHash = 元にした中身（最後に読んだ / 送った中身）の CanvasModel.hashText。
//                                                     host はこれと今の中身が違えば書かずに読み直させる（楽観ロック — 外の変更を消さない）
//   host.resolveCanvasLinks(urls[])                   リンクカードのタイトル・冒頭を引く
//   host.openLink(url)                                ダブルクリック（既存 openLink — {type:'openLink', href}）。fractal:// だけ（D2）
//   host.openLinkInNewTab(url)                        Cmd/Ctrl+クリック（無ければ openLink）。fractal:// だけ
//   host.saveCanvasImage(requestId, dataUrl, fileName, opts?) 画像の貼り付け・D&D・ツールバー。opts.asFile = 画像でないファイル
//                                                     （round2 D1: host が note の files/ へ写してファイルのカードの src を返す）
//   host.resolveCanvasPastePaths(requestId, paths[])  貼った / 落としたファイルパスを In-App リンク・画像・ファイルへ（D8・round2 D1）
//   host.openCanvasFile(src)                          ファイルのカードのダブルクリック（round2 D3 — host が files/ の中か確かめて開く）
//   host.resolveCanvasFiles(srcs[])                   ファイルのカードの実体があるか（無ければ「見つかりません」）
//   host.requestCanvasLinkCandidates(requestId)       「リンクを置く」のポップアップの候補（round2 D5 — 絞る・置くのは canvas）
//   host.setCanvasViewState(view)                     表示位置（任意。ファイルには入れない — D1）
//   host.onMessage(handler)                           host → webview の受け口
// ── host → webview（handler に渡る msg.type）──
//   'updateData'               { content }                   外の変更（自分が送った内容と同じなら無視）
//   'canvasLinksResolved'      { results:[{url,title,excerpt,kind,missing}] }
//   'canvasRefreshLinks'       {}                            リンク先が変わったかもしれない → 引き直す（ファイルのカードの実体も）
//   'canvasImageSaved'         { requestId, src } | { requestId, error }（asFile のときは { requestId, asFile, src, name, size }）
//   'canvasPastePathsResolved' { requestId, results:[{ path, link|null, imageSrc?, imageError?, fileSrc?, fileName?, fileSize?, fileError? }] }
//                              link = md・.out の In-App リンク / imageSrc = 画像のファイルを images/ へ写した先（item.src）/
//                              fileSrc = 画像でないファイルを files/ へ写した先（ファイルのカード — round2 D1）/
//                              imageError・fileError = 写せなかった（その行は置かずに知らせる）/ どれも無い = 文字の付箋
//   'canvasFilesResolved'      { results:[{ src, missing, size? }] }  ファイルのカードの実体（resolveCanvasFiles の返事）
//   'canvasInsertLinks'        { urls[], clientX?, clientY? }  ツリーの D&D・右クリック「リンクを置く」・ツリーのコピーの貼り付け（round2 D11）
//   'canvasImageBaseUri'       { uri }
//   'canvasUndo' / 'canvasRedo' {}                            host の undo / redo（VS Code の Edit メニュー等）→ canvas の undo / redo
//   'canvasLinkCandidates'     { requestId, candidates:[{ url, title, kind, sub, context }] }  「リンクを置く」の候補（round2 D5。
//                              sub = .out の page・md のサブページ —「サブページも含める」を外すと出さない）
//
// 右クリック（round2 D4 / D5）: 線の上 = 線のメニュー（矢印・向き・線の種類・太さ・色・ラベル・削除）、ほか = 「リンクを置く…」。
// キー（round2 D7）: 矢印 = 10px（Shift 50px — 押し続けは 1 回の undo）/ Cmd+矢印（Windows・Linux は Ctrl）= その向きに足す候補
//   （Cmd を押したまま 2 つの矢印 = 斜め）/ Option+矢印 = その向きのいちばん近い item / Tab・Shift+Tab = 次・前の item /
//   Enter = 文字を書く / Esc = 書くのをやめて選んだまま。ポップアップ・メニューが出ている間のキーはそれだけが受ける。
// キー: canvas が処理したショートカット（undo / redo / 全選択 / ズーム / 削除・矢印）は外へ流さない（stopPropagation）。
//   VS Code の webview は keydown を workbench に転送し、custom editor の 'undo' が TextDocument を戻す（二重の undo）。
//   Notes では document の受け口（md editor の global shortcut 等）が隠れた面に効くのを防ぐ。
// つなぐハンドル（round2 D12 / D13）: 選んだ 1 つの item の上下左右に 4 つ。ドラッグ = item の上で離すとつなぐ・何も無い所で離すと
//   候補。クリックだけ = その向きに足す候補を青丸の横に出す（選ぶと Cmd+矢印と同じ置き方 — openDirectionMenu / placeInDirection）。
// 浮くパネル（round2 D14）: 選んだものの上（上に余地が無ければ下）に、選んだものでできる操作だけを並べる（updateFloatPanel）。
//   操作はヘッダーの toolbar・線のメニューと同じ関数。押しても focus は canvas のまま（続けて Delete・Cmd+Z・矢印が効く）。

(function () {
    'use strict';

    var M = window.CanvasModel;
    var R = window.CanvasRender;

    var MIN_SCALE = 0.1;
    var MAX_SCALE = 4;
    var SAVE_DEBOUNCE_MS = 300;
    var UNDO_LIMIT = 200;
    var DRAG_THRESHOLD = 3;
    var MAX_IMAGE_BYTES = 20 * 1024 * 1024;
    /** ファイルのカードの実体 1 つの上限（round2 D9: ツリーの添付の取り込みと同じ 50MB — notes-file-panel.js の MAX_ATTACH_BYTES・host の CANVAS_MAX_FILE_BYTES） */
    var MAX_FILE_BYTES = 50 * 1024 * 1024;
    var CLIP_MARKER = 'fractal-canvas-clip:';
    var IMAGE_MAX_SIDE = 480;
    /** cut / paste のイベントが来ないとき（system clipboard を使えない環境）に中のクリップボードで続けるまでの時間 */
    var CLIPBOARD_FALLBACK_MS = 120;
    /**
     * fallback で貼った後に遅れて来た paste を、その Cmd+V の往復の返事とみなす時間（VS Code の往復が fallback より遅いとき）。
     * 同じ中身なら捨て（二重に貼らない）、別の中身（画像・別の文字）なら fallback の貼り付けを取り消してその中身を貼る（onPaste）
     */
    var LATE_PASTE_WINDOW_MS = 2000;
    /** 画像のファイルのパスを写した画像の元の大きさを読むのを待つ上限（過ぎたら既定の大きさで置く） */
    var IMAGE_MEASURE_TIMEOUT_MS = 3000;
    var IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || '');
    /** 編集中（付箋・ラベル）に Cmd / Ctrl と組み合わせても編集欄が持つキー（文字の undo・コピー・カーソル移動） */
    var EDIT_OWNED_MOD_KEYS = { z: 1, y: 1, a: 1, c: 1, v: 1, x: 1, arrowleft: 1, arrowright: 1, arrowup: 1, arrowdown: 1, backspace: 1, delete: 1, home: 1, end: 1 };
    /** 矢印キーの向き（round2 D7） */
    var ARROW_DIRS = { ArrowLeft: { dx: -1, dy: 0 }, ArrowRight: { dx: 1, dy: 0 }, ArrowUp: { dx: 0, dy: -1 }, ArrowDown: { dx: 0, dy: 1 } };
    /** 矢印キーで動かす幅（round2 D7: 10px・Shift で 50px） */
    var KEY_STEP = 10;
    var KEY_STEP_SHIFT = 50;
    /** Cmd+矢印で足すものと元の item の間（round2 D8。重なればさらに先へ） */
    var PLACE_GAP = 60;
    /** Cmd を押したまま 2 つ目の矢印をこの時間のうちに押すと斜め（round2 D7） */
    var DIAGONAL_MS = 150;
    /**
     * macOS で押したままの矢印とみなす、最後の押し続けの repeat からの時間。macOS は Cmd を押している間に離したキーの keyup が
     * 来ないので、keyup の有無では「押したまま」を決められない — 押し続けていれば repeat がこれより短い間隔で来る（キーのリピートの
     * 速さ 15〜180ms）。離した後の最初の keydown だけ（repeat の前）は押したままとみなさない（間を空けて押した 2 つ目は向きを変えるだけ）
     */
    var ARROW_REPEAT_GAP_MS = 200;
    /** 「リンクを置く」のポップアップに一度に描く行の数（候補が数千件でも描くのを待たせない。残りは検索で絞る — round2 D5） */
    var LINK_PICKER_MAX_ROWS = 200;
    /** 受け取る候補の上限（host の CANVAS_MAX_LINK_CANDIDATES と同じ） */
    var LINK_CANDIDATES_MAX = 5000;
    /** つなぐハンドルの辺（CanvasRender.CONNECT_SIDES）→ クリックで足す向き（round2 D13 — Cmd+矢印の向きと同じ形） */
    var HANDLE_DIRS = { top: { dx: 0, dy: -1 }, right: { dx: 1, dy: 0 }, bottom: { dx: 0, dy: 1 }, left: { dx: -1, dy: 0 } };

    // 浮くパネル（round2 D14）
    /**
     * 種類ごとにパネルに出す操作（spec D14 の一覧）。知らない種類（新しい版が足したもの）は重なり順と削除だけ
     * （round2 D2: 中身は変えない）。複数を選んだら、選んだもの全部にできる操作だけ（floatPanelOpIds）
     */
    var FLOAT_OPS_BY_KIND = {
        sticky: ['color', 'front', 'back', 'delete'],
        shape: ['shape-rect', 'shape-ellipse', 'shape-diamond', 'color', 'front', 'back', 'delete'],
        text: ['front', 'back', 'delete'],
        image: ['front', 'back', 'delete'],
        frame: ['rename', 'delete'],
        link: ['open', 'open-tab', 'delete'],
        file: ['open', 'delete'],
        unknown: ['front', 'back', 'delete'],
        edge: ['edge-start-arrow', 'edge-end-arrow', 'edge-reverse', 'edge-style', 'edge-width', 'edge-color', 'edge-label', 'delete']
    };
    /** パネルの並び（群の間に区切り）。選んだものでできる操作だけをこの順に出す */
    var FLOAT_GROUPS = [
        ['shape-rect', 'shape-ellipse', 'shape-diamond'],
        ['color'],
        ['edge-start-arrow', 'edge-end-arrow', 'edge-reverse'],
        ['edge-style', 'edge-width', 'edge-color'],
        ['edge-label'],
        ['rename'],
        ['open', 'open-tab'],
        ['front', 'back'],
        ['delete']
    ];
    /** 1 つだけを選んでいるときの操作（名前・開く・ラベルは 1 つのもの — 複数を選んだら出さない） */
    var FLOAT_SINGLE_OPS = { rename: 1, open: 1, 'open-tab': 1, 'edge-label': 1 };
    /** 中身を変えない操作（読み取り専用の canvas でも出す — リンクカード・ファイルのカードを開く） */
    var FLOAT_READONLY_OPS = { open: 1, 'open-tab': 1 };
    /** 押すと選択肢（色・線の種類・太さ・線の色）を出すボタン */
    var FLOAT_POPOVERS = { color: 1, 'edge-style': 1, 'edge-width': 1, 'edge-color': 1 };
    /** 選んだものとパネルの間（画面の px）。1 つの item を選んでいる = 上下の青丸（枠から 16px 外・半径 7px）を隠さない間 */
    var FLOAT_PANEL_GAP_HANDLES = 30;
    var FLOAT_PANEL_GAP = 10;
    /** パネルと viewport の縁の間（画面の px） */
    var FLOAT_PANEL_MARGIN = 8;
    /** 矢印のラベル（線の真ん中の 6px 上に 12px の文字）の上端の、線の真ん中からの高さ（world px） */
    var EDGE_LABEL_RISE = 20;

    var S = null; // 状態（init で作る）

    function msg(key, fallback) {
        return (S && S.messages && S.messages[key]) || fallback;
    }

    function el(tag, cls, attrs) {
        var e = document.createElement(tag);
        if (cls) { e.className = cls; }
        if (attrs) { for (var k in attrs) { e.setAttribute(k, attrs[k]); } }
        return e;
    }

    /**
     * icon（Lucide の outline と同じ描き方: 24 の枠・線 2・丸い端。線の太さは CSS で 1.75 — docs/design/modern-2026.md §5.5）。
     * [tag, attrs] の並び。canvas-icon-fill は「選んだもの」を薄く塗る（重なり順の icon で、動くのがどちらの四角かを示す）
     */
    var ICONS = {
        // 重なり順: 2 枚の四角。塗った方（= 選んだもの）が手前 / 奥（⤒ ⤓ の上下の矢印は「上へ・下へ」に見えるので使わない）
        front: [
            ['path', { d: 'M10 14H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v5' }],
            ['rect', { x: '10', y: '10', width: '11', height: '11', rx: '2', 'class': 'canvas-icon-fill' }]
        ],
        back: [
            ['path', { d: 'M10 14H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v5h-2a2 2 0 0 0-2 2z', 'class': 'canvas-icon-fill canvas-icon-nostroke' }],
            ['path', { d: 'M10 14H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v5' }],
            ['rect', { x: '10', y: '10', width: '11', height: '11', rx: '2' }]
        ],
        // 矢印の端: 始点（左）/ 終点（右）の矢じり・向きを反対に（Lucide arrow-left-right）
        startArrow: [['path', { d: 'M4 12h16' }], ['path', { d: 'M9 7l-5 5 5 5' }]],
        endArrow: [['path', { d: 'M4 12h16' }], ['path', { d: 'M15 7l5 5-5 5' }]],
        reverse: [['path', { d: 'M8 3 4 7l4 4' }], ['path', { d: 'M4 7h16' }], ['path', { d: 'm16 21 4-4-4-4' }], ['path', { d: 'M20 17H4' }]],
        // つなぐ先の候補（Lucide sticky-note / type / square / circle / diamond）
        sticky: [['path', { d: 'M15.5 3H5a2 2 0 0 0-2 2v14c0 1.1.9 2 2 2h14a2 2 0 0 0 2-2V8.5L15.5 3Z' }], ['path', { d: 'M15 3v4a2 2 0 0 0 2 2h4' }]],
        text: [['path', { d: 'M4 7V4h16v3' }], ['path', { d: 'M9 20h6' }], ['path', { d: 'M12 4v16' }]],
        rect: [['rect', { x: '3', y: '3', width: '18', height: '18', rx: '2' }]],
        ellipse: [['circle', { cx: '12', cy: '12', r: '10' }]],
        diamond: [['path', { d: 'M2.7 10.3a2.41 2.41 0 0 0 0 3.41l7.59 7.59a2.41 2.41 0 0 0 3.41 0l7.59-7.59a2.41 2.41 0 0 0 0-3.41l-7.59-7.59a2.41 2.41 0 0 0-3.41 0Z' }]],
        // round2 D6: つなぐ先の「リンクを置く」「画像」「ファイル」（Lucide link / image / paperclip）
        link: [['path', { d: 'M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71' }], ['path', { d: 'M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71' }]],
        image: [['rect', { x: '3', y: '3', width: '18', height: '18', rx: '2' }], ['circle', { cx: '9', cy: '9', r: '2' }], ['path', { d: 'm21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21' }]],
        file: [['path', { d: 'm21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48' }]],
        // round2 D4: 線の種類（実線・破線・点線の 3 本）・ラベル・削除
        lineStyle: [['path', { d: 'M3 6h18' }], ['path', { d: 'M3 12h4' }], ['path', { d: 'M10 12h4' }], ['path', { d: 'M17 12h4' }],
            ['path', { d: 'M3 18h.01' }], ['path', { d: 'M8 18h.01' }], ['path', { d: 'M13 18h.01' }], ['path', { d: 'M18 18h.01' }]],
        label: [['path', { d: 'M12 20h9' }], ['path', { d: 'M16.38 3.62a1 1 0 0 1 3 3L7.37 18.64a2 2 0 0 1-.86.5l-2.87.84a.5.5 0 0 1-.62-.62l.84-2.87a2 2 0 0 1 .5-.86Z' }]],
        trash: [['path', { d: 'M3 6h18' }], ['path', { d: 'M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6' }], ['path', { d: 'M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2' }]],
        // round2 D14: 浮くパネルの線の太さ（細い → 太い の 3 本 — 線ごとの太さが CSS の 1.75 より強い）・開く（Lucide arrow-up-right）・
        // 新しいタブで開く（Lucide app-window）
        lineWidth: [['path', { d: 'M3 5h18', 'stroke-width': '1' }], ['path', { d: 'M3 12h18', 'stroke-width': '2' }], ['path', { d: 'M3 19h18', 'stroke-width': '3.5' }]],
        open: [['path', { d: 'M7 7h10v10' }], ['path', { d: 'M7 17 17 7' }]],
        openTab: [['rect', { x: '2', y: '4', width: '20', height: '16', rx: '2' }], ['path', { d: 'M10 4v4' }], ['path', { d: 'M2 8h20' }], ['path', { d: 'M6 4v4' }]]
    };

    function iconEl(name) {
        var svg = R.svgEl('svg', {
            'class': 'canvas-icon canvas-icon--' + name, viewBox: '0 0 24 24', width: '16', height: '16', fill: 'none',
            stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
            'aria-hidden': 'true', focusable: 'false'
        });
        (ICONS[name] || []).forEach(function (p) { svg.appendChild(R.svgEl(p[0], p[1])); });
        return svg;
    }

    // ── DOM の組み立て ──

    function buildDom(container) {
        container.classList.add('canvas-root');
        container.setAttribute('tabindex', '0');
        while (container.firstChild) { container.removeChild(container.firstChild); }

        var toolbar = el('div', 'canvas-toolbar', { role: 'toolbar' });
        function btn(action, label, title, extra) {
            var b = el('button', 'canvas-tool-btn', { type: 'button', 'data-canvas-action': action, title: title });
            if (extra) { for (var k in extra) { b.setAttribute(k, extra[k]); } }
            b.textContent = label;
            toolbar.appendChild(b);
            return b;
        }
        /** icon のボタン（名前は title と aria-label — 文字の glyph が無いので読み上げにも名前を渡す） */
        function iconBtn(action, iconName, title, extra) {
            var b = btn(action, '', title, extra);
            b.classList.add('canvas-tool-btn--icon');
            b.setAttribute('aria-label', title);
            b.appendChild(iconEl(iconName));
            return b;
        }
        function sep() { toolbar.appendChild(el('span', 'canvas-tool-sep')); }
        btn('add-sticky', '▢', msg('canvasAddSticky', 'Sticky note'), { 'data-edit': '1' });
        btn('add-text', 'T', msg('canvasAddText', 'Text'), { 'data-edit': '1' });
        btn('add-shape', '□', msg('canvasAddRect', 'Rectangle'), { 'data-shape': 'rect', 'data-edit': '1' });
        btn('add-shape', '○', msg('canvasAddEllipse', 'Ellipse'), { 'data-shape': 'ellipse', 'data-edit': '1' });
        btn('add-shape', '◇', msg('canvasAddDiamond', 'Diamond'), { 'data-shape': 'diamond', 'data-edit': '1' });
        btn('add-frame', '⬚', msg('canvasAddFrame', 'Frame'), { 'data-edit': '1' });
        btn('add-image', '🖼', msg('canvasAddImage', 'Image'), { 'data-edit': '1' });
        btn('add-file', '📎', msg('canvasAddFile', 'File'), { 'data-edit': '1' });
        sep();
        var colorBtn = btn('color', '●', msg('canvasColor', 'Color'), { 'data-edit': '1' });
        // 選んだ item の重なり順（選んでいない・もう一番手前 / 奥なら押せない — updateToolbar）
        iconBtn('front', 'front', msg('canvasBringToFront', 'Bring to front'), { 'data-edit': '1' });
        iconBtn('back', 'back', msg('canvasSendToBack', 'Send to back'), { 'data-edit': '1' });
        btn('delete', '✕', msg('canvasDelete', 'Delete'), { 'data-edit': '1' });
        sep();
        // 選んだ矢印の始点・終点の矢じり（押した状態 = aria-pressed）と向き（矢印を選んでいないと押せない）
        iconBtn('edge-start-arrow', 'startArrow', msg('canvasEdgeStartArrow', 'Arrowhead at start'), { 'data-edit': '1', 'aria-pressed': 'false' });
        iconBtn('edge-end-arrow', 'endArrow', msg('canvasEdgeEndArrow', 'Arrowhead at end'), { 'data-edit': '1', 'aria-pressed': 'false' });
        iconBtn('edge-reverse', 'reverse', msg('canvasEdgeReverse', 'Reverse direction'), { 'data-edit': '1' });
        // round2 D4: 選んだ矢印の線の種類・太さ（押すと選択肢 — 矢印を選んでいないと押せない）
        iconBtn('edge-style', 'lineStyle', msg('canvasEdgeLineStyle', 'Line style'), { 'data-edit': '1', 'aria-haspopup': 'true', 'aria-expanded': 'false' });
        sep();
        btn('undo', '↶', msg('canvasUndo', 'Undo'), { 'data-edit': '1' });
        btn('redo', '↷', msg('canvasRedo', 'Redo'), { 'data-edit': '1' });
        sep();
        btn('zoom-out', '−', msg('canvasZoomOut', 'Zoom out'));
        var zoomLabel = btn('zoom-reset', '100%', msg('canvasZoomReset', 'Reset zoom'));
        zoomLabel.classList.add('canvas-zoom-label');
        btn('zoom-in', '+', msg('canvasZoomIn', 'Zoom in'));
        btn('fit', '⤢', msg('canvasFit', 'Fit to screen'));

        var palettePop = el('div', 'canvas-color-popover');
        palettePop.hidden = true;
        R.palette().forEach(function (p) {
            var sw = el('button', 'canvas-color-swatch', { type: 'button', 'data-color': p.name, title: p.name });
            sw.style.background = p.hex;
            palettePop.appendChild(sw);
        });
        toolbar.appendChild(palettePop);

        // round2 D4: 線の種類・太さの選択肢（ツールバーの「線の種類」— 右クリックのメニューと同じ選択肢）
        var edgeStylePop = el('div', 'canvas-edge-style-popover', { role: 'group', 'aria-label': msg('canvasEdgeLineStyle', 'Line style') });
        edgeStylePop.hidden = true;
        edgeStrokeChoices().forEach(function (o) {
            var b = el('button', 'canvas-edge-style-option', {
                type: 'button', 'data-edge-key': o.key, 'data-edge-value': o.value, title: o.label, 'aria-label': o.label, 'aria-pressed': 'false'
            });
            b.appendChild(strokePreview(o.key, o.value));
            edgeStylePop.appendChild(b);
        });
        toolbar.appendChild(edgeStylePop);

        var fileInput = el('input', 'canvas-file-input', { type: 'file', accept: 'image/*', multiple: '' });
        fileInput.hidden = true;
        toolbar.appendChild(fileInput);
        // 「ファイル」ボタンの選択（round2 D1 — どんなファイルでも。画像は今までどおり画像の item、ほかはファイルのカード）
        var anyFileInput = el('input', 'canvas-any-file-input', { type: 'file', multiple: '' });
        anyFileInput.hidden = true;
        toolbar.appendChild(anyFileInput);

        var banner = el('div', 'canvas-banner');
        banner.hidden = true;
        var notice = el('div', 'canvas-notice');
        notice.hidden = true;

        var viewport = el('div', 'canvas-viewport');
        var world = el('div', 'canvas-world');
        var itemsLayer = el('div', 'canvas-items');
        var svg = R.svgEl('svg', { 'class': 'canvas-edges', width: '1', height: '1' });
        var defs = R.svgEl('defs');
        var marker = R.svgEl('marker', { id: 'canvas-arrow', viewBox: '0 0 10 10', refX: '9', refY: '5', markerWidth: '8', markerHeight: '8', orient: 'auto-start-reverse' });
        marker.appendChild(R.svgEl('path', { d: 'M0,0 L10,5 L0,10 z', 'class': 'canvas-arrow-head' }));
        defs.appendChild(marker);
        svg.appendChild(defs);
        var edgesGroup = R.svgEl('g', { 'class': 'canvas-edges-group' });
        svg.appendChild(edgesGroup);
        var tempLine = R.svgEl('path', { 'class': 'canvas-edge-temp', d: '' });
        svg.appendChild(tempLine);
        var overlay = el('div', 'canvas-overlay');
        world.appendChild(itemsLayer);
        world.appendChild(svg);
        world.appendChild(overlay);
        viewport.appendChild(world);
        var rubber = el('div', 'canvas-rubber');
        rubber.hidden = true;
        viewport.appendChild(rubber);

        var minimap = el('div', 'canvas-minimap');
        var miniCanvas = el('canvas', 'canvas-minimap-canvas', { width: '180', height: '120' });
        minimap.appendChild(miniCanvas);

        // round2 D14: 浮くパネル（選んだものでできる操作だけ — updateFloatPanel）。ヘッダーの toolbar の次に置く（Tab の順で
        // ヘッダーの toolbar の後）。中の選択肢（色・線の種類・太さ・線の色）はパネルの子（floatPop — 押しても focus を取らない範囲）
        var floatPanel = el('div', 'canvas-float-panel', {
            role: 'toolbar', 'aria-label': msg('canvasFloatPanelLabel', 'Selection actions'), 'aria-orientation': 'horizontal'
        });
        floatPanel.hidden = true;
        var floatPop = el('div', 'canvas-float-pop', { role: 'group' });
        floatPop.hidden = true;
        floatPanel.appendChild(floatPop);

        container.appendChild(toolbar);
        container.appendChild(floatPanel);
        container.appendChild(banner);
        container.appendChild(viewport);
        container.appendChild(minimap);
        container.appendChild(notice);

        return {
            root: container, toolbar: toolbar, colorBtn: colorBtn, palettePop: palettePop, fileInput: fileInput, anyFileInput: anyFileInput,
            edgeStylePop: edgeStylePop, zoomLabel: zoomLabel, banner: banner, notice: notice, viewport: viewport, world: world,
            itemsLayer: itemsLayer, svg: svg, edgesGroup: edgesGroup, tempLine: tempLine, overlay: overlay,
            rubber: rubber, minimap: minimap, miniCanvas: miniCanvas, floatPanel: floatPanel, floatPop: floatPop
        };
    }

    // ── 読み込み ──

    /** content（文字列 / オブジェクト）を読み、doc / readOnly / loadError を決める */
    function load(content) {
        var res;
        // 空のファイル・id の無い中身はファイル名（host が渡す newCanvasDefaults）を id にする（In-App リンクの canvasId と揃える）
        if (content !== null && typeof content === 'object') {
            res = M.fromObject(content, S.newCanvasDefaults);
        } else {
            res = M.parseCanvas(content, S.newCanvasDefaults);
        }
        S.loadError = res.ok ? (res.error || null) : (res.error || 'invalid-json');
        S.readOnly = !!res.readOnly;
        S.doc = res.canvas && Array.isArray(res.canvas.items) ? res.canvas : (res.canvas ? { version: res.canvas.version, items: [], edges: [] } : { version: M.CURRENT_VERSION, items: [], edges: [] });
        if (!Array.isArray(S.doc.edges)) { S.doc.edges = []; }
        // 外から渡された内容（＝ファイルの今の中身）。同じ内容は送らない（echo 防止）
        S.lastSentText = typeof content === 'string' ? content : null;
        if (!S.readOnly && S.lastSentText === null) { S.lastSentText = M.serializeCanvas(S.doc); }
        var keep = {};
        Object.keys(S.selected).forEach(function (id) { if (M.findItem(S.doc, id)) { keep[id] = true; } });
        S.selected = keep;
        S.selectedEdges = {};
        updateBanner();
    }

    function updateBanner() {
        var b = S.dom.banner;
        S.dom.root.classList.toggle('canvas-root--readonly', S.readOnly);
        if (S.loadError === 'invalid-json' || S.loadError === 'invalid-shape') {
            b.textContent = msg('canvasCannotOpen', 'This canvas cannot be opened.');
            b.hidden = false;
            b.setAttribute('data-kind', 'error');
        } else if (S.loadError === 'unknown-version') {
            b.textContent = msg('canvasReadOnlyVersion', 'This canvas was made by a newer version. It is shown read-only.');
            b.hidden = false;
            b.setAttribute('data-kind', 'readonly');
        } else {
            b.textContent = '';
            b.hidden = true;
            b.removeAttribute('data-kind');
        }
    }

    // ── 描画 ──

    function ctx() {
        return {
            linkInfo: S.linkInfo, fileInfo: S.fileInfo, messages: S.messages, imageBaseUri: S.imageBaseUri,
            selected: S.selected, selectedEdges: S.selectedEdges, readOnly: S.readOnly,
            editingId: S.editing && S.editing.kind === 'item' ? S.editing.id : null,
            editingEdgeId: S.editing && S.editing.kind === 'edge' ? S.editing.id : null
        };
    }

    function render() {
        var c = ctx();
        R.renderItems(S.dom.itemsLayer, S.doc, c, S.itemCache);
        R.renderEdges(S.dom.edgesGroup, S.doc, c);
        R.renderSelectionOverlay(S.dom.overlay, S.doc, c);
        applyView();
        updateToolbar();
        requestLinkResolution();
        requestFileResolution();
    }

    /** 動かしている最中: 位置だけ反映（文字・色は触らない） */
    function renderPositions(ids) {
        for (var i = 0; i < S.doc.items.length; i++) {
            var it = S.doc.items[i];
            if (ids && !ids[it.id]) { continue; }
            var entry = S.itemCache[it.id];
            if (entry) { R.placeItem(entry.el, it, i); }
        }
        var c = ctx();
        R.renderEdges(S.dom.edgesGroup, S.doc, c);
        R.renderSelectionOverlay(S.dom.overlay, S.doc, c);
        scheduleMinimap();
    }

    function renderSelectionClasses() {
        Object.keys(S.itemCache).forEach(function (id) {
            S.itemCache[id].el.classList.toggle('canvas-item--selected', !!S.selected[id]);
        });
        var c = ctx();
        R.renderEdges(S.dom.edgesGroup, S.doc, c);
        R.renderSelectionOverlay(S.dom.overlay, S.doc, c);
        updateToolbar();
        updateFloatPanel();
    }

    /** 表示位置・倍率を反映する。浮くパネルも付いていく（render もここを通る — 中身・状態もここで出し直す） */
    function applyView() {
        var v = S.view;
        S.dom.world.style.transform = 'translate(' + v.x + 'px,' + v.y + 'px) scale(' + v.scale + ')';
        S.dom.root.style.setProperty('--canvas-inv-scale', String(1 / v.scale));
        S.dom.zoomLabel.textContent = Math.round(v.scale * 100) + '%';
        scheduleMinimap();
        scheduleViewSave();
        updateFloatPanel();
    }

    function updateToolbar() {
        var tb = S.dom.toolbar;
        // focus を持っていたボタンが押せなくなったら root へ戻す（下の終わり）
        var focused = tb.contains(document.activeElement) ? document.activeElement : null;
        var btns = tb.querySelectorAll('[data-edit]');
        for (var i = 0; i < btns.length; i++) { btns[i].disabled = S.readOnly; }
        var undoB = tb.querySelector('[data-canvas-action="undo"]');
        var redoB = tb.querySelector('[data-canvas-action="redo"]');
        if (undoB) { undoB.disabled = S.readOnly || !S.undo.length; }
        if (redoB) { redoB.disabled = S.readOnly || !S.redo.length; }
        var sel = selectedItems();
        var colorable = sel.some(function (it) { return it.type === 'sticky' || it.type === 'shape'; });
        S.dom.colorBtn.disabled = S.readOnly || !colorable;
        var ids = sel.map(function (it) { return it.id; });
        var edges = selectedEdgeList();
        // 重なり順は item だけ（矢印はいつも item の上）。もう一番手前 / 奥なら押しても何も変わらないので押せなくする
        setToolDisabled('front', S.readOnly || !ids.length || M.isFrontmost(S.doc, ids));
        setToolDisabled('back', S.readOnly || !ids.length || M.isBackmost(S.doc, ids));
        setToolDisabled('delete', S.readOnly || (!ids.length && !edges.length));
        // 矢印の端: 選んだ矢印が全部その端に矢じりを持つ = 押した状態（一部だけ = mixed）
        ['edge-start-arrow', 'edge-end-arrow', 'edge-reverse', 'edge-style'].forEach(function (a) { setToolDisabled(a, S.readOnly || !edges.length); });
        setToolPressed('edge-start-arrow', edgeEndPressed(edges, 'fromEnd'));
        setToolPressed('edge-end-arrow', edgeEndPressed(edges, 'toEnd'));
        // 線の種類・太さ（round2 D4）: 選んだ矢印が全部その値 = 押した状態（一部だけ = mixed）
        var opts = S.dom.edgeStylePop.querySelectorAll('.canvas-edge-style-option');
        for (var j = 0; j < opts.length; j++) {
            opts[j].setAttribute('aria-pressed', edgeStrokeState(edges, opts[j].getAttribute('data-edge-key'), opts[j].getAttribute('data-edge-value')));
        }
        if (S.readOnly || !edges.length) { showEdgeStylePop(false); }
        if (!colorable) { S.dom.palettePop.hidden = true; }
        // 押したボタン（または focus のあったボタン）が押せなくなった（もう一番手前・消した・戻す履歴が無い・矢印の選択が外れた）:
        // focus が body に落ちると Delete・Cmd+Z が canvas に届かないので root へ戻す（編集に入ったときは編集欄のまま）
        if (focused && focused.disabled && !S.editing) { S.dom.root.focus({ preventScroll: true }); }
    }

    function toolBtn(action) { return S.dom.toolbar.querySelector('[data-canvas-action="' + action + '"]'); }
    function setToolDisabled(action, disabled) { var b = toolBtn(action); if (b) { b.disabled = !!disabled; } }
    function setToolPressed(action, state) { var b = toolBtn(action); if (b) { b.setAttribute('aria-pressed', state); } }

    /** 選んだ矢印の key（fromEnd / toEnd）の端: 全部が矢じり 'true'・一部 'mixed'・無い 'false'（正典 CanvasModel.edgeEnds で読む） */
    function edgeEndPressed(edges, key) {
        var on = edges.filter(function (e) { return M.edgeEnds(e)[key] === 'arrow'; }).length;
        return edges.length && on === edges.length ? 'true' : (on ? 'mixed' : 'false');
    }

    var _miniRaf = 0;
    function scheduleMinimap() {
        if (_miniRaf) { return; }
        var raf = window.requestAnimationFrame || function (f) { return setTimeout(f, 16); };
        _miniRaf = raf(function () {
            _miniRaf = 0;
            if (!S) { return; }
            S.miniTransform = R.renderMinimap(S.dom.miniCanvas, S.doc, visibleWorldRect());
        });
    }

    var _viewSaveTimer = 0;
    function scheduleViewSave() {
        if (!S.host || typeof S.host.setCanvasViewState !== 'function') { return; }
        clearTimeout(_viewSaveTimer);
        _viewSaveTimer = setTimeout(function () {
            if (S) { S.host.setCanvasViewState({ x: S.view.x, y: S.view.y, scale: S.view.scale }); }
        }, 300);
    }

    // ── 座標 ──

    function viewportRect() { return S.dom.viewport.getBoundingClientRect(); }

    function toWorld(clientX, clientY) {
        var r = viewportRect();
        return { x: (clientX - r.left - S.view.x) / S.view.scale, y: (clientY - r.top - S.view.y) / S.view.scale };
    }

    /** world 座標の点の画面の位置（toWorld の逆） */
    function toClient(p) {
        var r = viewportRect();
        return { x: r.left + S.view.x + p.x * S.view.scale, y: r.top + S.view.y + p.y * S.view.scale };
    }

    /**
     * world の矩形（{x,y,w,h}）が viewport に収まるよう、いちばん少なく画面を動かす（倍率は変えない。縁から 40px あける。
     * viewport より大きければ真ん中に）。キーボードで足した・選んだ item を見える所に出す（round2 D7 / D8）
     */
    function ensureWorldRectVisible(rect) {
        var r = viewportRect();
        if (!rect || !r.width || !r.height) { return; }
        var s = S.view.scale, m = 40;
        var l = rect.x * s + S.view.x, t = rect.y * s + S.view.y, rt = l + rect.w * s, b = t + rect.h * s;
        var dx = 0, dy = 0;
        if (rt - l > r.width - 2 * m) { dx = r.width / 2 - (l + rt) / 2; }
        else if (l < m) { dx = m - l; }
        else if (rt > r.width - m) { dx = r.width - m - rt; }
        if (b - t > r.height - 2 * m) { dy = r.height / 2 - (t + b) / 2; }
        else if (t < m) { dy = m - t; }
        else if (b > r.height - m) { dy = r.height - m - b; }
        if (!dx && !dy) { return; }
        S.view.x += dx;
        S.view.y += dy;
        applyView();
    }

    function visibleWorldRect() {
        var r = viewportRect();
        return { x: -S.view.x / S.view.scale, y: -S.view.y / S.view.scale, w: (r.width || 1) / S.view.scale, h: (r.height || 1) / S.view.scale };
    }

    function viewCenterWorld() {
        var v = visibleWorldRect();
        return { x: v.x + v.w / 2, y: v.y + v.h / 2 };
    }

    function clampScale(s) { return Math.max(MIN_SCALE, Math.min(MAX_SCALE, s)); }

    /** 画面上の (sx, sy)（viewport 内の座標）を固定して倍率を変える */
    function zoomAt(newScale, sx, sy) {
        var s0 = S.view.scale;
        var s1 = clampScale(newScale);
        var wx = (sx - S.view.x) / s0, wy = (sy - S.view.y) / s0;
        S.view.scale = s1;
        S.view.x = sx - wx * s1;
        S.view.y = sy - wy * s1;
        applyView();
    }

    function zoomCenter(newScale) {
        var r = viewportRect();
        zoomAt(newScale, r.width / 2, r.height / 2);
    }

    function fitToScreen() {
        var b = M.getBounds(S.doc);
        var r = viewportRect();
        if (!b || !r.width || !r.height) { S.view = { x: 0, y: 0, scale: 1 }; applyView(); return; }
        var pad = 40;
        var s = clampScale(Math.min(1, Math.min((r.width - pad * 2) / Math.max(1, b.maxX - b.minX), (r.height - pad * 2) / Math.max(1, b.maxY - b.minY))));
        S.view.scale = s;
        S.view.x = (r.width - (b.maxX - b.minX) * s) / 2 - b.minX * s;
        S.view.y = (r.height - (b.maxY - b.minY) * s) / 2 - b.minY * s;
        applyView();
    }

    function centerOn(wx, wy) {
        var r = viewportRect();
        S.view.x = r.width / 2 - wx * S.view.scale;
        S.view.y = r.height / 2 - wy * S.view.scale;
        applyView();
    }

    // ── 変更・undo / redo・保存 ──

    function snapshot() { return M.serializeCanvas(S.doc); }

    /** fn で doc を変える。変わったら undo に積み、描画し、保存を予約する */
    function change(fn) {
        if (S.readOnly) { return false; }
        var before = snapshot();
        var r = fn();
        var after = snapshot();
        if (before === after) { render(); return r; }
        pushUndo(before);
        render();
        scheduleSave();
        return r;
    }

    function pushUndo(before) {
        S.undo.push(before);
        if (S.undo.length > UNDO_LIMIT) { S.undo.shift(); }
        S.redo = [];
    }

    function restore(text) {
        var res = M.parseCanvas(text);
        if (!res.ok || res.readOnly) { return; }
        S.doc = res.canvas;
        var keep = {};
        Object.keys(S.selected).forEach(function (id) { if (M.findItem(S.doc, id)) { keep[id] = true; } });
        S.selected = keep;
        // 残っている矢印は選んだまま（矢じりの付け外しを戻しても、ツールバーにその矢印の状態が出る）
        var keepEdges = {};
        Object.keys(S.selectedEdges).forEach(function (id) { if (M.findEdge(S.doc, id)) { keepEdges[id] = true; } });
        S.selectedEdges = keepEdges;
    }

    function undo() {
        if (S.readOnly || !S.undo.length) { return; }
        closePopups();
        cancelEdit();
        S.redo.push(snapshot());
        restore(S.undo.pop());
        render();
        scheduleSave();
    }

    function redo() {
        if (S.readOnly || !S.redo.length) { return; }
        closePopups();
        cancelEdit();
        S.undo.push(snapshot());
        restore(S.redo.pop());
        render();
        scheduleSave();
    }

    function scheduleSave() {
        if (S.readOnly) { return; }
        clearTimeout(S.saveTimer);
        S.saveTimer = setTimeout(flushSave, SAVE_DEBOUNCE_MS);
    }

    function flushSave() {
        if (!S) { return; }
        clearTimeout(S.saveTimer);
        S.saveTimer = 0;
        if (S.readOnly || !M.isWritable(S.doc)) { return; }
        var text = M.serializeCanvas(S.doc);
        if (text === S.lastSentText) { return; }
        // 元にした中身（最後に読んだ / 送った中身）の指紋も送る — host は今の中身と違えば書かない（外の変更を消さない）
        var baseHash = typeof S.lastSentText === 'string' ? M.hashText(S.lastSentText) : null;
        S.lastSentText = text;
        if (S.host && typeof S.host.saveCanvas === 'function') { S.host.saveCanvas(text, baseHash); }
    }

    /**
     * 編集中の文字を doc に入れて、今すぐ保存する（編集は続ける）。編集中に外へ渡すキー（Cmd+W 等）の前・
     * window の blur・pagehide で呼ぶ（編集欄の blur を待たずに閉じられても、書いた文字を残す — D6）
     */
    function saveEditingTextNow() {
        if (!S) { return; }
        var ed = S.editing;
        if (ed && !S.readOnly && M.isWritable(S.doc)) {
            var text = editedText(ed.el);
            var cur = ed.kind === 'item' ? M.findItem(S.doc, ed.id) : M.findEdge(S.doc, ed.id);
            var prop = ed.kind === 'item' ? 'text' : 'label';
            if (cur && (cur[prop] || '') !== text) {
                var before = snapshot();
                if (ed.kind === 'item') { M.updateItem(S.doc, ed.id, { text: text }); } else { M.updateEdge(S.doc, ed.id, { label: text }); }
                if (snapshot() !== before) { pushUndo(before); }
            }
        }
        flushSave();
    }

    // ── 選択 ──

    function selectedIds() { return Object.keys(S.selected); }

    function selectedItems() {
        return S.doc.items.filter(function (it) { return S.selected[it.id]; });
    }

    /** 選んだ矢印（doc.edges の並び順） */
    function selectedEdgeList() {
        return S.doc.edges.filter(function (e) { return S.selectedEdges[e.id]; });
    }

    function setSelection(ids, edgeIds) {
        S.selected = {};
        (ids || []).forEach(function (id) { S.selected[id] = true; });
        S.selectedEdges = {};
        (edgeIds || []).forEach(function (id) { S.selectedEdges[id] = true; });
        renderSelectionClasses();
    }

    /** item の中心（world 座標）。位置の欄が数でなければ null（未知の version の中身など） */
    function itemCenter(it) {
        var x = Number(it && it.x), y = Number(it && it.y), w = Number(it && it.w), h = Number(it && it.h);
        if (!isFinite(x) || !isFinite(y)) { return null; }
        return { x: x + (isFinite(w) ? w : 0) / 2, y: y + (isFinite(h) ? h : 0) / 2 };
    }

    /**
     * 検索の結果から開いたとき（Notes の notesJumpToNode → updateData の focusItemId）: item を選んで viewport の真ん中に出す。
     * id が矢印なら矢印を選び、線の真ん中（ラベルを描く所 — CanvasRender.edgeMidpoint）を真ん中に出す。倍率は変えない。
     * 見つからなければ何もしないで false
     */
    function focusItem(id) {
        if (id === undefined || id === null || id === '') { return false; }
        var key = String(id);
        var center = null;
        var it = M.findItem(S.doc, key);
        if (it) {
            if (S.editing) { commitEdit(); }
            setSelection([key], []);
            center = itemCenter(it);
        } else {
            var e = M.findEdge(S.doc, key);
            if (!e) { return false; }
            if (S.editing) { commitEdit(); }
            setSelection([], [key]);
            var mid = R.edgeMidpoint(S.doc, e);
            center = mid && isFinite(mid.x) && isFinite(mid.y) ? mid : null;
        }
        if (center) { centerOn(center.x, center.y); }
        // キー操作（Delete・矢印・Cmd+C）が選んだ item に効くように root へ（画面は動かさない）
        try { S.dom.root.focus({ preventScroll: true }); } catch (err) { S.dom.root.focus(); }
        return true;
    }

    // ── item を足す ──

    function placeNewItem(type, props, world) {
        props = props || {};
        var d = M.DEFAULTS[type];
        var w = props.w || d.w, h = props.h || d.h;
        var c = world || viewCenterWorld();
        props.x = Math.round(c.x - w / 2);
        props.y = Math.round(c.y - h / 2);
        var it = change(function () {
            var created = M.addItem(S.doc, type, props);
            if (type === 'frame') { M.sendToBack(S.doc, [created.id]); }
            return created;
        });
        if (it) { setSelection([it.id]); }
        return it;
    }

    function addLinkCards(urls, world) {
        if (S.readOnly || !urls || !urls.length) { return []; }
        var d = M.DEFAULTS.link;
        var base = world || viewCenterWorld();
        var gap = 20, cols = Math.min(3, urls.length);
        var x0 = base.x - (cols * d.w + (cols - 1) * gap) / 2;
        var ids = change(function () {
            return urls.map(function (u, i) {
                var it = M.addItem(S.doc, 'link', {
                    link: u,
                    x: Math.round(x0 + (i % 3) * (d.w + gap)),
                    y: Math.round(base.y - d.h / 2 + Math.floor(i / 3) * (d.h + gap))
                });
                return it.id;
            });
        }) || [];
        setSelection(ids);
        return ids;
    }

    // ── リンクカードの解決 ──

    var _linkReqQueued = false;
    function requestLinkResolution() {
        if (_linkReqQueued) { return; }
        _linkReqQueued = true;
        Promise.resolve().then(function () {
            _linkReqQueued = false;
            if (!S) { return; }
            var need = M.listLinks(S.doc).filter(function (u) { return !S.linkInfo[u] && !S.linkPending[u]; });
            if (!need.length || !S.host || typeof S.host.resolveCanvasLinks !== 'function') { return; }
            need.forEach(function (u) { S.linkPending[u] = true; });
            S.host.resolveCanvasLinks(need);
        });
    }

    function onLinksResolved(results) {
        (results || []).forEach(function (r) {
            if (!r || !r.url) { return; }
            delete S.linkPending[r.url];
            S.linkInfo[r.url] = {
                title: r.title ? String(r.title) : '',
                excerpt: r.excerpt ? String(r.excerpt) : '',
                kind: r.kind ? String(r.kind) : '',
                missing: !!r.missing
            };
        });
        render();
    }

    /**
     * リンクカードの先を開く。fractal://（In-App リンク）だけを host に渡す（D2）。
     * ファイルや貼った clip の link は何でも入り得る（file:///…/Tool.app など）— host の openExternal に流さない
     */
    function openLink(url, newTab) {
        if (!url || !S.host || !FRACTAL_LINK_RE.test(String(url))) { return; }
        if (newTab && typeof S.host.openLinkInNewTab === 'function') { S.host.openLinkInNewTab(url); return; }
        if (typeof S.host.openLink === 'function') { S.host.openLink(url); }
    }

    // ── ファイルのカード（spec 20261207-0011-canvas-round2 D1 / D3）──

    /** ファイルのカードの実体があるかを host に聞く（無ければ「見つかりません」— リンクカードの引き直しと同じ時に） */
    var _fileReqQueued = false;
    function requestFileResolution() {
        if (_fileReqQueued) { return; }
        _fileReqQueued = true;
        Promise.resolve().then(function () {
            _fileReqQueued = false;
            if (!S) { return; }
            var need = M.listFileSrcs(S.doc).filter(function (s) { return !S.fileInfo[s] && !S.filePending[s]; });
            if (!need.length || !S.host || typeof S.host.resolveCanvasFiles !== 'function') { return; }
            need.forEach(function (s) { S.filePending[s] = true; });
            S.host.resolveCanvasFiles(need);
        });
    }

    function onFilesResolved(results) {
        (results || []).forEach(function (r) {
            if (!r || typeof r.src !== 'string') { return; }
            delete S.filePending[r.src];
            S.fileInfo[r.src] = { missing: !!r.missing, size: typeof r.size === 'number' ? r.size : undefined };
        });
        render();
    }

    /**
     * ファイルのカードを開く（ダブルクリック — D3）。開くかどうか（src が note の files/ の中か・実体があるか）は host が決め、
     * ツリーの添付と同じ開き方（Fractal のビューア / それ以外は OS の既定）で開く。webview は src を渡すだけ
     */
    function openFileCard(it) {
        if (!it || !it.src || !S.host || typeof S.host.openCanvasFile !== 'function') { return; }
        S.host.openCanvasFile(String(it.src));
    }

    // ── 文字の編集 ──

    function textElOf(id) {
        var entry = S.itemCache[id];
        return entry ? entry.el.querySelector('.canvas-item-text') : null;
    }

    function startEdit(id) {
        if (S.readOnly) { return; }
        var it = M.findItem(S.doc, id);
        if (!it || ['sticky', 'text', 'shape', 'frame'].indexOf(it.type) < 0) { return; }
        cancelEdit();
        var t = textElOf(id);
        if (!t) { return; }
        S.editing = { kind: 'item', id: id, el: t };
        S.dom.overlay.textContent = '';
        S.itemCache[id].el.classList.add('canvas-item--editing');
        makeEditable(t);
        placeCaretAtEnd(t);
        updateFloatPanel();   // 書いている間は浮くパネルを隠す（ハンドルと同じ — 書き終えた render で戻る）
    }

    function makeEditable(t) {
        t.setAttribute('contenteditable', 'plaintext-only');
        if (t.contentEditable !== 'plaintext-only') { t.setAttribute('contenteditable', 'true'); }
        t.setAttribute('spellcheck', 'false');
        t.addEventListener('blur', onEditBlur);
        t.focus();
    }

    function placeCaretAtEnd(t) {
        try {
            var range = document.createRange();
            range.selectNodeContents(t);
            range.collapse(false);
            var sel = window.getSelection();
            sel.removeAllRanges();
            sel.addRange(range);
        } catch (e) { /* noop */ }
    }

    function onEditBlur() { if (S) { commitEdit(); } }

    /** 編集中の文字（プレーンテキスト）。末尾の 1 改行はブラウザが足すので落とす */
    function editedText(t) {
        var s = t.innerText !== undefined ? t.innerText : t.textContent;
        return String(s || '').replace(/\r\n?/g, '\n').replace(/\n$/, '');
    }

    function endEditDom() {
        var ed = S.editing;
        S.editing = null;
        if (!ed) { return null; }
        ed.el.removeEventListener('blur', onEditBlur);
        ed.el.removeAttribute('contenteditable');
        if (ed.kind === 'item' && S.itemCache[ed.id]) {
            S.itemCache[ed.id].el.classList.remove('canvas-item--editing');
            S.itemCache[ed.id].sig = null; // 次の描画で textContent から作り直す
        }
        if (ed.kind === 'edge' && ed.el.parentNode) { ed.el.parentNode.removeChild(ed.el); }
        return ed;
    }

    function commitEdit() {
        if (!S.editing) { return; }
        var ed = S.editing;
        var text = editedText(ed.el);
        endEditDom();
        if (ed.kind === 'item') {
            change(function () { M.updateItem(S.doc, ed.id, { text: text }); });
        } else {
            change(function () { M.updateEdge(S.doc, ed.id, { label: text }); });
        }
        // 別の面（ツリーなど）へ focus が移ったときは奪い返さない
        var ae = document.activeElement;
        if (!ae || ae === document.body || S.dom.root.contains(ae)) { S.dom.root.focus({ preventScroll: true }); }
    }

    function cancelEdit() {
        if (!S.editing) { return; }
        endEditDom();
        render();
    }

    function startEdgeEdit(edgeId) {
        if (S.readOnly) { return; }
        var e = M.findEdge(S.doc, edgeId);
        if (!e) { return; }
        cancelEdit();
        var mid = R.edgeMidpoint(S.doc, e);
        if (!mid) { return; }
        var box = el('div', 'canvas-edge-editor');
        box.style.left = mid.x + 'px';
        box.style.top = mid.y + 'px';
        box.textContent = e.label || '';
        S.dom.world.appendChild(box);
        S.editing = { kind: 'edge', id: edgeId, el: box };
        render();
        makeEditable(box);
        placeCaretAtEnd(box);
    }

    // ── 消す・並べ替え・色 ──

    function deleteSelection() {
        var ids = selectedIds(), eids = Object.keys(S.selectedEdges);
        if (!ids.length && !eids.length) { return; }
        change(function () {
            if (eids.length) { M.removeEdges(S.doc, eids); }
            if (ids.length) { M.removeItems(S.doc, ids); }
        });
        setSelection([]);
    }

    function setColor(color) {
        var ids = selectedItems().filter(function (it) { return it.type === 'sticky' || it.type === 'shape'; }).map(function (it) { return it.id; });
        if (!ids.length) { return; }
        change(function () { ids.forEach(function (id) { M.updateItem(S.doc, id, { color: color }); }); });
    }

    /** 選んだ item を最前面へ / 最背面へ（ヘッダーの toolbar と浮くパネルの共通。1 回の undo） */
    function bringSelectionToFront() {
        var ids = selectedIds();
        if (ids.length) { change(function () { M.bringToFront(S.doc, ids); }); }
    }

    function sendSelectionToBack() {
        var ids = selectedIds();
        if (ids.length) { change(function () { M.sendToBack(S.doc, ids); }); }
    }

    /** 選んだ図形の形を変える（round2 D14 の浮くパネル — 四角・丸・ひし形。正典 updateItem が知っている形だけ書く。1 回の undo） */
    function setShapeKind(shape) {
        var ids = selectedItems().filter(function (it) { return it.type === 'shape'; }).map(function (it) { return it.id; });
        if (!ids.length || M.SHAPES.indexOf(shape) < 0) { return; }
        change(function () { ids.forEach(function (id) { M.updateItem(S.doc, id, { shape: shape }); }); });
    }

    // ── 矢印の端・向き ──

    /** 選んだ矢印の key（fromEnd / toEnd）の矢じりを付け外しする。全部に付いていれば外し、それ以外は全部に付ける（1 回の undo） */
    function toggleEdgeEnd(key) {
        var edges = selectedEdgeList();
        if (!edges.length) { return; }
        var next = edgeEndPressed(edges, key) === 'true' ? 'none' : 'arrow';
        change(function () {
            edges.forEach(function (e) { var patch = {}; patch[key] = next; M.updateEdge(S.doc, e.id, patch); });
        });
    }

    /** 選んだ矢印の向きを反対にする（from と to を入れ替える — 正典 CanvasModel.reverseEdges。1 回の undo） */
    function reverseSelectedEdges() {
        var ids = selectedEdgeList().map(function (e) { return e.id; });
        if (!ids.length) { return; }
        change(function () { M.reverseEdges(S.doc, ids); });
    }

    // ── 線の種類・太さ・色（round2 D4 — 右クリックのメニューとツールバーの「線の種類」の共通）──

    /** 線の種類・太さの選択肢（値の並びは正典 CanvasModel.EDGE_STYLES / EDGE_WIDTHS） */
    function edgeStrokeChoices() {
        var labels = {
            solid: msg('canvasEdgeStyleSolid', 'Solid'), dashed: msg('canvasEdgeStyleDashed', 'Dashed'), dotted: msg('canvasEdgeStyleDotted', 'Dotted'),
            thin: msg('canvasEdgeWidthThin', 'Thin'), normal: msg('canvasEdgeWidthNormal', 'Normal'), thick: msg('canvasEdgeWidthThick', 'Thick')
        };
        return M.EDGE_STYLES.map(function (v) { return { key: 'style', value: v, label: labels[v] || v }; })
            .concat(M.EDGE_WIDTHS.map(function (v) { return { key: 'width', value: v, label: labels[v] || v }; }));
    }

    /** 選んだ矢印の線の key（style / width）が全部 value = 'true'・一部 'mixed'・無い 'false'（正典 CanvasModel.edgeStroke で読む） */
    function edgeStrokeState(edges, key, value) {
        var on = edges.filter(function (e) { return M.edgeStroke(e)[key] === value; }).length;
        return edges.length && on === edges.length ? 'true' : (on ? 'mixed' : 'false');
    }

    /** 選んだ矢印の色が全部 color（null = 既定の色 — 欄が無い）= 'true'・一部 'mixed'・無い 'false' */
    function edgeColorState(edges, color) {
        var on = edges.filter(function (e) { return (e.color || null) === color; }).length;
        return edges.length && on === edges.length ? 'true' : (on ? 'mixed' : 'false');
    }

    /** 選んだ矢印の線の種類・太さを変える（1 回の undo。既定でない値を使うと version 2 — 正典 updateEdge） */
    function setEdgeStroke(key, value) {
        var edges = selectedEdgeList();
        if (!edges.length) { return; }
        change(function () { edges.forEach(function (e) { var p = {}; p[key] = value; M.updateEdge(S.doc, e.id, p); }); });
    }

    /** 選んだ矢印の色（パレットの名前。null = 既定の色 — 欄を消す）。1 回の undo */
    function setEdgeColor(color) {
        var edges = selectedEdgeList();
        if (!edges.length) { return; }
        change(function () { edges.forEach(function (e) { M.updateEdge(S.doc, e.id, { color: color || null }); }); });
    }

    /** 選んだ矢印だけを消す（線のメニューの「削除」— 選んでいる item は消さない）。1 回の undo */
    function deleteSelectedEdges() {
        var eids = Object.keys(S.selectedEdges);
        if (!eids.length) { return; }
        change(function () { M.removeEdges(S.doc, eids); });
        setSelection(selectedIds(), []);
    }

    /** 線の種類・太さの見本（本物の線と同じ間隔・太さの比 — canvas.css の .canvas-edge[data-style] / [data-width]） */
    function strokePreview(key, value) {
        var svg = R.svgEl('svg', { 'class': 'canvas-stroke-preview', viewBox: '0 0 28 8', width: '28', height: '8', 'aria-hidden': 'true', focusable: 'false' });
        var w = key === 'width' ? ({ thin: 1, normal: 2, thick: 4 }[value] || 2) : 2;
        var line = R.svgEl('path', { d: 'M2 4H26', fill: 'none', stroke: 'currentColor', 'stroke-width': String(w) });
        if (key === 'style' && value === 'dashed') { line.setAttribute('stroke-dasharray', '6 4'); }
        if (key === 'style' && value === 'dotted') { line.setAttribute('stroke-dasharray', '0 5'); line.setAttribute('stroke-linecap', 'round'); }
        svg.appendChild(line);
        return svg;
    }

    /** ツールバーの「線の種類」の選択肢を出す（ボタンの下）/ 隠す */
    function showEdgeStylePop(show) {
        var pop = S.dom.edgeStylePop, b = toolBtn('edge-style');
        if (!pop) { return; }
        if (show && b) { pop.style.left = b.offsetLeft + 'px'; }
        pop.hidden = !show;
        if (b) { b.setAttribute('aria-expanded', show ? 'true' : 'false'); }
    }

    // ── コピー・貼り付け ──

    /** 選んだ item を中のクリップボードに写す（消さない — 切り取りの削除は cut イベントの後: onCut） */
    function copySelection() {
        var ids = selectedIds();
        if (!ids.length) { return null; }
        var frag = M.extractFragment(S.doc, ids);
        S.clipboard = { fragment: frag, text: CLIP_MARKER + JSON.stringify(frag), pasteCount: 0 };
        return S.clipboard;
    }

    /** 中のクリップボードの断片を貼る（1 回の undo）。貼った item の id を返す */
    function pasteInternal(fragment) {
        if (S.readOnly || !fragment || !fragment.items || !fragment.items.length) { return []; }
        S.clipboard = S.clipboard || { fragment: fragment, pasteCount: 0 };
        S.clipboard.pasteCount = (S.clipboard.pasteCount || 0) + 1;
        var off = 20 * S.clipboard.pasteCount;
        var ids = change(function () { return M.pasteFragment(S.doc, fragment, off, off); }) || [];
        setSelection(ids);
        return ids;
    }

    /**
     * Cmd+V の fallback（paste イベントが CLIPBOARD_FALLBACK_MS のうちに来なかった）: 中のクリップボードを貼り、その 1 歩を覚える
     * （before = change が undo に積んだ貼る前の中身・after = 貼った直後の中身）。遅れて別の中身の paste が届いたら
     * revertFallbackPaste で取り消す
     */
    function pasteFallback() {
        var clip = S.clipboard;
        var countBefore = clip.pasteCount || 0;
        var ids = pasteInternal(clip.fragment);
        if (!ids.length) { return; }
        S.pasteFallback = {
            at: Date.now(), ids: ids, clip: clip, pasteCountBefore: countBefore,
            before: S.undo[S.undo.length - 1], after: snapshot()
        };
    }

    /**
     * fallback で貼った中のクリップボードを取り消す（遅れて届いた paste が別の中身だったとき — その中身を貼る前に呼ぶ。両方を残さない）。
     * fallback の貼り付けが今も最後の 1 歩（undo の一番上が貼る前の中身・doc が貼った直後のまま）なら、その 1 歩を履歴ごと外す
     * （redo にも積まない — 貼るつもりのなかった中身）。そうでなければ（その後に動かした・外の変更で読み直した など）、
     * 貼った item のうち残っているものを消す（1 回の undo）
     */
    function revertFallbackPaste(fb) {
        if (!fb || S.readOnly) { return; }
        cancelInteraction();
        if (S.undo.length && S.undo[S.undo.length - 1] === fb.before && snapshot() === fb.after) {
            S.undo.pop();
            S.redo = [];
            restore(fb.before);
            render();
            scheduleSave();
        } else {
            var left = fb.ids.filter(function (id) { return !!M.findItem(S.doc, id); });
            if (left.length) {
                change(function () { M.removeItems(S.doc, left); });
                setSelection(selectedIds().filter(function (id) { return !!M.findItem(S.doc, id); }),
                    Object.keys(S.selectedEdges).filter(function (id) { return !!M.findEdge(S.doc, id); }));
            }
        }
        // 次の Cmd+V のずらし幅も貼る前に戻す（同じクリップボードのまま）
        if (S.clipboard === fb.clip) { fb.clip.pasteCount = fb.pasteCountBefore; }
    }

    var FRACTAL_LINK_RE = /^fractal:\/\/\S+$/;
    /**
     * Fractal の「In-App リンクをコピー」の形（`[タイトル](fractal://…)`）と `<fractal://…>` を URL だけにする。
     * タイトルは捨てる（カードの表示は開くたびに元から引く — D2）。URL は encodeURIComponent 済みで空白を含まないので
     * 最後の `)` までを URL とする（id に `(` `)` があっても切れない）
     */
    function linkLineToUrl(line) {
        var m = /^\[[^\]]*\]\((fractal:\/\/\S+)\)$/.exec(line) || /^<(fractal:\/\/[^>\s]+)>$/.exec(line);
        return m ? m[1] : line;
    }
    /** ファイルパスに見えるか（絶対パス / file:// / ~ / Windows のドライブ） */
    function looksLikePath(line) {
        return /^file:\/\//i.test(line) || /^\//.test(line) || /^~[\/\\]/.test(line) || /^[a-zA-Z]:[\\\/]/.test(line) || /^\\\\/.test(line);
    }

    /**
     * 貼った文字を置く（D8）: 行ごとに fractal://（`[タイトル](fractal://…)` も）はそのままカード、パスは host で In-App リンク・
     * 画像（images/ へ写す）へ。それ以外（普通の文字・混ざった文字）は付箋 1 枚にする。
     */
    function pasteText(text, world) {
        if (S.readOnly) { return; }
        var raw = String(text || '');
        if (raw.indexOf(CLIP_MARKER) === 0) {
            try { pasteInternal(JSON.parse(raw.slice(CLIP_MARKER.length))); } catch (e) { /* noop */ }
            return;
        }
        var lines = raw.split(/\r?\n/).map(function (l) { return linkLineToUrl(l.trim()); }).filter(function (l) { return l; });
        if (!lines.length) { return; }
        var allLinkish = lines.every(function (l) { return FRACTAL_LINK_RE.test(l) || looksLikePath(l); });
        if (!allLinkish) {
            placeNewItem('sticky', { text: raw.replace(/\r\n?/g, '\n').replace(/\n+$/, '') }, world);
            return;
        }
        var paths = lines.filter(function (l) { return !FRACTAL_LINK_RE.test(l); });
        if (!paths.length) { addLinkCards(lines, world); return; }
        if (!S.host || typeof S.host.resolveCanvasPastePaths !== 'function') {
            finishPaste(lines, lines.map(function (l) { return FRACTAL_LINK_RE.test(l) ? { link: l } : null; }), world);
            return;
        }
        var reqId = 'p' + (++S.reqSeq);
        S.pasteRequests[reqId] = { lines: lines, world: world || viewCenterWorld() };
        S.host.resolveCanvasPastePaths(reqId, paths);
    }

    /**
     * 貼った行を置く。results[j] = lines[j] の置き方: { link }（リンクカード）/ { image: { src, nw, nh } }（画像）/
     * { file: { src, name, size } }（ファイルのカード — round2 D1）/ { skip: true }（写せなかった画像・ファイル — 置かない）/
     * null（文字の付箋に回す）。
     * 並べ方: リンクカード（3 列）→ その下に画像（3 枚ずつの行）→ その下にファイルのカード（3 列）→ その下に残りの文字の付箋 1 枚。
     * どれも base.x を真ん中に揃える
     */
    function finishPaste(lines, results, world) {
        var urls = [], pics = [], files = [], rest = [];
        lines.forEach(function (l, j) {
            var r = results[j];
            if (r && r.link) { urls.push(r.link); }
            else if (r && r.image) { pics.push(r.image); }
            else if (r && r.file) { files.push(r.file); }
            else if (!(r && r.skip)) { rest.push(l); }
        });
        var base = world || viewCenterWorld();
        var gap = 20;
        var rows = Math.ceil(urls.length / 3);
        var ids = urls.length ? addLinkCards(urls, base) : [];
        // 次の段の上端（リンクカードの下。リンクカードが無ければ null = 最初の段の真ん中を base.y に）
        var top = urls.length ? base.y - M.DEFAULTS.link.h / 2 + rows * (M.DEFAULTS.link.h + gap) : null;
        if (pics.length) {
            var placed = addImageItems(pics, base, top);
            ids = ids.concat(placed.ids);
            top = placed.bottom + gap;
        }
        if (files.length) {
            var placedFiles = addFileCards(files, base, top);
            ids = ids.concat(placedFiles.ids);
            top = placedFiles.bottom + gap;
        }
        if (rest.length) {
            var y = (pics.length || files.length) ? top + M.DEFAULTS.sticky.h / 2 : base.y + (urls.length ? rows * (M.DEFAULTS.link.h + gap) : 0);
            var st = placeNewItem('sticky', { text: rest.join('\n') }, { x: base.x, y: y });
            if (st) { ids.push(st.id); }
        }
        if (ids.length) { setSelection(ids); }
    }

    /**
     * host の返事（貼ったパス → In-App リンク / 画像 — D8）。行と結果は path（host は受け取った文字のまま返す）で突き合わせる
     * （同じパスが 2 行あれば、結果も届いた順に 1 つずつ）。画像は元の大きさを読んでから置く（画像の貼り付けと同じ大きさの決め方）
     */
    function onPastePathsResolved(m) {
        var req = S.pasteRequests[m.requestId];
        if (!req) { return; }
        delete S.pasteRequests[m.requestId];
        var byPath = Object.create(null);
        (Array.isArray(m.results) ? m.results : []).forEach(function (r) {
            if (r && typeof r.path === 'string') { (byPath[r.path] = byPath[r.path] || []).push(r); }
        });
        var pics = [], tooLarge = false, failed = false, fileTooLarge = false, fileFailed = false;
        var results = req.lines.map(function (l) {
            if (FRACTAL_LINK_RE.test(l)) { return { link: l }; }
            var r = byPath[l] && byPath[l].length ? byPath[l].shift() : null;
            if (!r) { return null; }
            if (typeof r.link === 'string' && FRACTAL_LINK_RE.test(r.link)) { return { link: r.link }; }
            if (typeof r.imageSrc === 'string' && r.imageSrc) {
                var p = { src: r.imageSrc, nw: 0, nh: 0 };
                pics.push(p);
                return { image: p };
            }
            if (r.imageError) {
                // 写せなかった画像（大きすぎる・読めない・書けない・canvas が note に無い）は置かない — 画像の貼り付けと同じく知らせるだけ
                if (r.imageError === 'too-large') { tooLarge = true; } else { failed = true; }
                return { skip: true };
            }
            // 画像でないファイル（round2 D1）: host が note の files/ へ写した → ファイルのカード。写せなかったものは置かずに知らせる（D9）
            if (typeof r.fileSrc === 'string' && r.fileSrc) {
                return { file: { src: r.fileSrc, name: typeof r.fileName === 'string' ? r.fileName : '', size: r.fileSize } };
            }
            if (r.fileError) {
                if (r.fileError === 'too-large') { fileTooLarge = true; } else { fileFailed = true; }
                return { skip: true };
            }
            return null;
        });
        if (tooLarge) { showNotice(msg('canvasImageTooLarge', 'The image is too large.')); }
        else if (failed) { showNotice(msg('canvasImageSaveFailed', 'Could not save the image.')); }
        else if (fileTooLarge) { showNotice(msg('canvasFileTooLarge', 'The file is too large (max 50 MB).')); }
        else if (fileFailed) { showNotice(msg('canvasFileSaveFailed', 'Could not save the file.')); }
        measureImages(pics, function () { finishPaste(req.lines, results, req.world); });
    }

    /**
     * 写した画像の元の大きさ（p.nw / p.nh）を imageBaseUri + src から読み、読み終えたら done。読めない・IMAGE_MEASURE_TIMEOUT_MS を
     * 過ぎたものは 0（既定の大きさ）。待つ間に canvas が閉じた・ほかの canvas に変わったら done を呼ばない（別の canvas に置かない）
     */
    function measureImages(pics, done) {
        var st = S, left = pics.length, finished = false, timer = 0;
        function finish() {
            if (finished) { return; }
            finished = true;
            clearTimeout(timer);
            if (S && S === st) { done(); }
        }
        if (!left) { finish(); return; }
        timer = setTimeout(finish, IMAGE_MEASURE_TIMEOUT_MS);
        pics.forEach(function (p) {
            var url = R.resolveImageSrc(p.src, S.imageBaseUri);
            if (!url) { if (--left === 0) { finish(); } return; }
            var img = new Image();
            img.onload = function () { p.nw = img.naturalWidth; p.nh = img.naturalHeight; if (--left === 0) { finish(); } };
            img.onerror = function () { if (--left === 0) { finish(); } };
            img.src = url;
        });
    }

    /**
     * 画像の item を並べて置く（1 回の undo）。pics: [{ src, nw, nh }]。3 枚ずつの行にし、行は base.x を真ん中に揃える。
     * top = 最初の行の上端（null なら最初の行の真ん中を base.y に — 1 枚なら base が画像の真ん中）。@returns { ids, bottom }
     */
    function addImageItems(pics, base, top) {
        var gap = 20, cols = 3;
        var sized = pics.map(function (p) { var s = imageItemSize(p.nw, p.nh); return { src: p.src, w: s.w, h: s.h }; });
        var rows = [];
        for (var i = 0; i < sized.length; i += cols) { rows.push(sized.slice(i, i + cols)); }
        var rowH = function (row) { return Math.max.apply(null, row.map(function (p) { return p.h; })); };
        var y = (top === null || top === undefined) ? base.y - rowH(rows[0]) / 2 : top;
        var ids = change(function () {
            var out = [];
            rows.forEach(function (row) {
                var x = base.x - (row.reduce(function (a, p) { return a + p.w; }, 0) + gap * (row.length - 1)) / 2;
                row.forEach(function (p) {
                    out.push(M.addItem(S.doc, 'image', { src: p.src, w: p.w, h: p.h, x: Math.round(x), y: Math.round(y) }).id);
                    x += p.w + gap;
                });
                y += rowH(row) + gap;
            });
            return out;
        }) || [];
        return { ids: ids, bottom: y - gap };
    }

    /**
     * ファイルのカードを並べて置く（1 回の undo — round2 D1）。files: [{ src, name, size }]。3 列の行にし、行は base.x を真ん中に揃える。
     * top = 最初の行の上端（null なら最初の行の真ん中を base.y に）。@returns { ids, bottom }
     */
    function addFileCards(files, base, top) {
        var d = M.DEFAULTS.file, gap = 20, cols = Math.min(3, files.length);
        var x0 = base.x - (cols * d.w + (cols - 1) * gap) / 2;
        var y0 = (top === null || top === undefined) ? base.y - d.h / 2 : top;
        var rows = Math.ceil(files.length / 3);
        var ids = change(function () {
            return files.map(function (f, i) {
                return M.addItem(S.doc, 'file', {
                    src: f.src, name: f.name, size: f.size,
                    x: Math.round(x0 + (i % 3) * (d.w + gap)), y: Math.round(y0 + Math.floor(i / 3) * (d.h + gap))
                }).id;
            });
        }) || [];
        return { ids: ids, bottom: y0 + rows * (d.h + gap) - gap };
    }

    // ── 画像 ──

    /**
     * connect = つなぐ候補の「画像」から選んだとき（round2 D6）の置き方（connectTarget の形）: 最初の 1 枚をそこに置いて元からつなぐ
     */
    function handleImageFiles(files, world, connect) {
        if (S.readOnly) { return; }
        var list = Array.prototype.filter.call(files || [], function (f) { return f && /^image\//.test(f.type || ''); });
        var base = world || (connect && connect.world) || viewCenterWorld();
        list.forEach(function (f, i) {
            if (f.size > MAX_IMAGE_BYTES) {
                showNotice(msg('canvasImageTooLarge', 'The image is too large.'));
                return;
            }
            var reader = new FileReader();
            var link = i === 0 ? connect : null;
            reader.onload = function () {
                var dataUrl = String(reader.result || '');
                var img = new Image();
                img.onload = function () { sendImage(dataUrl, f.name || '', img.naturalWidth, img.naturalHeight, { x: base.x + i * 24, y: base.y + i * 24 }, link); };
                img.onerror = function () { sendImage(dataUrl, f.name || '', 0, 0, { x: base.x + i * 24, y: base.y + i * 24 }, link); };
                img.src = dataUrl;
            };
            reader.readAsDataURL(f);
        });
    }

    /**
     * 画像の item の大きさ（元の大きさ nw × nh から）: 大きい画像は長い辺を IMAGE_MAX_SIDE に、小さすぎる画像は長い辺を 64 にする
     * （縦横比は保つ）。元の大きさが分からなければ（0）既定の大きさ。貼った画像（data）と画像のファイルのパスの共通
     */
    function imageItemSize(nw, nh) {
        var w = M.DEFAULTS.image.w, h = M.DEFAULTS.image.h;
        if (nw > 0 && nh > 0) {
            var side = Math.max(nw, nh);
            var k = side > IMAGE_MAX_SIDE ? IMAGE_MAX_SIDE / side : (side < 64 ? 64 / side : 1);
            w = Math.max(8, Math.round(nw * k)); h = Math.max(8, Math.round(nh * k));
        }
        return { w: w, h: h };
    }

    function sendImage(dataUrl, fileName, nw, nh, world, connect) {
        if (!S.host || typeof S.host.saveCanvasImage !== 'function') { return; }
        var size = imageItemSize(nw, nh);
        var reqId = 'img' + (++S.reqSeq);
        S.imageRequests[reqId] = { world: world, w: size.w, h: size.h, connect: connect || null };
        S.host.saveCanvasImage(reqId, dataUrl, fileName);
    }

    function onImageSaved(m) {
        var req = S.imageRequests[m.requestId];
        if (!req) { return; }
        delete S.imageRequests[m.requestId];
        if (req.asFile) {
            // ファイルのカード（round2 D1）: host が note の files/ へ写した先・名前・大きさ。写せなかったら置かずに知らせる（D9）
            if (!m.src || m.error) {
                showNotice(m.error === 'too-large' ? msg('canvasFileTooLarge', 'The file is too large (max 50 MB).') : msg('canvasFileSaveFailed', 'Could not save the file.'));
                return;
            }
            var fprops = { src: String(m.src), name: typeof m.name === 'string' && m.name ? m.name : req.name, size: typeof m.size === 'number' ? m.size : req.size };
            // round2 D6: つなぐ候補の「ファイル」から選んだもの — その所に置いて元からつなぐ（1 回の undo）
            if (req.connect) { createConnected(req.connect, 'file', fprops); return; }
            placeNewItem('file', fprops, req.world);
            return;
        }
        if (!m.src || m.error) {
            showNotice(msg('canvasImageSaveFailed', 'Could not save the image.'));
            return;
        }
        if (req.connect) { createConnected(req.connect, 'image', { src: String(m.src), w: req.w, h: req.h }); return; }
        placeNewItem('image', { src: String(m.src), w: req.w, h: req.h }, req.world);
    }

    /** 画像の type のファイルか（画像は今までどおり画像の item — round2 D1。ほかはファイルのカード） */
    function isImageFile(f) { return !!f && /^image\//.test(f.type || ''); }

    /**
     * 選んだ・貼った・落としたファイルを置く: 画像は画像の item、ほかはファイルのカード（間隔をずらして並べる）。
     * connect = つなぐ候補の「ファイル」から選んだときの置き方（最初の 1 つをそこに置いて元からつなぐ — round2 D6）
     */
    function handlePickedFiles(files, world, connect) {
        var list = Array.prototype.slice.call(files || []).filter(function (f) { return !!f; });
        var images = list.filter(isImageFile), others = list.filter(function (f) { return !isImageFile(f); });
        if (images.length) { handleImageFiles(images, world, connect); }
        if (others.length) { handleOtherFiles(others, world, images.length, images.length ? null : connect); }
    }

    /**
     * 画像でないファイルを note の files/ へ写してファイルのカードにする（round2 D1 — 保存は host。中身を data URL で渡す）。
     * MAX_FILE_BYTES（ツリーの添付の取り込みと同じ）を超えるものは置かずに知らせる（D9）。startIndex = 並べる位置の続き
     */
    function handleOtherFiles(files, world, startIndex, connect) {
        if (S.readOnly) { return; }
        var st = S;
        var base = world || (connect && connect.world) || viewCenterWorld();
        Array.prototype.forEach.call(files || [], function (f, j) {
            var i = (startIndex || 0) + j;
            if (f.size > MAX_FILE_BYTES) {
                showNotice(msg('canvasFileTooLarge', 'The file is too large (max 50 MB).'));
                return;
            }
            var reader = new FileReader();
            reader.onload = function () {
                if (S !== st) { return; }   // 読む間に canvas を閉じた・ほかの canvas に変わった（別の canvas に置かない）
                sendFile(String(reader.result || ''), f.name || '', f.size, { x: base.x + i * 24, y: base.y + i * 24 }, j === 0 ? connect : null);
            };
            // フォルダ（Finder から落としたフォルダは中身の読めない File になる）・読めないファイル
            reader.onerror = function () { if (S === st) { showNotice(msg('canvasFileSaveFailed', 'Could not save the file.')); } };
            reader.readAsDataURL(f);
        });
    }

    function sendFile(dataUrl, fileName, size, world, connect) {
        if (!S.host || typeof S.host.saveCanvasImage !== 'function') { return; }
        var reqId = 'file' + (++S.reqSeq);
        S.imageRequests[reqId] = { world: world, asFile: true, name: fileName, size: size, connect: connect || null };
        S.host.saveCanvasImage(reqId, dataUrl, fileName, { asFile: true });
    }

    var _noticeTimer = 0;
    function showNotice(text) {
        var n = S.dom.notice;
        n.textContent = text;
        n.hidden = false;
        clearTimeout(_noticeTimer);
        _noticeTimer = setTimeout(function () { n.hidden = true; }, 4000);
    }

    // ── つなぐ先の候補（矢印のハンドルを何もない所で離したとき — Miro / FigJam と同じ）──
    //   選ぶとそこ（離した所が真ん中）に既定の大きさ・色（CanvasModel.DEFAULTS）で作り、元の item から矢印を引く（1 回の undo）。
    //   Esc・外のクリック・ホイールでは何も作らない。読み取り専用ではハンドルが出ないので開かない
    //   round2 D6:「リンクを置く…」「画像」「ファイル」も（選ぶ画面 — リンクのポップアップ・ファイルの選択 — の後に、同じ所に置いてつなぐ）。
    //   round2 D7 / D8: Cmd+矢印の候補も同じ（mode 'dir' — 元から dir の向きに PLACE_GAP あけて置く。mode 'drop' = 離した所が真ん中）

    function connectChoices() {
        return [
            { kind: 'sticky', type: 'sticky', label: msg('canvasAddSticky', 'Sticky note') },
            { kind: 'text', type: 'text', label: msg('canvasAddText', 'Text') },
            { kind: 'rect', type: 'shape', shape: 'rect', label: msg('canvasAddRect', 'Rectangle') },
            { kind: 'ellipse', type: 'shape', shape: 'ellipse', label: msg('canvasAddEllipse', 'Ellipse') },
            { kind: 'diamond', type: 'shape', shape: 'diamond', label: msg('canvasAddDiamond', 'Diamond') },
            { kind: 'link', label: msg('canvasPlaceLink', 'Place link…') },
            { kind: 'image', label: msg('canvasAddImage', 'Image') },
            { kind: 'file', label: msg('canvasAddFile', 'File') }
        ];
    }

    function inClientRect(r, x, y) { return !!r && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom; }

    /**
     * 矢印のハンドルを (cx, cy) で離したときに候補を出すか: 動かした（ハンドルのクリックだけではない）・viewport の中
     * （ツールバー・ミニマップの上ではない）・元の item の上ではない
     */
    function connectMenuAllowedAt(d, cx, cy) {
        if (S.readOnly) { return false; }
        if (!d.moved && Math.abs(cx - d.sx) < DRAG_THRESHOLD && Math.abs(cy - d.sy) < DRAG_THRESHOLD) { return false; }
        var from = M.findItem(S.doc, d.from);
        if (!from) { return false; }
        if (!inClientRect(viewportRect(), cx, cy) || inClientRect(S.dom.minimap.getBoundingClientRect(), cx, cy)) { return false; }
        var w = toWorld(cx, cy);
        return !(w.x >= from.x && w.x <= from.x + from.w && w.y >= from.y && w.y <= from.y + from.h);
    }

    /** 仮の線（矢印を引いている途中・候補を出している間）: 元の item の中心から world の点 p へ */
    function drawTempLine(from, p) {
        S.dom.tempLine.setAttribute('d', 'M' + (from.x + from.w / 2) + ',' + (from.y + from.h / 2) + ' L' + p.x + ',' + p.y);
    }

    /**
     * つなぐ先の候補を出す。opts.dir があれば Cmd+矢印の候補（mode 'dir' — (clientX, clientY) は置く所の真ん中。置く所は選んだときに
     * 種類の大きさで決め直す）、無ければ矢印のハンドルを離した所（mode 'drop' — そこが真ん中）。
     * opts.anchor = { rect, side }（青丸のクリック — round2 D13）なら候補はその青丸（client の矩形）の side の側に出す（置き方は mode 'dir'）
     */
    function openConnectMenu(fromId, clientX, clientY, opts) {
        closeConnectMenu(false);
        closeContextMenu(false);
        closeLinkPicker(false);
        var from = M.findItem(S.doc, fromId);
        if (S.readOnly || !from) { S.dom.tempLine.setAttribute('d', ''); return; }
        var world = toWorld(clientX, clientY);
        drawTempLine(from, world);
        var choices = connectChoices();
        var menu = el('div', 'canvas-connect-menu', { role: 'menu', 'aria-label': msg('canvasConnectMenuLabel', 'Create and connect here') });
        var items = choices.map(function (c, i) {
            var b = el('button', 'canvas-connect-menu-item', { type: 'button', role: 'menuitem', tabindex: '-1', 'data-connect-kind': c.kind });
            b.appendChild(iconEl(c.kind));
            var label = el('span', 'canvas-connect-menu-label');
            label.textContent = c.label;
            b.appendChild(label);
            b.addEventListener('click', function (ev) { ev.preventDefault(); chooseConnect(c); });
            b.addEventListener('pointermove', function () { if (S && S.connectMenu && S.connectMenu.index !== i) { focusConnectMenuItem(i); } });
            menu.appendChild(b);
            return b;
        });
        S.dom.root.appendChild(menu);
        var dir = opts && opts.dir ? { dx: opts.dir.dx, dy: opts.dir.dy } : null;
        var anchor = opts && opts.anchor && opts.anchor.rect ? opts.anchor : null;
        S.connectMenu = {
            from: fromId, world: world, el: menu, items: items, choices: choices, index: 0,
            mode: dir ? 'dir' : 'drop', dir: dir, clientX: clientX, clientY: clientY, anchor: anchor,
            // Cmd+矢印: 最後に押した矢印とその時刻（2 つ目の矢印で斜めにするか — retargetDirectionMenu）
            lastArrow: (opts && opts.arrowKey) || null, lastArrowAt: Date.now()
        };
        // 青丸のクリック: 青丸の横（その向きの側）。ほか: 離した所（置く所）の右下（はみ出すなら左・上へ返す）
        if (anchor) { placePopupBeside(menu, anchor.rect, anchor.side); } else { placePopup(menu, clientX, clientY); }
        focusConnectMenuItem(0);
        updateFloatPanel();   // 候補が出ている間は浮くパネルを隠す（round2 D14）
    }

    /**
     * ポップアップ・メニューを a（client の矩形 — 青丸）の side（'top' | 'right' | 'bottom' | 'left'）の側に出し、もう一方の軸は a の
     * 真ん中にそろえる。その側に入らなければ反対の側へ返し、root の中に収める（round2 D13: 青丸のクリックの候補・リンクのポップアップ）
     */
    function placePopupBeside(node, a, side) {
        var rr = S.dom.root.getBoundingClientRect();
        var gap = 8, edge = 4, mw = node.offsetWidth, mh = node.offsetHeight;
        var l = a.left - rr.left, t = a.top - rr.top, r = a.right - rr.left, b = a.bottom - rr.top;
        var x, y;
        if (side === 'left' || side === 'right') {
            x = side === 'right' ? r + gap : l - gap - mw;
            if (side === 'right' && x + mw > rr.width - edge) { x = l - gap - mw; }
            else if (side === 'left' && x < edge) { x = r + gap; }
            y = (t + b) / 2 - mh / 2;
        } else {
            y = side === 'bottom' ? b + gap : t - gap - mh;
            if (side === 'bottom' && y + mh > rr.height - edge) { y = t - gap - mh; }
            else if (side === 'top' && y < edge) { y = b + gap; }
            x = (l + r) / 2 - mw / 2;
        }
        node.style.left = Math.round(Math.max(edge, Math.min(x, rr.width - edge - mw))) + 'px';
        node.style.top = Math.round(Math.max(edge, Math.min(y, rr.height - edge - mh))) + 'px';
    }

    /** ポップアップ・メニューを画面の (clientX, clientY) の右下に出す（root からはみ出すなら左・上へ返す） */
    function placePopup(node, clientX, clientY) {
        var rr = S.dom.root.getBoundingClientRect();
        if (typeof clientX !== 'number' || typeof clientY !== 'number') {
            clientX = rr.left + rr.width / 2 - node.offsetWidth / 2;
            clientY = rr.top + rr.height / 3;
        }
        var gap = 8, mw = node.offsetWidth, mh = node.offsetHeight;
        var x = clientX - rr.left + gap, y = clientY - rr.top + gap;
        if (x + mw > rr.width - 4) { x = clientX - rr.left - gap - mw; }
        if (y + mh > rr.height - 4) { y = clientY - rr.top - gap - mh; }
        node.style.left = Math.max(4, x) + 'px';
        node.style.top = Math.max(4, y) + 'px';
    }

    /**
     * Cmd+矢印（round2 D7）: 選んだ item（fromId）から dir の向きに足すものの候補を、置く所（付箋の大きさで決めた所 — D8）に出す。
     * 置く所が見えていなければ見える所まで画面を動かす。出せたら true。
     * anchor = { rect, side }（青丸のクリック — round2 D13）: 候補は押した青丸の横に出し、画面は動かさない（選んだら作ったものが
     * 見える所まで動かす — createConnected）。置き方・仮の線・選んだ後はどれも Cmd+矢印と同じ（mode 'dir'）
     */
    function openDirectionMenu(fromId, dir, arrowKey, anchor) {
        var from = M.findItem(S.doc, fromId);
        if (S.readOnly || !from) { return false; }
        var spot = directionSpot(from, dir);
        if (!anchor) { ensureWorldRectVisible(spot); }
        var c = toClient({ x: spot.x + spot.w / 2, y: spot.y + spot.h / 2 });
        openConnectMenu(fromId, c.x, c.y, { dir: dir, arrowKey: arrowKey, anchor: anchor || null });
        return !!S.connectMenu;
    }

    /** dir の向きに付箋の既定の大きさで置くときの矩形（Cmd+矢印の候補を出す所・仮の線の先） */
    function directionSpot(from, dir) {
        var d = M.DEFAULTS.sticky;
        var p = placeInDirection(from, dir, d.w, d.h);
        return { x: p.x, y: p.y, w: d.w, h: d.h };
    }

    /** 2 つの矢印キーが直交するか（→ と ↓ など） */
    function isPerpendicular(a, b) {
        var p = ARROW_DIRS[a], q = ARROW_DIRS[b];
        return !!p && !!q && (p.dx !== 0) !== (q.dx !== 0);
    }

    /**
     * その矢印キーを押したままか。Windows・Linux は keyup が来ていないこと。macOS は keyup が来ないことがあるので、keyup が来ていなくて
     * 押し続けの repeat が ARROW_REPEAT_GAP_MS のうちに来ていること（ARROW_REPEAT_GAP_MS の注）
     */
    function arrowHeld(key) {
        if (!S.arrowsDown[key]) { return false; }
        return IS_MAC ? Date.now() - (S.arrowRepeatAt[key] || 0) <= ARROW_REPEAT_GAP_MS : true;
    }

    /**
     * Cmd+矢印の候補が出ている間の Cmd+矢印: 向きを変える。前の矢印と直交し、DIAGONAL_MS のうちに押した（または前の矢印を押したまま）
     * なら斜め（round2 D7）。置く所・仮の線・候補の位置を出し直す（選んでいる候補はそのまま）
     */
    function retargetDirectionMenu(key) {
        var m = S.connectMenu;
        var from = m && M.findItem(S.doc, m.from);
        if (!from) { closeConnectMenu(); return; }
        var now = Date.now(), d = ARROW_DIRS[key], prev = m.lastArrow;
        var dir = { dx: d.dx, dy: d.dy };
        if (prev && isPerpendicular(prev, key) && (now - m.lastArrowAt <= DIAGONAL_MS || arrowHeld(prev))) {
            dir = { dx: d.dx + ARROW_DIRS[prev].dx, dy: d.dy + ARROW_DIRS[prev].dy };
        }
        m.lastArrow = key;
        m.lastArrowAt = now;
        m.dir = dir;
        var spot = directionSpot(from, dir);
        ensureWorldRectVisible(spot);
        m.world = { x: spot.x + spot.w / 2, y: spot.y + spot.h / 2 };
        var c = toClient(m.world);
        m.clientX = c.x;
        m.clientY = c.y;
        m.anchor = null;   // 青丸のクリックで出した候補も、向きを変えたら置く所の横へ（Cmd+矢印と同じ — round2 D13）
        drawTempLine(from, m.world);
        placePopup(m.el, c.x, c.y);
    }

    function focusConnectMenuItem(i) {
        var m = S.connectMenu;
        if (!m || !m.items[i]) { return; }
        m.index = i;
        m.items.forEach(function (b, j) { b.setAttribute('tabindex', j === i ? '0' : '-1'); });
        try { m.items[i].focus({ preventScroll: true }); } catch (err) { m.items[i].focus(); }
    }

    /** 候補を閉じる（何も作らない）。restoreFocus !== false なら、候補にあった focus を root へ戻す */
    function closeConnectMenu(restoreFocus) {
        var m = S && S.connectMenu;
        if (!m) { return; }
        S.connectMenu = null;
        var hadFocus = m.el.contains(document.activeElement);
        if (m.el.parentNode) { m.el.parentNode.removeChild(m.el); }
        S.dom.tempLine.setAttribute('d', '');
        if (restoreFocus !== false && hadFocus) { S.dom.root.focus({ preventScroll: true }); }
        updateFloatPanel();
    }

    /**
     * 候補を選んだ: 離した所（Cmd+矢印なら元からその向き）に作り、元の item から矢印を引く（1 回の change = 1 回の undo）。付箋・テキストは
     * 文字の編集に入る。「リンクを置く…」はリンクのポップアップ、「画像」「ファイル」はファイルの選択の後に同じ所へ置いてつなぐ（round2 D6）
     */
    function chooseConnect(c) {
        var m = S && S.connectMenu;
        if (!m || !c) { return; }
        var t = connectTarget(m);
        closeConnectMenu(false);
        if (c.kind === 'link') { openLinkPicker(t); return; }
        if (c.kind === 'image' || c.kind === 'file') { pickFilesFor(t, c.kind); return; }
        var props = {};
        if (c.shape) { props.shape = c.shape; }
        createConnected(t, c.type, props);
    }

    /**
     * 候補の置き方（リンクのポップアップ・ファイルの選択の後も同じ所に置く — 写しを持つ）。anchor = 青丸のクリックで出した候補の青丸
     * （リンクのポップアップも同じ青丸の横に出す — round2 D13。置く所は画面の外かもしれない）
     */
    function connectTarget(m) {
        return {
            mode: m.mode, from: m.from, world: { x: m.world.x, y: m.world.y },
            dir: m.dir ? { dx: m.dir.dx, dy: m.dir.dy } : null, clientX: m.clientX, clientY: m.clientY,
            anchor: m.anchor ? { rect: m.anchor.rect, side: m.anchor.side } : null
        };
    }

    /**
     * 元の item（t.from）から矢印でつないで type の item を置く（1 回の change = 1 回の undo — round2 D6）。t.mode 'drop' = t.world が真ん中、
     * 'dir' = 元から t.dir の向きに PLACE_GAP あけて（重なればさらに先へ — D8）。新しいものを選び（見える所まで画面を動かす）、
     * 付箋・テキストはそのまま文字の入力に入る（D8）。元が無くなっていれば何も置かない（null）
     */
    function createConnected(t, type, props) {
        var d = M.DEFAULTS[type];
        var w = props.w || d.w, h = props.h || d.h;
        var created = change(function () {
            var from = M.findItem(S.doc, t.from);
            if (!from) { return null; }
            var pos = t.mode === 'dir' && t.dir ? placeInDirection(from, t.dir, w, h)
                : { x: Math.round(t.world.x - w / 2), y: Math.round(t.world.y - h / 2) };
            var it = M.addItem(S.doc, type, Object.assign({}, props, { x: pos.x, y: pos.y }));
            M.addEdge(S.doc, from.id, it.id);
            return it;
        });
        if (!created) { S.dom.root.focus({ preventScroll: true }); return null; }
        setSelection([created.id]);
        ensureWorldRectVisible(created);
        if (type === 'sticky' || type === 'text') { startEdit(created.id); } else { S.dom.root.focus({ preventScroll: true }); }
        return created;
    }

    /**
     * round2 D8: 元の item（from）から dir（{dx,dy} — それぞれ -1 / 0 / 1）の向きに PLACE_GAP あけた w × h の置き場所（左上）。
     * 向きの無い軸は元の真ん中に揃える。ほかの item（フレームは中に置くものなので除く）に重なれば、重なったものの向こうへ PLACE_GAP あけて
     * さらに先へ（何度でも — 置き場所が空くまで。100 回で打ち切る）
     */
    function placeInDirection(from, dir, w, h) {
        var x = dir.dx > 0 ? from.x + from.w + PLACE_GAP : (dir.dx < 0 ? from.x - PLACE_GAP - w : from.x + (from.w - w) / 2);
        var y = dir.dy > 0 ? from.y + from.h + PLACE_GAP : (dir.dy < 0 ? from.y - PLACE_GAP - h : from.y + (from.h - h) / 2);
        for (var n = 0; n < 100; n++) {
            var hits = S.doc.items.filter(function (it) {
                return it.type !== 'frame' && it.x < x + w && it.x + it.w > x && it.y < y + h && it.y + it.h > y;
            });
            if (!hits.length) { break; }
            if (dir.dx > 0) { x = Math.max.apply(null, hits.map(function (it) { return it.x + it.w; })) + PLACE_GAP; }
            else if (dir.dx < 0) { x = Math.min.apply(null, hits.map(function (it) { return it.x; })) - PLACE_GAP - w; }
            if (dir.dy > 0) { y = Math.max.apply(null, hits.map(function (it) { return it.y + it.h; })) + PLACE_GAP; }
            else if (dir.dy < 0) { y = Math.min.apply(null, hits.map(function (it) { return it.y; })) - PLACE_GAP - h; }
        }
        return { x: Math.round(x), y: Math.round(y) };
    }

    /**
     * つなぐ候補の「画像」「ファイル」（round2 D6）: ファイルを選ぶ画面を開く。選んだ 1 つは保存の返事（onImageSaved）で t の所に置いて
     * 元からつなぐ（createConnected）。選ばずに閉じたら何もしない（takePendingPick）
     */
    function pickFilesFor(t, kind) {
        var input = kind === 'image' ? S.dom.fileInput : S.dom.anyFileInput;
        S.pendingPick = { target: t, input: input };
        input.multiple = false;   // つなぐのは 1 つ（置いたものと線で 1 回の undo）
        input.value = '';
        S.dom.root.focus({ preventScroll: true });
        input.click();
    }

    /** ファイルを選ぶ画面の結果（change / cancel）: つなぐ候補から開いたものなら置き方を返す（無ければ null）。複数選べる形に戻す */
    function takePendingPick(input) {
        var p = S.pendingPick;
        S.pendingPick = null;
        input.multiple = true;
        return p && p.input === input ? p.target : null;
    }

    /**
     * 候補が出ている間のキー。true = 候補が処理した（矢印・Tab・Home / End で選ぶ候補を動かす、Enter / Space で選ぶ、Esc で閉じる。
     * ほかの文字・Delete などは候補が持つ — 選んでいる元の item を消さない）。false = 候補を閉じたので、いつもどおり処理する
     * （Cmd / Ctrl のショートカット・Ctrl+Tab・F キー）
     */
    function onConnectMenuKey(e) {
        var m = S.connectMenu;
        if (e.isComposing || e.keyCode === 229) { e.stopPropagation(); return true; }
        var k = e.key, n = m.items.length;
        // 修飾キーだけ（Cmd+Z の Cmd を押したところ）では閉じない
        if (k === 'Shift' || k === 'Control' || k === 'Alt' || k === 'Meta') { return true; }
        var appMod = IS_MAC ? e.metaKey : e.ctrlKey;
        // round2 D7: Cmd+矢印で出した候補への Cmd+矢印は向きを変える（2 つ目の矢印で斜め — 押し続けの repeat は何もしない）。
        // 矢印のハンドルから出した候補は閉じて、いつもどおり（選んでいる item から Cmd+矢印の候補を出す）
        if (appMod && ARROW_DIRS[k] && !e.altKey && m.mode === 'dir') {
            consumeKey(e);
            if (!e.repeat) { retargetDirectionMenu(k); }
            return true;
        }
        if (appMod || (e.ctrlKey && k === 'Tab') || /^F\d{1,2}$/.test(k)) { closeConnectMenu(); return false; }
        consumeKey(e);
        if (k === 'ArrowDown' || k === 'ArrowRight' || (k === 'Tab' && !e.shiftKey)) { focusConnectMenuItem((m.index + 1) % n); }
        else if (k === 'ArrowUp' || k === 'ArrowLeft' || k === 'Tab') { focusConnectMenuItem((m.index + n - 1) % n); }
        else if (k === 'Home' || k === 'PageUp') { focusConnectMenuItem(0); }
        else if (k === 'End' || k === 'PageDown') { focusConnectMenuItem(n - 1); }
        else if (k === 'Enter' || k === ' ') { chooseConnect(m.choices[m.index]); }
        else if (k === 'Escape') { closeConnectMenu(); }
        return true;
    }

    // ── 「リンクを置く」のポップアップ（round2 D5）──
    //   候補は host（requestCanvasLinkCandidates → canvasLinkCandidates）。webview は文字の一致だけで絞る（数千件でも 100ms 以内 —
    //   描くのは LINK_PICKER_MAX_ROWS 行まで。残りは検索で絞る）。「サブページも含める」（最初 ON）を外すと .out の page・md の
    //   サブページを出さない。↑↓ で選び Enter・クリックで置く（右クリックした所 / つなぐ候補の所 — 元からつなぐ）。Esc・外のクリックで閉じる。
    //   開いている間のキーはポップアップだけが受ける（canvas の削除・移動・undo に流さない）

    var _pickerSeq = 0;

    /** t = 置き方: { mode: 'point', world, clientX, clientY }（右クリックした所）/ connectTarget の形（元からつなぐ） */
    function openLinkPicker(t) {
        closeLinkPicker(false);
        closeContextMenu(false);
        if (S.readOnly || !t) { return; }
        var listId = 'canvas-link-picker-list-' + (++_pickerSeq);
        var label = msg('canvasLinkPickerLabel', 'Place link');
        var box = el('div', 'canvas-link-picker', { role: 'dialog', 'aria-label': label });
        var search = el('input', 'canvas-link-picker-search', {
            type: 'text', role: 'combobox', 'aria-autocomplete': 'list', 'aria-expanded': 'true', 'aria-controls': listId,
            'aria-label': msg('canvasLinkPickerSearch', 'Search by name'), placeholder: msg('canvasLinkPickerSearch', 'Search by name'),
            autocomplete: 'off', spellcheck: 'false'
        });
        var subLabel = el('label', 'canvas-link-picker-sub');
        var sub = el('input', 'canvas-link-picker-sub-input', { type: 'checkbox' });
        sub.checked = true;
        var subText = el('span');
        subText.textContent = msg('canvasLinkPickerIncludeSub', 'Include subpages');
        subLabel.appendChild(sub);
        subLabel.appendChild(subText);
        var list = el('div', 'canvas-link-picker-list', { role: 'listbox', id: listId, 'aria-label': label });
        var status = el('div', 'canvas-link-picker-status', { role: 'status' });
        box.appendChild(search);
        box.appendChild(subLabel);
        box.appendChild(list);
        box.appendChild(status);
        S.dom.root.appendChild(box);
        var reqId = 'lc' + (++S.reqSeq);
        S.linkPicker = { el: box, search: search, sub: sub, list: list, status: status, target: t, requestId: reqId, candidates: null, shown: [], index: 0, listId: listId };
        // 元からつなぐときは置く所までの仮の線（選ぶまで — つなぐ先の候補と同じ）
        var from = t.from ? M.findItem(S.doc, t.from) : null;
        if (from && t.world) { drawTempLine(from, t.world); }
        search.addEventListener('input', function () { renderLinkPicker(true); });
        sub.addEventListener('change', function () { renderLinkPicker(true); });
        // 行を押しても focus は検索欄のまま（続けて ↑↓・文字で選べる）
        list.addEventListener('mousedown', function (ev) { ev.preventDefault(); });
        list.addEventListener('click', function (ev) {
            var row = ev.target && ev.target.closest ? ev.target.closest('.canvas-link-picker-item') : null;
            var p = S && S.linkPicker;
            if (!row || !p) { return; }
            chooseLinkCandidate(p.shown[Number(row.getAttribute('data-index'))]);
        });
        list.addEventListener('pointermove', function (ev) {
            var row = ev.target && ev.target.closest ? ev.target.closest('.canvas-link-picker-item') : null;
            var p = S && S.linkPicker;
            if (!row || !p) { return; }
            var i = Number(row.getAttribute('data-index'));
            if (i !== p.index) { p.index = i; updateLinkPickerActive(false); }
        });
        renderLinkPicker(true);
        // 青丸のクリックの候補から開いた（round2 D13）: 同じ青丸の横。ほか: 右クリックした所・置く所の右下
        if (t.anchor && t.anchor.rect) { placePopupBeside(box, t.anchor.rect, t.anchor.side); } else { placePopup(box, t.clientX, t.clientY); }
        search.focus({ preventScroll: true });
        updateFloatPanel();   // 出ている間は浮くパネルを隠す（round2 D14）
        if (S.host && typeof S.host.requestCanvasLinkCandidates === 'function') { S.host.requestCanvasLinkCandidates(reqId); }
        else { onLinkCandidates({ requestId: reqId, candidates: [] }); }
    }

    /** ポップアップを閉じる（何も置かない）。restoreFocus !== false なら、ポップアップにあった focus を root へ戻す */
    function closeLinkPicker(restoreFocus) {
        var p = S && S.linkPicker;
        if (!p) { return; }
        S.linkPicker = null;
        var hadFocus = p.el.contains(document.activeElement);
        if (p.el.parentNode) { p.el.parentNode.removeChild(p.el); }
        if (p.target && p.target.from) { S.dom.tempLine.setAttribute('d', ''); }
        if (restoreFocus !== false && hadFocus) { S.dom.root.focus({ preventScroll: true }); }
        updateFloatPanel();
    }

    /** host の候補（canvasLinkCandidates）。開いているポップアップの頼みへの返事だけを受ける。fractal:// でないものは捨てる */
    function onLinkCandidates(m) {
        var p = S.linkPicker;
        if (!p || !m || m.requestId !== p.requestId) { return; }
        var raw = Array.isArray(m.candidates) ? m.candidates.slice(0, LINK_CANDIDATES_MAX) : [];
        p.candidates = raw.filter(function (c) { return c && typeof c.url === 'string' && FRACTAL_LINK_RE.test(c.url); }).map(function (c) {
            var title = typeof c.title === 'string' ? c.title : '';
            var context = typeof c.context === 'string' ? c.context : '';
            return { url: c.url, title: title, context: context, kind: typeof c.kind === 'string' ? c.kind : '', sub: c.sub === true, hay: searchKey(title + '\n' + context) };
        });
        renderLinkPicker(true);
    }

    /** 文字の一致に使う形（全角・半角をそろえ、大文字小文字を区別しない） */
    function searchKey(s) {
        var t = String(s || '');
        try { t = t.normalize('NFKC'); } catch (e) { /* noop */ }
        return t.toLowerCase();
    }

    /** 検索の語（空白で区切る）が全部、名前か親の名前に含まれ、「サブページも含める」を外したときはサブページでないもの */
    function filterLinkCandidates(list, query, includeSub) {
        var terms = searchKey(query).split(/\s+/).filter(function (x) { return !!x; });
        return list.filter(function (c) {
            if (c.sub && !includeSub) { return false; }
            for (var i = 0; i < terms.length; i++) { if (c.hay.indexOf(terms[i]) < 0) { return false; } }
            return true;
        });
    }

    function candidateKindLabel(kind) {
        if (kind === 'md') { return msg('canvasLinkKindMd', 'Markdown'); }
        if (kind === 'out') { return msg('canvasLinkKindOut', 'Outliner'); }
        if (kind === 'canvas') { return msg('canvasLinkKindCanvas', 'Canvas'); }
        if (kind === 'file') { return msg('canvasLinkKindFile', 'File'); }
        if (kind === 'page') { return msg('canvasLinkKindPage', 'Page'); }
        if (kind === 'subpage') { return msg('canvasLinkKindSubpage', 'Subpage'); }
        return msg('canvasLinkKindLink', 'Link');
    }

    /** 候補の行を描き直す（resetIndex = 選んでいる行を先頭へ — 検索の文字・「サブページも含める」を変えたとき）。名前は textContent */
    function renderLinkPicker(resetIndex) {
        var p = S.linkPicker;
        if (!p) { return; }
        var list = p.list;
        while (list.firstChild) { list.removeChild(list.firstChild); }
        if (!p.candidates) {
            p.shown = [];
            p.status.textContent = msg('canvasLinkPickerLoading', 'Loading…');
            p.search.removeAttribute('aria-activedescendant');
            return;
        }
        p.shown = filterLinkCandidates(p.candidates, p.search.value, p.sub.checked);
        var n = Math.min(p.shown.length, LINK_PICKER_MAX_ROWS);
        if (resetIndex || p.index >= n) { p.index = 0; }
        var frag = document.createDocumentFragment();
        for (var i = 0; i < n; i++) {
            var c = p.shown[i];
            var row = el('div', 'canvas-link-picker-item' + (c.sub ? ' canvas-link-picker-item--sub' : ''), {
                role: 'option', id: p.listId + '-' + i, 'data-index': String(i), 'data-kind': c.kind, 'aria-selected': 'false'
            });
            var kind = el('span', 'canvas-link-picker-kind');
            kind.textContent = candidateKindLabel(c.kind);
            var title = el('span', 'canvas-link-picker-title');
            title.textContent = c.title || c.url;
            row.appendChild(kind);
            row.appendChild(title);
            if (c.context) {
                var context = el('span', 'canvas-link-picker-context');
                context.textContent = c.context;
                row.appendChild(context);
            }
            frag.appendChild(row);
        }
        list.appendChild(frag);
        list.scrollTop = 0;
        if (!p.candidates.length) { p.status.textContent = msg('canvasLinkPickerEmpty', 'Nothing in this note can be placed.'); }
        else if (!p.shown.length) { p.status.textContent = msg('canvasLinkPickerNoMatch', 'No matches'); }
        else if (p.shown.length > n) { p.status.textContent = msg('canvasLinkPickerMore', '{count} more — type to narrow the list.').replace('{count}', String(p.shown.length - n)); }
        else { p.status.textContent = ''; }
        updateLinkPickerActive(true);
    }

    /** 選んでいる行の印（aria-selected・aria-activedescendant）。scroll なら行が見える所まで一覧を動かす（一覧の中だけ — 画面は動かさない） */
    function updateLinkPickerActive(scroll) {
        var p = S.linkPicker;
        var rows = p.list.children;
        for (var i = 0; i < rows.length; i++) {
            rows[i].setAttribute('aria-selected', i === p.index ? 'true' : 'false');
            rows[i].classList.toggle('canvas-link-picker-item--active', i === p.index);
        }
        var act = rows[p.index];
        if (!act) { p.search.removeAttribute('aria-activedescendant'); return; }
        p.search.setAttribute('aria-activedescendant', act.id);
        if (scroll) {
            var top = act.offsetTop, bottom = top + act.offsetHeight;
            if (top < p.list.scrollTop) { p.list.scrollTop = top; }
            else if (bottom > p.list.scrollTop + p.list.clientHeight) { p.list.scrollTop = bottom - p.list.clientHeight; }
        }
    }

    /** 候補を選んだ: 右クリックした所に置く / 元から矢印でつないで置く（1 回の undo）。置いたものを選ぶ */
    function chooseLinkCandidate(c) {
        var p = S && S.linkPicker;
        if (!p || !c || !FRACTAL_LINK_RE.test(String(c.url))) { return; }
        var t = p.target;
        closeLinkPicker(false);
        if (t.mode === 'point') {
            addLinkCards([c.url], t.world);
            S.dom.root.focus({ preventScroll: true });
            return;
        }
        createConnected(t, 'link', { link: c.url });
    }

    /**
     * ポップアップが出ている間のキー（いつも true — ほかへは回さない）: ↑↓（PageUp / PageDown は 10 行）で選ぶ、Enter で置く、Esc で閉じる、
     * Tab で検索欄と「サブページも含める」を行き来する。文字の入力・カーソル移動・文字の undo / コピー・Space（チェックの切り替え）は
     * 検索欄・チェックのもの（外 — VS Code の転送・Notes の document — にも流さない）。アプリのショートカット（Cmd+W・Cmd+Shift+P・
     * Ctrl+Tab・F1 など）は外へ通す。IME の変換中（確定の Enter・取り消しの Esc）は検索欄のもの
     */
    function onLinkPickerKey(e) {
        var p = S.linkPicker;
        if (e.isComposing || e.keyCode === 229) { e.stopPropagation(); return true; }
        var k = e.key;
        var n = Math.min(p.shown.length, LINK_PICKER_MAX_ROWS);
        if (k === 'Escape') { consumeKey(e); closeLinkPicker(); return true; }
        if (k === 'ArrowDown' || k === 'ArrowUp') {
            consumeKey(e);
            if (n) { p.index = k === 'ArrowDown' ? (p.index + 1) % n : (p.index + n - 1) % n; updateLinkPickerActive(true); }
            return true;
        }
        if ((k === 'PageDown' || k === 'PageUp') && !e.metaKey && !e.ctrlKey) {
            consumeKey(e);
            if (n) { p.index = Math.max(0, Math.min(n - 1, p.index + (k === 'PageDown' ? 10 : -10))); updateLinkPickerActive(true); }
            return true;
        }
        if (k === 'Enter') {
            consumeKey(e);
            if (n) { chooseLinkCandidate(p.shown[p.index]); }
            return true;
        }
        if (k === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
            consumeKey(e);
            (document.activeElement === p.search ? p.sub : p.search).focus({ preventScroll: true });
            return true;
        }
        var appMod = IS_MAC ? e.metaKey : e.ctrlKey;
        var key = String(k || '').toLowerCase();
        var passToApp = (appMod && !EDIT_OWNED_MOD_KEYS[key]) || (e.ctrlKey && key === 'tab') || /^f\d{1,2}$/.test(key);
        if (!passToApp) { e.stopPropagation(); }
        return true;
    }

    // ── 右クリックのメニュー（round2 D4: 線のメニュー / D5:「リンクを置く…」）──
    //   §7.6 の menu の形（つなぐ先の候補と同じ見た目）。開いている間のキーはメニューだけが受ける（↑↓ ←→・Tab・Home / End で選ぶ、
    //   Enter / Space で決める、Esc で閉じる）。外のクリック・ホイールで閉じる。選ぶと閉じて、その操作を 1 回の undo で

    /**
     * entries: { id, label, action, role?: 'menuitemcheckbox' | 'menuitemradio', checked?: 'true' | 'false' | 'mixed', icon?, preview?: [key, value],
     *   swatch?: hex | null（色の見本 — null = 既定の色）, danger? } / { header: 文字 } / { sep: true } / { row: [entry…], label }（横に並べる）
     */
    function openContextMenu(kind, label, entries, clientX, clientY) {
        closeContextMenu(false);
        var menu = el('div', 'canvas-context-menu', { role: 'menu', 'aria-label': label, 'data-menu-kind': kind });
        var buttons = [], actions = [];
        function addButton(parent, en) {
            var isSwatch = en.swatch !== undefined;
            var b = el('button', 'canvas-context-menu-item' + (isSwatch ? ' canvas-context-menu-swatch' : '') + (en.danger ? ' canvas-context-menu-item--danger' : ''), {
                type: 'button', role: en.role || 'menuitem', tabindex: '-1', 'data-canvas-menu': en.id
            });
            if (en.checked !== undefined) { b.setAttribute('aria-checked', en.checked); }
            if (isSwatch) {
                b.setAttribute('aria-label', en.label);
                b.setAttribute('title', en.label);
                if (en.swatch) { b.style.background = en.swatch; } else { b.classList.add('canvas-context-menu-swatch--default'); }
            } else {
                if (en.icon) { b.appendChild(iconEl(en.icon)); }
                else if (en.preview) { b.appendChild(strokePreview(en.preview[0], en.preview[1])); }
                var t = el('span', 'canvas-context-menu-label');
                t.textContent = en.label;
                b.appendChild(t);
            }
            var i = buttons.length;
            b.addEventListener('click', function (ev) { ev.preventDefault(); runContextMenuItem(i); });
            b.addEventListener('pointermove', function () { if (S && S.ctxMenu && S.ctxMenu.index !== i) { focusContextMenuItem(i); } });
            parent.appendChild(b);
            buttons.push(b);
            actions.push(en.action);
        }
        entries.forEach(function (en) {
            if (en.sep) { menu.appendChild(el('div', 'canvas-context-menu-sep', { role: 'separator' })); return; }
            if (en.header) {
                var h = el('div', 'canvas-context-menu-header', { role: 'presentation' });
                h.textContent = en.header;
                menu.appendChild(h);
                return;
            }
            if (en.row) {
                var row = el('div', 'canvas-context-menu-row', { role: 'group', 'aria-label': en.label || '' });
                en.row.forEach(function (x) { addButton(row, x); });
                menu.appendChild(row);
                return;
            }
            addButton(menu, en);
        });
        S.dom.root.appendChild(menu);
        S.ctxMenu = { kind: kind, el: menu, items: buttons, actions: actions, index: 0 };
        placePopup(menu, clientX, clientY);
        focusContextMenuItem(0);
        updateFloatPanel();   // メニューが出ている間は浮くパネルを隠す（同じ操作が 2 か所に重ならない — round2 D14）
    }

    function focusContextMenuItem(i) {
        var m = S.ctxMenu;
        if (!m || !m.items[i]) { return; }
        m.index = i;
        m.items.forEach(function (b, j) { b.setAttribute('tabindex', j === i ? '0' : '-1'); });
        try { m.items[i].focus({ preventScroll: true }); } catch (err) { m.items[i].focus(); }
    }

    /** メニューを閉じる（何もしない）。restoreFocus !== false なら、メニューにあった focus を root へ戻す */
    function closeContextMenu(restoreFocus) {
        var m = S && S.ctxMenu;
        if (!m) { return; }
        S.ctxMenu = null;
        var hadFocus = m.el.contains(document.activeElement);
        if (m.el.parentNode) { m.el.parentNode.removeChild(m.el); }
        if (restoreFocus !== false && hadFocus) { S.dom.root.focus({ preventScroll: true }); }
        updateFloatPanel();
    }

    /** メニューの i 番目を決める: 閉じてから操作する（操作が focus を動かす — ラベルの編集欄・リンクのポップアップ） */
    function runContextMenuItem(i) {
        var m = S && S.ctxMenu;
        if (!m || typeof m.actions[i] !== 'function') { return; }
        var fn = m.actions[i];
        closeContextMenu(true);
        fn();
    }

    /** メニューが出ている間のキー（onConnectMenuKey と同じ決まり）。false = メニューを閉じたので、いつもどおり処理する */
    function onContextMenuKey(e) {
        var m = S.ctxMenu;
        if (e.isComposing || e.keyCode === 229) { e.stopPropagation(); return true; }
        var k = e.key, n = m.items.length;
        if (k === 'Shift' || k === 'Control' || k === 'Alt' || k === 'Meta') { return true; }
        var appMod = IS_MAC ? e.metaKey : e.ctrlKey;
        if (appMod || (e.ctrlKey && k === 'Tab') || /^F\d{1,2}$/.test(k)) { closeContextMenu(); return false; }
        consumeKey(e);
        if (k === 'ArrowDown' || k === 'ArrowRight' || (k === 'Tab' && !e.shiftKey)) { focusContextMenuItem((m.index + 1) % n); }
        else if (k === 'ArrowUp' || k === 'ArrowLeft' || k === 'Tab') { focusContextMenuItem((m.index + n - 1) % n); }
        else if (k === 'Home' || k === 'PageUp') { focusContextMenuItem(0); }
        else if (k === 'End' || k === 'PageDown') { focusContextMenuItem(n - 1); }
        else if (k === 'Enter' || k === ' ') { runContextMenuItem(m.index); }
        else if (k === 'Escape') { closeContextMenu(); }
        return true;
    }

    /** 線の右クリック（round2 D4）: その線を選び（選んでいる線の 1 本なら、その選択のまま全部に効く）、線のメニューを出す */
    function openEdgeMenu(edgeId, clientX, clientY) {
        if (!M.findEdge(S.doc, edgeId)) { return; }
        if (!S.selectedEdges[edgeId]) { setSelection([], [edgeId]); }
        var edges = selectedEdgeList();
        var entries = [
            { id: 'edge-start-arrow', role: 'menuitemcheckbox', checked: edgeEndPressed(edges, 'fromEnd'), icon: 'startArrow',
                label: msg('canvasEdgeStartArrow', 'Arrowhead at start'), action: function () { toggleEdgeEnd('fromEnd'); } },
            { id: 'edge-end-arrow', role: 'menuitemcheckbox', checked: edgeEndPressed(edges, 'toEnd'), icon: 'endArrow',
                label: msg('canvasEdgeEndArrow', 'Arrowhead at end'), action: function () { toggleEdgeEnd('toEnd'); } },
            { id: 'edge-reverse', icon: 'reverse', label: msg('canvasEdgeReverse', 'Reverse direction'), action: reverseSelectedEdges },
            { sep: true },
            { header: msg('canvasEdgeLineStyle', 'Line style') }
        ];
        edgeStrokeChoices().forEach(function (o) {
            if (o.key === 'width' && o.value === M.EDGE_WIDTHS[0]) { entries.push({ header: msg('canvasEdgeWidth', 'Width') }); }
            entries.push({
                id: 'edge-' + o.key + '-' + o.value, role: 'menuitemradio', checked: edgeStrokeState(edges, o.key, o.value), preview: [o.key, o.value],
                label: o.label, action: function () { setEdgeStroke(o.key, o.value); }
            });
        });
        var colors = [{
            id: 'edge-color-default', role: 'menuitemradio', swatch: null, checked: edgeColorState(edges, null),
            label: msg('canvasEdgeColorDefault', 'Default color'), action: function () { setEdgeColor(null); }
        }];
        R.palette().forEach(function (p) {
            colors.push({
                id: 'edge-color-' + p.name, role: 'menuitemradio', swatch: p.hex, checked: edgeColorState(edges, p.name),
                label: p.name, action: function () { setEdgeColor(p.name); }
            });
        });
        entries.push({ sep: true }, { header: msg('canvasColor', 'Color') }, { row: colors, label: msg('canvasColor', 'Color') }, { sep: true },
            { id: 'edge-edit-label', icon: 'label', label: msg('canvasEdgeEditLabel', 'Edit label'), action: function () { startEdgeEdit(edgeId); } },
            { id: 'edge-delete', icon: 'trash', danger: true, label: msg('canvasDelete', 'Delete'), action: deleteSelectedEdges });
        openContextMenu('edge', msg('canvasEdgeMenuLabel', 'Arrow'), entries, clientX, clientY);
    }

    /** 何も無い所・item の右クリック（round2 D5）:「リンクを置く…」（選ぶとその点に置くポップアップ） */
    function openCanvasMenu(clientX, clientY) {
        var world = toWorld(clientX, clientY);
        openContextMenu('canvas', msg('canvasMenuLabel', 'Canvas'), [
            { id: 'place-link', icon: 'link', label: msg('canvasPlaceLink', 'Place link…'),
                action: function () { openLinkPicker({ mode: 'point', world: world, clientX: clientX, clientY: clientY }); } }
        ], clientX, clientY);
    }

    /**
     * viewport の右クリック: 線の上 = 線のメニュー、ほか = 「リンクを置く…」。文字の編集中（付箋・ラベルの編集欄）は既定のメニュー
     * （コピー・貼り付け）のまま。読み取り専用では出さない（既定のメニュー）
     */
    function onContextMenu(e) {
        var t = e.target;
        if (t && t.closest && t.closest('[contenteditable]:not([contenteditable="false"]), textarea, input')) { return; }
        if (S.readOnly) { return; }
        e.preventDefault();
        e.stopPropagation();
        closeConnectMenu();
        closeLinkPicker(false);
        S.dom.palettePop.hidden = true;
        showEdgeStylePop(false);
        var eg = t && t.closest ? t.closest('.canvas-edge') : null;
        if (eg) { openEdgeMenu(eg.getAttribute('data-edge-id'), e.clientX, e.clientY); return; }
        openCanvasMenu(e.clientX, e.clientY);
    }

    /** 出ている候補・メニュー・ポップアップを全部閉じる（何も作らない — undo / redo・外の変更・ホイール） */
    function closePopups() {
        closeConnectMenu();
        closeContextMenu();
        closeLinkPicker();
        closeFloatPop(false);
        if (S.dom.edgeStylePop) { showEdgeStylePop(false); }
    }

    // ── 浮くパネル（round2 D14）──
    //   選んだものの上（上に余地が無ければ下）に浮く、選んだものでできる操作だけのパネル（FLOAT_OPS_BY_KIND — 複数を選んだら全部に
    //   できるものだけ）。操作はヘッダーの toolbar・線のメニューと同じ関数（setColor・bringSelectionToFront・deleteSelection・
    //   toggleEdgeEnd・setEdgeStroke・setEdgeColor・startEdit・startEdgeEdit・openLink・openFileCard）。ヘッダーの toolbar はそのまま。
    //   - パン・ズーム・ホイールに付いていく（applyView のたびに出し直す）。選んだものが画面の外なら出さない
    //   - 動かす・大きさを変える・範囲選択・矢印を引く・文字を書く間と、つなぐ候補・リンクのポップアップ・右クリックのメニューが
    //     出ている間は隠す（floatPanelBlocked）
    //   - 押しても focus は canvas のまま（mousedown を止める — 続けて Delete・Cmd+Z・矢印が canvas に効く）。キーボードでは
    //     ヘッダーの toolbar から Tab で入り（role=toolbar・Tab の止まる所は 1 つ）、←→ で動き、Enter / Space で押し、↓ で選択肢を開き、
    //     Esc で canvas に戻る。どのボタンも名前（aria-label）と tooltip（title）を持つ
    //   - 文字は i18n の名前だけ（選んだものの文字・名前は入れない — textContent / 属性だけ）

    /** 浮くパネルを隠す間か: 文字を書いている・候補 / メニュー / ポップアップが出ている・動かしている（パンは付いていく） */
    function floatPanelBlocked() {
        if (S.editing || S.connectMenu || S.linkPicker || S.ctxMenu) { return true; }
        var d = S.drag;
        if (!d) { return false; }
        if (d.mode === 'move') { return !!d.started; }      // 押しただけ（クリック）では隠さない
        if (d.mode === 'connect') { return !!d.moved; }     // 青丸のクリック（D13）も同じ
        return d.mode !== 'pan';                            // 大きさの変更・範囲選択
    }

    /** list のうち pred を満たすもの: 全部 'true'・一部 'mixed'・無い 'false'（押した状態 — ヘッダーの toolbar の edgeEndPressed と同じ形） */
    function pressedState(list, pred) {
        var on = list.filter(pred).length;
        return list.length && on === list.length ? 'true' : (on ? 'mixed' : 'false');
    }

    function isColorable(it) { return it.type === 'sticky' || it.type === 'shape'; }

    /** 選んだもの（items・edges）でできる操作の id（FLOAT_GROUPS の並び）。複数なら全部にできるもの、読み取り専用は中身を変えないもの */
    function floatPanelOpIds(items, edges) {
        var kinds = items.map(function (it) { return M.isKnownItemType(it.type) ? it.type : 'unknown'; });
        if (edges.length) { kinds.push('edge'); }
        if (!kinds.length) { return []; }
        var single = items.length + edges.length === 1;
        var out = [];
        FLOAT_GROUPS.forEach(function (g) {
            g.forEach(function (id) {
                if (FLOAT_SINGLE_OPS[id] && !single) { return; }
                if (S.readOnly && !FLOAT_READONLY_OPS[id]) { return; }
                if (kinds.every(function (k) { return FLOAT_OPS_BY_KIND[k].indexOf(id) >= 0; })) { out.push(id); }
            });
        });
        return out;
    }

    /** 操作 id のボタンの見え方（名前・icon・押した状態・押せるか・色の見本）。状態は選んだもの全部から（ヘッダーの toolbar と同じ判定） */
    function floatOpView(id, items, edges) {
        var v = { id: id };
        switch (id) {
            case 'shape-rect': case 'shape-ellipse': case 'shape-diamond': {
                var kind = id.slice(6);
                v.icon = kind;
                v.label = kind === 'rect' ? msg('canvasAddRect', 'Rectangle') : (kind === 'ellipse' ? msg('canvasAddEllipse', 'Ellipse') : msg('canvasAddDiamond', 'Diamond'));
                v.pressed = pressedState(items.filter(function (it) { return it.type === 'shape'; }), function (it) { return (it.shape || 'rect') === kind; });
                break;
            }
            case 'color': {
                var colored = items.filter(isColorable)[0];
                v.label = msg('canvasColor', 'Color');
                v.popover = true;
                v.swatch = (colored && R.colorHex(colored.color)) || '';
                break;
            }
            case 'front':
                v.icon = 'front'; v.label = msg('canvasBringToFront', 'Bring to front');
                v.disabled = M.isFrontmost(S.doc, items.map(function (it) { return it.id; }));
                break;
            case 'back':
                v.icon = 'back'; v.label = msg('canvasSendToBack', 'Send to back');
                v.disabled = M.isBackmost(S.doc, items.map(function (it) { return it.id; }));
                break;
            case 'delete': v.icon = 'trash'; v.label = msg('canvasDelete', 'Delete'); v.danger = true; break;
            case 'rename': v.icon = 'label'; v.label = msg('canvasRenameFrame', 'Rename'); break;
            case 'open': v.icon = 'open'; v.label = msg('canvasOpen', 'Open'); break;
            case 'open-tab': v.icon = 'openTab'; v.label = msg('canvasOpenInNewTab', 'Open in new tab'); break;
            case 'edge-start-arrow':
                v.icon = 'startArrow'; v.label = msg('canvasEdgeStartArrow', 'Arrowhead at start'); v.pressed = edgeEndPressed(edges, 'fromEnd');
                break;
            case 'edge-end-arrow':
                v.icon = 'endArrow'; v.label = msg('canvasEdgeEndArrow', 'Arrowhead at end'); v.pressed = edgeEndPressed(edges, 'toEnd');
                break;
            case 'edge-reverse': v.icon = 'reverse'; v.label = msg('canvasEdgeReverse', 'Reverse direction'); break;
            case 'edge-style': v.icon = 'lineStyle'; v.label = msg('canvasEdgeLineStyle', 'Line style'); v.popover = true; break;
            case 'edge-width': v.icon = 'lineWidth'; v.label = msg('canvasEdgeWidth', 'Width'); v.popover = true; break;
            case 'edge-color':
                v.label = msg('canvasColor', 'Color'); v.popover = true;
                v.swatch = (edges[0] && R.colorHex(edges[0].color)) || '';   // '' = 既定の色（線の色の丸）
                break;
            case 'edge-label': v.icon = 'label'; v.label = msg('canvasEdgeEditLabel', 'Edit label'); break;
        }
        return v;
    }

    /** 浮くパネルを今の選択に合わせる（中身・状態・位置。隠す間・できる操作が無い・画面の外なら隠す） */
    function updateFloatPanel() {
        if (!S || !S.dom || !S.dom.floatPanel) { return; }
        var items = selectedItems(), edges = selectedEdgeList();
        var ids = floatPanelBlocked() ? [] : floatPanelOpIds(items, edges);
        if (!ids.length) { hideFloatPanel(); return; }
        var views = ids.map(function (id) { return floatOpView(id, items, edges); });
        // 選んだもの・操作・状態が変わったときだけ作り直す（パン・ズームは位置だけ）
        var sig = (S.readOnly ? 'r' : 'w') + '#' + items.map(function (it) { return it.id; }).join(',') + '#' +
            edges.map(function (e) { return e.id; }).join(',') + '#' +
            views.map(function (v) { return [v.id, v.pressed || '', v.disabled ? 1 : 0, v.swatch || ''].join(':'); }).join('|');
        if (sig !== S.floatSig) { buildFloatPanel(views, sig); }
        S.dom.floatPanel.hidden = false;
        if (!positionFloatPanel(items, edges)) { hideFloatPanel(); }
    }

    /** 隠す。パネルに focus があったら canvas（root）へ（body に落ちると Delete・Cmd+Z が canvas に届かない） */
    function hideFloatPanel() {
        var panel = S.dom.floatPanel;
        closeFloatPop(false);
        if (panel.hidden) { return; }
        var hadFocus = panel.contains(document.activeElement);
        panel.hidden = true;
        if (hadFocus) { S.dom.root.focus({ preventScroll: true }); }
    }

    /** パネルのボタンを作り直す（群の間に区切り）。focus のあったボタン（選択肢の中ならそのボタン）は作り直した同じ操作へ */
    function buildFloatPanel(views, sig) {
        var panel = S.dom.floatPanel, pop = S.dom.floatPop;
        var ae = document.activeElement;
        var focusOp = null;
        if (ae && panel.contains(ae)) { focusOp = pop.contains(ae) ? (S.floatPop ? S.floatPop.op : null) : ae.getAttribute('data-float-op'); }
        closeFloatPop(false);
        while (panel.firstChild && panel.firstChild !== pop) { panel.removeChild(panel.firstChild); }
        var byId = {};
        views.forEach(function (v) { byId[v.id] = v; });
        var first = true;
        FLOAT_GROUPS.forEach(function (g) {
            var group = g.filter(function (id) { return byId[id]; });
            if (!group.length) { return; }
            if (!first) { panel.insertBefore(el('span', 'canvas-float-sep', { 'aria-hidden': 'true' }), pop); }
            first = false;
            group.forEach(function (id) { panel.insertBefore(floatButton(byId[id]), pop); });
        });
        S.floatSig = sig;
        // Tab の止まる所（roving tabindex）: focus のあった操作・前に止まっていた操作（押せなくなったら隣の押せるボタン）、無ければ最初
        var stop = nearestFloatButton(focusOp || S.floatRoving) || floatPanelButtons()[0] || null;
        setFloatRoving(stop);
        if (focusOp) {
            // キーボードで押したボタンが押せなくなった（もう一番手前 など）: 隣の押せるボタンへ（パネルの中で続けられる）。無ければ root
            if (stop) { stop.focus({ preventScroll: true }); } else { S.dom.root.focus({ preventScroll: true }); }
        }
    }

    /** op のボタン。押せなければ並びの次（無ければ前）の押せるボタン。op のボタンが無ければ null */
    function nearestFloatButton(op) {
        var all = Array.prototype.slice.call(S.dom.floatPanel.querySelectorAll('.canvas-float-btn'));
        var i = -1;
        for (var j = 0; j < all.length; j++) { if (all[j].getAttribute('data-float-op') === op) { i = j; break; } }
        if (i < 0) { return null; }
        for (var a = i; a < all.length; a++) { if (!all[a].disabled) { return all[a]; } }
        for (var b = i - 1; b >= 0; b--) { if (!all[b].disabled) { return all[b]; } }
        return null;
    }

    /** 1 つのボタン（名前は aria-label と title — 文字の glyph が無いので読み上げにも tooltip にも名前を渡す） */
    function floatButton(v) {
        var b = el('button', 'canvas-float-btn' + (v.danger ? ' canvas-float-btn--danger' : ''), {
            type: 'button', tabindex: '-1', 'data-float-op': v.id, title: v.label, 'aria-label': v.label
        });
        if (v.pressed !== undefined) { b.setAttribute('aria-pressed', v.pressed); }
        if (v.popover) { b.setAttribute('aria-haspopup', 'true'); b.setAttribute('aria-expanded', 'false'); }
        if (v.disabled) { b.disabled = true; }
        if (v.icon) {
            b.appendChild(iconEl(v.icon));
        } else {
            // 色のボタン: 今の色の丸（色は検査した hex だけ — CanvasRender.colorHex。'' = 既定の色）
            var dot = el('span', 'canvas-float-dot' + (v.swatch ? '' : ' canvas-float-dot--default'), { 'aria-hidden': 'true' });
            if (v.swatch) { dot.style.background = v.swatch; }
            b.appendChild(dot);
        }
        return b;
    }

    /** 押せるパネルのボタン（並び順。選択肢の中は入れない） */
    function floatPanelButtons() {
        return Array.prototype.filter.call(S.dom.floatPanel.querySelectorAll('.canvas-float-btn'), function (b) { return !b.disabled; });
    }

    function floatPanelButton(op) {
        var list = S.dom.floatPanel.querySelectorAll('.canvas-float-btn');
        for (var i = 0; i < list.length; i++) { if (list[i].getAttribute('data-float-op') === op) { return list[i]; } }
        return null;
    }

    /** Tab の止まる所を b にする（ほかは tabindex -1） */
    function setFloatRoving(b) {
        var list = S.dom.floatPanel.querySelectorAll('.canvas-float-btn');
        for (var i = 0; i < list.length; i++) { list[i].setAttribute('tabindex', list[i] === b ? '0' : '-1'); }
        S.floatRoving = b ? b.getAttribute('data-float-op') : null;
    }

    /**
     * 選んだもの（items・edges）の画面の上の外接矩形（client 座標）。矢印は線の両端と真ん中（曲線の頂点）・ラベル、フレームは枠の上の
     * 名前も入れる（名前の上に出す）。無ければ null
     */
    function selectionClientRect(items, edges) {
        var b = null;
        function add(x, y) {
            if (!isFinite(x) || !isFinite(y)) { return; }
            if (!b) { b = { minX: x, minY: y, maxX: x, maxY: y }; return; }
            b.minX = Math.min(b.minX, x); b.maxX = Math.max(b.maxX, x);
            b.minY = Math.min(b.minY, y); b.maxY = Math.max(b.maxY, y);
        }
        items.forEach(function (it) {
            var x = Number(it.x), y = Number(it.y);
            add(x, y);
            add(x + Number(it.w), y + Number(it.h));
        });
        if (edges.length) {
            var geoms = R.edgeGeometries(S.doc);
            edges.forEach(function (e) {
                var g = geoms[e.id];
                if (!g) { return; }
                add(g.x1, g.y1);
                add(g.x2, g.y2);
                add(g.mx, g.my);
                if (e.label) { add(g.mx, g.my - EDGE_LABEL_RISE); }
            });
        }
        if (!b) { return null; }
        var tl = toClient({ x: b.minX, y: b.minY }), br = toClient({ x: b.maxX, y: b.maxY });
        var r = { left: tl.x, top: tl.y, right: br.x, bottom: br.y };
        items.forEach(function (it) {
            var entry = it.type === 'frame' ? S.itemCache[it.id] : null;
            var lab = entry ? entry.el.querySelector('.canvas-frame-label') : null;
            var lr = lab ? lab.getBoundingClientRect() : null;
            if (lr && (lr.width || lr.height)) {
                r.left = Math.min(r.left, lr.left); r.top = Math.min(r.top, lr.top);
                r.right = Math.max(r.right, lr.right); r.bottom = Math.max(r.bottom, lr.bottom);
            }
        });
        return r;
    }

    /**
     * パネルを選んだものの上（viewport の上に余地が無ければ下、どちらにも無ければ viewport の上の端）に、選んだものの真ん中に
     * そろえて出す（viewport の中に収める）。1 つの item を選んでいるときは上下の青丸を隠さない間をあける。選んだものが画面の外なら false
     */
    function positionFloatPanel(items, edges) {
        var panel = S.dom.floatPanel;
        var r = selectionClientRect(items, edges);
        var vr = viewportRect();
        if (!r || !vr.width || !vr.height || r.right < vr.left || r.left > vr.right || r.bottom < vr.top || r.top > vr.bottom) { return false; }
        var rr = S.dom.root.getBoundingClientRect();
        var pw = panel.offsetWidth, ph = panel.offsetHeight, m = FLOAT_PANEL_MARGIN;
        var gap = items.length === 1 && !S.readOnly ? FLOAT_PANEL_GAP_HANDLES : FLOAT_PANEL_GAP;
        var side = 'above', top = r.top - gap - ph;
        if (top < vr.top + m) {
            if (r.bottom + gap + ph <= vr.bottom - m) { side = 'below'; top = r.bottom + gap; }
            else { side = 'inside'; top = vr.top + m; }
        }
        var left = Math.max(vr.left + m, Math.min((r.left + r.right) / 2 - pw / 2, vr.right - m - pw));
        panel.style.left = Math.round(left - rr.left) + 'px';
        panel.style.top = Math.round(top - rr.top) + 'px';
        panel.setAttribute('data-side', side);
        positionFloatPop();
        return true;
    }

    /** パネルのボタンを押した（マウス = focus は canvas のまま・キーボード = e.detail 0 — focus はパネルの中） */
    function onFloatPanelClick(e) {
        if (!S) { return; }
        var viaKey = e.detail === 0;
        var t = e.target;
        var opt = t && t.closest ? t.closest('.canvas-float-option') : null;
        if (opt && S.floatPop) {
            var popOp = S.floatPop.op, value = opt.getAttribute('data-float-value');
            S.dom.palettePop.hidden = true;
            showEdgeStylePop(false);
            applyFloatPopValue(popOp, value);
            closeFloatPop(viaKey);
            settleFocusAfterFloatOp();
            return;
        }
        var b = t && t.closest ? t.closest('.canvas-float-btn') : null;
        if (!b || b.disabled) { return; }
        var id = b.getAttribute('data-float-op');
        S.dom.palettePop.hidden = true;
        showEdgeStylePop(false);
        if (FLOAT_POPOVERS[id]) {
            openFloatPop(id, b, viaKey);
            settleFocusAfterFloatOp();
            return;
        }
        closeFloatPop(false);
        runFloatOp(id);
        settleFocusAfterFloatOp();
    }

    /**
     * パネルの操作を走らせる（ヘッダーの toolbar・線のメニュー・ダブルクリックと同じ関数）。今の選択でできない操作（古いパネル）は何もしない。
     * どれも 1 回の undo（中身を変えるもの — change）
     */
    function runFloatOp(id) {
        var items = selectedItems(), edges = selectedEdgeList();
        if (floatPanelOpIds(items, edges).indexOf(id) < 0) { return; }
        var one = items[0];
        switch (id) {
            case 'shape-rect': case 'shape-ellipse': case 'shape-diamond': setShapeKind(id.slice(6)); break;
            case 'front': bringSelectionToFront(); break;
            case 'back': sendSelectionToBack(); break;
            case 'delete': deleteSelection(); break;
            case 'rename': startEdit(one.id); break;   // フレームの名前（ダブルクリックと同じ編集）
            case 'open': if (one.type === 'link') { openLink(one.link, false); } else if (one.type === 'file') { openFileCard(one); } break;
            case 'open-tab': openLink(one.link, true); break;
            case 'edge-start-arrow': toggleEdgeEnd('fromEnd'); break;
            case 'edge-end-arrow': toggleEdgeEnd('toEnd'); break;
            case 'edge-reverse': reverseSelectedEdges(); break;
            case 'edge-label': startEdgeEdit(edges[0].id); break;
        }
    }

    /** 選択肢を選んだ: 色（付箋・図形）・線の色・線の種類・太さ（線のメニュー・ヘッダーの toolbar と同じ関数。1 回の undo） */
    function applyFloatPopValue(op, value) {
        if (floatPanelOpIds(selectedItems(), selectedEdgeList()).indexOf(op) < 0) { return; }
        if (op === 'color') { setColor(value); }
        else if (op === 'edge-color') { setEdgeColor(value || null); }
        else if (op === 'edge-style') { setEdgeStroke('style', value); }
        else if (op === 'edge-width') { setEdgeStroke('width', value); }
    }

    /**
     * 押した後の focus: canvas の中（root・ヘッダー・パネル）にあればそのまま、ほか（body・外の面）なら root へ（続けて Delete・
     * Cmd+Z・矢印が効く）。文字の編集・ポップアップに入ったときはそちらのまま
     */
    function settleFocusAfterFloatOp() {
        if (!S || S.editing || S.connectMenu || S.linkPicker || S.ctxMenu) { return; }
        var ae = document.activeElement;
        if (ae && ae !== document.body && S.dom.root.contains(ae)) { return; }
        S.dom.root.focus({ preventScroll: true });
    }

    /** 選択肢（色・線の種類・太さ・線の色）の中身。押した状態は選んだもの全部から（線のメニューと同じ判定） */
    function floatPopChoices(op) {
        var items = selectedItems(), edges = selectedEdgeList();
        if (op === 'color') {
            var colorable = items.filter(isColorable);
            return R.palette().map(function (p) {
                return { value: p.name, label: p.name, swatch: p.hex, pressed: pressedState(colorable, function (it) { return it.color === p.name; }) };
            });
        }
        if (op === 'edge-color') {
            return [{ value: '', label: msg('canvasEdgeColorDefault', 'Default color'), swatch: '', pressed: edgeColorState(edges, null) }]
                .concat(R.palette().map(function (p) { return { value: p.name, label: p.name, swatch: p.hex, pressed: edgeColorState(edges, p.name) }; }));
        }
        var key = op === 'edge-style' ? 'style' : 'width';
        return edgeStrokeChoices().filter(function (o) { return o.key === key; }).map(function (o) {
            return { value: o.value, label: o.label, preview: [o.key, o.value], pressed: edgeStrokeState(edges, o.key, o.value) };
        });
    }

    /** 選択肢を出す（同じボタンをもう一度押したら閉じる）。キーボードで開いたら今の値（無ければ最初）に focus */
    function openFloatPop(op, trigger, viaKey) {
        var was = S.floatPop ? S.floatPop.op : null;
        closeFloatPop(false);
        if (was === op) {
            if (viaKey) { trigger.focus({ preventScroll: true }); }
            return;
        }
        var pop = S.dom.floatPop;
        pop.className = 'canvas-float-pop ' + (op === 'edge-style' || op === 'edge-width' ? 'canvas-float-pop--strokes' : 'canvas-float-pop--colors');
        pop.setAttribute('aria-label', trigger.getAttribute('aria-label') || '');
        pop.setAttribute('data-float-pop', op);
        floatPopChoices(op).forEach(function (c) {
            var swatch = c.swatch !== undefined;
            var b = el('button', 'canvas-float-option' + (swatch ? ' canvas-float-swatch' + (c.swatch ? '' : ' canvas-float-swatch--default') : ''), {
                type: 'button', tabindex: '-1', 'data-float-value': c.value, title: c.label, 'aria-label': c.label, 'aria-pressed': c.pressed
            });
            if (swatch && c.swatch) { b.style.background = c.swatch; }
            if (c.preview) { b.appendChild(strokePreview(c.preview[0], c.preview[1])); }
            pop.appendChild(b);
        });
        S.floatPop = { op: op };
        trigger.setAttribute('aria-expanded', 'true');
        pop.hidden = false;
        positionFloatPop();
        if (viaKey) { focusFloatPopCurrent(); }
    }

    /** 選択肢の今の値（押した状態 — 無ければ最初）に focus */
    function focusFloatPopCurrent() {
        var opts = floatPopOptions();
        var cur = opts.filter(function (b) { return b.getAttribute('aria-pressed') === 'true'; })[0] || opts[0];
        if (cur) { cur.focus({ preventScroll: true }); }
    }

    /** 選択肢を閉じる。focusTrigger（キーボード）・選択肢に focus があったなら、開いたボタンへ戻す（ボタンが無ければ root） */
    function closeFloatPop(focusTrigger) {
        var p = S && S.floatPop;
        if (!p) { return; }
        S.floatPop = null;
        var pop = S.dom.floatPop;
        var hadFocus = pop.contains(document.activeElement);
        pop.hidden = true;
        while (pop.firstChild) { pop.removeChild(pop.firstChild); }
        var trig = floatPanelButton(p.op);
        if (trig) { trig.setAttribute('aria-expanded', 'false'); }
        if ((focusTrigger || hadFocus) && trig && !trig.disabled && !S.dom.floatPanel.hidden) {
            trig.focus({ preventScroll: true });
            setFloatRoving(trig);
        } else if (hadFocus) {
            S.dom.root.focus({ preventScroll: true });
        }
    }

    function floatPopOptions() {
        return Array.prototype.slice.call(S.dom.floatPop.querySelectorAll('.canvas-float-option'));
    }

    /**
     * 選択肢をパネルの、選んだものから離れる側（パネルが上なら上・下なら下 — viewport に入らなければ反対の側）に、開いたボタンの
     * 真ん中にそろえて出す（viewport の中に収める）
     */
    function positionFloatPop() {
        var p = S.floatPop;
        var panel = S.dom.floatPanel, pop = S.dom.floatPop;
        var trig = p ? floatPanelButton(p.op) : null;
        if (!trig || panel.hidden) { return; }
        var pr = panel.getBoundingClientRect(), tr = trig.getBoundingClientRect(), vr = viewportRect();
        var pw = pop.offsetWidth, ph = pop.offsetHeight, gap = 6, m = FLOAT_PANEL_MARGIN;
        var aboveTop = pr.top - gap - ph, belowTop = pr.bottom + gap;
        var up = panel.getAttribute('data-side') !== 'below';
        if (up && aboveTop < vr.top + m && belowTop + ph <= vr.bottom - m) { up = false; }
        else if (!up && belowTop + ph > vr.bottom - m && aboveTop >= vr.top + m) { up = true; }
        var left = Math.max(vr.left + m, Math.min(tr.left + tr.width / 2 - pw / 2, vr.right - m - pw));
        pop.style.left = Math.round(left - pr.left - panel.clientLeft) + 'px';
        pop.style.top = Math.round((up ? aboveTop : belowTop) - pr.top - panel.clientTop) + 'px';
        pop.setAttribute('data-side', up ? 'above' : 'below');
    }

    /**
     * パネル（と選択肢）の中のキー。←→（選択肢の中は ↑↓ も）・Home / End で動く、↓ / ↑ で選択肢を開く、Esc で選択肢を閉じる /
     * canvas に戻る、Tab は Tab の順のまま（選択肢の中は閉じてボタンへ）、Enter / Space はボタンの押下（canvas の「文字を書く」・パンに
     * しない）。ほか（Delete・Cmd+Z・Cmd+矢印など）は canvas のショートカットのまま（root の onKeyDown）。IME の変換中は何もしない
     */
    function onFloatPanelKey(e) {
        if (!S || e.isComposing || e.keyCode === 229) { return; }
        var k = e.key;
        var inPop = !!(S.floatPop && S.dom.floatPop.contains(e.target));
        if (k === 'Escape') {
            consumeKey(e);
            if (S.floatPop) { closeFloatPop(true); } else { S.dom.root.focus({ preventScroll: true }); }
            return;
        }
        if (k === 'Tab') {
            if (inPop) { consumeKey(e); closeFloatPop(true); }
            return;
        }
        if (e.metaKey || e.ctrlKey || e.altKey) { return; }
        var step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[k];
        if (step !== undefined) {
            consumeKey(e);
            if (!inPop && (k === 'ArrowDown' || k === 'ArrowUp')) {
                // 選択肢を持つボタンの ↓ / ↑ は選択肢を開く（menu button と同じ）。ほかのボタンでは何もしない（選んだものを動かさない）
                var op = e.target && e.target.getAttribute ? e.target.getAttribute('data-float-op') : null;
                if (op && FLOAT_POPOVERS[op]) {
                    if (S.floatPop && S.floatPop.op === op) { focusFloatPopCurrent(); } else { openFloatPop(op, e.target, true); }
                }
                return;
            }
            moveFloatFocus(inPop, step, null);
            return;
        }
        if (k === 'Home' || k === 'End') { consumeKey(e); moveFloatFocus(inPop, 0, k === 'Home' ? 'first' : 'last'); return; }
        if (k === 'Enter' || k === ' ') { e.stopPropagation(); }
    }

    /** パネル（inPop = 選択肢）の中で focus を step 動かす（端から端へ回る）/ to = 'first' | 'last' */
    function moveFloatFocus(inPop, step, to) {
        var list = inPop ? floatPopOptions() : floatPanelButtons();
        if (!list.length) { return; }
        var i = list.indexOf(document.activeElement);
        var next = to === 'first' ? list[0] : (to === 'last' ? list[list.length - 1] : list[((i < 0 ? 0 : i + step) + list.length) % list.length]);
        next.focus({ preventScroll: true });
        if (!inPop) { setFloatRoving(next); }
    }

    // ── ポインタ操作 ──

    function itemElFrom(target) {
        var n = target && target.closest ? target.closest('.canvas-item') : null;
        return n && S.dom.itemsLayer.contains(n) ? n : null;
    }

    function onPointerDown(e) {
        if (S.editing && S.editing.el.contains(e.target)) { return; }
        if (S.editing) { commitEdit(); }
        S.dom.palettePop.hidden = true;
        showEdgeStylePop(false);
        S.dom.root.focus({ preventScroll: true });

        if (e.button === 1 || (e.button === 0 && S.spaceDown)) {
            e.preventDefault();
            S.drag = { mode: 'pan', sx: e.clientX, sy: e.clientY, vx: S.view.x, vy: S.view.y };
            S.dom.root.classList.add('canvas-root--panning');
            capture(e);
            return;
        }
        if (e.button !== 0) { return; }
        var t = e.target;

        var rh = t.closest && t.closest('.canvas-resize-handle');
        if (rh && !S.readOnly) {
            var rid = selectedIds()[0];
            var rit = M.findItem(S.doc, rid);
            if (rit) {
                e.preventDefault();
                S.drag = { mode: 'resize', dir: rh.getAttribute('data-dir'), id: rid, sx: e.clientX, sy: e.clientY,
                    orig: { x: rit.x, y: rit.y, w: rit.w, h: rit.h }, before: snapshot() };
                capture(e);
                updateFloatPanel();   // 大きさを変えている間は浮くパネルを隠す（round2 D14）
                return;
            }
        }
        var ch = t.closest && t.closest('.canvas-connect-handle');
        if (ch && !S.readOnly) {
            e.preventDefault();
            // round2 D12 / D13: どの辺の青丸か（クリックだけならその向きに足す候補を、この青丸の横に出す — onPointerUp）
            var hr = ch.getBoundingClientRect();
            S.drag = { mode: 'connect', from: ch.getAttribute('data-id'), side: ch.getAttribute('data-side') || 'right',
                handleRect: { left: hr.left, top: hr.top, right: hr.right, bottom: hr.bottom },
                sx: e.clientX, sy: e.clientY, moved: false };
            capture(e);
            return;
        }
        var eg = t.closest && t.closest('.canvas-edge');
        if (eg) {
            var eid = eg.getAttribute('data-edge-id');
            if (e.shiftKey) {
                if (S.selectedEdges[eid]) { delete S.selectedEdges[eid]; } else { S.selectedEdges[eid] = true; }
                renderSelectionClasses();
            } else {
                setSelection([], [eid]);
            }
            return;
        }
        var itemEl = itemElFrom(t);
        if (itemEl) {
            var id = itemEl.getAttribute('data-id');
            var it = M.findItem(S.doc, id);
            if (!it) { return; }
            if ((e.metaKey || e.ctrlKey) && it.type === 'link') {
                e.preventDefault();
                openLink(it.link, true);
                return;
            }
            if (e.shiftKey) {
                if (S.selected[id]) { delete S.selected[id]; renderSelectionClasses(); return; }
                S.selected[id] = true;
                renderSelectionClasses();
            } else if (!S.selected[id]) {
                setSelection([id]);
            } else if (Object.keys(S.selectedEdges).length) {
                S.selectedEdges = {};
                renderSelectionClasses();
            }
            e.preventDefault();
            if (S.readOnly) { return; }
            S.drag = { mode: 'move', sx: e.clientX, sy: e.clientY, started: false, ids: movingIds(), orig: {} };
            S.drag.ids.forEach(function (mid) {
                var m = M.findItem(S.doc, mid);
                if (m) { S.drag.orig[mid] = { x: m.x, y: m.y }; }
            });
            capture(e);
            return;
        }
        // 空いた所: 範囲選択
        e.preventDefault();
        var w = toWorld(e.clientX, e.clientY);
        S.drag = { mode: 'rubber', sx: e.clientX, sy: e.clientY, wx: w.x, wy: w.y, additive: e.shiftKey,
            base: e.shiftKey ? Object.assign({}, S.selected) : {} };
        if (!e.shiftKey) { setSelection([]); } else { updateFloatPanel(); }   // 範囲選択の間は浮くパネルを隠す（round2 D14）
        capture(e);
    }

    /** 動かす item: 選んだもの + 選んだフレームの中に収まっているもの */
    function movingIds() {
        var set = Object.assign({}, S.selected);
        selectedItems().forEach(function (f) {
            if (f.type !== 'frame') { return; }
            M.itemsInRect(S.doc, { x: f.x, y: f.y, w: f.w, h: f.h }, true).forEach(function (id) { set[id] = true; });
        });
        return Object.keys(set);
    }

    // setPointerCapture は使わない（capture すると click / dblclick の target が viewport に
    // 付け替わり、item のダブルクリックが「空いた所」に見える）。move / up は window で受ける
    function capture() { /* noop */ }

    function onPointerMove(e) {
        var d = S.drag;
        if (!d) { return; }
        if (d.mode === 'pan') {
            S.view.x = d.vx + (e.clientX - d.sx);
            S.view.y = d.vy + (e.clientY - d.sy);
            applyView();
        } else if (d.mode === 'move') {
            var mdx = e.clientX - d.sx, mdy = e.clientY - d.sy;
            if (!d.started) {
                if (Math.abs(mdx) < DRAG_THRESHOLD && Math.abs(mdy) < DRAG_THRESHOLD) { return; }
                d.started = true;
                d.before = snapshot();
                updateFloatPanel();   // 動かしている間は浮くパネルを隠す（round2 D14 — 離した render で戻る）
            }
            var dx = Math.round(mdx / S.view.scale), dy = Math.round(mdy / S.view.scale);
            var moved = {};
            d.ids.forEach(function (id) {
                var o = d.orig[id];
                if (o) { M.updateItem(S.doc, id, { x: o.x + dx, y: o.y + dy }); moved[id] = true; }
            });
            renderPositions(moved);
        } else if (d.mode === 'resize') {
            var rdx = (e.clientX - d.sx) / S.view.scale, rdy = (e.clientY - d.sy) / S.view.scale;
            var o2 = d.orig, MIN = 20;
            var x = o2.x, y = o2.y, w = o2.w, h = o2.h;
            if (d.dir.indexOf('e') >= 0) { w = Math.max(MIN, o2.w + rdx); }
            if (d.dir.indexOf('s') >= 0) { h = Math.max(MIN, o2.h + rdy); }
            if (d.dir.indexOf('w') >= 0) { w = Math.max(MIN, o2.w - rdx); x = o2.x + o2.w - w; }
            if (d.dir.indexOf('n') >= 0) { h = Math.max(MIN, o2.h - rdy); y = o2.y + o2.h - h; }
            M.updateItem(S.doc, d.id, { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) });
            var one = {}; one[d.id] = true;
            renderPositions(one);
        } else if (d.mode === 'connect') {
            var from = M.findItem(S.doc, d.from);
            if (!from) { return; }
            if (!d.moved && (Math.abs(e.clientX - d.sx) >= DRAG_THRESHOLD || Math.abs(e.clientY - d.sy) >= DRAG_THRESHOLD)) {
                d.moved = true;
                updateFloatPanel();   // 矢印を引いている間は浮くパネルを隠す（round2 D14）
            }
            drawTempLine(from, toWorld(e.clientX, e.clientY));
            markConnectTarget(connectTargetAt(e.clientX, e.clientY, d.from));
        } else if (d.mode === 'rubber') {
            var r = viewportRect();
            var x1 = Math.min(d.sx, e.clientX) - r.left, y1 = Math.min(d.sy, e.clientY) - r.top;
            var rb = S.dom.rubber;
            rb.hidden = false;
            rb.style.left = x1 + 'px';
            rb.style.top = y1 + 'px';
            rb.style.width = Math.abs(e.clientX - d.sx) + 'px';
            rb.style.height = Math.abs(e.clientY - d.sy) + 'px';
            var w2 = toWorld(e.clientX, e.clientY);
            var hit = M.itemsInRect(S.doc, { x: d.wx, y: d.wy, w: w2.x - d.wx, h: w2.y - d.wy }, false);
            S.selected = Object.assign({}, d.base);
            hit.forEach(function (id) { S.selected[id] = true; });
            S.selectedEdges = {};
            renderSelectionClasses();
        }
    }

    function connectTargetAt(cx, cy, fromId) {
        var list = document.elementsFromPoint ? document.elementsFromPoint(cx, cy) : [document.elementFromPoint(cx, cy)];
        for (var i = 0; i < list.length; i++) {
            var n = itemElFrom(list[i]);
            if (n && n.getAttribute('data-id') !== fromId) { return n; }
        }
        return null;
    }

    function markConnectTarget(n) {
        var prev = S.dom.itemsLayer.querySelectorAll('.canvas-item--connect-target');
        for (var i = 0; i < prev.length; i++) { if (prev[i] !== n) { prev[i].classList.remove('canvas-item--connect-target'); } }
        if (n) { n.classList.add('canvas-item--connect-target'); }
    }

    function onPointerUp(e) {
        var d = S.drag;
        S.drag = null;
        S.dom.root.classList.remove('canvas-root--panning');
        if (!d) { return; }
        if (d.mode === 'move' && d.started) {
            finishDirectChange(d.before);
        } else if (d.mode === 'resize') {
            finishDirectChange(d.before);
        } else if (d.mode === 'connect') {
            S.dom.tempLine.setAttribute('d', '');
            markConnectTarget(null);
            var clicked = !d.moved && Math.abs(e.clientX - d.sx) < DRAG_THRESHOLD && Math.abs(e.clientY - d.sy) < DRAG_THRESHOLD;
            if (clicked) {
                // round2 D13: 青丸をクリックしただけ — その向きに足すものの候補を青丸の横に出す（選ぶと Cmd+矢印と同じ置き方・つなぎ方。
                // 青丸の下に別の item があってもつながない。pointercancel では出さない）
                if (e.type === 'pointerup' && HANDLE_DIRS[d.side]) {
                    openDirectionMenu(d.from, HANDLE_DIRS[d.side], null, { rect: d.handleRect, side: d.side });
                }
            } else {
                var target = connectTargetAt(e.clientX, e.clientY, d.from);
                if (target) {
                    var to = target.getAttribute('data-id');
                    var edge = change(function () { return M.addEdge(S.doc, d.from, to); });
                    if (edge) { setSelection([], [edge.id]); }
                } else if (e.type === 'pointerup' && connectMenuAllowedAt(d, e.clientX, e.clientY)) {
                    // 何もない所で離した: そこに作るものの候補を出す（選ぶまで何も作らない。仮の線は出したまま）
                    openConnectMenu(d.from, e.clientX, e.clientY);
                }
            }
        } else if (d.mode === 'rubber') {
            S.dom.rubber.hidden = true;
            updateToolbar();
        }
        updateFloatPanel();   // ドラッグ・範囲選択の後に浮くパネルを戻す（round2 D14）
    }

    /** ドラッグ中に直接書き換えた doc を 1 回の undo にまとめる */
    function finishDirectChange(before) {
        if (!before) { return; }
        var after = snapshot();
        if (after !== before) { pushUndo(before); scheduleSave(); }
        render();
    }

    function onDblClick(e) {
        if (S.editing && S.editing.el.contains(e.target)) { return; }
        var eg = e.target.closest && e.target.closest('.canvas-edge');
        if (eg) { startEdgeEdit(eg.getAttribute('data-edge-id')); return; }
        var itemEl = itemElFrom(e.target);
        if (itemEl) {
            var it = M.findItem(S.doc, itemEl.getAttribute('data-id'));
            if (!it) { return; }
            if (it.type === 'link') { openLink(it.link, false); return; }
            if (it.type === 'file') { openFileCard(it); return; }   // round2 D3: host が files/ の中か確かめて開く
            startEdit(it.id);
            return;
        }
        if (e.target.closest && (e.target.closest('.canvas-overlay .canvas-selection-box'))) { return; }
        if (S.readOnly) { return; }
        var w = toWorld(e.clientX, e.clientY);
        var created = placeNewItem('sticky', {}, w);
        if (created) { startEdit(created.id); }
    }

    function onWheel(e) {
        e.preventDefault();
        // 動かすと候補・メニュー・ポップアップの下の点がずれる — 何も作らずに閉じる
        if (S.connectMenu || S.ctxMenu || S.linkPicker) { closePopups(); }
        var r = viewportRect();
        if (e.ctrlKey || e.metaKey) {
            // Mac のピンチは ctrlKey 付きの wheel。deltaY に比例した連続的な係数にする（mindmap と同じ考え方）
            var factor = Math.exp(-e.deltaY * 0.003);
            factor = Math.max(0.8, Math.min(1.25, factor));
            zoomAt(S.view.scale * factor, e.clientX - r.left, e.clientY - r.top);
            return;
        }
        var dx = e.deltaX, dy = e.deltaY;
        if (e.shiftKey && !dx) { dx = dy; dy = 0; }
        S.view.x -= dx;
        S.view.y -= dy;
        applyView();
    }

    // ── キーボード ──

    /** canvas が処理したキーは既定の動作も外の受け口（VS Code の webview の転送・Notes の document）も止める */
    function consumeKey(e) {
        e.preventDefault();
        e.stopPropagation();
    }

    function onKeyDown(e) {
        var mod = e.metaKey || e.ctrlKey;
        // 押している矢印（Cmd を押したまま 2 つの矢印 = 斜め — round2 D7）。押し続けの repeat の時刻は macOS の「押したまま」の根拠（arrowHeld）
        if (ARROW_DIRS[e.key]) {
            S.arrowsDown[e.key] = true;
            if (e.repeat) { S.arrowRepeatAt[e.key] = Date.now(); } else { delete S.arrowRepeatAt[e.key]; }
        }
        // ポップアップ・メニューが出ている間のキーはそれだけが受ける（false = 閉じたので、いつもどおり処理する）
        if (S.linkPicker && onLinkPickerKey(e)) { return; }
        if (S.ctxMenu && onContextMenuKey(e)) { return; }
        if (S.connectMenu && onConnectMenuKey(e)) { return; }
        // 浮くパネルの選択肢（色・線の種類など — マウスで開いて focus は canvas のまま）: Esc は選択肢だけを閉じる（選んだものは
        // 外さない — round2 D14。パネルの中に focus があるときの Esc は onFloatPanelKey）
        if (S.floatPop && e.key === 'Escape' && !S.editing && !(e.isComposing || e.keyCode === 229)) { consumeKey(e); closeFloatPop(false); return; }
        if (S.editing) {
            // IME の変換中（変換を確定する Enter・取り消す Escape）は編集を終えない（notes-file-panel.js の NFR-TKN-03 と同じ判定）
            if (e.isComposing || e.keyCode === 229) { e.stopPropagation(); return; }
            if (e.key === 'Escape' || (e.key === 'Enter' && (mod || S.editing.kind === 'edge'))) {
                consumeKey(e);
                commitEdit();
                return;
            }
            // 文字の入力・カーソル移動・文字の undo / コピーは編集欄のもの（外の面・VS Code に渡さない）。
            // それ以外のアプリのショートカット（Cmd+W・Cmd+Shift+P・Cmd+S・Ctrl+Tab・F1 など）は通す。
            // mac の Ctrl+文字 は文字の編集（行頭へ・1 文字消す など）なので編集欄のもの
            var appMod = IS_MAC ? e.metaKey : e.ctrlKey;
            var key = String(e.key || '').toLowerCase();
            var passToApp = (appMod && !EDIT_OWNED_MOD_KEYS[key]) || (e.ctrlKey && key === 'tab') || /^f\d{1,2}$/.test(key);
            if (!passToApp) { e.stopPropagation(); return; }
            // 閉じる・切り替えるショートカットでも書いた文字を残す（編集欄の blur を待たない）
            saveEditingTextNow();
            return;
        }
        var k = e.key;
        // IME の変換中（root に focus があるときは普通は来ない）は canvas の操作にしない（L-20261202-ime-composition-ends-edit）
        if (e.isComposing || e.keyCode === 229) { return; }
        if (k === ' ' && !mod) {
            S.spaceDown = true;
            S.dom.root.classList.add('canvas-root--space');
            e.preventDefault();
            return;
        }
        // undo / redo は canvas の履歴だけを動かす（VS Code に転送すると custom editor の 'undo' が TextDocument も戻す）
        if (mod && (k === 'z' || k === 'Z')) { consumeKey(e); if (e.shiftKey) { redo(); } else { undo(); } return; }
        if (mod && (k === 'y' || k === 'Y')) { consumeKey(e); redo(); return; }
        if (mod && (k === 'a' || k === 'A')) { consumeKey(e); setSelection(S.doc.items.map(function (it) { return it.id; })); return; }
        // コピー・切り取り・貼り付けは止めない（VS Code の Electron は keydown を止めて execCommand を返す — その往復が要る）
        if (mod && (k === 'c' || k === 'C')) { copySelection(); return; }
        if (mod && (k === 'x' || k === 'X')) {
            // 消すのは cut イベント（system clipboard へ書いた後 — onCut）。VS Code は cut を往復の後に返すので、ここで消すと
            // clipboard に何も書けない。cut イベントが来ない環境だけ、少し待ってから消す（中のクリップボードには写してある）
            var clip = copySelection();
            clearTimeout(S.cutFallbackTimer);
            S.cutFallbackTimer = 0;
            S.pendingCut = null;
            if (clip && !S.readOnly) {
                S.pendingCut = { clip: clip, deleted: false };
                S.cutFallbackTimer = setTimeout(function () {
                    if (!S) { return; }
                    S.cutFallbackTimer = 0;
                    if (S.pendingCut && S.pendingCut.clip === clip && !S.pendingCut.deleted) {
                        S.pendingCut.deleted = true;   // 遅れて来た cut でも clipboard には書く（onCut）
                        deleteSelection();
                    }
                }, CLIPBOARD_FALLBACK_MS);
            }
            return;
        }
        if (mod && (k === 'v' || k === 'V')) {
            // paste イベントが来なかったとき（system clipboard を読めない環境）は中のクリップボードを貼る。
            // 遅れて届いた paste が別の中身なら、onPaste がこの貼り付けを取り消してその中身を貼る（pasteFallback / revertFallbackPaste）
            clearTimeout(S.pasteFallbackTimer);
            S.pasteFallbackTimer = setTimeout(function () {
                if (!S) { return; }
                S.pasteFallbackTimer = 0;
                if (S.clipboard) { pasteFallback(); }
            }, CLIPBOARD_FALLBACK_MS);
            return;
        }
        // ズームは canvas の倍率だけ（VS Code に転送すると window 全体の拡大・縮小も起きる）
        if (mod && (k === '0')) { consumeKey(e); zoomCenter(1); return; }
        if (mod && (k === '=' || k === '+')) { consumeKey(e); zoomCenter(S.view.scale * 1.2); return; }
        if (mod && k === '-') { consumeKey(e); zoomCenter(S.view.scale / 1.2); return; }
        if (k === 'Delete' || k === 'Backspace') {
            if (S.readOnly) { return; }
            consumeKey(e);
            deleteSelection();
            return;
        }
        if (k === 'Escape') { setSelection([]); return; }
        if (k === 'Enter') {
            var ids = selectedIds();
            var eids = Object.keys(S.selectedEdges);
            if (ids.length === 1) { consumeKey(e); startEdit(ids[0]); }
            // 矢印を 1 本だけ選んでいれば、そのラベルを書く（round2 D7: Enter = 文字を書く）
            else if (!ids.length && eids.length === 1 && !S.readOnly) { consumeKey(e); startEdgeEdit(eids[0]); }
            return;
        }
        // Tab / Shift+Tab（round2 D7）: 次 / 前の item を選ぶ。キャンバスの面（root）に focus があるときだけ（ツールバーのボタンの間の
        // Tab はそのまま）。item が無ければ処理しない — focus の移動に任せる
        if (k === 'Tab' && !mod && !e.altKey) {
            if (!S.doc.items.length || e.target !== S.dom.root) { return; }
            consumeKey(e);
            selectNextItem(e.shiftKey ? -1 : 1);
            return;
        }
        if (ARROW_DIRS[k]) {
            // Cmd+矢印（Windows・Linux は Ctrl — round2 D7）: 選んだ 1 つの item からその向きに足す候補（処理しなければ外へ通す）
            if ((IS_MAC ? e.metaKey : e.ctrlKey) && !e.altKey) {
                if (onAddKey(e, k)) { consumeKey(e); }
                return;
            }
            // Option+矢印（round2 D7）: その向きのいちばん近い item を選ぶ
            if (e.altKey && !mod) {
                if (selectInDirection(k)) { consumeKey(e); }
                return;
            }
            if (mod) { return; }   // mac の Ctrl+矢印・Windows の Win+矢印は OS・アプリのもの
            var sel = selectedIds();
            if (!sel.length || S.readOnly) { return; }
            consumeKey(e);
            // round2 D7: 10px（Shift で 50px）。押し続けは 1 回の undo。選んだフレームの中の item も一緒に（moveByKey）
            var step = e.shiftKey ? KEY_STEP_SHIFT : KEY_STEP;
            moveByKey(sel, ARROW_DIRS[k].dx * step, ARROW_DIRS[k].dy * step, k, e.repeat);
        }
    }

    /**
     * 矢印キーで動かす（round2 D7）。押し続け（keydown の repeat）は最初の 1 回の undo にまとめる — 同じキー・同じ選択（sel）で、最初の 1 回が
     * 今も最後の 1 歩（undo の一番上がそのときの中身）のときだけ。それ以外（押し直し・間にほかの変更）は新しい 1 歩。
     * 動かすのはポインタで動かすのと同じく、選んだもの + 選んだフレームに収まっているもの（movingIds）。押し続けの間は最初の keydown で
     * 決めたものだけ（動いたフレームに入った item を巻き込まない — ポインタの移動も押した時に決める）
     */
    function moveByKey(sel, dx, dy, key, repeat) {
        var sig = sel.slice().sort().join('\u0000');
        var km = S.keyMove;
        if (repeat && km && km.key === key && km.sig === sig && S.undo.length && S.undo[S.undo.length - 1] === km.top) {
            M.moveItems(S.doc, km.ids, dx, dy);
            render();
            scheduleSave();
            return;
        }
        var ids = movingIds();
        var before = snapshot();
        M.moveItems(S.doc, ids, dx, dy);
        pushUndo(before);
        render();
        scheduleSave();
        S.keyMove = { key: key, sig: sig, top: before, ids: ids };
    }

    /**
     * Cmd+矢印（round2 D7）: 選んだ 1 つの item から k の向きに足すものの候補を出す。読み取り専用・選んでいるのが 1 つでなければ
     * 処理しない（false — キーは外へ通す）。押し続けの repeat は何もしない（出した候補はそのまま）
     */
    function onAddKey(e, k) {
        if (S.readOnly) { return false; }
        var ids = selectedIds();
        if (ids.length !== 1) { return false; }
        if (e.repeat) { return true; }
        return openDirectionMenu(ids[0], ARROW_DIRS[k], k);
    }

    /**
     * Option+矢印（round2 D7）: 選んでいるもの（無ければ画面の真ん中）から k の向きでいちばん近い item を選ぶ（中心がその向きにあるもの
     * のうち、向きの距離 + 横のずれ × 2 がいちばん小さいもの）。見える所まで画面を動かす。その向きに item が無ければ処理しない（false）
     */
    function selectInDirection(k) {
        var items = S.doc.items;
        if (!items.length) { return false; }
        var d = ARROW_DIRS[k];
        var sel = selectedIds();
        var b = sel.length ? M.getBounds(S.doc, sel) : null;
        var o = b ? { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 } : viewCenterWorld();
        var best = null, bestScore = Infinity;
        items.forEach(function (it) {
            if (S.selected[it.id]) { return; }
            var c = itemCenter(it);
            if (!c) { return; }
            var along = (c.x - o.x) * d.dx + (c.y - o.y) * d.dy;
            if (along <= 0) { return; }
            var score = along + 2 * (Math.abs((c.x - o.x) * d.dy) + Math.abs((c.y - o.y) * d.dx));
            if (score < bestScore) { bestScore = score; best = it; }
        });
        if (!best) { return false; }   // その向きに item が無い = 何もしていない（キーは外へ通す — L-20261202-key-routing-across-panes）
        setSelection([best.id], []);
        ensureWorldRectVisible(best);
        return true;
    }

    /** Tab / Shift+Tab（round2 D7）: items の並び（重なり順）の次 / 前の item を選ぶ（選んでいなければ最初 / 最後）。見える所まで画面を動かす */
    function selectNextItem(step) {
        var items = S.doc.items, n = items.length;
        if (!n) { return; }
        var idx = -1;
        items.forEach(function (it, i) { if (S.selected[it.id] && (idx < 0 || (step > 0 ? i > idx : i < idx))) { idx = i; } });
        var it = items[idx < 0 ? (step > 0 ? 0 : n - 1) : (idx + step + n) % n];
        setSelection([it.id], []);
        ensureWorldRectVisible(it);
    }

    function onKeyUp(e) {
        if (e.key === ' ') {
            S.spaceDown = false;
            S.dom.root.classList.remove('canvas-root--space');
        }
        if (ARROW_DIRS[e.key]) { delete S.arrowsDown[e.key]; }
        // macOS は Cmd を押している間に離したキーの keyup が来ない — Cmd / Ctrl を離したら押している矢印を忘れる
        if (e.key === 'Meta' || e.key === 'Control') { S.arrowsDown = {}; }
    }

    /** 「リンクを置く」の検索欄・チェックの中の clipboard（文字のコピー・切り取り・貼り付け）は検索欄のもの — canvas の操作にしない */
    function inLinkPicker(e) { return !!(S.linkPicker && e && e.target && S.linkPicker.el.contains(e.target)); }

    function onCopy(e) {
        if (S.editing || inLinkPicker(e)) { return; }
        var clip = copySelection();
        if (clip && e.clipboardData) {
            e.clipboardData.setData('text/plain', clip.text);
            e.preventDefault();
        }
    }

    /**
     * 切り取り: system clipboard へ書いてから消す（Cmd+X の keydown では消さない — VS Code の Electron は cut を往復の後に返す）。
     * 往復が fallback より遅く、先に消していたら、そのとき写した中身を書く（消した分を失わない）。Edit メニューの Cut もここに来る
     */
    function onCut(e) {
        if (S.editing || inLinkPicker(e)) { return; }
        clearTimeout(S.cutFallbackTimer);
        S.cutFallbackTimer = 0;
        var pending = S.pendingCut;
        S.pendingCut = null;
        var clip = copySelection();
        var fromSelection = !!clip;
        if (!clip && pending && pending.deleted) { clip = S.clipboard = pending.clip; }
        if (clip && e.clipboardData) {
            e.clipboardData.setData('text/plain', clip.text);
            e.preventDefault();
        }
        if (fromSelection && !S.readOnly) { deleteSelection(); }
    }

    function onPaste(e) {
        if (inLinkPicker(e)) { return; }
        clearTimeout(S.pasteFallbackTimer);
        S.pasteFallbackTimer = 0;
        // fallback（keydown から CLIPBOARD_FALLBACK_MS 後）で中のクリップボードをもう貼った後に、往復が遅れて届いた paste か
        var fb = S.pasteFallback;
        S.pasteFallback = null;
        var late = !!fb && Date.now() - fb.at < LATE_PASTE_WINDOW_MS;
        if (S.editing) {
            // contenteditable=true へ落ちた環境では HTML を入れない（プレーンテキストだけ）
            if (S.editing.el.getAttribute('contenteditable') !== 'plaintext-only' && e.clipboardData) {
                e.preventDefault();
                document.execCommand('insertText', false, e.clipboardData.getData('text/plain'));
            }
            return;
        }
        if (S.readOnly) { return; }
        var cd = e.clipboardData;
        if (!cd) { return; }
        e.preventDefault();
        // round2 D11: ツリーのコピー（検索結果の「ファイルをコピー」も同じ）→ リンクカード。読むのは呼び手（Notes の dispatcher が
        // host に頼み、host が canvasInsertLinks で返す）。true = 呼び手が処理した / 配列 = その場でリンクカード
        var clipLinks = typeof S.extractPasteLinks === 'function' ? S.extractPasteLinks(cd) : null;
        if (clipLinks) {
            if (late) { revertFallbackPaste(fb); }
            if (Array.isArray(clipLinks) && clipLinks.length) { addLinkCards(clipLinks, null); }
            return;
        }
        var files = [];
        if (cd.files && cd.files.length) { files = Array.prototype.slice.call(cd.files); }
        else if (cd.items) {
            Array.prototype.forEach.call(cd.items, function (item) {
                if (item.kind === 'file') { var f = item.getAsFile(); if (f) { files.push(f); } }
            });
        }
        if (files.length) {
            // 遅れて届いた中身がファイル（画像・ほかのファイル）: fallback で貼った中のクリップボードを取り消してから置く（両方を残さない）。
            // 画像は画像の item、ほかはファイルのカード（round2 D1）
            if (late) { revertFallbackPaste(fb); }
            handlePickedFiles(files, null);
            return;
        }
        var text = cd.getData('text/plain');
        if (S.clipboard && text === S.clipboard.text) {
            // fallback で同じ中身をもう貼った — 往復が遅れて届いた paste は捨てる（二重に貼らない）
            if (late) { return; }
            pasteInternal(S.clipboard.fragment);
            return;
        }
        if (text) {
            // 遅れて届いた中身が別の文字（別のクリップボード・パス・リンク）: fallback の貼り付けを取り消してからその中身を貼る
            if (late) { revertFallbackPaste(fb); }
            pasteText(text, null);
        }
        // 中身が空（system clipboard を読めなかった）: fallback で貼った中のクリップボードを残す
    }

    // ── D&D ──

    function onDragOver(e) {
        if (S.readOnly) { return; }
        e.preventDefault();
        if (e.dataTransfer) { e.dataTransfer.dropEffect = 'copy'; }
    }

    function onDrop(e) {
        if (S.readOnly) { return; }
        e.preventDefault();
        var dt = e.dataTransfer;
        if (!dt) { return; }
        var w = toWorld(e.clientX, e.clientY);
        if (typeof S.extractDropLinks === 'function') {
            var custom = S.extractDropLinks(dt, e);
            if (custom === true) { return; } // 呼び手が処理した（host への往復など）
            if (Array.isArray(custom) && custom.length) { addLinkCards(custom, w); return; }
        }
        if (dt.files && dt.files.length) {
            // 場所の分かる D&D（Electron 版の Finder — editor.js の __fractalFinderDrop）: パスの貼り付けと同じく host が場所から読む
            //（md・.out はリンクカード・画像は画像・ほかはファイルのカード。ツリーへの D&D と同じ考え方 — spec 20261119-1746 D4）。
            // フォルダは置かない
            var finder = window.__fractalFinderDrop;
            var located = finder && typeof finder.paths === 'function' ? finder.paths(dt) : null;
            if (located) {
                var dropped = located.filter(function (x) { return x && !x.isDir && x.path; }).map(function (x) { return x.path; });
                if (dropped.length) { pasteText(dropped.join('\n'), w); }
                return;
            }
            // 中身だけ届く D&D（VS Code 版の Finder・エクスプローラー）: 画像は画像の item、ほかはファイルのカード（round2 D1）
            handlePickedFiles(dt.files, w);
            return;
        }
        var text = dt.getData('text/uri-list') || dt.getData('text/plain');
        if (text) { pasteText(text.split(/\r?\n/).filter(function (l) { return l.charAt(0) !== '#'; }).join('\n'), w); }
    }

    // ── ツールバー ──

    function onToolbarClick(e) {
        var swatch = e.target.closest && e.target.closest('.canvas-color-swatch');
        if (swatch) {
            setColor(swatch.getAttribute('data-color'));
            S.dom.palettePop.hidden = true;
            return;
        }
        // round2 D4: ツールバーの「線の種類」の選択肢（選んだ矢印の線の種類・太さ — 1 回の undo）
        var opt = e.target.closest && e.target.closest('.canvas-edge-style-option');
        if (opt) {
            setEdgeStroke(opt.getAttribute('data-edge-key'), opt.getAttribute('data-edge-value'));
            showEdgeStylePop(false);
            // 隠した選択肢にあった focus は root へ（body に落ちると Delete・Cmd+Z が canvas に届かない）
            S.dom.root.focus({ preventScroll: true });
            return;
        }
        var b = e.target.closest && e.target.closest('[data-canvas-action]');
        if (!b || b.disabled) { return; }
        var a = b.getAttribute('data-canvas-action');
        if (S.editing) { commitEdit(); }
        var n = S.doc.items.length % 5;
        var c = viewCenterWorld();
        var at = { x: c.x + n * 16, y: c.y + n * 16 };
        if (a === 'add-sticky') { var st = placeNewItem('sticky', {}, at); if (st) { startEdit(st.id); } }
        else if (a === 'add-text') { var tx = placeNewItem('text', {}, at); if (tx) { startEdit(tx.id); } }
        else if (a === 'add-shape') { placeNewItem('shape', { shape: b.getAttribute('data-shape') || 'rect' }, at); }
        else if (a === 'add-frame') { placeNewItem('frame', { text: msg('canvasFrameDefaultName', 'Frame') }, at); }
        else if (a === 'add-image') { takePendingPick(S.dom.fileInput); S.dom.fileInput.value = ''; S.dom.fileInput.click(); }
        else if (a === 'add-file') { takePendingPick(S.dom.anyFileInput); S.dom.anyFileInput.value = ''; S.dom.anyFileInput.click(); }
        else if (a === 'color') { showEdgeStylePop(false); S.dom.palettePop.hidden = !S.dom.palettePop.hidden; }
        else if (a === 'front') { bringSelectionToFront(); }
        else if (a === 'back') { sendSelectionToBack(); }
        else if (a === 'delete') { deleteSelection(); }
        else if (a === 'edge-start-arrow') { toggleEdgeEnd('fromEnd'); }
        else if (a === 'edge-end-arrow') { toggleEdgeEnd('toEnd'); }
        else if (a === 'edge-reverse') { reverseSelectedEdges(); }
        else if (a === 'edge-style') { S.dom.palettePop.hidden = true; showEdgeStylePop(S.dom.edgeStylePop.hidden); }
        else if (a === 'undo') { undo(); }
        else if (a === 'redo') { redo(); }
        else if (a === 'zoom-in') { zoomCenter(S.view.scale * 1.2); }
        else if (a === 'zoom-out') { zoomCenter(S.view.scale / 1.2); }
        else if (a === 'zoom-reset') { zoomCenter(1); }
        else if (a === 'fit') { fitToScreen(); }
    }

    // ── ミニマップ ──

    function onMinimapPointer(e) {
        if (e.type === 'pointerdown') { S.miniDrag = true; try { S.dom.miniCanvas.setPointerCapture(e.pointerId); } catch (err) { /* noop */ } }
        if (!S.miniDrag || !S.miniTransform) { return; }
        if (e.type === 'pointerup') { S.miniDrag = false; return; }
        var r = S.dom.miniCanvas.getBoundingClientRect();
        var k = S.dom.miniCanvas.width / (r.width || 1);
        var px = (e.clientX - r.left) * k, py = (e.clientY - r.top) * k;
        var t = S.miniTransform;
        centerOn((px - t.ox) / t.scale, (py - t.oy) / t.scale);
        e.preventDefault();
    }

    // ── host からのメッセージ ──

    function onHostMessage(m) {
        if (!m || !S) { return; }
        switch (m.type) {
            case 'updateData': {
                var content = m.content;
                if (typeof content === 'string' && content === S.lastSentText) { return; }
                clearTimeout(S.saveTimer);
                S.saveTimer = 0;
                if (S.editing) { endEditDom(); }
                // 動かしている途中（移動・リサイズ・矢印・範囲選択・パン）はやめる — 続けると古い doc の位置を新しい doc に書き、
                // pointerup で古い snapshot を undo に積む（次の undo が外の変更を黙って戻す）
                cancelInteraction();
                load(content);
                S.undo = [];
                S.redo = [];
                render();
                break;
            }
            case 'canvasLinksResolved':
                onLinksResolved(m.results);
                break;
            case 'canvasRefreshLinks':
                S.linkInfo = {};
                S.linkPending = {};
                S.fileInfo = {};
                S.filePending = {};
                render();
                break;
            case 'canvasImageSaved':
                onImageSaved(m);
                break;
            case 'canvasFilesResolved':
                onFilesResolved(m.results);
                break;
            case 'canvasPastePathsResolved':
                onPastePathsResolved(m);
                break;
            case 'canvasInsertLinks': {
                var w = (typeof m.clientX === 'number' && typeof m.clientY === 'number') ? toWorld(m.clientX, m.clientY) : null;
                addLinkCards((m.urls || []).filter(function (u) { return FRACTAL_LINK_RE.test(String(u)); }), w);
                break;
            }
            case 'canvasImageBaseUri':
                S.imageBaseUri = m.uri ? String(m.uri) : '';
                render();
                break;
            // host の undo / redo（VS Code の Edit メニュー・custom editor の 'undo' を host が canvas の履歴へ回す）
            case 'canvasUndo':
                undo();
                break;
            case 'canvasRedo':
                redo();
                break;
            // round2 D5:「リンクを置く」のポップアップの候補（開いているポップアップの頼みへの返事だけ）
            case 'canvasLinkCandidates':
                onLinkCandidates(m);
                break;
        }
    }

    /** ポインタ操作の途中の状態を捨てる（外の変更で doc を読み直すとき） */
    function cancelInteraction() {
        S.drag = null;
        S.miniDrag = false;
        if (S.dom.rubber) { S.dom.rubber.hidden = true; }
        if (S.dom.tempLine) { S.dom.tempLine.setAttribute('d', ''); }
        markConnectTarget(null);
        // つなぐ先の候補・メニュー・ポップアップも閉じる（元の item・線が無くなっているかもしれない）
        closePopups();
        S.dom.root.classList.remove('canvas-root--panning');
    }

    // ── init ──

    function on(target, type, fn, opts) {
        target.addEventListener(type, fn, opts);
        S.listeners.push([target, type, fn, opts]);
    }

    function destroy() {
        if (!S) { return; }
        closeConnectMenu(false);
        closeContextMenu(false);
        closeLinkPicker(false);
        // 編集中の文字も保存する（タブを閉じる・ほかのファイルへ切り替える — 編集欄の blur を待たない）
        if (S.editing) {
            var ed = S.editing;
            var text = editedText(ed.el);
            endEditDom();
            if (!S.readOnly && M.isWritable(S.doc)) {
                if (ed.kind === 'item') { M.updateItem(S.doc, ed.id, { text: text }); } else { M.updateEdge(S.doc, ed.id, { label: text }); }
            }
        }
        clearTimeout(S.cutFallbackTimer);
        clearTimeout(S.pasteFallbackTimer);
        flushSave();
        S.listeners.forEach(function (l) { l[0].removeEventListener(l[1], l[2], l[3]); });
        if (S.resizeObserver) { S.resizeObserver.disconnect(); }
        clearTimeout(S.saveTimer);
        S = null;
    }

    /**
     * @param {object} opts
     *   container: HTMLElement / host: hostBridge / content: ファイルの中身（文字列 or オブジェクト）
     *   messages: i18n / imageBaseUri: 画像の相対パスの基点 URL / initialView: {x,y,scale}
     *   extractDropLinks(dataTransfer, event): D&D の独自 payload → fractal:// の配列（true なら処理済み）
     *   extractPasteLinks(clipboardData): 貼り付けの独自 payload（round2 D11: ツリーのコピー）→ fractal:// の配列（true なら処理済み）
     *   newCanvasDefaults: { id, title } — 空のファイル・id の無い中身の既定値（id = ファイル名 = In-App リンクの canvasId）
     */
    function init(opts) {
        if (S) { destroy(); }
        opts = opts || {};
        var container = opts.container || document.querySelector('.canvas-root') || document.body;
        S = {
            host: opts.host || window.hostBridge || null,
            messages: opts.messages || window.__canvasMessages || {},
            imageBaseUri: opts.imageBaseUri || window.__canvasImageBaseUri || '',
            extractDropLinks: opts.extractDropLinks || null,
            extractPasteLinks: opts.extractPasteLinks || null,
            newCanvasDefaults: (opts.newCanvasDefaults && typeof opts.newCanvasDefaults === 'object') ? opts.newCanvasDefaults : null,
            doc: null, readOnly: false, loadError: null,
            view: { x: 0, y: 0, scale: 1 },
            selected: {}, selectedEdges: {},
            undo: [], redo: [],
            itemCache: {}, linkInfo: {}, linkPending: {}, fileInfo: {}, filePending: {},
            imageRequests: {}, pasteRequests: {}, reqSeq: 0,
            editing: null, drag: null, clipboard: null, spaceDown: false,
            saveTimer: 0, pasteFallbackTimer: 0, cutFallbackTimer: 0, pendingCut: null, lastSentText: null,
            pasteFallback: null,   // Cmd+V の fallback で貼った 1 歩（pasteFallback — 遅れて届いた paste で取り消す）
            listeners: [], miniTransform: null, miniDrag: false,
            connectMenu: null,   // つなぐ先の候補（openConnectMenu — 矢印のハンドル / Cmd+矢印）
            ctxMenu: null,       // 右クリックのメニュー（openContextMenu — round2 D4 / D5）
            linkPicker: null,    // 「リンクを置く」のポップアップ（openLinkPicker — round2 D5）
            pendingPick: null,   // つなぐ候補の「画像」「ファイル」で開いたファイルの選択（pickFilesFor — round2 D6）
            keyMove: null,       // 矢印キーで動かした最後の 1 歩（押し続けを 1 回の undo に — moveByKey）
            arrowsDown: {}, arrowRepeatAt: {},   // 押している矢印キーと最後の押し続けの repeat の時刻（Cmd+2 つの矢印 = 斜め — round2 D7）
            floatSig: null,      // 浮くパネルの今の中身（選んだもの・操作・状態 — 変わったときだけ作り直す。round2 D14）
            floatPop: null,      // 浮くパネルの出ている選択肢 { op }（色・線の種類・太さ・線の色）
            floatRoving: null,   // 浮くパネルの Tab の止まる操作（roving tabindex）
            resizeObserver: null // viewport の大きさが変わったら浮くパネルを置き直す（Notes の側のパネルの開け閉め）
        };
        S.dom = buildDom(container);
        load(opts.content);

        var vp = S.dom.viewport;
        on(vp, 'pointerdown', onPointerDown);
        on(window, 'pointermove', onPointerMove);
        on(window, 'pointerup', onPointerUp);
        on(window, 'pointercancel', onPointerUp);
        on(vp, 'dblclick', onDblClick);
        on(vp, 'wheel', onWheel, { passive: false });
        on(vp, 'dragover', onDragOver);
        on(vp, 'drop', onDrop);
        on(vp, 'auxclick', function (e) { if (e.button === 1) { e.preventDefault(); } });
        on(vp, 'contextmenu', onContextMenu);
        on(S.dom.root, 'keydown', onKeyDown);
        on(S.dom.root, 'keyup', onKeyUp);
        on(S.dom.root, 'copy', onCopy);
        on(S.dom.root, 'cut', onCut);
        on(S.dom.root, 'paste', onPaste);
        on(S.dom.toolbar, 'click', onToolbarClick);
        on(S.dom.fileInput, 'change', function () { handleImageFiles(S.dom.fileInput.files, null, takePendingPick(S.dom.fileInput)); });
        on(S.dom.anyFileInput, 'change', function () { handlePickedFiles(S.dom.anyFileInput.files, null, takePendingPick(S.dom.anyFileInput)); });
        // ファイルを選ばずに閉じた（つなぐ候補の「画像」「ファイル」から開いたなら、何も置かない）
        on(S.dom.fileInput, 'cancel', function () { takePendingPick(S.dom.fileInput); });
        on(S.dom.anyFileInput, 'cancel', function () { takePendingPick(S.dom.anyFileInput); });
        on(S.dom.miniCanvas, 'pointerdown', onMinimapPointer);
        on(S.dom.miniCanvas, 'pointermove', onMinimapPointer);
        on(S.dom.miniCanvas, 'pointerup', onMinimapPointer);
        // round2 D14: 浮くパネル。押しても focus を取らない（mousedown の既定 = focus の移動を止める — canvas のキーが効くまま）。
        // ホイールは下の canvas へ（パネルの上でもパン・ズームする）。既定の右クリックのメニューは出さない
        var fp = S.dom.floatPanel;
        on(fp, 'mousedown', function (e) { e.preventDefault(); });
        on(fp, 'click', onFloatPanelClick);
        on(fp, 'keydown', onFloatPanelKey);
        on(fp, 'wheel', onWheel, { passive: false });
        on(fp, 'contextmenu', function (e) { e.preventDefault(); e.stopPropagation(); });
        // つなぐ先の候補の外を押した: 何も作らずに閉じる（capture — 押した所のいつもの処理より先に）
        on(window, 'pointerdown', function (e) {
            if (S && S.connectMenu && !S.connectMenu.el.contains(e.target)) { closeConnectMenu(); }
            // 右クリックのメニュー・「リンクを置く」のポップアップの外も同じ（round2 D4 / D5）
            if (S && S.ctxMenu && !S.ctxMenu.el.contains(e.target)) { closeContextMenu(); }
            if (S && S.linkPicker && !S.linkPicker.el.contains(e.target)) { closeLinkPicker(); }
            // 浮くパネルの選択肢も、パネルの外を押したら閉じる（round2 D14）
            if (S && S.floatPop && !S.dom.floatPanel.contains(e.target)) { closeFloatPop(false); }
        }, true);
        // webview から focus が出た・閉じる: 編集中の文字ごと保存する（D6）
        on(window, 'blur', function () { if (S) { S.spaceDown = false; S.arrowsDown = {}; saveEditingTextNow(); } });
        on(window, 'pagehide', function () { if (S) { saveEditingTextNow(); } });
        on(window, 'resize', function () { if (S) { scheduleMinimap(); updateFloatPanel(); } });
        if (typeof ResizeObserver === 'function') {
            S.resizeObserver = new ResizeObserver(function () { if (S) { updateFloatPanel(); } });
            S.resizeObserver.observe(S.dom.viewport);
        }

        if (S.host && typeof S.host.onMessage === 'function') { S.host.onMessage(onHostMessage); }

        render();
        if (opts.initialView && typeof opts.initialView.scale === 'number') {
            S.view = { x: Number(opts.initialView.x) || 0, y: Number(opts.initialView.y) || 0, scale: clampScale(opts.initialView.scale) };
            applyView();
        } else if (S.doc.items.length) {
            fitToScreen();
        }
        return api;
    }

    var api = {
        init: init,
        destroy: destroy,
        handleHostMessage: function (m) { onHostMessage(m); },
        /** 現在の doc（深いコピー） */
        getDoc: function () { return S ? M.clone(S.doc) : null; },
        isReadOnly: function () { return !!(S && S.readOnly); },
        getView: function () { return S ? { x: S.view.x, y: S.view.y, scale: S.view.scale } : null; },
        setView: function (v) { if (!S) { return; } S.view = { x: Number(v.x) || 0, y: Number(v.y) || 0, scale: clampScale(Number(v.scale) || 1) }; applyView(); },
        getSelection: function () { return S ? { items: selectedIds(), edges: Object.keys(S.selectedEdges) } : null; },
        /** item（無ければ矢印）を選んで viewport の真ん中に出す（検索の結果から開いたとき）。見つからなければ false */
        focusItem: function (id) { return S ? focusItem(id) : false; },
        /** 画面座標にリンクカードを置く（D&D の受け口から使う） */
        addLinksAt: function (urls, clientX, clientY) {
            if (!S) { return []; }
            var w = (typeof clientX === 'number' && typeof clientY === 'number') ? toWorld(clientX, clientY) : null;
            return addLinkCards((urls || []).filter(function (u) { return FRACTAL_LINK_RE.test(String(u)); }), w);
        },
        flushSave: function () { if (S) { flushSave(); } },
        undo: function () { if (S) { undo(); } },
        redo: function () { if (S) { redo(); } }
    };

    window.FractalCanvas = api;
})();
