/**
 * canvas-align.spec.ts — キャンバスの揃える・等間隔（2026-12-15 ユーザー依頼 — 複数を選んだときの浮くパネル・plugin の fractal_canvas の
 * align / distribute。ADR-0022: 画面でできることは plugin でも — 書く道は正典 src/shared/canvas-model.js の alignItems / distributeItems だけ）
 *
 * - ALN-1: 揃え 6 つ（左・左右中央・右・上・上下中央・下）— 基準は選んだもの全体の範囲（PowerPoint・draw.io と同じ）。ほかの向き・大きさは変えない。
 *   どの種類の item も（付箋・テキスト・図形・画像・アイコン・リンクカード・ファイルのカード・知らない種類）。ids の並びによらない
 * - ALN-2: 等間隔 2 つ — 位置の順に並べ、両端の 2 つは動かさず、間の隙間（箱と箱のあいだ）を同じに（整数に丸めて違いは 1px まで）。3 つから
 * - ALN-3: フレームと中身 — フレームは中に収まっているもの（選んでいないもの・自由な線も）ごと動き、フレームとその中身を一緒に選んだらフレームごと 1 つ
 *   （入れ子も）。非表示・ロックのレイヤーの中身は一緒に動かない（今の「動かす」と同じ）。2 つのフレームの重なりの中のものは 1 回だけ動く
 * - ALN-4: 線は付いていく — 付いた線・線に付いた線（滑る）・曲がり点は、同じまとまりを同じだけ動かす（正典 moveSelection — 矢印キー）のと同じ中身
 * - ALN-5: 非表示・ロックのレイヤーのもの — ids に渡せば揃える（plugin — ユーザー確認 2026-12-15。画面は選べないので揃えない — canvas-align.spec.ts の
 *   ALN-9）
 * - ALN-6: 何も変えないとき（まとまりが足りない・知らない辺 / 向き・もう揃っている・無い id）・生存線と実行中の箱・読み取り専用は投げる
 * - ALN-10 / ALN-11: fractal_canvas の align / distribute = 本物の画面（standalone-canvas — canvas.js / canvas-model.js そのもの）で選んで浮くパネルの
 *   ボタンを押して保存された中身（canvas-mcp-write.spec.ts の MCW-AC-1 と同じ作り方）。画面は正典 alignItems / distributeItems を呼ぶ
 * - ALN-12: fractal_canvas — 非表示・ロックのレイヤーのものも揃える（正典にじかにかけたのと同じ）・ids の数と edge / axis の検査・まとまりが足りないときの
 *   note・dryRun・ops の 1 つが失敗したら何も書かない
 * - ALN-13: plugin の説明（SKILL.md・structure.md・tool の説明）に align / distribute の op と欄がある
 *
 * bundle（agent-capability/plugin/server/server.mjs = node agent-capability/server-src/build.mjs）を子プロセスで起動して話す（canvas-mcp-write.spec.ts と
 * 同じ）。画面のテストの html は node test/build-standalone-canvas.js。
 * 落ちることの確かめ方（2026-12-15）: 下のコミットの説明（どこを戻すとどれが落ちるか）
 */
import { test, expect, Page } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { McpTestClient, MCP_SERVER } from '../utils/mcp-client';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const CM = require('../../src/shared/canvas-model.js');
const ROOT = path.resolve(__dirname, '../..');

type Box = { id: string; x: number; y: number; w: number; h: number };

/** 正典で読んだ中身（読む・書くのと同じ形 — fromObject） */
function canvasOf(raw: object): any {
    const r = CM.fromObject(JSON.parse(JSON.stringify(raw)), { id: 'c' });
    expect(r.ok && !r.readOnly).toBe(true);
    return r.canvas;
}
const itemOf = (d: any, id: string) => d.items.find((x: any) => x.id === id);
const edgeOf = (d: any, id: string) => d.edges.find((x: any) => x.id === id);
const boxes = (d: any): Box[] => d.items.map((x: any) => ({ id: x.id, x: x.x, y: x.y, w: x.w, h: x.h }));
const text = (d: any) => CM.serializeCanvas(d);

/** 1 列に並ばない、大きさの違う 8 つ（どの種類も — アイコン・知らない種類も） */
function kindsBoard(): any {
    return {
        version: 2, id: 'c', title: '',
        items: [
            { id: 's', type: 'sticky', x: 100, y: 100, w: 160, h: 120, text: 'S', color: 'yellow' },
            { id: 't', type: 'text', x: 380, y: 60, w: 201, h: 41, text: 'T' },
            { id: 'p', type: 'shape', shape: 'ellipse', x: 700, y: 150, w: 81, h: 101, text: 'P', color: 'blue' },
            { id: 'im', type: 'image', x: 1000, y: 30, w: 120, h: 90, src: 'images/a.png' },
            { id: 'l', type: 'link', x: 1300, y: 200, w: 260, h: 104, link: 'fractal://note/n/md/m1' },
            { id: 'fl', type: 'file', x: 1700, y: 80, w: 240, h: 64, src: 'files/a.pdf', name: 'a.pdf', size: 10 },
            { id: 'ic', type: 'image', x: 2100, y: 120, w: 64, h: 64, src: 'images/ec2.svg', label: 'EC2', icon: { library: 'aws', path: 'ec2.svg' } },
            { id: 'holo', type: 'hologram', x: 2300, y: 10, w: 50, h: 57, beam: 'blue' },
        ],
        edges: [],
    };
}

// ═══════════════════════════════════════════════════════════════════════════
// 正典（ALN-1〜6）
// ═══════════════════════════════════════════════════════════════════════════

test.describe('ALN 正典 canvas-model の揃える・等間隔', () => {
    test('ALN-1: 揃え 6 つ — 左揃え = 各 item の左端を全体の範囲の左端に・右揃え = 右端・左右中央揃え = 真ん中（上・下・上下中央も同じ）。ほかの向きと大きさは変えず、どの種類の item も揃う。ids の並びによらない', () => {
        const before = boxes(canvasOf(kindsBoard()));
        const minX = Math.min(...before.map((b) => b.x)), maxX = Math.max(...before.map((b) => b.x + b.w));
        const minY = Math.min(...before.map((b) => b.y)), maxY = Math.max(...before.map((b) => b.y + b.h));
        const ids = before.map((b) => b.id);
        expect(CM.ALIGN_EDGES).toEqual(['left', 'hcenter', 'right', 'top', 'vcenter', 'bottom']);
        for (const edge of CM.ALIGN_EDGES) {
            const d = canvasOf(kindsBoard());
            const r = CM.alignItems(d, ids, edge);
            expect(r.units, edge).toBe(8);
            expect(r.changed, edge).toBe(true);
            const after = boxes(d);
            after.forEach((a, k) => {
                const b = before[k];
                expect([a.w, a.h], `${edge} ${a.id} の大きさ`).toEqual([b.w, b.h]);
                if (['left', 'hcenter', 'right'].includes(edge)) { expect(a.y, `${edge} ${a.id} の y`).toBe(b.y); } else { expect(a.x, `${edge} ${a.id} の x`).toBe(b.x); }
                if (edge === 'left') { expect(a.x, a.id).toBe(minX); }
                if (edge === 'right') { expect(a.x + a.w, a.id).toBe(maxX); }
                if (edge === 'top') { expect(a.y, a.id).toBe(minY); }
                if (edge === 'bottom') { expect(a.y + a.h, a.id).toBe(maxY); }
                // 真ん中: 動く分は整数（画面のドラッグと同じ）なので、ずれは 0.5px まで
                if (edge === 'hcenter') { expect(Math.abs(a.x + a.w / 2 - (minX + maxX) / 2), a.id).toBeLessThanOrEqual(0.5); }
                if (edge === 'vcenter') { expect(Math.abs(a.y + a.h / 2 - (minY + maxY) / 2), a.id).toBeLessThanOrEqual(0.5); }
                expect(Number.isInteger(a.x) && Number.isInteger(a.y), `${edge} ${a.id} は整数の位置`).toBe(true);
            });
            // 範囲の端の item は動かない（左揃えの一番左・右揃えの一番右…）
            const still = edge === 'left' ? 's' : edge === 'right' ? 'holo' : edge === 'top' ? 'holo' : edge === 'bottom' ? 'l' : null;
            if (still) { expect(r.moved.map((m: any) => m.id), edge).not.toContain(still); }
            // ids の並びによらない
            const d2 = canvasOf(kindsBoard());
            CM.alignItems(d2, ids.slice().reverse(), edge);
            expect(text(d2), `${edge} の ids の並び`).toBe(text(d));
        }
    });

    test('ALN-2: 等間隔 2 つ — 位置の順に並べ、両端の 2 つは動かさず、間の隙間（箱と箱のあいだ）を同じにする（割り切れなければ 1px まで）。ids の並びによらず、ほかの向き・大きさは変えない。割り切れれば同じ隙間', () => {
        const raw = {
            version: 1, id: 'c', title: '',
            items: [
                { id: 'a', type: 'sticky', x: 0, y: 500, w: 100, h: 60 },
                { id: 'b', type: 'sticky', x: 130, y: 0, w: 50, h: 120 },
                { id: 'c', type: 'shape', shape: 'rect', x: 400, y: 260, w: 90, h: 40 },
                { id: 'e', type: 'text', x: 700, y: 90, w: 120, h: 30 },
            ],
            edges: [],
        };
        expect(CM.DISTRIBUTE_AXES).toEqual(['horizontal', 'vertical']);
        for (const axis of CM.DISTRIBUTE_AXES) {
            const hz = axis === 'horizontal';
            const at = (b: Box) => (hz ? b.x : b.y), len = (b: Box) => (hz ? b.w : b.h);
            const d = canvasOf(raw);
            const before = boxes(d);
            const r = CM.distributeItems(d, ['e', 'c', 'a', 'b'], axis);   // ids の並びは位置の順と違う
            expect(r.changed, axis).toBe(true);
            const after = boxes(d);
            const order = after.slice().sort((p, q) => at(p) - at(q));
            const sortedBefore = before.slice().sort((p, q) => at(p) - at(q));
            expect(order.map((b) => b.id), `${axis} の並びは動かす前と同じ`).toEqual(sortedBefore.map((b) => b.id));
            // 両端は動かない
            for (const end of [sortedBefore[0], sortedBefore[sortedBefore.length - 1]]) { expect(after.find((b) => b.id === end.id), `${axis} の端 ${end.id}`).toEqual(end); }
            // 隙間は同じ（1px まで）・合計は動かす前と同じ
            const gaps = order.slice(1).map((b, k) => at(b) - (at(order[k]) + len(order[k])));
            expect(Math.max(...gaps) - Math.min(...gaps), `${axis} の隙間 ${gaps}`).toBeLessThanOrEqual(1);
            const span = at(order[order.length - 1]) - (at(order[0]) + len(order[0])) - order.slice(1, -1).reduce((s, b) => s + len(b), 0);
            expect(gaps.reduce((s, g) => s + g, 0), axis).toBe(span);
            // ほかの向き・大きさは変えない
            after.forEach((a, k) => {
                expect([a.w, a.h, hz ? a.y : a.x], `${axis} ${a.id}`).toEqual([before[k].w, before[k].h, hz ? before[k].y : before[k].x]);
            });
            // ids の並びによらない
            const d2 = canvasOf(raw);
            CM.distributeItems(d2, ['a', 'b', 'c', 'e'], axis);
            expect(text(d2), axis).toBe(text(d));
        }
        // 割り切れる隙間はちょうど同じ（a 0..100・b・c 500..600 — 隙間 150）
        const d3 = canvasOf({ version: 1, id: 'c', title: '', edges: [], items: [
            { id: 'a', type: 'sticky', x: 0, y: 0, w: 100, h: 50 }, { id: 'b', type: 'sticky', x: 120, y: 80, w: 100, h: 50 }, { id: 'c', type: 'sticky', x: 500, y: 0, w: 100, h: 50 },
        ] });
        CM.distributeItems(d3, ['a', 'b', 'c'], 'horizontal');
        expect(itemOf(d3, 'b')).toMatchObject({ x: 250, y: 80 });
    });

    /** フレーム F（中に選ぶ in1・選ばない in2・ロックのレイヤーの lk・自由な線 eFree）・外の X・入れ子のフレーム N ⊃ M ⊃ m・重なる 2 つのフレーム A / B と、その重なりの中の c */
    function frameBoard(): any {
        return {
            version: 3, id: 'c', title: '',
            items: [
                { id: 'F', type: 'frame', x: 0, y: 0, w: 400, h: 300, text: 'F' },
                { id: 'in1', type: 'sticky', x: 40, y: 40, w: 100, h: 80 },
                { id: 'in2', type: 'sticky', x: 200, y: 100, w: 100, h: 80 },
                { id: 'lk', type: 'sticky', x: 40, y: 180, w: 80, h: 60, layer: 'Llock' },
                { id: 'X', type: 'shape', shape: 'rect', x: 600, y: 500, w: 100, h: 100 },
                { id: 'N', type: 'frame', x: 1000, y: 0, w: 500, h: 400, text: 'N' },
                { id: 'M', type: 'frame', x: 1050, y: 50, w: 200, h: 200, text: 'M' },
                { id: 'm', type: 'sticky', x: 1080, y: 80, w: 50, h: 50 },
                { id: 'A', type: 'frame', x: 0, y: 1000, w: 300, h: 300, text: 'A' },
                { id: 'B', type: 'frame', x: 200, y: 1000, w: 200, h: 300, text: 'B' },
                { id: 'cc', type: 'sticky', x: 220, y: 1020, w: 60, h: 60 },
                { id: 'Y', type: 'sticky', x: 900, y: 1000, w: 100, h: 100 },
            ],
            edges: [
                { id: 'eFree', fromPoint: { x: 20, y: 250 }, toPoint: { x: 380, y: 280 } },
                { id: 'eX', from: 'in2', to: 'X' },
            ],
            layers: [{ id: 'Lbase', name: 'Base', visible: true, locked: false }, { id: 'Llock', name: 'Locked', visible: true, locked: true }],
        };
    }

    test('ALN-3: フレームは中に収まっているもの（選んでいない中身・自由な線も）ごと動き、フレームとその中身を一緒に選んだらフレームごと 1 つ（入れ子も — 外のフレームの箱で揃える）。ロックのレイヤーの中身は一緒に動かない。2 つのフレームの重なりの中のものは大きい方と 1 回だけ動く', () => {
        // フレーム + 選んだ中身 + 外の item = 2 つのまとまり（先頭は F — 揃える箱は F の箱）
        expect(CM.arrangeUnits(canvasOf(frameBoard()), ['in1', 'X', 'F']).map((u: any) => [u.id, u.members.slice().sort()])).toEqual([['F', ['F', 'in1']], ['X', ['X']]]);
        const d = canvasOf(frameBoard());
        const r = CM.alignItems(d, ['in1', 'X', 'F'], 'right');   // 範囲の右端 = X の右端 700 → F が 300 動く
        expect(r).toMatchObject({ units: 2, changed: true });
        expect(r.moved.map((m: any) => [m.id, m.dx, m.dy])).toEqual([['F', 300, 0]]);
        expect(itemOf(d, 'F')).toMatchObject({ x: 300, y: 0 });
        expect(itemOf(d, 'in1')).toMatchObject({ x: 340, y: 40 });
        expect(itemOf(d, 'in2')).toMatchObject({ x: 500, y: 100 });     // 選んでいない中身も一緒に
        expect(itemOf(d, 'lk')).toMatchObject({ x: 40, y: 180 });       // ロックのレイヤーの中身は動かない（今の「動かす」と同じ）
        expect(edgeOf(d, 'eFree')).toMatchObject({ fromPoint: { x: 320, y: 250 }, toPoint: { x: 680, y: 280 } });   // 中の自由な線も
        expect(itemOf(d, 'X')).toMatchObject({ x: 600, y: 500 });
        // フレームとその中身だけ = 1 つ → 何も変えない
        const d1 = canvasOf(frameBoard());
        const r1 = CM.alignItems(d1, ['F', 'in1'], 'right');
        expect(r1).toMatchObject({ units: 1, changed: false, moved: [] });
        expect(text(d1)).toBe(text(canvasOf(frameBoard())));
        expect(CM.distributeItems(canvasOf(frameBoard()), ['F', 'in1', 'X'], 'horizontal')).toMatchObject({ units: 2, changed: false });
        // 入れ子: N ⊃ M ⊃ m を全部選んでも N の 1 つ（揃える箱は N）
        expect(CM.arrangeUnits(canvasOf(frameBoard()), ['m', 'M', 'N', 'X']).map((u: any) => u.id)).toEqual(['N', 'X']);
        const d2 = canvasOf(frameBoard());
        CM.alignItems(d2, ['m', 'M', 'N', 'X'], 'bottom');   // 範囲の下端 = X の下端 600 → N が 200 下へ（中の M・m も）
        expect([itemOf(d2, 'N').y, itemOf(d2, 'M').y, itemOf(d2, 'm').y, itemOf(d2, 'X').y]).toEqual([200, 250, 280, 500]);
        // 重なる 2 つのフレーム A（大）・B（小）の重なりの中の cc は A と一緒に 1 回だけ（A が先のまとまり）
        const d3 = canvasOf(frameBoard());
        CM.alignItems(d3, ['B', 'A', 'Y'], 'right');   // 右端 1000 → A +700・B +600
        expect([itemOf(d3, 'A').x, itemOf(d3, 'B').x, itemOf(d3, 'cc').x]).toEqual([700, 800, 920]);
    });

    /** 線の付き方がいろいろな板: P・Q・R（R は線の相手だけ）、P→Q の線 ePQ、R から ePQ に付いた線 eOn、Q→R の曲がり点の線 eBend、フレーム G の中の D1・D2 と D1→D2 の曲がり点の線 eIn、G の中の自由な線 eGOn（ePQ に付いた端） */
    function lineBoard(): any {
        return {
            version: 3, id: 'c', title: '',
            items: [
                { id: 'P', type: 'sticky', x: 0, y: 0, w: 120, h: 80 },
                { id: 'Q', type: 'sticky', x: 400, y: 300, w: 120, h: 80 },
                { id: 'R', type: 'shape', shape: 'rect', x: 800, y: 0, w: 120, h: 80 },
                { id: 'G', type: 'frame', x: 0, y: 600, w: 500, h: 300, text: 'G' },
                { id: 'D1', type: 'sticky', x: 40, y: 640, w: 100, h: 60 },
                { id: 'D2', type: 'sticky', x: 320, y: 780, w: 100, h: 60 },
            ],
            edges: [
                { id: 'ePQ', from: 'P', to: 'Q' },
                { id: 'eOn', from: 'R', toOn: { edge: 'ePQ', t: 0.5 }, toPoint: { x: 320, y: 190 } },
                { id: 'eBend', from: 'Q', to: 'R', manual: true, points: [{ x: 700, y: 340 }] },
                { id: 'eIn', from: 'D1', to: 'D2', manual: true, points: [{ x: 90, y: 810 }] },
                { id: 'eGOn', fromPoint: { x: 200, y: 860 }, toOn: { edge: 'eIn', t: 0.4 }, toPoint: { x: 150, y: 760 } },
            ],
        };
    }

    test('ALN-4: 線は付いていく — 揃えて動いたまとまりの付いた線・線に付いた線（相手の線に沿って滑る）・曲がり点は、同じまとまりを同じだけ動かす（正典 moveSelection — 矢印キー・fractal_canvas の move）のと同じ中身', () => {
        // Q だけが動く（P と Q の左揃え — Q が -400）: 動かすのと同じ
        const a = canvasOf(lineBoard());
        const onBefore = { ...edgeOf(a, 'eOn').toPoint };
        const r = CM.alignItems(a, ['P', 'Q'], 'left');
        expect(r.moved.map((m: any) => [m.id, m.dx, m.dy])).toEqual([['Q', -400, 0]]);
        const b = canvasOf(lineBoard());
        CM.moveSelection(b, ['Q'], [], -400, 0);
        expect(text(a)).toBe(text(b));
        expect(edgeOf(a, 'eOn').toPoint).not.toEqual(onBefore);   // P→Q の線が動いたので、それに付いた端の点も今の位置に
        // フレーム G が動く（G と R の上揃え — G が -600）: 中の item・付いた線の曲がり点（両端が同じだけ動く）・中の自由な線（線に付いた端は滑る）も、動かすのと同じ
        const c = canvasOf(lineBoard());
        const r2 = CM.alignItems(c, ['G', 'R'], 'top');
        expect(r2.moved.map((m: any) => [m.id, m.dx, m.dy, m.items.slice().sort(), m.edges])).toEqual([['G', 0, -600, ['D1', 'D2', 'G'], ['eGOn']]]);
        const e = canvasOf(lineBoard());
        CM.moveSelection(e, ['G'], [], 0, -600);
        expect(text(c)).toBe(text(e));
        expect(edgeOf(c, 'eIn').points).toEqual([{ x: 90, y: 210 }]);   // 曲がり点も一緒に
    });

    test('ALN-5: 非表示・ロックのレイヤーのものも ids に渡せば揃える（plugin — ユーザー確認 2026-12-15）。レイヤーの表示・ロックは変えない', () => {
        const raw = {
            version: 2, id: 'c', title: '', edges: [],
            items: [
                { id: 'a', type: 'sticky', x: 0, y: 0, w: 100, h: 80 },
                { id: 'k', type: 'sticky', x: 300, y: 40, w: 100, h: 80, layer: 'Llock' },
                { id: 'h', type: 'sticky', x: 600, y: 90, w: 100, h: 80, layer: 'Lhid' },
            ],
            layers: [
                { id: 'Lbase', name: 'Base', visible: true, locked: false },
                { id: 'Llock', name: 'Locked', visible: true, locked: true },
                { id: 'Lhid', name: 'Hidden', visible: false, locked: false },
            ],
        };
        const d = canvasOf(raw);
        CM.alignItems(d, ['a', 'k', 'h'], 'top');
        expect(d.items.map((x: any) => x.y)).toEqual([0, 0, 0]);
        expect(d.layers.map((l: any) => [l.id, l.visible, l.locked])).toEqual([['Lbase', true, false], ['Llock', true, true], ['Lhid', false, false]]);
    });

    test('ALN-6: 何も変えないとき — まとまりが 1 つ・等間隔は 2 つまで・知らない辺 / 向き・もう揃っている・無い id と同じ id は数えない。生存線は点線の上の実行中の箱ごと 1 つ。読み取り専用（新しい version）は書かない', () => {
        const base = () => canvasOf(kindsBoard());
        const t0 = text(base());
        for (const [fn, ids, arg] of [
            ['alignItems', ['s'], 'left'], ['alignItems', [], 'left'], ['alignItems', ['s', 'nope'], 'left'], ['alignItems', ['s', 's'], 'left'],
            ['alignItems', ['s', 't'], 'diagonal'], ['distributeItems', ['s', 't'], 'horizontal'], ['distributeItems', ['s', 't', 'p'], 'sideways'],
        ] as Array<[string, string[], string]>) {
            const d = base();
            const r = CM[fn](d, ids, arg);
            expect(r.changed, `${fn} ${ids} ${arg}`).toBe(false);
            expect(text(d), `${fn} ${ids} ${arg}`).toBe(t0);
        }
        // もう揃っている: 2 回目は何も変えない
        const d = base();
        expect(CM.alignItems(d, ['s', 't', 'p'], 'top').changed).toBe(true);
        const t1 = text(d);
        expect(CM.alignItems(d, ['s', 't', 'p'], 'top')).toMatchObject({ changed: false, units: 3 });
        expect(text(d)).toBe(t1);
        // 生存線 L と点線の上の実行中の箱 act は 1 つ（act は L と一緒に動く）
        const life = {
            version: 3, id: 'c', title: '', edges: [],
            items: [
                { id: 'L', type: 'shape', shape: 'uml-lifeline', x: 40, y: 300, w: 120, h: 340 },
                { id: 'act', type: 'shape', shape: 'uml-activation', x: 92, y: 400, w: 16, h: 100 },
                { id: 'Z', type: 'sticky', x: 500, y: 0, w: 100, h: 80 },
            ],
        };
        const dl = canvasOf(life);
        expect(CM.arrangeUnits(dl, ['act', 'L', 'Z']).map((u: any) => u.id)).toEqual(['L', 'Z']);
        CM.alignItems(dl, ['act', 'L', 'Z'], 'top');
        expect([itemOf(dl, 'L').y, itemOf(dl, 'act').y, itemOf(dl, 'Z').y]).toEqual([0, 100, 0]);
        // 読み取り専用（この版より新しい version）は書かない
        const ro = CM.parseCanvas(JSON.stringify({ ...kindsBoard(), version: 99 }));
        expect(ro.readOnly).toBe(true);
        expect(() => CM.alignItems(ro.canvas, ['s', 't'], 'left')).toThrow(/read-only/);
        expect(() => CM.distributeItems(ro.canvas, ['s', 't', 'p'], 'vertical')).toThrow(/read-only/);
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// fractal_canvas（ALN-10〜13）— 本物の画面と同じ中身
// ═══════════════════════════════════════════════════════════════════════════

let tmpRoot: string;
test.beforeAll(() => { tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-aln-'))); });
test.afterAll(() => { try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* ignore */ } });

/**
 * 画面と比べるキャンバス（canvas-mcp-write.spec.ts の fixture と同じ形）: レイヤー 3 枚（Base・Top・Locked — ロック）、フレーム fr の中に付箋 s1 と
 * ロックのレイヤーの付箋 s2・自由な線 eFree、外の図形 out、s1 → out の線 e1 とロックのレイヤーの線 eK、e1 に付いた線 eOn、生存線 ln と付いた実行中の
 * 箱 act（ln → out の線 eL）、アイコン icon
 */
function fixtureText(): string {
    const raw = {
        version: 3, id: 'board', title: 'ボード',
        items: [
            { id: 'fr', type: 'frame', x: 0, y: 0, w: 600, h: 400, text: '枠' },
            { id: 's1', type: 'sticky', x: 40, y: 40, w: 160, h: 120, text: 'S1', color: 'yellow' },
            { id: 's2', type: 'sticky', x: 260, y: 40, w: 160, h: 120, text: 'S2', color: 'yellow', layer: 'Llock' },
            { id: 'out', type: 'shape', shape: 'rect', x: 800, y: 40, w: 160, h: 100, text: '外', color: 'blue' },
            { id: 'ln', type: 'shape', shape: 'uml-lifeline', x: 40, y: 500, w: 120, h: 340, text: 'L', color: 'blue' },
            { id: 'act', type: 'shape', shape: 'uml-activation', x: 92, y: 600, w: 16, h: 100, text: '', color: 'blue' },
            { id: 'icon', type: 'image', x: 1100, y: 520, w: 64, h: 64, src: 'images/ec2.svg', label: 'EC2', icon: { library: 'aws', path: 'Arch/ec2.svg' } },
        ],
        edges: [
            { id: 'e1', from: 's1', to: 'out', label: '外へ' },
            { id: 'eK', from: 's1', to: 'out', layer: 'Llock' },
            { id: 'eOn', from: 'out', toOn: { edge: 'e1', t: 0.5 }, toPoint: { x: 500, y: 100 } },
            { id: 'eFree', fromPoint: { x: 100, y: 220 }, toPoint: { x: 300, y: 320 } },
            { id: 'eL', from: 'ln', fromAnchor: { x: 0.5, y: 0.3 }, to: 'out' },
        ],
        layers: [
            { id: 'Lbase', name: 'Base', visible: true, locked: false },
            { id: 'Ltop', name: 'Top', visible: true, locked: false },
            { id: 'Llock', name: 'Locked', visible: true, locked: true },
        ],
    };
    return CM.serializeCanvas(CM.fromObject(raw, { id: 'board' }).canvas);
}

function put(p: string, content: string | Buffer): void {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
}
const readJson = (p: string) => JSON.parse(fs.readFileSync(p, 'utf8'));

/** note（outline.note にキャンバスを 1 枚登録）とアイコンの画像 */
function mkNote(name: string, canvasText = fixtureText()): { dir: string; canvasPath: string } {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(tmpRoot, name + '-')));
    const canvasPath = path.join(dir, 'board.canvas');
    put(canvasPath, canvasText);
    put(path.join(dir, 'images', 'ec2.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="#f90"/></svg>');
    put(path.join(dir, 'outline.note'), JSON.stringify({
        version: 1, noteTitle: name, rootIds: ['board'], items: { board: { type: 'file', id: 'board', title: 'ボード', ext: 'canvas' } },
    }, null, 2));
    return { dir, canvasPath };
}

/** 画面（本物の canvas.js）を fixture で開く・表示を倍率 0.5 で world の左上を viewport の (100, 150) に（浮くパネルが押す所に重ならない） */
async function openUi(page: Page, t = fixtureText()) {
    await page.goto('/standalone-canvas.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    await page.evaluate((x) => { (window as any).__testApi.initCanvas(x); }, t);
    await page.evaluate(() => (window as any).FractalCanvas.setView({ x: 100, y: 150, scale: 0.5 }));
}

/** 正典の関数（window.CanvasModel — canvas.js の M と同じもの）を呼んだ数を数える */
async function spyModel(page: Page, names: string[]) {
    await page.evaluate((ks) => {
        const M = (window as any).CanvasModel, calls: Record<string, number> = ((window as any).__alnCalls = {});
        ks.forEach((k) => {
            const fn = M[k];
            if (typeof fn !== 'function') { throw new Error(`CanvasModel.${k} が無い`); }
            M[k] = function (this: unknown, ...args: unknown[]) { calls[k] = (calls[k] || 0) + 1; return fn.apply(this, args); };
        });
    }, names);
}
const uiCalls = (page: Page): Promise<Record<string, number>> => page.evaluate(() => (window as any).__alnCalls || {});

/** 画面が保存した中身（保存待ちを今すぐ送ってから） */
async function uiDoc(page: Page): Promise<any> {
    await page.evaluate(() => (window as any).__testApi.flushSave());
    const t = await page.evaluate(() => (window as any).__testApi.getSavedText());
    return t ? JSON.parse(t) : null;
}

/** 画面でフレーム fr（名前の所）・図形 out・生存線 ln（名前の箱）・アイコン icon を選ぶ（Shift+クリックで足す） */
async function selectFour(page: Page) {
    await page.locator('.canvas-item[data-id="fr"] .canvas-frame-label').click();
    await page.locator('.canvas-item[data-id="out"]').click({ modifiers: ['Shift'] });
    const lb = (await page.locator('.canvas-item[data-id="ln"]').boundingBox())!;
    await page.keyboard.down('Shift');
    await page.mouse.click(lb.x + lb.width / 2, lb.y + 5);   // 名前の箱（点線の上は実行中の箱 act）
    await page.keyboard.up('Shift');
    await page.locator('.canvas-item[data-id="icon"]').click({ modifiers: ['Shift'] });
    expect((await page.evaluate(() => (window as any).FractalCanvas.getSelection())).items.slice().sort()).toEqual(['fr', 'icon', 'ln', 'out']);
}

test.describe('ALN fractal_canvas の align / distribute', () => {
    let c: McpTestClient;
    test.beforeEach(async () => {
        expect(fs.existsSync(MCP_SERVER), 'plugin/server/server.mjs が無い（node agent-capability/server-src/build.mjs）').toBe(true);
        c = new McpTestClient({ FRACTAL_TRASH_DIR: path.join(tmpRoot, '_trash') });
        await c.init();
    });
    test.afterEach(() => c.close());

    async function ok(args: object): Promise<any> {
        const r = await c.call('fractal_canvas', args);
        expect(r.isError, `${JSON.stringify(args).slice(0, 400)} → ${r.text.slice(0, 1500)}`).toBe(false);
        return r.json;
    }
    async function fail(args: object): Promise<any> {
        const r = await c.call('fractal_canvas', args);
        expect(r.isError, `失敗するはず → ${r.text.slice(0, 600)}`).toBe(true);
        return r.json?.error ?? { message: r.text };
    }
    async function mcpDoc(ops: any[], name = 'aln'): Promise<{ doc: any; res: any }> {
        const f = mkNote(name);
        const res = await ok({ path: f.canvasPath, ops });
        return { doc: readJson(f.canvasPath), res };
    }

    test('ALN-10: 画面で 4 つ（フレーム・図形・生存線・アイコン）を選んで浮くパネルの揃え 6 つを押した中身 = fractal_canvas の align（フレームの中身・自由な線・線に付いた線・生存線の実行中の箱は付いていき、ロックのレイヤーの中身は動かない）。画面は正典 alignItems を呼ぶ', async ({ page }) => {
        test.setTimeout(120_000);
        for (const edge of CM.ALIGN_EDGES) {
            await openUi(page);
            await spyModel(page, ['alignItems', 'arrangeUnits']);
            await selectFour(page);
            await page.locator(`.canvas-float-panel .canvas-float-btn[data-float-op="align-${edge}"]`).click();
            await expect.poll(async () => (await page.evaluate(() => (window as any).__testApi.getSavedText())) !== null, edge).toBe(true);
            const ui = await uiDoc(page);
            const { doc, res } = await mcpDoc([{ op: 'align', ids: ['fr', 'out', 'ln', 'icon'], edge }], `aln-${edge}`);
            expect(doc, edge).toEqual(ui);
            expect(res.results[0]).toMatchObject({ op: 'align', edge, units: 4, changed: true });
            const calls = await uiCalls(page);
            expect(calls.alignItems || 0, `${edge}: 画面が正典 alignItems を呼んでいない`).toBeGreaterThan(0);
            // 付き物: ロックのレイヤーの s2 は動かず、s1・act はフレーム・生存線と同じだけ動く
            const it = (id: string) => ui.items.find((x: any) => x.id === id);
            const before = JSON.parse(fixtureText());
            const was = (id: string) => before.items.find((x: any) => x.id === id);
            expect(it('s2'), edge).toMatchObject({ x: was('s2').x, y: was('s2').y });
            expect([it('s1').x - was('s1').x, it('s1').y - was('s1').y], edge).toEqual([it('fr').x - was('fr').x, it('fr').y - was('fr').y]);
            expect([it('act').x - was('act').x, it('act').y - was('act').y], edge).toEqual([it('ln').x - was('ln').x, it('ln').y - was('ln').y]);
        }
    });

    test('ALN-11: 画面で 4 つを選んで左右に等間隔・上下に等間隔を押した中身 = fractal_canvas の distribute（両端は動かさない）。画面は正典 distributeItems を呼ぶ。続けて揃え → 等間隔の 2 op も画面で 2 回押したのと同じ', async ({ page }) => {
        test.setTimeout(90_000);
        for (const axis of CM.DISTRIBUTE_AXES) {
            await openUi(page);
            await spyModel(page, ['distributeItems']);
            await selectFour(page);
            await page.locator(`.canvas-float-panel .canvas-float-btn[data-float-op="distribute-${axis}"]`).click();
            await expect.poll(async () => (await page.evaluate(() => (window as any).__testApi.getSavedText())) !== null, axis).toBe(true);
            const ui = await uiDoc(page);
            const { doc, res } = await mcpDoc([{ op: 'distribute', ids: ['icon', 'ln', 'out', 'fr'], axis }], `dst-${axis}`);
            expect(doc, axis).toEqual(ui);
            expect(res.results[0]).toMatchObject({ op: 'distribute', axis, units: 4, changed: true });
            expect((await uiCalls(page)).distributeItems || 0, axis).toBeGreaterThan(0);
        }
        // 2 回押す（上揃え → 左右に等間隔）= 2 op
        await openUi(page);
        await selectFour(page);
        await page.locator('.canvas-float-panel .canvas-float-btn[data-float-op="align-top"]').click();
        await expect.poll(async () => (await page.evaluate(() => (window as any).FractalCanvas.getDoc())).items.find((x: any) => x.id === 'icon').y).toBe(0);
        await page.locator('.canvas-float-panel .canvas-float-btn[data-float-op="distribute-horizontal"]').click();
        const ui2 = await uiDoc(page);
        const { doc: doc2 } = await mcpDoc([{ op: 'align', ids: ['fr', 'out', 'ln', 'icon'], edge: 'top' }, { op: 'distribute', ids: ['fr', 'out', 'ln', 'icon'], axis: 'horizontal' }], 'aln-two');
        expect(doc2).toEqual(ui2);
    });

    test('ALN-12: fractal_canvas は非表示・ロックのレイヤーのものも揃える（正典にじかにかけたのと同じ — 一緒に動く中身は画面の手順のまま）。ids は align 2 つ・distribute 3 つから、edge / axis は一覧のもの（違えば INVALID で何も書かない）・まとまりが足りなければ note・dryRun は書かない', async () => {
        // ロックのレイヤーの s2 と、ロックのレイヤーではない out を右揃え（画面では s2 を選べない — plugin はそのまま揃える）: s2 の右端を out の右端 960 に
        const f = mkNote('aln-lock');
        const r = await ok({ path: f.canvasPath, ops: [{ op: 'align', ids: ['s2', 'out'], edge: 'right' }] });
        expect(r.results[0]).toMatchObject({ op: 'align', units: 2, changed: true, moved: [{ id: 's2', dx: 540, dy: 0 }] });
        const d = CM.parseCanvas(fixtureText()).canvas;
        CM.applyChange(d, () => CM.alignItems(d, ['s2', 'out'], 'right'), { activeLayer: null, activeLayerChosen: false });
        expect(readJson(f.canvasPath)).toEqual(JSON.parse(CM.serializeCanvas(d)));
        expect(readJson(f.canvasPath).items.find((x: any) => x.id === 's2')).toMatchObject({ x: 800, layer: 'Llock' });
        expect(readJson(f.canvasPath).layers.find((l: any) => l.id === 'Llock')).toMatchObject({ locked: true });

        // 数・値の検査（何も書かない）
        const g = mkNote('aln-bad');
        const t0 = fs.readFileSync(g.canvasPath, 'utf8');
        expect(await fail({ path: g.canvasPath, ops: [{ op: 'align', ids: ['out'], edge: 'left' }] })).toMatchObject({ code: 'INVALID', opIndex: 0 });
        expect(await fail({ path: g.canvasPath, ops: [{ op: 'distribute', ids: ['out', 'icon'], axis: 'vertical' }] })).toMatchObject({ code: 'INVALID', opIndex: 0 });
        expect((await fail({ path: g.canvasPath, ops: [{ op: 'align', ids: ['out', 'icon'], edge: 'middle' }] })).message).toMatch(/edge|invalid|Invalid/);
        expect((await fail({ path: g.canvasPath, ops: [{ op: 'distribute', ids: ['out', 'icon', 'fr'], axis: 'diagonal' }] })).message).toMatch(/axis|invalid|Invalid/);
        expect((await fail({ path: g.canvasPath, ops: [{ op: 'align', ids: ['out', 'icon'], edge: 'left', edges: ['e1'] }] })).message).toMatch(/edges|Unrecognized|unrecognized/);
        expect(await fail({ path: g.canvasPath, ops: [{ op: 'align', ids: ['out', 'nope'], edge: 'left' }] })).toMatchObject({ code: 'NOT_FOUND' });
        // ops の 1 つが失敗したら前の op も書かない
        expect(await fail({ path: g.canvasPath, ops: [{ op: 'align', ids: ['out', 'icon'], edge: 'left' }, { op: 'distribute', ids: ['out', 'icon'], axis: 'horizontal' }] })).toMatchObject({ code: 'INVALID', opIndex: 1 });
        expect(fs.readFileSync(g.canvasPath, 'utf8')).toBe(t0);
        // フレームとその中身だけ = まとまり 1 つ → 何も変えず note
        const n1 = await ok({ path: g.canvasPath, ops: [{ op: 'align', ids: ['fr', 's1'], edge: 'left' }] });
        expect(n1.results[0]).toMatchObject({ units: 1, changed: false, moved: [] });
        expect(n1.results[0].note).toContain('1 つ');
        expect(fs.readFileSync(g.canvasPath, 'utf8')).toBe(t0);
        // dryRun は書かずに結果だけ
        const dr = await ok({ path: g.canvasPath, dryRun: true, ops: [{ op: 'distribute', ids: ['fr', 'out', 'icon'], axis: 'horizontal' }] });
        expect(dr.results[0]).toMatchObject({ op: 'distribute', units: 3, changed: true });
        expect(dr.contentHash).toBeUndefined();
        expect(fs.readFileSync(g.canvasPath, 'utf8')).toBe(t0);
    });

    test('ALN-13: plugin の説明（SKILL.md・structure.md・fractal_canvas の tool の説明と引数の型）に align（edge の 6 つ）・distribute（axis の 2 つ）がある', async () => {
        const skill = fs.readFileSync(path.join(ROOT, 'agent-capability/plugin/skills/fractal/SKILL.md'), 'utf8');
        const structure = fs.readFileSync(path.join(ROOT, 'agent-capability/plugin/skills/fractal/references/structure.md'), 'utf8');
        const list = await c.request('tools/list', {});
        const tool = list.result.tools.find((t: any) => t.name === 'fractal_canvas');
        const desc: string = tool.description;
        for (const [name, s] of [['SKILL.md', skill], ['structure.md', structure], ['tool の説明', desc]] as const) {
            expect(s, `${name} に align`).toMatch(/align/);
            expect(s, `${name} に distribute`).toMatch(/distribute/);
            for (const v of [...CM.ALIGN_EDGES, ...CM.DISTRIBUTE_AXES]) { expect(s, `${name} に ${v}`).toContain(v); }
        }
        expect(structure).toMatch(/\| `align` \|/);
        expect(structure).toMatch(/\| `distribute` \|/);
        const schema = JSON.stringify(tool.inputSchema);
        expect(schema).toContain('"align"');
        expect(schema).toContain('"distribute"');
    });
});
