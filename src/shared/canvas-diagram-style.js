// canvas-diagram-style — AI が描く図の見た目の型（spec 20261215-2337-canvas-diagram D4 / D8 / ADR-0023）
//
// 正典: 図を並べる（canvas-diagram.js）・確かめる（canvas-diagram-check.js）・あとで足す画面の「整える」が同じ型を使う。DOM に頼らない。
//
// 型は 3 つ（standard 標準・soft やわらか・mono モノクロ）。どれも:
//  - 8px の格子（GRID）。item の左上・大きさは格子に乗せる（大きさは 16 の倍数 — 真ん中も格子に乗り、真ん中でそろえた並びが格子に合わせても崩れない）
//  - 文字に合わせた大きさ（最小・最大・折り返し — SIZE。最大の幅を超える文字は折り返して高さを足す）
//  - 色の役割（主 primary・補助 secondary・注意 attention・グループ group・中立 neutral — キャンバスの 20 色の名前から。正典 notes-color-palette.js）
//  - 文字の大きさ 3 段（TYPE_SCALE — 題 16px = テキストの item・本文 14px = 付箋 / 図形・小 12px = 線のラベル / 図形の下の名前。キャンバスは item の種類で
//    字の大きさが決まる — canvas.css。item に字の大きさの欄は無い）
//  - 線は直角（route: elbow — 並べた形は曲がり点の手動の線: 並べる部品 ELK の線の通り道）
//  - 間隔（SPACING — 段・兄弟・グループの内側・図の外枠の内側）
//
// 色・形の名前は正典 canvas-model の SHAPES・notes-color-palette の名前だけを使う（新しい形・色を作らない）。

(function () {
    'use strict';

    /** 格子（world px） */
    var GRID = 8;
    /** item の大きさの刻み（格子の 2 倍 — 真ん中が格子に乗る） */
    var SIZE_STEP = 16;

    /** 文字の大きさ 3 段（px — キャンバスの item の種類で決まる字の大きさ: canvas.css） */
    var TYPE_SCALE = { title: 16, body: 14, small: 12 };

    /**
     * 間隔（world px — どれも格子の倍数）: node = 同じ段の兄弟の間・layer = 段の間・edge = 線と item の間・edgeEdge = 平行な線の間・
     * group = グループ（フレーム）の内側の余白・diagram = 図の外枠の内側の余白・labelBand = フレームの名前の帯（枠の上に描く 13px の名前 +
     * 4px — canvas.css の .canvas-frame-label。入れ子のフレームの名前は外のフレームの中に入る）・gap = 図とほかの item の間（空いた所に置くとき）・
     * iconTop = 角のアイコンを持つフレーム（アイコンフレーム — 左上の角の中に 32 × 32 のアイコン: canvas.css の .canvas-frame-badge）の内側の上の
     * 余白（アイコン 32 + 16 — 中身がアイコンに重ならない。格子の倍数 — グループの内側の上・図の外枠の内側の上の余白の代わり: ユーザー依頼 2026-12-16）
     */
    var SPACING = { node: 32, layer: 64, edge: 16, edgeEdge: 16, group: 24, diagram: 32, labelBand: 24, gap: 96, iconTop: 48 };

    /**
     * 文字に合わせた大きさ（world px）: 幅は minW〜maxW（文字がそれより長ければ maxW で折り返す）・高さは minH から。padX / padY = 図形の文字の
     * 入れ物（形ごとの余白 — canvas-text-metrics の shapeTextInsets）の内側にさらに空ける余白（文字が縁に付かない）
     */
    var SIZE = { minW: 128, maxW: 256, minH: 48, padX: 12, padY: 8 };

    /** 色の役割（キャンバスの 20 色の名前）と、枝ごとに色を変える図（マインドマップ）の色の並び */
    var THEMES = {
        standard: {
            name: 'standard',
            colors: { primary: 'blue', secondary: 'teal', attention: 'orange', group: 'slate', neutral: 'gray' },
            branches: ['blue', 'teal', 'violet', 'orange', 'pink', 'lime', 'cyan', 'amber'],
            /** グループ（フレーム）の色の、入れ子の深さごとの並び（role・color を渡さないグループ。深い所は繰り返す） */
            groupColors: ['slate', 'sky', 'teal', 'violet', 'amber'],
            /** ふつうの箱の形（流れ図の処理・構成図のサービス・カード） */
            box: 'rect',
            /** グループのフレーム（入れ子の深さで同じ — 色は役割 group） */
            group: { corner: 'square', lineStyle: 'solid' },
            /** 図の外枠のフレーム（題 = フレームの名前）: 色は無し（既定の薄い灰色）・直角・実線 */
            frame: { corner: 'square', lineStyle: 'solid', color: null },
            edge: { color: null, width: 'normal' }
        },
        soft: {
            name: 'soft',
            colors: { primary: 'sky', secondary: 'violet', attention: 'rose', group: 'teal', neutral: 'slate' },
            branches: ['sky', 'violet', 'teal', 'rose', 'amber', 'lime', 'fuchsia', 'cyan'],
            groupColors: ['teal', 'violet', 'sky', 'rose', 'amber'],
            box: 'rounded',
            group: { corner: 'round', lineStyle: 'dashed' },
            frame: { corner: 'round', lineStyle: 'dashed', color: null },
            edge: { color: null, width: 'normal' }
        },
        mono: {
            name: 'mono',
            colors: { primary: 'zinc', secondary: 'gray', attention: 'slate', group: 'zinc', neutral: 'gray' },
            branches: ['zinc', 'gray', 'slate'],
            groupColors: ['zinc', 'gray', 'slate'],
            box: 'rect',
            group: { corner: 'square', lineStyle: 'solid' },
            frame: { corner: 'square', lineStyle: 'solid', color: null },
            edge: { color: 'zinc', width: 'normal' }
        }
    };
    var THEME_NAMES = ['standard', 'soft', 'mono'];
    var ROLES = ['primary', 'secondary', 'attention', 'group', 'neutral'];

    /** 型（名前が無い・知らなければ standard） */
    function theme(name) { return THEMES[name] || THEMES.standard; }

    /** 役割 role の色の名前（知らない役割は null） */
    function roleColor(th, role) { return th && th.colors && Object.prototype.hasOwnProperty.call(th.colors, role) ? th.colors[role] : null; }

    /**
     * グループの色: color > role の色 > 角のアイコンの色（iconColor — アイコンのいちばん多い色: ユーザー依頼 2026-12-16。モノクロの型は使わない —
     * 灰色だけの型のまま）> 入れ子の深さ depth の色（型の groupColors）
     */
    function groupColor(th, g) {
        if (g && g.color) { return g.color; }
        if (g && g.role) { return roleColor(th, g.role); }
        if (g && g.iconColor && !(th && th.name === 'mono')) { return g.iconColor; }
        var list = th && th.groupColors && th.groupColors.length ? th.groupColors : [roleColor(th, 'group')];
        return list[Math.max(0, (g && g.depth) || 0) % list.length];
    }

    /** 格子に乗せる（四捨五入） */
    function snap(v) { return Math.round(v / GRID) * GRID; }
    /** 格子の下へ（floor）・上へ（ceil） */
    function snapDown(v) { return Math.floor(v / GRID + 1e-9) * GRID; }
    function snapUp(v) { return Math.ceil(v / GRID - 1e-9) * GRID; }
    /** 大きさの刻みの上へ（ceil — 16 の倍数） */
    function stepUp(v) { return Math.ceil(v / SIZE_STEP - 1e-9) * SIZE_STEP; }

    var _api = {
        GRID: GRID,
        SIZE_STEP: SIZE_STEP,
        TYPE_SCALE: { title: TYPE_SCALE.title, body: TYPE_SCALE.body, small: TYPE_SCALE.small },
        SPACING: JSON.parse(JSON.stringify(SPACING)),
        SIZE: JSON.parse(JSON.stringify(SIZE)),
        THEMES: JSON.parse(JSON.stringify(THEMES)),
        THEME_NAMES: THEME_NAMES.slice(),
        ROLES: ROLES.slice(),
        theme: function (name) { return JSON.parse(JSON.stringify(theme(name))); },
        roleColor: roleColor,
        groupColor: groupColor,
        snap: snap,
        snapDown: snapDown,
        snapUp: snapUp,
        stepUp: stepUp
    };

    if (typeof module !== 'undefined' && module.exports) { module.exports = _api; }
    if (typeof window !== 'undefined') { window.CanvasDiagramStyle = _api; }
})();
