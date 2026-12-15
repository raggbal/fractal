/**
 * MindmapInteractions — mindmap のキーボード / D&D / 選択 / フォーカス。
 * 既存 model API (addNode/moveNode/removeNode) と undo(ctx.pushUndo)/scheduleSync に乗る。
 *
 * 仕様の正典: design/system/interactions.md
 * Wave 3 = TASK-07(キーボード) + TASK-08(D&D reparent + 選択)。
 * Wave 4-5 (スタイル/グループ/関連線/ズーム) は後続。
 */

// eslint-disable-next-line no-unused-vars
var MindmapInteractions = (function() {
    'use strict';

    var _treeEl = null;
    var _handlers = [];
    var _dragState = null; // { nodeId }
    var _contextMenuEl = null;
    var _selectedGroupId = null; // クリック選択中のグループ (G5/G6)

    // [M] iteration 29 / TASK-78: mindmap 検索。attach 内の centerOnNode 実装への参照を保持し、
    // module-level の search/searchNext/clearSearch から呼ぶ。_searchHits = 一致ノードID配列、
    // _searchIdx = 現在の巡回位置。
    var _centerOnNodeFn = null; // function(nodeId): 対象ノードを画面中心へパン (attach で設定)
    var _searchHits = [];
    var _searchIdx = -1;
    // spec 20261216-0102 見直し 1: 入力欄の文字は確定（Enter・Tab・Esc・focusout）まで model に書かない。外の変更（AI の plugin・別の画面）を
    // 当てる前後に outliner.js（applyQueuedExternalUpdate）が呼ぶ口 { take, resume, composing }（attach で設定 — 今の model・入力欄を見る）
    var _activeEdit = null;

    // ensureNodeVisible の余白 (iteration 18 / TASK-52)。ユーザー報告バグ (#18/#19) は右側 (横方向)
    // の子持ちノードがギリギリで見づらい件。→ 横方向マージンを 16 → 32 に広げ、右はみ出し補正のみ
    // 折りたたみハンドルの右張り出し分 handlePad を加算する。
    // 縦方向マージンは 16 のまま据え置く: iteration 17 の TC-V6 (ArrowDown 連打で選択ノードが下へ
    // march する = 中央寄せしない invariant) が縦の最小パン量に依存しており、縦マージンを 32 に
    // 上げると march の後退が TC-V6 の許容 (-2px) を超えて既存テストを壊すため (バグは横方向のみ)。
    // テストが load-bearing 検証で横の旧値 (16, 0) に戻せるよう module 変数 + setter で公開する
    // (mindmap-render.js の _setStabilizeEnabled と同方針)。
    var _ensureMarginX = 32;     // 横方向 本番既定 (旧: 16)。左右対称の見やすい余白。
    var _ensureMarginY = 16;     // 縦方向 本番既定 (据え置き。TC-V6 の march invariant を保つ)。
    var _ensureHandlePad = 12;   // 本番既定 (旧: 0)。右のみ。ハンドル (~9px 右張り出し) + 余裕
    // ensureNodeVisible の発動トリガー (iteration 19 / TASK-53)。本番既定 'margin' =
    //   「マージン分の余白を確保して収まっているか」で判定 (端に密着=はみ出さないが余白 <marginX の
    //   ケースでもパンして隙間を作る)。iteration 18 のバグは 'overflow' =「はみ出したときだけ」で、
    //   端密着ノードに margin が効かなかった (Image #20)。テストが load-bearing 検証で旧 'overflow'
    //   トリガーに戻せるよう module 変数 + setter で公開する。
    var _ensureTrigger = 'margin'; // 'margin' (本番) | 'overflow' (旧・load-bearing 用)
    // ensureNodeVisible の可視端を実ウィンドウ (window.innerWidth/innerHeight) と交差させるか
    // (iteration 21 / TASK-54, decision-ensure-visible-clamp-to-window)。本番既定 true =
    //   `.outliner-tree` が実ウィンドウより外側にオーバーフローしていても、実際に見えている端
    //   (winW/winH) から余白を取る (実機の tree R716 > winW687 の 29px ズレで right-Tab だけ隙間が
    //   潰れた真因への対処)。false = 旧挙動 (treeEl 矩形をそのまま可視端に使う) で、tree はみ出し
    //   状況で window との隙間が marginX 未満になり red → load-bearing 検証に使う。
    var _ensureClampToWindow = true; // true (本番) | false (旧・load-bearing 用)

    // #2 開いた時 title 中心 (iteration 22 / TASK-56)。
    // mindmap を「開いた」初回 render/attach でのみ title node を画面中心に置く
    // (編集・追加・移動のたびに中心化しない = iteration 16-21 の挙動を壊さない)。
    // attach は 2 パス render・rerender のたびに呼ばれるため、「viewMode が mindmap に
    // なった最初の attach か」を判定する必要がある。
    //   - attach は冒頭で毎回 detach() を呼ぶが、それは「attach 内部からの detach」。
    //     外部 (MindmapRender.destroy = mindmap を離れる) からの detach() だけが「開き直し」。
    //   - _inAttach で「attach 内部からの detach」か「外部 detach」かを区別し、外部 detach
    //     (= mindmap を離れた) が起きたら次の attach で 1 回だけ centering する。
    //   - 初期値 true: 最初に開いた時 (destroy 前) も centering する。
    var _needsOpenCenter = true; // 次の attach で開いた時中心化するか
    var _inAttach = false;       // attach 本体の実行中か (内部 detach を外部 detach と区別)
    // テスト用 (TASK-56 load-bearing): 開いた時 centering を無効化するフック。
    var _openCenterEnabled = true;
    // グループ作成メニューの表示に必要な対象ノード数の下限 (#3 iteration 22 / TASK-57)。
    //   本番既定 1 = 単一ノード (or 選択 1 個) でも「Create Group」を出す (1 ノードグループ許可)。
    //   テストが load-bearing 検証で旧ゲート (>= 2 = 複数選択時のみ) に戻せるよう
    //   module 変数 + setter で公開する (単一ノードで項目が出ない = red を実証)。
    var _groupMinSelection = 1;  // 1 (本番) | 2 (旧・load-bearing 用)
    // #7 グループ作成で画面を不動にする (iteration 23 / TASK-62)。本番既定 true =
    //   構造変更 rerender をまたいで viewport / scroll 位置を捕捉→復元し不動を保証する。
    //   テストが load-bearing 検証で false に戻すと防御が外れる (native scroll / 同期ぶれが起きた際に
    //   viewport が動きうる) → 修正が実効していることを実証するためのフック。
    var _freezeViewportOnStructuralEdit = true; // true (本番) | false (旧・load-bearing 用)

    function closeContextMenu() {
        if (_contextMenuEl && _contextMenuEl.parentNode) {
            _contextMenuEl.parentNode.removeChild(_contextMenuEl);
        }
        _contextMenuEl = null;
    }

    function on(el, type, fn, opts) {
        el.addEventListener(type, fn, opts);
        _handlers.push({ el: el, type: type, fn: fn, opts: opts });
    }

    function nodeElFromEvent(e) {
        var t = e.target;
        while (t && t !== _treeEl) {
            if (t.classList && t.classList.contains('mindmap-node')) { return t; }
            t = t.parentNode;
        }
        return null;
    }

    function boxOf(nodeId) {
        return _treeEl.querySelector('.mindmap-node[data-node-id="' + nodeId + '"] .mindmap-node-box');
    }

    function textElOf(nodeId) {
        return _treeEl.querySelector('.mindmap-node-text[data-node-id="' + nodeId + '"]');
    }

    /**
     * 描画後に呼ばれ、キャンバスにイベントを配線する。
     * @param {HTMLElement} treeEl
     * @param {Object} model
     * @param {Object} settings
     * @param {Object} host
     * @param {Object} ctx - { pushUndo, setFocusedNodeId, getFocusedNodeId, openPage, scheduleSync, selectedNodeIds, ... }
     * @param {Object} runtime - { layout, viewport, rerender }
     */
    function attach(treeEl, model, settings, host, ctx, runtime) {
        // _inAttach: この attach 内部から呼ぶ detach() を「外部 detach (mindmap を離れる)」と
        // 区別する。detach() は _inAttach=true の間は _needsOpenCenter を立てない (TASK-56 #2)。
        _inAttach = true;
        detach();
        _treeEl = treeEl;
        ctx = ctx || {};
        runtime = runtime || {};

        var rerender = runtime.rerender || function() {};
        var scheduleSync = ctx.scheduleSync || function() {};
        var pushUndo = ctx.pushUndo || function() {};
        var setFocused = ctx.setFocusedNodeId || function() {};
        var getFocused = ctx.getFocusedNodeId || function() { return null; };
        var selected = ctx.selectedNodeIds || (typeof Set !== 'undefined' ? new Set() : null);

        // startEdit=false: 選択のみ (contenteditable にしない、C10 — 空ノードでも編集開始しない)
        // startEdit=true : 編集開始 (Space/F2/dblclick 経由のみ)
        // keepSelection=true: 既存の複数選択 (selected) を維持する (shift 系操作用)。
        //   既定 (falsy) では **active node の移動時に複数選択をクリア**する (iteration 25 / TASK-68)。
        //   これで「click で太枠になったノードが、矢印/Enter/Tab で active が移った後も太枠のまま
        //   残る」問題を解消する。active(=is-focused) が唯一の太枠になり、移動で古い太枠が消える。
        // FR-MMT-01 / 裁定 R34: 空 title の中心ノードは placeholder (Untitled) を描いているので、
        // 編集開始時に必ず捨てる。捨てないと commitEdit が placeholder 文字列を読んで
        // model.title = 'Untitled' として保存してしまう (ユーザーは 1 文字も打っていない)。
        function dropTitlePlaceholder(textEl, raw) {
            if (!textEl || !textEl.classList) { return; }
            if (!textEl.classList.contains('is-placeholder')) { return; }
            textEl.classList.remove('is-placeholder');
            textEl.textContent = raw || '';
        }

        function focusNode(nodeId, startEdit, keepSelection) {
            setFocused(nodeId);
            // active 移動時は複数選択(selected)をクリアし、active ノードのみを選択集合にする。
            // これにより is-selected の太枠が active に追従し、古いノードの太枠が消える。
            // shift 系 (keepSelection=true) では触らない。
            if (!keepSelection && selected && selected.clear) {
                selected.clear();
                if (nodeId) { selected.add(nodeId); }
                paintSelection();
            }
            var box = boxOf(nodeId);
            if (box) {
                var boxes = _treeEl.querySelectorAll('.mindmap-node-box.is-focused');
                for (var i = 0; i < boxes.length; i++) { boxes[i].classList.remove('is-focused'); }
                box.classList.add('is-focused');
            }
            var textEl = textElOf(nodeId);
            if (textEl) {
                if (startEdit) {
                    // 編集開始: 改行を含む生テキストを <br> 付きで編集用に流し込む
                    var node = (nodeId === '__title__')
                        ? { text: (ctx.titleText || '') } : model.getNode(nodeId);
                    var raw = (node && node.text) || '';
                    dropTitlePlaceholder(textEl, raw);
                    if (raw.indexOf('\n') >= 0) {
                        textEl.textContent = '';
                        var parts = raw.split('\n');
                        for (var p = 0; p < parts.length; p++) {
                            if (p > 0) { textEl.appendChild(document.createElement('br')); }
                            textEl.appendChild(document.createTextNode(parts[p]));
                        }
                    }
                    textEl.setAttribute('contenteditable', 'true');
                    // iteration 27 (TASK-71): 「編集中」の判定信号を is-editing クラスに分離する。
                    // committed active ノードも IME 合成のため contenteditable=true にするので、
                    // contenteditable だけでは編集中を区別できない。is-editing が真の編集状態。
                    textEl.classList.add('is-editing');
                    // FR-021-A7: 編集開始時、テキストに \n が無ければ横伸びモード
                    // (is-editing-nowrap = white-space:nowrap) にして折り返しを止める。
                    // \n があれば従来 pre-wrap のまま (FR-021-A6 折り返し維持)。
                    if (raw.indexOf('\n') < 0) {
                        textEl.classList.add('is-editing-nowrap');
                    } else {
                        textEl.classList.remove('is-editing-nowrap');
                    }
                    // preventScroll: native focus scroll がコンテナ (.outliner-scroll-content)
                    // を動かして中央寄せするのを止める (iteration 17 / TASK-51)。
                    // 可視化は ensureNodeVisible (transform 最小パン) に一本化する。
                    // caret 設定 (下の range) は focus 後に行う既存順序を維持。
                    try { textEl.focus({ preventScroll: true }); }
                    catch (e) { textEl.focus(); }
                    // カーソルを末尾へ
                    if (typeof document !== 'undefined' && document.createRange) {
                        var range = document.createRange();
                        range.selectNodeContents(textEl);
                        range.collapse(false);
                        var sel = window.getSelection();
                        sel.removeAllRanges();
                        sel.addRange(range);
                    }
                    // 編集開始時の box 高さを基準として記録（下方ノードずらしの基準, TASK-32）
                    if (_editBaseH) {
                        var eb = textEl.closest && textEl.closest('.mindmap-node-box');
                        if (eb) { _editBaseH[nodeId] = eb.getBoundingClientRect().height; }
                    }
                    // FR-021-A7: 横伸びモードの基準幅を記録（foreignObject の元 width）。
                    if (_editBaseW) {
                        var fo = boxOf(nodeId) && boxOf(nodeId).parentNode; // foreignObject
                        if (fo && fo.getAttribute) {
                            var w0 = parseFloat(fo.getAttribute('width')) || 0;
                            _editBaseW[nodeId] = w0;
                            // FR-021-A7 (TASK-38): left 側ノードは右端固定で左へ伸ばすため、
                            // 編集開始時の右端 (x + width) を基準として記録する。
                            var x0 = parseFloat(fo.getAttribute('x')) || 0;
                            _editRightEdge[nodeId] = x0 + w0;
                        }
                    }
                } else {
                    // 選択のみ (committed active): contenteditable=true にして IME 合成のターゲットに
                    // なれるようにする (ひらがなで打ち始めても英数リセットされず composition が始まる,
                    // iteration 27 #E)。ただし is-editing は付けない = まだ編集中でない。
                    // iteration 28 (TASK-73): focus された contenteditable の caret 点滅が「編集モードに
                    // 見える」不具合 → CSS で `.mindmap-node-text:not(.is-editing){caret-color:transparent}`
                    // により committed active の caret を隠す (編集に入って is-editing が付くと caret 表示)。
                    // 実際の編集は「印字キー(keydown) / compositionstart / beforeinput」で is-editing へ昇格。
                    textEl.setAttribute('contenteditable', 'true');
                    textEl.classList.remove('is-editing');
                    textEl.classList.remove('is-editing-nowrap');
                    // preventScroll: 矢印移動・追加後・クリック選択の主経路。native focus
                    // scroll がコンテナ (.outliner-scroll-content) を動かして選択ノードを
                    // 中央寄せするのを止める (iteration 17 / TASK-51)。可視化は
                    // ensureNodeVisible (transform 最小パン) に一本化。
                    try { textEl.focus({ preventScroll: true }); }
                    catch (e) { textEl.focus(); }
                }
            }
        }

        // selected 集合を DOM の .mindmap-node-box.is-selected に直接反映する（rerender しない）。
        // #3 plain click 用（rerender すると直後の dblclick 対象が焼失する, TASK-60）。
        function paintSelection() {
            if (!_treeEl) { return; }
            var boxes = _treeEl.querySelectorAll('.mindmap-node-box');
            for (var i = 0; i < boxes.length; i++) {
                var fo = boxes[i].closest ? boxes[i].closest('.mindmap-node') : null;
                var id = fo ? fo.getAttribute('data-node-id') : null;
                var sel = !!(selected && selected.has && id && selected.has(id));
                if (sel) { boxes[i].classList.add('is-selected'); }
                else { boxes[i].classList.remove('is-selected'); }
            }
            // 裁定 R36 / FR-MMD-01: 複数選択の一部になった node box だけを「外へ運ぶ」drag 用に
            // draggable にする (常時 draggable は mindmap 内付け替え D&D を食う)。選択トグルは
            // rerender しないので、ここで属性を貼り直す。
            if (typeof MindmapRender !== 'undefined' && MindmapRender.refreshNodeDragOut) {
                MindmapRender.refreshNodeDragOut();
            }
        }

        // --- 移動・追加時の最小追従 (FR-021-J2, iteration 16 / TASK-50) ---
        // 対象ノードが画面外のときだけ最小量パンして見せる (中央には寄せない)。
        // 前提: viewport フレーム安定化 (mindmap-render.js, TASK-49) で「レイアウト起因の
        //   bounds シフト」は打ち消され、rerender で固定ノードの画面位置は不変。この関数は
        //   その上で「フォーカスが移る先が画面外なら最小パン」する。
        // 正典: design/system/interactions.md「移動・追加時の最小追従」。
        // 呼び出し元は各操作の rerender 後 (rerender は viewport を共有参照するため、この
        //   時点の getBoundingClientRect は安定化後の座標)。ユーザー明示 pan/zoom/fit/minimap
        //   と編集確定 (commitEdit) は呼ばない。
        function ensureNodeVisible(nodeId) {
            if (!nodeId || !_treeEl) { return; }
            // render の live viewport と同期してから増分する (外部 updateViewport(新オブジェクト) で
            // interactions の捕捉参照が取り残される desync を防ぐ, TASK-56)。
            syncViewport();
            var fo = _treeEl.querySelector('.mindmap-node[data-node-id="' + nodeId + '"]');
            if (!fo || !fo.getBoundingClientRect) { return; }
            var nr = fo.getBoundingClientRect();
            var vr = _treeEl.getBoundingClientRect();
            // 可視領域を treeEl 矩形そのままでなく **実ウィンドウと交差させた矩形**にする
            // (iteration 21 / TASK-54, decision-ensure-visible-clamp-to-window)。
            // 実機ログ (0.208.32): `.outliner-tree` の getBoundingClientRect().right=716 が
            // window.innerWidth=687 より 29px 外側にオーバーフローしていた (祖先 scroll-content
            // 以上は R687 で clip)。→ treeEl 基準で marginX=32 を確保しても、実際に見えている
            // 右端 (winW=687) との隙間は 3px でくっついて見えた (right-Tab だけ露呈)。
            // 可視端を Math.min(vr.right, winW) 等で実ウィンドウと交差させ、実可視端から余白を取る。
            // window が取れない環境 (テスト等) は vr フォールバック。treeEl と window が一致する
            // standalone 既存ケースでは Math.min/max が no-op で従来と同一 (TC-V1〜V9 不変)。
            var winW = (typeof window !== 'undefined' && window.innerWidth) ? window.innerWidth : vr.right;
            var winH = (typeof window !== 'undefined' && window.innerHeight) ? window.innerHeight : vr.bottom;
            // _ensureClampToWindow=false (load-bearing 用) では旧挙動 = treeEl 矩形をそのまま可視端に
            //   使う (Math.min/max なし)。true (本番) では実ウィンドウと交差させる。
            var visRight  = _ensureClampToWindow ? Math.min(vr.right, winW) : vr.right;
            var visLeft   = _ensureClampToWindow ? Math.max(vr.left, 0) : vr.left;
            var visTop    = _ensureClampToWindow ? Math.max(vr.top, 0) : vr.top;
            var visBottom = _ensureClampToWindow ? Math.min(vr.bottom, winH) : vr.bottom;
            // 横方向マージン (左右共通で _ensureMarginX=32px。iteration 18 / TASK-52: 左の見やすい
            // 余白に合わせて 16 → 32 に拡大) / 縦方向マージン (_ensureMarginY=16px 据え置き)。
            var marginX = _ensureMarginX;
            var marginY = _ensureMarginY;
            // 右はみ出し補正のみ、折りたたみハンドル (子持ちノードの `−`/`+`) の張り出し分を
            // 加算する。`.mindmap-collapse-handle` は position:absolute; right:-9px; width:16px で
            // box 右端を ~9px 右に張り出すが、fo.getBoundingClientRect() は absolute 子を含まない
            // ため nr.right に反映されない。→ ハンドルありノードは右余白がその分削られるので、
            // 右方向補正時だけ handlePad(=12, 実測 9px + 余裕) を上乗せする。ハンドルは右にしか
            // 出ないので左・上・下方向には加算しない (iteration 18 / TASK-52)。
            var handlePad = (fo.querySelector && fo.querySelector('.mindmap-collapse-handle')) ? _ensureHandlePad : 0;
            var dx = 0, dy = 0;
            if (_ensureTrigger === 'overflow') {
                // 旧トリガー (iteration 18・load-bearing 用): ノードが可視領域を「はみ出した」
                //   ときだけパン。端密着 (nr.right <= visRight だが余白 < marginX) では発動しない。
                if (nr.top < visTop) {
                    dy = (visTop - nr.top) + marginY;
                } else if (nr.bottom > visBottom) {
                    dy = -((nr.bottom - visBottom) + marginY);
                }
                if (nr.left < visLeft) {
                    dx = (visLeft - nr.left) + marginX;
                } else if (nr.right > visRight) {
                    dx = -((nr.right - visRight) + marginX + handlePad);
                }
            } else {
                // 本番トリガー (iteration 19 / TASK-53): 「マージン分の余白を確保して収まって
                //   いるか」で判定 (4 方向対称)。端にピッタリ収まる (はみ出さないが余白 < margin)
                //   ケースでも発動して隙間を作る。マージン分の余裕があれば全条件 false → dx=dy=0 →
                //   何もしない (「端に近いときだけマージン分の最小パン・十分内側なら不動」)。中央寄せ
                //   にはしない (マージン分だけ内側に入れる最小移動)。可視端は実ウィンドウとの交差
                //   (visTop/visBottom/visRight/visLeft) を使う (iteration 21 / TASK-54)。
                // 上: 上端がマージン込みで枠内に収まっていない → 下へずらす (translateY += ...)
                if (nr.top - marginY < visTop) {
                    dy = (visTop + marginY - nr.top);
                } else if (nr.bottom + marginY > visBottom) {
                    // 下: 下端がマージン込みで収まっていない → 上へずらす
                    dy = -(nr.bottom + marginY - visBottom);
                }
                // 右: 右端 (ハンドル張り出し分含む) がマージン込みで収まっていない → 左へずらす。
                //   右違反を優先し (else if 左)、通常ノードは同時発動しない。
                if (nr.right + marginX + handlePad > visRight) {
                    dx = -(nr.right + marginX + handlePad - visRight);
                } else if (nr.left - marginX < visLeft) {
                    // 左: 左端がマージン込みで収まっていない → 右へずらす
                    dx = (visLeft + marginX - nr.left);
                }
            }
            if (!dx && !dy) { return; } // マージン込みで完全に収まっている → 何もしない (viewport 不変)
            viewport.translateX += dx;
            viewport.translateY += dy;
            applyViewport(); // MindmapRender.updateViewport(viewport), transform のみ・再レイアウトなし
        }

        // contenteditable の DOM を改行付きプレーンテキストに正規化 (FR-021-C13)。
        // <br> と block要素(<div>/<p>)境界を \n にする。textContent は改行を落とすため使わない。
        // keepTrailing = 末尾の改行も残す（caret の位置を数えるとき — caretOffsetIn）
        function readEditableText(el, keepTrailing) {
            var out = '';
            (function walk(node, isBlockStart) {
                for (var i = 0; i < node.childNodes.length; i++) {
                    var c = node.childNodes[i];
                    if (c.nodeType === 3) { // text
                        out += c.nodeValue;
                    } else if (c.nodeType === 1) { // element
                        var tag = c.tagName.toLowerCase();
                        if (tag === 'br') {
                            out += '\n';
                        } else {
                            var block = (tag === 'div' || tag === 'p');
                            // 先頭以外の block 要素は改行で区切る
                            if (block && out.length > 0 && out[out.length - 1] !== '\n') { out += '\n'; }
                            walk(c, block);
                            void isBlockStart;
                        }
                    }
                }
            })(el, true);
            return keepTrailing ? out : out.replace(/\n+$/, ''); // 末尾の余分な改行を除去
        }

        function commitEdit(nodeId) {
            var textEl = textElOf(nodeId);
            if (!textEl) { return; }
            var newText = readEditableText(textEl);
            textEl.setAttribute('contenteditable', 'false');
            // iteration 27 (TASK-71): 編集終了 → is-editing を外す (committed 状態へ)。
            textEl.classList.remove('is-editing');
            // FR-021-A7: 横伸びモードのクラス/基準幅をクリア（commit の rerender で
            // 新規要素生成により消えるが、text 不変で rerender しない経路の保険）。
            textEl.classList.remove('is-editing-nowrap');
            if (_editBaseW) { delete _editBaseW[nodeId]; }
            if (_editRightEdge) { delete _editRightEdge[nodeId]; }
            // title 中心ノード: model.title を更新
            if (nodeId === '__title__') {
                if (ctx.setTitle && (ctx.titleText || '') !== newText) {
                    pushUndo();
                    ctx.setTitle(newText);
                    scheduleSync();
                    rerender();
                } else if (newText === '') {
                    // 裁定 R34 / FR-MMT-01: 空タイトルのまま編集を抜けた場合。編集開始時に
                    // placeholder (Untitled) を捨てているので、そのままだと中心ノードが**空 box**で
                    // 残る (title 不変なので上の rerender 経路に入らない)。placeholder の文言は
                    // mindmap-render の titleDisplay が単一の出所なので、ここでは rerender して
                    // 描き直させる (文言をこちらで持つと 2 箇所定義になりドリフトする)。
                    rerender();
                }
                return;
            }
            var node = model.getNode(nodeId);
            if (node && node.text !== newText) {
                pushUndo();
                model.updateText(nodeId, newText);
                scheduleSync();
                // commit 後に正式再レイアウト（編集中の translateY 応急ずらしを破棄し、
                // 伸びたノード込みの正しいレイアウトを再計算して確定させる, TASK-32）
                if (_editBaseH) { delete _editBaseH[nodeId]; }
                rerender();
            } else {
                // テキスト不変でも編集中に translateY をかけた可能性があるので、
                // 高さが変わっていれば（改行削除等）確定レイアウトに戻す
                if (_editBaseH) { delete _editBaseH[nodeId]; }
            }
        }

        // spec 20261216-0102 見直し 1: 打っている途中（Enter の前）に外の変更（AI の plugin・別の画面）を当てると、描き直し（render の
        // innerHTML = ''）で入力欄ごと打った文字が消えていた（Outliner は入力のたびに model へ書くが、Mindmap の入力欄は確定まで書かない）。
        // outliner.js の applyQueuedExternalUpdate が、当てる前に take（打った文字を今の model へ確定 — commitEdit と同じ正典 updateText /
        // setTitle・undo の 1 つ前も同じ。3-way の画面の側に入る）、当てて描き直したあとに resume（同じノードの編集に戻す・caret の位置も）を
        // 呼ぶ。入力中は ctx.markEditing（outliner の markActivelyEditing — 外の変更を待たせる）
        function caretOffsetIn(el) {
            try {
                var sel = window.getSelection();
                if (!sel || !sel.rangeCount) { return null; }
                var r = sel.getRangeAt(0);
                if (!el.contains(r.endContainer)) { return null; }
                var pre = document.createRange();
                pre.selectNodeContents(el);
                pre.setEnd(r.endContainer, r.endOffset);
                var box = document.createElement('div');
                box.appendChild(pre.cloneContents());
                return readEditableText(box, true).length;
            } catch (e) { return null; }
        }
        // 編集を始めた入力欄（focusNode(id, true) — 文字と <br> を並べた形）で offset 文字目に caret を置く
        function setCaretOffset(el, offset) {
            if (!el || typeof offset !== 'number') { return; }
            var rest = offset;
            var range = document.createRange();
            var placed = false;
            for (var i = 0; i < el.childNodes.length && !placed; i++) {
                var c = el.childNodes[i];
                if (c.nodeType === 3) {
                    if (rest <= c.nodeValue.length) { range.setStart(c, rest); placed = true; }
                    else { rest -= c.nodeValue.length; }
                } else if (c.nodeType === 1 && c.tagName.toLowerCase() === 'br') {
                    if (rest === 0) { range.setStartBefore(c); placed = true; }
                    else if (--rest === 0) { range.setStartAfter(c); placed = true; }
                }
            }
            if (!placed) { return; }   // 混ぜた文字のほうが短い（外も同じノードを変えた）→ focusNode が置いた末尾のまま
            range.collapse(true);
            var sel = window.getSelection();
            sel.removeAllRanges();
            sel.addRange(range);
        }
        _activeEdit = {
            composing: function () { return _isComposing; },
            take: function () {
                var t = _treeEl && _treeEl.querySelector('.mindmap-node-text.is-editing');
                if (!t) { return null; }
                var nid = t.getAttribute('data-node-id');
                var text = readEditableText(t);
                var st = { nodeId: nid, caret: caretOffsetIn(t), focused: document.activeElement === t, changed: false };
                if (nid === '__title__') {
                    if (ctx.setTitle && (ctx.titleText || '') !== text) { pushUndo(); ctx.setTitle(text); st.changed = true; }
                } else {
                    var n = model.getNode(nid);
                    if (n && n.text !== text) { pushUndo(); model.updateText(nid, text); st.changed = true; }
                }
                return st;
            },
            resume: function (st) {
                if (!st || !st.focused) { return; }
                var t = textElOf(st.nodeId);
                // ノードが外で消えた・まだ編集中（混ぜた中身が画面と同じで描き直していない）→ そのまま
                if (!t || (t.classList && t.classList.contains('is-editing'))) { return; }
                focusNode(st.nodeId, true);
                setCaretOffset(textElOf(st.nodeId), st.caret);
            }
        };

        // --- キーボード v2 (TASK-16, sync 2026-07-01) ---
        // 「カーソルあり」= contenteditable=true。追加系は追加後も非編集。Space で編集開始。
        // グループ削除は document レベルで捕捉 (グループ rect クリック後は focus が body に
        // 移り treeEl の keydown に届かないため)。ノード編集中でない時のみ。
        on(document, 'keydown', function(e) {
            if (e.isComposing || e.keyCode === 229) { return; }
            if (!_selectedGroupId) { return; }
            if (e.key !== 'Delete' && e.key !== 'Backspace') { return; }
            var activeEditing = document.activeElement &&
                document.activeElement.classList &&
                document.activeElement.classList.contains('is-editing');
            if (activeEditing) { return; }
            e.preventDefault();
            pushUndo();
            if (typeof MindmapModel !== 'undefined') { MindmapModel.removeGroup(settings, _selectedGroupId); }
            markGroupSelected(null);
            scheduleSync(); rerender();
        });

        // FR-MT-02 (TASK-10): X 系キーの document フォールバック。
        // 実機 (VS Code webview) で checkbox クリックや rerender 後に DOM フォーカスが body に
        // 落ちると、keydown が treeEl (バブル) に届かず VS Code 側の Cmd+Shift+X (Extensions) /
        // Cmd+Shift+Opt+X キーバインドに食われる。論理フォーカス (getFocused) は生きているので、
        // document レベルで拾って同一ロジックを適用し preventDefault で VS Code へのバブルを止める。
        // treeEl ハンドラが先に処理した場合は e.defaultPrevented で skip (二重発火防止)。
        // 配線は on(document,...) = 既存 group-delete ハンドラと同パターン (detach で解除)。
        on(document, 'keydown', function(e) {
            if (e.defaultPrevented) { return; }
            if (e.isComposing || e.keyCode === 229) { return; }
            var mod = e.metaKey || e.ctrlKey;
            if (!(mod && e.shiftKey && e.code === 'KeyX')) { return; }
            var activeEditing = document.activeElement &&
                document.activeElement.classList &&
                document.activeElement.classList.contains('is-editing');
            if (activeEditing) { return; }
            var fid = getFocused();
            if (!fid || fid === '__title__') { return; }
            var fnode = model.getNode(fid);
            if (!fnode) { return; }
            e.preventDefault();
            e.stopPropagation();
            pushUndo();
            if (e.altKey) {
                // Cmd+Shift+Opt+X → チェックボックス削除 (treeEl ハンドラと同一ロジック)
                fnode.checked = null;
            } else if (fnode.checked === null || fnode.checked === undefined) {
                fnode.checked = false;
            } else {
                fnode.checked = !fnode.checked;
            }
            scheduleSync(); rerender();
            focusNode(fid, false);
        });

        function handleKeydown(e) {
            // iteration 28 (TASK-73): IME 変換開始 (keyCode 229 / isComposing) の扱い。
            // committed active (非編集) ノード上で IME 入力が始まった (ひらがな等) 場合は、
            // ここで編集モードへ in-place 昇格して composition をそのノードで受ける (英数リセット
            // されないよう再 focus はしない = promoteToEditing)。既に編集中なら従来どおり IME に委ねる。
            if (e.isComposing || e.keyCode === 229) {
                var cid = (nodeElFromEvent(e) && nodeElFromEvent(e).getAttribute('data-node-id')) || getFocused();
                if (cid) {
                    var cte = textElOf(cid);
                    if (cte && cte.classList && !cte.classList.contains('is-editing')) {
                        promoteToEditing(cid); // committed → editing (再 focus せず contenteditable 化)
                    }
                }
                return; // 変換キー自体は IME/contenteditable に委ねる
            }
            var nodeEl = nodeElFromEvent(e);
            var nodeId = nodeEl ? nodeEl.getAttribute('data-node-id') : getFocused();
            if (!nodeId) { return; }
            var isTitle = (nodeId === '__title__');
            var textEl = textElOf(nodeId);
            // iteration 27 (TASK-71): 編集中判定は is-editing クラス (committed も contenteditable を
            // 一時的に true にするため、contenteditable では区別できない)。
            var isEditing = textEl && textEl.classList && textEl.classList.contains('is-editing');

            // IME 変換中は無視
            if (e.isComposing || e.keyCode === 229) { return; }

            var mod = e.metaKey || e.ctrlKey;
            var node = isTitle ? null : model.getNode(nodeId);
            if (!isTitle && !node) { return; }
            // 20261018-1512 D5: scope ノード（中心）は outliner の scope ヘッダーと同じく兄弟追加・削除の対象外
            var isScopeRoot = !!(ctx.scopeRootId && nodeId === ctx.scopeRootId);


            // ===== カーソルあり (編集中) =====
            if (isEditing) {
                // Shift+Enter → 改行挿入 (C6): contenteditable のデフォルト(<div>/<br>)に委ねる
                if (e.key === 'Enter' && e.shiftKey) {
                    return; // preventDefault しない = ブラウザが改行挿入
                }
                // Enter / Tab / Esc → commit してカーソルを外す (C4/C5/C8)
                if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab' || e.key === 'Escape') {
                    e.preventDefault();
                    commitEdit(nodeId);
                    focusNode(nodeId, false); // 選択に戻す (非編集)
                    return;
                }
                return; // その他は contenteditable に委ねる
            }

            // ===== 非カーソル =====
            // undo/redo は outliner グローバルに委ねる
            if (mod && (e.key === 'z' || e.key === 'Z' || e.key === 'y' || e.key === 'Y')) { return; }

            // FR-MMC-01 (sprint 20260812-110538, ADRL-0056): 非編集 node の cmd+c/x =
            // 選択 node + 全子孫 subtree を outliner 正典 3 点セットでクリップボードへ
            // (ctx.copySubtreeToClipboard = writeClipboardWithHtml + internalClipboard +
            //  host.saveOutlinerClipboard)。mindmap は単一選択のみのため常に subtree 単位。
            // cmd+v は keydown では処理しない(clipboardData は paste イベントでのみ取得可
            //  = outliner :5599 と同じ理由。treeEl paste listener 側で受ける)
            if (mod && !e.shiftKey && (e.key === 'c' || e.key === 'C') && !isTitle) {
                var selText = window.getSelection();
                if (selText && !selText.isCollapsed) { return; } // テキスト選択は OS に委ねる
                if (ctx.copySubtreeToClipboard) {
                    e.preventDefault();
                    ctx.copySubtreeToClipboard(nodeId, false);
                }
                return;
            }
            if (mod && !e.shiftKey && (e.key === 'x' || e.key === 'X') && !isTitle && !isScopeRoot) { // scope ノードは cut 不可 (D5)
                var selTextX = window.getSelection();
                if (selTextX && !selTextX.isCollapsed) { return; }
                if (ctx.copySubtreeToClipboard && ctx.removeSubtree) {
                    e.preventDefault();
                    if (ctx.copySubtreeToClipboard(nodeId, true)) {
                        ctx.removeSubtree(nodeId); // copy 成功後に削除(outliner cut と同順序)
                    }
                }
                return;
            }

            // Cmd+Enter → 添付を開く (outliner と同じ挙動, iteration 29 / TASK-76)。
            //   [J] isPage (md 添付) → openPage = side panel md editor で開く (既存)。
            //   [I] filePath (file 添付) → host.openAttachedFile = 外部アプリで開く (新規追加)。
            //   isPage と filePath は相互排他 (data-model §4.2)。
            // spec 20261211-0047-canvas-sidepanel-open: 添付は ctx.openAttachedFile（outliner の 📎 と同じ openAttachedFileFromNode — 開いた元の
            // ノードを覚え、ビューアを ✗ / Esc で閉じたらそのノードへ focus を戻す）。ctx に無い面は host を直接（今までどおり）
            var openAttached = ctx.openAttachedFile ? ctx.openAttachedFile
                : (host && typeof host.openAttachedFile === 'function' ? function (id) { host.openAttachedFile(id); } : null);
            // spec 20261208-1235-canvas-as-attachment D7: キャンバスのノード（ページのノードは null）
            var mmCanvas = node && !(node.isPage && node.pageId) && ctx.canvasIdOf ? ctx.canvasIdOf(node) : null;
            if (mod && e.key === 'Enter') {
                e.preventDefault();
                if (node && node.isPage && ctx.openPage) { ctx.openPage(nodeId); }
                else if (mmCanvas && ctx.openCanvas) { ctx.openCanvas(nodeId, false); }   // キャンバス = 今のタブで開く（ページを作らない）
                else if (node && node.filePath && openAttached) { openAttached(nodeId); }
                else if (node && ctx.makePage && ctx.openPage) {
                    // md もファイルも添付なし → @page 相当で md を作成+添付し sidepanel で開く
                    // (outliner と同挙動, sprint 20260721-134546)。画像だけの node でも md 化する。
                    // ctx.makePage は outliner.js の makePage（model 同期更新 + host.makePage で md 同期作成
                    // + renderTree）。host メッセージ FIFO で直後の openPage(openPageInSidePanel)は md 作成後に届く。
                    ctx.makePage(nodeId);
                    ctx.openPage(nodeId);
                }
                return;
            }
            // spec 20261211-0047-canvas-sidepanel-open D3: Cmd+/（Windows・Linux は Ctrl+/）= 選んだノードの page（md）・添付のファイルを
            // サイドパネルで開く（アウトライナー・キャンバスの Cmd+/ と同じ。page = openPage = サイドパネルの md・ファイル = openAttached =
            // Fractal のビューアで見られるものはサイドパネルのビューア — Cmd+Enter・📎 と同じ開き方）。Cmd+Enter と違って page を作らない。
            // どちらも無いノード・中心（タイトル）では何もしない（キーは外へ通す — L-20261202-key-routing-across-panes）。
            // 押し続けた repeat はキーを止めるだけで開き直さない（開くたびにサイドパネルの md を読み直して作り直し、戻る履歴を消していた）
            if (mod && !e.shiftKey && !e.altKey && e.key === '/') {   // e.key だけ（md のアクションパレットと同じ — e.code は配列で別の字）
                var openSide = (node && node.isPage && node.pageId && ctx.openPage) ? function () { ctx.openPage(nodeId); }
                    // spec 20261208-1235 D7: キャンバスのノード = 新しいタブ（キャンバスはサイドパネルで開けない — 今の画面を残して開く代わり）
                    : (mmCanvas && ctx.openCanvas) ? function () { ctx.openCanvas(nodeId, true); }
                    : (node && node.filePath && openAttached) ? function () { openAttached(nodeId); } : null;
                if (openSide) {
                    e.preventDefault();
                    e.stopPropagation();
                    if (!e.repeat) { openSide(); }
                }
                return;
            }
            // Cmd+A 全選択
            if (mod && (e.key === 'a' || e.key === 'A')) {
                e.preventDefault();
                if (selected && selected.clear) {
                    selected.clear();
                    for (var aid in model.nodes) { if (model.nodes.hasOwnProperty(aid)) { selected.add(aid); } }
                    rerender();
                }
                return;
            }
            // Cmd+Shift+L レイアウト方向切替
            if (mod && e.shiftKey && (e.key === 'l' || e.key === 'L')) {
                e.preventDefault();
                // 回す順はツールバーの選択肢の順（正典 MindmapModel.nextLayout / setLayout — MCP の fractal_outliner と同じ）
                MindmapModel.setLayout(settings, MindmapModel.nextLayout(settings));
                // [G] (iteration 29 / TASK-75): 形状変更後は開いた時と同じく title 中央ノードを
                // 画面中心へ。_needsOpenCenter を立ててから rerender (open-centering が発火)。
                _needsOpenCenter = true;
                pushUndo(); scheduleSync(); rerender();
                return;
            }

            // FR-MT-02: Cmd+Shift+Opt+X → チェックボックス削除 (checked → null)。
            // outliner (:4669-4679) と同一判定順: Opt 付きを先に判定 (逆だとトグル側が食う)。
            // Alt 併用は e.key が化けるため e.code で判定。title 中心ノードは対象外。
            if (mod && e.shiftKey && e.altKey && e.code === 'KeyX') {
                e.preventDefault();
                if (isTitle) { return; }
                pushUndo();
                node.checked = null;
                scheduleSync(); rerender();
                focusNode(nodeId, false);
                return;
            }
            // FR-MT-02: Cmd+Shift+X → チェックボックスのトグル (なければ追加、あれば true ⇄ false)。
            // !e.altKey 条件必須 (Opt 付きは前段が処理)。
            if (mod && e.shiftKey && !e.altKey && (e.key === 'x' || e.key === 'X' || e.code === 'KeyX')) {
                e.preventDefault();
                if (isTitle) { return; }
                pushUndo();
                if (node.checked === null || node.checked === undefined) { node.checked = false; }
                else { node.checked = !node.checked; }
                scheduleSync(); rerender();
                focusNode(nodeId, false);
                return;
            }

            // Alt(option)+↑/↓ → 兄弟の上/下と位置入れ替え（一番上/下なら no-op）。
            // outliner の Cmd+Shift+Arrow と同じ model.moveUp/moveDown を使う（mindmap は Alt が空き）。
            // title 中心ノードは兄弟を持たないので対象外。
            if (e.altKey && !mod && !e.shiftKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
                e.preventDefault();
                if (isTitle) { return; }
                pushUndo();
                var moved = (e.key === 'ArrowUp') ? model.moveUp(nodeId) : model.moveDown(nodeId);
                if (moved) {
                    scheduleSync();
                    rerender();
                    focusNode(nodeId, false); // 編集開始せず選択のみ維持（swap 後も同ノードがアクティブ）
                    ensureNodeVisible(nodeId);
                }
                return;
            }

            switch (e.key) {
                case ' ': // Space → カーソルを入れる (C3)
                    e.preventDefault();
                    focusNode(nodeId, true);
                    return;
                case 'F2': // 補助: F2 でも編集開始
                    e.preventDefault();
                    focusNode(nodeId, true);
                    return;
                case 'Enter': { // 非カーソル Enter → 弟(次の兄弟)追加、非編集 (C1)
                    e.preventDefault();
                    if (isTitle || isScopeRoot) { return; } // title / scope ノードは兄弟追加不可 (D5)
                    if (e.shiftKey) {
                        // Shift+Enter → 兄(現ノードの直前=上)追加 (C2)。
                        // addNode(parent, prev) は末尾/位置ズレの原因になるため addNodeBefore を使う (#4)。
                        pushUndo();
                        var bro = model.addNodeBefore(node.parentId, nodeId, '');
                        scheduleSync(); rerender(); focusNode(bro.id, false);
                        // 追加ノードの最小追従 (TASK-50): 画面内なら不変 (Shift+Enter の理想維持)、
                        // 画面外のみ最小パン。rerender 後 = 安定化後の座標で可視判定。
                        ensureNodeVisible(bro.id);
                    } else {
                        pushUndo();
                        var otouto = model.addNode(node.parentId, nodeId, '');
                        scheduleSync(); rerender(); focusNode(otouto.id, false);
                        ensureNodeVisible(otouto.id); // 追加ノードの最小追従 (TASK-50)
                    }
                    return;
                }
                case 'Tab': { // 非カーソル Tab → 子追加、非編集 (C7)
                    e.preventDefault();
                    if (isTitle) { return; }
                    pushUndo();
                    var child = model.addNode(nodeId, null, '');
                    if (node.collapsed) { node.collapsed = false; }
                    scheduleSync(); rerender(); focusNode(child.id, false);
                    ensureNodeVisible(child.id); // 追加ノードの最小追従 (TASK-50)
                    return;
                }
                case 'Delete':
                case 'Backspace':
                    e.preventDefault();
                    if (isTitle || isScopeRoot) { return; } // title / scope ノードは削除不可 (D5)
                    // グループ選択中はグループ削除を優先 (G6) — group click ハンドラが設定
                    if (_selectedGroupId) {
                        pushUndo();
                        if (typeof MindmapModel !== 'undefined') { MindmapModel.removeGroup(settings, _selectedGroupId); }
                        _selectedGroupId = null;
                        scheduleSync(); rerender();
                        return;
                    }
                    pushUndo();
                    // iteration 26 (TASK-69): 削除後に active を残存ノードへ移して連続操作を可能にする。
                    // 優先順: 上の兄 (prev sibling) → 下の弟 (next sibling) → 親。兄弟も親も無ければ null
                    // (最後の root を消した等) → focus なし。削除「前」に後継を算出する (削除後は自分の
                    // 兄弟配列から自分が消えるため)。
                    var successorId = deleteSuccessorId(model, nodeId);
                    // iteration 27 (TASK-70, decision-delete-screen-frozen): Delete では viewport
                    // (pan/zoom = translate/scale) を動かさない。ノード削除でツリーは再レイアウトされ
                    // 残りノードの位置は本質的に変わる (兄弟が詰まる・全体が縮む) が、それは自然な挙動
                    // として許容する (ユーザー判断)。ここで保証するのは「見ている位置・倍率が勝手に
                    // 飛ばない」こと。ensureNodeVisible (最小パン) は呼ばず、rerender 前後で translate/
                    // scale を保存→復元するだけ (viewBox origin 補正はしない = 残りノードの reflow は自然に)。
                    var _dtx = viewport.translateX, _dty = viewport.translateY, _ds = viewport.scale;
                    model.removeNode(nodeId);
                    if (typeof MindmapModel !== 'undefined') { MindmapModel.cleanupDanglingRefs(model, settings); }
                    scheduleSync(); rerender();
                    // rerender で安定化補正が入っても、Delete は「見ている pan/zoom を保持」に一本化する。
                    viewport.translateX = _dtx; viewport.translateY = _dty; viewport.scale = _ds;
                    applyViewport();
                    if (successorId && model.getNode(successorId)) {
                        focusNode(successorId, false); // preventScroll 付き = native scroll も起きない
                    } else {
                        setFocused(null);
                    }
                    return;
                case 'ArrowUp':
                case 'ArrowDown':
                case 'ArrowLeft':
                case 'ArrowRight': {
                    e.preventDefault();
                    var dir = e.key.replace('Arrow', '').toLowerCase();
                    var adj = (typeof MindmapLayout !== 'undefined' && runtime.layout)
                        ? MindmapLayout.findAdjacent(runtime.layout.positions, nodeId, dir, settings.layout || 'right')
                        : null;
                    if (adj) {
                        focusNode(adj, false); // 選択のみ (編集開始しない, C10)
                        // 移動・追加時の最小追従 (TASK-50): 移動先が画面外なら最小パン。
                        // 上下左右すべて対称 (現状の「上は追従しない/下は中央」の非対称を解消)。
                        // 矢印移動は rerender せず選択のみ変わるので DOM は既存 → 直接可視判定。
                        ensureNodeVisible(adj);
                    }
                    return;
                }
            }

            // #8 (iteration 23 / TASK-61, decision-type-to-edit-nondestructive):
            // 確定 (非編集) ノード上で印字可能な 1 文字キーを打ったら編集開始する
            // (Space を押さずにいきなりタイプで編集モードに入る)。
            //   - 非破壊: focusNode(nodeId, true) は既存テキストを保持し caret を末尾に置く。
            //     その後タイプ文字を caret 位置へ挿入 = 「Space で編集開始してからタイプ」と同じ最終状態。
            //   - 修飾キー (Cmd/Ctrl/Alt) 併用はショートカット保護のため除外。
            //   - IME 変換開始 (keyCode 229 / isComposing) は冒頭ガードで既に除外済み。
            //   - title ノードも Space / dblclick と同様に編集可 (focusNode(true))。
            if (!mod && !e.altKey && e.key && e.key.length === 1) {
                e.preventDefault();
                focusNode(nodeId, true); // 既存テキスト保持・caret 末尾で編集開始
                if (typeof document !== 'undefined' && document.execCommand) {
                    try { document.execCommand('insertText', false, e.key); }
                    catch (ex) { insertTextAtCaret(nodeId, e.key); }
                } else {
                    insertTextAtCaret(nodeId, e.key);
                }
                adjustEditWidth(nodeId); // A7: タイプで伸びた分の横幅を追従
                return;
            }
        }

        // caret 位置にテキストを挿入する (execCommand フォールバック)。編集開始直後の caret は
        // focusNode(true) が末尾に置いているので、そこへ e.key を挿入する。
        function insertTextAtCaret(nodeId, ch) {
            var textEl = textElOf(nodeId);
            if (!textEl) { return; }
            var sel = (typeof window !== 'undefined') ? window.getSelection() : null;
            if (sel && sel.rangeCount && document.createRange) {
                var range = sel.getRangeAt(0);
                range.deleteContents();
                var tn = document.createTextNode(ch);
                range.insertNode(tn);
                range.setStartAfter(tn);
                range.collapse(true);
                sel.removeAllRanges();
                sel.addRange(range);
            } else {
                textEl.textContent = (textEl.textContent || '') + ch;
            }
        }

        // treeEl レベルで keydown を捕捉 (mindmap-node-text からバブルアップ)
        on(treeEl, 'keydown', handleKeydown);

        // #1/#2 (TASK-32): 編集中の重なり解消。
        // decision-edit-relayout-no-dom-recreate: rerender は呼ばない（DOM 再生成は caret 飛び・
        // IME 中断の原因）。編集ノードの DOM は一切触らず、下方ノードの foreignObject を Δh 分
        // translateY でずらすだけ。commit 時に正式 rerender で最終形が正しくなる。
        var _editBaseH = {};      // nodeId -> 編集開始時の box 高さ
        var _editBaseW = {};      // nodeId -> 編集開始時の foreignObject 幅 (FR-021-A7 横伸び基準)
        var _editRightEdge = {};  // nodeId -> 編集開始時の foreignObject 右端 x+width (FR-021-A7 left側=右端固定で左へ伸ばす基準, TASK-38)
        var _isComposing = false; // IME 変換中フラグ

        // 編集中の応急ずらし transform を translateX/translateY 合成で設定する。
        // shiftBelowNodes(縦) と shiftAsideNodes(横) が同一要素に別軸をかけても互いを消さない。
        function setNodeShift(el, dx, dy) {
            if (dx != null) { el.__mmDx = dx; }
            if (dy != null) { el.__mmDy = dy; }
            var x = el.__mmDx || 0, y = el.__mmDy || 0;
            el.style.transform = (x || y) ? ('translate(' + x + 'px,' + y + 'px)') : '';
        }

        // 編集ノードより「下」にあるノードの foreignObject を dy だけ平行移動する。
        // 下判定: 同レイアウト座標 (runtime.layout.positions) で編集ノードより y が大きく、
        // かつ x の符号（左右 side）が同じノード。編集ノード自身は動かさない。
        function shiftBelowNodes(nid, dy) {
            var positions = runtime.layout && runtime.layout.positions;
            if (!positions || !positions[nid]) { return; }
            var editY = positions[nid].y;
            var editX = positions[nid].x;
            var editSideRight = editX >= 0;
            var shifted = {}; // 下方ずらししたノードID
            for (var id in positions) {
                if (!positions.hasOwnProperty(id) || id === nid) { continue; }
                var p = positions[id];
                var sameSide = (p.x >= 0) === editSideRight;
                if (!sameSide) { continue; }
                if (p.y <= editY) { continue; } // 上または同じ高さは動かさない
                var foEl = _treeEl.querySelector('.mindmap-node[data-node-id="' + id + '"]');
                if (foEl) { setNodeShift(foEl, null, dy); shifted[id] = true; }
            }
            // #A: ずらしたノードに接続する link path も追従させる（端点がノードに届くように）。
            // 編集中の応急追従（両端 translateY だが commit の rerender で正確な positions に戻る）。
            var paths = _treeEl.querySelectorAll('.mindmap-link[data-target-id]');
            for (var pi = 0; pi < paths.length; pi++) {
                var pth = paths[pi];
                var tid = pth.getAttribute('data-target-id');
                var sid = pth.getAttribute('data-source-id');
                // target が下方ずらしされたノード → その link を dy 追従
                if (shifted[tid]) { setNodeShift(pth, null, dy); }
                else if (!shifted[sid]) { setNodeShift(pth, null, 0); } // 縦だけ元に戻す
            }
        }

        // FR-021-A7: 編集ノードの横幅拡張 dw に対し、押し出す対象を「編集ノードの子孫のみ」に
        // 限定する（TASK-42 #3）。従来は「同 side・編集ノードより深い x の全ノード」を押し出したため、
        // 下の兄弟サブツリー（root A とその子 ac1/ac2）のうち A は深くない→不動、ac1/ac2 は深い→
        // translateX され、A→ac リンクが離れた。編集ノードの幅変化が押し出すのは self の子孫だけ。
        // 編集ノード自身・祖先・兄弟サブツリー・逆 side は動かさない。
        function shiftAsideNodes(nid, dw) {
            var positions = runtime.layout && runtime.layout.positions;
            if (!positions || !positions[nid]) { return; }
            var editX = positions[nid].x;
            var editSideRight = editX >= 0;
            var dir = editSideRight ? 1 : -1;   // 右 side は右へ、左 side は左へ押し出す
            var dx = dir * dw;
            // 子孫 ID の集合を作る（getDescendantIds があれば使う、無ければ children 再帰）。
            var descSet = {};
            var descIds = (model.getDescendantIds ? model.getDescendantIds(nid) : null);
            if (!descIds) {
                descIds = [];
                var stack = [];
                var n0 = model.getNode ? model.getNode(nid) : (model.nodes && model.nodes[nid]);
                if (n0 && n0.children) { stack = n0.children.slice(); }
                while (stack.length) {
                    var cid = stack.pop();
                    descIds.push(cid);
                    var cn = model.getNode ? model.getNode(cid) : (model.nodes && model.nodes[cid]);
                    if (cn && cn.children) { for (var ci = 0; ci < cn.children.length; ci++) { stack.push(cn.children[ci]); } }
                }
            }
            for (var di = 0; di < descIds.length; di++) { descSet[descIds[di]] = true; }
            var shifted = {};
            for (var id in positions) {
                if (!positions.hasOwnProperty(id) || id === nid) { continue; }
                if (!descSet[id]) { continue; } // 編集ノードの子孫のみ押し出す（兄弟サブツリーは動かさない）
                var foEl = _treeEl.querySelector('.mindmap-node[data-node-id="' + id + '"]');
                if (foEl) { setNodeShift(foEl, dx, null); shifted[id] = true; }
            }
            var paths = _treeEl.querySelectorAll('.mindmap-link[data-target-id]');
            for (var pi = 0; pi < paths.length; pi++) {
                var pth = paths[pi];
                var tid = pth.getAttribute('data-target-id');
                var sid = pth.getAttribute('data-source-id');
                if (shifted[tid]) { setNodeShift(pth, dx, null); }
                else if (!shifted[sid]) { setNodeShift(pth, 0, null); } // 横だけ元に戻す
            }
        }

        // FR-021-A7: 編集中に横幅をリアルタイム拡張する。
        // 上限 280px（decision-a7-width-cap-280。commit の estimateMeasure と一致）。
        // 単一行（\n なし）: is-editing-nowrap で折り返さず横へ伸ばし t.scrollWidth で測る。
        // 複数行（\n あり, TASK-42 #2）: pre-wrap のまま（折り返し表示・caret/IME 無傷）だが、
        //   box 幅を「最長行の必要幅」に合わせて広げる（測定は offscreen clone を nowrap で測る）。
        var A7_MAX_W = 280;
        // #9/#10 (iteration 23 / TASK-63,64, generator_failures 2026-07-04): 編集中の box 幅も
        // 「テキスト実幅 + 水平 padding」。実 CSS は .mindmap-node-box { padding: 6px 10px } = 20px。
        // 従来の +24 は 4px 過大。render.js の PAD_H (=20) と同値にして editW == commitW を保つ。
        var A7_PAD_H = 20;
        // iteration 30: border-box の border 3px 分 + サブピクセル安全 1px = 4px。render.js の
        // BORDER_W と同値。短文が確定ノードで折り返す (Image #3/#4) の是正。editW == commitW を保つ。
        var A7_BORDER_W = 18; // iteration 32: border 3px + 1 文字分の余裕。render.js BORDER_W と同値。
        // iteration 31: flex gap(列 6px)。アイコン付きノードの icon↔text 間隔。render.js ICON_GAP と同値。
        var A7_ICON_GAP = 6;

        // 編集中の text 要素の「最長行の必要幅（画面座標 px）」を測る。
        // 編集ノードの live DOM は書き換えない（generator_failures 2026-07-02 原則）。
        // clone を offscreen に置き nowrap にして各行の scrollWidth 最大を得る。
        function measureLongestLineWidth(t, raw) {
            var clone = t.cloneNode(false); // 属性のみコピー（子は入れ直す）
            clone.removeAttribute('contenteditable');
            clone.removeAttribute('data-node-id');
            clone.classList.add('is-editing-nowrap'); // 折り返し禁止で自然幅を測る
            clone.style.position = 'absolute';
            clone.style.left = '-99999px';
            clone.style.top = '0';
            clone.style.width = 'auto';
            clone.style.maxWidth = 'none';
            clone.style.whiteSpace = 'nowrap';
            clone.style.flex = '0 0 auto'; // flex 伸長を止めて intrinsic 幅を測る (render.js と同方式)
            clone.style.visibility = 'hidden';
            var lines = (raw || '').split('\n');
            // #9/#10 (iteration 23 / TASK-63,64): clone を **document.body 直下**に置く。
            //   t.parentNode (.mindmap-node-box = flex; max-width:280) の中に置くと、absolute でも
            //   親コンテキストの影響で scrollWidth が実グリフより過小に出ることがあり (実測: box 内
            //   clone は body clone より ~16px 小さい)、編集中 (adjustEditWidth) と確定
            //   (render.measureRealWidth = body clone) で幅が食い違う (editW != commitW = TC-U3 の 16px 乖離)。
            //   render.js の measureRealWidth と同じく body 直下で測って editW == commitW を保つ。
            var host = (t.ownerDocument && t.ownerDocument.body) || document.body;
            host.appendChild(clone);
            var maxW = 0;
            for (var li = 0; li < lines.length; li++) {
                clone.textContent = (lines[li] === '' ? '​' : lines[li]);
                var w = clone.scrollWidth;
                if (w > maxW) { maxW = w; }
            }
            if (clone.parentNode) { clone.parentNode.removeChild(clone); }
            return maxW;
        }

        function adjustEditWidth(nid) {
            if (_isComposing) { return; }
            var t = textElOf(nid);
            if (!t || !(t.classList && t.classList.contains('is-editing'))) { return; }
            var fo = boxOf(nid) && boxOf(nid).parentNode; // foreignObject
            if (!fo || !fo.getAttribute) { return; }
            var scale = (runtime.viewport && runtime.viewport.scale) || 1;
            var box = t.closest && t.closest('.mindmap-node-box');
            if (!box) { return; }
            var raw = readEditableText(t);
            var isMultiline = raw.indexOf('\n') >= 0;
            // TASK-42 #2: 改行が入ったら nowrap（横伸びモード）を抜け pre-wrap（折り返し表示）へ。
            // ただし box 幅の追従は継続する（従来はここで return して幅固定 → バグ）。
            if (isMultiline && t.classList.contains('is-editing-nowrap')) {
                t.classList.remove('is-editing-nowrap');
            }
            // 必要幅（画面座標）を測る。単一行・複数行とも **offscreen clone を flex-neutral nowrap
            // にして intrinsic テキスト幅**を測る（measureLongestLineWidth）。
            // #9 (iteration 23 / TASK-63): 従来は単一行を live 要素の `t.scrollWidth` で測っていたが、
            //   `.mindmap-node-text` は `flex: 1 1 0` で box を埋めるまで伸長するため、`t.scrollWidth` は
            //   「テキスト実幅」ではなく「伸長後の clientWidth（= 現在の box 幅の内側）」を返す（実測:
            //   グリフ 8〜61px でも live scrollWidth は 58 に張り付き）。→ box 幅がテキストを追わず、
            //   テキストが現 box 幅を超えるまで固定 → その後まとめて追従、という非線形（EN/JP で font 差の
            //   分だけ挙動が食い違い、実機で EN が早期に 280 クランプに見えた真因）。clone を flex:0 0 auto;
            //   width:auto; nowrap で測れば EN/JP とも intrinsic 幅に線形追従する（render.js の
            //   measureRealWidth と同方式・editW == commitW を保つ, generator_failures 2026-07-04）。
            var needScreen = measureLongestLineWidth(t, raw);
            // + パディング/アイコン余白（render.js の measureRealWidth/estimateMeasure の
            //   PAD_H(=20)+iconPad に整合。editW == commitW を保つ, TASK-63/64）。
            // iteration 31: アイコン付きは icon 実測幅 + gap(6) を足す (推定 A7_PAD_H では
            //   実機 emoji 幅で不足しアイコン付き短文が折り返した)。render.js measureRealWidth と同方式。
            var icon = box.querySelector('.mindmap-node-icon');
            var iconPad = 0;
            if (icon) {
                var iconW = icon.getBoundingClientRect().width / scale;
                if (!(iconW > 0)) { iconW = A7_PAD_H; }
                iconPad = iconW + A7_ICON_GAP; // 一般余白は A7_BORDER_W が担う (render.js と一致)
            }
            var needInner = needScreen / scale + A7_PAD_H + A7_BORDER_W + iconPad;
            var baseW = _editBaseW[nid] || parseFloat(fo.getAttribute('width')) || 80;
            var targetW = Math.max(baseW, Math.min(A7_MAX_W, needInner));
            var curW = parseFloat(fo.getAttribute('width')) || baseW;
            if (targetW >= A7_MAX_W) {
                // 上限到達: 280 でクランプし、以降は折り返して縦伸び
                targetW = A7_MAX_W;
                t.classList.remove('is-editing-nowrap');
            }
            if (Math.abs(targetW - curW) < 1) { return; }
            fo.setAttribute('width', targetW);
            // FR-021-A7 (TASK-38): 伸長方向を side 別にする。
            // right 側 (x >= 0): 左端 x 固定で右へ伸ばす（x はいじらない, 従来）。
            // left 側 (x < 0) : 右端固定で左へ伸ばす（右端 = x + width を不変に保つよう x を更新）。
            var positions = runtime.layout && runtime.layout.positions;
            var editX = (positions && positions[nid]) ? positions[nid].x : 0;
            if (editX < 0) {
                var rightEdge = _editRightEdge[nid];
                if (rightEdge == null) {
                    rightEdge = (parseFloat(fo.getAttribute('x')) || 0) + curW;
                    _editRightEdge[nid] = rightEdge;
                }
                fo.setAttribute('x', rightEdge - targetW);
            }
            // 横方向の追従（子孫ノード・線を押し出す）。基準幅からの増分で計算。
            var dw = targetW - baseW;
            shiftAsideNodes(nid, dw);
        }

        function adjustEditOverlap(nid) {
            if (_isComposing) { return; } // IME 変換中はスキップ（compositionend でまとめて）
            var t = textElOf(nid);
            if (!t || !(t.classList && t.classList.contains('is-editing'))) { return; }
            var box = t.closest && t.closest('.mindmap-node-box');
            if (!box) { return; }
            var h = box.getBoundingClientRect().height;
            if (_editBaseH[nid] == null) { _editBaseH[nid] = h; return; }
            var dy = h - _editBaseH[nid];
            if (Math.abs(dy) <= 2) { return; }
            // DOM 再生成せず、下方ノードだけ translateY でずらす（caret/IME 無傷）
            shiftBelowNodes(nid, dy);
        }

        // iteration 27/28 (TASK-71/73): committed active ノード (is-focused・非編集) を
        // 「再 focus せずに」編集モードへ in-place 昇格する。既に focus 済みの要素の
        // contenteditable を true にするだけ (focusNode(true) と違い .focus() を呼ばない) ので
        // IME composition が途切れず、ひらがなで打ち始めても英数リセットされない。
        // caret は末尾へ (composition 中でなければ)。
        function promoteToEditing(nid) {
            if (!nid) { return; }
            var t = textElOf(nid);
            if (!t || !t.classList) { return; }
            if (t.classList.contains('is-editing')) { return; } // 既に編集中
            // 編集開始: 改行を含む生テキストを <br> 付きで編集用に流し込む (focusNode(true) と同じ)。
            var node = (nid === '__title__') ? { text: (ctx.titleText || '') } : model.getNode(nid);
            var raw = (node && node.text) || '';
            dropTitlePlaceholder(t, raw);
            if (raw.indexOf('\n') >= 0) {
                t.textContent = '';
                var parts = raw.split('\n');
                for (var pp = 0; pp < parts.length; pp++) {
                    if (pp > 0) { t.appendChild(document.createElement('br')); }
                    t.appendChild(document.createTextNode(parts[pp]));
                }
            }
            t.setAttribute('contenteditable', 'true'); // in-place (再 focus しない = IME 無傷)
            t.classList.add('is-editing');
            // 単一行 (改行なし) は横伸びモード。既存テキストの \n 有無で判定。
            if (raw.indexOf('\n') < 0) { t.classList.add('is-editing-nowrap'); }
            else { t.classList.remove('is-editing-nowrap'); }
            // caret を末尾へ (IME composition 中でなければ。composition 中は IME が caret を管理)。
            if (!_isComposing && typeof document !== 'undefined' && document.createRange) {
                try {
                    var range = document.createRange();
                    range.selectNodeContents(t);
                    range.collapse(false);
                    var sel = window.getSelection();
                    sel.removeAllRanges();
                    sel.addRange(range);
                } catch (ce) { /* noop */ }
            }
            // A7 基準 (編集開始時の高さ・幅) を記録 (focusNode(true) と同じ）。
            if (_editBaseH) {
                var eb = t.closest && t.closest('.mindmap-node-box');
                if (eb) { _editBaseH[nid] = eb.getBoundingClientRect().height; }
            }
            if (_editBaseW) {
                var fo = boxOf(nid) && boxOf(nid).parentNode;
                if (fo && fo.getAttribute) {
                    var w0 = parseFloat(fo.getAttribute('width')) || 0;
                    _editBaseW[nid] = w0;
                    var positions = runtime.layout && runtime.layout.positions;
                    var ex = (positions && positions[nid]) ? positions[nid].x : 0;
                    if (ex < 0 && _editRightEdge) { _editRightEdge[nid] = (parseFloat(fo.getAttribute('x')) || 0) + w0; }
                }
            }
        }

        on(treeEl, 'compositionstart', function(e) {
            var t = e.target;
            if (t && t.classList && t.classList.contains('mindmap-node-text')) {
                _isComposing = true;
                // committed active ノードで IME 合成が始まった → 編集モードへ昇格 (ひらがな type-to-edit)。
                promoteToEditing(t.getAttribute('data-node-id'));
                if (ctx.markEditing) { ctx.markEditing(); }   // 見直し 1: 入力中は外の変更を待たせる
            }
        });
        // 半角英数以外でも beforeinput (insertText / insertCompositionText) で committed active から
        // 編集へ昇格する保険 (compositionstart が発火しない IME/環境向け)。既に is-editing なら無害。
        on(treeEl, 'beforeinput', function(e) {
            var t = e.target;
            if (!t || !t.classList || !t.classList.contains('mindmap-node-text')) { return; }
            if (t.classList.contains('is-editing')) { return; }
            var it = e.inputType || '';
            if (it.indexOf('insert') === 0) { // insertText / insertCompositionText / insertFromComposition 等
                promoteToEditing(t.getAttribute('data-node-id'));
            }
        });
        on(treeEl, 'compositionend', function(e) {
            var t = e.target;
            if (!t || !t.classList || !t.classList.contains('mindmap-node-text')) { return; }
            _isComposing = false;
            if (ctx.markEditing) { ctx.markEditing(); }   // 見直し 1: 変換を確定してから待ちを数え直す
            // 変換確定後にまとめて調整（横幅 → 縦重なりの順。横伸びで高さも変わるため幅を先に）
            adjustEditWidth(t.getAttribute('data-node-id'));
            adjustEditOverlap(t.getAttribute('data-node-id'));
        });
        on(treeEl, 'input', function(e) {
            var t = e.target;
            if (!t || !t.classList || !t.classList.contains('mindmap-node-text')) { return; }
            // committed active への input (IME でない直接入力等) でも編集へ昇格。
            if (!t.classList.contains('is-editing')) { promoteToEditing(t.getAttribute('data-node-id')); }
            if (!t.classList.contains('is-editing')) { return; }
            // 見直し 1: 入力中は外の変更を待たせる（outliner の markActivelyEditing — 最後の入力から 1.5 秒。IME の変換中も）
            if (ctx.markEditing) { ctx.markEditing(); }
            if (e.isComposing || _isComposing) { return; } // IME 中は skip
            // FR-021-A7: 先に横幅を調整（横伸び or 上限到達で pre-wrap 遷移）→ その後に縦の重なり調整。
            adjustEditWidth(t.getAttribute('data-node-id'));
            adjustEditOverlap(t.getAttribute('data-node-id'));
        });

        // #B (TASK-33): blur/focusout で commit してテキスト消失を防ぐ（データ損失防止）。
        // commit キー(Enter/Tab/Esc)を押さずに別ノードクリック等でフォーカスが外れても、
        // 編集中テキストを model に保存する。commitEdit→rerender の再入を _committing でガード。
        var _committing = false;
        on(treeEl, 'focusout', function(e) {
            var t = e.target;
            if (!t || !t.classList || !t.classList.contains('mindmap-node-text')) { return; }
            // is-editing でない (= committed active から編集に入らず離脱) なら commit 不要。
            if (!(t.classList && t.classList.contains('is-editing'))) { return; }
            if (_committing) { return; }
            if (_isComposing) { return; } // IME 変換中の blur は compositionend 後に任せる
            var nid = t.getAttribute('data-node-id');
            _committing = true;
            try { commitEdit(nid); } finally { _committing = false; }
        });

        function markGroupSelected(gid) {
            _selectedGroupId = gid;
            ctx.selectedGroupId = gid; // rerender で render に伝える
        }

        // 現在編集中の別ノードがあれば commit する（#B 保険: focusout が先行しない環境用）。
        function commitEditingExcept(exceptId) {
            if (_committing) { return; }
            var editing = _treeEl.querySelector('.mindmap-node-text.is-editing');
            if (!editing) { return; }
            var eid = editing.getAttribute('data-node-id');
            if (eid === exceptId) { return; }
            _committing = true;
            try { commitEdit(eid); } finally { _committing = false; }
        }

        // --- クリックでフォーカス/選択 + ダブルクリックで編集 (TASK-08 選択) ---
        on(treeEl, 'click', function(e) {
            // クリック処理の前に、編集中の別ノードを commit（テキスト消失防止 #B）
            var clickedNodeEl = nodeElFromEvent(e);
            commitEditingExcept(clickedNodeEl ? clickedNodeEl.getAttribute('data-node-id') : null);
            // FR-MT-01: チェックボックス → checked トグル (collapse-handle と同 delegation パターン)。
            // preventDefault で native toggle に依存せず model を単一の真実に (rerender で DOM を作り直す)。
            // stopPropagation でノード選択・編集へ伝播させない。
            var cbEl = e.target.closest ? e.target.closest('.mindmap-node-checkbox') : null;
            if (cbEl) {
                e.preventDefault();
                e.stopPropagation();
                var cbId = cbEl.getAttribute('data-node-id');
                var cbNode = cbId ? model.getNode(cbId) : null;
                if (cbNode && (cbNode.checked === false || cbNode.checked === true)) {
                    pushUndo();
                    cbNode.checked = !cbNode.checked;
                    scheduleSync();
                    rerender();
                }
                return;
            }
            // 折りたたみハンドル
            var handle = e.target.closest ? e.target.closest('.mindmap-collapse-handle') : null;
            if (handle) {
                var hid = handle.getAttribute('data-node-id');
                var hn = model.getNode(hid);
                if (hn) { pushUndo(); hn.collapsed = !hn.collapsed; scheduleSync(); rerender(); }
                return;
            }
            var nodeEl = nodeElFromEvent(e);
            if (!nodeEl) {
                // グループ枠クリック (G5): メンバー(+子孫)を選択、グループを選択状態に
                var groupG = e.target.closest ? e.target.closest('.mindmap-group') : null;
                if (groupG) {
                    var gid = groupG.getAttribute('data-group-id');
                    var grp = (settings.groups || []).filter(function(x) { return x.id === gid; })[0];
                    if (grp && selected && selected.clear) {
                        selected.clear();
                        for (var gi = 0; gi < grp.nodeIds.length; gi++) {
                            selected.add(grp.nodeIds[gi]);
                            var desc = model.getDescendantIds ? (model.getDescendantIds(grp.nodeIds[gi]) || []) : [];
                            for (var di = 0; di < desc.length; di++) { selected.add(desc[di]); }
                        }
                        markGroupSelected(gid);
                        rerender();
                    }
                    return;
                }
                return;
            }
            // ノードクリック → グループ選択解除
            markGroupSelected(null);
            var nid = nodeEl.getAttribute('data-node-id');
            if (e.shiftKey || e.metaKey || e.ctrlKey) {
                if (selected) {
                    if (selected.has(nid)) { selected.delete(nid); } else { selected.add(nid); }
                    rerender();
                }
            } else {
                // #3 (iteration 23 / TASK-60) + iteration 25 / TASK-68:
                // 素のクリックはアンカーノードを唯一の選択にして active 化する。selected の
                // clear+add(nid)+paintSelection は focusNode(keepSelection 省略=既定) が担う
                // (active 移動で古い太枠が消える統一挙動)。以降 shift+click で累積する。
                // rerender せず class を直接付け替えるのは dblclick 対象 DOM の焼失回避のため
                // (generator_failures 2026-07-02)。focusNode が paintSelection まで行う。
                focusNode(nid, false);
            }
        });

        on(treeEl, 'dblclick', function(e) {
            var nodeEl = nodeElFromEvent(e);
            if (!nodeEl) { return; }
            var nid = nodeEl.getAttribute('data-node-id');
            if (nid === '__title__') { focusNode(nid, true); return; } // title 編集
            var node = model.getNode(nid);
            if (node && node.isPage && ctx.openPage) { ctx.openPage(nid); return; }
            // spec 20261208-1235-canvas-as-attachment D7: キャンバスのノードのダブルクリック = 今のタブで開く（ページのノードと同じ）
            if (node && ctx.canvasIdOf && ctx.canvasIdOf(node) && ctx.openCanvas) { ctx.openCanvas(nid, false); return; }
            focusNode(nid, true);
        });

        // --- D&D reparent (TASK-08) ---
        // ★ HTML5 Drag API（draggable 属性 + dragstart/drop）は SVG 要素（mindmap-node は
        //   foreignObject = SVG 名前空間）では Chromium/Electron が draggable を honor せず native drag が
        //   起動しない（実機で「ドラッグ自体できない」）。→ mouse(pointer) イベントで自前実装する。
        //   mousedown で候補を記録 → 閾値超え mousemove でドラッグ開始 → mouseup で elementFromPoint により
        //   drop 先を解決。frac(上下1/3=兄弟 / 中央=reparent) の判定ロジックは従来と同一。
        //   空白（node 以外）への drop は無効化（キャンセル）— 以前の Floating Topic 化は廃止。
        var DRAG_THRESHOLD = 4; // px。これ未満の移動は click 扱い（drag しない）
        var _mmDown = null;     // { nodeId, x, y, started }

        function clearDropTargets() {
            // 旧 mm-drop-target + 3 状態マーク（above/below/child）を全クリア
            var ts = treeEl.querySelectorAll('.mm-drop-target, .mm-drop-above, .mm-drop-below, .mm-drop-child');
            for (var i = 0; i < ts.length; i++) {
                ts[i].classList.remove('mm-drop-target', 'mm-drop-above', 'mm-drop-below', 'mm-drop-child');
            }
        }
        // clientX/Y 直下の drop 対象 node（title 除く）を返す。無ければ null。
        function dropTargetAt(clientX, clientY, draggedId) {
            var elAt = document.elementFromPoint(clientX, clientY);
            var nodeEl = elAt && elAt.closest ? elAt.closest('.mindmap-node') : null;
            if (!nodeEl || nodeEl.classList.contains('mindmap-title-node')) { return null; }
            var tid = nodeEl.getAttribute('data-node-id');
            if (!tid || tid === draggedId || model.isDescendant(tid, draggedId)) { return null; }
            return nodeEl;
        }
        // 対象ノード box の縦位置(clientY)から drop ゾーンを返す。マーク表示と drop 判定で共有し
        // 「線が出た位置＝実際の落下先」を保証する（frac 上端1/3=above=兄 / 下端1/3=below=弟 / 中央=child=子）。
        function dropZoneAt(clientY, rect) {
            var frac = (clientY - rect.top) / (rect.height || 1);
            if (frac < 0.33) { return 'above'; }
            if (frac > 0.67) { return 'below'; }
            return 'child';
        }

        on(treeEl, 'mousedown', function(e) {
            if (e.button !== 0) { return; }
            var nodeEl = e.target && e.target.closest ? e.target.closest('.mindmap-node') : null;
            // title 中心ノードは D&D 対象外
            if (!nodeEl || nodeEl.classList.contains('mindmap-title-node')) { return; }
            // 編集中の text 選択（ドラッグ選択）を阻害しないよう、is-editing 中は D&D しない
            var box = nodeEl.querySelector('.mindmap-node-text');
            if (box && box.classList && box.classList.contains('is-editing')) { return; }
            _mmDown = { nodeId: nodeEl.getAttribute('data-node-id'), x: e.clientX, y: e.clientY, started: false };
        });

        on(document, 'mousemove', function(e) {
            if (!_mmDown) { return; }
            if (!_mmDown.started) {
                if (Math.abs(e.clientX - _mmDown.x) < DRAG_THRESHOLD &&
                    Math.abs(e.clientY - _mmDown.y) < DRAG_THRESHOLD) { return; }
                _mmDown.started = true; // ドラッグ開始
                _dragState = { nodeId: _mmDown.nodeId };
                document.body.classList.add('mm-dragging');
                // FR-MM-DA: 掴んだ node を active（選択枠 is-selected）にする。単一選択に揃え、
                //   rerender せず paintSelection でクラス付替のみ（drag 中の rerender は掴んだ
                //   foreignObject を焼失させ drag を壊すため）。drop 後もこの選択が残る（active 維持）。
                if (selected && selected.clear) {
                    selected.clear();
                    if (_mmDown.nodeId) { selected.add(_mmDown.nodeId); }
                    if (setFocused) { setFocused(_mmDown.nodeId); }
                    paintSelection();
                }
            }
            // drop 先ハイライト: ゾーン別マーク（上辺線=兄 / 下辺線=弟 / 塗り=子）で
            // 「どこに落ちるか」を明示する。
            clearDropTargets();
            var t = dropTargetAt(e.clientX, e.clientY, _mmDown.nodeId);
            if (t) {
                var tb = t.querySelector('.mindmap-node-box');
                if (tb) {
                    var zone = dropZoneAt(e.clientY, t.getBoundingClientRect());
                    tb.classList.add(zone === 'above' ? 'mm-drop-above' : zone === 'below' ? 'mm-drop-below' : 'mm-drop-child');
                }
            }
        });

        on(document, 'mouseup', function(e) {
            if (!_mmDown) { return; }
            var down = _mmDown;
            _mmDown = null;
            if (!down.started) { return; } // 閾値未満 = click（D&D しない。click ハンドラに委ねる）
            document.body.classList.remove('mm-dragging');
            clearDropTargets();
            var draggedId = down.nodeId;
            _dragState = null;
            var targetEl = dropTargetAt(e.clientX, e.clientY, draggedId);
            if (targetEl) {
                // ノード上 drop: 上下 1/3 = 兄弟順序、中央 = 子として reparent
                var targetId = targetEl.getAttribute('data-node-id');
                var zone = dropZoneAt(e.clientY, targetEl.getBoundingClientRect()); // マーク表示と同一判定
                var targetNode = model.getNode(targetId);
                if (!targetNode) { return; }
                pushUndo();
                // attachFromFloating = moveNode + mindmap.x/y クリア + normalize。
                // 通常ノードは x/y が元々 null なので moveNode と同挙動（既存挙動不変）。
                // 既存の Floating Topic（迷子ノード）を node へ drag し戻したときは stale 座標が
                // 消えて構造ノードに正しく復帰する（ユーザーが迷子ノードを回収する経路）。
                // afterId のセマンティクスは moveNode と同一（attachFromFloating が素通し）。
                if (zone === 'above' || zone === 'below') {
                    var parentId = targetNode.parentId;
                    var afterId = (zone === 'below') ? targetId : prevSiblingId(model, targetId);
                    MindmapModel.attachFromFloating(model, draggedId, parentId, afterId);
                } else {
                    if (targetNode.collapsed) { targetNode.collapsed = false; }
                    MindmapModel.attachFromFloating(model, draggedId, targetId, null);
                }
                scheduleSync();
                rerender();
                ensureNodeVisible(draggedId);
            } else {
                // 空白（node 以外）へ drop → 無効化（キャンセル）。元の親/順序のまま。
                // 以前は Floating Topic 化していたが（parentId=null + rootIds 外 + mindmap.x/y）、
                // outliner モードは rootIds 起点でツリーを描くため floating topic が表示されず
                // 「消えた」ように見える（ユーザー報告 2026-07-21）。node は drop 時に moveNode する
                // だけでそれまで動かしていない → 「元に戻す」処理は不要。mm-dragging 解除 /
                // clearDropTargets / _dragState=null は上の共通処理で済んでいるので、ここは何もしない。
                // ※ MindmapModel.detachToFloating 自体は既存データ後方互換のため残す（呼ばないだけ）。
            }
        });

        // --- FR-MM-FD: 外部 md/ファイル/画像の D&D → ノード追加（outliner パリティ, ADRL-0001）---
        // treeEl（HTML div）に 1 本付け、elementFromPoint で対象 node を解決する
        //   （foreignObject per-node に付けるより堅牢。既存 dropTargetAt と同手法）。
        // ファイル読込〜host 呼び出し（FileReader/triage/サイズ制限/streaming）は outliner の
        //   handleFilesDrop/handleVscodeUrisDrop を ctx フック経由で共有（重い drop ロジックを複製しない）。
        // 外部 drop の position は provider が解釈する before/after/child（内部 D&D の above/below とは別語彙）。
        function fileDropPositionAt(clientY, rect) {
            var frac = (clientY - rect.top) / (rect.height || 1);
            if (frac < 0.25) { return 'before'; }
            if (frac > 0.75) { return 'after'; }
            return 'child';
        }
        // 外部 file drag 中の対象 node を返す（title 除く。dragged 自身の除外は不要＝外部ファイル）。
        function fileDropTargetAt(clientX, clientY) {
            var elAt = document.elementFromPoint(clientX, clientY);
            var nodeEl = elAt && elAt.closest ? elAt.closest('.mindmap-node') : null;
            if (!nodeEl || nodeEl.classList.contains('mindmap-title-node')) { return null; }
            return nodeEl;
        }
        function clearFileDropMarks() {
            var ts = treeEl.querySelectorAll('.mm-drop-before, .mm-drop-after, .mm-drop-child, .mm-drop-above, .mm-drop-below');
            for (var i = 0; i < ts.length; i++) {
                ts[i].classList.remove('mm-drop-before', 'mm-drop-after', 'mm-drop-child', 'mm-drop-above', 'mm-drop-below');
            }
        }
        var isAnyFilesDrag = ctx.isAnyFilesDragEvent || function() { return false; };
        var isFinderDrag = ctx.isFilesDragEvent || function() { return false; };
        var isVscodeDrag = ctx.isVscodeUriDragEvent || function() { return false; };
        // FR-MDD-02/04 (sprint 20260812-110538): tree md/file・md editor リンクの受け 4 種
        // (判定 + handler を outliner から ctx 共有 — ADRL-0056。受理は既存外部 files と同じ
        //  dragover/drop に合流し、drop 位置語彙も同じ before/after/child)
        var isTreeMd = ctx.isTreeMdDragEvent || function() { return false; };
        var isTreeFile = ctx.isTreeFileDragEvent || function() { return false; };
        var isTreeCanvas = ctx.isTreeCanvasDragEvent || function() { return false; };   // spec 20261208-1235-canvas-as-attachment D8
        var isMdFileLink = ctx.isMdFileLinkDrag || function() { return false; };
        var isMdSubpage = ctx.isMdSubpageDrag || function() { return false; };
        function isMindmapAcceptedDrag(e) {
            return isAnyFilesDrag(e) || isTreeMd(e) || isTreeFile(e) || isTreeCanvas(e) || isMdFileLink(e) || isMdSubpage(e);
        }

        on(treeEl, 'dragover', function(e) {
            // SYS-3 (design-review): paste listener と対称の stale ガード(destroy 漏れ時の防波堤)
            if (ctx.getViewMode && ctx.getViewMode() !== 'mindmap') { return; }
            if (!isMindmapAcceptedDrag(e)) { return; } // 受理対象のみ（内部 node D&D は mouse ベース）
            e.preventDefault();
            if (e.dataTransfer) { e.dataTransfer.dropEffect = 'copy'; }
            clearFileDropMarks();
            var nodeEl = fileDropTargetAt(e.clientX, e.clientY);
            if (nodeEl) {
                var tb = nodeEl.querySelector('.mindmap-node-box');
                if (tb) {
                    var pos = fileDropPositionAt(e.clientY, nodeEl.getBoundingClientRect());
                    // before/after は上辺/下辺線、child は塗り（既存 mm-drop-above/below/child の見た目を流用）
                    tb.classList.add(pos === 'before' ? 'mm-drop-above' : pos === 'after' ? 'mm-drop-below' : 'mm-drop-child');
                }
            }
        });
        on(treeEl, 'dragleave', function(e) {
            if (e.target === treeEl || !treeEl.contains(e.relatedTarget)) { clearFileDropMarks(); }
        });
        // ADRL-0031 (design-review SYS-2): webview に drop/dragend が届かないケース
        // (VS Code 横取り・外部へ抜ける drag)の window 終了安全網。on() 経由 = detach で解除
        on(window, 'dragend', function() { clearFileDropMarks(); });
        on(window, 'drop', function() { clearFileDropMarks(); }, true);
        on(treeEl, 'drop', function(e) {
            if (ctx.getViewMode && ctx.getViewMode() !== 'mindmap') { return; } // SYS-3 対称ガード
            if (!isMindmapAcceptedDrag(e)) { return; }
            e.preventDefault();
            clearFileDropMarks();
            var nodeEl = fileDropTargetAt(e.clientX, e.clientY);
            if (!nodeEl) { return; } // 空白への外部 drop は何もしない（node ターゲット必須）
            var targetId = nodeEl.getAttribute('data-node-id');
            var pos = fileDropPositionAt(e.clientY, nodeEl.getBoundingClientRect());
            // FR-MDD-02/04: custom MIME を Files より先に dispatch(outliner capture drop
            // :1237-1250 と同順。Excel 等が Files と custom を同時に積むケースの排他)
            // §4-2 rev2（TASK-45）: md + file 混在は結合 drop（outliner 面と同じ 1 回の結合 bridge）
            if (isTreeCanvas(e) && ctx.handleTreeCanvasDrop) {
                ctx.handleTreeCanvasDrop(e, targetId, pos);   // キャンバスが入っていれば md / 添付と混ざっても結合 batch 1 回（outliner と同じ）
            } else if (isTreeMd(e) && isTreeFile(e) && ctx.handleTreeItemsMixedDrop) {
                ctx.handleTreeItemsMixedDrop(e, targetId, pos);
            } else if (isTreeMd(e) && ctx.handleTreeMdDrop) {
                ctx.handleTreeMdDrop(e, targetId, pos);
            } else if (isTreeFile(e) && ctx.handleTreeFileDrop) {
                ctx.handleTreeFileDrop(e, targetId, pos);
            } else if (isMdFileLink(e) && ctx.handleMdFileLinkDrop) {
                ctx.handleMdFileLinkDrop(e, targetId, pos);
            } else if (isMdSubpage(e) && ctx.handleMdSubpageDrop) {
                ctx.handleMdSubpageDrop(e, targetId, pos);
            } else if (isFinderDrag(e) && ctx.handleFilesDrop) {
                // 結果反映（node 生成 + 添付 + renderTree）は outliner の dropFilesResult ハンドラが行う（mindmap 対応済み）
                ctx.handleFilesDrop(e, targetId, pos);
            } else if (isVscodeDrag(e) && ctx.handleVscodeUrisDrop) {
                ctx.handleVscodeUrisDrop(e, targetId, pos);
            }
        });

        // --- FR-MM-IP: 画像 cmd+v → node.images（outliner パリティ）---
        // active node（getFocused）に対し clipboardData の image を横取りして host.saveOutlinerImage 経路へ。
        // contenteditable への native 画像 paste（巨大 img が本文に入る/テキスト上に来る不安定）を preventDefault で抑止。
        // テキスト paste は preventDefault しない（既存の text paste 挙動を維持）。
        on(treeEl, 'paste', function(e) {
            // FR-OIP-01 (sprint 20260812-110538): 二重貼付の防波堤 2 点。
            // (1) defaultPrevented — outliner の handleNodePaste が先に処理した paste の
            //     バブリングを二重処理しない(X 系 keydown fallback :428 と同パターン)
            // (2) VIEW_MODE ガード — notes のファイル切替(updateData)は mindmap listener を
            //     teardown しないため、outliner view でもこの listener が stale 生存する。
            //     mindmap 表示中でなければ即 return(ctx.getViewMode は outliner.js への live closure)
            if (e.defaultPrevented) { return; }
            if (ctx.getViewMode && ctx.getViewMode() !== 'mindmap') { return; }
            var nid = getFocused ? getFocused() : null;
            if (!nid) { return; }
            var items = (e.clipboardData && e.clipboardData.items) || [];
            for (var i = 0; i < items.length; i++) {
                var it = items[i];
                if (it.kind === 'file' && it.type && it.type.indexOf('image/') === 0) {
                    e.preventDefault(); // ★ native 画像挿入を止め host 経路に一本化
                    var f = it.getAsFile();
                    if (!f) { continue; }
                    (function(nodeId) {
                        var reader = new FileReader();
                        reader.onload = function(ev) {
                            if (host && host.saveOutlinerImage) {
                                host.saveOutlinerImage(nodeId, ev.target.result, null);
                            }
                        };
                        reader.readAsDataURL(f);
                    })(nid);
                    return; // 画像 paste はここで完結(テキスト分岐に落とさない)
                }
            }
            // FR-MMC-02 (sprint 20260812-110538): テキスト/node paste — 非編集時のみ
            // フォーカス node の子として挿入(outliner の handleNodePaste 経路 =
            // 源選定 OutlinerClipSelect → pasteNodesFromText を ctx フックで共有。
            // 資産契約〔同一 note c=複製/x=流用・cross-note=常に複製〕は既存分岐に内蔵)。
            // 編集中(is-editing)は contenteditable のテキスト paste に委ねる。
            var pasteTextEl = textElOf(nid);
            if (pasteTextEl && pasteTextEl.classList && pasteTextEl.classList.contains('is-editing')) {
                return;
            }
            if (ctx.pasteIntoNodeFromEvent) {
                ctx.pasteIntoNodeFromEvent(e, nid);
            }
        });

        // ================= Wave 4-5: toolbar / zoom-pan / context menu / export =================

        var viewport = (runtime.viewport) || { scale: 1, translateX: 0, translateY: 0 };

        // #4/#5/#2 座標系是正 (iteration 22 / TASK-56, decision-viewport-transform-correct)。
        // mindmap の SVG viewBox origin = bounds.min − PAD (mindmap-render.js:526-533)。
        // .mindmap-viewport div に transform: translate(tx,ty) scale(s) がかかるので、
        //   画面座標 screen(P) = viewport.translate + scale·(P − (bounds.min − PAD))。
        // ★ PAD は render 側 (mindmap-render.js の `var pad = 120;`) と必ず一致させること。
        //   render の pad を変えたらここも合わせる (定数同期をコメントで明記)。
        var PAD = 120; // render の viewBox pad と一致 (mindmap-render.js:526)

        // ★ viewport 参照の同期 (iteration 22 / TASK-56)。
        //   MindmapRender.updateViewport(vp) は render 内部で `viewport = vp` と**参照ごと差し替える**
        //   (mindmap-render.js:825)。一方 interactions は attach 時に runtime.viewport (= その render
        //   時点の render.viewport オブジェクト) を捕捉して以降 in-place で mutate する。外部 (テストの
        //   resetViewport / pan プローブ / fit ボタン等) が `updateViewport(新オブジェクト)` を呼ぶと
        //   render.viewport は新オブジェクトになるが interactions が捕捉した古いオブジェクトは取り残され、
        //   両者が desync する。この状態で ensureNodeVisible が「実際の画面 rect (= render 適用後の
        //   transform を反映) から算出した dx」を「古い translate」に足すと、差分が二重に乗って過剰パン
        //   になる (open-centering で -377 に mutate 済みのまま resetViewport 後もそれを基準にしてしまう等)。
        //   → viewport を mutate する直前に render の live viewport から現在値を取り込み、常に「今画面に
        //   適用されている translate/scale」を基準に増分させる。render が同一オブジェクトを返す通常時は
        //   値が一致するので no-op (既存挙動不変)。
        function syncViewport() {
            if (typeof MindmapRender !== 'undefined' && MindmapRender.getViewport) {
                var live = MindmapRender.getViewport();
                if (live && live !== viewport) {
                    viewport.translateX = live.translateX;
                    viewport.translateY = live.translateY;
                    viewport.scale = live.scale;
                }
            }
        }

        function applyViewport() {
            if (typeof MindmapRender !== 'undefined' && MindmapRender.updateViewport) {
                MindmapRender.updateViewport(viewport);
            }
        }

        // #7 (iteration 23 / TASK-62): 構造変更操作 (グループ作成等) の rerender をまたいで viewport を
        //   不動に保つ。実測 (本番同等 3 段 DOM・genuinely scrollable・実クリック) では createGroup は
        //   node positions を変えない → フレーム安定化 (render.js) は 0 補正で標準経路でも viewport は
        //   不変だった。ただし実機 (VS Code webview) では context-menu 経由の focus 遷移で native focus
        //   scroll が起きたり、rerender タイミングで viewport 同期がぶれる可能性がある (静的読解では
        //   断定不能・headless で再現せず)。→ 防御的に「操作前の live viewport を捕捉 → 操作 (createGroup
        //   + rerender) → 捕捉値を復元 + native scroll を 0 に戻す」で不動を保証する。
        //   restore は placeSvgAtScreen/pan 等の updateViewport 経由 (= _skipStabilizeOnce を立てる) なので、
        //   直後の安定化と競合しない。テストが load-bearing 検証で無効化できるよう module フラグで公開。
        function withViewportFrozen(action, refIdOverride) {
            if (!_freezeViewportOnStructuralEdit) { action(); return; }
            syncViewport();
            var tx0 = viewport.translateX, ty0 = viewport.translateY, s0 = viewport.scale;
            // [C] (iteration 24 / TASK-67): raw translate の復元だけでは不十分。scale≠1 で group 作成すると
            //   bounds.min/幅が動き viewBox が変化するため、translate を同値に戻しても全ノードが一様に
            //   平行移動する (実測: scale=1.2 で ~(−10,+11)px)。runtime.layout は rerender で新オブジェクトに
            //   差し替わり差分が取れないので、**screen 空間**で基準ノード (右クリック対象 = 位置が安定) の
            //   移動量を実測し、その分だけ translate を逆補正する。全ノードが同一シフトを受ける group 作成
            //   では 1 ノードの counter-shift で全体が戻る (viewBox origin/幅の両効果を screen 実測が捉える)。
            // 注: Delete のように「基準近傍が局所再レイアウトされる」ケースはこの方式が誤補正するため、
            //   Delete は withViewportFrozen を使わず translate/scale 保存→復元のみで処理する (TASK-70)。
            var refId = refIdOverride || (getFocused && getFocused()) || ((model.rootIds && model.rootIds.length) ? model.rootIds[0] : null);
            var refBefore = null;
            if (refId) {
                var foB = _treeEl && _treeEl.querySelector('.mindmap-node[data-node-id="' + refId + '"]');
                if (foB) { var rb = foB.getBoundingClientRect(); refBefore = { x: rb.left + rb.width / 2, y: rb.top + rb.height / 2 }; }
            }
            // scroll 祖先 (.outliner-scroll-content 等) の scroll 位置も捕捉 (native focus scroll 対策)。
            var scrollAnc = _treeEl && _treeEl.closest ? _treeEl.closest('.outliner-scroll-content') : null;
            var st0 = scrollAnc ? scrollAnc.scrollTop : 0;
            var sl0 = scrollAnc ? scrollAnc.scrollLeft : 0;
            action();
            // rerender 後: まず raw translate を復元 (scale も戻す)。
            viewport.scale = s0;
            viewport.translateX = tx0; viewport.translateY = ty0;
            applyViewport();
            // 基準ノードの screen 移動量を実測し、その分だけ translate を逆補正 (viewBox シフト吸収)。
            if (refId && refBefore) {
                var foA = _treeEl && _treeEl.querySelector('.mindmap-node[data-node-id="' + refId + '"]');
                if (foA) {
                    var ra = foA.getBoundingClientRect();
                    var dx = (ra.left + ra.width / 2) - refBefore.x;
                    var dy = (ra.top + ra.height / 2) - refBefore.y;
                    if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
                        viewport.translateX -= dx;
                        viewport.translateY -= dy;
                        applyViewport();
                    }
                }
            }
            // native focus scroll で scroll 祖先が動いていたら元に戻す。
            var scrollAnc2 = _treeEl && _treeEl.closest ? _treeEl.closest('.outliner-scroll-content') : null;
            if (scrollAnc2) {
                if (scrollAnc2.scrollTop !== st0) { scrollAnc2.scrollTop = st0; }
                if (scrollAnc2.scrollLeft !== sl0) { scrollAnc2.scrollLeft = sl0; }
            }
        }

        // 実可視領域 (treeEl 矩形 ∩ window)。iteration 21 (TASK-54) と同じ実可視端の取り方。
        // window が取れない環境 (テスト等) は treeEl 矩形をそのまま使う。
        function visibleFrame() {
            var vr = treeEl.getBoundingClientRect();
            var winW = (typeof window !== 'undefined' && window.innerWidth) ? window.innerWidth : vr.right;
            var winH = (typeof window !== 'undefined' && window.innerHeight) ? window.innerHeight : vr.bottom;
            var visLeft = Math.max(vr.left, 0);
            var visRight = Math.min(vr.right, winW);
            var visTop = Math.max(vr.top, 0);
            var visBottom = Math.min(vr.bottom, winH);
            return {
                left: visLeft, right: visRight, top: visTop, bottom: visBottom,
                cx: (visLeft + visRight) / 2, cy: (visTop + visBottom) / 2,
                width: visRight - visLeft, height: visBottom - visTop
            };
        }

        // SVG 座標 (svgX,svgY) を画面座標 (screenX,screenY) に置く viewport.translate を計算する。
        // ★ .mindmap-viewport は treeEl 内で position:absolute; top:0; left:0; transform-origin:0 0
        //   なので transform (translate) は **treeEl の左上原点相対**。一方 screenX/screenY は
        //   window/getBoundingClientRect の絶対座標なので、treeEl.left/top を引いて treeEl 相対に
        //   変換してから translate を求める (この変換を忘れると treeEl.top 分ずれる)。
        //   screen = treeEl.left/top + translate + scale·(svg − (b.min − PAD))
        //   ⇒ translate = (screen − treeEl.left/top) − scale·(svg − (b.min − PAD))。
        // scale は既存 viewport.scale を使う (呼び出し側が先に scale を確定してから呼ぶ)。
        function placeSvgAtScreen(svgX, svgY, screenX, screenY) {
            var b = runtime.layout && runtime.layout.bounds;
            if (!b) { return; }
            var s = viewport.scale || 1;
            var tr = treeEl.getBoundingClientRect();
            viewport.translateX = (screenX - tr.left) - s * (svgX - (b.minX - PAD));
            viewport.translateY = (screenY - tr.top) - s * (svgY - (b.minY - PAD));
        }

        // [M] iteration 29 / TASK-78: 指定ノードを画面中心へパンする (検索の巡回中央化用)。
        // その SVG 座標を可視領域中心に placeSvgAtScreen で置く。scale は変えない。
        function centerOnNode(nodeId) {
            var positions = runtime.layout && runtime.layout.positions;
            if (!positions || !positions[nodeId]) { return; }
            syncViewport();
            var vis = visibleFrame();
            placeSvgAtScreen(positions[nodeId].x, positions[nodeId].y, vis.cx, vis.cy);
            applyViewport();
        }
        _centerOnNodeFn = centerOnNode; // module-level 検索 API から呼べるよう参照を保持

        // #5 fit: content bbox [b.min, b.max] を実可視領域に収める scale + bbox 中心を可視中心へ。
        function fitToScreen() {
            var b = runtime.layout && runtime.layout.bounds;
            if (!b) { return; }
            syncViewport();
            var vis = visibleFrame();
            var bw = Math.max(b.maxX - b.minX, 1), bh = Math.max(b.maxY - b.minY, 1);
            var margin = 40;
            var scale = Math.min(vis.width / (bw + 2 * margin), vis.height / (bh + 2 * margin), 2);
            scale = Math.max(0.2, Math.min(4, scale || 1));
            viewport.scale = scale;
            // bbox 中心を可視領域中心に置く (placeSvgAtScreen は確定済み scale を使う)。
            var cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2;
            placeSvgAtScreen(cx, cy, vis.cx, vis.cy);
            applyViewport();
        }

        // [A] (iteration 24 / TASK-65, decision-zoom-anchor-active-node): ズームは共通ヘルパ
        // zoomTo(newScale) を通す。active(focused) node があればその SVG 点をズーム後に画面中心へ
        // 寄せる。active 無しなら現可視領域中心に対応する SVG 点をその場で維持する（その場ズーム）。
        // toolbar +/− と wheel の両方から呼ぶ（挙動を統一）。
        function zoomTo(newScale) {
            var b = runtime.layout && runtime.layout.bounds;
            if (!b) { return; }
            syncViewport();
            var clamped = Math.max(0.2, Math.min(4, newScale));
            var vis = visibleFrame();
            // アンカー SVG 点と、その点を置く画面座標を決める。
            var fid = getFocused && getFocused();
            var positions = runtime.layout && runtime.layout.positions;
            var anchor = (fid && positions && positions[fid]) ? positions[fid] : null;
            var svgX, svgY, screenX, screenY;
            if (anchor) {
                // active node: ズーム後に画面中心へ寄せる（ユーザー要望）。
                svgX = anchor.x; svgY = anchor.y;
                screenX = vis.cx; screenY = vis.cy;
            } else {
                // active 無し: 可視領域中心に写っている SVG 点を維持（その場ズーム）。
                // 現 scale/translate から可視中心の SVG 座標を逆算する。
                var s0 = viewport.scale || 1;
                var tr = treeEl.getBoundingClientRect();
                svgX = ((vis.cx - tr.left) - viewport.translateX) / s0 + (b.minX - PAD);
                svgY = ((vis.cy - tr.top) - viewport.translateY) / s0 + (b.minY - PAD);
                screenX = vis.cx; screenY = vis.cy;
            }
            viewport.scale = clamped;
            placeSvgAtScreen(svgX, svgY, screenX, screenY);
            applyViewport();
        }

        // --- toolbar ---
        var toolbar = treeEl.querySelector('.mindmap-toolbar');
        if (toolbar) {
            on(toolbar, 'change', function(e) {
                var t = e.target;
                if (t && t.getAttribute && t.getAttribute('data-mm-action') === 'layout') {
                    pushUndo();
                    MindmapModel.setLayout(settings, t.value);   // 正典（MCP の fractal_outliner の mindmap-layout と同じ）
                    // [G] (iteration 29 / TASK-75): 形状変更後は title 中央ノードを画面中心へ。
                    _needsOpenCenter = true;
                    scheduleSync();
                    rerender();
                }
            });
            on(toolbar, 'click', function(e) {
                var t = e.target;
                var action = t && t.getAttribute && t.getAttribute('data-mm-action');
                if (!action) { return; }
                if (action === 'zoom-in') { zoomTo((viewport.scale || 1) * 1.2); }
                else if (action === 'zoom-out') { zoomTo((viewport.scale || 1) / 1.2); }
                else if (action === 'fit') { fitToScreen(); }
                else if (action === 'export') { doExport(t.getAttribute('data-mm-value')); }
            });
        }

        // --- zoom (Ctrl/Cmd + wheel) + pan (空白ドラッグ) ---
        on(treeEl, 'wheel', function(e) {
            if (!(e.ctrlKey || e.metaKey)) { return; }
            e.preventDefault();
            syncViewport();
            // #4: deltaY に比例した滑らかな係数。Mac トラックパッドのピンチは wheel を高頻度
            // 発火するため、固定倍率だと一気にズームしてしまう。exp(-deltaY*K) で連続的にする。
            // iteration 27 (TASK-72): K=0.0015・clamp 0.9〜1.1 は「少しずつしか変わらず遅い」との
            // 報告 → K=0.003・clamp 0.8〜1.25 に上げて 1 イベントあたりの変化量を増やす (体感を速く)。
            var K = 0.003;
            var factor = Math.exp(-e.deltaY * K);
            factor = Math.max(0.8, Math.min(1.25, factor));
            // [A] (TASK-65): active node を画面中心へ寄せながらズーム（toolbar +/− と統一）。
            zoomTo((viewport.scale || 1) * factor);
        }, { passive: false });

        var panning = null;
        on(treeEl, 'mousedown', function(e) {
            // 空白部 (ノードでない) のみパン
            if (nodeElFromEvent(e) || (e.target.closest && (e.target.closest('.mindmap-toolbar') || e.target.closest('.mindmap-minimap')))) { return; }
            syncViewport();
            panning = { x: e.clientX, y: e.clientY, tx: viewport.translateX, ty: viewport.translateY };
        });
        on(document, 'mousemove', function(e) {
            if (!panning) { return; }
            viewport.translateX = panning.tx + (e.clientX - panning.x);
            viewport.translateY = panning.ty + (e.clientY - panning.y);
            applyViewport();
        });
        on(document, 'mouseup', function() { panning = null; });

        // --- minimap click → move viewport (#4 iteration 22 / TASK-56) ---
        // minimap の dot は (p − bounds.min)·miniScale で描画される (mindmap-render.js:700-701)
        // ので、クリック割合 fx/fy → SVG 座標 tx=b.minX+fx·bw, ty=b.minY+fy·bh。その SVG 座標を
        // 可視領域中心に placeSvgAtScreen で置く。旧実装は viewBox origin 項 (b.min − PAD) が
        // 抜けていて、どこをクリックしても同方向 (左上) へ飛んでいた。
        var minimap = treeEl.querySelector('.mindmap-minimap');
        if (minimap) {
            on(minimap, 'click', function(e) {
                var b = runtime.layout && runtime.layout.bounds;
                if (!b) { return; }
                syncViewport();
                var r = minimap.getBoundingClientRect();
                var fx = (e.clientX - r.left) / (r.width || 1);
                var fy = (e.clientY - r.top) / (r.height || 1);
                var tx = b.minX + fx * (b.maxX - b.minX);
                var ty = b.minY + fy * (b.maxY - b.minY);
                var vis = visibleFrame();
                placeSvgAtScreen(tx, ty, vis.cx, vis.cy);
                applyViewport();
            });
        }

        // --- context menu (style / group / relationship / floating) ---
        on(treeEl, 'contextmenu', function(e) {
            var nodeEl = nodeElFromEvent(e);
            e.preventDefault();
            closeContextMenu();
            // FR-GC-01 (sprint 20260727-080242): group 枠上の右クリックは Group 用メニュー。
            // 従来は nodeEl のみ判定して group 上が「空白扱い」に落ち、選択済みノードから
            // Create Group が出るバグだった。ノードが枠に重なる場合はノード優先 (nodeEl 先勝ち)。
            if (!nodeEl) {
                var groupEl = e.target.closest ? e.target.closest('.mindmap-group') : null;
                if (groupEl) {
                    var ctxGid = groupEl.getAttribute('data-group-id');
                    if (ctxGid) {
                        // メニュー対象を選択状態に (視覚整合)。既存 click 選択 (:1126) と同じく
                        // rerender で is-selected 枠を反映 (menu は document.body 直下なので消えない)
                        if (_selectedGroupId !== ctxGid) { markGroupSelected(ctxGid); rerender(); }
                        var gMenu = buildGroupContextMenu(ctxGid, e.clientX, e.clientY);
                        document.body.appendChild(gMenu);
                        // FR-MFIT-01/02/03: viewport 収め（flip → clamp → max-height）を共有ヘルパへ委譲。
                        // typeof ガードは登録漏れ時に silent no-op になるため使わず、未登録は即座に分かる形にする。
                        window.__menuPlacement.place(gMenu, { x: e.clientX, y: e.clientY });
                        if (typeof MindmapRender !== 'undefined' && MindmapRender._trackBodyEl) {
                            MindmapRender._trackBodyEl(gMenu);
                        }
                        _contextMenuEl = gMenu;
                        return;
                    }
                }
            }
            var menu = buildContextMenu(nodeEl ? nodeEl.getAttribute('data-node-id') : null, e.clientX, e.clientY);
            document.body.appendChild(menu);
            // FR-MFIT-01/02/03: viewport 収め（flip → clamp → max-height）を共有ヘルパへ委譲。
            // typeof ガードは登録漏れ時に silent no-op になるため使わず、未登録は即座に分かる形にする。
            window.__menuPlacement.place(menu, { x: e.clientX, y: e.clientY });
            if (typeof MindmapRender !== 'undefined' && MindmapRender._trackBodyEl) {
                MindmapRender._trackBodyEl(menu);
            }
            _contextMenuEl = menu;
        });
        // 外クリックで閉じる
        on(document, 'mousedown', function(e) {
            if (_contextMenuEl && !_contextMenuEl.contains(e.target)) { closeContextMenu(); }
        });

        // FR-GC-02: Group rename 用ダイアログ。window.prompt は VS Code webview でブロックされる
        // ため、outliner.js:2652 openRenameColumnDialog と同型のカスタム DOM ダイアログを使う
        // (同じ .outliner-add-col-* CSS クラスを流用 = 追加 CSS 不要)。
        // 確定 (Save/Enter): 同値なら no-op、空文字は label 消去 (枠は残る)。キャンセル/Esc: 変更なし。
        function openRenameGroupDialog(groupId, cur) {
            var existing = document.querySelector('.outliner-add-col-dialog');
            if (existing) { existing.remove(); }
            var dialog = document.createElement('div');
            dialog.className = 'outliner-add-col-dialog';
            dialog.style.position = 'fixed';
            dialog.style.left = '50%';
            dialog.style.top = '40%';
            dialog.style.transform = 'translate(-50%, -50%)';
            dialog.addEventListener('contextmenu', function(ev) { ev.preventDefault(); });

            var label = document.createElement('div');
            label.className = 'outliner-add-col-label';
            label.textContent = 'Group name';
            dialog.appendChild(label);

            var nameInput = document.createElement('input');
            nameInput.type = 'text';
            nameInput.className = 'outliner-add-col-name';
            nameInput.value = cur;
            dialog.appendChild(nameInput);

            function commit() {
                var next = nameInput.value; // 空文字 = label 消去を許可 (trim で弾かない)
                dialog.remove();
                if (next === cur) { return; } // 同値は no-op (undo も積まない)
                pushUndo();
                if (typeof MindmapModel !== 'undefined') {
                    MindmapModel.updateGroup(settings, groupId, { label: next });
                }
                scheduleSync(); rerender();
            }

            var btnRow = document.createElement('div');
            btnRow.className = 'outliner-add-col-buttons';
            var cancelBtn = document.createElement('button');
            cancelBtn.type = 'button';
            cancelBtn.textContent = 'Cancel';
            cancelBtn.addEventListener('click', function() { dialog.remove(); });
            var okBtn = document.createElement('button');
            okBtn.type = 'button';
            okBtn.textContent = 'Save';
            okBtn.addEventListener('click', commit);
            btnRow.appendChild(cancelBtn);
            btnRow.appendChild(okBtn);
            dialog.appendChild(btnRow);

            document.body.appendChild(dialog);
            if (typeof MindmapRender !== 'undefined' && MindmapRender._trackBodyEl) {
                MindmapRender._trackBodyEl(dialog); // mindmap 破棄時に一緒に消す (menu と同じ管理)
            }
            setTimeout(function() { nameInput.focus(); nameInput.select(); }, 0);

            nameInput.addEventListener('keydown', function(e) {
                if (e.key === 'Enter') { e.preventDefault(); commit(); }
                else if (e.key === 'Escape') { e.preventDefault(); dialog.remove(); }
                e.stopPropagation(); // mindmap の keydown (Delete 等) に食われない
            });
        }

        // FR-GC-02/03 (sprint 20260727-080242): Group 用コンテキストメニュー。
        // Rename Group… (prompt → updateGroup) と Delete Group (removeGroup) の 2 項目のみ。
        // Create Group / ノード用項目 / Fit to screen は出さない。
        function buildGroupContextMenu(groupId, x, y) {
            var menu = document.createElement('div');
            menu.className = 'mindmap-context-menu';
            menu.style.left = x + 'px';
            menu.style.top = y + 'px';
            function item(label, fn, danger) {
                var it = document.createElement('div');
                // 危険な項目（Delete Group）は文字 danger・hover danger-soft（menu の共通の形 — modern-2026 §7.6）
                it.className = 'mindmap-ctx-item' + (danger ? ' danger' : '');
                it.textContent = label;
                it.addEventListener('click', function() { fn(); closeContextMenu(); });
                menu.appendChild(it);
            }
            var grp = (settings.groups || []).filter(function(g) { return g.id === groupId; })[0];
            item('Rename Group…', function() {
                // window.prompt は VS Code webview でブロックされるため使わない
                // (outliner.js:2652 openRenameColumnDialog と同じ判断・同 CSS クラスのカスタムダイアログ)。
                openRenameGroupDialog(groupId, (grp && grp.label) || '');
            });
            item('Delete Group', function() {
                pushUndo();
                if (typeof MindmapModel !== 'undefined') {
                    MindmapModel.removeGroup(settings, groupId);
                }
                markGroupSelected(null);
                scheduleSync(); rerender();
            }, true);
            return menu;
        }

        function buildContextMenu(nodeId, x, y) {
            var menu = document.createElement('div');
            menu.className = 'mindmap-context-menu';
            menu.style.left = x + 'px';
            menu.style.top = y + 'px';
            function item(label, fn) {
                var it = document.createElement('div');
                it.className = 'mindmap-ctx-item';
                it.textContent = label;
                it.addEventListener('click', function() { fn(); closeContextMenu(); });
                menu.appendChild(it);
            }
            var selectedIds = selected ? Array.from(selected) : [];
            // グループ作成の対象集合 (#3 iteration 22 / TASK-57):
            //   selected があれば selected、無ければ右クリックしたノード 1 個。
            //   右クリックが空白 (nodeId なし) かつ selected も空なら対象なし。
            //   1 ノードグループも許可 (groupTargets.length >= 1 で「Create Group (N)」)。
            var groupTargets = selectedIds.length ? selectedIds : (nodeId ? [nodeId] : []);
            function addClearScopeItem() {
                if (ctx.scopeRootId && typeof ctx.setScope === 'function') {
                    item((ctx.i18n && ctx.i18n.outlinerClearScope) || 'Clear Scope', function() { ctx.setScope(null); });
                }
            }
            function addGroupItem() {
                if (groupTargets.length >= _groupMinSelection) {
                    item('Create Group (' + groupTargets.length + ')', function() {
                        // #7 (TASK-62): グループ作成の rerender をまたいで viewport を不動に保つ。
                        withViewportFrozen(function() {
                            pushUndo();
                            MindmapModel.createGroup(settings, groupTargets, '', null);
                            scheduleSync(); rerender();
                        });
                    });
                }
            }
            if (nodeId) {
                // スタイル: 色プリセット（7 色 + 消す — 一覧と付け方は正典 MindmapModel.NODE_FILLS / setNodeFill。MCP の fractal_outliner と同じ）
                var palette = MindmapModel.NODE_FILLS.concat([null]);
                var colorRow = document.createElement('div');
                colorRow.className = 'mindmap-ctx-colors';
                palette.forEach(function(c) {
                    var sw = document.createElement('button');
                    sw.className = 'mindmap-ctx-swatch';
                    sw.style.background = c || 'transparent';
                    if (!c) { sw.textContent = '×'; sw.title = 'Clear'; }
                    sw.addEventListener('click', function() {
                        pushUndo();
                        var targets = selectedIds.length ? selectedIds : [nodeId];
                        MindmapModel.setNodeFill(model, targets, c);
                        scheduleSync(); rerender(); closeContextMenu();
                    });
                    colorRow.appendChild(sw);
                });
                menu.appendChild(colorRow);
                // 枠形状（一覧と付け方は正典 MindmapModel.NODE_SHAPES / setNodeShape — MCP の fractal_outliner と同じ）
                MindmapModel.NODE_SHAPES.forEach(function(shape) {
                    item('Shape: ' + shape, function() {
                        pushUndo();
                        var targets = selectedIds.length ? selectedIds : [nodeId];
                        MindmapModel.setNodeShape(model, targets, shape);
                        scheduleSync(); rerender();
                    });
                });
                // FR-MT-03: チェックボックス Add/Remove (outliner :6395-6414 と同じ出し分け・同 i18n キー)。
                // title 中心ノード (__title__) は対象外。i18n は ctx.i18n を明示読み
                // (mindmap-interactions.js は i18n を直接持たない — ctx から個別に取る作り)。
                if (nodeId !== '__title__') {
                    var cbCtxNode = model.getNode(nodeId);
                    if (cbCtxNode) {
                        if (cbCtxNode.checked === null || cbCtxNode.checked === undefined) {
                            item((ctx.i18n && ctx.i18n.outlinerAddCheckbox) || 'Add Checkbox', function() {
                                pushUndo();
                                cbCtxNode.checked = false;
                                scheduleSync(); rerender();
                            });
                        } else {
                            item((ctx.i18n && ctx.i18n.outlinerRemoveCheckbox) || 'Remove Checkbox', function() {
                                pushUndo();
                                cbCtxNode.checked = null;
                                scheduleSync(); rerender();
                            });
                        }
                    }
                }
                // 20261018-1512 D3: Scope / Clear Scope（outliner の右クリックメニューと同じ文言・同じ setScope）
                if (nodeId !== '__title__' && typeof ctx.setScope === 'function') {
                    item((ctx.i18n && ctx.i18n.outlinerScope) || 'Scope', function() { ctx.setScope(nodeId); });
                }
                addClearScopeItem();
                // グループ作成 (単一ノード or 複数選択、#3 TASK-57)。
                //   groupTargets = selected があれば selected、無ければ右クリックノード 1 個。
                addGroupItem();
                // 関連線 (選択が1つ + nodeId が別)
                if (selectedIds.length === 1 && selectedIds[0] !== nodeId) {
                    item('Link ' + selectedIds[0] + ' → ' + nodeId, function() {
                        pushUndo();
                        MindmapModel.createRelationship(settings, selectedIds[0], nodeId, '', null);
                        scheduleSync(); rerender();
                    });
                }
            } else {
                // 空白右クリック: 選択が 1 つ以上あれば group 項目を出す (#3 TASK-57)。
                //   groupTargets は selectedIds (空白では nodeId 無しなので nodeId 分岐に落ちない)。
                //   選択が空なら対象が無いため group は出さない。
                addGroupItem();
                addClearScopeItem();
                // フィット。
                item('Fit to screen', function() { fitToScreen(); });
            }
            return menu;
        }

        // --- export ---
        function doExport(format) {
            var suggested = (model.title || 'mindmap');
            if (format === 'opml' && typeof MindmapExport !== 'undefined') {
                host.exportMindmap('opml', MindmapExport.toOpml(model), suggested);
            } else if (format === 'markdown' && typeof MindmapExport !== 'undefined') {
                host.exportMindmap('markdown', MindmapExport.toMarkdown(model), suggested);
            } else if ((format === 'svg' || format === 'png') && typeof MindmapExport !== 'undefined') {
                var measure = function(nodeId) {
                    return (typeof MindmapRender !== 'undefined' && MindmapRender._estimateMeasure)
                        ? MindmapRender._estimateMeasure(model.nodes[nodeId], ctx.fontSize)
                        : { width: 120, height: 32 };
                };
                var exportSvg = MindmapExport.toExportSvg(model, runtime.layout, measure);
                if (format === 'svg') {
                    host.exportMindmap('svg', exportSvg, suggested);
                } else {
                    // PNG: 純 SVG を canvas 化 (foreignObject taint 回避)。失敗時は握って通知。
                    MindmapExport.toPng(exportSvg).then(function(dataUrl) {
                        host.exportMindmap('png', dataUrl, suggested);
                    }).catch(function() {
                        // taint 等で失敗 → SVG で代替を促す (ホストへは送らない)
                        if (typeof host.showInfoMessage === 'function') {
                            host.showInfoMessage('PNG export failed; use SVG export instead.');
                        }
                    });
                }
            }
        }

        // #2 開いた時 title 縦センタリング (iteration 22 / TASK-56)。
        // mindmap を「開いた」初回 attach でのみ、title 中心ノード (__title__) の縦位置 (y) を
        // 可視領域の縦中心に合わせる。編集・追加・移動の rerender では centering しない
        // (_needsOpenCenter は外部 detach = mindmap を離れた後にのみ立つ)。
        // ★ centering は「title 中心ノードが存在するマップ」に限定 (positions['__title__'] あり)。
        //   title 無しマップ (title 空 = 単なる複数 root / 単一 root ツリー) は既定フレーム
        //   (translate 0,0 = 内容左上原点が可視左上) に依存する既存挙動 (縦長ツリーで上端の子が
        //   初期可視・末尾が画面外, iteration 16/17/18/19 の TC-V2〜V9) を壊さないため centering しない。
        // ★ 縦横とも full center する (iteration 23 / TASK-59, decision-open-center-full-both-axes)。
        //   iteration 22 (TASK-56) は「横 translate を動かすと TC-V7/V8 の固定 px pan 校正が崩れる」ため
        //   縦のみ centering に妥協した (keepTX ロールバック)。しかし巨大マップ (title=default, root 24,
        //   node 293) では横方向を動かさないと __title__ が水平方向に画面中心へ来ない (ユーザー報告 #2)。
        //   → 縦横とも placeSvgAtScreen で可視領域中心へ置く。TC-V7/V8 は open-center が横も動かす前提で
        //     「対象ノードの現在位置を実測してから端へ相対 pan」する方式に test_update 済み (TASK-59)。
        // ★ applyViewport (= MindmapRender.updateViewport) を使わず DOM transform を直接書き換える。
        //   updateViewport は _skipStabilizeOnce=true を立て、それだと開いた直後の最初の構造変更
        //   rerender (Shift+Enter 等) がフレーム安定化 (TASK-49) をスキップして固定ノードがずれる
        //   (TC-V5 が壊れる)。open-centering は「開いた時の初期フレーム」を置くだけで、以降のフレーム
        //   安定化は通常どおり働かせたい (次 render で _prevBoundsMin=開いた時 bounds との差を補正し
        //   centering した縦位置が固定され続ける)。→ 共有 viewport の translateY を更新し
        //   .mindmap-viewport の transform だけ直接反映する。
        if (_needsOpenCenter && _openCenterEnabled) {
            _needsOpenCenter = false;
            var b0 = runtime.layout && runtime.layout.bounds;
            var positions0 = (runtime.layout && runtime.layout.positions) || {};
            // 20261018-1512 D6: scope 中は scope ノードが中心（title は描かれない）
            var tp = positions0['__title__'] || (ctx.scopeRootId ? positions0[ctx.scopeRootId] : null);
            // title 中心ノード（scope 中は scope ノード）があるマップのみ centering (無ければ既定フレーム維持 = 既存挙動)。
            if (b0 && tp) {
                var tx0 = tp.x, ty0 = tp.y;
                var vis0 = visibleFrame();
                // 縦横とも title を可視領域中心へ配置 (full center, TASK-59)。
                placeSvgAtScreen(tx0, ty0, vis0.cx, vis0.cy);
                var vpEl = treeEl.querySelector('.mindmap-viewport');
                if (vpEl) {
                    vpEl.style.transform = 'translate(' + viewport.translateX + 'px,' + viewport.translateY + 'px) scale(' + viewport.scale + ')';
                }
            }
        }

        _inAttach = false;
    }

    function prevSiblingId(model, nodeId) {
        var node = model.getNode(nodeId);
        var sibs = node.parentId ? model.getNode(node.parentId).children : model.rootIds;
        var idx = sibs.indexOf(nodeId);
        return idx > 0 ? sibs[idx - 1] : null;
    }

    // iteration 26 (TASK-69): delete 後に active を移す後継ノードを算出する。
    //   優先順: 上の兄 (prev sibling) → 下の弟 (next sibling) → 親 → (どれも無ければ) null。
    //   削除前に呼ぶこと (削除後は sibs から自分が消える)。closure の model/MindmapInteractions とは
    //   独立に model を引数で受ける (prevSiblingId と同スタイル)。
    function deleteSuccessorId(model, nodeId) {
        var node = model.getNode(nodeId);
        if (!node) { return null; }
        var sibs = node.parentId ? (model.getNode(node.parentId) || {}).children || [] : (model.rootIds || []);
        var idx = sibs.indexOf(nodeId);
        if (idx > 0) { return sibs[idx - 1]; }              // 上の兄
        if (idx >= 0 && idx + 1 < sibs.length) { return sibs[idx + 1]; } // 下の弟
        return node.parentId || null;                        // 親 (root なら null)
    }

    function detach() {
        for (var i = 0; i < _handlers.length; i++) {
            var h = _handlers[i];
            h.el.removeEventListener(h.type, h.fn, h.opts);
        }
        _handlers = [];
        _treeEl = null;
        _dragState = null;
        _activeEdit = null;
        _centerOnNodeFn = null; // [M] 検索 API の参照を解放
        _searchHits = []; _searchIdx = -1;
        closeContextMenu();
        // 外部 (MindmapRender.destroy = mindmap を離れる) からの detach なら、次の attach で
        // 開いた時 centering を要求する (TASK-56 #2)。attach 内部からの detach (_inAttach=true)
        // は「開き直し」ではないので要求しない (2 パス render・rerender で再中心化しない)。
        if (!_inAttach) { _needsOpenCenter = true; }
    }

    // [M] iteration 29 / TASK-78: mindmap 検索 API (outliner.js の executeSearch が VIEW_MODE==='mindmap'
    // 時に呼ぶ)。絞り込み (filter) ではなく「該当テキストを含むノードをハイライト + 最初の一致を画面
    // 中央へパン、searchNext で次の一致へ巡回中央化」。ハイライトは .mindmap-node-box.is-search-hit。
    function _applyHitClasses() {
        if (!_treeEl) { return; }
        var boxes = _treeEl.querySelectorAll('.mindmap-node-box');
        var hitSet = {};
        for (var i = 0; i < _searchHits.length; i++) { hitSet[_searchHits[i]] = true; }
        for (var j = 0; j < boxes.length; j++) {
            var fo = boxes[j].closest ? boxes[j].closest('.mindmap-node') : null;
            var id = fo ? fo.getAttribute('data-node-id') : null;
            var isHit = !!(id && hitSet[id]);
            var isCur = !!(id && _searchIdx >= 0 && _searchHits[_searchIdx] === id);
            if (isHit) { boxes[j].classList.add('is-search-hit'); } else { boxes[j].classList.remove('is-search-hit'); }
            if (isCur) { boxes[j].classList.add('is-search-current'); } else { boxes[j].classList.remove('is-search-current'); }
        }
    }
    // query 文字列に一致するノードID一覧を返す (単純な部分一致・大小無視。text と subtext を対象)。
    function _findHits(model, queryStr) {
        var q = String(queryStr || '').trim().toLowerCase();
        var hits = [];
        if (!q || !model || !model.nodes) { return hits; }
        // rootIds からの DFS 順で安定した巡回順にする。
        var order = [];
        var visit = function(id) {
            var n = model.nodes[id]; if (!n) { return; }
            order.push(id);
            if (n.children) { for (var k = 0; k < n.children.length; k++) { visit(n.children[k]); } }
        };
        var roots = model.rootIds || [];
        for (var r = 0; r < roots.length; r++) { visit(roots[r]); }
        // rootIds に到達しない孤立ノードも拾う。
        for (var id2 in model.nodes) { if (model.nodes.hasOwnProperty(id2) && order.indexOf(id2) < 0) { order.push(id2); } }
        for (var oi = 0; oi < order.length; oi++) {
            var node = model.nodes[order[oi]];
            var hay = ((node.text || '') + ' ' + (node.subtext || '')).toLowerCase();
            if (hay.indexOf(q) >= 0) { hits.push(order[oi]); }
        }
        return hits;
    }
    // search(model, queryStr): 一致ノードをハイライトし最初の一致を中央へ。戻り値 = 一致件数。
    function search(model, queryStr) {
        _searchHits = _findHits(model, queryStr);
        _searchIdx = _searchHits.length ? 0 : -1;
        _applyHitClasses();
        if (_searchIdx >= 0 && _centerOnNodeFn) { _centerOnNodeFn(_searchHits[_searchIdx]); }
        return _searchHits.length;
    }
    // searchNext(): 次の一致へ巡回して中央化 (末尾で先頭へラップ)。戻り値 = 現在の 1-based index。
    function searchNext() {
        if (!_searchHits.length) { return 0; }
        _searchIdx = (_searchIdx + 1) % _searchHits.length;
        _applyHitClasses();
        if (_centerOnNodeFn) { _centerOnNodeFn(_searchHits[_searchIdx]); }
        return _searchIdx + 1;
    }
    function clearSearch() {
        _searchHits = []; _searchIdx = -1;
        _applyHitClasses();
    }

    return {
        attach: attach,
        detach: detach,
        // 20261018-1512 D6: 次の attach で中心ノード（title / scope ノード）を画面中央へ置く
        //（outliner の setScope が scope 変更時に呼ぶ。renderTree 経由の attach は中心化しないため）
        requestOpenCenter: function() { _needsOpenCenter = true; },
        // spec 20261216-0102 見直し 1: 外の変更を当てる前後（outliner.js の applyQueuedExternalUpdate）。takeActiveEdit = 入力中の文字を今の
        // model へ確定させる（返り値 { nodeId, caret, focused, changed } — 入力中でなければ null）・resumeEdit = 描き直したあと同じノードの
        // 編集に戻す・isComposingEdit = IME の変換中（当てずに待つ）
        takeActiveEdit: function() { return _activeEdit ? _activeEdit.take() : null; },
        resumeEdit: function(st) { if (_activeEdit && st) { _activeEdit.resume(st); } },
        isComposingEdit: function() { return !!(_activeEdit && _activeEdit.composing()); },
        search: search,
        searchNext: searchNext,
        clearSearch: clearSearch,
        _prevSiblingId: prevSiblingId,
        // テスト用 (iteration 18 / TASK-52 の load-bearing): ensureNodeVisible の横マージンと
        // ハンドル張り出し加算を旧値 (16, 0) に戻して「右のギリギリ (ハンドルが画面端に接近)」を
        // 再現し、修正が効いていることを実証するためのフック。本番コードは既定 (32, 12) を使う。
        // 縦マージン (_ensureMarginY) はこのフックでは変えない (TC-V6 の march invariant を保つ)。
        _setEnsureVisibleParams: function(marginX, handlePad) {
            _ensureMarginX = (typeof marginX === 'number') ? marginX : 32;
            _ensureHandlePad = (typeof handlePad === 'number') ? handlePad : 12;
        },
        // テスト用 (iteration 19 / TASK-53 の load-bearing): ensureNodeVisible の発動トリガーを
        // 旧 'overflow' (はみ出し時のみ) に戻して「端密着ノードでパンせず隙間 0」を再現し、本番の
        // 'margin' (マージン込み収まりで判定) が効いていることを実証するためのフック。本番は 'margin'。
        _setEnsureVisibleTrigger: function(mode) {
            _ensureTrigger = (mode === 'overflow') ? 'overflow' : 'margin';
        },
        // テスト用 (iteration 21 / TASK-54 の load-bearing): ensureNodeVisible の可視端を実ウィンドウ
        // と交差させるか。false に戻すと treeEl 矩形をそのまま可視端に使う (旧挙動) → tree が実ウィンドウ
        // より外側にはみ出す状況で、window との隙間が marginX 未満になり red。本番は既定 true。
        _setEnsureVisibleClampToWindow: function(on) {
            _ensureClampToWindow = (on !== false);
        },
        // テスト用 (iteration 22 / TASK-56 の load-bearing): 開いた時 title 中心化を無効化する
        // フック。false にすると mindmap を開いても centering しない (title が中心に来ず TC-M3 red)。
        // 本番は既定 true。
        _setOpenCenterEnabled: function(on) {
            _openCenterEnabled = (on !== false);
        },
        // テスト用 (iteration 22 / TASK-57 の load-bearing): グループ作成メニューを出す対象数の
        // 下限を切り替えるフック。2 に戻すと旧ゲート (複数選択時のみ) となり、単一ノード右クリックで
        // 「Create Group」が出ず TC-M4 が red。本番は既定 1 (単一ノードでも作成可)。
        _setGroupMinSelection: function(n) {
            _groupMinSelection = (n === 2) ? 2 : 1;
        },
        // テスト用 (iteration 23 / TASK-62 の load-bearing): グループ作成 rerender の viewport 凍結を
        // 無効化するフック。false にすると捕捉→復元をせず、native scroll / 同期ぶれで viewport が
        // 動きうる (実機の #7 相当)。本番は既定 true。
        _setFreezeViewportOnStructuralEdit: function(on) {
            _freezeViewportOnStructuralEdit = (on !== false);
        }
    };
})();

if (typeof module !== 'undefined' && module.exports) {
    module.exports = MindmapInteractions;
}
