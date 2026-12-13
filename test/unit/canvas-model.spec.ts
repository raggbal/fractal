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

/**
 * spec 20261211-1333-canvas-line-to-line — 線の端を別の線につなぐ（D1 の形・D3 の決め直し・D5 の点にする）。
 * 決まりは線の向き（縦・横・斜め）や形（直線・折れ線・曲線）によらない — 斜めの線・曲線でも確かめる（L-20261211-reference-image-current-vs-target）。
 * 長さの割合はテストの側で形を細かく（4000 に）分けて測る（正典の長さの表 — 64 に分けて曲線の上で求め直す — とは別の測り方）
 */
test.describe('canvas-model line-to-line', () => {
    type P = { x: number; y: number };
    const box = (id: string, x: number, y: number, w = 100, h = 60) => ({ id, type: 'shape', x, y, w, h, text: '', color: 'blue', shape: 'rect' });
    const geo = (c: any, id: string) => CM.edgeGeometries(c, { visibleOnly: true })[id];
    const dist = (a: P, b: P) => Math.hypot(a.x - b.x, a.y - b.y);
    /** 形をなぞる細かい点の並びと、始まりからの長さ */
    const fine = (g: any) => {
        const pts: P[] = CM.edgePathPoints(g, 4000);
        const cum = [0];
        for (let i = 1; i < pts.length; i++) { cum.push(cum[i - 1] + dist(pts[i - 1], pts[i])); }
        return { pts, cum, len: cum[cum.length - 1] };
    };
    /** 形に沿った長さの割合 t の点（テストの側の測り方） */
    const atFraction = (g: any, t: number): P => {
        const f = fine(g), s = t * f.len;
        for (let i = 1; i < f.pts.length; i++) {
            if (f.cum[i] >= s) {
                const seg = f.cum[i] - f.cum[i - 1], k = seg > 0 ? (s - f.cum[i - 1]) / seg : 0;
                return { x: f.pts[i - 1].x + (f.pts[i].x - f.pts[i - 1].x) * k, y: f.pts[i - 1].y + (f.pts[i].y - f.pts[i - 1].y) * k };
            }
        }
        return f.pts[f.pts.length - 1];
    };
    /** 点 p のいちばん近い形の上の所の、始まりからの長さと形からの離れ（テストの側の測り方） */
    const alongOf = (g: any, p: P) => {
        const f = fine(g);
        let best = { s: 0, d: Infinity };
        for (let i = 1; i < f.pts.length; i++) {
            const a = f.pts[i - 1], b = f.pts[i], dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
            const k = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
            const q = { x: a.x + dx * k, y: a.y + dy * k }, d = dist(p, q);
            if (d < best.d) { best = { s: f.cum[i - 1] + Math.sqrt(l2) * k, d }; }
        }
        return { s: best.s, d: best.d, len: f.len };
    };
    /** webview の change() と同じ 1 回の操作: 前の様子をとり、fn で変え、線に付いた端を決め直す（正典 captureLineEnds / settleLineEnds） */
    const op = (c: any, fn: () => void) => { const base = CM.captureLineEnds(c); fn(); CM.settleLineEnds(c, base); };
    const edgeOf = (c: any, id: string) => c.edges.find((e: any) => e.id === id);
    const endPt = (c: any, id: string, which: 'from' | 'to'): P => { const g = geo(c, id); return which === 'from' ? { x: g.x1, y: g.y1 } : { x: g.x2, y: g.y2 }; };

    /** 縦・横・斜めの直線・折れ線（item の間）・曲線（点の間）の 5 本 */
    function targets() {
        const c = CM.parseCanvas(JSON.stringify({ version: 3, id: 'c', title: '', items: [box('a', 0, 700), box('b', 400, 1000)], edges: [
            { id: 'v', fromPoint: { x: 0, y: 100 }, toPoint: { x: 0, y: 500 }, toEnd: 'none' },
            { id: 'h', fromPoint: { x: 100, y: 600 }, toPoint: { x: 500, y: 600 }, toEnd: 'none' },
            { id: 'd', fromPoint: { x: 600, y: 0 }, toPoint: { x: 900, y: 400 }, toEnd: 'none' },
            { id: 'el', from: 'a', to: 'b', route: 'elbow', toEnd: 'none' },
            { id: 'cu', fromPoint: { x: 1000, y: 0 }, toPoint: { x: 1300, y: 300 }, route: 'curve', toEnd: 'none' },
        ] })).canvas;
        return c;
    }

    test('CLL-AC-1: 線に付く端は fromOn / toOn（edge = 相手の線の id・t = 相手の線の形に沿った長さの割合）と今の位置の点の両方を持ち、縦・横・斜めの直線・折れ線・曲線のどれにも付く（version 3 — 点の端と同じ）', () => {
        const c = targets();
        expect(geo(c, 'el').kind).toBe('poly');
        expect(geo(c, 'cu').kind).toBe('cubic');
        const made: Array<{ id: string; target: string; t: number }> = [];
        for (const target of ['v', 'h', 'd', 'el', 'cu']) {
            for (const t of [0, 0.25, 0.5, 0.9, 1]) {
                const m = CM.addEdge(c, null, null, { fromOn: { edge: target, t }, toPoint: { x: -500, y: -500 - made.length } });
                expect(m).not.toBeNull();
                made.push({ id: m.id, target, t });
            }
        }
        // 相手の線が無い・形の違うつながりは足さない（点も無ければ端が無い）
        expect(CM.addEdge(c, null, null, { fromOn: { edge: 'nope', t: 0.5 }, toPoint: { x: 0, y: 0 } })).toBeNull();
        const out = JSON.parse(CM.serializeCanvas(c));
        expect(out.version).toBe(3);
        for (const m of made) {
            const e = out.edges.find((x: any) => x.id === m.id);
            // 書く形: つながり（{ edge, t }）と今の位置の点を一緒に（古い版は点の端として読む）。ファイルのつながりには書いたときの点（x・y —
            // fromPoint と同じ値。古い版での変更を読むときに見分ける — D1 の 2026-12-11 改め）も入れ、中身のモデルには持たない
            expect(e.fromOn).toEqual({ edge: m.target, t: m.t, x: e.fromPoint.x, y: e.fromPoint.y });
            expect(Object.keys(e.fromOn)).toEqual(['edge', 't', 'x', 'y']);
            expect(edgeOf(c, m.id).fromOn).toEqual({ edge: m.target, t: m.t });
            expect(Object.keys(e)).toEqual(['id', 'fromPoint', 'toPoint', 'fromOn']);
            // 点 = 相手の線の形に沿った長さの割合 t の所（直線・折れ線は正確、曲線は細かく分けた長さで 0.5px 以内）・描く線の端もそこ
            const want = atFraction(geo(c, m.target), m.t), tol = m.target === 'cu' ? 0.5 : 1e-6;
            expect(dist(e.fromPoint, want), `${m.target} t=${m.t}`).toBeLessThan(tol);
            expect(dist(endPt(c, m.id, 'from'), want)).toBeLessThan(tol);
        }
        // 折れ線の割合は曲がり角をまたいで長さで数える（真ん中 = 長さの半分の所）
        const elMid = made.find((m) => m.target === 'el' && m.t === 0.5)!;
        const ag = alongOf(geo(c, 'el'), endPt(c, elMid.id, 'from'));
        expect(ag.d).toBeLessThan(1e-6);
        expect(Math.abs(ag.s - ag.len / 2)).toBeLessThan(1e-6);
        // 読み直しても同じ文字列（点は今の位置のまま）
        const text = CM.serializeCanvas(c);
        expect(CM.serializeCanvas(CM.parseCanvas(text).canvas)).toBe(text);
    });

    test('CLL-AC-1: 相手の線が無い・自分を指す・輪（間を挟んでも — 並びによらない）・形の違うつながりは、その端を読んだ点で描き、欄は読み書きで残る。item に付いた端は item が先（古いつながりは外す）', () => {
        const raw = {
            version: 3, id: 'c', title: '', items: [box('a', 0, 0)],
            edges: [
                { id: 'miss', fromPoint: { x: 10, y: 400 }, toPoint: { x: 50, y: 400 }, fromOn: { edge: 'nope', t: 0.5 } },
                { id: 'self', fromPoint: { x: 0, y: 450 }, toPoint: { x: 60, y: 450 }, toOn: { edge: 'self', t: 0.5 } },
                { id: 'p', fromPoint: { x: 100, y: 500 }, toPoint: { x: 150, y: 500 }, fromOn: { edge: 'q', t: 0.5 } },
                { id: 'q', fromPoint: { x: 200, y: 500 }, toPoint: { x: 250, y: 500 }, fromOn: { edge: 'r', t: 0.5 } },
                { id: 'r', fromPoint: { x: 300, y: 500 }, toPoint: { x: 350, y: 500 }, fromOn: { edge: 'p', t: 0.5 } },
                { id: 'ok', fromPoint: { x: 1, y: 1 }, toPoint: { x: 100, y: 700 }, fromOn: { edge: 'p', t: 0 } },
                { id: 'odd', fromPoint: { x: 400, y: 400 }, toPoint: { x: 450, y: 400 }, fromOn: { edge: 7, t: 'x', more: [1] } },
                { id: 'stale', from: 'a', toPoint: { x: 300, y: 300 }, fromOn: { edge: 'ok', t: 0.5 } },
            ],
        };
        const c = CM.fromObject(JSON.parse(JSON.stringify(raw))).canvas;
        // 欄は残る（無い線・自分・輪・形の違う値）。item に付いた端の古いつながりだけ外す
        expect(edgeOf(c, 'miss').fromOn).toEqual({ edge: 'nope', t: 0.5 });
        expect(edgeOf(c, 'self').toOn).toEqual({ edge: 'self', t: 0.5 });
        expect(['p', 'q', 'r'].map((id) => edgeOf(c, id).fromOn.edge)).toEqual(['q', 'r', 'p']);
        expect(edgeOf(c, 'odd').fromOn).toEqual({ edge: 7, t: 'x', more: [1] });
        expect(edgeOf(c, 'stale')).toEqual({ id: 'stale', from: 'a', toPoint: { x: 300, y: 300 } });
        // 点として描く（読んだ点）。輪の 3 本はどれも点 — 輪でない線（ok）は輪の線 p の形の上（p の始まり = p の読んだ点）
        expect(endPt(c, 'miss', 'from')).toEqual({ x: 10, y: 400 });
        expect(endPt(c, 'self', 'to')).toEqual({ x: 60, y: 450 });
        expect(['p', 'q', 'r'].map((id) => endPt(c, id, 'from'))).toEqual([{ x: 100, y: 500 }, { x: 200, y: 500 }, { x: 300, y: 500 }]);
        expect(endPt(c, 'ok', 'from')).toEqual({ x: 100, y: 500 });
        expect(edgeOf(c, 'ok').fromPoint).toEqual({ x: 100, y: 500 });   // 付いた端の点は今の位置に書き直す（つながりが勝つ）
        expect(endPt(c, 'odd', 'from')).toEqual({ x: 400, y: 400 });
        expect(CM.lineEndTargets(c, edgeOf(c, 'ok'))).toEqual({ from: 'p', to: null });
        expect(['miss', 'self', 'p', 'q', 'r', 'odd'].map((id) => CM.lineEndTargets(c, edgeOf(c, id)))).toEqual(Array(6).fill({ from: null, to: null }));
        // 並びを逆にしても同じ（輪は強連結成分で決める — どれが先でも 3 本とも点）
        const rev = JSON.parse(JSON.stringify(raw));
        rev.edges.reverse();
        const c2 = CM.fromObject(rev).canvas;
        for (const id of ['p', 'q', 'r', 'ok', 'miss', 'self', 'odd']) { expect(geo(c2, id)).toEqual(geo(c, id)); }
        // 書き出し → 読み直しでも同じ文字列（欄は消えない）
        const text = CM.serializeCanvas(c);
        expect(JSON.parse(text).version).toBe(3);
        expect(CM.serializeCanvas(CM.parseCanvas(text).canvas)).toBe(text);
        // 輪の線の端を動かすと点の端として動き、つながりの欄を書き直す（D5 — 次に端を動かしたとき）
        CM.moveEdges(c, ['p'], 5, 0);
        expect(edgeOf(c, 'p')).toEqual({ id: 'p', fromPoint: { x: 105, y: 500 }, toPoint: { x: 155, y: 500 } });
        // 輪がほどけた q → r → p（p はもう点）は付く
        expect(CM.lineEndTargets(c, edgeOf(c, 'r'))).toEqual({ from: 'p', to: null });
        // 輪になるつなぎ方はしない（setEdgeEnd — 自分・この線に間を挟んで付いている線）
        expect(CM.setEdgeEnd(c, 'p', 'to', { on: { edge: 'p', t: 0.5 } })).toBeNull();
        expect(CM.setEdgeEnd(c, 'p', 'to', { on: { edge: 'q', t: 0.5 } })).toBeNull();   // q は r に、r は p に付いている
        expect(Object.keys(CM.lineDependents(c, 'p')).sort()).toEqual(['ok', 'p', 'q', 'r']);
    });

    test('CLL-AC-1: 輪のつながり（点として描く端 — S3 の 3-way・手で書いた中身から入る）は、操作で輪がほどけても触っていない線の端を動かさない（描いていた所が相手の線の上ならその所に付き、離れていれば点の端）— 輪の線を動かす・輪の 1 本を消す・輪の端を付け替える（2026-12-11 レビュー）', () => {
        const ring2 = () => CM.fromObject({ version: 3, id: 'c', title: '', items: [], edges: [
            { id: 'A', fromPoint: { x: 0, y: 0 }, toPoint: { x: 100, y: 100 }, toOn: { edge: 'B', t: 0.5 } },
            { id: 'B', fromPoint: { x: 200, y: 0 }, toPoint: { x: 300, y: 300 }, toOn: { edge: 'A', t: 0.5 } },
        ] }).canvas;
        // 輪の端しか無い中身でも操作の前の様子をとる（点として描いている端を覚える）
        let c = ring2();
        expect(CM.captureLineEnds(c)).not.toBeNull();
        expect([endPt(c, 'A', 'to'), endPt(c, 'B', 'to')]).toEqual([{ x: 100, y: 100 }, { x: 300, y: 300 }]);
        // A を動かす: A の輪の端は点として動き（つながりを書き直す — D5）、輪がほどけた B の端は描いていた (300, 300) のまま（A の上に無い — 点の端）
        op(c, () => { CM.moveEdges(c, ['A'], 10, 0); });
        expect(endPt(c, 'A', 'to')).toEqual({ x: 110, y: 100 });
        expect(endPt(c, 'B', 'to')).toEqual({ x: 300, y: 300 });
        expect(edgeOf(c, 'B')).toEqual({ id: 'B', fromPoint: { x: 200, y: 0 }, toPoint: { x: 300, y: 300 } });
        // 輪の端を付け替える（A の終点を点に）: B の端は動かない
        c = ring2();
        op(c, () => { CM.setEdgeEnd(c, 'A', 'to', { point: { x: 50, y: 400 } }); });
        expect(endPt(c, 'B', 'to')).toEqual({ x: 300, y: 300 });
        // 3 本の輪 A → B → C → A の C を消す: A の端は描いていた所のまま。描いていた所が相手の線の上なら、その所に付いたまま（t を決め直す）
        const ring3 = CM.fromObject({ version: 3, id: 'c', title: '', items: [], edges: [
            { id: 'A', fromPoint: { x: 0, y: 0 }, toPoint: { x: 250, y: 50 }, toOn: { edge: 'B', t: 0.5 } },   // (250, 50) は B の上
            { id: 'B', fromPoint: { x: 200, y: 0 }, toPoint: { x: 300, y: 100 }, toOn: { edge: 'C', t: 0.5 } },
            { id: 'C', fromPoint: { x: 400, y: 0 }, toPoint: { x: 500, y: 500 }, toOn: { edge: 'A', t: 0.5 } },
        ] }).canvas;
        expect(endPt(ring3, 'A', 'to')).toEqual({ x: 250, y: 50 });
        const bTo = endPt(ring3, 'B', 'to');
        op(ring3, () => { CM.removeEdges(ring3, ['C']); });
        expect(dist(endPt(ring3, 'A', 'to'), { x: 250, y: 50 })).toBeLessThan(1e-6);
        expect(CM.lineEndTargets(ring3, edgeOf(ring3, 'A'))).toEqual({ from: null, to: 'B' });   // B の上 — 付いたまま
        expect(edgeOf(ring3, 'A').toOn.t).toBeCloseTo(0.5, 9);
        expect(endPt(ring3, 'B', 'to')).toEqual(bTo);   // 消した C に付いていた B の端はその場の点（D5）
        // 付いたままの A は、その後 B を動かすと一緒に動く（ほどけた後は普通のつながり）
        op(ring3, () => { CM.moveEdges(ring3, ['B'], 0, 40); });
        expect(dist(endPt(ring3, 'A', 'to'), { x: 250, y: 90 })).toBeLessThan(1e-6);
    });

    test('CLL-AC-1: 割合 t は丸めずに持つ — Shift で角度をそろえた直線が斜めの線と交わる所（edgeShapeRayHits）に付けた線は、直線も折れ線もちょうどまっすぐ（spec 20261208-1204 の不変条件 — 折れ線は 2 点）。書き出して読み直しても同じ（2026-12-11 レビュー）', () => {
        const c = CM.parseCanvas(JSON.stringify({ version: 3, id: 'c', title: '', items: [box('b', 60, 260, 120, 80)], edges: [
            { id: 'D', fromPoint: { x: 400, y: 100 }, toPoint: { x: 700, y: 520 }, toEnd: 'none' },
        ] })).canvas;
        // 図形 b の真ん中 (120, 300) から横（0°）の直線と D の交わる所: (542.857…, 300) — 割合は 10/21（短い小数にならない）
        const hit = CM.edgeShapeRayHits(geo(c, 'D'), 120, 300, 1, 0)[0];
        expect(hit.y).toBe(300);
        const st = CM.addEdge(c, 'b', null, { toOn: { edge: 'D', t: hit.t } });
        const el = CM.addEdge(c, 'b', null, { toOn: { edge: 'D', t: hit.t }, route: 'elbow' });
        const check = (doc: any) => {
            const gs = geo(doc, st.id), ge = geo(doc, el.id);
            expect(Math.abs(gs.y2 - gs.y1)).toBeLessThan(1e-9);
            expect(gs.y2).toBeCloseTo(300, 9);
            expect(ge.pts).toHaveLength(2);
            expect(Math.abs(ge.pts[1].y - ge.pts[0].y)).toBeLessThan(1e-9);
        };
        check(c);
        expect(edgeOf(c, st.id).toOn.t).toBe(hit.t);
        check(CM.parseCanvas(CM.serializeCanvas(c)).canvas);
    });

    test('CLL-AC-1: 線に付いた端は、折れ線・曲線（自動・手動）とも相手の線と直角に近い向きで出入りする（縦の線に付けた横からの線が縦に入って矢じりが相手と同じ向きにならない — 2026-12-12 ユーザー指摘）。相手の線を延ばした向き（15° 以内）なら今までどおり', () => {
        const c = targets();   // v = 縦（x = 0・y 100〜500）、d = 斜め（(600, 0) → (900, 400)）
        const last2 = (g: any) => [g.pts[g.pts.length - 2], g.pts[g.pts.length - 1]];
        // 自動の折れ線: 縦の線の真ん中（(0, 300)）へ、左下の縦に長く離れた点から（前は縦に入って相手の線に重なった）
        const a = CM.addEdge(c, null, null, { fromPoint: { x: -100, y: 480 }, toOn: { edge: 'v', t: 0.5 }, route: 'elbow' });
        let [p, q] = last2(geo(c, a.id));
        expect(q).toEqual({ x: 0, y: 300 });
        expect(p.y).toBe(300);                   // 最後の区間は横（相手の線と直角）
        expect(p.x).toBeLessThan(0);             // 左（もう片方の端の側）から入る
        // 線の端（t = 0 — 縦の線の上の端）に付けても同じ（前は上から縦に入った — ユーザーの画像の形）
        const b = CM.addEdge(c, null, null, { fromPoint: { x: -150, y: -200 }, toOn: { edge: 'v', t: 0 }, route: 'elbow' });
        [p, q] = last2(geo(c, b.id));
        expect(q).toEqual({ x: 0, y: 100 });
        expect(p.y).toBe(100);
        expect(p.x).toBeLessThan(0);
        // 相手の線を延ばした向き（真上 — なす角 0°）は今までどおり縦につながる（まっすぐな 1 本）
        const s = CM.addEdge(c, null, null, { fromPoint: { x: 0, y: -200 }, toOn: { edge: 'v', t: 0 }, route: 'elbow' });
        expect(geo(c, s.id).pts).toEqual([{ x: 0, y: -200 }, { x: 0, y: 100 }]);
        // 自動の曲線: 端の制御点が相手の線の法線の上（縦の線なら横）
        const k = CM.addEdge(c, null, null, { fromPoint: { x: -100, y: 480 }, toOn: { edge: 'v', t: 0.5 }, route: 'curve' });
        const kg = geo(c, k.id);
        expect(kg.c2y).toBeCloseTo(300, 6);
        expect(kg.c2x).toBeLessThan(0);
        // 斜めの相手の線: 曲線の端の向きは相手の線と直角（向きの内積が 0）
        const kd = CM.addEdge(c, null, null, { fromPoint: { x: 400, y: 400 }, toOn: { edge: 'd', t: 0.5 }, route: 'curve' });
        const dg = geo(c, kd.id), tx = dg.x2 - dg.c2x, ty = dg.y2 - dg.c2y;
        expect(Math.abs((tx * 0.6 + ty * 0.8) / Math.hypot(tx, ty))).toBeLessThan(1e-6);
        // 手動の折れ線: 最後の曲がり点から相手の線へ入る区間も横
        expect(CM.setEdgeManual(c, a.id, true)).not.toBeNull();
        expect(CM.setEdgePoints(c, a.id, [{ x: -100, y: 200 }])).not.toBeNull();
        [p, q] = last2(geo(c, a.id));
        expect(q).toEqual({ x: 0, y: 300 });
        expect(p.y).toBe(300);
        expect(p.x).toBeLessThan(0);
    });

    test('CLL-AC-1: 長い鎖（5000 本 — 並びが逆でも）も呼び出しを深くせずに読み・描き・決め直せ（落ちない）、並びによらず同じ形', () => {
        const edges: any[] = [{ id: 'base', fromPoint: { x: 0, y: 0 }, toPoint: { x: 1000, y: 0 } }];
        for (let i = 0; i < 5000; i++) { edges.push({ id: 'c' + i, fromPoint: { x: 0, y: 0 }, toPoint: { x: i, y: 100 + i }, fromOn: { edge: i ? 'c' + (i - 1) : 'base', t: 0.5 } }); }
        const fwd = CM.fromObject({ version: 3, id: 'f', title: '', items: [], edges: JSON.parse(JSON.stringify(edges)) }).canvas;
        const rev = CM.fromObject({ version: 3, id: 'r', title: '', items: [], edges: JSON.parse(JSON.stringify(edges)).reverse() }).canvas;
        const gf = geo(fwd, 'c4999'), gr = geo(rev, 'c4999');
        expect([gr.x1, gr.y1]).toEqual([gf.x1, gf.y1]);
        expect(edgeOf(rev, 'c4999').fromPoint).toEqual(edgeOf(fwd, 'c4999').fromPoint);
        op(rev, () => { CM.setEdgeEnd(rev, 'base', 'to', { point: { x: 2000, y: 0 } }); });
        expect(endPt(rev, 'c0', 'from')).toEqual({ x: 500, y: 0 });   // 始点が動かない — 同じ所（その先の鎖も変わらない）
        expect([geo(rev, 'c4999').x1, geo(rev, 'c4999').y1]).toEqual([gf.x1, gf.y1]);
    });

    test('CLL-AC-3: 相手の線の片方の端だけを動かす（伸ばす・縮める・向きを変える）と、付いた端は動かなかった端からの線に沿った距離のまま — 縦・横・斜めの直線・折れ線・曲線、始点の側・終点の側のどちらでも。新しい長さより遠ければ動いた端へ', () => {
        type Case = { target: string; which: 'from' | 'to'; to: P | { item: string; dx: number; dy: number } };
        const cases: Case[] = [
            { target: 'v', which: 'to', to: { x: 0, y: 900 } },          // 縦を下へ伸ばす
            { target: 'v', which: 'from', to: { x: 0, y: -300 } },       // 縦を上へ伸ばす（始点の側）
            { target: 'h', which: 'to', to: { x: 300, y: 900 } },        // 横の向きを変える
            { target: 'd', which: 'to', to: { x: 1200, y: 800 } },       // 斜めを同じ向きに伸ばす
            { target: 'd', which: 'from', to: { x: 300, y: 100 } },      // 斜めの始点の側で向きを変える
            { target: 'el', which: 'to', to: { item: 'b', dx: 300, dy: 250 } },   // 折れ線の終点の item を動かす
            { target: 'cu', which: 'to', to: { x: 1500, y: 700 } },      // 曲線の終点を動かす
            { target: 'cu', which: 'from', to: { x: 900, y: -200 } },    // 曲線の始点を動かす
        ];
        for (const k of cases) {
            for (const t of [0.3, 0.8]) {
                const c = targets();
                const m = CM.addEdge(c, null, null, { fromOn: { edge: k.target, t }, toPoint: { x: -800, y: -800 } });
                const g0 = geo(c, k.target), p0 = endPt(c, m.id, 'from'), a0 = alongOf(g0, p0);
                const fixedS0 = k.which === 'to' ? a0.s : a0.len - a0.s;   // 動かさない端からの長さ
                op(c, () => {
                    if ('item' in k.to) { CM.moveItems(c, [k.to.item], k.to.dx, k.to.dy); } else { CM.setEdgeEnd(c, k.target, k.which, { point: k.to }); }
                });
                const g1 = geo(c, k.target), p1 = endPt(c, m.id, 'from'), a1 = alongOf(g1, p1);
                const label = `${k.target} ${k.which} t=${t}`;
                expect(a1.d, label + ' — 相手の線の上').toBeLessThan(0.5);
                const fixedS1 = k.which === 'to' ? a1.s : a1.len - a1.s;
                expect(Math.abs(fixedS1 - Math.min(fixedS0, a1.len)), label + ' — 動かなかった端からの長さ').toBeLessThan(k.target === 'cu' ? 1 : 1e-6);
                // 付いた線の点もその所（書き出しの前に書き直す）
                expect(dist(JSON.parse(CM.serializeCanvas(c)).edges.find((e: any) => e.id === m.id).fromPoint, p1)).toBeLessThan(1e-5);
            }
        }
        // 新しい長さより遠い: 縦の線 v（長さ 400）の上から 300 の所に付けて、下の端を上へ縮めて長さ 100 にすると、動いた下の端へ寄る
        const c = targets();
        const m = CM.addEdge(c, null, null, { fromOn: { edge: 'v', t: 0.75 }, toPoint: { x: 300, y: 100 } });
        expect(endPt(c, m.id, 'from')).toEqual({ x: 0, y: 400 });
        op(c, () => { CM.setEdgeEnd(c, 'v', 'to', { point: { x: 0, y: 200 } }); });
        expect(endPt(c, m.id, 'from')).toEqual({ x: 0, y: 200 });
        expect(edgeOf(c, m.id).fromOn).toEqual({ edge: 'v', t: 1 });
    });

    test('CLL-AC-3: 直線を同じ向きに伸ばす・縮めると、付いた端は world の位置のまま（シーケンス図 — 生存線の線の下の端を伸ばしてもメッセージは傾かない: 画像 #19。#20 にしない）。斜めの直線でも同じ', () => {
        // 部品の図形（p1・p2）の下の真ん中から下へ引いた生存線の線（l1・l2）と、その間のメッセージ（m1・m2 — 両端とも生存線の線に付く）
        const c = CM.parseCanvas(JSON.stringify({ version: 3, id: 'seq', title: '', items: [box('p1', 50, 0), box('p2', 450, 0)], edges: [
            { id: 'l1', from: 'p1', fromAnchor: { x: 0.5, y: 1, item: 'p1' }, toPoint: { x: 100, y: 500 }, toEnd: 'none', style: 'dashed' },
            { id: 'l2', from: 'p2', fromAnchor: { x: 0.5, y: 1, item: 'p2' }, toPoint: { x: 500, y: 500 }, toEnd: 'none', style: 'dashed' },
        ] })).canvas;
        const m1 = CM.addEdge(c, null, null, { fromOn: { edge: 'l1', t: 0.25 }, toOn: { edge: 'l2', t: 0.25 } });
        const m2 = CM.addEdge(c, null, null, { fromOn: { edge: 'l2', t: 0.5 }, toOn: { edge: 'l1', t: 0.5 } });
        const ys = () => [m1, m2].map((m) => [endPt(c, m.id, 'from').y, endPt(c, m.id, 'to').y]);
        expect(ys()).toEqual([[170, 170], [280, 280]]);
        // l1 の下の端を伸ばす（2 倍）・l2 の下の端を縮める（メッセージより下まで）— メッセージは同じ高さのまま（傾かない）
        op(c, () => { CM.setEdgeEnd(c, 'l1', 'to', { point: { x: 100, y: 940 } }); });
        op(c, () => { CM.setEdgeEnd(c, 'l2', 'to', { point: { x: 500, y: 320 } }); });
        expect(ys().map((p) => p.map((y) => Math.round(y * 1e6) / 1e6))).toEqual([[170, 170], [280, 280]]);
        // 斜めの直線: 始点から 100 の所に付けて、終点を同じ向きに伸ばす → world の位置のまま
        const d = CM.addEdge(c, null, null, { fromPoint: { x: 700, y: 0 }, toPoint: { x: 1000, y: 400 } });
        const md = CM.addEdge(c, null, null, { fromOn: { edge: d.id, t: 0.2 }, toPoint: { x: 1200, y: 0 } });
        const before = endPt(c, md.id, 'from');
        expect(before).toEqual({ x: 760, y: 80 });
        op(c, () => { CM.setEdgeEnd(c, d.id, 'to', { point: { x: 1300, y: 800 } }); });
        expect(dist(endPt(c, md.id, 'from'), before)).toBeLessThan(1e-6);
    });

    test('CLL-AC-3: 相手の線ごと動かす（両端が同じだけ動く — 線を動かす・両端の図形を一緒に動かす）と付いた端も一緒に動く（割合のまま）。両端が違うように動くと割合のまま。相手の線の端が付いた図形だけを動かすと、動かなかった端からの距離のまま', () => {
        const c = CM.parseCanvas(JSON.stringify({ version: 3, id: 'c', title: '', items: [box('a', 0, 0), box('b', 400, 300)], edges: [
            { id: 'free', fromPoint: { x: 0, y: 600 }, toPoint: { x: 300, y: 1000 }, toEnd: 'none' },
            { id: 'ab', from: 'a', to: 'b', route: 'curve' },
            { id: 'ap', from: 'a', toPoint: { x: 50, y: 900 } },
        ] })).canvas;
        const m1 = CM.addEdge(c, null, null, { fromOn: { edge: 'free', t: 0.4 }, toPoint: { x: 700, y: 700 } });
        const m2 = CM.addEdge(c, null, null, { fromOn: { edge: 'ab', t: 0.3 }, toPoint: { x: 900, y: 0 } });
        const m3 = CM.addEdge(c, null, null, { fromOn: { edge: 'ap', t: 0.5 }, toPoint: { x: 400, y: 800 } });
        const p = (id: string) => endPt(c, id, 'from');
        // 線ごと動かす（点の端の線 — 両端が同じだけ）: 付いた端も同じだけ
        const p1 = p(m1.id);
        op(c, () => { CM.moveEdges(c, ['free'], 40, -30); });
        expect(dist(p(m1.id), { x: p1.x + 40, y: p1.y - 30 })).toBeLessThan(1e-6);
        expect(edgeOf(c, m1.id).fromOn.t).toBe(0.4);
        // 両端の図形を一緒に動かす（曲線）: 割合のまま・同じだけ動く
        const p2 = p(m2.id);
        op(c, () => { CM.moveItems(c, ['a', 'b'], -25, 60); });
        expect(dist(p(m2.id), { x: p2.x - 25, y: p2.y + 60 })).toBeLessThan(1e-6);
        expect(edgeOf(c, m2.id).fromOn.t).toBe(0.3);
        // 両端が違うように動く（1 回の操作で両端を付け替える）: 割合のまま
        op(c, () => {
            CM.setEdgeEnd(c, 'free', 'from', { point: { x: -200, y: 500 } });
            CM.setEdgeEnd(c, 'free', 'to', { point: { x: 500, y: 1200 } });
        });
        expect(edgeOf(c, m1.id).fromOn.t).toBe(0.4);
        expect(dist(p(m1.id), atFraction(geo(c, 'free'), 0.4))).toBeLessThan(1e-6);
        // 相手の線（ap — a から点へ）の端が付いた図形 a だけを動かす: 動かなかった端（点）からの距離のまま
        const g0 = geo(c, 'ap'), a0 = alongOf(g0, p(m3.id)), fromEnd0 = a0.len - a0.s;
        op(c, () => { CM.moveItems(c, ['a'], 200, 50); });
        const a1 = alongOf(geo(c, 'ap'), p(m3.id));
        expect(a1.d).toBeLessThan(1e-6);
        expect(Math.abs((a1.len - a1.s) - fromEnd0)).toBeLessThan(1e-6);
    });

    test('CLL-AC-4: 相手の線を消す（線を消す・両端の item を消して線が消える）と付いていた端はその場の点（線は残る — つながりの欄は消す）。写す: 相手の線も写せばつながりも写り（新しい id — 並びの後ろの相手・鎖も）、写さなければその場の点。向きを反対にした相手の線に付いた端は同じ所のまま', () => {
        const c = CM.parseCanvas(JSON.stringify({ version: 3, id: 'c', title: '', items: [box('a', 0, 0, 100, 100), box('b', 400, 0, 100, 100)], edges: [
            { id: 'k', fromPoint: { x: 0, y: 0 }, toPoint: { x: 300, y: 500 }, fromOn: { edge: 'm', t: 0.5 } },   // 相手の m は並びの後ろ
            { id: 'ab', from: 'a', to: 'b' },
            { id: 'm', fromPoint: { x: 0, y: 0 }, toPoint: { x: 250, y: 400 }, fromOn: { edge: 'ab', t: 0.5 } },
            { id: 'free', fromPoint: { x: 600, y: 100 }, toPoint: { x: 600, y: 500 }, toEnd: 'none' },
            { id: 'n', fromPoint: { x: 0, y: 0 }, toPoint: { x: 800, y: 300 }, fromOn: { edge: 'free', t: 0.25 } },
        ] })).canvas;
        const at = (id: string, w: 'from' | 'to' = 'from') => endPt(c, id, w);
        expect(at('m')).toEqual({ x: 250, y: 50 });
        // 写す（ab・m・k — 鎖。k の相手 m は並びの後ろ）→ 貼る: 写しどうしでつながる（新しい id）
        const frag = CM.extractFragment(c, ['a', 'b'], ['m', 'k']);
        expect(frag.edges.map((e: any) => e.id)).toEqual(['k', 'ab', 'm']);
        const out: any = {};
        CM.pasteFragment(c, frag, 1000, 0, out);
        expect(out.edges).toHaveLength(3);
        const [k2, ab2, m2] = out.edges.map((id: string) => edgeOf(c, id));
        expect(k2.fromOn).toEqual({ edge: m2.id, t: 0.5 });
        expect(m2.fromOn).toEqual({ edge: ab2.id, t: 0.5 });
        expect(endPt(c, m2.id, 'from')).toEqual({ x: 1250, y: 50 });
        expect(k2.fromPoint).toEqual(endPt(c, k2.id, 'from'));
        // 付いた線だけを写す → 貼る: 端はその場の点（ずらした所 — つながりの欄は写さない）
        const solo = CM.extractFragment(c, [], ['n']);
        expect(solo.edges[0].fromOn).toBeUndefined();
        expect(solo.edges[0].fromPoint).toEqual({ x: 600, y: 200 });
        const out2: any = {};
        CM.pasteFragment(c, solo, 20, 20, out2);
        expect(edgeOf(c, out2.edges[0])).toEqual({ id: out2.edges[0], fromPoint: { x: 620, y: 220 }, toPoint: { x: 820, y: 320 } });
        // 相手の線（free）を反対にする: n の端は同じ所のまま（割合は 1 − t）
        CM.reverseEdges(c, ['free']);
        expect(at('n')).toEqual({ x: 600, y: 200 });
        expect(edgeOf(c, 'n').fromOn).toEqual({ edge: 'free', t: 0.75 });
        // 相手の線を消す: その場の点（線は残る・つながりの欄は消す）
        CM.removeEdges(c, ['free']);
        expect(edgeOf(c, 'n')).toEqual({ id: 'n', fromPoint: { x: 600, y: 200 }, toPoint: { x: 800, y: 300 } });
        // 両端の item を消す → ab が消える → ab に付いていた m の端はその場の点（m に付いた k はそのまま m に付く）
        const removed = CM.removeItems(c, ['a', 'b']);
        expect(removed).toEqual(['ab']);
        expect(edgeOf(c, 'm')).toEqual({ id: 'm', fromPoint: { x: 250, y: 50 }, toPoint: { x: 250, y: 400 } });
        expect(edgeOf(c, 'k').fromOn).toEqual({ edge: 'm', t: 0.5 });
        expect(endPt(c, 'k', 'from')).toEqual({ x: 250, y: 225 });
        expect(JSON.parse(CM.serializeCanvas(c)).version).toBe(3);
    });

    test('CLL-AC-3: 鎖（A が B に、B が C に）— C の端を変えると B の端が決まりどおりに動き、B の形が変わった分で A の端も決まる（どちらも向き・形によらない）。相手の線の形だけが変わる（直線 → 曲線）ときは割合のまま', () => {
        const c = CM.parseCanvas(JSON.stringify({ version: 3, id: 'c', title: '', items: [], edges: [
            { id: 'C', fromPoint: { x: 0, y: 0 }, toPoint: { x: 300, y: 400 }, toEnd: 'none' },
            { id: 'B', fromPoint: { x: 0, y: 0 }, toPoint: { x: 700, y: 200 }, fromOn: { edge: 'C', t: 0.5 }, toEnd: 'none' },
            { id: 'A', fromPoint: { x: 0, y: 0 }, toPoint: { x: 400, y: 600 }, fromOn: { edge: 'B', t: 0.5 } },
        ] })).canvas;
        expect(endPt(c, 'B', 'from')).toEqual({ x: 150, y: 200 });
        const bMid = endPt(c, 'A', 'from');
        expect(dist(bMid, { x: 425, y: 200 })).toBeLessThan(1e-9);
        // C の終点を同じ向きに伸ばす（始点が動かない）: B の端は world の位置のまま → B の形も変わらない → A もそのまま
        op(c, () => { CM.setEdgeEnd(c, 'C', 'to', { point: { x: 600, y: 800 } }); });
        expect(dist(endPt(c, 'B', 'from'), { x: 150, y: 200 })).toBeLessThan(1e-6);
        expect(dist(endPt(c, 'A', 'from'), bMid)).toBeLessThan(1e-6);
        // C の始点の側で向きを変える: B の端は C の終点（動かない端）からの距離のまま → B は始点だけが動いた → A の端は B の終点からの距離のまま
        const cg0 = geo(c, 'C'), bOnC = alongOf(cg0, endPt(c, 'B', 'from')), cFromEnd = bOnC.len - bOnC.s;
        const bg0 = geo(c, 'B'), aOnB = alongOf(bg0, endPt(c, 'A', 'from')), bFromEnd = aOnB.len - aOnB.s;
        op(c, () => { CM.setEdgeEnd(c, 'C', 'from', { point: { x: -400, y: 500 } }); });
        const b1 = alongOf(geo(c, 'C'), endPt(c, 'B', 'from')), a1 = alongOf(geo(c, 'B'), endPt(c, 'A', 'from'));
        expect(b1.d).toBeLessThan(1e-6);
        expect(Math.abs((b1.len - b1.s) - cFromEnd)).toBeLessThan(1e-6);
        expect(a1.d).toBeLessThan(1e-6);
        expect(a1.len).toBeGreaterThan(bFromEnd);   // 縮めすぎない（寄せない場合を見る）
        expect(Math.abs((a1.len - a1.s) - bFromEnd)).toBeLessThan(1e-6);
        expect(dist(endPt(c, 'A', 'from'), bMid)).toBeGreaterThan(1);   // A の端は B の始点の側の動きで動いた
        // B の形だけを変える（直線 → 曲線 — 両端は動かない）: A は割合のまま（曲線の上の同じ割合の所）
        const tA = edgeOf(c, 'A').fromOn.t;
        op(c, () => { CM.updateEdge(c, 'B', { route: 'curve' }); });
        expect(edgeOf(c, 'A').fromOn.t).toBe(tA);
        expect(dist(endPt(c, 'A', 'from'), atFraction(geo(c, 'B'), tA))).toBeLessThan(0.5);
    });
});

// ── 曲がり点（spec 20261211-1925-canvas-line-bend-points — 正典 canvas-model の「── 曲がり点 ──」）──
test.describe('canvas-model bend points', () => {
    type P = { x: number; y: number };
    const box = (id: string, x: number, y: number, w = 160, h = 100) => ({ id, type: 'shape', x, y, w, h, text: '', color: 'blue', shape: 'rect' });
    const read = (raw: any) => {
        const r = CM.fromObject(JSON.parse(JSON.stringify(raw)));
        expect(r).toMatchObject({ ok: true, readOnly: false });
        return r.canvas;
    };
    const geo = (c: any, id: string) => CM.edgeGeometries(c, { visibleOnly: true })[id];
    const edgeOf = (c: any, id: string) => c.edges.find((e: any) => e.id === id);
    const trace = (g: any, n = 600): P[] => CM.edgePathPoints(g, n);
    const distTo = (pts: P[], p: P) => {
        let best = Infinity;
        for (let i = 1; i < pts.length; i++) {
            const a = pts[i - 1], b = pts[i], dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
            const k = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
            best = Math.min(best, Math.hypot(p.x - (a.x + dx * k), p.y - (a.y + dy * k)));
        }
        return best;
    };
    const maxDev = (a: P[], b: P[]) => Math.max(...a.map((p) => Math.min(...b.map((q) => Math.hypot(p.x - q.x, p.y - q.y)))));
    const orthogonal = (pts: P[]) => pts.every((p, i) => i === 0 || Math.abs(p.x - pts[i - 1].x) < 1e-6 || Math.abs(p.y - pts[i - 1].y) < 1e-6);
    /** 1 回の操作（webview の change と同じ: 前に captureLineEnds・後に settleLineEnds） */
    const op = (c: any, fn: () => void, opts?: any) => { const base = CM.captureLineEnds(c); fn(); CM.settleLineEnds(c, base, opts); };

    test('CBP-AC-1: points（曲がり点）・manual（手動）の読み書き — 既定（点なし・自動）は書かない、知っている形は数にそろえて点の知らない欄も残し、知らない値・形の違う値は残して自動で描く。曲がり点・手動を持つ線（端が item）の canvas は version 2', () => {
        const items = [box('a', 0, 0), box('b', 400, 200)];
        const c = read({
            version: 1, id: 'c', items, edges: [
                { id: 'm', from: 'a', to: 'b', points: [{ x: '300', y: 50, z: 1 }, { x: 300, y: 250 }], manual: true },
                { id: 'auto', from: 'a', to: 'b', route: 'curve', points: [{ x: 10, y: 400 }] },
                { id: 'none', from: 'b', to: 'a', points: [], manual: false },
                { id: 'bad1', from: 'a', to: 'b', points: 'zz', manual: 'yes' },
                { id: 'bad2', from: 'a', to: 'b', points: [{ x: 1 }], manual: true },
            ],
        });
        expect(edgeOf(c, 'm')).toEqual({ id: 'm', from: 'a', to: 'b', points: [{ x: 300, y: 50, z: 1 }, { x: 300, y: 250 }], manual: true });
        expect(edgeOf(c, 'auto')).toEqual({ id: 'auto', from: 'a', to: 'b', route: 'curve', points: [{ x: 10, y: 400 }] });
        expect(edgeOf(c, 'none')).toEqual({ id: 'none', from: 'b', to: 'a' });   // 既定と同じ値は書かない
        expect(edgeOf(c, 'bad1')).toEqual({ id: 'bad1', from: 'a', to: 'b', points: 'zz', manual: 'yes' });   // 知らない値は残す
        expect(edgeOf(c, 'bad2')).toEqual({ id: 'bad2', from: 'a', to: 'b', points: [{ x: 1 }], manual: true });
        expect(c.version).toBe(2);
        expect(CM.isManualEdge(edgeOf(c, 'm'))).toBe(true);
        for (const id of ['auto', 'none', 'bad1', 'bad2']) { expect(CM.isManualEdge(edgeOf(c, id))).toBe(false); }
        // 自動の線・知らない値・形の違う値の線は今の自動の形（同じ線の並びで points / manual を持たない中身と 1px も違わない）
        const stripped = read({ version: 1, id: 'c', items, edges: c.edges.map((e: any) => { const o = { ...e }; delete o.points; delete o.manual; return o; }) });
        for (const id of ['auto', 'none', 'bad1', 'bad2']) { expect(geo(c, id)).toEqual(geo(stripped, id)); }
        const plain = read({ version: 1, id: 'p', items, edges: [{ id: 'x', from: 'a', to: 'b' }] });
        // 書き出し: 欄の並びは toOn の後ろ（points・manual）、曲がり点の線には書いたときの両端（pointsEnds — ファイルの中だけ）
        const text = CM.serializeCanvas(c);
        const wm = JSON.parse(text).edges[0];
        expect(Object.keys(wm)).toEqual(['id', 'from', 'to', 'points', 'manual', 'pointsEnds']);
        // （hash = 書いたときの点の指紋 — 外で点も直したときに 2 回直さない: 2026-12-11 レビューで足した）
        expect(wm.pointsEnds).toEqual({ from: { x: 80, y: 50, item: 'a' }, to: { x: 480, y: 250, item: 'b' }, hash: expect.any(String) });
        // 読み直すと pointsEnds は中身のモデルに持たない（MCP の fractal_get にも出ない）・同じ文字列で書ける
        const back = CM.parseCanvas(text).canvas;
        expect(edgeOf(back, 'm')).toEqual(edgeOf(c, 'm'));
        expect(CM.serializeCanvas(back)).toBe(text);
        // 作る（createEdge / addEdge）: 知らない値は書かない
        expect(CM.createEdge('a', 'b', { points: [{ x: 1, y: 2 }], manual: true })).toMatchObject({ points: [{ x: 1, y: 2 }], manual: true });
        expect(CM.createEdge('a', 'b', { points: 'zz', manual: 'yes' })).toEqual({ id: expect.any(String), from: 'a', to: 'b' });
        // 曲がり点・手動を使っていない canvas は version 1 のまま
        expect(JSON.parse(CM.serializeCanvas(plain)).version).toBe(1);
        // 手動にしただけ（点の無い直線）も 2（rc.8 までは知らない欄を捨てる）
        const c2 = read({ version: 1, id: 'c2', items, edges: [{ id: 's', from: 'a', to: 'b' }] });
        CM.setEdgeManual(c2, 's', true);
        expect(edgeOf(c2, 's')).toEqual({ id: 's', from: 'a', to: 'b', manual: true });
        expect(JSON.parse(CM.serializeCanvas(c2)).version).toBe(2);
    });

    test('CBP-AC-1: 自動の線は points があっても今の形（1px も変わらない — 直線・折れ線・曲線・束も）。手動の線は points を通る: 直線 = 端と点を結ぶ折れ線・曲線 = 点をなめらかに通る（点で向きがつながる）・直角の線 = 直角に折れて角を通る。点の無い手動の線は自動の形と同じ', () => {
        const items = [box('a', 0, 0), box('b', 400, 200)];
        for (const route of [undefined, 'elbow', 'curve']) {
            const base = { id: 'e', from: 'a', to: 'b', ...(route ? { route } : {}) };
            const twin = { id: 'f', from: 'b', to: 'a', ...(route ? { route } : {}) };
            const plain = read({ version: 1, id: 'c', items, edges: [base, twin] });
            const withPts = read({ version: 1, id: 'c', items, edges: [{ ...base, points: [{ x: 10, y: 600 }, { x: -300, y: 20 }] }, twin] });
            expect(geo(withPts, 'e')).toEqual(geo(plain, 'e'));   // 束（A→B と B→A）の自動の形も同じ
            expect(geo(withPts, 'f')).toEqual(geo(plain, 'f'));
            const noPts = read({ version: 1, id: 'c', items, edges: [{ ...base, manual: true }, twin] });
            expect(geo(noPts, 'e')).toEqual(geo(plain, 'e'));     // 点の無い手動の線 = 自動の形
        }
        // 直線: 端（付く位置の無い端は隣の点へ向かう線を箱の縁で切る）と点を結ぶ折れ線
        const st = read({ version: 1, id: 'c', items, edges: [{ id: 'e', from: 'a', to: 'b', manual: true, points: [{ x: 80, y: 400 }, { x: 480, y: 400 }] }] });
        expect(geo(st, 'e').kind).toBe('poly');
        expect(geo(st, 'e').pts).toEqual([{ x: 80, y: 100 }, { x: 80, y: 400 }, { x: 480, y: 400 }, { x: 480, y: 300 }]);
        // 曲線: 点を通り、点の前後で向きがつながる（C1）
        const pts = [{ x: 300, y: 20 }, { x: 250, y: 400 }];
        const cv = read({ version: 1, id: 'c', items, edges: [{ id: 'e', from: 'a', to: 'b', route: 'curve', manual: true, points: pts }] });
        const g = geo(cv, 'e');
        expect(g.kind).toBe('spline');
        expect(g.segs.length).toBe(3);
        for (const p of pts) { expect(distTo(trace(g), p)).toBeLessThan(1e-9); }
        for (let i = 0; i + 1 < g.segs.length; i++) {
            const s = g.segs[i], n = g.segs[i + 1];
            expect([s.x2, s.y2]).toEqual([n.x1, n.y1]);
            const t1 = { x: s.x2 - s.c2x, y: s.y2 - s.c2y }, t2 = { x: n.c1x - n.x1, y: n.c1y - n.y1 };
            expect(Math.abs(t1.x * t2.y - t1.y * t2.x)).toBeLessThan(1e-6 * Math.hypot(t1.x, t1.y) * Math.hypot(t2.x, t2.y) + 1e-9);   // 同じ向き
            expect(t1.x * t2.x + t1.y * t2.y).toBeGreaterThan(0);
        }
        // 両端は自動の曲線と同じ出口（もう片方の端へ向けた辺の真ん中から、その辺の外向きへ — a は右の辺・b は左の辺。2026-12-11 レビュー: 前は
        // 隣の点の向きの辺 — b は下の辺 — で、手動にすると形が跳んだ）
        expect([g.x1, g.y1]).toEqual([160, 50]);
        expect(g.segs[0].c1y).toBe(50);
        expect(g.segs[0].c1x).toBeGreaterThan(160);
        const last = g.segs[g.segs.length - 1];
        expect([last.x2, last.y2]).toEqual([400, 250]);
        expect(last.c2y).toBe(250);
        expect(last.c2x).toBeLessThan(400);
        // 隣の点が出口の後ろ（b の左の辺より右）なら、隣の点へ向けた辺（下の辺）から
        const behind = geo(read({ version: 1, id: 'c', items, edges: [{ id: 'e', from: 'a', to: 'b', route: 'curve', manual: true, points: [{ x: 300, y: 20 }, { x: 500, y: 420 }] }] }), 'e');
        const bl = behind.segs[behind.segs.length - 1];
        expect([bl.x2, bl.y2]).toEqual([480, 300]);
        expect(bl.c2x).toBe(480);
        expect(bl.c2y).toBeGreaterThan(300);
        // 直角の線: どの区間も横か縦で、手で決めた角を通る
        const corners = [{ x: 300, y: 50 }, { x: 300, y: 500 }, { x: 600, y: 500 }];
        const el = read({ version: 1, id: 'c', items, edges: [{ id: 'e', from: 'a', to: 'b', route: 'elbow', manual: true, points: corners }] });
        const ge = geo(el, 'e');
        expect(ge.kind).toBe('poly');
        expect(orthogonal(ge.pts)).toBe(true);
        for (const p of corners) { expect(distTo(ge.pts, p)).toBeLessThan(1e-9); }
        expect(ge.pts[0]).toEqual({ x: 160, y: 50 });
        expect(ge.pts[ge.pts.length - 1]).toEqual({ x: 480, y: 300 });   // b の下の辺の真ん中へ（最後の角の向きの辺 — 角とずれているので直角につなぎ直す）
        // 最後の角（右へ来た）から b へは、来た向きと逆へ戻らずに直角につなぐ（引き返さない）
        const tail = ge.pts.slice(ge.pts.findIndex((p: P) => p.x === 600 && p.y === 500));
        expect(tail[1].x - tail[0].x).toBeGreaterThanOrEqual(0);
    });

    test('CBP-AC-3: 両端が同じだけ動く（両端の item を一緒に動かす・点の端の線を動かす・貼り付けのずらし）と曲がり点も一緒に動き、片方の端だけ・違うように動けば点はその場（直角の線は端と最初 / 最後の点の間を直角でつなぎ直す）。動かした線（slide）の点はその分だけ。自動の線の覚えた点も同じ', () => {
        const items = [box('a', 0, 0), box('b', 400, 200)];
        const c = read({
            version: 3, id: 'c', items, edges: [
                { id: 'el', from: 'a', to: 'b', route: 'elbow', manual: true, points: [{ x: 280, y: 50 }, { x: 280, y: 250 }] },
                { id: 'au', from: 'a', to: 'b', points: [{ x: 0, y: 500 }] },
                { id: 'fr', fromPoint: { x: 0, y: 700 }, toPoint: { x: 400, y: 700 }, manual: true, points: [{ x: 200, y: 800 }] },
            ],
        });
        op(c, () => CM.moveItems(c, ['a', 'b'], 30, -20));
        expect(edgeOf(c, 'el').points).toEqual([{ x: 310, y: 30 }, { x: 310, y: 230 }]);
        expect(edgeOf(c, 'au').points).toEqual([{ x: 30, y: 480 }]);
        expect(edgeOf(c, 'fr').points).toEqual([{ x: 200, y: 800 }]);   // この線の端は動いていない
        // 片方の端だけ: 点はその場・直角につなぎ直す
        op(c, () => CM.moveItems(c, ['b'], 0, 200));
        expect(edgeOf(c, 'el').points).toEqual([{ x: 310, y: 30 }, { x: 310, y: 230 }]);
        const g = geo(c, 'el');
        expect(orthogonal(g.pts)).toBe(true);
        expect(distTo(g.pts, { x: 310, y: 230 })).toBeLessThan(1e-9);
        // 両端が違うように動く: 点はその場
        op(c, () => { CM.moveItems(c, ['a'], 10, 0); CM.moveItems(c, ['b'], 0, 10); });
        expect(edgeOf(c, 'el').points).toEqual([{ x: 310, y: 30 }, { x: 310, y: 230 }]);
        // 点の端の線を線ごと動かす（moveEdges + slide — webview の線のドラッグ・矢印キー）: 点もポインタと一緒
        op(c, () => CM.moveEdges(c, ['fr'], -50, 25), { slide: { fr: { dx: -50, dy: 25 } } });
        expect(edgeOf(c, 'fr')).toMatchObject({ fromPoint: { x: -50, y: 725 }, toPoint: { x: 350, y: 725 }, points: [{ x: 150, y: 825 }] });
        // ドラッグの途中（restart — 動かし始めたときから）: 何度置き直しても積もらない・戻せば元
        const base = CM.captureLineEnds(c);
        for (const d of [10, 40, 0]) {
            CM.moveItems(c, ['a', 'b'], d, 0);
            CM.settleLineEnds(c, base, { restart: true });
            CM.moveItems(c, ['a', 'b'], -d, 0);
        }
        CM.settleLineEnds(c, base, { restart: true });
        expect(edgeOf(c, 'el').points).toEqual([{ x: 310, y: 30 }, { x: 310, y: 230 }]);
        // この操作が点を変えた（足す・動かす）ときは、その点のまま（両端が動いていても決め直さない）
        op(c, () => { CM.moveItems(c, ['a', 'b'], 100, 0); CM.setEdgePoints(c, 'el', [{ x: 1, y: 2 }]); });
        expect(edgeOf(c, 'el').points).toEqual([{ x: 1, y: 2 }]);
        // 貼り付け: 点もずらし分だけ（manual も写る）・向きを反対にすると点の並びも反対（形は同じ）
        const frag = CM.extractFragment(c, [], ['fr']);
        const out: any = {};
        CM.pasteFragment(c, frag, 20, 20, out);
        expect(edgeOf(c, out.edges[0])).toMatchObject({ manual: true, points: [{ x: 170, y: 845 }], fromPoint: { x: -30, y: 745 } });
        const before = trace(geo(c, 'fr'));
        CM.reverseEdges(c, ['fr']);
        expect(edgeOf(c, 'fr').points).toEqual([{ x: 150, y: 825 }]);
        const c3 = read({ version: 3, id: 'c3', items: [], edges: [{ id: 'z', fromPoint: { x: 0, y: 0 }, toPoint: { x: 300, y: 0 }, manual: true, points: [{ x: 100, y: 100 }, { x: 200, y: -100 }] }] });
        const zBefore = trace(geo(c3, 'z'));
        CM.reverseEdges(c3, ['z']);
        expect(edgeOf(c3, 'z').points).toEqual([{ x: 200, y: -100 }, { x: 100, y: 100 }]);
        expect(maxDev(zBefore, trace(geo(c3, 'z')))).toBeLessThan(1e-9);
        expect(before.length).toBeGreaterThan(1);
    });

    test('CBP-AC-3: 手動の線に付いた線（fromOn / toOn の t）は曲がり点を含めた形に沿った長さの割合 — 曲がり点を動かしても割合のまま（付いた端は形の上を付いていく）。直角の線の区間を動かしても同じ', () => {
        const c = read({
            version: 3, id: 'c', items: [], edges: [
                { id: 'p', fromPoint: { x: 0, y: 0 }, toPoint: { x: 200, y: 0 }, manual: true, points: [{ x: 100, y: 100 }] },
                { id: 'q', fromPoint: { x: 0, y: 0 }, fromOn: { edge: 'p', t: 0.25 }, toPoint: { x: 0, y: 300 } },
            ],
        });
        // 形に沿った長さの 4 分の 1 = 最初の区間の真ん中（50, 50）
        expect(edgeOf(c, 'q').fromPoint).toEqual({ x: 50, y: 50 });
        op(c, () => CM.setEdgePoints(c, 'p', [{ x: 100, y: 300 }]));
        expect(edgeOf(c, 'q').fromOn).toEqual({ edge: 'p', t: 0.25 });
        expect(edgeOf(c, 'q').fromPoint).toEqual({ x: 50, y: 150 });
        // 点を足しても割合のまま（形の上の所は形の長さで決まる）
        op(c, () => CM.setEdgePoints(c, 'p', [{ x: 100, y: 300 }, { x: 150, y: 300 }]));
        expect(edgeOf(c, 'q').fromOn.t).toBe(0.25);
        const len = CM.edgeShapeLength(geo(c, 'p'));
        const at = CM.edgeShapePointAt(geo(c, 'p'), 0.25);
        expect(edgeOf(c, 'q').fromPoint).toEqual({ x: Math.round(at.x * 1e6) / 1e6, y: Math.round(at.y * 1e6) / 1e6 });
        expect(len).toBeCloseTo(Math.hypot(100, 300) + 50 + Math.hypot(50, 300), 6);
        // 手動の曲線に付いた線: 形の上（曲がり点を通る曲線の上）
        const cv = read({
            version: 3, id: 'c', items: [], edges: [
                { id: 'p', fromPoint: { x: 0, y: 0 }, toPoint: { x: 400, y: 0 }, route: 'curve', manual: true, points: [{ x: 200, y: 200 }] },
                { id: 'q', fromPoint: { x: 0, y: 0 }, fromOn: { edge: 'p', t: 0.5 }, toPoint: { x: 200, y: 500 } },
            ],
        });
        expect(distTo(trace(geo(cv, 'p'), 2000), edgeOf(cv, 'q').fromPoint)).toBeLessThan(0.01);
    });

    test('CBP-AC-2: 手動 / 自動の切り替え（正典 setEdgeManual）— 手動にしたとき覚えた点が無ければ今の自動の形から（直角 = 今の角・曲線 = 真ん中の点 1 つで形はほぼ同じ・直線 = 点なし — どれも見た目が変わらない）、あれば戻す。自動に戻すと点は覚えたまま。形の違う points の線は手動にしない', () => {
        const items = [box('a', 0, 0), box('b', 400, 200), box('c', 0, 500), box('d', 400, 700)];
        const c = read({ version: 1, id: 'c', items, edges: [{ id: 'el', from: 'a', to: 'b', route: 'elbow' }, { id: 'cv', from: 'd', to: 'c', route: 'curve' }] });
        const elA = geo(c, 'el'), cvA = trace(geo(c, 'cv'));
        CM.setEdgeManual(c, 'el', true);
        CM.setEdgeManual(c, 'cv', true);
        expect(edgeOf(c, 'el').points).toEqual(elA.pts.slice(1, -1));
        expect(geo(c, 'el').pts).toEqual(elA.pts);
        expect(edgeOf(c, 'cv').points.length).toBe(1);
        expect(maxDev(cvA, trace(geo(c, 'cv')))).toBeLessThan(0.5);
        // 束（同じ 2 つの間の線 — 自動の束のずらし）の線も、端は束と同じだけずらして手動の形を作る（直角の線は同じ・曲線はほぼ同じ）
        const bc = read({ version: 1, id: 'b', items, edges: [{ id: 'x', from: 'a', to: 'b', route: 'elbow' }, { id: 'y', from: 'b', to: 'a', route: 'elbow' }, { id: 'u', from: 'c', to: 'd', route: 'curve' }, { id: 'v', from: 'c', to: 'd', route: 'curve' }] });
        const xA = geo(bc, 'x').pts, uA = trace(geo(bc, 'u'));
        CM.setEdgeManual(bc, 'x', true);
        CM.setEdgeManual(bc, 'u', true);
        expect(geo(bc, 'x').pts).toEqual(xA);
        expect(maxDev(uA, trace(geo(bc, 'u')))).toBeLessThan(3);
        const kept = edgeOf(c, 'el').points;
        CM.setEdgeManual(c, 'el', false);
        expect(edgeOf(c, 'el')).toEqual({ id: 'el', from: 'a', to: 'b', route: 'elbow', points: kept });
        expect(geo(c, 'el').pts).toEqual(elA.pts);
        CM.moveItems(c, ['b'], 0, 100);   // 自動の形が変わっても、覚えた点に戻す
        CM.setEdgeManual(c, 'el', true);
        expect(edgeOf(c, 'el').points).toEqual(kept);
        const bad = read({ version: 1, id: 'c', items, edges: [{ id: 'x', from: 'a', to: 'b', points: 'zz' }] });
        expect(CM.setEdgeManual(bad, 'x', true)).toBeNull();
        expect(edgeOf(bad, 'x')).toEqual({ id: 'x', from: 'a', to: 'b', points: 'zz' });
        // 丸（正典 edgeBendHandles）: 手動の直線・曲線 = 点ごとの白い丸と区間ごとの青い点・直角の線 = 区間ごとの青い点だけ・自動の線 = なし
        const h = CM.edgeBendHandles(geo(c, 'el'), edgeOf(c, 'el'));
        expect(h.elbow).toBe(true);
        expect(h.bends).toEqual([]);
        expect(h.mids.length).toBe(geo(c, 'el').pts.length - 1);
        expect(CM.edgeBendHandles(geo(bad, 'x'), edgeOf(bad, 'x'))).toEqual({ elbow: false, bends: [], mids: [] });
        // 直角の線の区間の平行な移動（正典 elbowSegmentPoints）: 角を動かし、端に付いた区間は端の近くに段を足す。直角のまま
        const path = [{ x: 160, y: 50 }, { x: 280, y: 50 }, { x: 280, y: 250 }, { x: 400, y: 250 }];
        expect(CM.elbowSegmentPoints(path, 1, 30, 999)).toEqual([{ x: 310, y: 50 }, { x: 310, y: 250 }]);
        expect(CM.elbowSegmentPoints(path, 0, 999, 40)).toEqual([{ x: 180, y: 50 }, { x: 180, y: 90 }, { x: 280, y: 90 }, { x: 280, y: 250 }]);
        expect(CM.elbowSegmentPoints(path, 2, 0, -30)).toEqual([{ x: 280, y: 50 }, { x: 280, y: 220 }, { x: 380, y: 220 }, { x: 380, y: 250 }]);
        expect(CM.elbowSegmentPoints(path, 3, 0, 0)).toBeNull();
    });

    test('CBP-AC-4: 相手の線の端（始点・終点）に付けた端（fromOn / toOn の end: true — t が 0 / 1）は、相手の線のその端が動けば一緒に動く（伸ばす・縮める・向きを変える）。途中に付けた端は動かなかった端からの距離のまま、途中に付いていて縮められて端へ寄った端は印を持たず、伸ばしてもついていかない', () => {
        const c = read({
            version: 3, id: 'c', items: [], edges: [
                { id: 'L', fromPoint: { x: 0, y: 0 }, toPoint: { x: 300, y: 0 } },
                { id: 'E', fromPoint: { x: 300, y: 0 }, fromOn: { edge: 'L', t: 1, end: true }, toPoint: { x: 300, y: 200 } },
                { id: 'S', fromPoint: { x: 0, y: 0 }, fromOn: { edge: 'L', t: 0, end: true }, toPoint: { x: 0, y: 200 } },
                { id: 'M', fromPoint: { x: 150, y: 0 }, fromOn: { edge: 'L', t: 0.5 }, toPoint: { x: 150, y: 200 } },
            ],
        });
        const moveEnd = (which: 'from' | 'to', p: P) => op(c, () => CM.setEdgeEnd(c, 'L', which, { point: p }));
        // 終点を伸ばす: 終点に付けた E は一緒に・途中の M は始点からの距離（150）のまま
        moveEnd('to', { x: 500, y: 0 });
        expect(edgeOf(c, 'E')).toMatchObject({ fromOn: { edge: 'L', t: 1, end: true }, fromPoint: { x: 500, y: 0 } });
        expect(edgeOf(c, 'M').fromPoint).toEqual({ x: 150, y: 0 });
        // 終点の向きを変える（斜めへ）: E は付いていく
        moveEnd('to', { x: 300, y: 400 });
        expect(edgeOf(c, 'E').fromPoint).toEqual({ x: 300, y: 400 });
        // 始点を動かす: 始点に付けた S は付いていく・E は終点のまま
        moveEnd('from', { x: -100, y: 0 });
        expect(edgeOf(c, 'S').fromPoint).toEqual({ x: -100, y: 0 });
        expect(edgeOf(c, 'E').fromPoint).toEqual({ x: 300, y: 400 });
        // 縮める: 途中の M は動いた端（終点）へ寄る — 印は付かない
        moveEnd('to', { x: -50, y: 0 });
        expect(edgeOf(c, 'M').fromOn).toEqual({ edge: 'L', t: 1 });
        expect(edgeOf(c, 'E').fromPoint).toEqual({ x: -50, y: 0 });
        // また伸ばす: E は付いていき、縮められて端へ寄った M はついていかない（始点からの距離のまま）
        moveEnd('to', { x: 600, y: 0 });
        expect(edgeOf(c, 'E').fromPoint).toEqual({ x: 600, y: 0 });
        expect(edgeOf(c, 'M').fromPoint).toEqual({ x: -50, y: 0 });
        expect(edgeOf(c, 'M').fromOn.end).toBeUndefined();
        // 書き出し・読み直しでも印は残る（古い版は知らない欄として残す — rc.17 の写しは test/unit/canvas-compat-rc9.spec.ts）
        const text = CM.serializeCanvas(c);
        expect(JSON.parse(text).edges.find((e: any) => e.id === 'E').fromOn).toEqual({ edge: 'L', t: 1, x: 600, y: 0, end: true });
        expect(edgeOf(CM.parseCanvas(text).canvas, 'E').fromOn).toEqual({ edge: 'L', t: 1, end: true });
        // 付いた線を動かして（slide）端から離れたら途中に付いた端（印を外す）
        op(c, () => CM.moveEdges(c, ['E'], -100, 0), { slide: { E: { dx: -100, dy: 0 } } });
        expect(edgeOf(c, 'E').fromOn).toEqual({ edge: 'L', t: expect.any(Number) });
        expect(edgeOf(c, 'E').fromOn.t).toBeLessThan(1);
        // 端に付け直す（setEdgeEnd の on — end: true）。t が 0 / 1 でなければ印は書かない
        CM.setEdgeEnd(c, 'E', 'from', { on: { edge: 'L', t: 1, end: true } });
        expect(edgeOf(c, 'E').fromOn).toEqual({ edge: 'L', t: 1, end: true });
        CM.setEdgeEnd(c, 'E', 'from', { on: { edge: 'L', t: 0.5, end: true } });
        expect(edgeOf(c, 'E').fromOn).toEqual({ edge: 'L', t: 0.5 });
        // 手動の線の端に付けた端も、曲がり点を動かしても・その端を動かしても付いていく
        const m = read({
            version: 3, id: 'm', items: [], edges: [
                { id: 'P', fromPoint: { x: 0, y: 0 }, toPoint: { x: 300, y: 0 }, manual: true, points: [{ x: 150, y: 100 }] },
                { id: 'F', fromPoint: { x: 300, y: 0 }, fromOn: { edge: 'P', t: 1, end: true }, toPoint: { x: 300, y: 300 } },
            ],
        });
        op(m, () => CM.setEdgeEnd(m, 'P', 'to', { point: { x: 450, y: 50 } }));
        expect(edgeOf(m, 'F').fromPoint).toEqual({ x: 450, y: 50 });
        op(m, () => CM.setEdgePoints(m, 'P', [{ x: 150, y: 300 }]));
        expect(edgeOf(m, 'F').fromPoint).toEqual({ x: 450, y: 50 });
    });
});

// ── 曲がり点 — 2026-12-11 レビューで直したこと（spec 20261211-1925-canvas-line-bend-points）──
test.describe('canvas-model bend points（2026-12-11 レビュー）', () => {
    type P = { x: number; y: number };
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const RC17 = require('../fixtures/canvas-compat/canvas-model-rc17.js');
    const box = (id: string, x: number, y: number, w = 160, h = 100) => ({ id, type: 'shape', x, y, w, h, text: '', color: 'blue', shape: 'rect' });
    const read = (raw: any) => {
        const r = CM.fromObject(JSON.parse(JSON.stringify(raw)));
        expect(r).toMatchObject({ ok: true, readOnly: false });
        return r.canvas;
    };
    const geo = (c: any, id: string) => CM.edgeGeometries(c, { visibleOnly: true })[id];
    const edgeOf = (c: any, id: string) => c.edges.find((e: any) => e.id === id);
    const op = (c: any, fn: () => void, opts?: any) => { const base = CM.captureLineEnds(c); fn(); CM.settleLineEnds(c, base, opts); };
    const segDist = (pts: P[], p: P) => {
        let best = Infinity;
        for (let i = 1; i < pts.length; i++) {
            const a = pts[i - 1], b = pts[i], dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
            const k = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
            best = Math.min(best, Math.hypot(p.x - (a.x + dx * k), p.y - (a.y + dy * k)));
        }
        return best;
    };
    /** 2 つの形の離れ（両方向 — なぞった点から相手の折れ線への近さの最大） */
    const gap = (g0: any, g1: any) => {
        const a: P[] = CM.edgePathPoints(g0, 128), b: P[] = CM.edgePathPoints(g1, 128);
        return Math.max(Math.max(...a.map((p) => segDist(b, p))), Math.max(...b.map((p) => segDist(a, p))));
    };

    test('CBP-AC-2: 自動の線を手動にしても見た目が変わらない — 乱数の配置（中心・点の端・付く位置・大きさの違う図形・2〜3 本の束）で、曲線は手動の曲線とのずれが小さく（中心はぴったり・点の端と付く位置と大きさの違う図形は 95% が 1px 以内で最大でも 3px・束は 2 本で 4px・3 本で 8px まで）、直角の線は変わらない（図形が近く、自動の折れ線が辺に沿って出る所も）。2026-12-11 レビュー: 出口を隣の点へ向けて選び直していたので、手動にすると 100px を超えて跳んだ', () => {
        let seed = 20261211;
        const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
        const farPos = () => { let p; do { p = { x: Math.round(-900 + rnd() * 1800), y: Math.round(-900 + rnd() * 1800) }; } while (p.x < 220 && p.x > -220 && p.y < 160 && p.y > -160); return p; };
        const anchor = () => { let x, y; do { x = Math.round(rnd() * 10000) / 10000; y = Math.round(rnd() * 10000) / 10000; } while (Math.abs(x - 0.5) <= 0.2 && Math.abs(y - 0.5) <= 0.2); return { x, y }; };
        /** 自動の形と、手動にした形（ids の線を手動に）のずれの並び（小さい順） */
        const sweep = (n: number, gen: () => { items: any[]; edges: any[]; manual?: string[] }) => {
            const out: number[] = [];
            for (let k = 0; k < n; k++) {
                const c = gen();
                const doc = read({ version: 3, id: 'c', items: c.items, edges: c.edges });
                const g0 = CM.edgeGeometries(doc, { visibleOnly: true });
                CM.setEdgesManual(doc, c.manual || [c.edges[0].id], true);
                const g1 = CM.edgeGeometries(doc, { visibleOnly: true });
                out.push(Math.max(...c.edges.map((e: any) => gap(g0[e.id], g1[e.id]))));
            }
            return out.sort((a, b) => a - b);
        };
        const p95 = (s: number[]) => s[Math.floor(s.length * 0.95)];
        for (const route of ['curve', 'elbow']) {
            const center = sweep(120, () => { const p = farPos(); return { items: [box('A', 0, 0), box('B', p.x, p.y)], edges: [{ id: 'e', from: 'A', to: 'B', route }] }; });
            const point = sweep(120, () => { const p = farPos(); return { items: [box('A', 0, 0)], edges: [{ id: 'e', from: 'A', toPoint: p, route }] }; });
            const anchored = sweep(160, () => {
                const p = farPos(), a = anchor(), b = anchor();
                return { items: [box('A', 0, 0), box('B', p.x, p.y)], edges: [{ id: 'e', from: 'A', to: 'B', route, fromAnchor: { ...a, item: 'A' }, ...(rnd() < 0.5 ? { toAnchor: { ...b, item: 'B' } } : {}) }] };
            });
            const sizes = sweep(120, () => {
                const A = box('A', 0, 0, 40 + Math.round(rnd() * 300), 30 + Math.round(rnd() * 200));
                let B;
                do { B = box('B', Math.round(-700 + rnd() * 1400), Math.round(-600 + rnd() * 1200), 40 + Math.round(rnd() * 300), 30 + Math.round(rnd() * 200)); }
                while (B.x < A.x + A.w + 20 && B.x + B.w > A.x - 20 && B.y < A.y + A.h + 20 && B.y + B.h > A.y - 20);
                return { items: [A, B], edges: [{ id: 'e', from: 'A', to: 'B', route }] };
            });
            const bundle2 = sweep(120, () => { const p = farPos(); return { items: [box('A', 0, 0), box('B', p.x, p.y)], edges: [{ id: 'e', from: 'A', to: 'B', route }, { id: 'f', from: 'B', to: 'A', route }], manual: ['e', 'f'] }; });
            const bundle3 = sweep(120, () => {
                const p = farPos();
                return { items: [box('A', 0, 0), box('B', p.x, p.y)], edges: [{ id: 'e', from: 'A', to: 'B', route }, { id: 'f', from: 'B', to: 'A', route }, { id: 'g', from: 'A', to: 'B', route }], manual: ['e', 'f', 'g'] };
            });
            if (route === 'elbow') {
                // 直角の線は今の角が点になり、形は変わらない（どの配置でも — 束も）
                for (const s of [center, point, anchored, sizes, bundle2, bundle3]) { expect(s[s.length - 1]).toBeLessThan(1e-3); }
            } else {
                expect(center[center.length - 1]).toBeLessThan(0.01);   // 左右が同じ形 — ぴったり
                for (const s of [point, anchored, sizes]) {
                    expect(p95(s)).toBeLessThan(1);
                    expect(s[s.length - 1]).toBeLessThan(3);
                }
                expect(bundle2[bundle2.length - 1]).toBeLessThan(4);
                expect(bundle3[bundle3.length - 1]).toBeLessThan(8);
            }
        }
        // 図形が近く、自動の折れ線が出口の辺に沿って出る所（レビューの例 A(0,0,301×182)・B(275,202,161×121) と、その横・付く位置）: 直角の線は変わらない
        for (const x of [-200, -100, 0, 100, 200, 275, 350, 450]) {
            for (const y of [200, 202, 204]) {
                for (const fromAnchor of [undefined, { x: 0.8, y: 1, item: 'A' }]) {
                    const doc = read({ version: 3, id: 'c', items: [box('A', 0, 0, 301, 182), box('B', x, y, 161, 121)], edges: [{ id: 'e', from: 'A', to: 'B', route: 'elbow', ...(fromAnchor ? { fromAnchor } : {}) }] });
                    const before = geo(doc, 'e');
                    CM.setEdgeManual(doc, 'e', true);
                    expect(gap(before, geo(doc, 'e'))).toBeLessThan(1e-3);
                }
            }
        }
    });

    test('CBP-AC-2: 手動の曲線の両端は自動の曲線と同じ出口（もう片方の端へ向けた辺）から出て、隣の点が出口の後ろ（箱の中・反対の側）にあるときだけ隣の点の側の辺から出る。点の端も同じ（もう片方の端の向き — 後ろなら隣の点の向き）', () => {
        const items = [box('a', 0, 0), box('b', 600, 0)];
        const shape = (pts: P[], extra: any = {}) => geo(read({ version: 1, id: 'c', items, edges: [{ id: 'e', from: 'a', to: 'b', route: 'curve', manual: true, points: pts, ...extra }] }), 'e');
        // 点が上にあっても前（a の右の辺の向き）なら右の辺から
        let g = shape([{ x: 300, y: -300 }]);
        expect([g.x1, g.y1]).toEqual([160, 50]);
        expect([g.segs[0].c1x > 160, g.segs[0].c1y]).toEqual([true, 50]);
        // 点が a の後ろ（左）なら、その側の辺（左）から
        g = shape([{ x: -200, y: 40 }, { x: 300, y: 300 }]);
        expect([g.x1, g.y1]).toEqual([0, 50]);
        expect(g.segs[0].c1x).toBeLessThan(0);
        // 点の端: もう片方の端の向き（横）— 隣の点が上でも前なら横から
        const pe = geo(read({ version: 3, id: 'c', items: [], edges: [{ id: 'e', fromPoint: { x: 0, y: 0 }, toPoint: { x: 600, y: 100 }, route: 'curve', manual: true, points: [{ x: 100, y: -300 }] }] }), 'e');
        expect(pe.segs[0].c1y).toBe(0);
        expect(pe.segs[0].c1x).toBeGreaterThan(0);
    });

    test('CBP-AC-3: 線ごと動かした（slide）線のうち、両端とも線・図形に付いた手動の線の曲がり点は両端の動きで決める — 平行な 2 本の線の間の直角の線は、付いた端が滑った分（縦だけ）だけ点も動いて形が崩れない。ポインタと一緒に動く点の端を持つ線は点もポインタと一緒（片方が図形に付いていても — 動かしたのは線）。2026-12-11 レビュー: 点だけがポインタと一緒に動いて縦の段が横へずれた', () => {
        const mk = () => read({
            version: 3, id: 'c', items: [box('a', -500, 100)], edges: [
                { id: 'L1', fromPoint: { x: 0, y: 0 }, toPoint: { x: 0, y: 1000 }, toEnd: 'none' },
                { id: 'L2', fromPoint: { x: 400, y: 0 }, toPoint: { x: 400, y: 1000 }, toEnd: 'none' },
                { id: 'M', fromPoint: { x: 0, y: 200 }, toPoint: { x: 400, y: 300 }, fromOn: { edge: 'L1', t: 0.2 }, toOn: { edge: 'L2', t: 0.3 }, route: 'elbow', manual: true, points: [{ x: 200, y: 200 }, { x: 200, y: 300 }] },
                { id: 'H', from: 'a', toPoint: { x: -100, y: 600 }, manual: true, points: [{ x: -200, y: 700 }] },
            ],
        });
        // ドラッグ（webview と同じ — moveEdges + 動かし始めから決め直す settleLineEnds(restart, slide)）を 2 回置き直す
        const c = mk(), before = geo(c, 'M').pts, base = CM.captureLineEnds(c), eb = { H: { to: { x: -100, y: 600 } } };
        for (const [dx, dy] of [[20, 10], [50, 40]]) {
            CM.moveEdges(c, ['M', 'H'], dx, dy, eb);
            CM.settleLineEnds(c, base, { restart: true, slide: { M: { dx, dy }, H: { dx, dy } } });
        }
        expect(edgeOf(c, 'M').points).toEqual([{ x: 200, y: 240 }, { x: 200, y: 340 }]);
        expect(geo(c, 'M').pts).toEqual(before.map((p: P) => ({ x: p.x, y: p.y + 40 })));
        expect(edgeOf(c, 'H').points).toEqual([{ x: -150, y: 740 }]);
        // 矢印キー（restart + points — 1 回の操作）でも同じ
        const k = mk();
        op(k, () => CM.moveEdges(k, ['M', 'H'], 50, 40), { restart: true, points: true, slide: { M: { dx: 50, dy: 40 }, H: { dx: 50, dy: 40 } } });
        expect(edgeOf(k, 'M').points).toEqual([{ x: 200, y: 240 }, { x: 200, y: 340 }]);
        expect(edgeOf(k, 'H').points).toEqual([{ x: -150, y: 740 }]);
    });

    test('CBP-AC-3: 曲がり点の決め直しは線ごとに、その線の端が決まってから（相手の線が先の順 — 線の並びによらない）— 手動の線 L に付いた手動の線 M が並びで L より前でも、両端の図形を一緒に動かすと M の点も同じだけ動く（1 回の操作・ドラッグの途中とも）。手動の L に付いた M に付いた N の割合は、L の点を動かした後の M の長さで決まり（D3 — 動かなかった端からの距離）、M の付いた端の点もすぐ今の位置（2026-12-11 レビュー）', () => {
        const L = { id: 'L', from: 'a', to: 'b', manual: true, points: [{ x: 300, y: 400 }] };
        const Me = { id: 'M', fromPoint: { x: 0, y: 0 }, fromOn: { edge: 'L', t: 0.5 }, to: 'c', manual: true, points: [{ x: 700, y: 700 }] };
        const items = [box('a', 0, 0), box('b', 400, 0), box('c', 800, 600)];
        for (const edges of [[Me, L], [L, Me]]) {
            const c = read({ version: 3, id: 'x', items, edges });
            op(c, () => CM.moveItems(c, ['a', 'b', 'c'], 100, 0));
            expect(edgeOf(c, 'L').points).toEqual([{ x: 400, y: 400 }]);
            expect(edgeOf(c, 'M').points).toEqual([{ x: 800, y: 700 }]);
            const d = read({ version: 3, id: 'x', items, edges });
            const base = CM.captureLineEnds(d);
            CM.moveItems(d, ['a', 'b', 'c'], 100, 0);
            CM.settleLineEnds(d, base, { restart: true });
            expect(edgeOf(d, 'M').points).toEqual([{ x: 800, y: 700 }]);
        }
        // 鎖: L（a→b、手動・点 (280, 300)）← M（L の真ん中から c へ）← N（M の 4 分の 3 の所から点へ）。a・b を上へ 100 動かす
        const ch = read({
            version: 3, id: 'x', items: [box('a', 0, 0), box('b', 400, 0), box('c', 200, 800)], edges: [
                { id: 'L', from: 'a', to: 'b', manual: true, points: [{ x: 280, y: 300 }] },
                { id: 'M', fromPoint: { x: 0, y: 0 }, fromOn: { edge: 'L', t: 0.5 }, to: 'c' },
                { id: 'N', fromPoint: { x: 0, y: 0 }, fromOn: { edge: 'M', t: 0.75 }, toPoint: { x: 600, y: 600 } },
            ],
        });
        const lenM = () => CM.edgeShapeLength(geo(ch, 'M'));
        const fromC = () => (1 - edgeOf(ch, 'N').fromOn.t) * lenM();
        expect(fromC()).toBeCloseTo(125, 6);
        op(ch, () => CM.moveItems(ch, ['a', 'b'], 0, -100));
        expect(edgeOf(ch, 'L').points).toEqual([{ x: 280, y: 200 }]);
        expect(edgeOf(ch, 'M').fromPoint).toEqual({ x: 280, y: 200 });   // 中身の点もすぐ今の位置
        expect(fromC()).toBeCloseTo(125, 6);                              // c からの距離のまま（M の始点の側だけ動いた）
        expect(edgeOf(ch, 'N').fromPoint).toEqual({ x: 280, y: 675 });
    });

    test('CBP-AC-4: 相手の線の端に付けた端の印（end）は、付いた線をドラッグで滑らせて端から離し、同じドラッグのうちに端へ戻して離すと付いたまま（離した位置で決まる — 道すじによらない）。その後、相手の線のその端を伸ばすと付いていく（2026-12-11 レビュー）', () => {
        const c = read({
            version: 3, id: 'c', items: [], edges: [
                { id: 'L', fromPoint: { x: 0, y: 0 }, toPoint: { x: 300, y: 0 } },
                { id: 'E', fromPoint: { x: 300, y: 0 }, fromOn: { edge: 'L', t: 1, end: true }, toPoint: { x: 300, y: 200 } },
            ],
        });
        const base = CM.captureLineEnds(c), eb = { E: { to: { x: 300, y: 200 } } };
        const frame = (dx: number) => { CM.moveEdges(c, ['E'], dx, 0, eb); CM.settleLineEnds(c, base, { restart: true, slide: { E: { dx, dy: 0 } } }); };
        frame(-100);
        expect(edgeOf(c, 'E').fromOn.end).toBeUndefined();   // 途中: 端から離れた
        frame(0);
        expect(edgeOf(c, 'E').fromOn).toEqual({ edge: 'L', t: 1, end: true });
        op(c, () => CM.setEdgeEnd(c, 'L', 'to', { point: { x: 600, y: 0 } }));
        expect(edgeOf(c, 'E').fromPoint).toEqual({ x: 600, y: 0 });
        // 離れたまま離したら印は外れる（途中に付いた端 — 伸ばしてもついていかない）
        const b2 = CM.captureLineEnds(c), eb2 = { E: { to: { x: 600, y: 200 } } };
        CM.moveEdges(c, ['E'], -100, 0, eb2);
        CM.settleLineEnds(c, b2, { restart: true, slide: { E: { dx: -100, dy: 0 } } });
        expect(edgeOf(c, 'E').fromOn.end).toBeUndefined();
    });

    test('CBP-AC-2: 選んだ線をまとめて手動にする（正典 setEdgesManual — 変える前の形から 1 つの道具で。1 本ずつと同じ点・2000 本で 500ms 以内）。自動にするのは手動で描いている線だけ（知らない値の manual・形の違う points の線は変えない — 新しい版の値を消さない）', () => {
        const items: any[] = [], edges: any[] = [];
        for (let i = 0; i < 1000; i++) { items.push(box('i' + i, (i % 40) * 300, Math.floor(i / 40) * 300)); }
        for (let j = 0; j < 2000; j++) {
            const a = j % 1000, b = (j * 7 + 1) % 1000;
            if (a !== b) { edges.push({ id: 'e' + j, from: 'i' + a, to: 'i' + b, route: j % 2 ? 'elbow' : 'curve' }); }
        }
        const big = read({ version: 2, id: 'b', items, edges });
        const t0 = Date.now();
        CM.setEdgesManual(big, big.edges.map((e: any) => e.id), true);
        expect(Date.now() - t0).toBeLessThan(500);
        expect(big.edges.every((e: any) => CM.isManualEdge(e))).toBe(true);
        // 1 本ずつ（setEdgeManual）と同じ点
        const small = { version: 2, id: 's', items: items.slice(0, 40), edges: edges.filter((e: any) => Number(e.from.slice(1)) < 40 && Number(e.to.slice(1)) < 40) };
        const one = read(small), all = read(small);
        one.edges.forEach((e: any) => CM.setEdgeManual(one, e.id, true));
        CM.setEdgesManual(all, all.edges.map((e: any) => e.id), true);
        expect(all.edges).toEqual(one.edges);
        // 自動にする: 手動で描いている線だけ manual を消す
        const u = read({ version: 1, id: 'u', items: [box('a', 0, 0), box('b', 400, 0)], edges: [
            { id: 'm', from: 'a', to: 'b', manual: true, points: [{ x: 200, y: 200 }] },
            { id: 'y', from: 'a', to: 'b', manual: 'yes' },
            { id: 'z', from: 'a', to: 'b', manual: true, points: 'zz' },
        ] });
        CM.setEdgesManual(u, ['m', 'y', 'z'], false);
        expect(edgeOf(u, 'm')).toEqual({ id: 'm', from: 'a', to: 'b', points: [{ x: 200, y: 200 }] });
        expect(edgeOf(u, 'y')).toEqual({ id: 'y', from: 'a', to: 'b', manual: 'yes' });
        expect(edgeOf(u, 'z')).toEqual({ id: 'z', from: 'a', to: 'b', manual: true, points: 'zz' });
        expect(CM.setEdgeManual(u, 'y', false)).toBe(edgeOf(u, 'y'));
        expect(edgeOf(u, 'y').manual).toBe('yes');
    });

    test('CBP-AC-1: 曲がり点を動かす・足す・消す（正典 setEdgePoints）と、点ごとのこの版が知らない欄（新しい版の欄）は残る（渡した点の欄 — webview は元の点を写して x・y だけ変える）。直角の線の区間を区間に沿ってだけ動かしても点は作らない（elbowSegmentPoints が null — 形は変わらない）', () => {
        const c = read({ version: 3, id: 'c', items: [], edges: [{ id: 'p', fromPoint: { x: 0, y: 0 }, toPoint: { x: 400, y: 0 }, manual: true, points: [{ x: 100, y: 100, z: 1 }, { x: 300, y: 100, w: 'k' }] }] });
        const pts = edgeOf(c, 'p').points.map((q: any) => ({ ...q }));
        pts[1] = { ...pts[1], x: 320, y: 140 };                         // 動かす
        CM.setEdgePoints(c, 'p', [pts[0], { x: 200, y: 50 }, pts[1]]);   // 足す
        expect(edgeOf(c, 'p').points).toEqual([{ x: 100, y: 100, z: 1 }, { x: 200, y: 50 }, { x: 320, y: 140, w: 'k' }]);
        CM.setEdgePoints(c, 'p', edgeOf(c, 'p').points.filter((q: any, i: number) => i !== 1));   // 消す
        expect(edgeOf(c, 'p').points).toEqual([{ x: 100, y: 100, z: 1 }, { x: 320, y: 140, w: 'k' }]);
        const path = [{ x: 160, y: 50 }, { x: 280, y: 50 }, { x: 280, y: 250 }, { x: 400, y: 250 }];
        expect(CM.elbowSegmentPoints(path, 1, 0, 80)).toBeNull();    // 縦の区間を縦に
        expect(CM.elbowSegmentPoints(path, 0, 60, 0)).toBeNull();    // 横の区間（端に付いた）を横に — 同じ点を足さない
        expect(CM.elbowSegmentPoints(path, 1, 30, 80)).toEqual([{ x: 310, y: 50 }, { x: 310, y: 250 }]);
    });

    test('CBP-AC-1: 外の道具が図と曲がり点を一緒にずらした・向きを反対にして点の並びも反対にした中身（pointsEnds はそのまま）は、読むときに 2 回直さない（pointsEnds.hash — 書いたときの点の指紋と今の点が違えば直さない）。古い版（点に触らない）が図をずらした・反対にした中身は今までどおり直す', () => {
        const text = CM.serializeCanvas(read({ version: 2, id: 'c', items: [box('a', 0, 0, 100, 100), box('b', 600, 0, 100, 100)], edges: [{ id: 'E', from: 'a', to: 'b', manual: true, points: [{ x: 200, y: 300 }, { x: 400, y: 300 }] }] }));
        // 外の道具: items と points を (+100, +50) ずらす → 書いたまま
        const raw = JSON.parse(text);
        raw.items.forEach((it: any) => { it.x += 100; it.y += 50; });
        raw.edges[0].points.forEach((p: any) => { p.x += 100; p.y += 50; });
        expect(edgeOf(CM.parseCanvas(JSON.stringify(raw)).canvas, 'E').points).toEqual([{ x: 300, y: 350 }, { x: 500, y: 350 }]);
        // 手で向きを反対にし、点の並びも反対にした → 書いたまま（もう一度反対にしない）
        const raw2 = JSON.parse(text);
        [raw2.edges[0].from, raw2.edges[0].to] = [raw2.edges[0].to, raw2.edges[0].from];
        raw2.edges[0].points.reverse();
        expect(edgeOf(CM.parseCanvas(JSON.stringify(raw2)).canvas, 'E').points).toEqual([{ x: 400, y: 300 }, { x: 200, y: 300 }]);
        // 古い版（点に触らない）: items だけずらした → 点も同じだけ・from / to だけ入れ替えた → 点の並びを反対に
        const raw3 = JSON.parse(text);
        raw3.items.forEach((it: any) => { it.x += 100; it.y += 50; });
        expect(edgeOf(CM.parseCanvas(JSON.stringify(raw3)).canvas, 'E').points).toEqual([{ x: 300, y: 350 }, { x: 500, y: 350 }]);
        const raw4 = JSON.parse(text);
        [raw4.edges[0].from, raw4.edges[0].to] = [raw4.edges[0].to, raw4.edges[0].from];
        expect(edgeOf(CM.parseCanvas(JSON.stringify(raw4)).canvas, 'E').points).toEqual([{ x: 400, y: 300 }, { x: 200, y: 300 }]);
    });

    test('CBP-AC-3: 中のクリップボードの断片にも曲がり点の線の写したときの両端（pointsEnds）が入る — この版で写して古い版（rc.17）で貼った線は、この版で開くと点も貼り付けのずれの分だけ動き、古い版で両端の図形を動かしてから写した断片をこの版で貼ると、点を直してから貼る（2026-12-11 レビュー）', () => {
        const mk = () => read({ version: 2, id: 'c', items: [box('a', 0, 0, 100, 100), box('b', 600, 0, 100, 100)], edges: [{ id: 'E', from: 'a', to: 'b', manual: true, points: [{ x: 300, y: 300 }] }] });
        const frag = JSON.parse(JSON.stringify(CM.extractFragment(mk(), ['a', 'b'], [])));
        expect(frag.edges[0].pointsEnds).toMatchObject({ from: { x: 50, y: 50, item: 'a' }, to: { x: 650, y: 50, item: 'b' } });
        // この版の断片を rc.17 が貼る（rc.17 は点を知らない — ずらさない）→ この版で開く
        const dst = RC17.parseCanvas(JSON.stringify({ version: 1, id: 'd', items: [], edges: [] }));
        RC17.pasteFragment(dst.canvas, frag, 20, 20);
        const back = CM.parseCanvas(RC17.serializeCanvas(dst.canvas)).canvas;
        expect(back.items.map((i: any) => [i.x, i.y])).toEqual([[20, 20], [620, 20]]);
        expect(back.edges[0].points).toEqual([{ x: 320, y: 320 }]);
        // rc.17 で両端の図形を (0, 100) 動かしてから写した断片（点は古いまま・pointsEnds も古いまま）をこの版で貼る: 点も 100 下・貼り付けの 20
        const r17 = RC17.parseCanvas(CM.serializeCanvas(mk()));
        RC17.moveItems(r17.canvas, ['a', 'b'], 0, 100);
        const f17 = JSON.parse(JSON.stringify(RC17.extractFragment(r17.canvas, ['a', 'b'])));
        const here = mk(), out: any = {};
        CM.pasteFragment(here, f17, 20, 20, out);
        expect(edgeOf(here, out.edges[0]).points).toEqual([{ x: 320, y: 420 }]);
        // この版で写してこの版で貼る: ずらし分だけ（今までどおり）
        const own = mk(), o2: any = {};
        CM.pasteFragment(own, CM.extractFragment(own, ['a', 'b'], []), 20, 20, o2);
        expect(edgeOf(own, o2.edges[0]).points).toEqual([{ x: 320, y: 320 }]);
        expect(edgeOf(own, o2.edges[0]).pointsEnds).toBeUndefined();   // 中身のモデルには持たない
    });

    test('CBP-AC-2: 端の隣の点（正典 edgeEndNeighbor — Shift でそろえる基準）は、曲がり点のある手動の線なら隣の曲がり点、ほか（自動の線・点の無い手動の線）はもう片方の端の基準の点', () => {
        const c = read({ version: 1, id: 'c', items: [box('a', 0, 0), box('b', 400, 300)], edges: [
            { id: 'm', from: 'a', to: 'b', manual: true, points: [{ x: 200, y: 0 }, { x: 300, y: 100 }] },
            { id: 'au', from: 'a', to: 'b', points: [{ x: 200, y: 0 }] },
            { id: 'np', from: 'a', to: 'b', manual: true },
        ] });
        expect(CM.edgeEndNeighbor(c, edgeOf(c, 'm'), 'from')).toEqual({ x: 200, y: 0 });
        expect(CM.edgeEndNeighbor(c, edgeOf(c, 'm'), 'to')).toEqual({ x: 300, y: 100 });
        expect(CM.edgeEndNeighbor(c, edgeOf(c, 'au'), 'from')).toEqual({ x: 480, y: 350 });
        expect(CM.edgeEndNeighbor(c, edgeOf(c, 'np'), 'to')).toEqual({ x: 80, y: 50 });
    });
});

// spec 20261212-1730-canvas-zorder-step-frame-fill D3: 1 つ前へ / 1 つ後ろへ（正典 canvas-model の bringForward / sendBackward / canBringForward /
// canSendBackward）。重なっている item だけを数えて同じレイヤーの中で 1 つずつ・越えるものが無ければ何もしない・複数は並びを保つ。
// 落ちることの確かめ方: この 4 つの関数が無い版（rc.20 の canvas-model.js）では全部落ちる。stepPlan の「重なっているか」（stackOverlap /
// boxes.some）を外して items の並びの 1 つにすると、重なっていない item を数える・見た目の変わる組が越えるものとの組だけでない、で落ちる。
// レイヤーごとに分ける（lists）を外すと、レイヤーをまたいで越える、で落ちる（2026-12-12 に作業ツリーの写しで外して確かめた）
test.describe('CZF-AC-2 1 つ前へ / 1 つ後ろへ（正典 canvas-model）', () => {
    const box = (id: string, x: number, y: number, extra: Record<string, unknown> = {}) => ({ id, type: 'shape', x, y, w: 100, h: 100, text: '', color: 'blue', shape: 'rect', ...extra });
    const read = (c: any) => { const r = CM.parseCanvas(JSON.stringify(c)); expect(r.ok).toBe(true); return r.canvas; };
    const ids = (c: any) => CM.layerOrderedItems(c).map((it: any) => it.id);
    /** 2 つの箱が重なるか（テストの側で数える — 正典の関数を使わない） */
    const overlap = (a: any, b: any) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

    test('CZF-AC-2: 1 つの item — 重なっているすぐ前（後ろ）の item を 1 つ越える。重なっていない item は数えない（越えても見た目が変わらない）。越えるものが無ければ何もしない（false — 並びも変えない）', () => {
        // a と b・d が重なる。far は離れている。並び: a, far, b, d
        const c = read({ version: 1, id: 'c', items: [box('a', 0, 0), box('far', 1000, 0), box('b', 50, 50), box('d', 60, 60)], edges: [] });
        expect([CM.canBringForward(c, ['a']), CM.canSendBackward(c, ['a'])]).toEqual([true, false]);
        expect(CM.bringForward(c, ['a'])).toBe(true);
        expect(ids(c)).toEqual(['far', 'b', 'a', 'd']);   // far（重ならない）は数えず b の 1 つだけを越える
        expect(CM.bringForward(c, ['a'])).toBe(true);
        expect(ids(c)).toEqual(['far', 'b', 'd', 'a']);
        // もう重なっている手前のものが無い: 何もしない（並びはそのまま）
        expect(CM.canBringForward(c, ['a'])).toBe(false);
        expect(CM.bringForward(c, ['a'])).toBe(false);
        expect(ids(c)).toEqual(['far', 'b', 'd', 'a']);
        // 1 つ後ろへ: d → b を 1 つずつ越える。far は数えない（b の後ろまで来たら止まる）
        expect(CM.sendBackward(c, ['a'])).toBe(true);
        expect(ids(c)).toEqual(['far', 'b', 'a', 'd']);
        expect(CM.sendBackward(c, ['a'])).toBe(true);
        expect(ids(c)).toEqual(['far', 'a', 'b', 'd']);
        expect([CM.canSendBackward(c, ['a']), CM.sendBackward(c, ['a'])]).toEqual([false, false]);
        expect(ids(c)).toEqual(['far', 'a', 'b', 'd']);
        // 重なる item の無い item: どちらにも動かない（重ならない far を越えて並びを変えることもしない）
        expect([CM.canBringForward(c, ['far']), CM.canSendBackward(c, ['far']), CM.bringForward(c, ['far']), CM.sendBackward(c, ['far'])]).toEqual([false, false, false, false]);
        expect(ids(c)).toEqual(['far', 'a', 'b', 'd']);
        // 辺が触れているだけは重ならない（越えても見た目が変わらない）
        const t = read({ version: 1, id: 't', items: [box('p', 0, 0), box('q', 100, 0), box('r', 0, 100)], edges: [] });
        expect([CM.canBringForward(t, ['p']), CM.bringForward(t, ['p'])]).toEqual([false, false]);
        // 無い id・空の選択: 何もしない
        expect([CM.canBringForward(c, []), CM.bringForward(c, ['nope']), CM.sendBackward(c, [])]).toEqual([false, false, false]);
        // 読み取り専用（知らない version）は動かせない（判定は投げない）
        const ro = CM.parseCanvas(JSON.stringify({ version: 99, id: 'ro', items: [box('a', 0, 0), box('b', 50, 50)], edges: [] })).canvas;
        expect(CM.canBringForward(ro, ['a'])).toBe(true);
        expect(() => CM.bringForward(ro, ['a'])).toThrow();
        expect(() => CM.sendBackward(ro, ['b'])).toThrow();
    });

    test('CZF-AC-2: アイコンの下の名前（帯）も重なりに数える — 名前だけが付箋に重なっていても越える', () => {
        // アイコン（64 × 64 + 名前 1 行の帯 24px）の下 10px に付箋。箱どうしは重ならないが、名前の帯が重なる
        const c = read({ version: 2, id: 'c', items: [
            { id: 'ic', type: 'image', x: 0, y: 0, w: 64, h: 64, src: 'images/ec2.svg', label: 'EC2', icon: { library: 'AWS', path: 'ec2.svg' } },
            box('s', 0, 74),
        ], edges: [] });
        expect(CM.iconLabelBand(c.items[0])).toBeGreaterThan(10);
        expect(CM.canBringForward(c, ['ic'])).toBe(true);
        CM.bringForward(c, ['ic']);
        expect(ids(c)).toEqual(['s', 'ic']);
        // 名前の無いアイコン（帯なし）は箱だけ: 重ならない
        const d = read({ version: 2, id: 'd', items: [
            { id: 'ic', type: 'image', x: 0, y: 0, w: 64, h: 64, src: 'images/ec2.svg', label: '', icon: { library: 'AWS', path: 'ec2.svg' } },
            box('s', 0, 74),
        ], edges: [] });
        expect(CM.canBringForward(d, ['ic'])).toBe(false);
    });

    // 2026-12-12 レビューで改めた（前の期待: 1 回目は最初に見つかった越えるものより奥の選んだものだけが動く — a, x, b, y → x, a, b, y）: 選んだものが
    // それぞれ自分と重なるすぐ前の 1 つを越える。並びを保つために、奥の選んだものが手前の選んだものを追い越すときは一緒に押していく
    test('CZF-AC-2: 複数を選ぶと、選んだものがそれぞれ自分と重なるすぐ前（後ろ）の 1 つを越える（1 回で — 2026-12-12 レビュー）。並びは保つ: 奥の選んだものが手前の選んだものを追い越すときは一緒に押していく', () => {
        // a・b を選ぶ。x は a とだけ重なる（b とは重ならない）。並び: a, b, x → x, a, b（b も一緒に押す — a と b の並びは保つ）
        const c = read({ version: 1, id: 'c', items: [box('a', 0, 0), box('b', 500, 0), box('x', 50, 50)], edges: [] });
        expect(CM.bringForward(c, ['b', 'a'])).toBe(true);
        expect(ids(c)).toEqual(['x', 'a', 'b']);
        expect(CM.bringForward(c, ['a', 'b'])).toBe(false);
        // a, x（a とだけ重なる）, b, y（b とだけ重なる）: 1 回で a は x を・b は y を越える（b が y の奥に残らない）
        const d = read({ version: 1, id: 'd', items: [box('a', 0, 0), box('x', 50, 50), box('b', 500, 0), box('y', 550, 50)], edges: [] });
        expect(CM.bringForward(d, ['a', 'b'])).toBe(true);
        expect(ids(d)).toEqual(['x', 'a', 'y', 'b']);
        expect([CM.canBringForward(d, ['a', 'b']), CM.bringForward(d, ['a', 'b'])]).toEqual([false, false]);
        // 1 つ後ろへも同じ（手前から奥へ — 1 回で元の並び）
        expect(CM.sendBackward(d, ['a', 'b'])).toBe(true);
        expect(ids(d)).toEqual(['a', 'x', 'b', 'y']);
        expect([CM.canSendBackward(d, ['a', 'b']), CM.sendBackward(d, ['a', 'b'])]).toEqual([false, false]);
        // 追い越し: v, w, x, u（u は v とだけ・x は w とだけ重なる）— v が u を越えると w を追い越すので、w も一緒にその先へ（w は x も越える）。
        // 押さないと w が x を越えても v は w の奥で止まり、u の上には出られない（何回押しても — 前のレビューの案の止まり方）
        const e = read({ version: 1, id: 'e', items: [box('v', 0, 0), box('w', 500, 0), box('x', 550, 50), box('u', 50, 50)], edges: [] });
        expect(CM.bringForward(e, ['v', 'w'])).toBe(true);
        expect(ids(e)).toEqual(['x', 'u', 'v', 'w']);
        // 越えるもののある選んだものが 1 つも無ければ何もしない（越えるもののない選んだものだけを押して並びを変えない）
        const f = read({ version: 1, id: 'f', items: [box('p', 0, 0), box('q', 500, 0), box('r', 1000, 0)], edges: [] });
        expect([CM.canBringForward(f, ['p', 'q']), CM.bringForward(f, ['p', 'q']), CM.sendBackward(f, ['q', 'r'])]).toEqual([false, false, false]);
        expect(ids(f)).toEqual(['p', 'q', 'r']);
    });

    test('CZF-AC-2: 重なり順はレイヤーの中だけで変わる — ほかのレイヤーの重なった item は越えない。選んだものが 2 つのレイヤーにあれば、それぞれのレイヤーの中で 1 つずつ', () => {
        const layer = (id: string, name: string) => ({ id, name, visible: true, locked: false });
        const c = read({
            version: 2, id: 'c',
            items: [box('b1', 0, 0), box('t1', 20, 20, { layer: 'T' }), box('b2', 40, 40), box('t2', 60, 60, { layer: 'T' })],
            edges: [], layers: [layer('B', '奥'), layer('T', '手前')],
        });
        expect(ids(c)).toEqual(['b1', 'b2', 't1', 't2']);
        // b2 はレイヤー B の一番手前: 手前のレイヤーの t1・t2 と重なっていても越えない
        expect([CM.canBringForward(c, ['b2']), CM.bringForward(c, ['b2'])]).toEqual([false, false]);
        // t1 は T の中の一番奥: 奥のレイヤーの b2 と重なっていても 1 つ後ろへは何もしない
        expect([CM.canSendBackward(c, ['t1']), CM.sendBackward(c, ['t1'])]).toEqual([false, false]);
        // b1 と t1 を選ぶ: それぞれのレイヤーの中で 1 つ前へ（b1 は b2 を・t1 は t2 を越える）
        expect(CM.bringForward(c, ['b1', 't1'])).toBe(true);
        expect(ids(c)).toEqual(['b2', 'b1', 't2', 't1']);
        expect(c.items.find((it: any) => it.id === 'b1')).not.toHaveProperty('layer');
        expect(c.items.find((it: any) => it.id === 't1').layer).toBe('T');
    });

    /**
     * テストの側の描く重なり（正典の関数を使わない）— 2026-12-13 の改め 2 で改めた（前: フレームは入れ子の深さの組ごと・同じ深さは並び）: レイヤーの順 →
     * 同じレイヤーのフレーム（面積の大きい方から・同じ面積は並び — いつも自動）→ フレームでない item（並び）。組の鍵: レイヤーごとにフレームの組（重なり順の
     * 操作では動かさない）とフレームでない item の組
     */
    const within = (a: any, b: any) => a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h;
    const area = (it: any) => Math.max(0, it.w) * Math.max(0, it.h);
    const groupKeyOf = (layerIdx: (it: any) => number) => (it: any) => layerIdx(it) * 2 + (it.type === 'frame' ? 0 : 1);
    /** テストの側の描く重なりの順（組の順 → フレームは面積の大きい方から → 並び）— item の id の並び */
    const refPaint = (items: any[], layerIdx: (it: any) => number) => {
        const key = groupKeyOf(layerIdx);
        return items.map((it, i) => ({ it, i, k: key(it), a: it.type === 'frame' ? area(it) : 0 }))
            .sort((p, q) => p.k - q.k || q.a - p.a || p.i - q.i).map((x) => x.it.id);
    };
    /**
     * テストの側の 1 つ前へ / 1 つ後ろへ（正典の関数を使わない — 決まりをそのまま書いた遅い版）: レイヤーごとのフレームでない item の組の中で、選んだ
     * item はそれぞれ、自分より手前（後ろへは奥）の重なる選んでいない item のうちいちばん近いもののすぐ向こうへ。選んだものどうしの並びは保つ（奥の選んだ
     * item の行き先より手前に残らない — 押していく）。フレームは選んでいても動かさず、越えるものにも数えない（2026-12-13 の改め 2）。ほかの組の item は
     * 位置もそのまま。名前の無い item だけ（名前の帯は別の test）
     */
    const refStep = (items: any[], sel: string[], dir: number, layerIdx: (it: any) => number): string[] | null => {
        const isSel = new Set(sel), key = groupKeyOf(layerIdx), keys = items.map(key), out = items.slice();
        let changed = false;
        for (const k of Array.from(new Set(keys))) {
            const slots = keys.map((kk, i) => (kk === k ? i : -1)).filter((i) => i >= 0);
            if (items[slots[0]].type === 'frame') { continue; }   // フレームの組は動かさない
            let seq = slots.map((i) => items[i]);
            if (dir < 0) { seq = seq.reverse(); }
            const dest: number[] = [];
            let floor = -Infinity, moved = false;
            seq.forEach((it, p) => {
                if (!isSel.has(it.id)) { dest.push(p); return; }
                let d = p;
                for (let q = p + 1; q < seq.length; q++) { if (!isSel.has(seq[q].id) && overlap(it, seq[q])) { d = q + 0.5; moved = true; break; } }
                d = Math.max(d, floor);
                dest.push(d);
                floor = d;
            });
            if (!moved) { continue; }
            changed = true;
            let next = seq.map((_, i) => i).sort((a, b) => dest[a] - dest[b] || a - b).map((i) => seq[i]);
            if (dir < 0) { next = next.reverse(); }
            slots.forEach((s, i) => { out[s] = next[i]; });
        }
        return changed ? out.map((it) => it.id) : null;
    };

    // 2026-12-12 レビューで改めた（前の期待: 見た目が変わるのは越える 1 つと選んだものの組だけ・越えるものはレイヤーごとに 1 つ — 前の「最初に見つかった
    // 越えるものより奥だけが動く」決まり）: 選んだものがそれぞれ 1 つ越える・描く重なりの組（D5 — フレームの入れ子の深さ / フレームでない item）の中だけ。
    // 2026-12-13 の改め 2 で改めた（前の期待: 同じ深さのフレームどうしも 1 つずつ動く・フレームの描く重なりは入れ子の深さの組 → 並び）: フレームは選んで
    // いても動かない・フレームの描く重なりは面積の大きい方から（入れ子は外が下・一部だけ重なるのは小さい方が上・同じ面積は並び — 下の組ごとの確かめも）
    test('CZF-AC-2: どんな並び・選び方でも（フレームの入れ子・一部だけの重なり・2 枚のレイヤー）、描く重なりのフレームは面積の大きい方から（入れ子は外が下・一部だけ重なるのは小さい方が上・同じ面積は並び）、1 つ前へ / 1 つ後ろへは決まりどおり — 選んだフレームでない item がそれぞれ自分と重なるすぐ前（後ろ）の同じレイヤーのフレームでない item を 1 つ越え、並びを保つ。フレームは選んでいても動かない（乱数の配置 400 通り — テストの側の遅い版と比べる）', () => {
        let seed = 20261212;
        const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
        const pos = (list: string[]) => { const m: Record<string, number> = {}; list.forEach((id, i) => { m[id] = i; }); return m; };
        for (let round = 0; round < 400; round++) {
            const n = 4 + Math.floor(rnd() * 12);
            const items = Array.from({ length: n }, (_, i) => {
                const frame = rnd() < 0.4, w = frame ? 60 + Math.floor(rnd() * 260) : 40 + Math.floor(rnd() * 120), h = frame ? 60 + Math.floor(rnd() * 260) : 40 + Math.floor(rnd() * 120);
                return { id: 'n' + i, type: frame ? 'frame' : 'sticky', x: Math.floor(rnd() * 300), y: Math.floor(rnd() * 300), w, h, text: '', ...(rnd() < 0.3 ? { layer: 'T' } : {}) };
            });
            const c = read({ version: 2, id: 'c', items, edges: [], layers: [{ id: 'B', name: 'b', visible: true, locked: false }, { id: 'T', name: 't', visible: true, locked: false }] });
            const layerIdx = (it: any) => (it.layer === 'T' ? 1 : 0);
            const sel = c.items.filter(() => rnd() < 0.35).map((it: any) => it.id);
            const dir = rnd() < 0.5 ? 1 : -1;
            const data0 = c.items.map((it: any) => it.id);
            const expected = refStep(c.items, sel, dir, layerIdx);
            const paint0 = refPaint(c.items, layerIdx);
            expect(CM.paintOrderedItems(c).map((it: any) => it.id), `round ${round}: 描く重なりの順`).toEqual(paint0);
            // 描く重なりの決まりそのもの（並べ方によらない組ごとの確かめ）: 同じレイヤーの 2 つのフレームの、すっぽり含む外は内の下・入れ子でなく一部だけ
            // 重なるのは面積の小さい方が上（同じ面積なら並びの順）
            const pp = pos(paint0), frames = c.items.filter((it: any) => it.type === 'frame');
            for (const u of frames) {
                for (const v of frames) {
                    if (u === v || layerIdx(u) !== layerIdx(v)) { continue; }
                    if (within(u, v) && !within(v, u)) { expect(pp[v.id] < pp[u.id], `round ${round}: 外の ${v.id} は内の ${u.id} の下`).toBe(true); continue; }
                    if (within(v, u) || !overlap(u, v)) { continue; }
                    if (area(u) < area(v)) { expect(pp[u.id] > pp[v.id], `round ${round}: 小さい ${u.id} は ${v.id} の上`).toBe(true); }
                    if (area(u) === area(v) && c.items.indexOf(u) < c.items.indexOf(v)) { expect(pp[u.id] < pp[v.id], `round ${round}: 同じ面積は並び`).toBe(true); }
                }
            }
            const can = dir > 0 ? CM.canBringForward(c, sel) : CM.canSendBackward(c, sel);
            const changed = dir > 0 ? CM.bringForward(c, sel) : CM.sendBackward(c, sel);
            const data1 = c.items.map((it: any) => it.id);
            expect(changed, `round ${round}`).toBe(can);
            expect(changed, `round ${round}`).toBe(expected !== null);
            if (!changed) { expect(data1, `round ${round}`).toEqual(data0); continue; }
            expect(data1, `round ${round}`).toEqual(expected);
            const byId: Record<string, any> = {};
            c.items.forEach((it: any) => { byId[it.id] = it; });
            const isSel: Record<string, boolean> = {};
            sel.forEach((id: string) => { isSel[id] = true; });
            // フレームは選んでいても並びの位置がそのまま（2026-12-13 の改め 2）
            data0.forEach((id, i) => { if (byId[id].type === 'frame') { expect(data1[i], `round ${round}: フレーム ${id}`).toBe(id); } });
            // 同じ組の中で、選んだものどうし・選んでいないものどうしの並びは保つ（組の違う item どうしの並びは見た目に関わらない — 組の位置の中で入れ替える）
            const key = groupKeyOf(layerIdx);
            const only = (list: string[], want: boolean, k: number) => list.filter((id) => !!isSel[id] === want && key(byId[id]) === k);
            for (const k of Array.from(new Set(data0.map((id) => key(byId[id]))))) {
                expect(only(data1, true, k), `round ${round}`).toEqual(only(data0, true, k));
                expect(only(data1, false, k), `round ${round}`).toEqual(only(data0, false, k));
            }
            // 選んだフレームでない item の無い組の item は並びの位置もそのまま
            const touched = new Set(sel.filter((id: string) => byId[id].type !== 'frame').map((id: string) => key(byId[id])));
            data0.forEach((id, i) => { if (!touched.has(key(byId[id]))) { expect(data1[i], `round ${round}: ${id}`).toBe(id); } });
            // 見た目の上下（描く重なりの順）が入れ替わった重なった組は、どれも同じ組の「選んだもの」と「選んでいないもの」— 選んだものは向こう側へ
            const p0 = pos(paint0), p1 = pos(refPaint(c.items, layerIdx));
            let swaps = 0;
            for (let i = 0; i < paint0.length; i++) {
                for (let j = i + 1; j < paint0.length; j++) {
                    const u = paint0[i], v = paint0[j];
                    if (!overlap(byId[u], byId[v]) || (p0[u] < p0[v]) === (p1[u] < p1[v])) { continue; }
                    swaps++;
                    expect(key(byId[u]), `round ${round}: ${u}/${v} 組が違う`).toBe(key(byId[v]));
                    const s = isSel[u] ? u : v, o = isSel[u] ? v : u;
                    expect(isSel[s] && !isSel[o], `round ${round}: ${u}/${v}`).toBe(true);
                    expect(dir > 0 ? p1[s] > p1[o] : p1[s] < p1[o], `round ${round}`).toBe(true);
                }
            }
            expect(swaps, `round ${round}`).toBeGreaterThan(0);
        }
    });

    test('CZF-AC-2: 2000 個の item（1000 個を選ぶ）でも判定と並べ替えが 100ms 以内に返る（目安 — ツールバー・浮くパネルが選ぶたびに判定する）', () => {
        let seed = 7;
        const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
        const items = Array.from({ length: 2000 }, (_, i) => box('n' + i, Math.floor(rnd() * 20000), Math.floor(rnd() * 20000)));
        const c = read({ version: 1, id: 'c', items, edges: [] });
        const sel = c.items.filter((_: any, i: number) => i % 2 === 0).map((it: any) => it.id);
        const t0 = Date.now();
        CM.canBringForward(c, sel);
        CM.canSendBackward(c, sel);
        CM.bringForward(c, sel);
        CM.sendBackward(c, sel);
        expect(Date.now() - t0).toBeLessThan(100);
    });

    // ── spec 20261212-1730-canvas-zorder-step-frame-fill D5（2026-12-12 レビュー）: 描く重なり ──
    // 落ちることの確かめ方: 作業ツリーの写しで canvas-model.js の paintGroups を「レイヤーごとに items の並びのまま 1 つの組」に戻す（フレームを下に
    // しない・入れ子を見ない）と下の 4 つが落ちる（2026-12-12 に確かめた）。2026-12-13 の改め 2（フレームの上下はいつも自動 — 面積の大きい方が下・フレーム
    // には重なり順の操作が無い）の確かめは、この describe の最後の 3 つ（名前に「改め 2」）
    const fr = (id: string, x: number, y: number, w: number, h: number, extra: Record<string, unknown> = {}) => ({ id, type: 'frame', x, y, w, h, text: '', ...extra });
    const st = (id: string, x: number, y: number, extra: Record<string, unknown> = {}) => ({ id, type: 'sticky', x, y, w: 120, h: 80, text: '', color: 'yellow', ...extra });
    const paint = (c: any) => CM.paintOrderedItems(c).map((it: any) => it.id);

    // 2026-12-13 の改め 2 で改めた（前の期待: フレームどうしは入れ子の深さの組 → 同じ深さは並び — 重ならない part（外の out から出ている — 深さ 0）が
    // in1（深さ 1）の下）: フレームどうしは面積の大きい方が下・同じ面積は並び（part と in1 は同じ面積 — 並びの順。重ならないので見た目は同じ）
    test('CZF-AC-2: D5 描く重なり — 同じレイヤーではフレームがいつもフレームでない item の下、フレームどうしは面積の大きい方が下（入れ子は外が下・同じ箱・同じ面積は並びの順）。レイヤーの順が先。中身の並びは変えない（今までの canvas の [subnet, EC2, VPC] も VPC → subnet → EC2 に描く）', () => {
        // rc.19 / rc.20 の canvas: ツールバーで置いた内側のフレームは並びの奥・付箋は外のフレームより奥
        const c = read({ version: 2, id: 'c', items: [fr('sub', 100, 120, 400, 300, { color: 'green' }), st('ec2', 160, 200), fr('vpc', 40, 60, 800, 500, { color: 'purple' })], edges: [] });
        expect(paint(c)).toEqual(['vpc', 'sub', 'ec2']);
        expect(c.items.map((it: any) => it.id)).toEqual(['sub', 'ec2', 'vpc']);   // 中身の並びはそのまま
        expect(JSON.parse(CM.serializeCanvas(c)).items.map((it: any) => it.id)).toEqual(['sub', 'ec2', 'vpc']);
        // 面積の大きい方が下（すっぽり含む外はいつも内より大きい — 入れ子は外が下）。同じ面積は並び（同じ箱どうしは入れ子でない — 並び。重ならない
        // part と in1 も同じ面積 — 並び）
        const d = read({ version: 2, id: 'd', items: [
            fr('in2', 120, 120, 50, 50), fr('in1', 100, 100, 200, 200), fr('out', 0, 0, 1000, 1000), st('s', 10, 10),
            fr('twinB', 600, 600, 100, 100), fr('twinA', 600, 600, 100, 100), fr('part', 950, 950, 200, 200),
        ], edges: [] });
        expect(paint(d)).toEqual(['out', 'in1', 'part', 'twinB', 'twinA', 'in2', 's']);
        // レイヤーの順が先: 手前のレイヤーのフレームは奥のレイヤーの付箋より上（同じレイヤーの中だけフレームが下）
        const layer = (id: string) => ({ id, name: id, visible: true, locked: false });
        const e = read({ version: 3, id: 'e', items: [fr('fT', 0, 0, 500, 500, { layer: 'T' }), st('sB', 10, 10), st('sT', 20, 20, { layer: 'T' }), fr('fB', 0, 0, 600, 600)], edges: [], layers: [layer('B'), layer('T')] });
        expect(paint(e)).toEqual(['fB', 'sB', 'fT', 'sT']);
        // 読み取り専用（知らない version）でも投げない・null の item は入れない
        const ro = CM.parseCanvas(JSON.stringify({ version: 99, id: 'ro', items: [st('a', 0, 0), fr('f', 0, 0, 300, 300)], edges: [] })).canvas;
        expect(paint(ro)).toEqual(['f', 'a']);
        expect(CM.paintOrderedItems({ items: [null, fr('f', 0, 0, 10, 10), st('a', 0, 0)] }).map((it: any) => it.id)).toEqual(['f', 'a']);
    });

    // 2026-12-13 の改め 2 で改めた（前の期待: 同じ深さの一部だけ重なるフレームどうしは最前面へ・1 つ前へで効く・isFrontmost はフレームも並びで数える・
    // フレームと付箋を一緒に選ぶと組ごとに両方動く）: フレームは重なり順の操作で動かない（4 つとも押せない — 上下はいつも自動）。一緒に選んだ付箋は動く
    test('CZF-AC-2: D5 最前面へ / 最背面へ・1 つ前へ / 1 つ後ろへは同じレイヤーのフレームでない item の中だけで見た目が変わる — フレームは入れ子でも一部だけ重なっても動かない（改め 2 — 4 つとも押せない・isFrontmost / isBackmost も数えない）。中の付箋はフレームの下へは行かない。フレームと付箋を一緒に選ぶと付箋だけが動く', () => {
        // VPC の中に subnet・その中に EC2（付箋）。どれも上下は決まっている（VPC < subnet < EC2）— どの操作も見た目が変わらない
        const c = read({ version: 2, id: 'c', items: [fr('vpc', 0, 0, 900, 700, { color: 'purple' }), fr('sub', 40, 60, 400, 300, { color: 'green' }), st('ec2', 80, 120)], edges: [] });
        for (const id of ['vpc', 'sub', 'ec2']) {
            expect([CM.canBringToFront(c, [id]), CM.canBringForward(c, [id]), CM.canSendBackward(c, [id]), CM.canSendToBack(c, [id])], id).toEqual([false, false, false, false]);
            expect([CM.bringForward(c, [id]), CM.sendBackward(c, [id])], id).toEqual([false, false]);
        }
        // isFrontmost / isBackmost もフレームを数えない（bringToFront / sendToBack はフレームを動かさない — 何も変わらない = true）
        expect([CM.isFrontmost(c, ['vpc']), CM.isBackmost(c, ['sub'])]).toEqual([true, true]);
        CM.bringToFront(c, ['vpc']);
        CM.sendToBack(c, ['sub']);
        expect(c.items.map((it: any) => it.id)).toEqual(['vpc', 'sub', 'ec2']);
        // 同じ深さの一部だけ重なる 2 つのフレーム（VPC の中の 2 つの subnet — 同じ面積なので並びの順）と、その中の付箋: subnet どうしも動かない
        const d = read({ version: 2, id: 'd', items: [
            fr('vpc', 0, 0, 1200, 800, { color: 'purple' }), st('x1', 100, 100), fr('a', 50, 50, 500, 400, { color: 'green' }), st('x2', 600, 100),
            fr('b', 400, 80, 500, 400, { color: 'blue' }), st('x3', 700, 300),
        ], edges: [] });
        expect(paint(d)).toEqual(['vpc', 'a', 'b', 'x1', 'x2', 'x3']);
        expect([CM.canBringToFront(d, ['a']), CM.canBringForward(d, ['a']), CM.canSendBackward(d, ['b']), CM.canSendToBack(d, ['b'])]).toEqual([false, false, false, false]);
        expect([CM.bringForward(d, ['a']), CM.sendBackward(d, ['b'])]).toEqual([false, false]);
        expect(d.items.map((it: any) => it.id)).toEqual(['vpc', 'x1', 'a', 'x2', 'b', 'x3']);
        // 付箋どうしは重なっていなければ 1 つ前へ / 後ろへは押せない（フレームは数えない）。最前面へは同じ組の後ろに付箋があれば押せる
        expect([CM.canBringForward(d, ['x1']), CM.canSendBackward(d, ['x3']), CM.canBringToFront(d, ['x1']), CM.canSendToBack(d, ['x1'])]).toEqual([false, false, true, false]);
        // フレームと付箋を一緒に選ぶ: 付箋の x1 だけで決まり、付箋だけが動く（フレームの a は並びの位置もそのまま）
        expect([CM.canSendToBack(d, ['a', 'x1']), CM.canBringToFront(d, ['a', 'x1'])]).toEqual([false, true]);
        CM.bringToFront(d, ['a', 'x1']);
        expect(d.items.map((it: any) => it.id)).toEqual(['vpc', 'a', 'x2', 'b', 'x3', 'x1']);
        expect(paint(d)).toEqual(['vpc', 'a', 'b', 'x2', 'x3', 'x1']);
    });

    // 2026-12-13 の改め 2 で改めた（前の期待: フレームの名前（箱の上の 1 行）だけが同じ深さのフレームに重なっても 1 つ前へで越える・空 / 短い名前は
    // 数えない・名前の幅は字の見積もり — 全角も、をフレームで確かめていた）: フレームは重なり順の操作で動かないので名前が重なっても何もしない。名前の
    // 幅の見積もり（全角は字の大きさ）はアイコンの名前で確かめる
    test('CZF-AC-2: 箱の外に描く名前も重なりに数える（2026-12-12 レビュー）— アイコンの広い名前（真ん中寄せ）・全角の名前（字の大きさの幅）だけが付箋に重なるときも越える。名前が短ければ数えない。フレームは名前が重なっても動かない（改め 2）', () => {
        // f の名前（箱の上 22px — y 78..100）が g（y 40..90）に重なる（箱どうしは重ならない）: フレームどうしは 1 つ前へで動かない（上下はいつも自動）
        const c = read({ version: 2, id: 'c', items: [fr('f', 0, 100, 400, 300, { text: 'Frame name' }), fr('g', 0, 40, 100, 50)], edges: [] });
        expect([CM.canBringForward(c, ['f']), CM.bringForward(c, ['f'])]).toEqual([false, false]);
        expect(c.items.map((it: any) => it.id)).toEqual(['f', 'g']);
        // アイコン（48 × 48）の広い名前（真ん中寄せ・12px — 約 140px）が横の付箋に重なる。短い名前なら重ならない
        const icon = (label: string) => ({ id: 'ic', type: 'image', x: 0, y: 0, w: 48, h: 48, src: 'images/a.svg', label, icon: { library: 'AWS', path: 'a.svg' } });
        const wide = read({ version: 2, id: 'w', items: [icon('Application Load Balancer'), st('s', 70, 52, { w: 100, h: 40 })], edges: [] });
        expect(CM.canBringForward(wide, ['ic'])).toBe(true);
        const narrow = read({ version: 2, id: 'n', items: [icon('ALB'), st('s', 70, 52, { w: 100, h: 40 })], edges: [] });
        expect(CM.canBringForward(narrow, ['ic'])).toBe(false);
        // 全角の字は字の大きさの幅（「パブリックサブネット」10 字 × 12px = 120px — 真ん中から右へ 60px で x 84 まで・付箋の x 70 に掛かる）。同じ字数の
        // 半角（× 0.55 — 66px で x 57 まで）は掛からない
        const ja = read({ version: 2, id: 'j', items: [icon('パブリックサブネット'), st('s', 70, 52, { w: 100, h: 40 })], edges: [] });
        expect(CM.canBringForward(ja, ['ic'])).toBe(true);
        const latin = read({ version: 2, id: 'h', items: [icon('Public sub'), st('s', 70, 52, { w: 100, h: 40 })], edges: [] });
        expect(CM.canBringForward(latin, ['ic'])).toBe(false);
    });

    test('CZF-AC-2: D5 300 個のフレーム（入れ子・重なり）を含む 2000 個の item でも、描く重なりの順と 1 つ前へ / 後ろへの判定・並べ替えが 100ms 以内（目安）', () => {
        let seed = 11;
        const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
        const items = Array.from({ length: 2000 }, (_, i) => (i < 300
            ? fr('f' + i, Math.floor(rnd() * 20000), Math.floor(rnd() * 20000), 400 + Math.floor(rnd() * 3000), 300 + Math.floor(rnd() * 3000), { text: 'F' + i })
            : box('n' + i, Math.floor(rnd() * 20000), Math.floor(rnd() * 20000))));
        const c = read({ version: 1, id: 'c', items, edges: [] });
        const sel = c.items.filter((_: any, i: number) => i % 3 === 0).map((it: any) => it.id);
        const t0 = Date.now();
        CM.paintOrderedItems(c);
        CM.canBringToFront(c, sel);
        CM.canBringForward(c, sel);
        CM.canSendBackward(c, sel);
        CM.bringForward(c, sel);
        CM.sendBackward(c, sel);
        expect(Date.now() - t0).toBeLessThan(100);
    });

    // ── spec 20261212-1730-canvas-zorder-step-frame-fill 2026-12-13 の改め 2（フレームの重なり順はいつも自動・フレームには重なり順の操作が無い）──
    // 落ちることの確かめ方（2026-12-13 に作業ツリーの写し — /tmp — で確かめた）: canvas-model.js を改め 2 の前（d90098f）に戻すと 2 つとも落ちる（一部だけ
    // 重なるフレームが並びの順・入れ子と一部だけの重なりが混ざると深さの組の順 [M, B, S]・フレームだけの最前面へ / 1 つ前へが押せる・フレームも一緒に動く・
    // placeAtBack が無い — どれも前の版の答えを確かめた）。frameSlotsInPaintOrder だけを外す（フレームを並びの順のまま）と 1 つ目が、その幅 + 高さ（span）
    // だけを外すと幅 0 の箱の入れ子が並びの順になって 1 つ目が落ちる
    test('CZF-AC-2: 改め 2 — フレームどうしの上下はいつも自動: 一部だけ重なる（入れ子でない）フレームは並びによらず面積の小さい方が上・同じ面積なら並びの順。入れ子は外が下のまま（入れ子と一部だけの重なりが混ざっても）。レイヤーの順が先。中身の並びは書き換えない。読み取り専用の中身の幅 0 の箱でも入れ子は外が下', () => {
        // 小さい subnet が並びで先（奥）でも、一部だけ重なる大きい VPC の上に描く。並びを入れ替えても同じ
        const a = read({ version: 2, id: 'a', items: [fr('sub', 400, 100, 500, 350), fr('vpc', 0, 0, 700, 500)], edges: [] });
        const b = read({ version: 2, id: 'b', items: [fr('vpc', 0, 0, 700, 500), fr('sub', 400, 100, 500, 350)], edges: [] });
        expect([paint(a), paint(b)]).toEqual([['vpc', 'sub'], ['vpc', 'sub']]);
        // 中身の並びは書き換えない（書き出しも）
        expect(a.items.map((it: any) => it.id)).toEqual(['sub', 'vpc']);
        expect(JSON.parse(CM.serializeCanvas(a)).items.map((it: any) => it.id)).toEqual(['sub', 'vpc']);
        // 同じ面積の一部だけ重なる 2 つは並びの順（後ろが上）
        const eq = (ids: string[]) => read({ version: 2, id: 'e', items: ids.map((id) => (id === 'p' ? fr('p', 100, 100, 300, 220) : fr('q', 300, 150, 300, 220))), edges: [] });
        expect([paint(eq(['p', 'q'])), paint(eq(['q', 'p']))]).toEqual([['p', 'q'], ['q', 'p']]);
        // 入れ子と一部だけの重なりが混ざる: B（大）の中に S（小）。M（中）は B から右へはみ出して一部だけ重なり、S をすっぽり含む。並びが S → M → B でも
        // B → M → S（前の入れ子の深さの組では M と B が同じ深さ 0 — 並びのまま M が B の下で、B の中の色に M が隠れた）
        const mix = read({ version: 2, id: 'm', items: [fr('S', 750, 150, 200, 100), fr('M', 700, 100, 500, 300), fr('B', 0, 0, 1000, 600), st('n', 760, 160)], edges: [] });
        expect(paint(mix)).toEqual(['B', 'M', 'S', 'n']);
        // レイヤーの順が先: 奥のレイヤーの小さいフレームは、手前のレイヤーの大きいフレームの下
        const layer = (id: string) => ({ id, name: id, visible: true, locked: false });
        const ly = read({ version: 3, id: 'l', items: [fr('big', 0, 0, 700, 500, { layer: 'T' }), fr('small', 400, 100, 500, 350)], edges: [], layers: [layer('B'), layer('T')] });
        expect(paint(ly)).toEqual(['small', 'big']);
        // 読み取り専用（知らない version — 中身を整えない）の幅 0 の箱: 面積はどちらも 0 — すっぽり含む外（幅 + 高さが大きい）が下（並びが内 → 外でも）
        const ro = CM.parseCanvas(JSON.stringify({ version: 99, id: 'ro', items: [fr('inner', 0, 10, 0, 50), fr('outer', 0, 0, 0, 100)], edges: [] })).canvas;
        expect(paint(ro)).toEqual(['outer', 'inner']);
    });

    test('CZF-AC-2: 改め 2 — フレームには重なり順の操作が無い: 最前面へ・1 つ前へ・1 つ後ろへ・最背面へ（と押せるか・isFrontmost / isBackmost）はフレームを動かさない — フレームだけなら何も変えず、フレームとほかの item を一緒に渡すとほかの item だけが動く。置いたフレームをレイヤーの一番奥へ並べるのは placeAtBack（フレームも動く — ツールバーのフレーム・レイヤーへ移したフレーム）', () => {
        // f と一部だけ重なる小さい g（前は同じ深さの組 — 最前面へ・1 つ前へで上下を変えられた）。f の中に付箋 s1・s2（s2 が s1 の手前で重なる）
        const mk = () => read({ version: 2, id: 'c', items: [fr('f', 0, 0, 600, 400), st('s1', 40, 60), st('s2', 120, 120), fr('g', 500, 300, 300, 200)], edges: [] });
        const c = mk();
        const order0 = c.items.map((it: any) => it.id);
        for (const sel of [['f'], ['g'], ['f', 'g']]) {
            expect([CM.canBringToFront(c, sel), CM.canBringForward(c, sel), CM.canSendBackward(c, sel), CM.canSendToBack(c, sel)], sel.join()).toEqual([false, false, false, false]);
            expect([CM.bringForward(c, sel), CM.sendBackward(c, sel)], sel.join()).toEqual([false, false]);
            CM.bringToFront(c, sel);
            CM.sendToBack(c, sel);
            expect([CM.isFrontmost(c, sel), CM.isBackmost(c, sel)], sel.join()).toEqual([true, true]);
            expect(c.items.map((it: any) => it.id), sel.join()).toEqual(order0);
        }
        // フレーム + 付箋: 付箋だけが動く（4 つとも — フレームの並びの位置はそのまま）。押せるかも付箋だけで決まる
        const front = mk();
        CM.bringToFront(front, ['f', 's1']);
        expect(front.items.map((it: any) => it.id)).toEqual(['f', 's2', 'g', 's1']);
        const back = mk();
        CM.sendToBack(back, ['g', 's2']);
        expect(back.items.map((it: any) => it.id)).toEqual(['s2', 'f', 's1', 'g']);
        const fwd = mk();
        expect(CM.bringForward(fwd, ['f', 's1'])).toBe(true);
        expect(fwd.items.map((it: any) => it.id)).toEqual(['f', 's2', 's1', 'g']);
        const bwd = mk();
        expect(CM.sendBackward(bwd, ['g', 's2'])).toBe(true);
        expect(bwd.items.map((it: any) => it.id)).toEqual(['f', 's2', 's1', 'g']);
        expect([CM.canBringToFront(mk(), ['g', 's1']), CM.canSendToBack(mk(), ['f', 's2']), CM.canSendBackward(mk(), ['f', 's1'])]).toEqual([true, true, false]);
        // 置くときの並び（placeAtBack — フレームも動く）: ツールバーで置いたフレームはそのレイヤーの一番奥
        const pl = mk();
        CM.placeAtBack(pl, ['g']);
        expect(pl.items.map((it: any) => it.id)).toEqual(['g', 'f', 's1', 's2']);
        // レイヤーへ移したフレームは、移した先のレイヤーの一番奥（今までどおり — moveToLayer）・付箋は一番手前
        const L = read({
            version: 2, id: 'L', items: [fr('f', 0, 0, 600, 400), st('s1', 40, 60), st('t1', 0, 0, { layer: 'T' }), fr('g', 500, 300, 300, 200)], edges: [],
            layers: [{ id: 'B', name: 'B', visible: true, locked: false }, { id: 'T', name: 'T', visible: true, locked: false }],
        });
        CM.moveToLayer(L, ['g', 's1'], [], 'T');
        expect(CM.layerOrderedItems(L).map((it: any) => it.id)).toEqual(['f', 'g', 't1', 's1']);
        // 読み取り専用（知らない version）は並べ替えない（判定は投げない）
        const ro = CM.parseCanvas(JSON.stringify({ version: 99, id: 'ro', items: [fr('f', 0, 0, 100, 100), st('a', 0, 0)], edges: [] })).canvas;
        expect(CM.canBringToFront(ro, ['f'])).toBe(false);
        expect(() => CM.placeAtBack(ro, ['f'])).toThrow();
    });
});
