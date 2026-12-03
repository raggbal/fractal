/**
 * canvas-model.spec.ts — キャンバスの正典モデル（src/shared/canvas-model.js）
 *
 * spec 20261201-1713-canvas / AC-1 / ADR-0016。
 * 純粋関数なので node 側で require して確かめる（ブラウザ不要）。
 */
import { test, expect } from '@playwright/test';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const CM = require('../../src/shared/canvas-model.js');

const ITEM_KEYS = ['id', 'type', 'x', 'y', 'w', 'h', 'text', 'color', 'shape', 'link', 'src'];

function assertD1Shape(json: string) {
    const c = JSON.parse(json);
    expect(Object.keys(c)).toEqual(['version', 'id', 'title', 'items', 'edges']);
    expect(c.version).toBe(1);
    for (const it of c.items) {
        for (const k of Object.keys(it)) { expect(ITEM_KEYS).toContain(k); }
        for (const k of ['id', 'type', 'x', 'y', 'w', 'h']) { expect(it).toHaveProperty(k); }
        expect(['sticky', 'text', 'shape', 'frame', 'image', 'link']).toContain(it.type);
    }
    for (const e of c.edges) {
        for (const k of Object.keys(e)) { expect(['id', 'from', 'to', 'label', 'color', 'fromEnd', 'toEnd']).toContain(k); }
    }
    return c;
}

test.describe('canvas-model', () => {
    test('AC-1: 6 種類の item と矢印を足す / 動かす / 消すと D1 の形になり、item を消すと矢印も消える', () => {
        const c = CM.createCanvas({ id: 'cv1', title: 'ボード' });
        expect(c).toEqual({ version: 1, id: 'cv1', title: 'ボード', items: [], edges: [] });

        const sticky = CM.addItem(c, 'sticky', { x: 10, y: 20, text: 'こんにちは', color: 'pink' });
        const text = CM.addItem(c, 'text', { x: -100, y: -50, text: 'メモ' });
        const shape = CM.addItem(c, 'shape', { x: 300, y: 0, shape: 'diamond' });
        const frame = CM.addItem(c, 'frame', { x: 0, y: 0, text: '枠' });
        const image = CM.addItem(c, 'image', { x: 0, y: 400, src: 'images/a.png' });
        const link = CM.addItem(c, 'link', { x: 600, y: 0, link: 'fractal://note/f/md/m1' });
        expect(c.items.map((i: any) => i.type)).toEqual(['sticky', 'text', 'shape', 'frame', 'image', 'link']);
        // 既定値
        expect(shape.shape).toBe('diamond');
        expect(shape.color).toBe('blue');
        expect(CM.addItem(c, 'shape', { shape: 'bogus' }).shape).toBe('rect');
        expect(sticky.color).toBe('pink');
        expect(text.x).toBe(-100); // 負の座標はそのまま
        expect(image.src).toBe('images/a.png');
        expect(link.link).toBe('fractal://note/f/md/m1');
        expect(link).not.toHaveProperty('title'); // D2: タイトルはファイルに持たない
        expect(() => CM.addItem(c, 'pen', {})).toThrow();

        // id は items / edges 合わせて一意
        const ids = c.items.map((i: any) => i.id);
        expect(new Set(ids).size).toBe(ids.length);

        const e1 = CM.addEdge(c, sticky.id, shape.id, { label: 'つぎ' });
        const e2 = CM.addEdge(c, text.id, shape.id);
        const e3 = CM.addEdge(c, link.id, sticky.id);
        expect(e1.label).toBe('つぎ');
        expect(CM.addEdge(c, sticky.id, sticky.id)).toBeNull(); // 自分自身へは引かない
        expect(CM.addEdge(c, sticky.id, 'nope')).toBeNull();
        expect(new Set([...c.items, ...c.edges].map((x: any) => x.id)).size).toBe(c.items.length + c.edges.length);

        // 動かす
        CM.moveItems(c, [sticky.id, text.id], 5, -5);
        expect(CM.findItem(c, sticky.id)).toMatchObject({ x: 15, y: 15 });
        expect(CM.findItem(c, text.id)).toMatchObject({ x: -95, y: -55 });
        CM.updateItem(c, sticky.id, { text: '更新', w: 1, id: 'hack', type: 'link' });
        expect(CM.findItem(c, sticky.id)).toMatchObject({ text: '更新', type: 'sticky', w: 8 });

        // z-order = 並び順
        CM.bringToFront(c, [sticky.id]);
        expect(c.items[c.items.length - 1].id).toBe(sticky.id);
        CM.sendToBack(c, [link.id]);
        expect(c.items[0].id).toBe(link.id);

        const json = CM.serializeCanvas(c);
        const parsed = assertD1Shape(json);
        expect(json).toContain('\n  "version": 1'); // 2 スペースのインデント
        expect(parsed.items.find((i: any) => i.id === sticky.id)).toEqual({
            id: sticky.id, type: 'sticky', x: 15, y: 15, w: 8, h: 120, text: '更新', color: 'pink',
        });
        // キー順が安定（同じ内容は同じ文字列）
        expect(CM.serializeCanvas(CM.parseCanvas(json).canvas)).toBe(json);

        // shape を消すと、それを指す e1・e2 も消える。e3 は残る
        const removed = CM.removeItems(c, [shape.id]);
        expect(removed.sort()).toEqual([e1.id, e2.id].sort());
        expect(c.edges.map((e: any) => e.id)).toEqual([e3.id]);
        CM.removeItems(c, [link.id]);
        expect(c.edges).toEqual([]);
        assertD1Shape(CM.serializeCanvas(c));
        expect(frame.text).toBe('枠');
    });

    test('AC-1: 未知の version は読み取り専用で、書き込み（変更・書き出し）を拒む。壊れた JSON は開かない', () => {
        const future = JSON.stringify({ version: 2, id: 'x', title: '', items: [{ id: 'a', type: 'sticky', x: 0, y: 0, w: 1, h: 1 }], edges: [] });
        const r = CM.parseCanvas(future);
        expect(r.ok).toBe(true);
        expect(r.readOnly).toBe(true);
        expect(r.error).toBe('unknown-version');
        expect(CM.isWritable(r.canvas)).toBe(false);
        expect(() => CM.serializeCanvas(r.canvas)).toThrow();
        expect(() => CM.addItem(r.canvas, 'sticky', {})).toThrow();
        expect(() => CM.moveItems(r.canvas, ['a'], 1, 1)).toThrow();
        expect(() => CM.removeItems(r.canvas, ['a'])).toThrow();
        expect(r.canvas.items[0].x).toBe(0); // 拒んだうえで中身は変えていない

        const broken = CM.parseCanvas('{"version":1, "items": [');
        expect(broken).toMatchObject({ ok: false, readOnly: true, error: 'invalid-json' });
        // version の無い JSON（Obsidian の JSON Canvas）も開かない
        expect(CM.parseCanvas('{"nodes":[],"edges":[]}')).toMatchObject({ ok: false, readOnly: true, error: 'invalid-shape' });
        // 空のファイルは新しい空のキャンバス
        const empty = CM.parseCanvas('');
        expect(empty).toMatchObject({ ok: true, readOnly: false, isNew: true });
        expect(empty.canvas.items).toEqual([]);
    });

    test('AC-1: 読み込みで id の重複を振り直し、消えた item を指す矢印を落とす（upgrade の口もある）', () => {
        const raw = {
            version: 1, id: 'c', title: 't',
            items: [
                { id: 'a', type: 'sticky', x: 0, y: 0, w: 100, h: 100, text: '1' },
                { id: 'a', type: 'sticky', x: 10, y: 0, w: 100, h: 100, text: '2' },
                { id: 'b', type: 'unknown', x: 0, y: 0, w: 1, h: 1 },
                { id: 'c1', type: 'shape', x: 'NaN', y: 3, shape: 'ellipse' },
            ],
            edges: [
                { id: 'e1', from: 'a', to: 'c1' },
                { id: 'e2', from: 'a', to: 'b' },     // b は未知の type で落ちる → edge も落ちる
                { id: 'a', from: 'c1', to: 'a' },     // id が item と重なる → 振り直す
            ],
        };
        const r = CM.parseCanvas(JSON.stringify(raw));
        expect(r.ok && !r.readOnly).toBe(true);
        const c = r.canvas;
        expect(c.items.length).toBe(3);
        const allIds = [...c.items, ...c.edges].map((x: any) => x.id);
        expect(new Set(allIds).size).toBe(allIds.length);
        expect(c.items[2]).toMatchObject({ id: 'c1', type: 'shape', x: 0, y: 3, w: 160, h: 100, shape: 'ellipse' });
        expect(c.edges.map((e: any) => e.from + '>' + e.to)).toEqual(['a>c1', 'c1>a']);
        expect(c.edges[1].id).not.toBe('a');

        // upgrade の口: 旧 version の読み替え関数を足すと読める
        CM.UPGRADERS[0] = (old: any) => ({ version: 1, id: old.id, title: old.name, items: old.cards, edges: [] });
        try {
            const up = CM.parseCanvas(JSON.stringify({ version: 0, id: 'old', name: '旧', cards: [{ id: 'k', type: 'text', x: 1, y: 2 }] }));
            expect(up).toMatchObject({ ok: true, readOnly: false });
            expect(up.canvas.title).toBe('旧');
            expect(up.canvas.items[0]).toMatchObject({ id: 'k', type: 'text', x: 1, y: 2 });
        } finally {
            delete CM.UPGRADERS[0];
        }
        expect(CM.parseCanvas('{"version":0}')).toMatchObject({ readOnly: true });
    });

    test('AC-1: コピー貼り付け（id と矢印の付け替え）・範囲・検索用の文字・画像の src の書き換え', () => {
        const c = CM.createCanvas({ title: '計画' });
        const a = CM.addItem(c, 'sticky', { x: 0, y: 0, text: 'りんご' });
        const b = CM.addItem(c, 'shape', { x: 300, y: 0, text: 'みかん' });
        const img = CM.addItem(c, 'image', { x: 0, y: 300, src: 'images/a.png' });
        CM.addEdge(c, a.id, b.id, { label: 'ラベル' });
        const frag = CM.extractFragment(c, [a.id, b.id]);
        expect(frag.items.length).toBe(2);
        expect(frag.edges.length).toBe(1);
        const pasted = CM.pasteFragment(c, frag, 20, 20);
        expect(pasted.length).toBe(2);
        expect(pasted).not.toContain(a.id);
        expect(CM.findItem(c, pasted[0])).toMatchObject({ x: 20, y: 20, text: 'りんご' });
        const newEdge = c.edges[c.edges.length - 1];
        expect([newEdge.from, newEdge.to]).toEqual(pasted);

        expect(CM.itemsInRect(c, { x: -10, y: -10, w: 200, h: 200 }, false).sort()).toEqual([a.id, pasted[0]].sort());
        expect(CM.itemsInRect(c, { x: 10, y: 10, w: -30, h: -30 }, false)).toEqual([a.id]);

        const text = CM.extractSearchText(c);
        expect(text).toContain('計画');
        expect(text).toContain('りんご');
        expect(text).toContain('みかん');
        expect(text).toContain('ラベル');

        expect(CM.listImageSrcs(c)).toEqual(['images/a.png']);
        expect(CM.rewriteImageSrcs(c, { 'images/a.png': 'images/a-1.png' })).toBe(1);
        expect(CM.findItem(c, img.id).src).toBe('images/a-1.png');
    });

    test('AC-1: 空のファイル・id の無い中身はファイル名（opts.id）を id にする（In-App リンクの canvasId と揃える — D4）', () => {
        const empty = CM.parseCanvas('', { id: 'board-1', title: 'ボード' });
        expect(empty).toMatchObject({ ok: true, isNew: true, canvas: { id: 'board-1', title: 'ボード' } });
        const noId = CM.parseCanvas('{"version":1,"title":"t","items":[],"edges":[]}', { id: 'board-1' });
        expect(noId.canvas.id).toBe('board-1');
        // 中身に id があればそれを使う（opts は既定値だけ）
        expect(CM.parseCanvas('{"version":1,"id":"own","items":[],"edges":[]}', { id: 'board-1' }).canvas.id).toBe('own');
        expect(CM.fromObject({ version: 1, items: [], edges: [] }, { id: 'from-file' }).canvas.id).toBe('from-file');
        // opts が無ければ従来どおり乱数（cv…）
        expect(CM.parseCanvas('').canvas.id).toMatch(/^cv/);
    });

    test('AC-1: 読めない canvas の画像の src を拾う（listImageSrcsLoose — 壊れた JSON・未知の形でも多めに数える）', () => {
        const broken = '{ "version": 1, "items": [ {"id":"a","type":"image","src":"images/shared.png"}, {"src": "images/x\\"y.png"}, {"type":"image","src":"images/shared.png"';
        expect(CM.listImageSrcsLoose(broken)).toEqual(['images/shared.png', 'images/x"y.png']);
        const future = JSON.stringify({ version: 99, items: [{ id: 'h', type: 'hologram', media: { src: 'images/h.webp' } }] });
        expect(CM.listImageSrcsLoose(future)).toEqual(['images/h.webp']);
        expect(CM.listImageSrcsLoose('')).toEqual([]);
        expect(CM.listImageSrcsLoose('{"text":"src は文字だけ"}')).toEqual([]);
    });

    test('AC-1: hashText は中身の指紋（同じ中身は同じ値・改行の形 \\r\\n / \\n は同じとみなす・違う中身は違う値）', () => {
        const a = CM.serializeCanvas(CM.createCanvas({ id: 'c', title: 'x' }));
        expect(CM.hashText(a)).toBe(CM.hashText(String(a)));
        expect(CM.hashText(a.replace(/\n/g, '\r\n'))).toBe(CM.hashText(a));
        expect(CM.hashText(a)).not.toBe(CM.hashText(a.replace('"x"', '"y"')));
        expect(CM.hashText('')).toBe(CM.hashText(null));
        expect(typeof CM.hashText(a)).toBe('string');
    });

    test('AC-1: 2000 枚でも足す・動かす・消す・書き出しが 100ms 以内に返る（目安）', () => {
        const c = CM.createCanvas();
        for (let i = 0; i < 2000; i++) { CM.addItem(c, 'sticky', { x: (i % 50) * 200, y: Math.floor(i / 50) * 150, text: 'n' + i }); }
        for (let i = 0; i < 500; i++) { CM.addEdge(c, c.items[i].id, c.items[i + 1].id); }
        const ids = c.items.slice(0, 1000).map((i: any) => i.id);
        const t0 = Date.now();
        CM.moveItems(c, ids, 10, 10);
        CM.removeItems(c, ids.slice(0, 100));
        CM.serializeCanvas(c);
        CM.itemsInRect(c, { x: 0, y: 0, w: 5000, h: 5000 }, false);
        expect(Date.now() - t0).toBeLessThan(100);
        expect(c.edges.every((e: any) => CM.findItem(c, e.from) && CM.findItem(c, e.to))).toBe(true);
    });

    test('AC-1: 矢印の両端（fromEnd / toEnd）は任意の欄 — 無ければ始点なし・終点に矢じり。読み書き・コピーで残り、知らない値は既定として読む（version は 1 のまま）', () => {
        const raw = {
            version: 1, id: 'c', title: '',
            items: [
                { id: 'a', type: 'sticky', x: 0, y: 0, w: 100, h: 100 },
                { id: 'b', type: 'sticky', x: 300, y: 0, w: 100, h: 100 },
            ],
            edges: [
                { id: 'e1', from: 'a', to: 'b' },                                   // 欄なし = 今までの形
                { id: 'e2', from: 'a', to: 'b', fromEnd: 'arrow' },                 // 両端に矢じり
                { id: 'e3', from: 'b', to: 'a', toEnd: 'none', label: 'L' },        // 矢じりなし
                { id: 'e4', from: 'a', to: 'b', fromEnd: 'circle', toEnd: 42 },     // 知らない値 → 既定
                { id: 'e5', from: 'a', to: 'b', fromEnd: 'none', toEnd: 'arrow' },  // 既定と同じ値は書かない
            ],
        };
        const r = CM.parseCanvas(JSON.stringify(raw));
        expect(r).toMatchObject({ ok: true, readOnly: false });
        const c = r.canvas;
        expect(c.version).toBe(1);
        expect(c.edges).toEqual([
            { id: 'e1', from: 'a', to: 'b' },
            { id: 'e2', from: 'a', to: 'b', fromEnd: 'arrow' },
            { id: 'e3', from: 'b', to: 'a', label: 'L', toEnd: 'none' },
            { id: 'e4', from: 'a', to: 'b' },
            { id: 'e5', from: 'a', to: 'b' },
        ]);
        expect(c.edges.map((e: any) => CM.edgeEnds(e))).toEqual([
            { fromEnd: 'none', toEnd: 'arrow' },
            { fromEnd: 'arrow', toEnd: 'arrow' },
            { fromEnd: 'none', toEnd: 'none' },
            { fromEnd: 'none', toEnd: 'arrow' },
            { fromEnd: 'none', toEnd: 'arrow' },
        ]);
        expect(CM.edgeEnds({ fromEnd: 'circle', toEnd: null })).toEqual({ fromEnd: 'none', toEnd: 'arrow' });

        // 書き出し: 欄の無い矢印は今までと同じ（今のファイルの中身は変わらない）。端の欄は label / color の後。読み直しても同じ文字列
        const json = CM.serializeCanvas(c);
        const out = assertD1Shape(json);
        expect(Object.keys(out.edges[0])).toEqual(['id', 'from', 'to']);
        expect(Object.keys(out.edges[2])).toEqual(['id', 'from', 'to', 'label', 'toEnd']);
        expect(CM.serializeCanvas(CM.parseCanvas(json).canvas)).toBe(json);

        // 変える: 既定と同じ値・知らない値・null は欄を消す（= 既定）
        CM.updateEdge(c, 'e1', { fromEnd: 'arrow', toEnd: 'none' });
        expect(CM.findEdge(c, 'e1')).toEqual({ id: 'e1', from: 'a', to: 'b', fromEnd: 'arrow', toEnd: 'none' });
        CM.updateEdge(c, 'e1', { fromEnd: 'none', toEnd: 'bogus' });
        expect(CM.findEdge(c, 'e1')).toEqual({ id: 'e1', from: 'a', to: 'b' });
        CM.updateEdge(c, 'e2', { fromEnd: null, label: 'x' });
        expect(CM.findEdge(c, 'e2')).toEqual({ id: 'e2', from: 'a', to: 'b', label: 'x' });
        expect(CM.createEdge('a', 'b', { id: 'x', fromEnd: 'arrow', toEnd: 'arrow' })).toEqual({ id: 'x', from: 'a', to: 'b', fromEnd: 'arrow' });
        expect(CM.addEdge(c, 'b', 'a', { toEnd: 'none' })).toMatchObject({ from: 'b', to: 'a', toEnd: 'none' });

        // 向きを反対に: from / to を入れ替え、fromEnd / toEnd は「始点の側・終点の側」のまま（矢じりが反対の item へ移る）
        CM.updateEdge(c, 'e2', { fromEnd: 'arrow', toEnd: 'none' });
        expect(CM.reverseEdges(c, ['e3', 'e2', 'nope'])).toBe(2);
        expect(CM.findEdge(c, 'e3')).toEqual({ id: 'e3', from: 'a', to: 'b', label: 'L', toEnd: 'none' });
        expect(CM.findEdge(c, 'e2')).toEqual({ id: 'e2', from: 'b', to: 'a', label: 'x', fromEnd: 'arrow', toEnd: 'none' });

        // コピー貼り付けでも残る
        const frag = CM.extractFragment(c, ['a', 'b']);
        const n0 = c.edges.length;
        CM.pasteFragment(c, frag, 10, 10);
        expect(c.edges.slice(n0).map((e: any) => CM.edgeEnds(e))).toEqual(frag.edges.map((e: any) => CM.edgeEnds(e)));
        expect(c.edges.slice(n0).map((e: any) => [e.fromEnd, e.toEnd])).toEqual(frag.edges.map((e: any) => [e.fromEnd, e.toEnd]));
        // version は上げない（任意の欄なので古い形のファイルもそのまま読める — ADR-0016）
        expect(CM.CURRENT_VERSION).toBe(1);
        expect(JSON.parse(CM.serializeCanvas(c)).version).toBe(1);
    });

    test('AC-1: 重なり順: 選んだ item がもう一番手前 / 奥か（isFrontmost / isBackmost — bringToFront / sendToBack で何も変わらないか）', () => {
        const c = CM.createCanvas();
        const [a, b, d] = ['a', 'b', 'd'].map((id) => CM.addItem(c, 'sticky', { id }));
        const order = () => c.items.map((i: any) => i.id);
        expect(order()).toEqual(['a', 'b', 'd']);
        expect(CM.isFrontmost(c, [d.id])).toBe(true);
        expect(CM.isFrontmost(c, [b.id, d.id])).toBe(true);
        expect(CM.isFrontmost(c, [a.id, d.id])).toBe(false);
        expect(CM.isFrontmost(c, [a.id])).toBe(false);
        expect(CM.isBackmost(c, [a.id])).toBe(true);
        expect(CM.isBackmost(c, [a.id, b.id])).toBe(true);
        expect(CM.isBackmost(c, [b.id])).toBe(false);
        // 無い id は数えない・空は「何も変わらない」
        expect(CM.isFrontmost(c, [d.id, 'nope'])).toBe(true);
        expect(CM.isBackmost(c, [])).toBe(true);
        // 判定どおり: false のときだけ並びが変わる
        for (const ids of [[a.id], [b.id], [d.id], [a.id, d.id], [b.id, d.id]]) {
            const before = order().join();
            const atFront = CM.isFrontmost(c, ids);
            CM.bringToFront(c, ids);
            expect(order().join() === before).toBe(atFront);
            const before2 = order().join();
            const atBack = CM.isBackmost(c, ids);
            CM.sendToBack(c, ids);
            expect(order().join() === before2).toBe(atBack);
        }
    });
});
