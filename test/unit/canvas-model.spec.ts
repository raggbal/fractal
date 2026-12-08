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
        // version 2 は round2 D2、3 は spec 20261207-1140-canvas-lines D1（点の端の線）で知っている version になった — この版より新しい 4 で確かめる
        const future = JSON.stringify({ version: 4, id: 'x', title: '', items: [{ id: 'a', type: 'sticky', x: 0, y: 0, w: 1, h: 1 }], edges: [] });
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
                { id: 'b', x: 0, y: 0, w: 1, h: 1 },  // type の無いものは item ではない（知らない種類は残す — round2 D2 は R2-AC-1）
                { id: 'c1', type: 'shape', x: 'NaN', y: 3, shape: 'ellipse' },
            ],
            edges: [
                { id: 'e1', from: 'a', to: 'c1' },
                { id: 'e2', from: 'a', to: 'b' },     // b は type が無くて落ちる → edge も落ちる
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
                // 知らない値（fromEnd: 'circle' など）は spec 20261207-1140-canvas-lines D1（2026-12-07 改め）で「既定に直して捨てる」から
                // 「残して既定で描く（version 3）」に変わった — test/unit/canvas-model.spec.ts の LN-AC-1 で確かめる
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
            { id: 'e5', from: 'a', to: 'b' },
        ]);
        expect(c.edges.map((e: any) => CM.edgeEnds(e))).toEqual([
            { fromEnd: 'none', toEnd: 'arrow' },
            { fromEnd: 'arrow', toEnd: 'arrow' },
            { fromEnd: 'none', toEnd: 'none' },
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
        // version は上げない（任意の欄なので古い形のファイルもそのまま読める — ADR-0016。round2 D2 でも端の欄は version 1 のまま）
        expect(CM.BASE_VERSION).toBe(1);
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

// spec 20261207-0011-canvas-round2 D1 / D2 / D4（線の種類・太さの欄）/ ADR-0016（2026-12-07 の追記）
test.describe('canvas-model round2', () => {
    const versionOf = (c: any) => JSON.parse(CM.serializeCanvas(c)).version;

    test('R2-AC-1: file の item・線の style / width を使うと version 2 で書かれ、使わなければ version 1 のまま。一度 2 になったら使うのをやめても 2', () => {
        // 3 = spec 20261207-1140-canvas-lines D1（点の端の線・rc.9 が既定に直す知らない値）— 3 の決まりは LN-AC-1
        expect(CM.CURRENT_VERSION).toBe(3);
        expect(CM.BASE_VERSION).toBe(1);
        // 使わない: 今までの種類・欄（端の矢じり・色・ラベル・既定と同じ線）だけなら version 1
        const c = CM.createCanvas({ id: 'c', title: 't' });
        const a = CM.addItem(c, 'sticky', { x: 0, y: 0, text: 'A' });
        const b = CM.addItem(c, 'shape', { x: 300, y: 0 });
        const e = CM.addEdge(c, a.id, b.id, { label: 'L', fromEnd: 'arrow', style: 'solid', width: 'normal' });
        expect(e).toEqual({ id: e.id, from: a.id, to: b.id, label: 'L', fromEnd: 'arrow' });   // 既定と同じ線は書かない
        CM.updateEdge(c, e.id, { style: 'wavy', width: 7 });                                     // 知らない値 = 既定（書かない）
        expect(CM.findEdge(c, e.id)).not.toHaveProperty('style');
        expect(versionOf(c)).toBe(1);
        expect(c.version).toBe(1);

        // file の item（D1）: { src, name, size }。name が無ければ src の最後の段、size が数でなければ書かない
        const f = CM.addItem(c, 'file', { x: 0, y: 200, src: 'files/報告書.pdf', name: '報告書.pdf', size: 12345 });
        expect(f).toMatchObject({ type: 'file', src: 'files/報告書.pdf', name: '報告書.pdf', size: 12345, w: CM.DEFAULTS.file.w, h: CM.DEFAULTS.file.h });
        expect(CM.createItem('file', { src: 'files/a b.zip', size: 'big' })).toMatchObject({ name: 'a b.zip' });
        expect(CM.createItem('file', { src: 'files/a.zip', size: -1 })).not.toHaveProperty('size');
        expect(c.version).toBe(2);
        const v2 = JSON.parse(CM.serializeCanvas(c));
        expect(v2.version).toBe(2);
        expect(Object.keys(v2.items[2])).toEqual(['id', 'type', 'x', 'y', 'w', 'h', 'src', 'name', 'size']);
        // 使うのをやめても 2 のまま（下げない — 古い版でまた開けるように戻す必要はない）
        CM.removeItems(c, [f.id]);
        expect(versionOf(c)).toBe(2);
        const reread = CM.parseCanvas(CM.serializeCanvas(c));
        expect(reread).toMatchObject({ ok: true, readOnly: false });
        expect(reread.canvas.version).toBe(2);
        expect(versionOf(reread.canvas)).toBe(2);

        // 線の種類・太さ（D4）: 既定でない値を使えば 2。読み書きで残る
        const d = CM.createCanvas({ id: 'd' });
        const p = CM.addItem(d, 'sticky', {});
        const q = CM.addItem(d, 'sticky', { x: 300 });
        const de = CM.addEdge(d, p.id, q.id);
        expect(versionOf(d)).toBe(1);
        CM.updateEdge(d, de.id, { style: 'dashed', width: 'thick' });
        expect(CM.findEdge(d, de.id)).toMatchObject({ style: 'dashed', width: 'thick' });
        expect(CM.edgeStroke(CM.findEdge(d, de.id))).toEqual({ style: 'dashed', width: 'thick' });
        expect(CM.edgeStroke({})).toEqual({ style: 'solid', width: 'normal' });
        expect(versionOf(d)).toBe(2);
        CM.updateEdge(d, de.id, { style: 'solid', width: null });   // 既定へ戻しても version は 2 のまま
        expect(CM.findEdge(d, de.id)).toEqual({ id: de.id, from: p.id, to: q.id });
        expect(versionOf(d)).toBe(2);
        const g = CM.createCanvas();
        CM.addEdge(g, CM.addItem(g, 'text', {}).id, CM.addItem(g, 'text', { x: 300 }).id, { width: 'thin' });
        expect(g.version).toBe(2);

        // 貼り付け・読み込みでも同じ: file の item・点線の矢印を貼った / 持つ version 1 の中身は 2 で書く
        const h = CM.createCanvas({ id: 'h' });
        CM.pasteFragment(h, { items: [{ id: 'x', type: 'file', x: 0, y: 0, w: 240, h: 64, src: 'files/x.pdf', name: 'x.pdf', size: 1 }], edges: [] }, 0, 0);
        expect(versionOf(h)).toBe(2);
        const k = CM.createCanvas({ id: 'k' });
        const k1 = CM.addItem(k, 'sticky', {}), k2 = CM.addItem(k, 'sticky', { x: 300 });
        CM.pasteFragment(k, CM.extractFragment(d, [p.id, q.id]), 0, 0);   // d の矢印は既定に戻した — 1 のまま
        expect(versionOf(k)).toBe(1);
        CM.updateEdge(d, de.id, { style: 'dotted' });
        CM.pasteFragment(k, CM.extractFragment(d, [p.id, q.id]), 10, 10);
        expect(versionOf(k)).toBe(2);
        expect(k.edges[k.edges.length - 1]).toMatchObject({ style: 'dotted' });
        expect([k1.id, k2.id].every((id) => CM.findItem(k, id))).toBe(true);
        const oldWithFile = CM.parseCanvas(JSON.stringify({ version: 1, id: 'o', items: [{ id: 'f', type: 'file', x: 0, y: 0, src: 'files/a.txt' }], edges: [] }));
        expect(oldWithFile.canvas.version).toBe(2);
        expect(oldWithFile.canvas.items[0]).toMatchObject({ type: 'file', src: 'files/a.txt', name: 'a.txt' });
        // version 2 の中身（新しい種類・欄なし）は 2 のまま書く（下げない）
        expect(versionOf(CM.parseCanvas(JSON.stringify({ version: 2, id: 'v', items: [], edges: [] })).canvas)).toBe(2);
        // 読み取り専用はこの版より新しい version（4 以上 — 3 は spec 20261207-1140-canvas-lines D1 で知っている version）だけ
        expect(CM.parseCanvas(JSON.stringify({ version: 2, items: [], edges: [] }))).toMatchObject({ ok: true, readOnly: false });
        expect(CM.parseCanvas(JSON.stringify({ version: 3, items: [], edges: [] }))).toMatchObject({ ok: true, readOnly: false });
        expect(CM.parseCanvas(JSON.stringify({ version: 4, items: [], edges: [] }))).toMatchObject({ ok: true, readOnly: true, error: 'unknown-version' });
        expect(CM.isWritable({ version: 2, items: [], edges: [] })).toBe(true);
        expect(CM.isWritable({ version: 3, items: [], edges: [] })).toBe(true);
        expect(CM.isWritable({ version: 4, items: [], edges: [] })).toBe(false);
        expect(CM.isWritable({ version: 1.5, items: [], edges: [] })).toBe(false);
    });

    test('R2-AC-1: この版が知らない item の種類・欄は読み・書き出し・コピー貼り付けで残る（知らない item は動かす・消すだけ・指す矢印も残る）。version は変えない', () => {
        const raw = {
            version: 1, id: 'c', title: 'ボード', viewHint: { zoom: 2 },
            items: [
                { id: 'a', type: 'sticky', x: 0, y: 0, w: 100, h: 100, text: 'A', fontSize: 18 },
                { id: 'u', type: 'hologram', x: 400, y: 10, w: 120, h: 90, media: { src: 'images/h.webp', loop: true }, text: '未来の文字' },
                { id: 'v', type: 'pen', points: [[0, 0], [5, 5]] },   // 位置・大きさの無い知らない種類 → 描く枠のために既定
                { id: 'z', x: 0, y: 0 },                                // 種類の無いものは item ではない（捨てる）
            ],
            edges: [
                { id: 'e1', from: 'a', to: 'u', label: 'へ', curve: 0.3 },
                { id: 'e2', from: 'u', to: 'v' },
                { id: 'e3', from: 'a', to: 'z' },                       // 捨てた item を指す矢印は落ちる
            ],
        };
        const r = CM.parseCanvas(JSON.stringify(raw));
        expect(r).toMatchObject({ ok: true, readOnly: false });
        const c = r.canvas;
        expect(c.version).toBe(1);   // 知らない item・欄は version を変えない
        expect(c.items.map((it: any) => it.id)).toEqual(['a', 'u', 'v']);
        expect(c.items[0]).toMatchObject({ type: 'sticky', text: 'A', fontSize: 18 });
        expect(c.items[1]).toEqual({ id: 'u', type: 'hologram', x: 400, y: 10, w: 120, h: 90, media: { src: 'images/h.webp', loop: true }, text: '未来の文字' });
        expect(c.items[2]).toMatchObject({ id: 'v', type: 'pen', points: [[0, 0], [5, 5]], x: 0, y: 0, w: 160, h: 100 });
        expect(c.edges.map((e: any) => e.id)).toEqual(['e1', 'e2']);
        expect(c.edges[0]).toEqual({ id: 'e1', from: 'a', to: 'u', label: 'へ', curve: 0.3 });
        expect(CM.isKnownItemType('hologram')).toBe(false);
        expect(CM.isKnownItemType('file')).toBe(true);

        // 書き出し: 知っている欄はいつもの順、その後ろに知らない欄。読み直して書いても同じ文字列
        const json = CM.serializeCanvas(c);
        const out = JSON.parse(json);
        expect(out.version).toBe(1);
        expect(out.viewHint).toEqual({ zoom: 2 });
        expect(Object.keys(out.items[0])).toEqual(['id', 'type', 'x', 'y', 'w', 'h', 'text', 'color', 'fontSize']);
        expect(out.items[1].media).toEqual({ src: 'images/h.webp', loop: true });
        expect(out.edges[0].curve).toBe(0.3);
        expect(CM.serializeCanvas(CM.parseCanvas(json).canvas)).toBe(json);

        // 知らない種類の item は中身を変えない（文字・大きさ・色は変えず、位置だけ動く）
        CM.updateItem(c, 'u', { text: '書き換え', w: 999, color: 'red', x: 410 });
        expect(CM.findItem(c, 'u')).toMatchObject({ text: '未来の文字', w: 120, x: 410 });
        expect(CM.findItem(c, 'u')).not.toHaveProperty('color');
        CM.moveItems(c, ['u'], 5, 5);
        expect(CM.findItem(c, 'u')).toMatchObject({ x: 415, y: 15 });
        expect(() => CM.addItem(c, 'hologram', {})).toThrow();   // 作るのは知っている種類だけ

        // コピー貼り付け: 知らない種類・欄もそのまま（id は振り直し・位置はずらす・矢印は付け替え）
        const frag = CM.extractFragment(c, ['a', 'u']);
        const pasted = CM.pasteFragment(c, frag, 20, 20);
        expect(pasted.length).toBe(2);
        const pu = CM.findItem(c, pasted[1]);
        expect(pu).toMatchObject({ type: 'hologram', x: 435, y: 35, media: { src: 'images/h.webp', loop: true } });
        expect(pu.id).not.toBe('u');
        expect(CM.findItem(c, pasted[0])).toMatchObject({ type: 'sticky', fontSize: 18 });
        const pe = c.edges[c.edges.length - 1];
        expect(pe).toMatchObject({ from: pasted[0], to: pasted[1], label: 'へ', curve: 0.3 });
        // 別のキャンバスへ貼っても残る
        const other = CM.createCanvas();
        CM.pasteFragment(other, frag, 0, 0);
        expect(JSON.parse(CM.serializeCanvas(other)).items.map((it: any) => it.type)).toEqual(['sticky', 'hologram']);

        // 知らない item を消すと指していた矢印も消える
        expect(CM.removeItems(c, ['u']).sort()).toEqual(['e1', 'e2']);
        // version 2 の中身の知らない item も残す（2 のまま）
        const r2 = CM.parseCanvas(JSON.stringify({ version: 2, id: 'w', items: [{ id: 'h', type: 'hologram', x: 1, y: 2, w: 3, h: 4 }], edges: [] }));
        expect(r2.canvas.items[0]).toEqual({ id: 'h', type: 'hologram', x: 1, y: 2, w: 3, h: 4 });
        expect(JSON.parse(CM.serializeCanvas(r2.canvas)).version).toBe(2);
    });

    test('R2-AC-1: ファイルのカードの src — 一覧（listFileSrcs）・書き換え（rewriteFileSrcs）・開いてよい形（isSafeFileSrc）。読めない中身でも拾い、検索の文字は変わらない', () => {
        const c = CM.createCanvas({ title: '資料' });
        CM.addItem(c, 'image', { src: 'images/a.png' });
        CM.addItem(c, 'file', { src: 'files/報告書.pdf', name: '報告書.pdf', size: 10 });
        CM.addItem(c, 'file', { src: 'files/data.xlsx', name: 'data.xlsx', size: 20 });
        CM.addItem(c, 'file', { src: 'files/報告書.pdf', name: '報告書（写し）.pdf', size: 10 });   // 同じ実体を 2 枚
        CM.addItem(c, 'sticky', { text: 'メモ' });
        expect(CM.listFileSrcs(c)).toEqual(['files/報告書.pdf', 'files/data.xlsx']);
        expect(CM.listImageSrcs(c)).toEqual(['images/a.png']);   // 画像の一覧に file は入らない
        expect(CM.rewriteFileSrcs(c, { 'files/報告書.pdf': 'files/報告書-1.pdf' })).toBe(2);
        expect(c.items.filter((it: any) => it.type === 'file').map((it: any) => [it.src, it.name])).toEqual([
            ['files/報告書-1.pdf', '報告書.pdf'], ['files/data.xlsx', 'data.xlsx'], ['files/報告書-1.pdf', '報告書（写し）.pdf'],
        ]);
        expect(CM.rewriteImageSrcs(c, { 'files/data.xlsx': 'x' })).toBe(0);   // 画像の書き換えは file に触らない
        // 検索の文字はファイル名を含まない（今までどおり — タイトル・付箋などの文字だけ）
        expect(CM.extractSearchText(c)).toBe('資料\nメモ');

        // 開く・運ぶ・数えるのは canvas からの相対パスで `..`・絶対パス・スキーム・空の段・制御文字の無いものだけ
        for (const ok of ['files/a.pdf', 'files/報告書 (1).pdf', 'files/sub/a.txt', '_notes_md/files/a.pdf']) { expect(CM.isSafeFileSrc(ok), ok).toBe(true); }
        for (const ng of ['', 'files/../outline.note', '../secret.pdf', 'files/..', '/etc/passwd', '\\\\server\\share\\a.pdf', 'C:\\a.pdf', 'C:/a.pdf',
            'file:///etc/passwd', 'https://example.com/a.pdf', 'files//a.pdf', 'files/a\u0000.pdf', null, 3]) {
            expect(CM.isSafeFileSrc(ng), String(ng)).toBe(false);
        }
        // 読めない canvas・新しい version の中身でも、ファイルのカードの src を拾う（消しすぎない側 — round2 D10）
        const broken = '{"version":1,"items":[{"id":"f","type":"file","src":"files/keep.pdf","name":"keep.pdf"},';
        expect(CM.listImageSrcsLoose(broken)).toEqual(['files/keep.pdf']);
    });

    test('R2-AC-1: 知っている種類の item でも、その種類では使わない欄（画像の text・name・size / リンクの text・shape / 付箋の link・src / フレームの shape）は読み書き・コピー貼り付けで残り、updateItem でも変えない', () => {
        const raw = {
            version: 2, id: 'c', title: '',
            items: [
                { id: 'i', type: 'image', x: 0, y: 0, w: 240, h: 180, src: 'images/a.png', text: 'キャプション', name: 'a.png', size: 3 },
                { id: 'l', type: 'link', x: 300, y: 0, w: 260, h: 104, link: 'fractal://note/n/md/m', text: 'リンクの文字', shape: 'ellipse' },
                { id: 's', type: 'sticky', x: 0, y: 300, w: 160, h: 120, text: 'A', color: 'yellow', link: 'fractal://note/n/md/m', src: 'images/bg.png' },
                { id: 'f', type: 'frame', x: 0, y: 500, w: 480, h: 320, text: 'F', shape: 'diamond' },
                { id: 'x', type: 'file', x: 600, y: 0, w: 240, h: 64, src: 'files/a.pdf', name: 'a.pdf', size: 1, text: 'メモ', link: 'fractal://note/n/md/m' },
            ],
            edges: [],
        };
        const c = CM.parseCanvas(JSON.stringify(raw)).canvas;
        expect(c.items).toEqual(raw.items);
        const json = CM.serializeCanvas(c);
        expect(JSON.parse(json).items).toEqual(raw.items);
        expect(CM.serializeCanvas(CM.parseCanvas(json).canvas)).toBe(json);   // 読み直して書いても同じ文字列
        // コピー貼り付け（別のキャンバス・同じキャンバス）でも残る（id・位置だけ変わる）
        const other = CM.createCanvas({ id: 'o' });
        const ids = CM.pasteFragment(other, CM.extractFragment(c, raw.items.map((it) => it.id)), 10, 20);
        expect(ids.map((id: string) => {
            const { id: _id, x, y, ...rest } = CM.findItem(other, id);
            return { ...rest, x: x - 10, y: y - 20 };
        })).toEqual(raw.items.map(({ id: _id, ...rest }) => rest));
        CM.pasteFragment(c, CM.extractFragment(c, ['i']), 5, 5);
        expect(c.items[c.items.length - 1]).toMatchObject({ type: 'image', text: 'キャプション', name: 'a.png', size: 3 });
        // その種類が持たない欄は updateItem でも変えない（知っている欄は今までどおり変わる）
        CM.updateItem(c, 'i', { text: '書き換え', name: 'b.png', color: 'red' });
        expect(CM.findItem(c, 'i')).toMatchObject({ text: 'キャプション', name: 'a.png', color: 'red' });
        CM.updateItem(c, 's', { text: 'B', link: 'fractal://x', src: 'images/c.png' });
        expect(CM.findItem(c, 's')).toMatchObject({ text: 'B', link: 'fractal://note/n/md/m', src: 'images/bg.png' });
        // 知っている欄で既定の値を持つもの（付箋の color）は今までどおり既定で埋める
        expect(CM.parseCanvas(JSON.stringify({ version: 1, items: [{ id: 'k', type: 'sticky', x: 0, y: 0 }], edges: [] })).canvas.items[0]).toMatchObject({ color: 'yellow', text: '' });
    });

    test('R2-AC-1: この版が知らない部分（知らない種類の item・知っている種類 / 矢印 / canvas の知らない欄）が指す src を拾う（listUnknownSrcsLoose — 知っている画像・ファイルのカードの src は入れない）', () => {
        const c = CM.parseCanvas(JSON.stringify({
            version: 2, id: 'c', background: { src: 'images/bg2.png' },
            items: [
                { id: 'a', type: 'image', x: 0, y: 0, src: 'images/a.png' },
                { id: 'f', type: 'file', x: 0, y: 0, src: 'files/a.pdf', name: 'a.pdf' },
                { id: 'v', type: 'video', x: 0, y: 0, w: 10, h: 10, src: 'files/clip.mp4' },
                { id: 'h', type: 'hologram', x: 0, y: 0, media: { src: 'images/h.webp', poster: { src: 'images/p.png' } } },
                { id: 's', type: 'sticky', x: 0, y: 0, text: 'A', src: 'images/bg.png' },
            ],
            edges: [{ id: 'e', from: 'a', to: 's', marker: { src: 'images/m.svg' } }],
        })).canvas;
        expect(CM.listUnknownSrcsLoose(c).sort()).toEqual(['files/clip.mp4', 'images/bg.png', 'images/bg2.png', 'images/h.webp', 'images/m.svg', 'images/p.png']);
        expect(CM.listUnknownSrcsLoose(CM.parseCanvas(CM.serializeCanvas(c)).canvas).sort()).toEqual(CM.listUnknownSrcsLoose(c).sort());
        // 知っているものだけの canvas は空
        const k = CM.createCanvas();
        CM.addItem(k, 'image', { src: 'images/a.png' });
        CM.addItem(k, 'file', { src: 'files/a.pdf' });
        expect(CM.listUnknownSrcsLoose(k)).toEqual([]);
        expect(CM.listUnknownSrcsLoose(null)).toEqual([]);
    });
});

// spec 20261207-1140-canvas-lines D1 / D2 / D6 / D7 / D8（線の端 = item + 付く位置 か 点・線の形・version 2 / 3・知らない値を残す）
test.describe('canvas-model lines', () => {
    const versionOf = (c: any) => JSON.parse(CM.serializeCanvas(c)).version;
    const box = (id: string, x: number, y: number, w = 100, h = 100) => ({ id, type: 'shape', x, y, w, h, text: '', color: 'blue', shape: 'rect' });

    test('LN-AC-1: 今の from / to の canvas はそのまま読めて同じ文字列で書き出す（version 1 のまま）。付く位置・route を使うと 2、点の端を使うと 3。付く位置は 0〜1 に丸めて中心は書かない', () => {
        // 今の形（from / to だけ）: 読んで書いても同じ文字列・version 1
        const old = {
            version: 1, id: 'c', title: '',
            items: [box('a', 0, 0), box('b', 300, 0)],
            edges: [{ id: 'e1', from: 'a', to: 'b', label: 'L' }, { id: 'e2', from: 'b', to: 'a', toEnd: 'none' }],
        };
        const text = JSON.stringify(old, null, 2) + '\n';
        const r = CM.parseCanvas(text);
        expect(r).toMatchObject({ ok: true, readOnly: false });
        expect(CM.serializeCanvas(r.canvas)).toBe(text);
        expect(r.canvas.version).toBe(1);

        // 付く位置（D1）: { x, y } は箱の中の割合。0〜1 に丸め、中心（0.5, 0.5 — 欄が無いのと同じ描き方）は書かない → version 3（rc.9 では読み取り専用 — D1 2026-12-07 改め）。
        // item = 持ち主の item（D1 2026-12-07 追記 — rc.9 の向きの反対を読み直しで直す。渡した item は今の端に書き直す）
        const c = CM.createCanvas({ id: 'c' });
        CM.addItem(c, 'shape', { id: 'a', x: 0, y: 0, w: 100, h: 100 });
        CM.addItem(c, 'shape', { id: 'b', x: 300, y: 0, w: 100, h: 100 });
        const e = CM.addEdge(c, 'a', 'b', { fromAnchor: { x: 1.4, y: -0.2, item: 'zz' }, toAnchor: { x: 0.5, y: 0.5 } });
        expect(e).toEqual({ id: e.id, from: 'a', fromAnchor: { x: 1, y: 0, item: 'a' }, to: 'b' });
        expect(c.version).toBe(3);
        expect(versionOf(c)).toBe(3);
        // 書き出しのキーの順: 端ごと（from・付く位置・点 → to …）、その後ろに今までの欄
        expect(Object.keys(JSON.parse(CM.serializeCanvas(c)).edges[0])).toEqual(['id', 'from', 'fromAnchor', 'to']);

        // route（D6）: 'elbow' / 'curve' は 2・'straight'（既定）は書かない・知らない値は updateEdge では書かない
        const d = CM.createCanvas({ id: 'd' });
        CM.addItem(d, 'sticky', { id: 'a' });
        CM.addItem(d, 'sticky', { id: 'b', x: 300 });
        const de = CM.addEdge(d, 'a', 'b', { route: 'straight' });
        expect(de).toEqual({ id: de.id, from: 'a', to: 'b' });
        expect(versionOf(d)).toBe(1);
        CM.updateEdge(d, de.id, { route: 'zigzag' });
        expect(CM.findEdge(d, de.id)).not.toHaveProperty('route');
        expect(versionOf(d)).toBe(1);
        CM.updateEdge(d, de.id, { route: 'elbow' });
        expect(CM.findEdge(d, de.id).route).toBe('elbow');
        expect(CM.edgeRoute(CM.findEdge(d, de.id))).toBe('elbow');
        expect(versionOf(d)).toBe(2);
        CM.updateEdge(d, de.id, { route: 'straight' });   // 既定へ戻しても version は 2 のまま（下げない）
        expect(CM.findEdge(d, de.id)).toEqual({ id: de.id, from: 'a', to: 'b' });
        expect(versionOf(d)).toBe(2);
        expect(CM.EDGE_ROUTES).toEqual(['straight', 'elbow', 'curve']);

        // 点の端（片方でも）→ version 3（rc.9 の normalizeCanvas は端の item が無い線を捨てる — rc.9 では読み取り専用）
        const p = CM.createCanvas({ id: 'p' });
        CM.addItem(p, 'sticky', { id: 'a' });
        const dangling = CM.addEdge(p, 'a', null, { toPoint: { x: 400, y: '120' } });
        expect(dangling).toEqual({ id: dangling.id, from: 'a', toPoint: { x: 400, y: 120 } });
        expect(p.version).toBe(3);
        const free = CM.addEdge(p, null, '', { fromPoint: { x: 0, y: 300 }, toPoint: { x: 200, y: 300 }, label: '自由' });
        expect(free).toEqual({ id: free.id, fromPoint: { x: 0, y: 300 }, toPoint: { x: 200, y: 300 }, label: '自由' });
        expect(CM.edgeHasFreeEnd(free)).toBe(true);
        expect(CM.edgeHasFreeEnd(CM.addEdge(p, 'a', null, { toPoint: { x: 1, y: 1 } }))).toBe(true);
        // 点の無い点の端・無い item・自分へのループは作らない
        expect(CM.addEdge(p, 'a', null, {})).toBeNull();
        expect(CM.addEdge(p, null, 'a', { fromPoint: { x: 'x', y: 0 } })).toBeNull();
        expect(CM.addEdge(p, 'nope', null, { toPoint: { x: 0, y: 0 } })).toBeNull();
        expect(CM.addEdge(p, 'a', 'a', {})).toBeNull();
        // 点の端には付く位置を書かない
        expect(CM.addEdge(p, null, 'a', { fromPoint: { x: 9, y: 9 }, fromAnchor: { x: 0, y: 0 } })).not.toHaveProperty('fromAnchor');
        const out = JSON.parse(CM.serializeCanvas(p));
        expect(out.version).toBe(3);
        expect(Object.keys(out.edges[1])).toEqual(['id', 'fromPoint', 'toPoint', 'label']);

        // 読み込み: 点の端は残り（指す item が無くても点があれば点）、どちらも無い端・同じ item の両端は捨てる（今までどおり）。
        // 付く位置は 0〜1 に丸め、中心は書かず、点の端の付く位置・付く端の点は捨てる
        const raw = {
            version: 3, id: 'r', items: [box('a', 0, 0), box('b', 300, 0)],
            edges: [
                { id: 'k1', from: 'a', toPoint: { x: 500, y: 50 } },
                { id: 'k2', from: 'gone', fromPoint: { x: 10, y: 20 }, to: 'b', toAnchor: { x: 0.5, y: 0.5 } },
                { id: 'k3', from: 'a', to: 'gone' },
                { id: 'k4', fromPoint: { x: 1 }, to: 'b' },
                { id: 'k5', from: 'a', to: 'a' },
                { id: 'k6', from: 'a', fromAnchor: { x: 2, y: 0.25 }, fromPoint: { x: 1, y: 1 }, toPoint: { x: 3, y: 4 }, toAnchor: { x: 0, y: 0 } },
            ],
        };
        const rr = CM.parseCanvas(JSON.stringify(raw));
        expect(rr).toMatchObject({ ok: true, readOnly: false });
        expect(rr.canvas.edges).toEqual([
            { id: 'k1', from: 'a', toPoint: { x: 500, y: 50 } },
            { id: 'k2', fromPoint: { x: 10, y: 20 }, to: 'b' },
            { id: 'k6', from: 'a', fromAnchor: { x: 1, y: 0.25, item: 'a' }, toPoint: { x: 3, y: 4 } },
        ]);
        expect(rr.canvas.version).toBe(3);
        expect(CM.serializeCanvas(CM.parseCanvas(CM.serializeCanvas(rr.canvas)).canvas)).toBe(CM.serializeCanvas(rr.canvas));
        // 点の端を持たない version 3 の中身も 3 のまま（下げない）
        expect(versionOf(CM.parseCanvas(JSON.stringify({ version: 3, id: 'v', items: [], edges: [] })).canvas)).toBe(3);
    });

    test('LN-AC-1: item を消すと付いていた線は消え（今までどおり）、片方だけ付いていた線（もう片方が点）は消した側の端をその場の点にして残す（D8）', () => {
        const c = CM.parseCanvas(JSON.stringify({
            version: 3, id: 'c', items: [box('a', 0, 0), box('b', 300, 0), box('d', 0, 300)],
            edges: [
                { id: 'ab', from: 'a', to: 'b' },                                          // 両端とも item — a を消すと消える
                { id: 'ap', from: 'a', toPoint: { x: 50, y: 250 } },                       // a の中心から下へ — a の下の縁 (50, 100) が点に
                { id: 'pa', fromPoint: { x: 400, y: 50 }, to: 'a', toAnchor: { x: 1, y: 0.25 } },   // 付く位置 (100, 25) が点に
                { id: 'ae', from: 'a', to: 'b', route: 'elbow' },
                { id: 'dp', from: 'd', toPoint: { x: 500, y: 500 } },                      // 消さない item の線は変わらない
                { id: 'ad', from: 'a', to: 'd' },
            ],
        })).canvas;
        const removed = CM.removeItems(c, ['a']);
        expect(removed.sort()).toEqual(['ab', 'ad', 'ae']);
        expect(c.edges).toEqual([
            { id: 'ap', fromPoint: { x: 50, y: 100 }, toPoint: { x: 50, y: 250 } },
            { id: 'pa', fromPoint: { x: 400, y: 50 }, toPoint: { x: 100, y: 25 } },
            { id: 'dp', from: 'd', toPoint: { x: 500, y: 500 } },
        ]);
        // 両端とも消す item に付いた線は消える。点になった線は両端とも点（線ごと動かせる）
        const dpEnd = CM.edgeGeometries(c).dp;   // d の中心 (50, 350) から (500, 500) へ向かう線が d の右の縁と交わる点
        expect([dpEnd.x1, dpEnd.y1]).toEqual([100, 350 + 150 * (50 / 450)]);
        expect(CM.removeItems(c, ['b', 'd'])).toEqual([]);
        expect(c.edges.map((e: any) => e.id)).toEqual(['ap', 'pa', 'dp']);
        expect(c.edges[2]).toEqual({ id: 'dp', fromPoint: { x: dpEnd.x1, y: dpEnd.y1 }, toPoint: { x: 500, y: 500 } });
        expect(versionOf(c)).toBe(3);
        // 折れ線・曲線の端も、描いている端の位置が点になる（形を決める関数が同じ）
        const k = CM.parseCanvas(JSON.stringify({
            version: 3, id: 'k', items: [box('a', 0, 0)],
            edges: [{ id: 'el', from: 'a', toPoint: { x: 400, y: 300 }, route: 'elbow' }, { id: 'cu', from: 'a', toPoint: { x: 50, y: -300 }, route: 'curve' }],
        })).canvas;
        const g = CM.edgeGeometries(k);
        const ends = [[g.el.x1, g.el.y1], [g.cu.x1, g.cu.y1]];
        CM.removeItems(k, ['a']);
        expect(k.edges.map((e: any) => [e.fromPoint.x, e.fromPoint.y])).toEqual(ends);
        expect(ends).toEqual([[100, 50], [50, 0]]);   // 右の辺の真ん中・上の辺の真ん中
    });

    test('LN-AC-1: 線のコピー貼り付け（点の端もずらす・選んだ線の、取り出さない item に付いた端は点になる）・端の付け替え・線ごと動かす・向きの反対（付く位置・点も入れ替え）。自分へのループは作らない', () => {
        const c = CM.parseCanvas(JSON.stringify({
            version: 3, id: 'c', items: [box('a', 0, 0), box('b', 300, 0)],
            edges: [
                { id: 'ab', from: 'a', fromAnchor: { x: 1, y: 0.25 }, to: 'b', route: 'elbow', style: 'dashed' },
                { id: 'fr', fromPoint: { x: 0, y: 300 }, toPoint: { x: 200, y: 300 }, label: '自由', toEnd: 'none' },
                { id: 'ap', from: 'a', toPoint: { x: 50, y: 250 } },
            ],
        })).canvas;
        // 今までどおり: item だけを選ぶと、両端がその中の線だけ
        expect(CM.extractFragment(c, ['a', 'b']).edges.map((e: any) => e.id)).toEqual(['ab']);
        expect(CM.extractFragment(c, ['a']).edges).toEqual([]);
        // 選んだ線: 自由な線はそのまま、取り出さない item（b）に付いていた端はその場の点に
        const frag = CM.extractFragment(c, ['a'], ['fr', 'ab', 'ap']);
        const g = CM.edgeGeometries(c);
        expect(frag.edges).toEqual([
            { id: 'ab', from: 'a', fromAnchor: { x: 1, y: 0.25, item: 'a' }, toPoint: { x: g.ab.x2, y: g.ab.y2 }, route: 'elbow', style: 'dashed' },
            { id: 'fr', fromPoint: { x: 0, y: 300 }, toPoint: { x: 200, y: 300 }, label: '自由', toEnd: 'none' },
            { id: 'ap', from: 'a', toPoint: { x: 50, y: 250 } },
        ]);
        // 貼る: item の id は振り直し・付いた端は貼った item へ・点は item と同じだけずらす。out.edges に貼った線
        const out: any = {};
        const ids = CM.pasteFragment(c, frag, 20, 10, out);
        expect(ids).toHaveLength(1);
        expect(out.edges).toHaveLength(3);
        const pasted = out.edges.map((id: string) => CM.findEdge(c, id));
        // 付く位置の持ち主は貼った item に書き直す
        expect(pasted[0]).toMatchObject({ from: ids[0], fromAnchor: { x: 1, y: 0.25, item: ids[0] }, toPoint: { x: g.ab.x2 + 20, y: g.ab.y2 + 10 }, route: 'elbow', style: 'dashed' });
        expect(pasted[1]).toMatchObject({ fromPoint: { x: 20, y: 310 }, toPoint: { x: 220, y: 310 }, label: '自由', toEnd: 'none' });
        expect(pasted[2]).toMatchObject({ from: ids[0], toPoint: { x: 70, y: 260 } });
        // 線だけの断片も貼れる（別のキャンバスへ）。付いていた item が断片に無い端は、点があれば点・無ければその線は貼らない
        const other = CM.createCanvas({ id: 'o' });
        const o2: any = {};
        expect(CM.pasteFragment(other, { items: [], edges: [frag.edges[1], { id: 'x', from: 'missing', to: 'missing2' }, { id: 'y', from: 'missing', fromPoint: { x: 5, y: 5 }, toPoint: { x: 9, y: 9 } }] }, 0, 0, o2)).toEqual([]);
        expect(o2.edges).toHaveLength(2);
        expect(other.edges.map((e: any) => [e.fromPoint, e.toPoint])).toEqual([[{ x: 0, y: 300 }, { x: 200, y: 300 }], [{ x: 5, y: 5 }, { x: 9, y: 9 }]]);
        expect(versionOf(other)).toBe(3);

        // 端の付け替え（D5）: item へ（付く位置つき・中心は書かない）・点へ・もう片方と同じ item は付けない（null — 変えない）
        expect(CM.setEdgeEnd(c, 'fr', 'to', { item: 'b', anchor: { x: 0, y: 0.5 } })).toMatchObject({ fromPoint: { x: 0, y: 300 }, to: 'b', toAnchor: { x: 0, y: 0.5, item: 'b' } });
        expect(CM.findEdge(c, 'fr')).not.toHaveProperty('toPoint');
        expect(CM.setEdgeEnd(c, 'fr', 'to', { item: 'b', anchor: { x: 0.5, y: 0.5 } })).not.toHaveProperty('toAnchor');
        expect(CM.setEdgeEnd(c, 'fr', 'from', { item: 'b' })).toBeNull();                 // to も b — 自分へのループは作らない
        expect(CM.findEdge(c, 'fr')).toMatchObject({ fromPoint: { x: 0, y: 300 }, to: 'b' });
        expect(CM.setEdgeEnd(c, 'fr', 'from', { item: 'nope' })).toBeNull();
        expect(CM.setEdgeEnd(c, 'fr', 'from', { point: { x: 'a', y: 1 } })).toBeNull();
        expect(CM.setEdgeEnd(c, 'ab', 'to', { point: { x: 700, y: 80 } })).toEqual({ id: 'ab', from: 'a', fromAnchor: { x: 1, y: 0.25, item: 'a' }, toPoint: { x: 700, y: 80 }, route: 'elbow', style: 'dashed' });
        expect(CM.setEdgeEnd(c, 'ab', 'to', { item: 'b' })).toEqual({ id: 'ab', from: 'a', fromAnchor: { x: 1, y: 0.25, item: 'a' }, to: 'b', route: 'elbow', style: 'dashed' });

        // 線ごと動かす: 点の端だけが動き、付いた端は item に付いたまま
        CM.setEdgeEnd(c, 'fr', 'to', { point: { x: 200, y: 300 } });
        expect(CM.moveEdges(c, ['fr', 'ap', 'ab'], 5, -5)).toBe(3);
        expect(CM.findEdge(c, 'fr')).toMatchObject({ fromPoint: { x: 5, y: 295 }, toPoint: { x: 205, y: 295 } });
        expect(CM.findEdge(c, 'ap')).toMatchObject({ from: 'a', toPoint: { x: 55, y: 245 } });
        expect(CM.findEdge(c, 'ab')).toMatchObject({ from: 'a', to: 'b' });

        // 向きの反対: 付く位置・点も端と一緒に入れ替わる（矢じりの欄は始点・終点のまま。持ち主の item も付く位置と一緒）
        CM.reverseEdges(c, ['ab', 'ap']);
        expect(CM.findEdge(c, 'ab')).toEqual({ id: 'ab', from: 'b', to: 'a', toAnchor: { x: 1, y: 0.25, item: 'a' }, route: 'elbow', style: 'dashed' });
        expect(CM.findEdge(c, 'ap')).toEqual({ id: 'ap', fromPoint: { x: 55, y: 245 }, to: 'a' });
    });

    test('LN-AC-1: 知っている欄の知らない値（図形の shape・線の fromEnd / toEnd / style / width / route・形の違う付く位置）は読み・書き出し・コピー貼り付けで残り、描くときは既定。rc.9 が既定に直す値を持つ canvas は version 3', () => {
        const raw = {
            version: 1, id: 'c', title: '',
            // 知らない形（'heptagon' — この版の一覧に無い値。'hexagon' は spec 20261207-1142-canvas-shapes-uml で知っている形になった）
            items: [{ ...box('a', 0, 0), shape: 'heptagon' }, box('b', 300, 0)],
            edges: [
                { id: 'e1', from: 'a', to: 'b', fromEnd: 'circle', toEnd: 42, style: 'wavy', width: { px: 3 } },
                { id: 'e2', from: 'b', to: 'a', route: 'orthogonal-smart', fromAnchor: 'top' },
            ],
        };
        const c = CM.parseCanvas(JSON.stringify(raw)).canvas;
        expect(c.items[0].shape).toBe('heptagon');
        expect(c.edges).toEqual([
            { id: 'e1', from: 'a', to: 'b', fromEnd: 'circle', toEnd: 42, style: 'wavy', width: { px: 3 } },
            { id: 'e2', from: 'b', fromAnchor: 'top', to: 'a', route: 'orthogonal-smart' },
        ]);
        // 描くときは既定（矢じり = 終点だけ・実線・ふつう・直線・中心）
        expect(CM.edgeEnds(c.edges[0])).toEqual({ fromEnd: 'none', toEnd: 'arrow' });
        expect(CM.edgeStroke(c.edges[0])).toEqual({ style: 'solid', width: 'normal' });
        expect(CM.edgeRoute(c.edges[1])).toBe('straight');
        const g2 = CM.edgeGeometry(c, c.edges[1]);   // 知らない route・付く位置 = 直線・中心（中心どうしを結ぶ向きで縁を切る — 今までの形）
        expect(g2.kind).toBe('line');
        expect([g2.x1, g2.y1, g2.x2, g2.y2]).toEqual([300, 50, 100, 50]);
        // 同じ 2 つの間の束（中心どうしの直線 2 本）としてずらす — 知らない付く位置も中心と同じ
        const g = CM.edgeGeometries(c);
        expect([g.e1.kind, g.e2.kind]).toEqual(['quad', 'quad']);
        // rc.9 は shape・fromEnd / toEnd・style / width の知らない値を既定に直して捨てる → version 3（rc.9 では読み取り専用）
        expect(c.version).toBe(3);
        const json = CM.serializeCanvas(c);
        expect(JSON.parse(json).items[0].shape).toBe('heptagon');
        expect(JSON.parse(json).edges).toEqual(c.edges);
        expect(CM.serializeCanvas(CM.parseCanvas(json).canvas)).toBe(json);
        // route・付く位置の知らない値だけ（rc.9 は知らない欄として残す）なら上げない
        const r2 = CM.parseCanvas(JSON.stringify({ version: 1, id: 'r', items: [box('a', 0, 0), box('b', 300, 0)], edges: [{ id: 'e', from: 'a', to: 'b', route: 'spline', toAnchor: [0, 1] }] })).canvas;
        expect(r2.edges[0]).toEqual({ id: 'e', from: 'a', to: 'b', toAnchor: [0, 1], route: 'spline' });
        expect(versionOf(r2)).toBe(1);
        // 付く位置の知らない欄（新しい版が足した欄 — 例: offset）は、中心（0.5, 0.5）でも捨てない（中心でないものと同じ — 描くときは中心）。
        // x・y・item だけの中心は今までどおり書かない（欄が無いのと同じ描き方）
        const r3 = CM.parseCanvas(JSON.stringify({
            version: 2, id: 'r3', items: [box('a', 0, 0), box('b', 300, 0)],
            edges: [
                { id: 'e1', from: 'a', fromAnchor: { x: 0.5, y: 0.5, offset: 12 }, to: 'b', toAnchor: { x: 0.3, y: 0.5, offset: 12 } },
                { id: 'e2', from: 'a', fromAnchor: { x: 0.5, y: 0.5, item: 'a' }, to: 'b' },
            ],
        })).canvas;
        expect(r3.edges).toEqual([
            { id: 'e1', from: 'a', fromAnchor: { x: 0.5, y: 0.5, offset: 12, item: 'a' }, to: 'b', toAnchor: { x: 0.3, y: 0.5, offset: 12, item: 'b' } },
            { id: 'e2', from: 'a', to: 'b' },
        ]);
        expect(CM.serializeCanvas(CM.parseCanvas(CM.serializeCanvas(r3)).canvas)).toBe(CM.serializeCanvas(r3));
        const g3 = CM.edgeGeometry(r3, r3.edges[0]);   // 中心の付く位置 = 中心向き（縁で切る）
        expect([g3.x1, g3.y1]).toEqual([100, 50]);
        // コピー貼り付けでも残る
        const other = CM.createCanvas({ id: 'o' });
        CM.pasteFragment(other, CM.extractFragment(c, ['a', 'b']), 0, 0);
        expect(other.items[0].shape).toBe('heptagon');
        expect(other.edges.map((e: any) => [e.fromEnd, e.toEnd, e.style, e.width, e.route, e.fromAnchor])).toEqual([
            ['circle', 42, 'wavy', { px: 3 }, undefined, undefined], [undefined, undefined, undefined, undefined, 'orthogonal-smart', 'top'],
        ]);
        expect(versionOf(other)).toBe(3);
        // この版が書く値（作る・変える）は知っている値だけ（今までどおり）
        expect(CM.addItem(other, 'shape', { shape: 'heptagon' }).shape).toBe('rect');
        CM.updateEdge(other, other.edges[0].id, { style: 'dotted' });
        expect(other.edges[0].style).toBe('dotted');
        // 知らない値の中の src も「使っている」に数える（Clean Unused Files が消さない）
        const s = CM.parseCanvas(JSON.stringify({ version: 2, id: 's', items: [{ ...box('a', 0, 0), shape: { kind: 'icon', src: 'images/icon.svg' } }, box('b', 300, 0)], edges: [{ id: 'e', from: 'a', to: 'b', route: { kind: 'manual', marker: { src: 'images/m.svg' } } }] })).canvas;
        expect(CM.listUnknownSrcsLoose(s).sort()).toEqual(['images/icon.svg', 'images/m.svg']);
    });

    test('LN-AC-1: 線の形 — 付く位置は大きさを変えても同じ割合の場所・中心の近く（幅・高さの 20% 以内）は中心に吸い付く・折れ線は軸に沿って曲がる・曲線・束のずらしは付く位置が同じときだけ', () => {
        const c = CM.createCanvas({ id: 'c' });
        const a = CM.addItem(c, 'shape', { id: 'a', x: 0, y: 0, w: 100, h: 100 });
        const b = CM.addItem(c, 'shape', { id: 'b', x: 400, y: 200, w: 200, h: 100 });
        // anchorAt（D2）: 離した点の割合。中心から 20% 以内は中心（null）
        expect(CM.anchorAt(b, 590, 225)).toEqual({ x: 0.95, y: 0.25 });
        expect(CM.anchorAt(b, 540, 260)).toBeNull();      // (0.7, 0.6) — 中心に吸い付く
        expect(CM.anchorAt(b, 541, 250)).toEqual({ x: 0.705, y: 0.5 });
        expect(CM.anchorAt(b, 1000, -50)).toEqual({ x: 1, y: 0 });   // 箱の外は縁に丸める
        expect(CM.CENTER_SNAP).toBe(0.2);
        // 付く位置の端は、その点で終わる。大きさを変えても同じ割合の場所
        const e = CM.addEdge(c, 'a', 'b', { toAnchor: CM.anchorAt(b, 590, 225) });
        let g = CM.edgeGeometries(c)[e.id];
        expect([g.x2, g.y2]).toEqual([590, 225]);
        expect([g.x1, g.y1]).toEqual([100, 50 + 175 * (50 / 540)]);   // a は中心 → 付く位置の点 (590, 225) へ向かう線を a の縁で切る
        CM.updateItem(c, 'b', { x: 400, y: 200, w: 400, h: 300 });
        g = CM.edgeGeometries(c)[e.id];
        expect([g.x2, g.y2]).toEqual([400 + 0.95 * 400, 200 + 0.25 * 300]);
        // 折れ線: どの線分も横か縦（軸に沿う）・1〜2 回曲がる・端は付く位置 / 縁の真ん中
        CM.updateEdge(c, e.id, { route: 'elbow' });
        g = CM.edgeGeometries(c)[e.id];
        expect(g.kind).toBe('poly');
        for (let i = 0; i + 1 < g.pts.length; i++) {
            const p = g.pts[i], q = g.pts[i + 1];
            expect(p.x === q.x || p.y === q.y, JSON.stringify(g.pts)).toBe(true);
        }
        expect(g.pts.length - 2).toBeGreaterThanOrEqual(1);
        expect(g.pts.length - 2).toBeLessThanOrEqual(2);
        expect(g.pts[0]).toEqual({ x: 100, y: 50 });                     // a は中心 → b へ向かう辺（右）の真ん中から
        expect(g.pts[g.pts.length - 1]).toEqual({ x: 780, y: 275 });     // b の付く位置
        // 並んだ 2 つ: 曲がらない（まっすぐ）。斜め: Z の形（2 回）
        const z = CM.createCanvas({ id: 'z' });
        CM.addItem(z, 'sticky', { id: 'p', x: 0, y: 0, w: 100, h: 100 });
        CM.addItem(z, 'sticky', { id: 'q', x: 300, y: 0, w: 100, h: 100 });
        CM.addItem(z, 'sticky', { id: 'r', x: 300, y: 300, w: 100, h: 100 });
        const pq = CM.addEdge(z, 'p', 'q', { route: 'elbow' }), pr = CM.addEdge(z, 'p', 'r', { route: 'elbow' });
        const gz = CM.edgeGeometries(z);
        expect(gz[pq.id].pts).toEqual([{ x: 100, y: 50 }, { x: 300, y: 50 }]);
        expect(gz[pr.id].pts).toEqual([{ x: 100, y: 50 }, { x: 200, y: 50 }, { x: 200, y: 350 }, { x: 300, y: 350 }]);
        expect([gz[pr.id].mx, gz[pr.id].my]).toEqual([200, 200]);        // 長さの真ん中
        // 付く位置が反対の側でも、箱を通らずに回る（引き返さない）
        const back = CM.addEdge(z, 'p', 'q', { fromAnchor: { x: 0, y: 0.5 }, toAnchor: { x: 1, y: 0.5 }, route: 'elbow' });
        const gb = CM.edgeGeometries(z)[back.id];
        for (let i = 0; i + 1 < gb.pts.length; i++) { const p = gb.pts[i], q = gb.pts[i + 1]; expect(p.x === q.x || p.y === q.y).toBe(true); }
        const inside = (pt: any, it: any) => pt.x > it.x + 1 && pt.x < it.x + it.w - 1 && pt.y > it.y + 1 && pt.y < it.y + it.h - 1;
        for (const pt of CM.edgePathPoints(gb)) { expect(inside(pt, { x: 0, y: 0, w: 100, h: 100 }) || inside(pt, { x: 300, y: 0, w: 100, h: 100 })).toBe(false); }
        expect(gb.pts[0]).toEqual({ x: 0, y: 50 });
        expect(gb.pts[1].x).toBeLessThan(0);                             // 左へ出てから回る
        // 曲線: 3 次ベジェ。端は折れ線と同じ辺から、その向きへ制御点
        CM.updateEdge(z, pr.id, { route: 'curve' });
        const gc = CM.edgeGeometries(z)[pr.id];
        expect(gc.kind).toBe('cubic');
        expect([gc.x1, gc.y1, gc.x2, gc.y2]).toEqual([100, 50, 300, 350]);
        expect(gc.c1y).toBe(50);
        expect(gc.c1x).toBeGreaterThan(100);
        expect(gc.c2x).toBeLessThan(300);
        // 束のずらし（D7）: 同じ 2 つを同じ付く位置（両方とも中心も）で結ぶ線。付く位置が違う・点の端の線はずらさない
        const k = CM.createCanvas({ id: 'k' });
        CM.addItem(k, 'sticky', { id: 'p', x: 0, y: 0, w: 100, h: 100 });
        CM.addItem(k, 'sticky', { id: 'q', x: 400, y: 0, w: 100, h: 100 });
        const k1 = CM.addEdge(k, 'p', 'q'), k2 = CM.addEdge(k, 'q', 'p');
        const k3 = CM.addEdge(k, 'p', 'q', { fromAnchor: { x: 1, y: 0 } });
        const k4 = CM.addEdge(k, 'p', 'q', { fromAnchor: { x: 1, y: 0 } });
        const k6 = CM.addEdge(k, 'p', null, { toPoint: { x: 450, y: 50 } });
        const gk = CM.edgeGeometries(k);
        expect([k1, k2, k3, k4, k6].map((x: any) => gk[x.id].kind)).toEqual(['quad', 'quad', 'quad', 'quad', 'line']);
        expect(gk[k1.id].cy).toBeCloseTo(-gk[k2.id].cy + 100, 6);       // 反対側に膨らむ
        expect([gk[k3.id].x1, gk[k3.id].y1]).toEqual([100, 0]);          // 付く位置の端はその点（束でも）
        // 折れ線・曲線も束にしてずらす（D7 — 重なると下の線をクリックでも右クリックでも選べない）。A→B と B→A の折れ線は、id の小さい
        // item から求めた形を反対側へ 20 ずつ平行に（付く位置の無い端は辺に沿って）。直角のまま
        const w = CM.createCanvas({ id: 'w' });
        CM.addItem(w, 'shape', { id: 'A', x: 100, y: 100, w: 160, h: 100 });
        CM.addItem(w, 'shape', { id: 'B', x: 500, y: 400, w: 160, h: 100 });
        const w1 = CM.addEdge(w, 'A', 'B', { route: 'elbow' }), w2 = CM.addEdge(w, 'B', 'A', { route: 'elbow' });
        expect(CM.edgeGeometry(w, w1).pts).toEqual([{ x: 180, y: 200 }, { x: 180, y: 300 }, { x: 580, y: 300 }, { x: 580, y: 400 }]);   // 1 本なら今の形
        let gw = CM.edgeGeometries(w);
        expect(gw[w1.id].pts).toEqual([{ x: 200, y: 200 }, { x: 200, y: 280 }, { x: 600, y: 280 }, { x: 600, y: 400 }]);
        expect(gw[w2.id].pts).toEqual([{ x: 560, y: 400 }, { x: 560, y: 320 }, { x: 160, y: 320 }, { x: 160, y: 200 }]);
        expect([gw[w1.id].mx, gw[w1.id].my]).not.toEqual([gw[w2.id].mx, gw[w2.id].my]);   // ラベル・クリックの真ん中も別
        // 向きを入れ替えても同じ形（w1 を反対にすると、同じ向きの 2 本 — それぞれの所は変わらない）
        CM.reverseEdges(w, [w1.id]);
        gw = CM.edgeGeometries(w);
        expect(gw[w1.id].pts).toEqual([{ x: 600, y: 400 }, { x: 600, y: 280 }, { x: 200, y: 280 }, { x: 200, y: 200 }]);
        // 曲線: 同じ向きの 2 本も分かれる（真ん中が 40 離れる — 直線の束と同じ離れ）
        CM.updateEdge(w, w1.id, { route: 'curve' });
        CM.updateEdge(w, w2.id, { route: 'curve' });
        gw = CM.edgeGeometries(w);
        expect([gw[w1.id].kind, gw[w2.id].kind]).toEqual(['cubic', 'cubic']);
        expect(Math.hypot(gw[w1.id].mx - gw[w2.id].mx, gw[w1.id].my - gw[w2.id].my)).toBeCloseTo(40, 6);
        // 形の違う線も同じ束（並んだ 2 つの間の直線と曲がらない折れ線は同じ所を通る）
        const m = CM.createCanvas({ id: 'm' });
        CM.addItem(m, 'sticky', { id: 'p', x: 0, y: 0, w: 100, h: 100 });
        CM.addItem(m, 'sticky', { id: 'q', x: 300, y: 0, w: 100, h: 100 });
        const m1 = CM.addEdge(m, 'p', 'q'), m2 = CM.addEdge(m, 'q', 'p', { route: 'elbow' });
        const gm = CM.edgeGeometries(m);
        expect(gm[m1.id].kind).toBe('quad');
        expect(gm[m2.id].pts).toEqual([{ x: 300, y: 70 }, { x: 100, y: 70 }]);
        // 付く位置の端は束でもその点（端の近くで段を付けて平行な線へ）
        const n = CM.createCanvas({ id: 'n' });
        CM.addItem(n, 'sticky', { id: 'p', x: 0, y: 0, w: 100, h: 100 });
        CM.addItem(n, 'sticky', { id: 'q', x: 300, y: 0, w: 100, h: 100 });
        const n1 = CM.addEdge(n, 'p', 'q', { fromAnchor: { x: 1, y: 0 }, route: 'elbow' }), n2 = CM.addEdge(n, 'p', 'q', { fromAnchor: { x: 1, y: 0 }, route: 'elbow' });
        const gn = CM.edgeGeometries(n);
        expect(gn[n1.id].pts).toEqual([{ x: 100, y: 0 }, { x: 110, y: 0 }, { x: 110, y: -20 }, { x: 220, y: -20 }, { x: 220, y: 30 }, { x: 300, y: 30 }]);
        expect(gn[n2.id].pts).toEqual([{ x: 100, y: 0 }, { x: 110, y: 0 }, { x: 110, y: 20 }, { x: 180, y: 20 }, { x: 180, y: 70 }, { x: 300, y: 70 }]);
        // 1 本だけなら直線・doc.edges に無い線の写しも同じ形（edgeGeometry）
        expect(CM.edgeGeometry(k, { id: 'x', from: 'p', to: 'q' })).toMatchObject({ kind: 'line', x1: 100, y1: 50, x2: 400, y2: 50 });
        expect(CM.edgeGeometry(k, { id: 'x', from: 'p' })).toBeNull();
        // 外接矩形・範囲に収まる自由な線（範囲選択）— 両端とも item に付いた線は選ばない
        expect(CM.edgeBounds(gz[pq.id])).toEqual({ minX: 100, minY: 50, maxX: 300, maxY: 50 });
        const f1 = CM.addEdge(k, null, null, { fromPoint: { x: 0, y: 200 }, toPoint: { x: 100, y: 300 } });
        expect(CM.freeEdgesInRect(k, { x: -10, y: 190, w: 120, h: 120 })).toEqual([f1.id]);
        expect(CM.freeEdgesInRect(k, { x: -10, y: 190, w: 100, h: 120 })).toEqual([]);   // 全体が入らない
        expect(CM.freeEdgesInRect(k, { x: -10, y: -10, w: 1000, h: 400 }).sort()).toEqual([k6.id, f1.id].sort());
    });

    test('LN-AC-1: 2000 本の線（自由な線・付く位置・折れ線・曲線を混ぜる）でも形・消す・書き出し・範囲選択・貼り付けが 100ms 以内に返る（目安）', () => {
        const c = CM.createCanvas();
        for (let i = 0; i < 1000; i++) { CM.addItem(c, 'sticky', { x: (i % 40) * 200, y: Math.floor(i / 40) * 150, text: 'n' + i }); }
        for (let i = 0; i < 2000; i++) {
            const a = c.items[i % 1000].id, b = c.items[(i + 1) % 1000].id;
            if (i % 4 === 0) { CM.addEdge(c, a, b); }
            else if (i % 4 === 1) { CM.addEdge(c, a, b, { route: 'elbow', toAnchor: { x: 0, y: 0.3 } }); }
            else if (i % 4 === 2) { CM.addEdge(c, a, null, { toPoint: { x: i, y: -i }, route: 'curve' }); }
            else { CM.addEdge(c, null, null, { fromPoint: { x: i, y: 0 }, toPoint: { x: i, y: 500 } }); }
        }
        expect(c.edges.length).toBe(2000);
        const t0 = Date.now();
        const g = CM.edgeGeometries(c);
        CM.freeEdgesInRect(c, { x: 0, y: 0, w: 4000, h: 4000 }, g);
        CM.removeItems(c, c.items.slice(0, 100).map((i: any) => i.id));
        CM.moveEdges(c, c.edges.map((e: any) => e.id), 3, 3);
        CM.serializeCanvas(c);
        const frag = CM.extractFragment(c, c.items.slice(0, 50).map((i: any) => i.id), c.edges.slice(0, 200).map((e: any) => e.id));
        CM.pasteFragment(c, frag, 10, 10);
        expect(Date.now() - t0).toBeLessThan(100);
        expect(Object.keys(g).length).toBe(2000);
        // 不変条件: どの線も両端がある（付く端は在る item・点の端は点）
        const byId = new Set(c.items.map((i: any) => i.id));
        for (const e of c.edges) {
            for (const w of ['from', 'to']) { expect(e[w] ? byId.has(e[w]) : (e[w + 'Point'] && typeof e[w + 'Point'].x === 'number')).toBeTruthy(); }
        }
    });
});

// spec 20261207-1141-canvas-layers D1 / D2 / D3 / D6（layers [{ id, name, visible, locked }]・item / 線の layer・既定のレイヤー・
// 知らない id・消す・並べ替え・移す・重なり順・version 2）
test.describe('canvas-model layers', () => {
    const versionOf = (c: any) => JSON.parse(CM.serializeCanvas(c)).version;
    const box = (id: string, x: number, y: number, extra: Record<string, unknown> = {}) => ({ id, type: 'shape', x, y, w: 100, h: 100, text: '', color: 'blue', shape: 'rect', ...extra });
    const layer = (id: string, name: string, extra: Record<string, unknown> = {}) => ({ id, name, visible: true, locked: false, ...extra });
    const layerIds = (c: any) => c.items.map((it: any) => [it.id, it.layer === undefined ? '-' : it.layer]);

    test('LY-AC-1: layers と item・線の layer を読み書きでき（version 2・layers は edges の後ろ・1 枚の欄は id / name / visible / locked の順）、知らない layer id は一番奥の既定のレイヤー扱いで書き換えずに残る', () => {
        const raw = {
            version: 1, id: 'c', title: 'T',
            items: [box('a', 0, 0), box('b', 200, 0, { layer: 'L2' }), box('u', 400, 0, { layer: 'gone' }), box('n', 600, 0, { layer: 7 })],
            edges: [{ id: 'e1', from: 'a', to: 'b', layer: 'L2' }, { id: 'e2', from: 'b', to: 'u', layer: 'nope' }],
            layers: [layer('L1', '背景'), { locked: true, name: '前', visible: false, id: 'L2', color: 'red' }],
        };
        const r = CM.parseCanvas(JSON.stringify(raw));
        expect(r).toMatchObject({ ok: true, readOnly: false });
        const c = r.canvas;
        expect(c.version).toBe(2);
        // 1 枚の欄は決まった順に（知らない欄 color は後ろに残る）
        expect(c.layers).toEqual([layer('L1', '背景'), { id: 'L2', name: '前', visible: false, locked: true, color: 'red' }]);
        expect(Object.keys(c.layers[1])).toEqual(['id', 'name', 'visible', 'locked', 'color']);
        // 読む形: 並び = 奥から手前、visible === false = 非表示、locked === true = ロック
        const info = CM.layerInfo(c);
        expect(info.list.map((l: any) => [l.id, l.name, l.hidden, l.locked, l.implicit])).toEqual([['L1', '背景', false, false, false], ['L2', '前', true, true, false]]);
        // layer の無いもの・知らない id（文字でない値も）は一番奥（0）。知らない id は書き換えずに残る
        expect(c.items.map((it: any) => CM.layerIndexOf(info, it))).toEqual([0, 1, 0, 0]);
        expect(c.edges.map((e: any) => CM.layerIndexOf(info, e))).toEqual([1, 0]);
        const out = JSON.parse(CM.serializeCanvas(c));
        expect(Object.keys(out)).toEqual(['version', 'id', 'title', 'items', 'edges', 'layers']);
        expect(out.items.map((it: any) => it.layer)).toEqual([undefined, 'gone', 7, 'L2']);   // レイヤーの順に並べ直す（b は手前のレイヤー）
        expect(out.edges.map((e: any) => e.layer)).toEqual(['L2', 'nope']);
        // 書いたものを読んで書いても同じ文字列
        const text = CM.serializeCanvas(c);
        expect(CM.serializeCanvas(CM.parseCanvas(text).canvas)).toBe(text);

        // 整える: オブジェクトでない 1 枚は捨て、id の無い・前と同じ 1 枚は振り直す（名前・欄は残す）、visible / locked が無ければ既定を書く、
        // 知らない値は残す（描くときは既定 — 表示・ロックなし）。使える 1 枚が無ければ欄ごと消す（= 暗黙の既定のレイヤー）
        const messy = CM.parseCanvas(JSON.stringify({
            version: 2, id: 'm', items: [], edges: [],
            layers: ['x', null, { id: 'A', name: 'a' }, { id: 'A', name: 'dup' }, { name: 'noid', visible: 'maybe', locked: 'yes' }],
        })).canvas;
        expect(messy.layers.map((l: any) => l.name)).toEqual(['a', 'dup', 'noid']);
        expect(messy.layers[0]).toEqual({ id: 'A', name: 'a', visible: true, locked: false });
        expect(new Set(messy.layers.map((l: any) => l.id)).size).toBe(3);
        expect(messy.layers[2]).toMatchObject({ visible: 'maybe', locked: 'yes' });
        expect(CM.layerInfo(messy).list.map((l: any) => [l.hidden, l.locked])).toEqual([[false, false], [false, false], [false, false]]);
        expect(CM.parseCanvas(JSON.stringify({ version: 1, id: 'e', items: [], edges: [], layers: [] })).canvas).not.toHaveProperty('layers');
        // 配列でない layers は知らない値として残す（レイヤーは暗黙の 1 枚）
        const odd = CM.parseCanvas(JSON.stringify({ version: 1, id: 'o', items: [], edges: [], layers: { a: 1 } })).canvas;
        expect(odd.layers).toEqual({ a: 1 });
        expect(CM.layerInfo(odd).list).toEqual([{ id: '', name: '', hidden: false, locked: false, implicit: true }]);
        // layers が無い canvas はレイヤーを使わない今までの形のまま（version 1・欄を書かない）
        const plain = CM.createCanvas({ id: 'p' });
        CM.addItem(plain, 'sticky', { id: 's' });
        expect(CM.layerInfo(plain).list).toEqual([{ id: '', name: '', hidden: false, locked: false, implicit: true }]);
        expect(versionOf(plain)).toBe(1);
        expect(CM.serializeCanvas(plain)).not.toContain('layer');
    });

    test('LY-AC-1: レイヤーが 1 枚だけ（暗黙の既定のレイヤーも）なら消せない。消すと中身は 1 つ奥のレイヤーへ（一番奥なら 1 つ手前 — 新しい一番奥）、一番奥の中身は layer を持たない。知らない id のものは書き換えない', () => {
        // 暗黙の既定のレイヤー: layers が無い → 消せない
        const solo = CM.createCanvas({ id: 's' });
        expect(CM.removeLayer(solo, '')).toBeNull();
        // 足すと暗黙の既定のレイヤーが 1 枚になる（名前 = defaultName）。above のすぐ手前・無ければ一番手前
        const top = CM.addLayer(solo, { name: '上', defaultName: 'レイヤー 1' });
        expect(solo.layers.map((l: any) => l.name)).toEqual(['レイヤー 1', '上']);
        const mid = CM.addLayer(solo, { name: '間', above: '' });   // '' = 既定のレイヤー（一番奥）のすぐ手前
        expect(solo.layers.map((l: any) => l.name)).toEqual(['レイヤー 1', '間', '上']);
        expect(solo.version).toBe(2);
        expect(CM.removeLayer(solo, 'no-such')).toBeNull();
        CM.removeLayer(solo, mid.id);
        CM.removeLayer(solo, top.id);
        expect(solo.layers.map((l: any) => l.name)).toEqual(['レイヤー 1']);
        expect(CM.removeLayer(solo, solo.layers[0].id)).toBeNull();   // 最後の 1 枚
        expect(solo.layers).toHaveLength(1);

        const c = CM.parseCanvas(JSON.stringify({
            version: 2, id: 'c',
            items: [box('a', 0, 0), box('b', 0, 0, { layer: 'L2' }), box('c', 0, 0, { layer: 'L3' }), box('u', 0, 0, { layer: 'gone' })],
            edges: [{ id: 'e2', from: 'a', to: 'b', layer: 'L2' }, { id: 'e3', from: 'b', to: 'c', layer: 'L3' }],
            layers: [layer('L1', '1'), layer('L2', '2'), layer('L3', '3')],
        })).canvas;
        // 真ん中（L2）を消す → 中身は 1 つ奥の L1（一番奥 — layer を消す）
        expect(CM.removeLayer(c, 'L2').id).toBe('L1');
        expect(layerIds(c)).toEqual([['a', '-'], ['b', '-'], ['c', 'L3'], ['u', 'gone']]);
        expect(c.edges.map((e: any) => e.layer)).toEqual([undefined, 'L3']);
        // 一番奥（L1）を消す → 中身は 1 つ手前の L3（新しい一番奥 — layer の無いものはそのまま L3 に入り、L3 の中身の layer も消す）
        expect(CM.removeLayer(c, 'L1').id).toBe('L3');
        expect(c.layers.map((l: any) => l.id)).toEqual(['L3']);
        expect(layerIds(c)).toEqual([['a', '-'], ['b', '-'], ['c', '-'], ['u', 'gone']]);
        expect(c.edges.map((e: any) => e.layer)).toEqual([undefined, undefined]);
        expect(CM.removeLayer(c, 'L3')).toBeNull();
        // 1 枚だけになっても layers は残す（名前・表示・ロックを持つ）。version は下げない
        expect(versionOf(c)).toBe(2);
    });

    test('LY-AC-1: 並べ替え（一番奥が変わると、それまでの既定のレイヤーの中身に id を書き・新しい一番奥の中身の layer を消す — 中身はレイヤーと一緒に動く）・名前・表示・ロック・レイヤーへ移す（item は移した先の一番手前・線の並びは変えない）', () => {
        const c = CM.parseCanvas(JSON.stringify({
            version: 1, id: 'c',
            items: [box('a', 0, 0), box('b', 0, 0, { layer: 'L2' }), box('u', 0, 0, { layer: 'gone' }), box('d', 0, 0)],
            edges: [{ id: 'e1', from: 'a', to: 'b' }, { id: 'e2', from: 'b', to: 'd', layer: 'L2' }],
            layers: [layer('L1', '1'), layer('L2', '2')],
        })).canvas;
        expect(CM.moveLayer(c, 'L2', 0)).toBe(true);   // L2 を一番奥へ
        expect(c.layers.map((l: any) => l.id)).toEqual(['L2', 'L1']);
        expect(layerIds(c)).toEqual([['a', 'L1'], ['b', '-'], ['u', 'gone'], ['d', 'L1']]);
        expect(c.edges.map((e: any) => e.layer)).toEqual(['L1', undefined]);
        expect(CM.moveLayer(c, 'L2', 0)).toBe(false);   // 同じ所
        expect(CM.moveLayer(c, 'zz', 1)).toBe(false);
        // 名前・表示・ロック
        expect(CM.renameLayer(c, 'L1', '前面').name).toBe('前面');
        CM.setLayerVisible(c, 'L1', false);
        CM.setLayerLocked(c, 'L2', true);
        expect(CM.layerInfo(c).list.map((l: any) => [l.name, l.hidden, l.locked])).toEqual([['2', false, true], ['前面', true, false]]);
        expect(CM.setLayerVisible(c, 'zz', false)).toBeNull();
        // レイヤーへ移す: item は移した先のレイヤーの一番手前（並びの後ろ）、線の並びは変えない。一番奥へは layer を消す
        expect(CM.moveToLayer(c, ['a'], ['e1'], 'L2')).toBe(2);
        expect(layerIds(c)).toEqual([['b', '-'], ['u', 'gone'], ['d', 'L1'], ['a', '-']]);
        expect(c.edges.map((e: any) => [e.id, e.layer])).toEqual([['e1', undefined], ['e2', undefined]]);
        CM.moveToLayer(c, ['b'], [], 'L1');
        expect(layerIds(c)).toEqual([['u', 'gone'], ['d', 'L1'], ['a', '-'], ['b', 'L1']]);
        expect(CM.moveToLayer(c, ['b'], [], 'zz')).toBe(0);   // 無いレイヤー — 変えない
        // keepOrder: 並びはそのまま（新しく置いたものを今選んでいるレイヤーへ — webview）
        CM.moveToLayer(c, ['u'], [], 'L1', { keepOrder: true });
        expect(layerIds(c)[0]).toEqual(['u', 'L1']);
        // 読み取り専用（この版より新しい version）は変えない
        const ro = CM.parseCanvas(JSON.stringify({ version: 99, id: 'r', items: [], edges: [], layers: [layer('X', 'x')] })).canvas;
        expect(() => CM.addLayer(ro, { name: 'y' })).toThrow();
        expect(() => CM.moveToLayer(ro, [], [], 'X')).toThrow();
        expect(CM.layerInfo(ro).list.map((l: any) => l.id)).toEqual(['X']);
    });

    test('LY-AC-1: 重なり順はレイヤーの順が先・同じレイヤーの中は items の並び。最前面へ・最背面へはレイヤーの中で効き、もう一番手前 / 奥かもレイヤーごと。書き出しは items をレイヤーの順に並べる。非表示のレイヤーの線は描く形に入れず束にも数えない', () => {
        const c = CM.parseCanvas(JSON.stringify({
            version: 2, id: 'c',
            items: [box('t1', 0, 0, { layer: 'T' }), box('b1', 0, 0), box('t2', 0, 0, { layer: 'T' }), box('b2', 0, 0)],
            edges: [],
            layers: [layer('B', '奥'), layer('T', '手前')],
        })).canvas;
        const order = (x: any) => CM.layerOrderedItems(x).map((it: any) => it.id);
        expect(order(c)).toEqual(['b1', 'b2', 't1', 't2']);
        // b2 はレイヤー B の一番手前・t2 はレイヤー T の一番手前（並び全体の最後ではなくても）
        expect(CM.isFrontmost(c, ['b2'])).toBe(true);
        expect(CM.isFrontmost(c, ['b1'])).toBe(false);
        expect(CM.isFrontmost(c, ['b2', 't2'])).toBe(true);
        expect(CM.isBackmost(c, ['b1', 't1'])).toBe(true);
        expect(CM.isBackmost(c, ['t2'])).toBe(false);
        // 並び全体では手前に別のレイヤーのものがあっても、そのレイヤーの中で一番手前 / 奥なら「もう一番手前 / 奥」
        expect(CM.isFrontmost(c, ['t2'])).toBe(true);    // 並びの後ろに b2（奥のレイヤー）があっても
        expect(CM.isBackmost(c, ['b1'])).toBe(true);     // 並びの前に t1（手前のレイヤー）があっても
        expect(CM.isFrontmost(c, ['t1'])).toBe(false);
        CM.bringToFront(c, ['b1']);   // b1 はレイヤー B の中で一番手前（レイヤー T の下のまま）
        expect(order(c)).toEqual(['b2', 'b1', 't1', 't2']);
        CM.sendToBack(c, ['t2']);
        expect(order(c)).toEqual(['b2', 'b1', 't2', 't1']);
        // 書き出しはこの順（layers を知らない版が items の並びで描いても同じ重なり）。canvas の並びもそろう
        expect(JSON.parse(CM.serializeCanvas(c)).items.map((it: any) => it.id)).toEqual(['b2', 'b1', 't2', 't1']);
        expect(c.items.map((it: any) => it.id)).toEqual(['b2', 'b1', 't2', 't1']);

        // 線: 非表示のレイヤーの線は描く形（visibleOnly）に無く、同じ 2 つの間の束にも数えない（見えている線は真っ直ぐ）
        const g = CM.parseCanvas(JSON.stringify({
            version: 2, id: 'g', items: [box('a', 0, 0), box('b', 300, 0)],
            edges: [{ id: 'show', from: 'a', to: 'b' }, { id: 'hide', from: 'b', to: 'a', layer: 'H' }],
            layers: [layer('B', 'b'), layer('H', 'h', { visible: false })],
        })).canvas;
        const all = CM.edgeGeometries(g), vis = CM.edgeGeometries(g, { visibleOnly: true });
        expect(Object.keys(all).sort()).toEqual(['hide', 'show']);
        expect(all.show.curved).toBe(true);   // 全部なら束（2 本 — 曲線に分かれる）
        expect(Object.keys(vis)).toEqual(['show']);
        expect(vis.show).toMatchObject({ kind: 'line', curved: false });
    });

    test('LY-AC-1: レイヤー（layers・layer）を使った canvas は version 2。点の端・付く位置・rc.9 の知らない値があれば 3（線の種類 + 付く位置も 3）。使うのをやめても下げない', () => {
        const c = CM.createCanvas({ id: 'c' });
        CM.addItem(c, 'shape', { id: 'a' });
        CM.addItem(c, 'shape', { id: 'b', x: 300 });
        expect(versionOf(c)).toBe(1);
        const l = CM.addLayer(c, { name: '上', defaultName: '下' });
        expect(c.version).toBe(2);
        CM.moveToLayer(c, ['a'], [], l.id);
        expect(versionOf(c)).toBe(2);
        // item の layer だけ（layers の無い canvas の写しなど）も 2（rc.8 までは知らない欄を捨てる — 2 なら読み取り専用）
        const only = CM.parseCanvas(JSON.stringify({ version: 1, id: 'o', items: [box('a', 0, 0, { layer: 'X' })], edges: [] })).canvas;
        expect(only.version).toBe(2);
        const onlyEdge = CM.parseCanvas(JSON.stringify({ version: 1, id: 'p', items: [box('a', 0, 0), box('b', 300, 0)], edges: [{ id: 'e', from: 'a', to: 'b', layer: 'X' }] })).canvas;
        expect(onlyEdge.version).toBe(2);
        // 付く位置は 3（線の種類・太さ・route・layer の 2 より先に決まる）
        const e = CM.addEdge(c, 'a', 'b', { style: 'dashed' });
        CM.moveToLayer(c, [], [e.id], l.id);
        expect(versionOf(c)).toBe(2);
        CM.setEdgeEnd(c, e.id, 'to', { item: 'b', anchor: { x: 0, y: 0.25 } });
        expect(versionOf(c)).toBe(3);
        const anchoredDashed = CM.parseCanvas(JSON.stringify({ version: 1, id: 'q', items: [box('a', 0, 0), box('b', 300, 0)], edges: [{ id: 'e', from: 'a', to: 'b', style: 'dashed', fromAnchor: { x: 1, y: 0.25 } }] })).canvas;
        expect(anchoredDashed.version).toBe(3);
        // レイヤーをやめても（最後の 1 枚に戻しても）version は下げない
        CM.removeLayer(c, l.id);
        expect(versionOf(c)).toBe(3);
    });

    test('LY-AC-1: item を消すとき、keepEdgeIds の線（webview が渡す非表示・ロックのレイヤーの線）は消さず、消した item に付いていた端（両端とも消すなら両端）を画面に描く形の端の点にして残す（version 3）。ほかの付いていた線は今までどおり消える', () => {
        const mk = () => CM.parseCanvas(JSON.stringify({
            version: 2, id: 'k', items: [box('a', 0, 0), box('b', 300, 0), box('c', 0, 300)],
            edges: [
                { id: 'vis', from: 'a', to: 'b' },                                 // 見えている線（今までどおり消える）
                { id: 'lock', from: 'a', to: 'b', layer: 'K' },                    // ロックの線（見えている — vis と束: 曲線の端）
                { id: 'hid', from: 'b', to: 'a', layer: 'H', label: 'secret' },    // 非表示の線（描かない — 束にしない形の端）
                { id: 'other', from: 'b', to: 'c', layer: 'H' },                   // 消す item に付いていない（そのまま）
            ],
            layers: [layer('B', 'b'), layer('H', 'h', { visible: false }), layer('K', 'k', { locked: true })],
        })).canvas;
        const c = mk();
        const drawn = CM.edgeGeometries(c, { visibleOnly: true });
        expect(drawn.lock.curved).toBe(true);
        expect(drawn).not.toHaveProperty('hid');
        expect(CM.removeItems(c, ['a'], { keepEdgeIds: ['lock', 'hid'] })).toEqual(['vis']);
        expect(c.edges.map((e: any) => e.id)).toEqual(['lock', 'hid', 'other']);
        expect(CM.findEdge(c, 'lock')).toEqual({ id: 'lock', to: 'b', layer: 'K', fromPoint: { x: drawn.lock.x1, y: drawn.lock.y1 } });
        expect(CM.findEdge(c, 'hid')).toEqual({ id: 'hid', from: 'b', label: 'secret', layer: 'H', toPoint: { x: 100, y: 50 } });
        expect(CM.findEdge(c, 'other')).toMatchObject({ from: 'b', to: 'c', layer: 'H' });
        expect(c.version).toBe(3);   // 点の端（D8 と同じ — rc.9 では読み取り専用）
        // 両端とも消す item なら両端とも点
        const both = mk();
        expect(CM.removeItems(both, ['a', 'b'], { keepEdgeIds: ['hid'] }).sort()).toEqual(['lock', 'other', 'vis']);
        expect(both.edges).toEqual([{ id: 'hid', label: 'secret', layer: 'H', fromPoint: { x: 300, y: 50 }, toPoint: { x: 100, y: 50 } }]);
        // keepEdgeIds が無ければ今までどおり（付いていた線は全部消える・version は変えない）
        const plain = mk();
        expect(CM.removeItems(plain, ['a']).sort()).toEqual(['hid', 'lock', 'vis']);
        expect(plain.version).toBe(2);
    });

    test('LY-AC-1: 写す線の、写さない item に付いた端は画面に描く形の端の点にする（非表示のレイヤーの線は束に数えない — 画面の 1 本の直線のまま）', () => {
        const g = CM.parseCanvas(JSON.stringify({
            version: 2, id: 'f', items: [box('a', 0, 0), box('b', 300, 0)],
            edges: [{ id: 'v', from: 'a', to: 'b' }, { id: 'h', from: 'a', to: 'b', layer: 'H' }],
            layers: [layer('B', 'b'), layer('H', 'h', { visible: false })],
        })).canvas;
        expect(CM.edgeGeometries(g).v.curved).toBe(true);   // 全部数えると束（曲線）
        expect(CM.edgeGeometries(g, { visibleOnly: true }).v).toMatchObject({ kind: 'line', x2: 300, y2: 50 });
        expect(CM.extractFragment(g, ['a'], ['v']).edges).toEqual([{ id: 'v', from: 'a', toPoint: { x: 300, y: 50 } }]);
        // 描かない線（非表示のレイヤー — webview は選ばせない）を写すときも束にしない形
        expect(CM.extractFragment(g, ['a'], ['h']).edges).toEqual([{ id: 'h', from: 'a', layer: 'H', toPoint: { x: 300, y: 50 } }]);
    });

    test('LY-AC-1: レイヤーへ移す — もうそのレイヤーにあるものは触らない（1 つも変わらなければ 0 で、並びも変えない）。描くレイヤーが変わった item だけ移した先の一番手前へ、フレームは一番奥へ', () => {
        const c = CM.parseCanvas(JSON.stringify({
            version: 2, id: 'm',
            items: [box('a', 0, 0), box('b', 50, 50), box('s', 500, 0, { layer: 'F' }), { id: 'f', type: 'frame', x: 0, y: 0, w: 300, h: 300, text: 'F' }, box('t', 600, 0, { layer: 'F' }),
                box('u', 0, 0, { layer: 'gone' }), box('v', 0, 0)],
            edges: [{ id: 'e', from: 'a', to: 'b' }],
            layers: [layer('B', '奥'), layer('F', '前')],
        })).canvas;
        const order = () => CM.layerOrderedItems(c).map((it: any) => it.id + ':' + (it.layer === undefined ? '-' : it.layer));
        const text = CM.serializeCanvas(c);
        // もう奥にある a・線 e を奥へ: 何も変えない（a は奥の中で一番手前に上がらない）
        expect(CM.moveToLayer(c, ['a'], ['e'], 'B')).toBe(0);
        expect(CM.serializeCanvas(c)).toBe(text);
        // 一部がもう前にある: 変わった b だけが前の一番手前へ（もう前にある s は上がらない）
        expect(CM.moveToLayer(c, ['b', 's'], [], 'F')).toBe(1);
        expect(order()).toEqual(['a:-', 'f:-', 'u:gone', 'v:-', 's:F', 't:F', 'b:F']);
        // フレームは移した先の一番奥（中の item に枠の地と破線をかぶせない）
        expect(CM.moveToLayer(c, ['f'], [], 'F')).toBe(1);
        expect(order()).toEqual(['a:-', 'u:gone', 'v:-', 'f:F', 's:F', 't:F', 'b:F']);
        // 知らない id の u を奥へ: 欄は変える（そのレイヤーに入れた）が、描くレイヤーは同じなので並びは変えない（v の下のまま）
        expect(CM.moveToLayer(c, ['u'], [], 'B')).toBe(1);
        expect(order()).toEqual(['a:-', 'u:-', 'v:-', 'f:F', 's:F', 't:F', 'b:F']);
    });

    test('LY-AC-1: 読むとき、数の id のレイヤーは同じ文字の id にし（item・線の同じ数の layer も — 所属を失わない）、null・\'\' の layer は欄ごと消す（無いのと同じ）。並べ替えで一番奥が変わっても一番奥の中身（layer の無いもの）はそのレイヤーと一緒に動く。知らない id・形の違う値は書き換えず、いつも一番奥に描く', () => {
        const c = CM.parseCanvas(JSON.stringify({
            version: 2, id: 'n',
            items: [box('x', 0, 0), box('y', 0, 0, { layer: null }), box('z', 0, 0, { layer: '' }), box('w', 0, 0, { layer: 1 }), box('q', 0, 0, { layer: 7 }),
                box('g', 0, 0, { layer: 'gone' }), box('m', 0, 0, { layer: 2 })],
            edges: [{ id: 'e1', from: 'x', to: 'w', layer: 2 }, { id: 'e2', from: 'x', to: 'y', layer: null }],
            layers: [{ id: 1, name: 'base' }, { id: 2, name: 'mid' }, { id: 'T', name: 'top', visible: false }],
        })).canvas;
        const lay = (o: any) => (o.layer === undefined ? '-' : o.layer);
        expect(c.layers.map((l: any) => l.id)).toEqual(['1', '2', 'T']);
        expect(c.items.map((it: any) => [it.id, lay(it)])).toEqual([['x', '-'], ['y', '-'], ['z', '-'], ['w', '1'], ['q', 7], ['g', 'gone'], ['m', '2']]);
        expect(c.edges.map((e: any) => [e.id, lay(e)])).toEqual([['e1', '2'], ['e2', '-']]);
        const where = (id: string) => { const info = CM.layerInfo(c); return info.list[CM.layerIndexOf(info, CM.findItem(c, id))].name; };
        expect(['x', 'y', 'z', 'w', 'q', 'g', 'm'].map(where)).toEqual(['base', 'base', 'base', 'base', 'base', 'base', 'mid']);
        const text = CM.serializeCanvas(c);
        expect(CM.serializeCanvas(CM.parseCanvas(text).canvas)).toBe(text);
        // 非表示の top を一番奥へ: base の中身（layer の無いもの・base の id のもの）は base と一緒に動く（非表示の top へ移らない）。
        // 知らない id（gone）・形の違う値（7）は書き換えない — いつも一番奥のレイヤー（今は top）に描く
        expect(CM.moveLayer(c, 'T', 0)).toBe(true);
        expect(['x', 'y', 'z', 'w', 'm'].map(where)).toEqual(['base', 'base', 'base', 'base', 'mid']);
        expect([CM.findItem(c, 'q').layer, CM.findItem(c, 'g').layer]).toEqual([7, 'gone']);
        expect([where('q'), where('g')]).toEqual(['top', 'top']);
        // 動いている最中の null・''（貼った写しなど — 読み直していないもの）も「無い」と同じに扱う
        const live = CM.parseCanvas(JSON.stringify({ version: 2, id: 'l', items: [box('p', 0, 0), box('r', 0, 0)], edges: [], layers: [layer('A', 'a'), layer('Z', 'z')] })).canvas;
        CM.findItem(live, 'p').layer = null;
        CM.findItem(live, 'r').layer = '';
        CM.moveLayer(live, 'Z', 0);
        expect([CM.findItem(live, 'p').layer, CM.findItem(live, 'r').layer]).toEqual(['A', 'A']);
    });
});

// spec 20261207-1142-canvas-shapes-uml D1 / D3 / D4 / D5（SH-AC-1）: 図形の形（基本・フローチャート・UML）・クラスの区画（sections）・
// 矢じりの形（三角・ひし形 2 種）・生存線と実行中の箱。rc.9 との互換は test/unit/canvas-compat-rc9.spec.ts の SH-AC-5、画面は
// test/specs/canvas-shapes.spec.ts の SH-AC-2〜4
test.describe('canvas-model shapes', () => {
    const versionOf = (c: any) => JSON.parse(CM.serializeCanvas(c)).version;
    const box = (id: string, x: number, y: number, extra: Record<string, unknown> = {}) => ({ id, type: 'shape', x, y, w: 100, h: 100, text: '', color: 'blue', shape: 'rect', ...extra });
    const NEW_SHAPES = ['rounded', 'triangle', 'parallelogram', 'hexagon', 'cylinder', 'cloud', 'callout',
        'flow-process', 'flow-decision', 'flow-terminator', 'flow-data', 'flow-document', 'flow-database',
        'uml-class', 'uml-interface', 'uml-actor', 'uml-usecase', 'uml-component', 'uml-package', 'uml-note',
        'uml-lifeline', 'uml-activation', 'uml-start', 'uml-end', 'uml-fork'];

    test('SH-AC-1: 新しい図形の形（基本 10・フローチャート 6・UML 12 — 分類の順）を作る・読む・書く・貼るで残し、形ごとの既定の大きさ。rc.9 が知らない形を使う canvas は version 3、今までの 3 つの形だけなら 1 のまま', () => {
        expect(CM.SHAPE_GROUPS.map((g: any) => [g.id, g.shapes.length])).toEqual([['basic', 10], ['flowchart', 6], ['uml', 12]]);
        expect(CM.SHAPES).toEqual(CM.SHAPE_GROUPS.flatMap((g: any) => g.shapes));
        expect(CM.SHAPES.slice(0, 4)).toEqual(['rect', 'rounded', 'ellipse', 'diamond']);   // 今までの rect / ellipse / diamond はそのまま
        expect(CM.SHAPES.filter((s: string) => !['rect', 'ellipse', 'diamond'].includes(s))).toEqual(NEW_SHAPES);
        for (const s of NEW_SHAPES) {
            const c = CM.createCanvas({ id: 'c' });
            const it = CM.addItem(c, 'shape', { shape: s, text: s });
            expect(it.shape, s).toBe(s);
            expect(c.version, s).toBe(3);   // 足したときに上げる（書き出しも 3）
            const json = CM.serializeCanvas(c);
            expect(JSON.parse(json).version, s).toBe(3);
            const back = CM.parseCanvas(json).canvas;
            expect(back.items[0].shape, s).toBe(s);
            expect(CM.serializeCanvas(back), s).toBe(json);
            // コピー貼り付け（今までの版の canvas へ貼っても形は残り、3 に上がる）
            const dst = CM.createCanvas({ id: 'd' });
            CM.pasteFragment(dst, CM.extractFragment(back, [it.id]), 10, 10);
            expect(dst.items[0].shape, s).toBe(s);
            expect(versionOf(dst), s).toBe(3);
            // 形を変える（浮くパネルの「形」）でも
            const r = CM.createCanvas({ id: 'r' });
            CM.addItem(r, 'shape', { id: 'p' });
            expect(versionOf(r)).toBe(1);
            CM.updateItem(r, 'p', { shape: s });
            expect([CM.findItem(r, 'p').shape, r.version], s).toEqual([s, 3]);
        }
        // 今までの形だけの canvas は version 1 のまま（古い版でも編集できる）
        const old = CM.createCanvas({ id: 'o' });
        ['rect', 'ellipse', 'diamond'].forEach((s) => CM.addItem(old, 'shape', { shape: s }));
        expect(versionOf(old)).toBe(1);
        // 形ごとの既定の大きさ・色（置く・つなぐ — defaultSize。知らない形・ほかの種類は今までの既定）
        expect(CM.defaultSize('shape', { shape: 'uml-lifeline' })).toEqual({ w: 120, h: 340, color: 'blue' });
        expect(CM.defaultSize('shape', { shape: 'uml-activation' })).toMatchObject({ w: 16, h: 100 });
        expect(CM.defaultSize('shape', { shape: 'uml-class' })).toMatchObject({ w: 200, h: 150 });
        expect(CM.defaultSize('shape', { shape: 'uml-note' })).toMatchObject({ color: 'yellow' });
        expect(CM.defaultSize('shape', { shape: 'bogus' })).toEqual({ w: 160, h: 100, color: 'blue' });
        expect(CM.defaultSize('sticky')).toEqual({ w: 160, h: 120, color: 'yellow' });
        const c2 = CM.createCanvas({ id: 'c2' });
        expect(CM.addItem(c2, 'shape', { shape: 'uml-actor' })).toMatchObject({ w: 72, h: 120, color: 'blue' });
        expect(CM.addItem(c2, 'shape', { shape: 'uml-note' })).toMatchObject({ w: 160, h: 100, color: 'yellow' });
        expect(CM.addItem(c2, 'shape', { shape: 'uml-fork', w: 300 })).toMatchObject({ w: 300, h: 10 });
        // 知らない形は今までどおり残し（四角で描く）、この版が作るのは知っている形だけ
        const u = CM.parseCanvas(JSON.stringify({ version: 1, id: 'u', items: [box('a', 0, 0, { shape: 'uml-timing' })], edges: [] })).canvas;
        expect(u.items[0].shape).toBe('uml-timing');
        expect(u.version).toBe(3);
        expect(CM.addItem(u, 'shape', { shape: 'uml-timing' }).shape).toBe('rect');
    });

    test('SH-AC-1: クラス（uml-class）の 3 つの区画 sections = [名前, 属性, 操作]（名前 = text — 古い版でも名前は見える）。区画ごとに書け、名前は text にそろい、読み・書き出し・貼り付けで残り、検索の文字に入る。形を変えても区画は残る', () => {
        const c = CM.createCanvas({ id: 'c' });
        const k = CM.addItem(c, 'shape', { shape: 'uml-class', text: 'User' });
        expect(k.sections).toEqual(['User', '', '']);
        expect(CM.setClassSection(c, k.id, 1, '+ id: int\n+ name: string')).toBe(k);
        CM.setClassSection(c, k.id, 2, '+ login()');
        expect(CM.classSections(k)).toEqual(['User', '+ id: int\n+ name: string', '+ login()']);
        // 名前（区画 0）を書く = text を書く。text を変えても区画の名前がそろう
        CM.setClassSection(c, k.id, 0, 'Account');
        expect([k.text, k.sections[0]]).toEqual(['Account', 'Account']);
        CM.updateItem(c, k.id, { text: 'Member' });
        expect(k.sections).toEqual(['Member', '+ id: int\n+ name: string', '+ login()']);
        expect(CM.setClassSection(c, k.id, 3, 'x')).toBeNull();     // 区画は 3 つ
        // 書き出し: sections は shape の後ろ。読み直しても同じ文字列
        const json = CM.serializeCanvas(c);
        const out = JSON.parse(json);
        expect(Object.keys(out.items[0])).toEqual(['id', 'type', 'x', 'y', 'w', 'h', 'text', 'color', 'shape', 'sections']);
        expect(out.version).toBe(3);
        expect(CM.serializeCanvas(CM.parseCanvas(json).canvas)).toBe(json);
        // 検索の文字（正典 listSearchEntries — 名前・属性・操作。同じ item の id）
        expect(CM.listSearchEntries(c)).toEqual([
            { id: k.id, kind: 'item', text: 'Member' }, { id: k.id, kind: 'item', text: '+ id: int\n+ name: string' }, { id: k.id, kind: 'item', text: '+ login()' },
        ]);
        // 読むとき: 名前は text が正典（区画の名前と違えば text にそろえる）・足りない区画は ''・後ろに足された区画は残す
        const r = CM.parseCanvas(JSON.stringify({ version: 3, id: 'r', items: [
            box('k1', 0, 0, { shape: 'uml-class', text: 'New', sections: ['Old', 'attr'] }),
            box('k2', 0, 200, { shape: 'uml-class', text: 'B', sections: ['B', 'a', 'o', 'responsibilities'] }),
            box('k3', 0, 400, { shape: 'uml-class', text: 'C' }),
            box('k4', 0, 600, { shape: 'uml-class', text: 'D', sections: ['D', { text: 'a', src: 'images/icon.png' }, 'o'] }),
        ], edges: [] })).canvas;
        expect(r.items.map((it: any) => it.sections)).toEqual([['New', 'attr', ''], ['B', 'a', 'o', 'responsibilities'], ['C', '', ''],
            ['D', { text: 'a', src: 'images/icon.png' }, 'o']]);   // 知らない形の区画（新しい版の形）はそのまま残す
        expect(CM.classSections(r.items[3])).toEqual(['D', '', 'o']);   // 描くのは文字の区画だけ
        expect(CM.listUnknownSrcsLoose(r)).toEqual(['images/icon.png']);   // 知らない形の区画の中の画像も「使っている」に数える
        // 貼り付けでも残る
        const dst = CM.createCanvas({ id: 'd' });
        CM.pasteFragment(dst, CM.extractFragment(c, [k.id]), 0, 0);
        expect(dst.items[0]).toMatchObject({ shape: 'uml-class', text: 'Member', sections: ['Member', '+ id: int\n+ name: string', '+ login()'] });
        // 形を変えても区画は残る（四角では描かない — クラスに戻すと区画も戻る）。区画の欄だけを持つ図形の canvas は version 2
        CM.updateItem(c, k.id, { shape: 'rect' });
        expect(k.sections).toEqual(['Member', '+ id: int\n+ name: string', '+ login()']);
        CM.updateItem(c, k.id, { text: 'Renamed' });
        CM.updateItem(c, k.id, { shape: 'uml-class' });
        expect(k.sections).toEqual(['Renamed', '+ id: int\n+ name: string', '+ login()']);
        const v2 = CM.parseCanvas(JSON.stringify({ version: 1, id: 'v', items: [box('a', 0, 0, { sections: ['A', 'x', 'y'] })], edges: [] })).canvas;
        expect(v2.items[0].sections).toEqual(['A', 'x', 'y']);
        expect(versionOf(v2)).toBe(2);
        // 形を変えると区画の無かった図形にも区画ができる（名前 = text）
        const p = CM.addItem(v2, 'shape', { text: 'P' });
        expect(p).not.toHaveProperty('sections');
        CM.updateItem(v2, p.id, { shape: 'uml-class' });
        expect(p.sections).toEqual(['P', '', '']);
    });

    test('SH-AC-1: 生存線（uml-lifeline）の長さは 40〜20000px（h = 名前の箱 40 + 点線）。線の端は点線の上の離した高さに付き（中心に吸い付かない・縁で切らない）、長さを変えても world の同じ高さ。実行中の箱は点線に吸い付き、付いている箱が分かる', () => {
        expect([CM.LIFELINE_HEAD, CM.LIFELINE_MIN_LENGTH, CM.LIFELINE_MAX_LENGTH]).toEqual([40, 40, 20000]);
        const c0 = CM.createCanvas({ id: 'c0' });
        expect(CM.addItem(c0, 'shape', { shape: 'uml-lifeline', h: 10 }).h).toBe(80);
        expect(CM.addItem(c0, 'shape', { shape: 'uml-lifeline', h: 99999 }).h).toBe(20040);
        expect(CM.fromObject({ version: 3, id: 'r', items: [box('l', 0, 0, { shape: 'uml-lifeline', h: 30000 })], edges: [] }).canvas.items[0].h).toBe(20040);
        const c = CM.createCanvas({ id: 'c' });
        const A = CM.addItem(c, 'shape', { id: 'A', shape: 'uml-lifeline', x: 0, y: 0, text: 'A' });
        const B = CM.addItem(c, 'shape', { id: 'B', shape: 'uml-lifeline', x: 300, y: 0, text: 'B' });
        CM.updateItem(c, 'A', { h: 5 });
        expect(A.h).toBe(80);
        CM.updateItem(c, 'A', { h: 340 });
        // 付く位置: 点線の上は x = 0.5（点線）・離した高さ（中心の近くでも吸い付かない）。名前の箱の上は箱の中の離した所
        // ちょうど真ん中は「付く位置なし」と同じ欄になるので 1 万分の 1 ずらす（高さに付いたことを残す — 長さを変えても同じ高さ）
        expect(CM.anchorAt(A, 12, 170)).toEqual({ x: 0.5, y: 0.5001 });
        expect(CM.anchorAt(A, 50, 150)).toEqual({ x: 0.5, y: 0.4412 });
        expect(CM.anchorAt(A, 20, 20)).toEqual({ x: 0.1667, y: 0.0588 });
        const box0 = CM.addItem(c, 'shape', { id: 'r', x: 0, y: 500, w: 100, h: 100 });
        expect(CM.anchorAt(box0, 55, 545)).toBeNull();   // ほかの形は今までどおり中心に吸い付く
        // メッセージ: 点線どうしを離した高さで結ぶ横の線（直線・折れ線・曲線）。付く位置の無い端は点線の真ん中（縁で切らない）
        const m1 = CM.addEdge(c, 'A', 'B', { fromAnchor: CM.anchorAt(A, 60, 150), toAnchor: CM.anchorAt(B, 360, 150) });
        const m2 = CM.addEdge(c, 'B', 'A', { fromAnchor: CM.anchorAt(B, 360, 250), toAnchor: CM.anchorAt(A, 60, 250), route: 'elbow' });
        const m3 = CM.addEdge(c, 'A', 'B', { route: 'curve' });
        let g = CM.edgeGeometries(c);
        expect([g[m1.id].x1, g[m1.id].y1, g[m1.id].x2, g[m1.id].y2].map(Math.round)).toEqual([60, 150, 360, 150]);
        expect(g[m2.id].kind).toBe('poly');
        expect(g[m2.id].pts.map((p: any) => [Math.round(p.x), Math.round(p.y)])).toEqual([[360, 250], [60, 250]]);
        expect([g[m3.id].x1, g[m3.id].y1, g[m3.id].x2, g[m3.id].y2]).toEqual([60, 170, 360, 170]);
        // 長さを変える（下の端のハンドル — resizeLifeline）: 付いた線の端は world の同じ高さのまま（割合を直す）。範囲に収める
        const offs = CM.lifelineEndOffsets(c, 'A');
        expect(offs.map((o: any) => [o.edge, o.which, Math.round(o.wy)])).toEqual([[m1.id, 'from', 150], [m2.id, 'to', 250], [m3.id, 'from', 170]]);
        const ys = (gg: any) => [gg[m1.id].y1, gg[m2.id].pts[1].y, gg[m3.id].y1];
        const before = ys(g);
        CM.resizeLifeline(c, 'A', { h: 640 }, offs);
        expect(A.h).toBe(640);
        g = CM.edgeGeometries(c);
        ys(g).forEach((y: number, i: number) => expect(y).toBeCloseTo(before[i], 3));
        CM.resizeLifeline(c, 'A', { h: 1 }, CM.lifelineEndOffsets(c, 'A'));
        expect(A.h).toBe(80);   // 点線は 40px より短くしない（はみ出した端は下の端へ）
        expect(Math.round(CM.edgeGeometries(c)[m1.id].y1)).toBe(80);
        // 実行中の箱: 点線から tol 以内なら点線に吸い付く x（真ん中が点線）。生存線の縦の範囲の外・遠いものは null
        CM.updateItem(c, 'A', { h: 340 });
        const act = CM.addItem(c, 'shape', { id: 'act', shape: 'uml-activation', x: 52, y: 100 });
        expect(CM.lifelineSnap(c, act, 20)).toMatchObject({ x: 52, lifeline: { id: 'A' } });
        CM.updateItem(c, 'act', { x: 40 });
        expect(CM.lifelineSnap(c, act, 20).x).toBe(52);
        expect(CM.lifelineSnap(c, act, 5)).toBeNull();
        expect(CM.lifelineSnap(c, { ...act, x: 47, y: 900 }, 20)).toBeNull();
        expect(CM.lifelineSnap(c, act, 20, { canUse: () => false })).toBeNull();
        expect(CM.lifelineActivationIds(c, 'A')).toEqual([]);   // 吸い付く前は付いていない
        CM.updateItem(c, 'act', { x: 52 });
        expect(CM.lifelineActivationIds(c, 'A')).toEqual(['act']);
        expect(CM.lifelineActivationIds(c, 'B')).toEqual([]);
        expect([CM.isLifeline(A), CM.isActivation(act), CM.isClassShape(A)]).toEqual([true, true, false]);
    });

    test('SH-AC-1: 矢じりの形 fromEnd / toEnd = なし・矢印・白抜きの三角・白抜きのひし形・塗りのひし形。作る・変える・読む・貼る・反対にするで残り、rc.9 が知らない形は version 3。知らない形は今までどおり残して既定で描く', () => {
        expect(CM.EDGE_ENDS).toEqual(['none', 'arrow', 'triangle', 'diamond', 'diamond-filled']);
        for (const kind of ['triangle', 'diamond', 'diamond-filled']) {
            const c = CM.createCanvas({ id: 'c' });
            CM.addItem(c, 'shape', { id: 'a' });
            CM.addItem(c, 'shape', { id: 'b', x: 300 });
            const e = CM.addEdge(c, 'a', 'b');
            expect(versionOf(c)).toBe(1);
            CM.updateEdge(c, e.id, { toEnd: kind });
            expect([e.toEnd, c.version]).toEqual([kind, 3]);   // 変えたときに上げる
            CM.updateEdge(c, e.id, { fromEnd: kind });
            expect(CM.edgeEnds(e)).toEqual({ fromEnd: kind, toEnd: kind });
            const json = CM.serializeCanvas(c);
            expect(JSON.parse(json).edges[0]).toEqual({ id: e.id, from: 'a', to: 'b', fromEnd: kind, toEnd: kind });
            expect(CM.serializeCanvas(CM.parseCanvas(json).canvas)).toBe(json);
            const dst = CM.createCanvas({ id: 'd' });
            CM.pasteFragment(dst, CM.extractFragment(c, ['a', 'b']), 0, 0);
            expect([dst.edges[0].fromEnd, dst.edges[0].toEnd, versionOf(dst)]).toEqual([kind, kind, 3]);
            expect(CM.createEdge('a', 'b', { id: 'x', toEnd: kind })).toEqual({ id: 'x', from: 'a', to: 'b', toEnd: kind });
            // 向きを反対にしても「始点の側・終点の側」のまま
            CM.updateEdge(c, e.id, { fromEnd: 'none' });
            CM.reverseEdges(c, [e.id]);
            expect(e).toMatchObject({ from: 'b', to: 'a', toEnd: kind });
            expect(e).not.toHaveProperty('fromEnd');
        }
        // 知らない形（'circle'）は残し、描くときは既定。この版が書く値は知っている形だけ（知らない値・既定と同じ値は欄を消す）
        const r = CM.parseCanvas(JSON.stringify({ version: 1, id: 'r', items: [box('a', 0, 0), box('b', 300, 0)], edges: [{ id: 'e', from: 'a', to: 'b', toEnd: 'circle' }] })).canvas;
        expect(r.edges[0].toEnd).toBe('circle');
        expect(CM.edgeEnds(r.edges[0])).toEqual({ fromEnd: 'none', toEnd: 'arrow' });
        CM.updateEdge(r, 'e', { toEnd: 'circle' });
        expect(r.edges[0]).not.toHaveProperty('toEnd');
        CM.updateEdge(r, 'e', { toEnd: 'diamond-filled' });
        CM.updateEdge(r, 'e', { toEnd: 'arrow' });
        expect(r.edges[0]).not.toHaveProperty('toEnd');
    });

    // 実装のレビューの指摘（2026-12-08）: 新しい版の形の区画・付く位置の知らない値を消さない、生存線の幅・読むときの h と付いたもの、検索
    const lifeline = (id: string, x: number, extra: Record<string, unknown> = {}) => ({ ...box(id, x, 0), w: 120, h: 340, shape: 'uml-lifeline', ...extra });

    test('SH-AC-1: クラスの区画の欄が新しい版の形（並びでない・文字でない区画）なら、その区画は書けない — setClassSection は何も変えずに null、中の画像も「使っている」のまま。名前・文字の区画は今までどおり書ける', () => {
        const objSections = { name: 'Animal', attributes: [{ text: 'name', img: { src: 'images/a.png' } }] };
        const arrSections = ['D', { text: 'a', src: 'images/icon.png' }, 'o'];
        const r = CM.parseCanvas(JSON.stringify({ version: 3, id: 'r', items: [
            box('k', 0, 0, { shape: 'uml-class', text: 'Animal', sections: objSections }),
            box('k4', 0, 300, { shape: 'uml-class', text: 'D', sections: arrSections }),
            box('k5', 0, 600, { shape: 'uml-class', text: 'E', sections: ['E', 'a'] }),
        ], edges: [] })).canvas;
        const [k, k4, k5] = r.items;
        expect([0, 1, 2].map((i) => CM.isEditableClassSection(k, i))).toEqual([true, false, false]);
        expect([0, 1, 2].map((i) => CM.isEditableClassSection(k4, i))).toEqual([true, false, true]);
        expect([0, 1, 2, 3].map((i) => CM.isEditableClassSection(k5, i))).toEqual([true, true, true, false]);
        expect(CM.isEditableClassSection(box('p', 0, 0), 1)).toBe(false);   // クラスでない
        // 書けない区画: 何も変えない（新しい版の中身・画像の参照が残る）
        const before = CM.serializeCanvas(r);
        expect(CM.setClassSection(r, 'k', 1, '- legs: int')).toBeNull();
        expect(CM.setClassSection(r, 'k', 2, '+ run()')).toBeNull();
        expect(CM.setClassSection(r, 'k4', 1, 'x')).toBeNull();
        expect(CM.serializeCanvas(r)).toBe(before);
        expect(CM.listUnknownSrcsLoose(r).sort()).toEqual(['images/a.png', 'images/icon.png']);
        // 書ける区画: 名前（= text）と文字の区画。ほかの区画の新しい版の中身はそのまま
        expect(CM.setClassSection(r, 'k', 0, 'Pet')).toBe(k);
        expect([k.text, k.sections]).toEqual(['Pet', objSections]);
        expect(CM.setClassSection(r, 'k4', 2, '+ run()')).toBe(k4);
        expect(k4.sections).toEqual(['D', { text: 'a', src: 'images/icon.png' }, '+ run()']);
        expect(CM.setClassSection(r, 'k5', 2, 'op')).toBe(k5);
        expect(k5.sections).toEqual(['E', 'a', 'op']);
        expect(CM.listUnknownSrcsLoose(r).sort()).toEqual(['images/a.png', 'images/icon.png']);
        const json = CM.serializeCanvas(r);
        expect(CM.serializeCanvas(CM.parseCanvas(json).canvas)).toBe(json);
    });

    test('SH-AC-1: 生存線の大きさを変える（resizeLifeline）— 付く位置のこの版が知らない欄・形の違う付く位置は消えず（形の違う端は付け直さない）、付いている実行中の箱は幅を変えても新しい点線の上へ動いて付いたまま', () => {
        const c = CM.parseCanvas(JSON.stringify({ version: 3, id: 'c', items: [
            lifeline('L', 0), lifeline('R', 400), { ...box('act', 52, 100), w: 16, h: 100, shape: 'uml-activation' },
        ], edges: [
            { id: 'e1', from: 'L', fromAnchor: { x: 0.5, y: 0.4, item: 'L', side: 'right', future: 1 }, to: 'R', toAnchor: { x: 0.5, y: 0.4, item: 'R' } },
            { id: 'e2', from: 'L', fromAnchor: 'bottom-dock', to: 'R' },
            { id: 'e3', from: 'L', fromAnchor: { side: 'line', offset: 120 }, to: 'R' },
            { id: 'e4', from: 'R', to: 'L' },
        ] })).canvas;
        const L = CM.findItem(c, 'L'), act = CM.findItem(c, 'act');
        const offs = CM.lifelineEndOffsets(c, 'L');
        // 形の違う付く位置（e2・e3 — 描くときは真ん中）の端は付け直さない
        expect(offs.map((o: any) => [o.edge, o.which, o.ax, Math.round(o.wy)])).toEqual([['e1', 'from', 0.5, 136], ['e4', 'to', 0.5, 170]]);
        expect(CM.lifelineActivationIds(c, 'L')).toEqual(['act']);
        expect(CM.activationLifeline(c, act)).toBe(L);
        const y1 = CM.edgeGeometries(c).e1.y1;
        // 長さを変える: 知らない欄（side・future）は残り、world の高さはそのまま
        CM.resizeLifeline(c, 'L', { h: 600 }, offs);
        expect(L.h).toBe(600);
        expect(c.edges.map((e: any) => e.fromAnchor === undefined ? null : e.fromAnchor)).toEqual([
            { x: 0.5, y: 0.226667, item: 'L', side: 'right', future: 1 }, 'bottom-dock', { side: 'line', offset: 120 }, null,
        ]);
        expect(c.edges[3].toAnchor).toEqual({ x: 0.5, y: 0.283333, item: 'L' });
        expect(CM.edgeGeometries(c).e1.y1).toBeCloseTo(y1, 2);
        // 幅を変える（四隅のハンドル — 点線の x が 60 → 100）: 付いている箱は新しい点線の上へ（真ん中 = 点線）、付いたまま
        CM.resizeLifeline(c, 'L', { x: 0, y: 0, w: 200, h: 600 }, CM.lifelineEndOffsets(c, 'L'), CM.lifelineActivationIds(c, 'L'));
        expect([act.x, act.x + act.w / 2]).toEqual([92, 100]);
        expect(CM.lifelineActivationIds(c, 'L')).toEqual(['act']);
        // 箱の一覧を渡さなければ、今付いているものが付いていく（左の縁のハンドル: 点線の x が 100 → 80）
        CM.resizeLifeline(c, 'L', { x: 40, y: 0, w: 80, h: 600 }, CM.lifelineEndOffsets(c, 'L'));
        expect([act.x, CM.lifelineActivationIds(c, 'L')]).toEqual([72, ['act']]);
        // 渡した一覧に無い箱は動かさない（webview: 非表示・ロックのレイヤーの箱）
        CM.resizeLifeline(c, 'L', { x: 0, y: 0, w: 120, h: 600 }, [], []);
        expect(act.x).toBe(72);
        expect(CM.lifelineActivationIds(c, 'L')).toEqual([]);
        expect(CM.activationLifeline(c, act)).toBeNull();
        // 書き出しても知らない値は残る
        const json = CM.serializeCanvas(c);
        expect(JSON.parse(json).edges.map((e: any) => e.fromAnchor)).toEqual([
            { x: 0.5, y: 0.226667, item: 'L', side: 'right', future: 1 }, 'bottom-dock', { side: 'line', offset: 120 }, undefined,
        ]);
        // 長さだけを変えたとき（点線の x は同じ）は箱を触らない — 奇数の幅（点線の x が .5）でも 1px 跳ねない
        const o = CM.createCanvas({ id: 'o' });
        CM.addItem(o, 'shape', { id: 'L2', shape: 'uml-lifeline', x: 0, y: 0, w: 121 });
        const a2 = CM.addItem(o, 'shape', { id: 'a2', shape: 'uml-activation', x: 52, y: 100 });   // 真ん中 60・点線 60.5（付いている）
        expect(CM.lifelineActivationIds(o, 'L2')).toEqual(['a2']);
        CM.resizeLifeline(o, 'L2', { h: 500 }, CM.lifelineEndOffsets(o, 'L2'));
        expect(a2.x).toBe(52);
    });

    test('SH-AC-1: 範囲の外の h の生存線を読む・貼ると、h は範囲（点線 40〜20000px）に収まり、付いた線の端は元の h での world の高さのまま（はみ出した端は点線の端へ — 長さを変えるときと同じ決まり）。付く位置の知らない欄は残り、読み直しても同じ文字列', () => {
        const raw = { version: 3, id: 'r', items: [lifeline('A', 0, { h: 30000 }), lifeline('B', 300, { h: 30000 }), lifeline('S', 600, { h: 50 })], edges: [
            { id: 'm1', from: 'A', fromAnchor: { x: 0.5, y: 0.5, item: 'A' }, to: 'B', toAnchor: { x: 0.5, y: 0.5, item: 'B' } },
            { id: 'm2', from: 'A', fromAnchor: { x: 0.5, y: 0.9, item: 'A' }, to: 'B', toAnchor: { x: 0.5, y: 0.9, item: 'B' } },
            { id: 'm3', from: 'B', to: 'A' },
            { id: 'm4', from: 'A', fromAnchor: { x: 0.5, y: 0.1, item: 'A', snap: true }, to: 'S', toAnchor: { x: 0.5, y: 0.9, item: 'S' } },
            { id: 'm5', from: 'B', fromAnchor: 'mid-dock', to: 'S' },
        ] };
        const ys = (c: any) => {
            const g = CM.edgeGeometries(c);
            return ['m1', 'm2', 'm3', 'm4'].map((id) => [Math.round(g[id].y1), Math.round(g[id].y2)]);
        };
        // 元の h での world の高さ: m1 = 15000・m2 = 27000（20040 の外 → 端へ）・m3 = 真ん中 15000・m4 = 3000 → S（h 50 の 0.9 = 45）
        const expected = [[15000, 15000], [20040, 20040], [15000, 15000], [3000, 45]];
        const c = CM.parseCanvas(JSON.stringify(raw)).canvas;
        expect(c.items.map((it: any) => it.h)).toEqual([20040, 20040, 80]);
        expect(ys(c)).toEqual(expected);
        const m4 = CM.findEdge(c, 'm4'), m5 = CM.findEdge(c, 'm5');
        expect(m4.fromAnchor).toMatchObject({ x: 0.5, item: 'A', snap: true });
        expect(m5.fromAnchor).toBe('mid-dock');
        const json = CM.serializeCanvas(c);
        expect(CM.serializeCanvas(CM.parseCanvas(json).canvas)).toBe(json);
        // 貼るときも同じ（新しい版・外のツールの写しの h）
        const dst = CM.createCanvas({ id: 'd' });
        const out: any = {};
        CM.pasteFragment(dst, { items: raw.items, edges: raw.edges }, 0, 0, out);
        expect(dst.items.map((it: any) => it.h)).toEqual([20040, 20040, 80]);
        const g = CM.edgeGeometries(dst);
        expect(out.edges.slice(0, 4).map((id: string) => [Math.round(g[id].y1), Math.round(g[id].y2)])).toEqual(expected);
        expect(CM.findEdge(dst, out.edges[4]).fromAnchor).toBe('mid-dock');
        // 範囲の中の h（今までのファイル）は何も変えない
        const ok = { version: 3, id: 'ok', items: [lifeline('A', 0), lifeline('B', 300)], edges: [{ id: 'm', from: 'A', to: 'B', toAnchor: { x: 0.5, y: 0.3, item: 'B' } }] };
        expect(CM.parseCanvas(JSON.stringify(ok)).canvas.edges).toEqual(ok.edges);
    });

    test('SH-AC-1: 検索の文字に入る区画は形がクラスのときだけ（クラスから形を変えた図形の区画は描かないので当たらない — クラスに戻すと当たる）', () => {
        const c = CM.createCanvas({ id: 's' });
        const k = CM.addItem(c, 'shape', { shape: 'uml-class', text: 'Account' });
        CM.setClassSection(c, k.id, 1, 'secretAttr');
        CM.setClassSection(c, k.id, 2, 'hiddenOp()');
        const texts = () => CM.listSearchEntries(c).map((e: any) => e.text);
        expect(texts()).toEqual(['Account', 'secretAttr', 'hiddenOp()']);
        CM.updateItem(c, k.id, { shape: 'rect' });
        expect(k.sections).toEqual(['Account', 'secretAttr', 'hiddenOp()']);   // 区画は残る（形を戻すと戻る）
        expect(texts()).toEqual(['Account']);
        expect(CM.extractSearchText(c)).toBe('Account');
        CM.updateItem(c, k.id, { shape: 'uml-class' });
        expect(texts()).toEqual(['Account', 'secretAttr', 'hiddenOp()']);
        // 読んだだけの図形（区画を持つ四角）も
        const r = CM.parseCanvas(JSON.stringify({ version: 2, id: 'r', items: [box('a', 0, 0, { text: 'Box', sections: ['Box', '- secret: int', '+ hidden()'] })], edges: [] })).canvas;
        expect(CM.listSearchEntries(r)).toEqual([{ id: 'a', kind: 'item', text: 'Box' }]);
    });
});
