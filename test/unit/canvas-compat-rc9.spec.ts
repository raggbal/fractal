/**
 * canvas-compat-rc9.spec.ts — この版で保存した canvas を rc.9（1.4.3-rc.9）の canvas-model で開いたとき（spec 20261207-1140-canvas-lines AC-7 / D1）
 *
 * 同じ note を古い版（rc.9 の VS Code 拡張・デスクトップ版）でも開くことがある（L-20261203-old-version-drops-unknown-kind）。
 * rc.9 で開くと「読み取り専用になる」か「書き出しても何も消えない」のどちらかであること:
 *  - 点の端の線（片方でも）: rc.9 の normalizeCanvas は端の item が無い線を捨てる → version 3（rc.9 では読み取り専用）
 *  - 付く位置・route: rc.9 は知らない欄として残す → version 2（rc.9 で編集しても消えない）
 *  - rc.9 が知っている欄の知らない値（図形の shape・線の fromEnd / toEnd / style / width）: rc.9 は既定に直して捨てる → version 3
 *
 * rc.9 の canvas-model は test/fixtures/canvas-compat/canvas-model-rc9.js（git show 77767e5:src/shared/canvas-model.js の写し —
 * git の履歴があれば同じものか確かめる。浅い clone でもこの写しで確かめられる）。
 */
import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';

const ROOT = path.resolve(__dirname, '../..');
const RC9_PATH = path.join(ROOT, 'test/fixtures/canvas-compat/canvas-model-rc9.js');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const CM = require('../../src/shared/canvas-model.js');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const RC9 = require('../fixtures/canvas-compat/canvas-model-rc9.js');

const box = (id: string, x: number, y: number) => ({ id, type: 'shape', x, y, w: 100, h: 100, text: '', color: 'blue', shape: 'rect' });

/** この版で読んで（整えて）書いた中身 */
function savedByThisVersion(raw: unknown): string {
    const r = CM.fromObject(JSON.parse(JSON.stringify(raw)));
    expect(r).toMatchObject({ ok: true, readOnly: false });
    return CM.serializeCanvas(r.canvas);
}

test.describe('LN-AC-7 rc.9 との互換', () => {
    test('LN-AC-7: 写しは rc.9 の canvas-model そのもの（git show 77767e5:src/shared/canvas-model.js — 履歴があるときだけ照らし合わせる）', () => {
        let fromGit: string | null = null;
        try {
            fromGit = execFileSync('git', ['show', '77767e5:src/shared/canvas-model.js'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
        } catch {
            fromGit = null;
        }
        test.skip(fromGit === null, 'git の履歴に 77767e5 が無い（浅い clone）— 写しのまま確かめる');
        expect(fs.readFileSync(RC9_PATH, 'utf8')).toBe(fromGit);
        expect(RC9.CURRENT_VERSION).toBe(2);
        expect(CM.CURRENT_VERSION).toBe(3);
    });

    test('LN-AC-7: 点の端の線（片方でも）を持つ canvas は version 3 — rc.9 は読み取り専用で開き（中身はそのまま見える）、書き出し・変更を拒む。D8 で点になった線も同じ', () => {
        const text = savedByThisVersion({
            version: 1, id: 'c', title: 'T', items: [box('a', 0, 0), box('b', 300, 0)],
            edges: [
                { id: 'ab', from: 'a', to: 'b', label: '今までの線' },
                { id: 'ap', from: 'a', toPoint: { x: 50, y: 300 }, label: '先の空いた線' },
                { id: 'fr', fromPoint: { x: 0, y: 400 }, toPoint: { x: 300, y: 400 }, toEnd: 'none', style: 'dashed' },
            ],
        });
        expect(JSON.parse(text).version).toBe(3);
        const r9 = RC9.parseCanvas(text);
        expect(r9).toMatchObject({ ok: true, readOnly: true, error: 'unknown-version' });
        // 読み取り専用で見るだけ: 中身は書いたまま（端の item が無い線も捨てていない）
        expect(r9.canvas).toEqual(JSON.parse(text));
        expect(RC9.isWritable(r9.canvas)).toBe(false);
        expect(() => RC9.serializeCanvas(r9.canvas)).toThrow();
        expect(() => RC9.addItem(r9.canvas, 'sticky', {})).toThrow();
        expect(() => RC9.removeItems(r9.canvas, ['a'])).toThrow();
        expect(() => RC9.updateEdge(r9.canvas, 'ap', { label: 'x' })).toThrow();
        // もし rc.9 が書ける version で読んだら、点の端の線は捨てられる（だから 3 で書く — D1 の理由を見張る）
        const asV2 = JSON.parse(text);
        asV2.version = 2;
        expect(RC9.fromObject(asV2).canvas.edges.map((e: any) => e.id)).toEqual(['ab']);

        // D8: item を消して点になった線を持つ canvas も 3（1 本も点の端を持たなかった canvas から）
        const c = CM.parseCanvas(savedByThisVersion({ version: 1, id: 'd', items: [box('a', 0, 0), box('b', 300, 0)], edges: [{ id: 'ab', from: 'a', to: 'b' }] })).canvas;
        CM.addEdge(c, 'b', null, { toPoint: { x: 350, y: 300 } });
        CM.removeItems(c, ['b']);
        const t2 = CM.serializeCanvas(c);
        expect(JSON.parse(t2).version).toBe(3);
        expect(RC9.parseCanvas(t2)).toMatchObject({ ok: true, readOnly: true });
    });

    test('LN-AC-7: route（知らない route も）だけの canvas は version 2 — rc.9 で開いて書き出しても、動かす・ラベルを変える・コピー貼り付けをしても route は消えない', () => {
        const text = savedByThisVersion({
            version: 2, id: 'c', title: 'T', items: [box('a', 0, 0), box('b', 300, 0), box('c', 0, 300)],
            edges: [
                { id: 'ab', from: 'a', to: 'b', route: 'elbow', label: 'L' },
                { id: 'bc', from: 'b', to: 'c', route: 'curve', fromEnd: 'arrow' },
                { id: 'ca', from: 'c', to: 'a', route: 'spline' },   // 新しい版の値（この版も残す）
            ],
        });
        expect(JSON.parse(text).version).toBe(2);
        const want = CM.parseCanvas(text).canvas.edges;
        expect(want).toEqual([
            { id: 'ab', from: 'a', to: 'b', label: 'L', route: 'elbow' },
            { id: 'bc', from: 'b', to: 'c', fromEnd: 'arrow', route: 'curve' },
            { id: 'ca', from: 'c', to: 'a', route: 'spline' },
        ]);
        // rc.9 は書ける version として開く（今までどおり編集できる）
        const r9 = RC9.parseCanvas(text);
        expect(r9).toMatchObject({ ok: true, readOnly: false });
        const back = (t: string) => CM.parseCanvas(t).canvas;
        expect(back(RC9.serializeCanvas(r9.canvas)).edges).toEqual(want);
        // rc.9 で動かす・ラベルを変える・コピー貼り付け → route は残る（貼った線にも）
        RC9.moveItems(r9.canvas, ['a'], 10, 0);
        RC9.updateEdge(r9.canvas, 'ab', { label: '変えた' });
        const pasted = RC9.pasteFragment(r9.canvas, RC9.extractFragment(r9.canvas, ['a', 'b', 'c']), 40, 40);
        expect(pasted).toHaveLength(3);
        const after = back(RC9.serializeCanvas(r9.canvas));
        expect(after.version).toBe(2);
        expect(after.items.find((it: any) => it.id === 'a').x).toBe(10);
        expect(after.edges.slice(0, 3)).toEqual([{ ...want[0], label: '変えた' }, want[1], want[2]]);
        const strip = (e: any) => { const { id: _id, from: _f, to: _t, ...rest } = e; return rest; };
        expect(after.edges.slice(3).map(strip)).toEqual([{ ...strip(want[0]), label: '変えた' }, strip(want[1]), strip(want[2])]);
    });

    test('LN-AC-7: 付く位置（fromAnchor / toAnchor）を持つ canvas は version 3 — rc.9 は読み取り専用（rc.9 で向きを反対にすると付く位置が逆の item に付くため。ユーザーの方針「新しい機能を使ったキャンバスは古い版では見るだけ」）', () => {
        const text = savedByThisVersion({
            version: 1, id: 'c', title: '', items: [box('a', 0, 0), box('b', 300, 0)],
            edges: [{ id: 'e', from: 'a', fromAnchor: { x: 1, y: 0.25 }, to: 'b', toAnchor: { x: 0, y: 0.75 } }],
        });
        const out = JSON.parse(text);
        expect(out.version).toBe(3);
        expect(RC9.parseCanvas(text)).toMatchObject({ ok: true, readOnly: true, error: 'unknown-version' });
        expect(RC9.parseCanvas(text).canvas).toEqual(out);
    });

    test('LN-AC-7: rc.9 が既定に直す知らない値（図形の shape・線の fromEnd / toEnd / style / width）を持つ canvas は version 3 — rc.9 は読み取り専用（値を既定に直して上書きしない）', () => {
        const raw = {
            version: 1, id: 'c', title: '', items: [{ ...box('a', 0, 0), shape: 'hexagon' }, box('b', 300, 0)],
            edges: [{ id: 'e', from: 'a', to: 'b', style: 'wavy', fromEnd: 'circle' }],
        };
        const text = savedByThisVersion(raw);
        const out = JSON.parse(text);
        expect(out.version).toBe(3);
        expect(out.items[0].shape).toBe('hexagon');
        expect(out.edges[0]).toEqual({ id: 'e', from: 'a', to: 'b', fromEnd: 'circle', style: 'wavy' });
        expect(RC9.parseCanvas(text)).toMatchObject({ ok: true, readOnly: true, error: 'unknown-version' });
        expect(RC9.parseCanvas(text).canvas).toEqual(out);
        // 書ける version のままだと rc.9 は既定に直して捨てる（だから 3 で書く — 見張り）
        const r9 = RC9.fromObject({ ...out, version: 2 }).canvas;
        expect(r9.items[0].shape).toBe('rect');
        expect(r9.edges[0]).toEqual({ id: 'e', from: 'a', to: 'b' });
    });

    test('LN-AC-7: 新しい欄を使わない canvas は今までどおりの version（1 / round2 の 2）— rc.9 で読んで書いても同じ文字列', () => {
        const v1 = savedByThisVersion({
            version: 1, id: 'c', title: 'ボード', items: [box('a', 0, 0), box('b', 300, 0), { id: 's', type: 'sticky', x: 0, y: 300, w: 160, h: 120, text: 'メモ', color: 'yellow' }],
            edges: [{ id: 'e1', from: 'a', to: 'b', label: 'L', fromEnd: 'arrow' }, { id: 'e2', from: 's', to: 'a', toEnd: 'none' }],
        });
        expect(JSON.parse(v1).version).toBe(1);
        expect(RC9.serializeCanvas(RC9.parseCanvas(v1).canvas)).toBe(v1);
        const v2 = savedByThisVersion({
            version: 1, id: 'd', title: '', items: [box('a', 0, 0), { id: 'f', type: 'file', x: 0, y: 300, w: 240, h: 64, src: 'files/a.pdf', name: 'a.pdf', size: 3 }],
            edges: [{ id: 'e', from: 'a', to: 'f', style: 'dotted', width: 'thick' }],
        });
        expect(JSON.parse(v2).version).toBe(2);
        expect(RC9.serializeCanvas(RC9.parseCanvas(v2).canvas)).toBe(v2);
    });

    test('LN-AC-7: rc.9 で「矢印の向きを反対にする」（from / to だけを入れ替え、付く位置はそのまま残す）をしても、この版で読み直すと付く位置は持ち主の item に付いたまま — この版で反対にしたのと同じ形（箱を横切らない）。rc.9 の clipboard から貼っても同じ', () => {
        // a (0,0,100,100) の右の縁の上の方 → b (300,0,200,50) の左の縁の下の方
        const raw = {
            version: 1, id: 'c', title: '', items: [box('a', 0, 0), { ...box('b', 300, 0), w: 200, h: 50 }],
            edges: [{ id: 'e', from: 'a', fromAnchor: { x: 1, y: 0.1 }, to: 'b', toAnchor: { x: 0, y: 0.9 }, label: 'L' }],
        };
        const text = savedByThisVersion(raw);
        expect(JSON.parse(text).version).toBe(3);   // 付く位置 → rc.9 では読み取り専用（D1 2026-12-07 改め）。それでも rc.9 の関数で反対にした形を読み直すと持ち主に付く（二重の守り）
        const g = CM.edgeGeometries(CM.parseCanvas(text).canvas).e;
        expect([g.x1, g.y1, g.x2, g.y2]).toEqual([100, 10, 300, 45]);
        // この版で反対にした形（正しい形）
        const mine = CM.parseCanvas(text).canvas;
        CM.reverseEdges(mine, ['e']);
        const want = CM.edgeGeometries(mine).e;
        expect([want.x1, want.y1, want.x2, want.y2]).toEqual([300, 45, 100, 10]);
        // rc.9 で反対にして書き出す → rc.9 は from / to だけを入れ替える（付く位置は反対の端の側に残る）。
        // version 3 は rc.9 では読み取り専用なので、version 2 で書かれていた頃の写し（rc.9 の clipboard の断片など）を rc.9 で反対にした場合の守り
        const r9 = RC9.fromObject({ ...JSON.parse(text), version: 2 }).canvas;
        expect(RC9.reverseEdges(r9, ['e'])).toBe(1);
        const t9 = RC9.serializeCanvas(r9);
        expect(JSON.parse(t9).edges[0]).toMatchObject({ from: 'b', to: 'a', fromAnchor: { x: 1, y: 0.1, item: 'a' }, toAnchor: { x: 0, y: 0.9, item: 'b' } });
        // この版で読み直すと、付く位置は持ち主の端へ戻る（b の左の縁の下の方 → a の右の縁の上の方）
        const back = CM.parseCanvas(t9).canvas;
        expect(back.edges[0]).toEqual({ id: 'e', from: 'b', fromAnchor: { x: 0, y: 0.9, item: 'b' }, to: 'a', toAnchor: { x: 1, y: 0.1, item: 'a' }, label: 'L' });
        expect(CM.edgeGeometries(back).e).toEqual(want);
        expect(back.edges[0]).toEqual(mine.edges[0]);
        // rc.9 でもう一度反対にすれば元どおり（入れ替わっていない線は直さない）
        RC9.reverseEdges(r9, ['e']);
        expect(CM.parseCanvas(RC9.serializeCanvas(r9)).canvas.edges[0]).toEqual(CM.parseCanvas(text).canvas.edges[0]);
        RC9.reverseEdges(r9, ['e']);
        // rc.9 で写した（反対にした線の）断片をこの版で貼っても、付く位置は持ち主の端（貼った item）へ
        const frag = JSON.parse(JSON.stringify(RC9.extractFragment(r9, ['a', 'b'])));
        const dst = CM.createCanvas({ id: 'd' });
        const ids = CM.pasteFragment(dst, frag, 0, 0);
        const pe = dst.edges[0];
        expect(pe).toMatchObject({ from: ids[1], fromAnchor: { x: 0, y: 0.9, item: ids[1] }, to: ids[0], toAnchor: { x: 1, y: 0.1, item: ids[0] } });
        const gp = CM.edgeGeometries(dst)[pe.id];
        expect([gp.x1, gp.y1, gp.x2, gp.y2]).toEqual([300, 45, 100, 10]);
    });

    test('LN-AC-7: version 3 の決まり（rc.9 が既定に直して捨てる値）は rc.9 の一覧で決める — この版の一覧（SHAPES など）に値を足しても、rc.9 に無い値を使う canvas は 3 で書く', () => {
        // この版が持つ rc.9 の一覧の写しは、rc.9 の canvas-model の一覧そのもの
        expect(CM.RC9_VALUES).toEqual({ shape: RC9.SHAPES, end: RC9.EDGE_ENDS, style: RC9.EDGE_STYLES, width: RC9.EDGE_WIDTHS });
        // この版の一覧のうち rc.9 に無い値（足したとき）を使う canvas は 3。rc.9 にある値は今までの version（1 / round2 の 2）
        const fresh = () => {
            const c = CM.createCanvas({ id: 'c' });
            CM.addItem(c, 'shape', { id: 'a' });
            CM.addItem(c, 'shape', { id: 'b', x: 300 });
            return c;
        };
        const versionOf = (c: any) => JSON.parse(CM.serializeCanvas(c)).version;
        for (const v of CM.SHAPES) {
            const c = fresh();
            c.items[0].shape = v;
            expect(versionOf(c), `shape ${v}`).toBe(RC9.SHAPES.includes(v) ? 1 : 3);
        }
        for (const [key, list, rc9] of [['fromEnd', CM.EDGE_ENDS, RC9.EDGE_ENDS], ['toEnd', CM.EDGE_ENDS, RC9.EDGE_ENDS],
            ['style', CM.EDGE_STYLES, RC9.EDGE_STYLES], ['width', CM.EDGE_WIDTHS, RC9.EDGE_WIDTHS]] as const) {
            for (const v of list) {
                const c = fresh();
                const e = CM.addEdge(c, 'a', 'b');
                (e as any)[key] = v;
                const base = (key === 'style' || key === 'width') && v !== CM.EDGE_STROKE_DEFAULTS[key] ? 2 : 1;
                expect(versionOf(c), `${key} ${v}`).toBe(rc9.includes(v) ? base : 3);
            }
        }
    });
});

// spec 20261207-1141-canvas-layers D1 / AC-4: レイヤー（canvas の layers・item / 線の layer）を使った canvas を rc.9 で開いて書き出しても
// layers・layer が消えない — だから version 2 で足りる（rc.9 は知らない欄として残す。rc.9 では非表示・ロックが効かないだけ）
test.describe('LY-AC-4 rc.9 との互換（レイヤー）', () => {
    const layered = () => ({
        version: 1, id: 'c', title: 'レイヤー',
        items: [
            box('bg', 0, 0),
            { ...box('n1', 50, 50), layer: 'Lnote' },
            { id: 's', type: 'sticky', x: 300, y: 0, w: 160, h: 120, text: 'メモ', color: 'yellow', layer: 'Lnote' },
            { ...box('lk', 600, 0), layer: 'Llock' },
            { ...box('u', 900, 0), layer: 'from-elsewhere' },   // 知らない layer id（一番奥のレイヤーに描く・残す）
        ],
        edges: [
            { id: 'e1', from: 'bg', to: 'n1', label: '線', layer: 'Lnote' },
            { id: 'e2', from: 'n1', to: 's', toEnd: 'none' },   // version 1 の欄だけ（version 2 にするのはレイヤーだけ）
            { id: 'e3', from: 's', to: 'lk', layer: 'Llock', fromEnd: 'arrow' },
        ],
        layers: [
            { id: 'Lbase', name: '背景', visible: true, locked: false },
            { id: 'Lnote', name: 'メモ', visible: false, locked: false, tint: 'pink' },   // tint = 新しい版が足した欄（残す）
            { id: 'Llock', name: '固定', visible: true, locked: true },
        ],
    });
    /** この版で読む: layers（そのまま）・item / 線の id → layer（無い = '-'） */
    const layerView = (text: string) => {
        const c = CM.parseCanvas(text).canvas;
        return {
            layers: c.layers,
            items: Object.fromEntries(c.items.map((it: any) => [it.id, it.layer === undefined ? '-' : it.layer])),
            edges: Object.fromEntries(c.edges.map((e: any) => [e.id, e.layer === undefined ? '-' : e.layer])),
        };
    };

    test('LY-AC-4: レイヤーだけを使った canvas は version 2 — rc.9 は書ける canvas として開き、読んで書いても同じ文字列（layers・layer・1 枚の知らない欄・知らない layer id も残る）。items はレイヤーの順に並べて書くので rc.9 の重なり（items の並び）もこの版と同じ', () => {
        const text = savedByThisVersion(layered());
        const out = JSON.parse(text);
        expect(out.version).toBe(2);
        expect(out.layers.map((l: any) => l.id)).toEqual(['Lbase', 'Lnote', 'Llock']);
        // rc.9 は書ける version として開く（読み取り専用にしない）
        const r9 = RC9.parseCanvas(text);
        expect(r9).toMatchObject({ ok: true, readOnly: false });
        expect(RC9.isWritable(r9.canvas)).toBe(true);
        // rc.9 で読んで書き出しても 1 文字も変わらない
        expect(RC9.serializeCanvas(r9.canvas)).toBe(text);
        // 重なり: この版の描く順（レイヤーの順が先）= 書いた items の並び = rc.9 が描く並び
        const mine = CM.parseCanvas(text).canvas;
        expect(CM.layerOrderedItems(mine).map((it: any) => it.id)).toEqual(['bg', 'u', 'n1', 's', 'lk']);
        expect(r9.canvas.items.map((it: any) => it.id)).toEqual(['bg', 'u', 'n1', 's', 'lk']);
        // rc.9 の requiredVersion は layers を数えないが、読んだ version（2）より下げない
        expect(RC9.requiredVersion(r9.canvas)).toBe(1);
        expect(JSON.parse(RC9.serializeCanvas(r9.canvas)).version).toBe(2);
    });

    test('LY-AC-4: rc.9 で動かす・文字 / ラベルを変える・向きを反対にする・最前面 / 最背面・足す・消す・コピー貼り付けをして書き出しても、layers（名前・表示・ロック・知らない欄・並び）と残ったものの layer は消えない。rc.9 で足したものは layer を持たない = この版では一番奥のレイヤー', () => {
        const text = savedByThisVersion(layered());
        const before = layerView(text);
        const r9 = RC9.parseCanvas(text).canvas;
        RC9.moveItems(r9, ['n1', 'lk'], 15, -5);
        RC9.updateItem(r9, 's', { text: 'rc.9 で書いた', color: 'green' });
        RC9.updateItem(r9, 'lk', { shape: 'ellipse', w: 120 });
        RC9.updateEdge(r9, 'e1', { label: 'rc.9', style: 'dashed' });
        expect(RC9.reverseEdges(r9, ['e3'])).toBe(1);
        RC9.bringToFront(r9, ['bg']);
        RC9.sendToBack(r9, ['s']);
        const added = RC9.addItem(r9, 'sticky', { x: 0, y: 500, text: 'rc.9 の付箋' });
        const addedEdge = RC9.addEdge(r9, added.id, 'bg');
        RC9.removeItems(r9, ['u']);
        RC9.removeEdges(r9, ['e2']);
        const pasted = RC9.pasteFragment(r9, RC9.extractFragment(r9, ['n1', 's']), 40, 40);
        expect(pasted).toHaveLength(2);
        const t9 = RC9.serializeCanvas(r9);
        expect(JSON.parse(t9).version).toBe(2);
        const after = layerView(t9);
        // layers はそのまま（並び・名前・表示・ロック・知らない欄）
        expect(after.layers).toEqual(before.layers);
        expect(after.layers[1]).toEqual({ id: 'Lnote', name: 'メモ', visible: false, locked: false, tint: 'pink' });
        // 残ったものの layer はそのまま。rc.9 で足したものは layer 無し（一番奥）。rc.9 で写して貼ったものは元の layer のまま
        expect(after.items).toMatchObject({ bg: '-', n1: 'Lnote', s: 'Lnote', lk: 'Llock', [added.id]: '-', [pasted[0]]: 'Lnote', [pasted[1]]: 'Lnote' });
        expect(after.items).not.toHaveProperty('u');
        expect(after.edges).toMatchObject({ e1: 'Lnote', e3: 'Llock', [addedEdge.id]: '-' });
        expect(after.edges).not.toHaveProperty('e2');
        // rc.9 の変更そのものも届いている（向きの反対・文字・線の種類）
        const back = CM.parseCanvas(t9).canvas;
        expect(CM.findEdge(back, 'e3')).toMatchObject({ from: 'lk', to: 's', layer: 'Llock' });
        expect(CM.findItem(back, 's')).toMatchObject({ text: 'rc.9 で書いた', color: 'green', layer: 'Lnote' });
        expect(CM.findEdge(back, 'e1')).toMatchObject({ label: 'rc.9', style: 'dashed', layer: 'Lnote' });
        // この版で読んだ重なり: レイヤーの順が先（rc.9 の最前面へ・最背面へはレイヤーの中の順として効く）
        const info = CM.layerInfo(back);
        expect(info.list.map((l: any) => [l.id, l.hidden, l.locked])).toEqual([['Lbase', false, false], ['Lnote', true, false], ['Llock', false, true]]);
        const ordered = CM.layerOrderedItems(back).map((it: any) => it.id);
        expect(ordered.slice(0, 2)).toEqual(['bg', added.id]);   // 一番奥のレイヤー（rc.9 で最前面にした bg・rc.9 で足した付箋）
        expect(ordered.slice(-1)).toEqual(['lk']);               // ロックのレイヤーが一番手前
        // この版でもう一度書いても layers・layer はそのまま
        expect(layerView(CM.serializeCanvas(back))).toEqual(after);
    });

    test('LY-AC-4: レイヤーと、rc.9 では読み取り専用にする欄（点の端・付く位置）を一緒に使った canvas は version 3 — rc.9 は読み取り専用で開き、layers・layer も書いたまま見える（書き出し・変更を拒む）', () => {
        const raw = layered();
        raw.edges.push({ id: 'free', fromPoint: { x: 0, y: 700 }, toPoint: { x: 300, y: 700 }, layer: 'Lnote' } as any);
        const text = savedByThisVersion(raw);
        expect(JSON.parse(text).version).toBe(3);
        const r9 = RC9.parseCanvas(text);
        expect(r9).toMatchObject({ ok: true, readOnly: true, error: 'unknown-version' });
        expect(r9.canvas).toEqual(JSON.parse(text));
        expect(r9.canvas.layers.map((l: any) => l.id)).toEqual(['Lbase', 'Lnote', 'Llock']);
        expect(() => RC9.serializeCanvas(r9.canvas)).toThrow();
        expect(() => RC9.moveItems(r9.canvas, ['bg'], 1, 1)).toThrow();
    });

    test('LY-AC-4: この版で item を消して、付いていた非表示・ロックのレイヤーの線を点の端にして残した canvas は version 3 — rc.9 は読み取り専用で開き（rc.9 は端の item が無い線を捨てるので書かせない）、残した線・layers は書いたまま見える', () => {
        const c = CM.fromObject(JSON.parse(JSON.stringify(layered()))).canvas;
        expect(JSON.parse(CM.serializeCanvas(c)).version).toBe(2);
        // n1 を消す: 付いていた非表示（メモ）の線 e1・ロック（固定）の線 e3 の s 側は残す — webview の deleteSelection が渡す keepEdgeIds
        CM.removeItems(c, ['n1', 's'], { keepEdgeIds: ['e1', 'e3'] });
        const text = CM.serializeCanvas(c);
        const out = JSON.parse(text);
        expect(out.version).toBe(3);
        const e1 = out.edges.find((e: any) => e.id === 'e1'), e3 = out.edges.find((e: any) => e.id === 'e3');
        expect(e1).toMatchObject({ from: 'bg', label: '線', layer: 'Lnote' });
        expect(e1.toPoint).toEqual({ x: expect.any(Number), y: expect.any(Number) });
        expect(e3).toMatchObject({ to: 'lk', layer: 'Llock', fromEnd: 'arrow' });
        expect(e3.fromPoint).toEqual({ x: expect.any(Number), y: expect.any(Number) });
        expect(out.edges.map((e: any) => e.id)).toEqual(['e1', 'e3']);   // 見えている e2（n1 → s）は今までどおり消える
        const r9 = RC9.parseCanvas(text);
        expect(r9).toMatchObject({ ok: true, readOnly: true, error: 'unknown-version' });
        expect(r9.canvas).toEqual(out);
        expect(() => RC9.serializeCanvas(r9.canvas)).toThrow();
        // この版で読み直しても残した線はそのまま
        expect(CM.serializeCanvas(CM.parseCanvas(text).canvas)).toBe(text);
    });
});
