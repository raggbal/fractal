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
//   host.saveCanvasImage(requestId, dataUrl, fileName) 画像の貼り付け・D&D・ツールバー
//   host.resolveCanvasPastePaths(requestId, paths[])  貼った / 落としたファイルパスを In-App リンク・画像へ（D8）
//   host.setCanvasViewState(view)                     表示位置（任意。ファイルには入れない — D1）
//   host.onMessage(handler)                           host → webview の受け口
// ── host → webview（handler に渡る msg.type）──
//   'updateData'               { content }                   外の変更（自分が送った内容と同じなら無視）
//   'canvasLinksResolved'      { results:[{url,title,excerpt,kind,missing}] }
//   'canvasRefreshLinks'       {}                            リンク先が変わったかもしれない → 引き直す
//   'canvasImageSaved'         { requestId, src } | { requestId, error }
//   'canvasPastePathsResolved' { requestId, results:[{ path, link|null, imageSrc?, imageError? }] }
//                              link = md・.out の In-App リンク / imageSrc = 画像のファイルを images/ へ写した先（item.src）/
//                              imageError = 写せなかった（その行は置かずに知らせる）/ どれも無い = 文字の付箋
//   'canvasInsertLinks'        { urls[], clientX?, clientY? }  ツリーの D&D・右クリック「リンクを置く」
//   'canvasImageBaseUri'       { uri }
//   'canvasUndo' / 'canvasRedo' {}                            host の undo / redo（VS Code の Edit メニュー等）→ canvas の undo / redo
//
// キー: canvas が処理したショートカット（undo / redo / 全選択 / ズーム / 削除・矢印）は外へ流さない（stopPropagation）。
//   VS Code の webview は keydown を workbench に転送し、custom editor の 'undo' が TextDocument を戻す（二重の undo）。
//   Notes では document の受け口（md editor の global shortcut 等）が隠れた面に効くのを防ぐ。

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
        diamond: [['path', { d: 'M2.7 10.3a2.41 2.41 0 0 0 0 3.41l7.59 7.59a2.41 2.41 0 0 0 3.41 0l7.59-7.59a2.41 2.41 0 0 0 0-3.41l-7.59-7.59a2.41 2.41 0 0 0-3.41 0Z' }]]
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

        var fileInput = el('input', 'canvas-file-input', { type: 'file', accept: 'image/*', multiple: '' });
        fileInput.hidden = true;
        toolbar.appendChild(fileInput);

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

        container.appendChild(toolbar);
        container.appendChild(banner);
        container.appendChild(viewport);
        container.appendChild(minimap);
        container.appendChild(notice);

        return {
            root: container, toolbar: toolbar, colorBtn: colorBtn, palettePop: palettePop, fileInput: fileInput,
            zoomLabel: zoomLabel, banner: banner, notice: notice, viewport: viewport, world: world,
            itemsLayer: itemsLayer, svg: svg, edgesGroup: edgesGroup, tempLine: tempLine, overlay: overlay,
            rubber: rubber, minimap: minimap, miniCanvas: miniCanvas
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
            linkInfo: S.linkInfo, messages: S.messages, imageBaseUri: S.imageBaseUri,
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
    }

    function applyView() {
        var v = S.view;
        S.dom.world.style.transform = 'translate(' + v.x + 'px,' + v.y + 'px) scale(' + v.scale + ')';
        S.dom.root.style.setProperty('--canvas-inv-scale', String(1 / v.scale));
        S.dom.zoomLabel.textContent = Math.round(v.scale * 100) + '%';
        scheduleMinimap();
        scheduleViewSave();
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
        ['edge-start-arrow', 'edge-end-arrow', 'edge-reverse'].forEach(function (a) { setToolDisabled(a, S.readOnly || !edges.length); });
        setToolPressed('edge-start-arrow', edgeEndPressed(edges, 'fromEnd'));
        setToolPressed('edge-end-arrow', edgeEndPressed(edges, 'toEnd'));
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
        closeConnectMenu();
        cancelEdit();
        S.redo.push(snapshot());
        restore(S.undo.pop());
        render();
        scheduleSave();
    }

    function redo() {
        if (S.readOnly || !S.redo.length) { return; }
        closeConnectMenu();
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
     * { skip: true }（写せなかった画像 — 置かない）/ null（文字の付箋に回す）。
     * 並べ方: リンクカード（3 列）→ その下に画像（3 枚ずつの行）→ その下に残りの文字の付箋 1 枚。どれも base.x を真ん中に揃える
     */
    function finishPaste(lines, results, world) {
        var urls = [], pics = [], rest = [];
        lines.forEach(function (l, j) {
            var r = results[j];
            if (r && r.link) { urls.push(r.link); }
            else if (r && r.image) { pics.push(r.image); }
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
        if (rest.length) {
            var y = pics.length ? top + M.DEFAULTS.sticky.h / 2 : base.y + (urls.length ? rows * (M.DEFAULTS.link.h + gap) : 0);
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
        var pics = [], tooLarge = false, failed = false;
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
            return null;
        });
        if (tooLarge) { showNotice(msg('canvasImageTooLarge', 'The image is too large.')); }
        else if (failed) { showNotice(msg('canvasImageSaveFailed', 'Could not save the image.')); }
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

    // ── 画像 ──

    function handleImageFiles(files, world) {
        if (S.readOnly) { return; }
        var list = Array.prototype.filter.call(files || [], function (f) { return f && /^image\//.test(f.type || ''); });
        var base = world || viewCenterWorld();
        list.forEach(function (f, i) {
            if (f.size > MAX_IMAGE_BYTES) {
                showNotice(msg('canvasImageTooLarge', 'The image is too large.'));
                return;
            }
            var reader = new FileReader();
            reader.onload = function () {
                var dataUrl = String(reader.result || '');
                var img = new Image();
                img.onload = function () { sendImage(dataUrl, f.name || '', img.naturalWidth, img.naturalHeight, { x: base.x + i * 24, y: base.y + i * 24 }); };
                img.onerror = function () { sendImage(dataUrl, f.name || '', 0, 0, { x: base.x + i * 24, y: base.y + i * 24 }); };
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

    function sendImage(dataUrl, fileName, nw, nh, world) {
        if (!S.host || typeof S.host.saveCanvasImage !== 'function') { return; }
        var size = imageItemSize(nw, nh);
        var reqId = 'img' + (++S.reqSeq);
        S.imageRequests[reqId] = { world: world, w: size.w, h: size.h };
        S.host.saveCanvasImage(reqId, dataUrl, fileName);
    }

    function onImageSaved(m) {
        var req = S.imageRequests[m.requestId];
        if (!req) { return; }
        delete S.imageRequests[m.requestId];
        if (!m.src || m.error) {
            showNotice(msg('canvasImageSaveFailed', 'Could not save the image.'));
            return;
        }
        placeNewItem('image', { src: String(m.src), w: req.w, h: req.h }, req.world);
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

    function connectChoices() {
        return [
            { kind: 'sticky', type: 'sticky', label: msg('canvasAddSticky', 'Sticky note') },
            { kind: 'text', type: 'text', label: msg('canvasAddText', 'Text') },
            { kind: 'rect', type: 'shape', shape: 'rect', label: msg('canvasAddRect', 'Rectangle') },
            { kind: 'ellipse', type: 'shape', shape: 'ellipse', label: msg('canvasAddEllipse', 'Ellipse') },
            { kind: 'diamond', type: 'shape', shape: 'diamond', label: msg('canvasAddDiamond', 'Diamond') }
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

    function openConnectMenu(fromId, clientX, clientY) {
        closeConnectMenu(false);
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
        S.connectMenu = { from: fromId, world: world, el: menu, items: items, choices: choices, index: 0 };
        // 離した所の右下に出す（はみ出すなら左・上へ返す）
        var rr = S.dom.root.getBoundingClientRect();
        var gap = 8, mw = menu.offsetWidth, mh = menu.offsetHeight;
        var x = clientX - rr.left + gap, y = clientY - rr.top + gap;
        if (x + mw > rr.width - 4) { x = clientX - rr.left - gap - mw; }
        if (y + mh > rr.height - 4) { y = clientY - rr.top - gap - mh; }
        menu.style.left = Math.max(4, x) + 'px';
        menu.style.top = Math.max(4, y) + 'px';
        focusConnectMenuItem(0);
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
    }

    /** 候補を選んだ: 離した所に作り、元の item から矢印を引く（1 回の change = 1 回の undo）。付箋・テキストは文字の編集に入る */
    function chooseConnect(c) {
        var m = S && S.connectMenu;
        if (!m || !c) { return; }
        closeConnectMenu(false);
        var d = M.DEFAULTS[c.type];
        var props = { x: Math.round(m.world.x - d.w / 2), y: Math.round(m.world.y - d.h / 2) };
        if (c.shape) { props.shape = c.shape; }
        var created = change(function () {
            if (!M.findItem(S.doc, m.from)) { return null; }
            var it = M.addItem(S.doc, c.type, props);
            M.addEdge(S.doc, m.from, it.id);
            return it;
        });
        if (!created) { S.dom.root.focus({ preventScroll: true }); return; }
        setSelection([created.id]);
        if (c.type === 'sticky' || c.type === 'text') { startEdit(created.id); } else { S.dom.root.focus({ preventScroll: true }); }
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

    // ── ポインタ操作 ──

    function itemElFrom(target) {
        var n = target && target.closest ? target.closest('.canvas-item') : null;
        return n && S.dom.itemsLayer.contains(n) ? n : null;
    }

    function onPointerDown(e) {
        if (S.editing && S.editing.el.contains(e.target)) { return; }
        if (S.editing) { commitEdit(); }
        S.dom.palettePop.hidden = true;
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
                return;
            }
        }
        var ch = t.closest && t.closest('.canvas-connect-handle');
        if (ch && !S.readOnly) {
            e.preventDefault();
            S.drag = { mode: 'connect', from: ch.getAttribute('data-id'), sx: e.clientX, sy: e.clientY, moved: false };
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
        if (!e.shiftKey) { setSelection([]); }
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
            if (Math.abs(e.clientX - d.sx) >= DRAG_THRESHOLD || Math.abs(e.clientY - d.sy) >= DRAG_THRESHOLD) { d.moved = true; }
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
            var target = connectTargetAt(e.clientX, e.clientY, d.from);
            markConnectTarget(null);
            if (target) {
                var to = target.getAttribute('data-id');
                var edge = change(function () { return M.addEdge(S.doc, d.from, to); });
                if (edge) { setSelection([], [edge.id]); }
            } else if (e.type === 'pointerup' && connectMenuAllowedAt(d, e.clientX, e.clientY)) {
                // 何もない所で離した: そこに作るものの候補を出す（選ぶまで何も作らない。仮の線は出したまま）
                openConnectMenu(d.from, e.clientX, e.clientY);
            }
        } else if (d.mode === 'rubber') {
            S.dom.rubber.hidden = true;
            updateToolbar();
        }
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
        // 動かすと候補の下の点がずれる — 何も作らずに閉じる
        if (S.connectMenu) { closeConnectMenu(); }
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
        if (S.connectMenu && onConnectMenuKey(e)) { return; }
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
            if (ids.length === 1) { consumeKey(e); startEdit(ids[0]); }
            return;
        }
        if (k === 'ArrowLeft' || k === 'ArrowRight' || k === 'ArrowUp' || k === 'ArrowDown') {
            var sel = selectedIds();
            if (!sel.length || S.readOnly) { return; }
            consumeKey(e);
            var step = e.shiftKey ? 10 : 1;
            var dx = k === 'ArrowLeft' ? -step : k === 'ArrowRight' ? step : 0;
            var dy = k === 'ArrowUp' ? -step : k === 'ArrowDown' ? step : 0;
            change(function () { M.moveItems(S.doc, sel, dx, dy); });
        }
    }

    function onKeyUp(e) {
        if (e.key === ' ') {
            S.spaceDown = false;
            S.dom.root.classList.remove('canvas-root--space');
        }
    }

    function onCopy(e) {
        if (S.editing) { return; }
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
        if (S.editing) { return; }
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
        var files = [];
        if (cd.files && cd.files.length) { files = Array.prototype.slice.call(cd.files); }
        else if (cd.items) {
            Array.prototype.forEach.call(cd.items, function (item) {
                if (item.kind === 'file') { var f = item.getAsFile(); if (f) { files.push(f); } }
            });
        }
        var images = files.filter(function (f) { return /^image\//.test(f.type || ''); });
        if (images.length) {
            // 遅れて届いた中身が画像: fallback で貼った中のクリップボードを取り消してから画像を置く（両方を残さない）
            if (late) { revertFallbackPaste(fb); }
            handleImageFiles(images, null);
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
            var imgs = Array.prototype.filter.call(dt.files, function (f) { return /^image\//.test(f.type || ''); });
            if (imgs.length) { handleImageFiles(imgs, w); return; }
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
        else if (a === 'add-image') { S.dom.fileInput.value = ''; S.dom.fileInput.click(); }
        else if (a === 'color') { S.dom.palettePop.hidden = !S.dom.palettePop.hidden; }
        else if (a === 'front') { var f = selectedIds(); change(function () { M.bringToFront(S.doc, f); }); }
        else if (a === 'back') { var bk = selectedIds(); change(function () { M.sendToBack(S.doc, bk); }); }
        else if (a === 'delete') { deleteSelection(); }
        else if (a === 'edge-start-arrow') { toggleEdgeEnd('fromEnd'); }
        else if (a === 'edge-end-arrow') { toggleEdgeEnd('toEnd'); }
        else if (a === 'edge-reverse') { reverseSelectedEdges(); }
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
                render();
                break;
            case 'canvasImageSaved':
                onImageSaved(m);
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
        }
    }

    /** ポインタ操作の途中の状態を捨てる（外の変更で doc を読み直すとき） */
    function cancelInteraction() {
        S.drag = null;
        S.miniDrag = false;
        if (S.dom.rubber) { S.dom.rubber.hidden = true; }
        if (S.dom.tempLine) { S.dom.tempLine.setAttribute('d', ''); }
        markConnectTarget(null);
        // つなぐ先の候補も閉じる（元の item が無くなっているかもしれない）
        closeConnectMenu();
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
        clearTimeout(S.saveTimer);
        S = null;
    }

    /**
     * @param {object} opts
     *   container: HTMLElement / host: hostBridge / content: ファイルの中身（文字列 or オブジェクト）
     *   messages: i18n / imageBaseUri: 画像の相対パスの基点 URL / initialView: {x,y,scale}
     *   extractDropLinks(dataTransfer, event): D&D の独自 payload → fractal:// の配列（true なら処理済み）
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
            newCanvasDefaults: (opts.newCanvasDefaults && typeof opts.newCanvasDefaults === 'object') ? opts.newCanvasDefaults : null,
            doc: null, readOnly: false, loadError: null,
            view: { x: 0, y: 0, scale: 1 },
            selected: {}, selectedEdges: {},
            undo: [], redo: [],
            itemCache: {}, linkInfo: {}, linkPending: {},
            imageRequests: {}, pasteRequests: {}, reqSeq: 0,
            editing: null, drag: null, clipboard: null, spaceDown: false,
            saveTimer: 0, pasteFallbackTimer: 0, cutFallbackTimer: 0, pendingCut: null, lastSentText: null,
            pasteFallback: null,   // Cmd+V の fallback で貼った 1 歩（pasteFallback — 遅れて届いた paste で取り消す）
            listeners: [], miniTransform: null, miniDrag: false,
            connectMenu: null   // つなぐ先の候補（openConnectMenu）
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
        on(S.dom.root, 'keydown', onKeyDown);
        on(S.dom.root, 'keyup', onKeyUp);
        on(S.dom.root, 'copy', onCopy);
        on(S.dom.root, 'cut', onCut);
        on(S.dom.root, 'paste', onPaste);
        on(S.dom.toolbar, 'click', onToolbarClick);
        on(S.dom.fileInput, 'change', function () { handleImageFiles(S.dom.fileInput.files, null); });
        on(S.dom.miniCanvas, 'pointerdown', onMinimapPointer);
        on(S.dom.miniCanvas, 'pointermove', onMinimapPointer);
        on(S.dom.miniCanvas, 'pointerup', onMinimapPointer);
        // つなぐ先の候補の外を押した: 何も作らずに閉じる（capture — 押した所のいつもの処理より先に）
        on(window, 'pointerdown', function (e) {
            if (S && S.connectMenu && !S.connectMenu.el.contains(e.target)) { closeConnectMenu(); }
        }, true);
        // webview から focus が出た・閉じる: 編集中の文字ごと保存する（D6）
        on(window, 'blur', function () { if (S) { S.spaceDown = false; saveEditingTextNow(); } });
        on(window, 'pagehide', function () { if (S) { saveEditingTextNow(); } });
        on(window, 'resize', function () { if (S) { scheduleMinimap(); } });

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
