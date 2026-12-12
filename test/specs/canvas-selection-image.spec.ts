/**
 * canvas-selection-image.spec.ts — キャンバスの選んだものを画像としてコピー・保存（spec 20261208-1211-canvas-selection-image）
 *
 * CSI-AC-1: 選んだものと、選んだものどうしの線・選んだ線だけが、余白 16px・2 倍・白い背景の画像になる（画像・アイコン・UML・点線・
 *           矢じり・ラベル・非表示は入れない）。大きすぎれば倍率を下げる
 * CSI-AC-2: 右クリックの「画像としてコピー」で PNG がクリップボードに入り（まず webview のクリップボード — 画面のある手元の機械。写せなければ
 *           host のクリップボードの口）、「画像として保存…」で PNG / SVG を選んで保存できる（host の保存の画面）。書けなければ知らせる
 *           （host の分岐は test/unit/canvas-selection-image-host.spec.ts）
 *
 * ハーネス: test/build-standalone-canvas.js → test/html/standalone-canvas.html（本物の canvas.js / canvas-render.js / canvas-model.js・
 * 本物の ja の i18n の表。host は __testApi の stub — 埋め込む画像は setExportImageStubs、コピー / 保存の結果は setExportReply）。
 * Notes の面は test/html/standalone-notes.html と本物の Notes の host（handleNotesMessage）
 */
import { test, expect, Page } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/** 1 × 1 の赤い PNG・青い SVG（埋め込む画像の stub） */
const RED_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';
const BLUE_SVG = 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#0000ff"/></svg>').toString('base64');

async function setup(page: Page, data: unknown, opts?: { theme?: string }) {
    await page.goto('/standalone-canvas.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    await page.evaluate(({ d, theme }) => {
        const api = (window as any).__testApi;
        if (theme) { document.documentElement.setAttribute('data-fr-theme', theme); }
        api.setExportImageStubs({});
        api.setExportReply(null);
        api.initCanvas(d);
    }, { d: data as any, theme: opts?.theme || null });
}

const view = (page: Page) => page.evaluate(() => (window as any).FractalCanvas.getView());
const selection = (page: Page): Promise<{ items: string[]; edges: string[] }> => page.evaluate(() => (window as any).FractalCanvas.getSelection());
const sent = (page: Page, type: string): Promise<any[]> => page.evaluate((t) => (window as any).__testApi.messages.filter((m: any) => m.type === t), type);
const panel = (page: Page) => page.locator('.canvas-float-panel');
const notice = (page: Page) => page.locator('.canvas-notice');
const ctxMenu = (page: Page) => page.locator('.canvas-context-menu');

async function screenOf(page: Page, p: { x: number; y: number }) {
    const vp = (await page.locator('.canvas-viewport').boundingBox())!;
    const v = await view(page);
    return { x: vp.x + v.x + p.x * v.scale, y: vp.y + v.y + p.y * v.scale };
}

async function clickItem(page: Page, id: string, shift = false) {
    await page.locator(`.canvas-item[data-id="${id}"]`).click({ modifiers: shift ? ['Shift'] : [], position: { x: 6, y: 6 } });
}

async function clickEdge(page: Page, id: string, shift = false) {
    const mid = await page.evaluate((eid) => {
        const w = window as any;
        const d = w.FractalCanvas.getDoc();
        return w.CanvasRender.edgeMidpoint(d, d.edges.find((e: any) => e.id === eid));
    }, id);
    const s = await screenOf(page, mid);
    if (shift) { await page.keyboard.down('Shift'); }
    await page.mouse.click(s.x, s.y);
    if (shift) { await page.keyboard.up('Shift'); }
}

const lay = (id: string, name: string, extra?: Record<string, unknown>) => ({ id, name, ...(extra || {}) });

/**
 * 図: 付箋 a・UML のクラス b・アクター c・画像 img（読める PNG）・アイコン icon（読める SVG）・画像 bad（読めない）を選ぶ。
 * 選ばない far・非表示のレイヤーの hid・ロックのレイヤーの lock。線: e1 a→b（破線・ラベル）・e2 b→c（点線・始点ひし形・終点三角）・
 * e3 a→far（選んでいない item へ — 入れない）・e4 a→b（非表示のレイヤー — 入れない）・e5 点の端の線（選ぶ — 入れる）・
 * e6 a→img（ロックのレイヤー — 入れない）
 */
const board = () => ({
    version: 3, id: 'c', title: '設計図',
    layers: [lay('L1', '背景'), lay('L2', '隠す', { visible: false }), lay('L3', 'ロック', { locked: true })],
    items: [
        { id: 'a', type: 'sticky', x: 40, y: 40, w: 160, h: 120, text: 'A の付箋 <img src=x onerror="window.__xss=1"> & \u0001', color: 'yellow', layer: 'L1' },
        { id: 'b', type: 'shape', x: 320, y: 40, w: 180, h: 140, shape: 'uml-class', text: 'Order', sections: ['', '+ id: int', '+ total()'], color: 'blue', layer: 'L1' },
        { id: 'c', type: 'shape', x: 600, y: 40, w: 60, h: 100, shape: 'uml-actor', text: '利用者', color: 'green', layer: 'L1' },
        { id: 'img', type: 'image', x: 40, y: 260, w: 120, h: 90, src: 'images/red.png', layer: 'L1' },
        { id: 'icon', type: 'image', x: 240, y: 260, w: 64, h: 64, src: 'images/lambda.svg', label: 'Lambda', icon: { library: 'aws', path: 'lambda.svg' }, layer: 'L1' },
        { id: 'bad', type: 'image', x: 400, y: 260, w: 100, h: 80, src: 'images/broken.png', layer: 'L1' },
        { id: 'far', type: 'sticky', x: 900, y: 600, w: 100, h: 80, text: 'far', layer: 'L1' },
        { id: 'hid', type: 'sticky', x: 300, y: 420, w: 100, h: 80, text: 'hidden', layer: 'L2' },
        { id: 'lock', type: 'sticky', x: 600, y: 420, w: 100, h: 80, text: 'locked', layer: 'L3' },
    ],
    edges: [
        { id: 'e1', from: 'a', to: 'b', style: 'dashed', label: 'uses', layer: 'L1' },
        { id: 'e2', from: 'b', to: 'c', style: 'dotted', fromEnd: 'diamond', toEnd: 'triangle', layer: 'L1' },
        { id: 'e3', from: 'a', to: 'far', layer: 'L1' },
        { id: 'e4', from: 'a', to: 'b', route: 'curve', layer: 'L2' },
        { id: 'e5', fromPoint: { x: 220, y: 200 }, toPoint: { x: 300, y: 220 }, layer: 'L1' },
        { id: 'e6', from: 'a', to: 'img', layer: 'L3' },
    ],
});

/** 図の 6 つの item と線 e5 を選ぶ */
async function selectBoard(page: Page) {
    await clickItem(page, 'a');
    for (const id of ['b', 'c', 'img', 'icon', 'bad']) { await clickItem(page, id, true); }
    await clickEdge(page, 'e5', true);
    expect(await selection(page)).toEqual({ items: ['a', 'b', 'c', 'img', 'icon', 'bad'], edges: ['e5'] });
}

/** 浮くパネルの「…」→ 選択肢（画像としてコピー / 画像として保存…） */
async function chooseFromMore(page: Page, value: 'copy-image' | 'save-image') {
    await panel(page).locator('.canvas-float-btn[data-float-op="more"]').click();
    await page.locator(`.canvas-float-pop .canvas-float-option[data-float-value="${value}"]`).click();
}

/** webview のクリップボード（navigator.clipboard.write）を断らせる（窓に focus が無いときと同じ — host の道具に回る） */
async function blockWebviewClipboard(page: Page) {
    await page.evaluate(() => {
        (navigator.clipboard as any).write = () => Promise.reject(new DOMException('Document is not focused.', 'NotAllowedError'));
    });
}

/** webview のクリップボードの画像（image/png の data URL）。無ければ null */
async function clipboardPng(page: Page): Promise<string | null> {
    return page.evaluate(async () => {
        const items = await navigator.clipboard.read();
        const it = items.find((i) => i.types.includes('image/png'));
        if (!it) { return null; }
        const blob = await it.getType('image/png');
        return await new Promise<string>((resolve) => { const fr = new FileReader(); fr.onload = () => resolve(String(fr.result)); fr.readAsDataURL(blob); });
    });
}

/** webview のクリップボードを空の文字にする（前の test の画像を読まないように） */
const clearClipboard = (page: Page) => page.evaluate(() => navigator.clipboard.writeText(''));

/** host へ送った最後の画像（exportCanvasImage）を待つ */
async function lastExport(page: Page): Promise<any> {
    await expect.poll(async () => (await sent(page, 'exportCanvasImage')).length, { timeout: 15000 }).toBeGreaterThan(0);
    const list = await sent(page, 'exportCanvasImage');
    return list[list.length - 1];
}

/** SVG の文字を page の中で読む（DOMParser — 壊れた XML なら parseError） */
async function readSvg(page: Page, svg: string) {
    return page.evaluate((text) => {
        const d = new DOMParser().parseFromString(text, 'image/svg+xml');
        const root = d.documentElement;
        const err = d.getElementsByTagName('parsererror').length > 0;
        const q = (sel: string) => Array.from(root.querySelectorAll(sel));
        const markerOf = (el: Element | null, which: string) => {
            const v = el ? el.getAttribute('marker-' + which) || '' : '';
            const m = /url\(#([^)]+)\)/.exec(v);
            const mk = m ? root.querySelector('marker[id="' + m[1] + '"]') : null;
            const p = mk ? mk.querySelector('path') : null;
            return mk ? { fill: p?.getAttribute('fill') || '', stroke: p?.getAttribute('stroke') || '', rotated: !!mk.querySelector('g[transform^="rotate(180"]'), orient: mk.getAttribute('orient') } : null;
        };
        const edge = (id: string) => {
            const line = root.querySelector('g[data-edge-id="' + id + '"] path');
            return line ? {
                stroke: line.getAttribute('stroke'), width: line.getAttribute('stroke-width'), dash: line.getAttribute('stroke-dasharray'),
                cap: line.getAttribute('stroke-linecap'), start: markerOf(line, 'start'), end: markerOf(line, 'end'),
                texts: Array.from(root.querySelectorAll('g[data-edge-id="' + id + '"] text')).map((t) => [t.textContent, t.getAttribute('fill'), t.getAttribute('stroke')]),
            } : null;
        };
        const texts = (id: string) => Array.from(root.querySelectorAll('g[data-item-id="' + id + '"] text')).map((t) => t.textContent);
        const bg = root.querySelector(':scope > rect');
        return {
            err, tag: root.localName, width: root.getAttribute('width'), height: root.getAttribute('height'), viewBox: root.getAttribute('viewBox'),
            bg: bg ? [bg.getAttribute('x'), bg.getAttribute('y'), bg.getAttribute('width'), bg.getAttribute('height'), bg.getAttribute('fill')] : null,
            items: q('g[data-item-id]').map((g) => g.getAttribute('data-item-id')),
            edges: q('g[data-edge-id]').map((g) => g.getAttribute('data-edge-id')),
            banned: q('foreignObject, script, img, iframe').length + q('*').filter((e) => Array.from(e.attributes).some((a) => /^on/i.test(a.name))).length,
            images: q('image').map((im) => [im.closest('g[data-item-id]')?.getAttribute('data-item-id'), im.getAttribute('xlink:href') || im.getAttributeNS('http://www.w3.org/1999/xlink', 'href')]),
            badFrame: q('g[data-item-id="bad"] rect').map((r) => [r.getAttribute('fill'), r.getAttribute('stroke')]),
            textsA: texts('a'), textsB: texts('b'), textsC: texts('c'), textsIcon: texts('icon'),
            fillA: root.querySelector('g[data-item-id="a"] text')?.getAttribute('fill'),
            fillB: root.querySelector('g[data-item-id="b"] text')?.getAttribute('fill'),
            shapeB: root.querySelector('g[data-item-id="b"] g[transform] path')?.getAttribute('fill'),
            e1: edge('e1'), e2: edge('e2'), e5: edge('e5'),
        };
    }, svg);
}

/** PNG（data URL）の大きさと、点 [x, y] の色 [r, g, b, a] */
async function readPng(page: Page, url: string, points: Array<[number, number]>) {
    return page.evaluate(async ({ u, pts }) => {
        const img = new Image();
        img.src = u;
        await img.decode();
        const c = document.createElement('canvas');
        c.width = img.naturalWidth; c.height = img.naturalHeight;
        const g = c.getContext('2d')!;
        g.drawImage(img, 0, 0);
        return { w: c.width, h: c.height, px: pts.map(([x, y]) => Array.from(g.getImageData(x, y, 1, 1).data)) };
    }, { u: url, pts: points });
}

const isRed = (p: number[]) => p[0] > 230 && p[1] < 30 && p[2] < 30;
const isBlue = (p: number[]) => p[2] > 230 && p[0] < 30 && p[1] < 30;
const isWhite = (p: number[]) => p[0] > 250 && p[1] > 250 && p[2] > 250 && p[3] === 255;

test.describe('キャンバスの選んだものを画像に（spec 20261208-1211-canvas-selection-image）', () => {
    test('CSI-AC-1: 選んだものと、選んだものどうしの線・選んだ線だけが、まわりに 16px・2 倍・白い背景の画像になる（画像・アイコン・UML・点線・矢じり・ラベルは画面のまま。非表示・ロックのレイヤー・選んでいないものへの線は入れない。文字はエスケープ）', async ({ page }) => {
        await setup(page, board());
        await page.evaluate(({ red, blue }) => (window as any).__testApi.setExportImageStubs({ 'images/red.png': red, 'images/lambda.svg': blue, 'images/broken.png': { error: 'not-image' } }), { red: RED_PNG, blue: BLUE_SVG });
        await selectBoard(page);
        const themeBefore = await page.evaluate(() => document.documentElement.getAttribute('data-fr-theme'));
        const liveSelectedStroke = await page.locator('.canvas-edge[data-edge-id="e5"] .canvas-edge-line').evaluate((n) => getComputedStyle(n).stroke);
        await chooseFromMore(page, 'save-image');
        const m = await lastExport(page);
        expect(m.mode).toBe('save');
        expect(m.name).toBe('設計図');
        // 埋め込む画像を host に頼んだ（選んだ画像の src だけ — 選んでいない・非表示のものは頼まない）
        expect((await sent(page, 'requestCanvasExportImages'))[0].srcs).toEqual(['images/red.png', 'images/lambda.svg', 'images/broken.png']);

        const svg = await readSvg(page, m.svg);
        expect(svg.err, '壊れていない XML（制御文字を落とし、文字をエスケープ）').toBe(false);
        expect(svg.tag).toBe('svg');
        // 範囲 = item の箱の外接（40,40)-(660,350) + 16px。保存の SVG は 1 倍（world px）
        expect(svg.viewBox).toBe('24 24 652 342');
        expect([svg.width, svg.height]).toEqual(['652', '342']);
        expect(svg.bg).toEqual(['24', '24', '652', '342', '#ffffff']);
        // 重なりの順（レイヤーの順 → item の並び）。選んでいない far・非表示の hid・ロックの lock は入れない
        expect(svg.items).toEqual(['a', 'b', 'c', 'img', 'icon', 'bad']);
        // 線: 選んだものどうし（e1・e2）と選んだ線（e5）。選んでいない item への e3・非表示の e4・ロックの e6 は入れない
        expect(svg.edges).toEqual(['e1', 'e2', 'e5']);
        expect(svg.banned, 'foreignObject・script・img・on〜 の属性を入れない').toBe(0);
        // 画像は埋め込む（外へ取りに行かない）。読めない画像は枠だけ
        expect(svg.images).toEqual([['img', RED_PNG], ['icon', BLUE_SVG]]);
        expect(svg.badFrame.some(([fill, stroke]) => fill === 'none' && !!stroke && stroke !== 'none')).toBe(true);
        // 文字（付箋はファイルの中身 — タグにならない・制御文字は落ちる）・UML のクラスの 3 つの区画・アクターの名前・アイコンの名前
        expect(svg.textsA.join('')).toBe('A の付箋 <img src=xonerror="window.__xss=1"> & ');
        expect(svg.textsB).toEqual(['Order', '+ id: int', '+ total()']);
        expect(svg.textsC).toEqual(['利用者']);
        expect(svg.textsIcon).toEqual(['Lambda']);
        expect(await page.evaluate(() => (window as any).__xss)).toBeUndefined();
        // 点線・破線・矢じり（線の色の marker — 始点は向きを返す）・ラベル（縁取り + 文字）
        expect(svg.e1!.dash).toBe('8 6');
        expect(svg.e1!.end).toMatchObject({ fill: svg.e1!.stroke, orient: 'auto', rotated: false });
        expect(svg.e1!.start).toBeNull();
        expect(svg.e1!.texts.map((t) => t[0])).toEqual(['uses', 'uses']);
        expect(svg.e2!.dash).toBe('0 6');
        expect(svg.e2!.cap).toBe('round');
        expect(svg.e2!.start).toMatchObject({ fill: '#ffffff', stroke: svg.e2!.stroke, rotated: true });
        expect(svg.e2!.end).toMatchObject({ fill: '#ffffff', stroke: svg.e2!.stroke, rotated: false });
        // 選んだ印は入れない（選んだ線 e5 は画面では青いが、書き出しは選んでいない線と同じ色・太さ）
        expect([svg.e5!.stroke, svg.e5!.width]).toEqual([svg.e1!.stroke, svg.e1!.width]);
        expect(await page.evaluate((c) => { const d = document.createElement('div'); d.style.color = c; return d.style.color; }, svg.e5!.stroke!)).not.toBe(liveSelectedStroke);

        // PNG: 2 倍・白い地・画像の中身（赤い PNG・青い SVG のアイコン）
        const png = await readPng(page, m.png, [[2, 2], [1300, 680], [(100 - 24) * 2, (305 - 24) * 2], [(272 - 24) * 2, (292 - 24) * 2]]);
        expect([png.w, png.h]).toEqual([652 * 2, 342 * 2]);
        expect(isWhite(png.px[0]) && isWhite(png.px[1])).toBe(true);
        expect(isRed(png.px[2]), `赤い画像: ${png.px[2]}`).toBe(true);
        expect(isBlue(png.px[3]), `青いアイコン: ${png.px[3]}`).toBe(true);

        // 画面は元のまま（テーマ・選んだ印）。読めなかった画像を知らせる
        expect(await page.evaluate(() => document.documentElement.getAttribute('data-fr-theme'))).toBe(themeBefore);
        await expect(page.locator('.canvas-edge[data-edge-id="e5"]')).toHaveClass(/canvas-edge--selected/);
        await expect(page.locator('.canvas-item[data-id="a"]')).toHaveClass(/canvas-item--selected/);
        await expect(notice(page)).toContainText('画像を保存しました（canvas.png）');
        await expect(notice(page)).toContainText('読めなかった画像 1 枚は枠だけにしました');
    });

    test('CSI-AC-1: 暗いテーマでも白い地に明るいテーマの色で描く（文字は濃い色・図形の地は明るい）。書き出しの後は画面のテーマのまま', async ({ page }) => {
        await setup(page, board(), { theme: 'dark' });
        await clickItem(page, 'a');
        await clickItem(page, 'b', true);
        await chooseFromMore(page, 'save-image');
        const m = await lastExport(page);
        const svg = await readSvg(page, m.svg);
        expect(svg.items).toEqual(['a', 'b']);
        expect(svg.edges).toEqual(['e1']);
        expect(svg.fillA).toBe('#1f2328');
        expect(svg.fillB, 'クラスの文字は明るいテーマの本文の色').toBe('#18181b');
        // 図形の地 = 図形の色を明るい地（白）に混ぜた色（暗いテーマの地 #2A2A2E に混ぜない）
        const rgb = /^#(..)(..)(..)$/.exec(svg.shapeB || '')!.slice(1).map((h) => parseInt(h, 16));
        expect(Math.min(...rgb), `図形の地 ${svg.shapeB}`).toBeGreaterThan(180);
        // PNG の地・クラスの区画の中（文字の無い所）
        const png = await readPng(page, m.png, [[2, 2], [(330 - 24) * 2, (170 - 24) * 2]]);
        expect(isWhite(png.px[0])).toBe(true);
        expect(Math.min(png.px[1][0], png.px[1][1], png.px[1][2]), `区画の中 ${png.px[1]}`).toBeGreaterThan(180);
        expect(await page.evaluate(() => document.documentElement.getAttribute('data-fr-theme'))).toBe('dark');
    });

    test('CSI-AC-1: 範囲は選んだものの箱（+ はみ出して見えている文字）+ 16px — 付箋の中で切られて見えない文字の行では広げず、描かない。リンクカードの長いタイトルは画面と同じく … で省く', async ({ page }) => {
        const long = Array.from({ length: 60 }, (_, i) => '行 ' + (i + 1)).join('\n');
        const title = 'とても長いタイトルのページの名前がここに入って省略される';
        await page.goto('/standalone-canvas.html');
        await page.waitForFunction(() => (window as any).__testApi?.ready);
        await page.evaluate(({ t, text }) => {
            const api = (window as any).__testApi;
            api.setLinkStubs({ 'fractal://note/n/md/m1': { title: t, excerpt: '冒頭', kind: 'md' } });
            api.initCanvas({ version: 1, id: 'c', title: '', items: [
                { id: 's', type: 'sticky', x: 100, y: 100, w: 160, h: 120, text },
                { id: 'l', type: 'link', x: 300, y: 100, w: 240, h: 104, link: 'fractal://note/n/md/m1' },
            ], edges: [] });
        }, { t: title, text: long });
        await expect(page.locator('.canvas-item[data-id="l"] .canvas-link-title')).toHaveText(title);
        await clickItem(page, 's');
        await clickItem(page, 'l', true);
        await chooseFromMore(page, 'save-image');
        const m = await lastExport(page);
        const svg = await readSvg(page, m.svg);
        expect(svg.viewBox).toBe('84 84 472 152');
        const texts = await page.evaluate((t) => {
            const d = new DOMParser().parseFromString(t, 'image/svg+xml');
            return { s: d.querySelectorAll('g[data-item-id="s"] text').length, l: Array.from(d.querySelectorAll('g[data-item-id="l"] text')).map((x) => x.textContent || '') };
        }, m.svg);
        expect(texts.s, '見えている行だけ（60 行の全部ではない）').toBeGreaterThan(2);
        expect(texts.s).toBeLessThan(8);
        const shown = texts.l.find((x) => x.endsWith('…'));
        expect(shown, `省いたタイトル: ${texts.l.join(' / ')}`).toBeTruthy();
        expect(title.startsWith(shown!.slice(0, -1))).toBe(true);
        expect(shown!.length).toBeLessThan(title.length);
    });

    test('CSI-AC-1: 書き出しの長い辺が 8192px を超える選択は倍率を下げて収め、知らせる（縮めたのは PNG だけ — SVG で保存したときは知らせない）', async ({ page }) => {
        await setup(page, {
            version: 1, id: 'c', title: 'wide',
            items: [
                { id: 'l', type: 'sticky', x: 0, y: 0, w: 100, h: 80, text: 'L' },
                { id: 'r', type: 'sticky', x: 10000, y: 0, w: 100, h: 80, text: 'R' },
            ],
            edges: [{ id: 'lr', from: 'l', to: 'r' }],
        });
        await clearClipboard(page);
        await page.evaluate(() => (window as any).FractalCanvas.setView({ x: 40, y: 40, scale: 1 }));
        await page.locator('.canvas-root').focus();
        await page.keyboard.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a');
        expect((await selection(page)).items).toEqual(['l', 'r']);
        await page.locator('.canvas-item[data-id="l"]').click({ button: 'right', position: { x: 10, y: 10 } });
        await ctxMenu(page).locator('[data-canvas-menu="copy-image"]').click();
        await expect(notice(page)).toHaveText('画像としてコピーしました。 大きいので 0.8 倍に縮めて書き出しました（長い辺は 8192px まで）。');
        // 範囲 10100 + 32 = 10132 × 112 → 2 倍では 20264px。長い辺を 8192px に（0.8 倍）— webview のクリップボードに入った PNG
        const url = await clipboardPng(page);
        expect(url).toBeTruthy();
        const png = await readPng(page, url!, [[1, 1]]);
        expect(png.w).toBe(8192);
        expect(png.h).toBe(Math.round(112 * 8192 / 10132));
        expect(await sent(page, 'exportCanvasImage'), 'webview のクリップボードで写せたら host には送らない').toHaveLength(0);

        // 保存: 保存の画面で SVG を選んだ（SVG は 1 倍のベクターのまま — 縮めていない）→ 縮めたとは知らせない。PNG を選んだら知らせる
        await page.evaluate(() => (window as any).__testApi.setExportReply({ fileName: 'wide.svg' }));
        await page.locator('.canvas-item[data-id="l"]').click({ button: 'right', position: { x: 10, y: 10 } });
        await ctxMenu(page).locator('[data-canvas-menu="save-image"]').click();
        const m = await lastExport(page);
        expect(m.mode).toBe('save');
        expect(await readSvg(page, m.svg)).toMatchObject({ width: '10132', height: '112' });
        await expect(notice(page)).toHaveText('画像を保存しました（wide.svg）。');
        await page.evaluate(() => (window as any).__testApi.setExportReply({ fileName: 'wide.png' }));
        await page.locator('.canvas-item[data-id="l"]').click({ button: 'right', position: { x: 10, y: 10 } });
        await ctxMenu(page).locator('[data-canvas-menu="save-image"]').click();
        await expect.poll(async () => (await sent(page, 'exportCanvasImage')).length).toBe(2);
        await expect(notice(page)).toHaveText('画像を保存しました（wide.png）。 大きいので 0.8 倍に縮めて書き出しました（長い辺は 8192px まで）。');
    });

    test('CSI-AC-1: とても大きい選択（倍率が 0.01 倍より小さくなる）でも、縮めたことと倍率を知らせる（0 倍と出さない・知らせを落とさない）', async ({ page }) => {
        await setup(page, {
            version: 1, id: 'c', title: 'far',
            items: [
                { id: 'l', type: 'sticky', x: 0, y: 0, w: 100, h: 80, text: 'L' },
                { id: 'r', type: 'sticky', x: 1000000, y: 0, w: 100, h: 80, text: 'R' },
            ],
            edges: [],
        });
        await page.locator('.canvas-root').focus();
        await page.keyboard.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a');
        await page.evaluate(() => (window as any).__testApi.setExportReply({ fileName: 'far.png' }));
        await page.evaluate(() => (window as any).FractalCanvas.setView({ x: 40, y: 40, scale: 1 }));
        await page.locator('.canvas-item[data-id="l"]').click({ button: 'right', position: { x: 10, y: 10 } });
        await ctxMenu(page).locator('[data-canvas-menu="save-image"]').click();
        const m = await lastExport(page);
        // 範囲 1000100 + 32 = 1000132 → 8192 / 1000132 = 0.00819… 倍（小数 2 桁で切ると 0 — 有効数字 2 桁で 0.0082）
        const png = await readPng(page, m.png, [[1, 1]]);
        expect(png.w).toBe(8192);
        await expect(notice(page)).toHaveText('画像を保存しました（far.png）。 大きいので 0.0082 倍に縮めて書き出しました（長い辺は 8192px まで）。');
    });

    test('CSI-AC-1: タブの入った文字（pre-wrap — 画面は tab-size の幅）は、タブより後ろの字を画面と同じ位置に描く（SVG ではタブが空白 1 つ分になる — タブの所で区切って続きを画面の位置から）', async ({ page }) => {
        await setup(page, { version: 1, id: 'c', title: 'tab', items: [
            { id: 's', type: 'sticky', x: 40, y: 40, w: 260, h: 120, text: 'Name:\tValue\n\tTabbed line' },
            { id: 't', type: 'text', x: 40, y: 220, w: 260, h: 40, text: 'A\tB\tC' },
        ], edges: [] });
        await page.evaluate(() => (window as any).FractalCanvas.setView({ x: 0, y: 0, scale: 1 }));
        await clickItem(page, 's');
        await clickItem(page, 't', true);
        await chooseFromMore(page, 'save-image');
        const m = await lastExport(page);
        const r = await page.evaluate((svgText) => {
            const world = document.querySelector('.canvas-world')!.getBoundingClientRect();
            const scale = (window as any).FractalCanvas.getView().scale;
            /** 画面の字の左端（world の x）: item の文字の node の中の n 番目の ch */
            const screenX = (id: string, ch: string, nth = 0) => {
                const el = document.querySelector('.canvas-item[data-id="' + id + '"] .canvas-item-text')!;
                const node = Array.from(el.childNodes).find((n) => n.nodeType === 3)!;
                let at = -1;
                for (let k = 0; k <= nth; k++) { at = node.nodeValue!.indexOf(ch, at + 1); }
                const range = document.createRange();
                range.setStart(node, at); range.setEnd(node, at + 1);
                return (range.getClientRects()[0].left - world.left) / scale;
            };
            // 書き出した SVG を画面に置いて、字の位置を読む（SVG の字の並べ方のまま — getStartPositionOfChar）
            const host = document.createElement('div');
            host.style.cssText = 'position:fixed;left:0;top:0;opacity:0;pointer-events:none';
            host.appendChild(document.importNode(new DOMParser().parseFromString(svgText, 'image/svg+xml').documentElement, true));
            document.body.appendChild(host);
            const svg = host.querySelector('svg')!;
            const vb = svg.viewBox.baseVal;
            /** SVG の字の左端（world の x）: item の text のうち、文字に ch を含むものの n 番目の ch */
            const svgX = (id: string, ch: string, nth = 0) => {
                let seen = 0;
                for (const t of Array.from(svg.querySelectorAll('g[data-item-id="' + id + '"] text')) as SVGTextElement[]) {
                    const txt = t.textContent || '';
                    for (let i = 0; i < txt.length; i++) {
                        if (txt[i] !== ch) { continue; }
                        if (seen++ === nth) { return t.getStartPositionOfChar(i).x + 0 * vb.x; }
                    }
                }
                return NaN;
            };
            const out = {
                value: [screenX('s', 'V'), svgX('s', 'V')],
                tabbed: [screenX('s', 'T'), svgX('s', 'T')],
                b: [screenX('t', 'B'), svgX('t', 'B')],
                c: [screenX('t', 'C'), svgX('t', 'C')],
                texts: Array.from(svg.querySelectorAll('g[data-item-id="s"] text')).map((t) => t.textContent),
            };
            host.remove();
            return out;
        }, m.svg);
        for (const k of ['value', 'tabbed', 'b', 'c'] as const) {
            const [screen, inSvg] = r[k];
            expect(Math.abs(screen - inSvg), `${k}: 画面 ${screen} / SVG ${inSvg}`).toBeLessThan(1);
        }
        expect(r.texts, 'タブそのものは描かない（文字はそのまま）').toEqual(['Name:Value', 'Tabbed line']);
    });

    test('CSI-AC-1: 長い文の付箋でも、切り抜き（付箋の箱）より下の見えない字は 1 字ずつ測らない（画面を固めない）', async ({ page }) => {
        const long = Array.from({ length: 4000 }, (_, i) => String.fromCharCode(0x3042 + (i % 80))).join('');
        await setup(page, { version: 1, id: 'c', title: 'long', items: [{ id: 's', type: 'sticky', x: 40, y: 40, w: 240, h: 240, text: long }], edges: [] });
        await clickItem(page, 's');
        // 書き出しの間に測った回数（Range.getClientRects — 字ごとに 1 回）
        await page.evaluate(() => {
            const w = window as any;
            const orig = Range.prototype.getClientRects;
            w.__rects = 0;
            Range.prototype.getClientRects = function () { w.__rects++; return orig.call(this); };
        });
        await chooseFromMore(page, 'save-image');
        const m = await lastExport(page);
        const rects = await page.evaluate(() => (window as any).__rects);
        // 見えるのは 216 × 216 の中の 10 行ほど（1 行 15 字ほど）— 全部の 4000 字は測らない
        expect(rects, `測った回数 ${rects}`).toBeLessThan(600);
        const svg = await readSvg(page, m.svg);
        expect(svg.items).toEqual(['s']);
        const lines = await page.evaluate((t) => new DOMParser().parseFromString(t, 'image/svg+xml').querySelectorAll('g[data-item-id="s"] text').length, m.svg);
        expect(lines, '見えている行は描く').toBeGreaterThan(5);
    });

    test('CSI-AC-1: item に色の transition があっても、書き出しは明るいテーマの色（読む間は transition を止める）。戻した後に transition を走らせない（画面がちらつかない）', async ({ page }) => {
        await setup(page, board(), { theme: 'dark' });
        await page.addStyleTag({ content: '.canvas-item, .canvas-item * { transition: color 3s linear, background-color 3s linear, fill 3s linear, stroke 3s linear; }' });
        await clickItem(page, 'a');
        await clickItem(page, 'b', true);
        await chooseFromMore(page, 'save-image');
        const m = await lastExport(page);
        const svg = await readSvg(page, m.svg);
        expect(svg.fillB, 'クラスの文字は明るいテーマの本文の色（暗いテーマの色のまま書き出さない）').toBe('#18181b');
        const rgb = /^#(..)(..)(..)$/.exec(svg.shapeB || '')!.slice(1).map((h) => parseInt(h, 16));
        expect(Math.min(...rgb), `図形の地 ${svg.shapeB}`).toBeGreaterThan(180);
        // 書き出しの後、canvas の中で動いている transition は無い（明るい色から元の色へ動かない）
        const running = await page.evaluate(() => {
            const root = document.querySelector('.canvas-root')!;
            return document.getAnimations().filter((a) => {
                const t = (a.effect as KeyframeEffect | null)?.target;
                return !!t && root.contains(t as Node);
            }).length;
        });
        expect(running).toBe(0);
        expect(await page.locator('.canvas-root').getAttribute('class')).not.toContain('canvas-root--exporting');
        expect(await page.evaluate(() => document.documentElement.getAttribute('data-fr-theme'))).toBe('dark');
    });

    test('CSI-AC-1: 公開の口 CanvasRender.exportSvg も、埋め込む画像の href は base64 の data URL の形の全体を確かめる（属性を閉じる文字を通さない — 保存した SVG で script を動かさない）', async ({ page }) => {
        await setup(page, board());
        const r = await page.evaluate(() => {
            const w = window as any;
            const evil = 'data:image/png;base64,AAAA" onload="window.__pwn=1';
            const part = w.CanvasRender.exportSvg({
                doc: w.FractalCanvas.getDoc(), itemIds: ['img'], edgeIds: [], world: document.querySelector('.canvas-world'),
                scale: w.FractalCanvas.getView().scale, pad: 16,
                itemEl: (id: string) => document.querySelector('.canvas-item[data-id="' + id + '"]'), edgeEl: () => null,
                imageHref: () => evil, frameColor: '#888888',
            });
            const text = w.CanvasRender.exportSvgString(part, part.width, part.height);
            const d = new DOMParser().parseFromString(text, 'image/svg+xml');
            return {
                missing: part.missingImages,
                onAttrs: Array.from(d.querySelectorAll('*')).filter((e) => Array.from(e.attributes).some((a) => /^on/i.test(a.name))).length,
                images: d.querySelectorAll('image').length,
                hasQuote: text.indexOf('AAAA"') >= 0,
            };
        });
        expect(r).toEqual({ missing: 1, onAttrs: 0, images: 0, hasQuote: false });
    });

    test('CSI-AC-2: 選んだものの上の右クリックに「画像としてコピー」「画像として保存…」。コピーはまず webview のクリップボードへ（画面のある手元の機械 — remote の窓でも）。写せなければ PNG だけを host のクリップボードの口へ送り、写せた・写せなかった（保存を勧める）を知らせる', async ({ page }) => {
        // レイヤーが 1 枚の図（今までは item の上の右クリック = 横のメニュー）
        const one = board();
        await setup(page, { version: 3, id: 'c', title: '一枚', items: one.items.slice(0, 3).map((it: any) => { const x = { ...it }; delete x.layer; return x; }), edges: [{ id: 'e1', from: 'a', to: 'b' }] });
        await clearClipboard(page);
        await clickItem(page, 'a');
        await clickItem(page, 'b', true);
        // 選んでいる item の上の右クリック = 縦のメニュー（リンクを置く… の後に画像の 2 つ）。選んだままで、浮くパネルは隠れる
        await page.locator('.canvas-item[data-id="a"]').click({ button: 'right', position: { x: 20, y: 20 } });
        const menu = ctxMenu(page);
        await expect(menu).toBeVisible();
        await expect(menu).toHaveAttribute('data-menu-kind', 'item');
        await expect(menu.locator('[data-canvas-menu="place-link"]')).toBeFocused();
        // spec 20261212-1730-canvas-zorder-step-frame-fill D3: 画像の後に重なり順（最前面へ・1 つ前へ・1 つ後ろへ・最背面へ）
        await expect(menu.locator('.canvas-context-menu-item')).toHaveText(['リンクを置く…', '画像としてコピー', '画像として保存…', '最前面へ', '1 つ前へ', '1 つ後ろへ', '最背面へ']);
        expect(await selection(page)).toEqual({ items: ['a', 'b'], edges: [] });
        await expect(panel(page)).toBeHidden();
        // ↓ で選び Enter（キーはメニューだけが受ける）
        await page.keyboard.press('ArrowDown');
        await expect(menu.locator('[data-canvas-menu="copy-image"]')).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(notice(page)).toHaveText('画像としてコピーしました。');
        // webview のクリップボードに PNG（2 倍 — a・b の箱 (40,40)-(500,180) + 16px）。host には送らない
        const url = await clipboardPng(page);
        expect(url).toBeTruthy();
        const shot = await readPng(page, url!, [[2, 2]]);
        expect([shot.w, shot.h]).toEqual([(500 - 40 + 32) * 2, (180 - 40 + 32) * 2]);
        expect(isWhite(shot.px[0])).toBe(true);
        expect(await sent(page, 'exportCanvasImage')).toHaveLength(0);

        // webview のクリップボードが断った（窓に focus が無い など）: PNG だけを host のクリップボードの口へ
        await blockWebviewClipboard(page);
        await page.locator('.canvas-item[data-id="b"]').click({ button: 'right', position: { x: 20, y: 20 } });
        await ctxMenu(page).locator('[data-canvas-menu="copy-image"]').click();
        const m = await lastExport(page);
        expect(m.mode).toBe('copy');
        expect(m.png).toMatch(/^data:image\/png;base64,iVBORw0KGgo/);
        expect(m.svg, 'コピーは PNG だけ').toBeUndefined();
        await expect(notice(page)).toHaveText('画像としてコピーしました。');

        // host も写せなかった（環境が許さない — remote の窓など）: 保存を勧める
        await page.evaluate(() => (window as any).__testApi.setExportReply({ ok: false, error: 'clipboard' }));
        await page.locator('.canvas-item[data-id="b"]').click({ button: 'right', position: { x: 20, y: 20 } });
        await ctxMenu(page).locator('[data-canvas-menu="copy-image"]').click();
        await expect.poll(async () => (await sent(page, 'exportCanvasImage')).length).toBe(2);
        await expect(notice(page)).toHaveText('クリップボードに画像を書き込めませんでした。「画像として保存…」で保存できます。');

        // 選んでいない item の上（レイヤーが 1 枚）は今までどおり何も無い所と同じ横のメニュー（選ばない — spec 20261208-1213 D1）
        await page.keyboard.press('Escape');
        await page.mouse.click(5, 300);
        await page.locator('.canvas-item[data-id="c"]').click({ button: 'right', position: { x: 30, y: 10 } });
        await expect(ctxMenu(page)).toHaveClass(/canvas-context-menu--bar/);
        await expect(ctxMenu(page).locator('[data-canvas-menu="copy-image"]')).toHaveCount(0);
    });

    test('CSI-AC-2: 浮くパネルの「…」と線のメニューからも（「…」の選択肢は実行する操作 — 押した状態を持たない）。保存は PNG と SVG の両方を host の保存の画面へ送り、保存した名前を知らせる（やめたら何も出さない・足した名前のファイルがあれば名前を出して知らせる）。読み取り専用では出さない', async ({ page }) => {
        await setup(page, board());
        await clickItem(page, 'a');
        const more = panel(page).locator('.canvas-float-btn[data-float-op="more"]');
        await expect(more).toHaveAttribute('aria-label', 'ほかの操作');
        await expect(more).toHaveAttribute('aria-haspopup', 'true');
        await more.click();
        const opts = page.locator('.canvas-float-pop .canvas-float-option');
        await expect(opts).toHaveText(['画像としてコピー', '画像として保存…']);
        // 押すと実行する操作（切り替えではない）— 読み上げで「切り替えボタン、オフ」と案内しないように aria-pressed を持たない
        expect(await opts.evaluateAll((bs) => bs.map((b) => b.hasAttribute('aria-pressed')))).toEqual([false, false]);
        await page.evaluate(() => (window as any).__testApi.setExportReply({ fileName: '設計図.svg' }));
        await opts.nth(1).click();
        const m = await lastExport(page);
        expect(m.mode).toBe('save');
        expect(m.png).toMatch(/^data:image\/png;base64,/);
        expect(m.svg).toMatch(/^<svg[\s>]/);
        await expect(notice(page)).toHaveText('画像を保存しました（設計図.svg）。');

        // 保存の画面でやめた: 知らせない
        await page.evaluate(() => (window as any).__testApi.setExportReply({ ok: false, error: 'cancelled' }));
        await more.click();
        await opts.nth(1).click();
        await expect.poll(async () => (await sent(page, 'exportCanvasImage')).length).toBe(2);
        await expect(notice(page)).toBeHidden();

        // 拡張子を足した名前のファイルがもうあった（host は上書きしない — exists と名前）: 理由と名前を知らせる（「保存できませんでした」だけにしない）
        await page.evaluate(() => (window as any).__testApi.setExportReply({ ok: false, error: 'exists', fileName: '設計図.png' }));
        await more.click();
        await opts.nth(1).click();
        await expect.poll(async () => (await sent(page, 'exportCanvasImage')).length).toBe(3);
        await expect(notice(page)).toHaveText('同じ名前のファイル（設計図.png）がすでにあるため、保存しませんでした。別の名前で保存してください。');

        // 線のメニュー: 画像の 2 つは「ラベルを編集」「削除」の前（削除は最後のまま）。選んだ線だけを画像に
        await page.evaluate(() => (window as any).__testApi.setExportReply(null));
        await page.keyboard.press('Escape');
        const mid = await page.evaluate(() => { const w = window as any; const d = w.FractalCanvas.getDoc(); return w.CanvasRender.edgeMidpoint(d, d.edges.find((e: any) => e.id === 'e1')); });
        const sp = await screenOf(page, mid);
        await page.mouse.click(sp.x, sp.y, { button: 'right' });
        const items = await ctxMenu(page).locator('.canvas-context-menu-item').evaluateAll((bs) => bs.map((b) => b.getAttribute('data-canvas-menu')));
        expect(items.slice(-4)).toEqual(['copy-image', 'save-image', 'edge-edit-label', 'edge-delete']);
        await ctxMenu(page).locator('[data-canvas-menu="save-image"]').click();
        await expect.poll(async () => (await sent(page, 'exportCanvasImage')).length).toBe(4);
        expect(await page.evaluate(() => (window as any).FractalCanvas.getSelection())).toEqual({ items: [], edges: ['e1'] });
        const edgeSvg = await readSvg(page, (await lastExport(page)).svg);
        expect([edgeSvg.items, edgeSvg.edges]).toEqual([[], ['e1']]);

        // 読み取り専用（新しい版の canvas）: 「…」も右クリックのメニューも出さない
        await setup(page, { ...board(), version: 99 });
        await clickItem(page, 'a');
        await expect(panel(page).locator('.canvas-float-btn[data-float-op="more"]')).toHaveCount(0);
        await page.locator('.canvas-item[data-id="a"]').click({ button: 'right', position: { x: 20, y: 20 } });
        await expect(ctxMenu(page)).toHaveCount(0);
    });

    test('CSI-AC-2: Notes の面でも — 埋め込む画像は本物の host が note の images/ から読み、コピーはまず webview のクリップボード・写せなければ host の画像のクリップボードの口（OS の道具へ一時ファイルの PNG）、保存は host の保存の画面で選んだ形（SVG）で書く', async ({ page }) => {
        const env = await bootNotes(page);
        await clearClipboard(page);
        // 付箋と画像（note の images/ の赤い PNG）を選んで、付箋の上の右クリック → 画像としてコピー
        await clickItem(page, 's');
        await clickItem(page, 'p', true);
        await page.locator('.canvas-item[data-id="s"]').click({ button: 'right', position: { x: 20, y: 20 } });
        await ctxMenu(page).locator('[data-canvas-menu="copy-image"]').click();
        await env.pumpUntil(() => env.handled.some((m: any) => m.type === 'notesCanvasExportImages'));
        await expect(notice(page)).toHaveText('Copied as an image.');
        // webview のクリップボードに PNG（host が note の images/ から読んだ赤い画像入り）。host の道具は使わない
        const url = await clipboardPng(page);
        expect(url).toBeTruthy();
        const viaWebview = await readPng(page, url!, [[2, 2], [(100 - 24) * 2, (305 - 24) * 2]]);
        expect([viaWebview.w, viaWebview.h]).toEqual([(200 - 40 + 32) * 2, (350 - 40 + 32) * 2]);
        expect(isRed(viaWebview.px[1]), `note の images/ の赤い PNG: ${viaWebview.px[1]}`).toBe(true);
        expect(env.handled.map((m: any) => m.type)).not.toContain('notesExportCanvasImage');
        expect(env.spawns).toHaveLength(0);

        // webview のクリップボードが断った: host の画像のクリップボードの口（OS の道具）へ
        await blockWebviewClipboard(page);
        await page.locator('.canvas-item[data-id="s"]').click({ button: 'right', position: { x: 20, y: 20 } });
        await ctxMenu(page).locator('[data-canvas-menu="copy-image"]').click();
        await env.pumpUntil(() => env.spawns.length === 1);
        // host が読んだ画像（note の images/ の中の実体）を webview に返した
        const handled = env.handled.map((m: any) => m.type);
        expect(handled).toContain('notesCanvasExportImages');
        expect(handled).toContain('notesExportCanvasImage');
        // OS の道具（macOS = osascript / Windows = PowerShell / ほか = xclip）に渡した一時ファイルは PNG・2 倍・画像の中身入り。写した後は消す
        const sp = env.spawns[0];
        expect(sp.bytes.slice(0, 8).toString('latin1')).toBe('\x89PNG\r\n\x1a\n');
        expect(fs.existsSync(sp.file), '一時ファイルは消す').toBe(false);
        const png = await readPng(page, 'data:image/png;base64,' + sp.bytes.toString('base64'), [[2, 2], [(100 - 24) * 2, (305 - 24) * 2]]);
        expect([png.w, png.h]).toEqual([(200 - 40 + 32) * 2, (350 - 40 + 32) * 2]);
        expect(isWhite(png.px[0])).toBe(true);
        expect(isRed(png.px[1]), `note の images/ の赤い PNG: ${png.px[1]}`).toBe(true);
        // このハーネスの Notes の i18n の表は空（window.__outlinerMessages = {}）なので canvas.js の英語の既定の文言（ja は上の 2 つの test）
        await expect(notice(page)).toHaveText('Copied as an image.');

        // OS の道具が失敗した（環境が許さない）: 保存を勧める
        env.spawnExit = 1;
        await page.locator('.canvas-item[data-id="s"]').click({ button: 'right', position: { x: 20, y: 20 } });
        await ctxMenu(page).locator('[data-canvas-menu="copy-image"]').click();
        await env.pumpUntil(() => env.spawns.length === 2);
        await expect(notice(page)).toHaveText('Could not write the image to the clipboard. Use “Save as image…” to save it instead.');

        // 保存: host の保存の画面（PNG / SVG — 既定は note のフォルダの外の Downloads か home）で SVG を選ぶ → SVG を書く
        env.saveTo = path.join(env.out, 'board.svg');
        await panel(page).locator('.canvas-float-btn[data-float-op="more"]').click();
        await page.locator('.canvas-float-pop .canvas-float-option[data-float-value="save-image"]').click();
        await env.pumpUntil(() => fs.existsSync(path.join(env.out, 'board.svg')));
        expect(env.saveCalls).toHaveLength(1);
        expect(env.saveCalls[0].filters).toEqual({ PNG: ['png'], SVG: ['svg'] });
        expect(path.basename(env.saveCalls[0].defaultUri.fsPath)).toBe('ボード.png');
        expect(path.dirname(env.saveCalls[0].defaultUri.fsPath)).toBe(env.exportHost.defaultNotesExportDir());
        expect(path.dirname(env.saveCalls[0].defaultUri.fsPath).startsWith(env.note), 'note のフォルダには書かない').toBe(false);
        const written = fs.readFileSync(path.join(env.out, 'board.svg'), 'utf8');
        expect(written).toMatch(/^<svg[\s>]/);
        expect(written).toContain('data-item-id="p"');
        expect(written).toContain('xlink:href="data:image/png;base64,');
        await expect(notice(page)).toHaveText('Saved the image (board.svg).');
    });

    test('CLL-AC-4: 線に付いた線を選んだ所の画像（保存の SVG・PNG）でも、付いた端は相手の線の上の位置で描く（相手の線を選んでいなくても — ファイルの古い点ではなく、縦の線・曲線の上の割合の所。範囲もその位置で）', async ({ page }) => {
        await setup(page, {
            version: 3, id: 'c', title: '付いた線', items: [],
            edges: [
                { id: 'l', fromPoint: { x: 100, y: 100 }, toPoint: { x: 100, y: 500 }, toEnd: 'none' },
                { id: 'cv', fromPoint: { x: 400, y: 100 }, toPoint: { x: 600, y: 400 }, route: 'curve', toEnd: 'none' },
                // ファイルの点は古い値（古い版で書き換わった — つながりが勝つ: D1）
                { id: 'm', fromPoint: { x: 5, y: 5 }, toPoint: { x: 7, y: 7 }, fromOn: { edge: 'l', t: 0.25 }, toOn: { edge: 'cv', t: 0.5 } },
            ],
        });
        const want = await page.evaluate(() => {
            const w = window as any;
            const g = w.CanvasRender.edgeGeometries(w.FractalCanvas.getDoc());
            return { from: { x: g.m.x1, y: g.m.y1 }, to: { x: g.m.x2, y: g.m.y2 }, cv: w.CanvasModel.edgeShapePointAt(g.cv, 0.5) };
        });
        expect(want.from).toEqual({ x: 100, y: 200 });
        expect(Math.hypot(want.to.x - want.cv.x, want.to.y - want.cv.y)).toBeLessThan(1e-9);
        await clickEdge(page, 'm');
        expect(await selection(page)).toEqual({ items: [], edges: ['m'] });
        await chooseFromMore(page, 'save-image');
        const m = await lastExport(page);
        const got = await page.evaluate((text) => {
            const d = new DOMParser().parseFromString(text, 'image/svg+xml');
            const path = d.querySelector('g[data-edge-id="m"] path');
            const nums = ((path && path.getAttribute('d')) || '').match(/-?\d+(\.\d+)?(e-?\d+)?/g) || [];
            return { edges: Array.from(d.querySelectorAll('g[data-edge-id]')).map((g) => g.getAttribute('data-edge-id')), nums: nums.map(Number), viewBox: d.documentElement.getAttribute('viewBox') };
        }, m.svg);
        // 選んだ線だけ（相手の線は選んでいない — 入れない）。線の始まり・終わりは付いた端の位置
        expect(got.edges).toEqual(['m']);
        expect(got.nums[0]).toBeCloseTo(want.from.x, 3);
        expect(got.nums[1]).toBeCloseTo(want.from.y, 3);
        expect(got.nums[got.nums.length - 2]).toBeCloseTo(want.to.x, 3);
        expect(got.nums[got.nums.length - 1]).toBeCloseTo(want.to.y, 3);
        // 範囲（viewBox）も付いた端の位置から（古い点 (5, 5) を含まない）
        const [vx, vy, vw, vh] = String(got.viewBox).split(' ').map(Number);
        expect(vx).toBeGreaterThan(50);
        expect(vy).toBeGreaterThan(150);
        expect(vx + vw).toBeGreaterThanOrEqual(Math.floor(want.to.x));
        expect(vy + vh).toBeLessThan(400);
    });
});

/** vscode.Uri.file の代わり（scheme・path・fsPath・with） */
function fileUri(p: string): any {
    return { scheme: 'file', fsPath: p, path: p, with: (c: { path?: string }) => fileUri(c.path !== undefined ? c.path : p), toString: () => 'file://' + p };
}

/** 本物の Notes の host（handleNotesMessage + NotesFileManager）を vscode と child_process の stub で読む（OS の clipboard・保存の画面に触らない） */
function loadNotesHost(env: any): any {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Module = require('module');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const realCp = require('child_process');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { EventEmitter } = require('events');
    const fakeSpawn = (cmd: string, args: string[]) => {
        const m = /([^"' ]*fractal-canvas-[0-9a-f]+\.png)/.exec((args || []).join(' '));
        const file = m ? m[1] : '';
        env.spawns.push({ cmd, args, file, bytes: file && fs.existsSync(file) ? fs.readFileSync(file) : Buffer.alloc(0) });
        const proc: any = new EventEmitter();
        proc.stderr = new EventEmitter();
        proc.stdout = new EventEmitter();
        setTimeout(() => proc.emit('close', env.spawnExit), 5);
        return proc;
    };
    const vscodeStub = {
        workspace: {
            getConfiguration: () => ({ get: () => undefined }),
            fs: {
                delete: async () => { throw new Error('no trash in test'); },
                writeFile: async (uri: any, bytes: Uint8Array) => { fs.writeFileSync(uri.fsPath, bytes); },
            },
        },
        Uri: { file: (p: string) => fileUri(p), joinPath: (base: any, ...parts: string[]) => fileUri(path.join(base.fsPath, ...parts)) },
        commands: { executeCommand: () => { /* noop */ } },
        window: {
            showErrorMessage: () => { /* noop */ }, showInformationMessage: () => { /* noop */ }, showWarningMessage: async () => undefined,
            showSaveDialog: async (o: any) => { env.saveCalls.push(o); return env.saveTo ? fileUri(env.saveTo) : undefined; },
        },
        env: { clipboard: { writeText: async () => { /* noop */ } } }, ViewColumn: {}, EventEmitter: class {},
    };
    const orig = Module._load;
    const clear = () => Object.keys(require.cache).filter((k) => k.includes(`${path.sep}src${path.sep}`)).forEach((k) => { delete require.cache[k]; });
    Module._load = function (r: string) {
        if (r === 'vscode') { return vscodeStub; }
        if (r === 'child_process') { return { ...realCp, spawn: fakeSpawn }; }
        // eslint-disable-next-line prefer-rest-params
        return orig.apply(this, arguments as any);
    };
    try {
        clear();
        return {
            NotesFileManager: require('../../src/shared/notes-file-manager').NotesFileManager,
            mh: require('../../src/shared/notes-message-handler'),
            exportHost: require('../../src/shared/canvas-image-export-host'),
        };
    } finally {
        Module._load = orig;
        clear();
    }
}

const notesDirs: string[] = [];
test.afterAll(() => { for (const d of notesDirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* noop */ } } });

/** 一時フォルダの note に canvas（付箋 s・note の images/ の赤い PNG の画像 p）を作って Notes の面で開き、webview ⇄ 本物の host を往復させる */
async function bootNotes(page: Page) {
    const env: any = { spawns: [], spawnExit: 0, saveCalls: [], saveTo: null, handled: [] };
    const H = loadNotesHost(env);
    env.exportHost = H.exportHost;
    const note = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'csi-notes-')));
    const out = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'csi-out-')));
    notesDirs.push(note, out);
    env.note = note;
    env.out = out;
    const fm = new H.NotesFileManager(note);
    fm.loadStructure();
    const outPath: string = fm.createFile('計画', null, null);
    const canvasPath: string = fm.createCanvasFile('ボード', null, null);
    const imgDir: string = fm.getMdImagesDirPath();
    fs.mkdirSync(imgDir, { recursive: true });
    fs.writeFileSync(path.join(imgDir, 'dot.png'), Buffer.from(RED_PNG.split(',')[1], 'base64'));
    const doc = JSON.parse(fs.readFileSync(canvasPath, 'utf8'));
    doc.items = [
        { id: 's', type: 'sticky', x: 40, y: 40, w: 160, h: 120, text: 'S' },
        { id: 'p', type: 'image', x: 40, y: 260, w: 120, h: 90, src: path.relative(note, path.join(imgDir, 'dot.png')).split(path.sep).join('/') },
    ];
    fs.writeFileSync(canvasPath, JSON.stringify(doc));
    fm.openFile(outPath);
    const fromHost: any[] = [];
    const sender = { postMessage: (m: unknown) => { fromHost.push(JSON.parse(JSON.stringify(m))); } };
    const platform: any = {
        navigateInAppLink: () => { /* noop */ }, openExternalLink: () => { /* noop */ }, savePanelCollapsed: () => { /* noop */ },
        saveLastOpenedFile: () => { /* noop */ }, mdMainClosed: () => { /* noop */ }, getAllNoteFolders: () => [note],
        showInformationMessage: () => { /* noop */ }, showErrorMessage: () => { /* noop */ },
    };
    await page.goto('/standalone-notes.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    await page.evaluate(({ fileList, cur, structure, folderName }) => {
        const api = (window as any).__testApi;
        api.initNotesPanel(fileList, cur, structure, null, folderName);
        api.initTabManager({ syncFromHost: true });
        api.tabManager.initFirstTab(cur, 'out', '計画');
        api.notesMessages.length = 0;
    }, { fileList: fm.listFiles(), cur: outPath, structure: fm.getStructureForWebview(), folderName: path.basename(note) });

    async function deliver() {
        for (const r of fromHost.splice(0)) { await page.evaluate((x) => (window as any).__testApi.emitHostMessage(x), r); }
    }
    /** webview が送った message を本物の host に渡し、返事を webview に返す（cond が真になるまで — 画像を作る間は待つ） */
    env.pumpUntil = async (cond: () => boolean) => {
        const until = Date.now() + 15000;
        while (Date.now() < until) {
            const msgs: any[] = await page.evaluate(() => (window as any).__testApi.notesMessages.splice(0));
            for (const m of msgs) { env.handled.push(m); await H.mh.handleNotesMessage(m, fm, sender, platform); }
            await new Promise((r) => setTimeout(r, 30));
            await deliver();
            if (cond() && !msgs.length && !fromHost.length) { return; }
            await page.waitForTimeout(30);
        }
        throw new Error('pumpUntil: timed out');
    };
    await H.mh.handleNotesMessage({ type: 'notesOpenFile', filePath: canvasPath }, fm, sender, platform);
    await deliver();
    await expect(page.locator('.canvas-container .canvas-item[data-id="p"]')).toBeVisible();
    await page.evaluate(() => (window as any).FractalCanvas.setView({ x: 0, y: 0, scale: 1 }));
    return env;
}

// ─── spec 20261212-1730-canvas-zorder-step-frame-fill D1: 選んだ所の画像のフレームの中の色 ───
// 落ちることの確かめ方: 作業ツリーの写しで canvas-render.js の frameFillCss を前の色の 12% の rgba に戻すと、保存の SVG の中の色が半透明
// （fill-opacity 0.12）・PNG の重なった所が 2 つの色の混ざった色になって落ちる（2026-12-12 に確かめた）
test.describe('選んだ所の画像のフレームの色（spec 20261212-1730-canvas-zorder-step-frame-fill）', () => {
    const hexRgb = (h: string) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
    /** 色を白（書き出しの地 — EXPORT_BG）と 12% で混ぜた色（テストの側で数える） */
    const onWhite = (hex: string) => hexRgb(hex).map((c) => c * 0.12 + 255 * 0.88);
    const close = (p: number[], q: number[], tol = 3) => p.slice(0, 3).every((v, i) => Math.abs(v - q[i]) <= tol);
    const PURPLE = '#a855f7', GREEN = '#22c55e';

    test('CZF-AC-1: 選んだ所の画像（保存の SVG・PNG）でも、フレームの中の色は色を書き出しの地（白）と 12% で混ぜた不透明な色 — 重なったフレームは手前の色だけ（混ざらない）・透明のフレームの下は奥のフレームの色。画面が暗いテーマでも白の地と混ぜる', async ({ page }) => {
        await setup(page, {
            version: 2, id: 'c', title: 'フレーム', edges: [],
            items: [
                { id: 'vpc', type: 'frame', x: 40, y: 40, w: 600, h: 400, text: 'VPC', color: 'purple' },
                { id: 'pub', type: 'frame', x: 200, y: 160, w: 300, h: 200, text: 'Public', color: 'green', corner: 'square' },
                { id: 'glass', type: 'frame', x: 520, y: 300, w: 200, h: 200, text: 'Glass', color: 'red', fill: 'none' },
            ],
        }, { theme: 'dark' });
        for (const [i, id] of ['vpc', 'pub', 'glass'].entries()) {
            await page.locator(`.canvas-item[data-id="${id}"] .canvas-frame-label`).click({ modifiers: i ? ['Shift'] : [] });
        }
        expect((await selection(page)).items.slice().sort()).toEqual(['glass', 'pub', 'vpc']);
        await chooseFromMore(page, 'save-image');
        const m = await lastExport(page);
        // SVG: vpc・pub の中の色の path は不透明（fill-opacity なし）で、色を白と 12% で混ぜた色。半透明の中の色は無い。透明の glass には中の色が無い
        const fills = await page.evaluate((text) => {
            const d = new DOMParser().parseFromString(text, 'image/svg+xml');
            const out: Record<string, Array<[string | null, string | null]>> = {};
            for (const id of ['vpc', 'pub', 'glass']) {
                out[id] = Array.from(d.querySelectorAll('g[data-item-id="' + id + '"] > path')).map((p) => [p.getAttribute('fill'), p.getAttribute('fill-opacity')] as [string | null, string | null]);
            }
            return out;
        }, m.svg as string);
        const isTint = (hex: string) => ([f, o]: [string | null, string | null]) => !!f && /^#[0-9a-f]{6}$/i.test(f) && o === null && close(hexRgb(f), onWhite(hex), 1);
        expect(fills.vpc.some(isTint(PURPLE)), JSON.stringify(fills.vpc)).toBe(true);
        expect(fills.pub.some(isTint(GREEN)), JSON.stringify(fills.pub)).toBe(true);
        expect([...fills.vpc, ...fills.pub, ...fills.glass].filter(([, o]) => o !== null && Number(o) < 0.5), '半透明の中の色').toEqual([]);
        expect(fills.glass.some(([f]) => !!f && f !== 'none' && !/^#ef4444$/i.test(f)), JSON.stringify(fills.glass)).toBe(false);
        // PNG（2 倍）: 重なった所は手前の pub の色だけ・透明の glass の下は vpc の色・glass だけの所は白い地
        const vb = (/viewBox="([-\d.]+) ([-\d.]+) /.exec(m.svg) || []).slice(1).map(Number);
        expect(vb.length).toBe(2);
        const at = (x: number, y: number): [number, number] => [Math.round((x - vb[0]) * 2), Math.round((y - vb[1]) * 2)];
        const png = await readPng(page, m.png, [at(350, 260), at(100, 100), at(580, 380), at(680, 480)]);
        expect(close(png.px[0], onWhite(GREEN)), `重なった所: ${png.px[0]} / ${onWhite(GREEN)}`).toBe(true);
        expect(close(png.px[1], onWhite(PURPLE)), `vpc: ${png.px[1]}`).toBe(true);
        expect(close(png.px[2], onWhite(PURPLE)), `透明の glass の下: ${png.px[2]}`).toBe(true);
        expect(isWhite(png.px[3]), `glass だけの所: ${png.px[3]}`).toBe(true);
        // 画面は暗いテーマのまま（中の色は暗い地の色と混ぜた色 — 書き出しの後に戻す）
        expect(await page.evaluate(() => document.documentElement.getAttribute('data-fr-theme'))).toBe('dark');
        const shown = await page.locator('.canvas-item[data-id="pub"]').evaluate((el) => getComputedStyle(el).backgroundColor);
        const srgb = /^color\(srgb ([\d.e-]+) ([\d.e-]+) ([\d.e-]+)/.exec(shown), rgbv = /^rgba?\((\d+), (\d+), (\d+)/.exec(shown);
        const lum = srgb ? srgb.slice(1).map((v) => Number(v) * 255) : (rgbv ? rgbv.slice(1).map(Number) : []);
        expect(lum.length, shown).toBe(3);
        expect(Math.max(...lum), `暗いテーマの画面の pub の中: ${shown}`).toBeLessThan(80);
    });

    // 2026-12-12 レビュー（D5）: 選んだ所の画像も画面と同じ描く重なり（同じレイヤーではフレームがいつもフレームでない item の下・フレームどうしは入れ子の
    // 浅い方が下 — 正典 paintOrderedItems）。落ちることの確かめ方: canvas-render.js の exportSvg を前の layerOrderedItems に戻すと落ちる（並びのまま
    // 外の VPC が上に描かれ、subnet と付箋が VPC の色に隠れる — 2026-12-12 に作業ツリーの写しで確かめた）
    test('CZF-AC-1: 今までの canvas（並び: 内側の subnet → 中の付箋 → 外の VPC）の選んだ所の画像も、画面と同じく VPC → subnet → 付箋の順に描く（D5）— PNG の subnet の中は subnet の色・付箋は見える', async ({ page }) => {
        await setup(page, {
            version: 2, id: 'c', title: 'フレーム', edges: [],
            items: [
                { id: 'sub', type: 'frame', x: 100, y: 120, w: 400, h: 300, text: 'Subnet', color: 'green' },
                { id: 'ec2', type: 'sticky', x: 160, y: 200, w: 160, h: 120, text: '', color: 'yellow' },
                { id: 'vpc', type: 'frame', x: 40, y: 60, w: 800, h: 500, text: 'VPC', color: 'purple' },
            ],
        });
        for (const [i, id] of ['vpc', 'sub'].entries()) {
            await page.locator(`.canvas-item[data-id="${id}"] .canvas-frame-label`).click({ modifiers: i ? ['Shift'] : [] });
        }
        await page.locator('.canvas-item[data-id="ec2"]').click({ position: { x: 150, y: 110 }, modifiers: ['Shift'] });
        expect((await selection(page)).items.slice().sort()).toEqual(['ec2', 'sub', 'vpc']);
        await chooseFromMore(page, 'save-image');
        const m = await lastExport(page);
        // SVG の並び（奥から手前）: vpc → sub → ec2
        const ids = await page.evaluate((text) => Array.from(new DOMParser().parseFromString(text, 'image/svg+xml').querySelectorAll('g[data-item-id]'))
            .map((g) => g.getAttribute('data-item-id')), m.svg as string);
        expect(ids).toEqual(['vpc', 'sub', 'ec2']);
        const vb = (/viewBox="([-\d.]+) ([-\d.]+) /.exec(m.svg) || []).slice(1).map(Number);
        const at = (x: number, y: number): [number, number] => [Math.round((x - vb[0]) * 2), Math.round((y - vb[1]) * 2)];
        const png = await readPng(page, m.png, [at(400, 380), at(250, 300), at(700, 500)]);
        expect(close(png.px[0], onWhite(GREEN)), `subnet の中: ${png.px[0]}`).toBe(true);
        expect(close(png.px[1], onWhite(PURPLE), 20) || close(png.px[1], onWhite(GREEN), 20), `付箋は見える: ${png.px[1]}`).toBe(false);
        expect(close(png.px[2], onWhite(PURPLE)), `VPC だけの所: ${png.px[2]}`).toBe(true);
    });

    // 2026-12-13 の改め（D1）: 色を選んでいない既定のフレームの中も不透明（既定の薄い灰色 #7f7f7f の 4% を地の色と混ぜた色 — 書き出しは白の地）。
    // 落ちることの確かめ方: この作業の前の src の写し（/tmp/caa2-before）で test/build-standalone-notes.js を回した html を別の port で配って回すと、保存の
    // SVG の既定のフレームの中が半透明（fill-opacity 0.04）・PNG の重なった所が濃くなって落ちる（2026-12-13 に確かめた）
    test('CZF-AC-1: 選んだ所の画像（保存の SVG・PNG）でも、色を選んでいない既定のフレームの中は不透明（既定の薄い灰色を白の地と混ぜた色）— 既定どうし・色つきの上の既定のフレームも手前の色だけ（混ざらない）', async ({ page }) => {
        const onWhiteDefault = hexRgb('#7f7f7f').map((c) => c * 0.04 + 255 * 0.96);
        await setup(page, {
            version: 2, id: 'c', title: 'フレーム', edges: [],
            items: [
                { id: 'a', type: 'frame', x: 40, y: 40, w: 400, h: 300, text: 'A' },
                { id: 'b', type: 'frame', x: 240, y: 140, w: 400, h: 300, text: 'B' },
                { id: 'v', type: 'frame', x: 700, y: 40, w: 300, h: 300, text: 'V', color: 'purple' },
                { id: 'd', type: 'frame', x: 800, y: 140, w: 300, h: 300, text: 'D' },
            ],
        }, { theme: 'dark' });
        for (const [i, id] of ['a', 'b', 'v', 'd'].entries()) {
            await page.locator(`.canvas-item[data-id="${id}"] .canvas-frame-label`).click({ modifiers: i ? ['Shift'] : [] });
        }
        expect((await selection(page)).items.slice().sort()).toEqual(['a', 'b', 'd', 'v']);
        await chooseFromMore(page, 'save-image');
        const m = await lastExport(page);
        // SVG: 既定のフレームの中の色の path は不透明（fill-opacity なし）で、既定の薄い灰色を白と混ぜた色
        const fills = await page.evaluate((text) => {
            const d = new DOMParser().parseFromString(text, 'image/svg+xml');
            const out: Record<string, Array<[string | null, string | null]>> = {};
            for (const id of ['a', 'b', 'd']) {
                out[id] = Array.from(d.querySelectorAll('g[data-item-id="' + id + '"] > path')).map((p) => [p.getAttribute('fill'), p.getAttribute('fill-opacity')] as [string | null, string | null]);
            }
            return out;
        }, m.svg as string);
        const isDefault = ([f, o]: [string | null, string | null]) => !!f && /^#[0-9a-f]{6}$/i.test(f) && o === null && close(hexRgb(f), onWhiteDefault, 1);
        for (const id of ['a', 'b', 'd']) {
            expect(fills[id].some(isDefault), `${id}: ${JSON.stringify(fills[id])}`).toBe(true);
            expect(fills[id].filter(([, o]) => o !== null && Number(o) < 0.5), `${id} の半透明の中の色`).toEqual([]);
        }
        // PNG（2 倍）: 既定どうしの重なりは 1 枚の色（濃くならない）・紫の上の既定の d は既定の色だけ・紫だけの所は紫
        const vb = (/viewBox="([-\d.]+) ([-\d.]+) /.exec(m.svg) || []).slice(1).map(Number);
        expect(vb.length).toBe(2);
        const at = (x: number, y: number): [number, number] => [Math.round((x - vb[0]) * 2), Math.round((y - vb[1]) * 2)];
        const png = await readPng(page, m.png, [at(340, 240), at(100, 100), at(900, 240), at(740, 80)]);
        expect(close(png.px[0], onWhiteDefault), `既定どうしの重なり: ${png.px[0]} / ${onWhiteDefault}`).toBe(true);
        expect(close(png.px[1], onWhiteDefault), `a だけ: ${png.px[1]}`).toBe(true);
        expect(close(png.px[2], onWhiteDefault), `紫の上の既定の d: ${png.px[2]}`).toBe(true);
        expect(close(png.px[3], onWhite(PURPLE)), `紫だけ: ${png.px[3]}`).toBe(true);
    });
});
