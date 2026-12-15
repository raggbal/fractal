/**
 * canvas-icons.spec.ts — キャンバスのアイコン集（spec 20261207-1143-canvas-icon-libraries D2 / D4 / D6 / IC-AC-2）の webview
 *
 * - IC-AC-2: 図形の一覧の「アイコン」のタブ（集ごと・分類ごと・検索欄）で探して、押す・ドラッグ・つなぐ候補の「図形…」から置くと、host が
 *   images/ へ写した画像（host が返した src — 同じアイコンは同じ写しを使い回す: D8）を label・icon つきの画像の item として置き（1 回の undo）、下に名前が出る。
 *   青丸で線をつなげ、名前はダブルクリック・Enter・浮くパネルの「名前を変える」で書ける。見つからない集は「フォルダが見つかりません」、
 *   集が無ければ案内と「アイコン集を足す…」・あれば「管理…」（spec 20261216-0347-icon-library-manager D6 — アイコン集の画面）。数千件でも 100ms 以内に絞れる（D4）
 * host の側（集を拾う・名前・まとめ・覚えた一覧・images/ への写し・Clean Unused Files）は test/unit/canvas-icon-libraries.spec.ts、
 * rc.9 との互換は test/unit/canvas-compat-rc9.spec.ts の IC-AC-2。
 *
 * ハーネス: test/build-standalone-canvas.js → test/html/standalone-canvas.html（本物の canvas.js / canvas-render.js / canvas-model.js・
 * 本物の ja の i18n の表）。host は setIconStubs / setIconPlaceStubs（本物の host と同じ形の返事 — 写す先は images/。同じアイコンは前の
 * 名前を使い回し、ほかのアイコンと同じ名前なら空いた名前）。
 */
import { test, expect, Page } from '@playwright/test';

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';
type P = { x: number; y: number };

/** 見本の画像（host が返す形 — base64 の data URL の SVG・色違い） */
const svgUrl = (color: string, w = 64, h = 64) =>
    'data:image/svg+xml;base64,' + Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" rx="6" fill="${color}"/></svg>`).toString('base64');

const AWS = { key: '/icons/aws', name: 'AWS', configured: '/icons/aws', status: 'ok', count: 3, truncated: false };
const AZURE = { key: '/icons/azure', name: 'Azure', configured: '~/azure-icons', status: 'ok', count: 1, truncated: false };
const EC2 = 'Architecture-Service-Icons/Arch_Compute/64/Arch_Amazon-EC2_64.svg';
const S3 = 'Architecture-Service-Icons/Arch_Storage/64/Arch_Amazon-Simple-Storage-Service_64.svg';
const VPC = 'Architecture-Group-Icons/Virtual-private-cloud-VPC_32.svg';
const VM = 'Icons/compute/10021-icon-service-Virtual-Machine.svg';
/** 2 つの集（AWS に 3 つ・Azure に 1 つ） */
const twoLibraries = () => ({
    libraries: [AWS, AZURE],
    icons: [
        { lib: 0, path: VPC, name: 'Virtual private cloud VPC', category: 'Architecture Group Icons', ext: 'svg', thumb: svgUrl('#8C4FFF') },
        { lib: 0, path: EC2, name: 'Amazon EC2', category: 'Architecture Service Icons / Compute', ext: 'svg', thumb: svgUrl('#ED7100') },
        { lib: 0, path: S3, name: 'Amazon Simple Storage Service', category: 'Architecture Service Icons / Storage', ext: 'svg', thumb: svgUrl('#7AA116', 96, 64) },
        { lib: 1, path: VM, name: 'Virtual Machine', category: 'compute', ext: 'svg', thumb: svgUrl('#0078D4') },
    ],
});

async function setup(page: Page, data: unknown, icons: unknown = twoLibraries()) {
    await page.goto('/standalone-canvas.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    await page.evaluate(({ d, ic }) => {
        const api = (window as any).__testApi;
        api.setIconStubs(ic);
        api.setIconPlaceStubs({});
        api.iconSrcsUsed = {};
        api.initCanvas(d);
    }, { d: data as any, ic: icons as any });
}

const doc = (page: Page) => page.evaluate(() => (window as any).FractalCanvas.getDoc());
const saved = (page: Page) => page.evaluate(() => (window as any).__testApi.getSaved());
const hostMessages = (page: Page, type: string) => page.evaluate((t) => (window as any).__testApi.messages.filter((m: any) => m.type === t), type);
const selection = (page: Page): Promise<{ items: string[]; edges: string[] }> => page.evaluate(() => (window as any).FractalCanvas.getSelection());
const palette = (page: Page) => page.locator('.canvas-shapes');
const iconsTab = (page: Page) => palette(page).locator('.canvas-palette-tab[data-palette-tab="icons"]');
const shapesTab = (page: Page) => palette(page).locator('.canvas-palette-tab[data-palette-tab="shapes"]');
const search = (page: Page) => palette(page).locator('.canvas-shapes-search');
const iconTiles = (page: Page) => palette(page).locator('.canvas-icon-tile');
const iconTile = (page: Page, name: string) => palette(page).locator(`.canvas-icon-tile[aria-label="${name}"]`);
const tileNames = (page: Page): Promise<string[]> => iconTiles(page).evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-label') || ''));
const groupTitles = (page: Page): Promise<string[]> => palette(page).locator('.canvas-icons-list .canvas-shapes-group-title').evaluateAll((ts) => ts.map((t) => t.textContent || ''));
const notes = (page: Page): Promise<string[]> => palette(page).locator('.canvas-icons-note').evaluateAll((ns) => ns.map((n) => n.textContent || ''));
const panel = (page: Page) => page.locator('.canvas-float-panel');
const floatOps = (page: Page): Promise<string[]> => panel(page).locator('.canvas-float-btn').evaluateAll((bs) => bs.map((b) => b.getAttribute('data-float-op') || ''));
const connectMenu = (page: Page) => page.locator('.canvas-connect-menu');
const labelOf = (page: Page, id: string) => page.locator(`.canvas-item[data-id="${id}"] .canvas-icon-label`);
const lastItem = async (page: Page) => { const d = await doc(page); return d.items[d.items.length - 1]; };

/** world 座標の点の画面の位置（今の表示位置・倍率で — 一覧を開くと viewport は右へずれる） */
async function screenOf(page: Page, p: P) {
    const vp = (await page.locator('.canvas-viewport').boundingBox())!;
    const v = await page.evaluate(() => (window as any).FractalCanvas.getView());
    return { x: vp.x + v.x + p.x * v.scale, y: vp.y + v.y + p.y * v.scale };
}

/** 要素の真ん中から画面の点 to（client）へドラッグする */
async function dragElementToScreen(page: Page, sel: ReturnType<Page['locator']>, to: P) {
    await sel.scrollIntoViewIfNeeded();
    const hb = (await sel.boundingBox())!;
    await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 10 });
    await page.mouse.up();
}

/** ツールバーの「図形」で一覧を開いて「アイコン」のタブへ */
async function openIcons(page: Page) {
    await page.locator('[data-canvas-action="shapes"]').click();
    await expect(palette(page)).toBeVisible();
    await iconsTab(page).click();
    await expect(iconsTab(page)).toHaveAttribute('aria-selected', 'true');
}

const icon = (id: string, x: number, y: number, extra: Record<string, unknown> = {}) => ({
    id, type: 'image', x, y, w: 64, h: 64, src: `images/${id}.svg`, label: id.toUpperCase(), icon: { library: 'AWS', path: `x/${id}.svg` }, ...extra,
});
const canvasOf = (items: any[], edges: any[] = [], version = 2) => ({ version, id: 'c', title: '', items, edges });

test.describe('キャンバスのアイコン集（spec 20261207-1143-canvas-icon-libraries）', () => {
    test('IC-AC-2: 図形の一覧の「アイコン」のタブで集ごと・分類ごとの見本を出し、検索欄・集を選ぶ欄で絞れる。見本を押すと host が images/ に写した画像を label・icon つきで画面の真ん中に置き（1 回の undo）、下に名前が出る。同じアイコンをもう 1 つ置くと host が返した同じ写し（使い回し — D8）の画像がもう 1 つ増える', async ({ page }) => {
        await setup(page, canvasOf([], [], 1));
        await openIcons(page);
        expect(await hostMessages(page, 'requestCanvasIcons')).toHaveLength(1);
        await expect(iconTiles(page)).toHaveCount(4);
        await expect(search(page)).toHaveAttribute('placeholder', 'アイコンを探す');
        // 見本の画像は描いた見本の分だけ host に頼み（data URL — 集のフォルダを webview に読ませない）、届いたら入る
        expect(await hostMessages(page, 'requestCanvasIconThumbs')).toEqual([{ type: 'requestCanvasIconThumbs', requestId: expect.any(String), items: [
            { library: '/icons/aws', path: VPC }, { library: '/icons/aws', path: EC2 }, { library: '/icons/aws', path: S3 }, { library: '/icons/azure', path: VM },
        ] }]);
        await expect(iconTile(page, 'Amazon EC2').locator('img')).toHaveAttribute('src', svgUrl('#ED7100'));
        // 集・分類ごと（集が 2 つなので見出しに集の名前も）
        expect(await groupTitles(page)).toEqual([
            'AWS · Architecture Group Icons', 'AWS · Architecture Service Icons / Compute', 'AWS · Architecture Service Icons / Storage', 'Azure · compute',
        ]);
        // 検索（語を空白で区切り — 名前・分類・集の名前に含まれるもの。大文字小文字・全角半角を区別しない）
        await search(page).fill('ec2');
        expect(await tileNames(page)).toEqual(['Amazon EC2']);
        await search(page).fill('ＡＷＳ　storage');
        expect(await tileNames(page)).toEqual(['Amazon Simple Storage Service']);
        await search(page).fill('compute');
        expect(await tileNames(page)).toEqual(['Amazon EC2', 'Virtual Machine']);
        await search(page).fill('nothing-like-this');
        await expect(iconTiles(page)).toHaveCount(0);
        expect(await notes(page)).toEqual(['当てはまるアイコンはありません']);
        await search(page).fill('');
        // 覚えた見本の画像は頼み直さない（絞り直しても・描き直しても）
        expect(await hostMessages(page, 'requestCanvasIconThumbs')).toHaveLength(1);
        await expect(iconTile(page, 'Virtual Machine').locator('img')).toHaveAttribute('src', svgUrl('#0078D4'));
        // 集を選ぶ欄（集が 2 つから）: Azure だけ — 見出しは分類だけ
        const lib = palette(page).locator('.canvas-icons-library');
        await expect(lib).toBeVisible();
        expect(await lib.locator('option').evaluateAll((os) => os.map((o) => o.textContent))).toEqual(['すべてのアイコン集', 'AWS (3)', 'Azure (1)']);
        await lib.selectOption('/icons/azure');
        expect(await tileNames(page)).toEqual(['Virtual Machine']);
        expect(await groupTitles(page)).toEqual(['compute']);
        await lib.selectOption('');
        await expect(iconTiles(page)).toHaveCount(4);

        // 押す: host に写させて（集の key と一覧の path）、返ってきた画像を画面の真ん中に置く
        const vp = (await page.locator('.canvas-viewport').boundingBox())!;
        await iconTile(page, 'Amazon EC2').click();
        await expect.poll(async () => (await doc(page)).items.length).toBe(1);
        expect(await hostMessages(page, 'placeCanvasIcon')).toEqual([{ type: 'placeCanvasIcon', requestId: expect.any(String), library: '/icons/aws', path: EC2 }]);
        const a = await lastItem(page);
        expect(a).toEqual({
            id: expect.any(String), type: 'image', x: Math.round(vp.width / 2 - 32), y: Math.round(vp.height / 2 - 32), w: 64, h: 64,
            src: 'images/Arch_Amazon-EC2_64.svg', label: 'Amazon EC2', icon: { library: 'AWS', path: EC2 },
        });
        expect(await selection(page)).toEqual({ items: [a.id], edges: [] });
        // 下に名前・アイコンの見た目（枠・地の無い画像）
        await expect(labelOf(page, a.id)).toHaveText('Amazon EC2');
        await expect(page.locator(`.canvas-item[data-id="${a.id}"]`)).toHaveClass(/canvas-item--icon/);
        await expect(page.locator(`.canvas-item[data-id="${a.id}"] img.canvas-image`)).toHaveAttribute('src', 'https://canvas.test/base/images/Arch_Amazon-EC2_64.svg');
        // 保存した中身: label・icon を持つので version 2（rc.9 は知らない欄として残す — canvas-compat-rc9 の IC-AC-2）
        await expect.poll(async () => (await saved(page))?.items?.length).toBe(1);
        const s = await saved(page);
        expect(s.version).toBe(2);
        expect(s.items[0]).toMatchObject({ type: 'image', src: 'images/Arch_Amazon-EC2_64.svg', label: 'Amazon EC2', icon: { library: 'AWS', path: EC2 } });
        // 同じアイコンをもう 1 つ: host は同じ写しを使い回す（D8 — 同じ src。webview は返ってきた src のまま置く）。別の item として少しずらして置き、
        // どちらも描く
        await iconTile(page, 'Amazon EC2').click();
        await expect.poll(async () => (await doc(page)).items.length).toBe(2);
        const b = await lastItem(page);
        expect(b).toMatchObject({ src: 'images/Arch_Amazon-EC2_64.svg', label: 'Amazon EC2', x: a.x + 16, y: a.y + 16 });
        expect(b.id).not.toBe(a.id);
        expect((await hostMessages(page, 'placeCanvasIcon')).length).toBe(2);
        await expect(page.locator(`.canvas-item[data-id="${b.id}"] img.canvas-image`)).toHaveAttribute('src', 'https://canvas.test/base/images/Arch_Amazon-EC2_64.svg');
        await expect(page.locator(`.canvas-item[data-id="${a.id}"] img.canvas-image`)).toHaveAttribute('src', 'https://canvas.test/base/images/Arch_Amazon-EC2_64.svg');
        // 1 回の undo で 1 つずつ消える
        await page.locator('.canvas-root').focus();
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await doc(page)).items.map((it: any) => it.id)).toEqual([a.id]);
        // 図形のタブに戻ると図形の一覧（検索欄の名前も）
        await shapesTab(page).click();
        await expect(palette(page).locator('.canvas-shape-tile[data-shape="rect"]')).toBeVisible();
        await expect(palette(page).locator('.canvas-icons-list')).toBeHidden();
        await expect(search(page)).toHaveAttribute('placeholder', '図形を探す');
    });

    test('IC-AC-2: アイコンをドラッグして落とした所に置き、青丸で別のアイコンへ線でつなげる。つなぐ候補の「図形…」で開いた一覧の「アイコン」から選ぶと、候補の所に置いて元からつながる（1 回の undo）', async ({ page }) => {
        await setup(page, canvasOf([]));
        await openIcons(page);
        // ドラッグして落とした所が真ん中
        await dragElementToScreen(page, iconTile(page, 'Amazon EC2'), await screenOf(page, { x: 200, y: 200 }));
        await expect.poll(async () => (await doc(page)).items.length).toBe(1);
        const ec2 = await lastItem(page);
        expect(ec2).toMatchObject({ x: 200 - 32, y: 200 - 32, w: 64, h: 64, label: 'Amazon EC2' });
        // 横長の見本（96 × 64）は縦横比を保って長い辺を 64 に（見本の画像が読めてから）
        await expect.poll(() => iconTile(page, 'Amazon Simple Storage Service').locator('img').evaluate((im: HTMLImageElement) => im.naturalWidth)).toBe(96);
        await dragElementToScreen(page, iconTile(page, 'Amazon Simple Storage Service'), await screenOf(page, { x: 500, y: 200 }));
        await expect.poll(async () => (await doc(page)).items.length).toBe(2);
        const s3 = await lastItem(page);
        expect(s3).toMatchObject({ x: 500 - 32, y: Math.round(200 - 43 / 2), w: 64, h: 43, label: 'Amazon Simple Storage Service', src: 'images/Arch_Amazon-Simple-Storage-Service_64.svg' });
        // 青丸（右）を S3 の上で離す → EC2 から S3 への線
        await page.locator(`.canvas-item[data-id="${ec2.id}"]`).click();
        await dragElementToScreen(page, page.locator('.canvas-connect-handle--right'), await screenOf(page, { x: 500, y: 200 }));
        await expect.poll(async () => (await doc(page)).edges.length).toBe(1);
        expect((await doc(page)).edges[0]).toMatchObject({ from: ec2.id, to: s3.id });
        // つなぐ候補（Cmd+→）の「図形…」→ 一覧の「アイコン」のタブ → 見本を押す: その向きに 60px あけて置き、元からつなぐ
        await page.locator(`.canvas-item[data-id="${s3.id}"]`).click();
        await page.keyboard.press(`${MOD}+ArrowRight`);
        await connectMenu(page).locator('[data-connect-kind="shapes"]').click();
        await expect(palette(page).locator('.canvas-shapes-pick')).toBeVisible();
        await iconsTab(page).click();
        await iconTile(page, 'Virtual Machine').click();
        await expect.poll(async () => (await doc(page)).items.length).toBe(3);
        let d = await doc(page);
        const vm = d.items[2];
        expect(vm).toMatchObject({ type: 'image', label: 'Virtual Machine', icon: { library: 'Azure', path: VM }, x: s3.x + s3.w + 60, y: Math.round(s3.y + (s3.h - vm.h) / 2) });
        expect(d.edges.map((e: any) => [e.from, e.to])).toEqual([[ec2.id, s3.id], [s3.id, vm.id]]);
        expect(await page.evaluate(() => (window as any).FractalCanvas.getShapesState())).toEqual({ open: true, picking: false });
        // 1 回の undo で置いたアイコンと線の両方が消える
        await page.locator('.canvas-root').focus();
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => { const x = await doc(page); return [x.items.length, x.edges.length]; }).toEqual([2, 1]);
        // 青丸を何も無い所で離す →「図形…」→ アイコン: 離した所に置いてつなぐ
        await page.locator(`.canvas-item[data-id="${ec2.id}"]`).click();
        await dragElementToScreen(page, page.locator('.canvas-connect-handle--bottom'), await screenOf(page, { x: 200, y: 420 }));
        await connectMenu(page).locator('[data-connect-kind="shapes"]').click();
        await iconTile(page, 'Virtual private cloud VPC').click();
        await expect.poll(async () => (await doc(page)).items.length).toBe(3);
        d = await doc(page);
        expect(d.items[2]).toMatchObject({ label: 'Virtual private cloud VPC', x: 200 - 32, y: 420 - 32 });
        expect(d.edges[1]).toMatchObject({ from: ec2.id, to: d.items[2].id });
    });

    test('IC-AC-2: アイコンの名前はダブルクリック・Enter・浮くパネルの「名前を変える」で書け（Cmd+Enter / Esc で決める・1 回の undo）、浮くパネルは名前・最前面 / 最背面・削除。選んだまま打っても書き始めない（画像 — キーは外へ）', async ({ page }) => {
        await setup(page, canvasOf([icon('ec2', 100, 100), icon('s3', 300, 100), { id: 'pic', type: 'image', x: 500, y: 100, w: 120, h: 80, src: 'images/photo.png' }]));
        // 浮くパネル: アイコン = 名前を変える・最前面・最背面・削除（今までの画像は名前なし）
        await page.locator('.canvas-item[data-id="ec2"]').click();
        await expect(panel(page)).toBeVisible();
        // more = 「…」（spec 20261208-1211-canvas-selection-image D1）・to-frame = フレームにする（spec 20261211-1911-canvas-frame-style-icon-frame D4）
        // spec 20261212-1730-canvas-zorder-step-frame-fill D3: 1 つ前へ / 1 つ後ろへ（最前面 / 最背面の間）も
        expect(await floatOps(page)).toEqual(['rename', 'to-frame', 'front', 'forward', 'backward', 'back', 'delete', 'more']);
        await page.locator('.canvas-item[data-id="pic"]').click();
        expect(await floatOps(page)).toEqual(['front', 'forward', 'backward', 'back', 'delete', 'more']);
        await expect(page.locator('.canvas-item[data-id="pic"] .canvas-icon-label')).toHaveCount(0);
        // ダブルクリックで名前を書く
        await page.locator('.canvas-item[data-id="ec2"]').dblclick();
        await expect(labelOf(page, 'ec2')).toHaveAttribute('contenteditable', /plaintext-only|true/);
        await page.keyboard.press(`${MOD}+a`);
        await page.keyboard.type('Web サーバー');
        await page.keyboard.press('Escape');
        await expect.poll(async () => (await doc(page)).items[0].label).toBe('Web サーバー');
        await expect(labelOf(page, 'ec2')).toHaveText('Web サーバー');
        expect((await doc(page)).items[0].icon).toEqual({ library: 'AWS', path: 'x/ec2.svg' });   // どこから来たかはそのまま
        // Enter でも書き始める
        await page.locator('.canvas-item[data-id="s3"]').click();
        await page.keyboard.press('Enter');
        await expect(labelOf(page, 's3')).toHaveAttribute('contenteditable', /plaintext-only|true/);
        await page.keyboard.type(' (logs)');
        await page.keyboard.press(`${MOD}+Enter`);
        await expect.poll(async () => (await doc(page)).items[1].label).toBe('S3 (logs)');
        // 浮くパネルの「名前を変える」
        await page.locator('.canvas-item[data-id="s3"]').click();
        await panel(page).locator('.canvas-float-btn[data-float-op="rename"]').click();
        await expect(labelOf(page, 's3')).toHaveAttribute('contenteditable', /plaintext-only|true/);
        await page.keyboard.press(`${MOD}+a`);
        await page.keyboard.type('バケット');
        await page.keyboard.press('Escape');
        await expect.poll(async () => (await doc(page)).items[1].label).toBe('バケット');
        // 1 回の undo で 1 つ前の名前へ
        await page.keyboard.press(`${MOD}+z`);
        await expect.poll(async () => (await doc(page)).items[1].label).toBe('S3 (logs)');
        // 選んだまま打っても書き始めない（画像 — spec 20261208-1200-canvas-type-to-edit D2）
        await page.locator('.canvas-item[data-id="ec2"]').click();
        await page.keyboard.type('x');
        await page.waitForTimeout(100);
        expect((await doc(page)).items[0].label).toBe('Web サーバー');
        await expect(labelOf(page, 'ec2')).not.toHaveAttribute('contenteditable', /.+/);
        // 最前面・最背面・削除（浮くパネル — 一番奥なので最背面は押せない）
        await expect(panel(page).locator('.canvas-float-btn[data-float-op="back"]')).toBeDisabled();
        await panel(page).locator('.canvas-float-btn[data-float-op="front"]').click();
        await expect.poll(async () => (await doc(page)).items.map((it: any) => it.id)).toEqual(['s3', 'pic', 'ec2']);
        await panel(page).locator('.canvas-float-btn[data-float-op="back"]').click();
        await expect.poll(async () => (await doc(page)).items.map((it: any) => it.id)).toEqual(['ec2', 's3', 'pic']);
        await panel(page).locator('.canvas-float-btn[data-float-op="delete"]').click();
        await expect.poll(async () => (await doc(page)).items.map((it: any) => it.id)).toEqual(['s3', 'pic']);
    });

    test('IC-AC-1 / IC-AC-2: 使えない集は理由ごとに知らせる（無い・絶対パスでない・フォルダでない・読めない）— ほかの集は使える。空の集・その集の上限で一部だけの集・合計の上限で一部だけ / 出していない集・集が多すぎて読まなかった集の数も分けて知らせる。集が無ければ案内と「アイコン集を足す…」・あれば「管理…」（host にアイコン集の画面を頼む — spec 20261216-0347-icon-library-manager D6 で改めた）。返事を待つ間は「読み込んでいます…」', async ({ page }) => {
        const icons = {
            libraries: [
                { key: '/icons/gone', name: 'gone', configured: '~/gone', status: 'missing', count: 0, truncated: false, capped: false },
                { key: '/icons/locked', name: 'locked', configured: '/icons/locked', status: 'unreadable', count: 0, truncated: false, capped: false },
                { key: '', name: 'relative/icons', configured: 'relative/icons', status: 'invalid', count: 0, truncated: false, capped: false },
                { key: '/icons/file.svg', name: 'file.svg', configured: '/icons/file.svg', status: 'not-folder', count: 0, truncated: false, capped: false },
                { key: '/icons/empty', name: 'empty', configured: '/icons/empty', status: 'ok', count: 0, truncated: false, capped: false },
                { key: '/icons/big', name: 'big', configured: '/icons/big', status: 'ok', count: 1, truncated: true, capped: false },
                // 送るアイコンの合計の上限（host の ICON_MAX_TOTAL）: 一部だけ・1 つも送っていない（「空」ではない）
                { key: '/icons/partial', name: 'partial', configured: '/icons/partial', status: 'ok', count: 1, truncated: false, capped: true },
                { key: '/icons/none', name: 'none', configured: '/icons/none', status: 'ok', count: 0, truncated: false, capped: true },
            ],
            icons: [
                { lib: 5, path: 'a/Amazon-EC2.svg', name: 'Amazon EC2', category: '', ext: 'svg', thumb: svgUrl('#ED7100') },
                { lib: 6, path: 'b/Amazon-S3.svg', name: 'Amazon S3', category: '', ext: 'svg', thumb: svgUrl('#7AA116') },
            ],
            omittedLibraries: 3,
        };
        await setup(page, canvasOf([]), icons);
        await page.evaluate(() => (window as any).__testApi.setIconStubs((window as any).__testApi.iconStubs, { hold: true }));
        await openIcons(page);
        expect(await notes(page)).toEqual(['読み込んでいます…']);
        await page.evaluate(() => (window as any).__testApi.replyIcons());
        await expect.poll(() => notes(page)).toEqual([
            'gone — フォルダが見つかりません',
            'locked — フォルダを読めません（権限が無い・ドライブが応答しないなど）',
            'relative/icons — 絶対パスか ~/ で始まるパスで書いてください',
            'file.svg — フォルダではありません',
            'empty — このフォルダには SVG・PNG のアイコンがありません',
            'big — ファイルが多すぎるので、このフォルダの一部だけを読みました',
            'partial — アイコンが多いので、このアイコン集は一部だけを出しています（ほかのアイコン集を外すとすべて出ます）',
            'none — アイコンが多いので、このアイコン集は出していません（ほかのアイコン集を外すと出ます）',
            // spec 20261216-0347-icon-library-manager で改めた（前: 「設定のアイコン集が多いので…」— 集は設定でなく置き場の一覧になった）
            'アイコン集が多いので、最初の 8 個だけを読みました（3 個は読んでいません）。',
        ]);
        await expect(palette(page).locator('.canvas-icons-note--missing').first()).toHaveAttribute('title', '~/gone');
        // 一部だけ出している集も選べる（出していない集は選ぶ欄に出さない）
        expect(await palette(page).locator('.canvas-icons-library option').evaluateAll((os) => os.map((o) => o.textContent))).toEqual(['すべてのアイコン集', 'big (1)', 'partial (1)']);
        // ほかの集は使える
        await expect(iconTiles(page)).toHaveCount(2);
        await iconTile(page, 'Amazon EC2').click();
        await expect.poll(async () => (await doc(page)).items.length).toBe(1);
        // spec 20261216-0347-icon-library-manager D6 で改めた（前: 見つからない集があれば「設定を開く」— 設定 fractal.canvas.iconLibraries）:
        // 集があれば一覧の上に「管理…」（host がアイコン集の画面を開く）
        await palette(page).locator('[data-icons-action="manage"]').click();
        expect(await hostMessages(page, 'openCanvasIconManager')).toHaveLength(1);
        await expect(palette(page).locator('[data-icons-action="manage"]')).toHaveText('管理…');

        // 集が 1 つも無い: 案内と「アイコン集を足す…」（前: 設定の案内と「設定を開く」）
        await setup(page, canvasOf([]), { libraries: [], icons: [] });
        await openIcons(page);
        await expect.poll(() => notes(page)).toEqual(['まだアイコン集がありません。SVG・PNG のアイコンのフォルダを足すか、AWS・Azure・Google Cloud のアイコンをダウンロードしてください。']);
        await expect(palette(page).locator('[data-icons-action="manage"]')).toHaveText('アイコン集を足す…');
        await expect(iconTiles(page)).toHaveCount(0);
        // 集を選ぶ欄は集が 2 つからだけ
        await expect(palette(page).locator('.canvas-icons-library')).toBeHidden();
        // 開き直すたびに一覧を頼み直す（設定・フォルダを変えたらそこで入る）
        await page.locator('[data-canvas-action="shapes"]').click();
        await page.evaluate(() => (window as any).__testApi.setIconStubs({
            libraries: [{ key: '/icons/new', name: 'new', configured: '/icons/new', status: 'ok', count: 1, truncated: false }],
            icons: [{ lib: 0, path: 'x.svg', name: 'X', category: '', ext: 'svg' }],
        }));
        await page.locator('[data-canvas-action="shapes"]').click();
        await expect(iconTiles(page)).toHaveCount(1);
        expect(await hostMessages(page, 'requestCanvasIcons')).toHaveLength(2);
    });

    test('IC-AC-2: 数千件（5000）のアイコンでも検索で 100ms 以内に絞れ、描く見本は上限まで（ほかに N 件）— D4', async ({ page }) => {
        const many = { libraries: [{ key: '/icons/aws', name: 'AWS', configured: '/icons/aws', status: 'ok', count: 5000, truncated: false }], icons: [] as any[] };
        for (let i = 0; i < 5000; i++) {
            many.icons.push({ lib: 0, path: `c${i % 50}/Arch_Service-${i}_64.svg`, name: `Service ${i}`, category: `Category ${i % 50}`, ext: 'svg' });
        }
        await setup(page, canvasOf([]), many);
        await openIcons(page);
        await expect(iconTiles(page)).toHaveCount(240);
        expect(await notes(page)).toEqual(['ほかに 4760 件あります。名前で絞り込んでください。']);
        // 文字を打つたびに絞る（入力の処理の中で描き直す — その時間を測る）
        const times = await page.evaluate(() => {
            const input = document.querySelector('.canvas-shapes-search') as HTMLInputElement;
            const out: number[] = [];
            for (const q of ['s', 'se', 'service 4', 'service 49', 'category 7 service']) {
                input.value = q;
                const t0 = performance.now();
                input.dispatchEvent(new Event('input', { bubbles: true }));
                out.push(performance.now() - t0);
            }
            return out;
        });
        for (const t of times) { expect(t).toBeLessThan(100); }
        expect(await tileNames(page)).toEqual(expect.arrayContaining(['Service 7', 'Service 57']));
        await search(page).fill('service 4999');
        expect(await tileNames(page)).toEqual(['Service 4999']);
    });

    test('IC-AC-2: 写せなかった（大きすぎる・見つからない）ときは置かずに知らせる。返事を待つ間に読み取り専用になったら置かない', async ({ page }) => {
        await setup(page, canvasOf([]));
        await page.evaluate((p) => (window as any).__testApi.setIconPlaceStubs({ [p.big]: { error: 'too-large' }, [p.gone]: { error: 'not-found' } }), { big: EC2, gone: S3 });
        await openIcons(page);
        await iconTile(page, 'Amazon EC2').click();
        await expect(page.locator('.canvas-notice')).toHaveText('アイコンが大きすぎます（最大 2MB）。');
        await iconTile(page, 'Amazon Simple Storage Service').click();
        await expect(page.locator('.canvas-notice')).toHaveText('アイコンを置けませんでした。');
        expect((await doc(page)).items).toEqual([]);
        // 返事を待つ間に外の変更で読み取り専用（未知の version）になった: 置かない
        await page.evaluate(() => (window as any).__testApi.setIconPlaceStubs({}, { hold: true }));
        await iconTile(page, 'Virtual Machine').click();
        await page.evaluate(() => (window as any).__testApi.sendHostMessage({ type: 'updateData', content: JSON.stringify({ version: 99, id: 'c', items: [], edges: [] }) }));
        await page.evaluate(() => (window as any).__testApi.releaseIconPlace());
        await page.waitForTimeout(100);
        expect((await doc(page)).items).toEqual([]);
    });

    test('IC-AC-2: キーボードでも探して置ける — 見出しの ← → で「アイコン」のタブへ（Enter で切り替え）、検索欄で文字を打って Enter で最初の見本を選び（置かない）、もう一度 Enter で置く。見本の間は矢印', async ({ page }) => {
        await setup(page, canvasOf([]));
        await page.locator('[data-canvas-action="shapes"]').click();
        const close = palette(page).locator('[data-shapes-action="close"]');
        await close.focus();
        await page.keyboard.press('ArrowLeft');
        await expect(iconsTab(page)).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(iconsTab(page)).toHaveAttribute('aria-selected', 'true');
        await expect(iconTiles(page)).toHaveCount(4);
        await search(page).focus();
        await page.keyboard.type('virtual machine');
        // 打って Enter は最初の見本を選ぶだけ（2026-12-11 ユーザー指摘 — 選んでいない一番上のアイコンが置かれていた）
        await page.keyboard.press('Enter');
        await expect(iconTile(page, 'Virtual Machine')).toBeFocused();
        expect((await doc(page)).items.length).toBe(0);
        await page.keyboard.press('Enter');
        await expect.poll(async () => (await doc(page)).items.length).toBe(1);
        expect((await lastItem(page)).label).toBe('Virtual Machine');
        await expect(page.locator('.canvas-root')).toBeFocused();
        // ↓ で見本へ、→ で次の見本、Enter で置く
        await search(page).fill('');
        await search(page).focus();
        await page.keyboard.press('ArrowDown');
        await expect(iconTiles(page).first()).toBeFocused();
        await page.keyboard.press('ArrowRight');
        await expect(iconTile(page, 'Amazon EC2')).toBeFocused();
        await page.keyboard.press('Enter');
        await expect.poll(async () => (await doc(page)).items.length).toBe(2);
        expect((await lastItem(page)).label).toBe('Amazon EC2');
    });

    test('IC-AC-2: 縦につないだアイコン（VPC → EC2 の形）— 線は上のアイコンの名前の下から出て名前を横切らず（名前が 2 行なら 2 行の下）、選んだときの下の青丸も名前の下。名前の上をほかの線が通っていても、名前を押す・ダブルクリックするのはアイコン（名前を書ける）', async ({ page }) => {
        // 上のアイコン（名前の真ん中は world で y = 164 + 4 + 8）・下のアイコン・名前の高さを横切る線の両端の付箋
        await setup(page, canvasOf([
            icon('vpc', 100, 100), icon('ec2', 100, 300),
            { id: 'L', type: 'sticky', x: -160, y: 146, w: 60, h: 60, text: 'L', color: 'yellow' },
            { id: 'R', type: 'sticky', x: 360, y: 146, w: 60, h: 60, text: 'R', color: 'yellow' },
        ], [{ id: 'down', from: 'vpc', to: 'ec2' }, { id: 'across', from: 'L', to: 'R' }]));
        // 線の形だけの画面の矩形（getBoundingClientRect — 矢じりを含めない）
        const lineBox = (id: string) => page.locator(`.canvas-edge[data-edge-id="${id}"] .canvas-edge-line`).evaluate((p) => { const r = p.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; });
        const label = labelOf(page, 'vpc');
        let lb = (await label.boundingBox())!;
        let db = (await lineBox('down'))!;
        expect(db.y, '下へつないだ線は名前の下から出る').toBeGreaterThanOrEqual(lb.y + lb.height);
        // 横切る線は名前の上を通っている（この線の当たる所が名前の上にある）
        const ab = (await lineBox('across'))!;
        expect(ab.y).toBeGreaterThan(lb.y);
        expect(ab.y).toBeLessThan(lb.y + lb.height);
        // 名前を押す → アイコンを選ぶ（線ではない）
        const at = { x: lb.x + lb.width / 2, y: ab.y };
        await page.mouse.click(at.x, at.y);
        expect(await selection(page)).toEqual({ items: ['vpc'], edges: [] });
        // 下の青丸は名前の下（名前を隠さない・名前を押して線を引き始めない）
        const hb = (await page.locator('.canvas-selection-box--icon .canvas-connect-handle--bottom').boundingBox())!;
        expect(hb.y, '下の青丸の上の端').toBeGreaterThanOrEqual(lb.y + lb.height);
        // 名前をダブルクリック → 名前を書く（線のラベルを書き始めない）。2 行にする（Enter で改行・Cmd+Enter で決める）
        await page.mouse.dblclick(at.x, at.y);
        await expect(label).toHaveAttribute('contenteditable', /plaintext-only|true/);
        await expect(page.locator('.canvas-edge-editor')).toHaveCount(0);
        await page.keyboard.press(`${MOD}+a`);
        await page.keyboard.type('VPC');
        await page.keyboard.press('Enter');
        await page.keyboard.type('10.0.0.0/16');
        await page.keyboard.press(`${MOD}+Enter`);
        await expect.poll(async () => (await doc(page)).items.find((it: any) => it.id === 'vpc').label).toBe('VPC\n10.0.0.0/16');
        expect((await doc(page)).edges.map((e: any) => [e.id, e.label || ''])).toEqual([['down', ''], ['across', '']]);
        // 2 行の名前の下から出る
        lb = (await label.boundingBox())!;
        db = (await lineBox('down'))!;
        expect(lb.height).toBeGreaterThan(24);
        expect(db.y).toBeGreaterThanOrEqual(lb.y + lb.height);
        // 名前の上を通る線の右クリックも、名前の上ならアイコン（線のメニューを出さない）
        await page.mouse.click(at.x, at.y, { button: 'right' });
        await expect(page.locator('.canvas-context-menu')).toBeVisible();
        await expect(page.locator('.canvas-context-menu [data-canvas-menu="edge-reverse"]')).toHaveCount(0);
        expect(await selection(page)).toEqual({ items: ['vpc'], edges: [] });
    });

    test('IC-AC-2: 見本の画像の返事の大きさの上限で読まなかった見本（deferred）は覚えずにすぐ頼み直し、全部の見本に画像が入る。覚えた見本の画像には上限があり（古く使ったものから捨てる）、捨てた見本は描いたときに頼み直す', async ({ page }) => {
        await setup(page, canvasOf([]));
        await page.evaluate(() => (window as any).__testApi.setThumbBudget(2));
        await openIcons(page);
        await expect(iconTiles(page)).toHaveCount(4);
        // 4 つとも画像が入る（1 回目に 2 つ・残りの 2 つは頼み直しで）
        await expect.poll(() => iconTiles(page).evaluateAll((bs) => bs.map((b) => !!(b.querySelector('img') as HTMLImageElement).getAttribute('src')))).toEqual([true, true, true, true]);
        const asked = (await hostMessages(page, 'requestCanvasIconThumbs')).map((m: any) => m.items.map((i: any) => i.path));
        expect(asked).toEqual([[VPC, EC2, S3, VM], [S3, VM]]);

        // 覚える上限（4000 件）: 5000 件を 240 件ずつ描くと、最初に描いた見本の画像は捨てられ、もう一度描くと頼み直す
        const pad = (n: number) => String(n).padStart(2, '0');
        const many = { libraries: [{ key: '/icons/many', name: 'Many', configured: '/icons/many', status: 'ok', count: 5000, truncated: false, capped: false }], icons: [] as any[] };
        for (let i = 0; i < 5000; i++) {
            const hex = (0x100000 + i).toString(16).slice(-6);
            many.icons.push({ lib: 0, path: `p/${i}.svg`, name: `Icon ${i} g${pad(Math.floor(i / 240))}x`, category: '', ext: 'svg', thumb: svgUrl('#' + hex, 8, 8) });
        }
        await setup(page, canvasOf([]), many);
        await openIcons(page);
        await expect(iconTiles(page)).toHaveCount(240);
        const thumbRequests = async () => (await hostMessages(page, 'requestCanvasIconThumbs')).length;
        expect(await thumbRequests()).toBe(1);
        for (let g = 1; g <= 20; g++) {
            await search(page).fill(`g${pad(g)}x`);
            await expect.poll(thumbRequests).toBe(g + 1);
        }
        // 最初の 240 件（g00x）は捨てられている — 描き直すと頼み直す
        await search(page).fill('g00x');
        await expect.poll(thumbRequests).toBe(22);
        const last = (await hostMessages(page, 'requestCanvasIconThumbs')).pop();
        expect(last.items[0]).toEqual({ library: '/icons/many', path: 'p/0.svg' });
        // 最近描いた見本（g20x）はまだ覚えている（頼まない）
        await search(page).fill('g20x');
        await page.waitForTimeout(100);
        expect(await thumbRequests()).toBe(22);
    });

    test('IC-AC-2: 名前に略称の無いアイコンも、略称・頭文字で探せる（Simple Storage Service → s3・Simple Queue Service → sqs・Identity and Access Management → iam・Elastic Kubernetes Service → eks・Systems Manager → ssm・Virtual Machine → vm）。集の名前（AWS）とも組み合わせられる', async ({ page }) => {
        const aws = { key: '/icons/aws', name: 'AWS', configured: '/icons/aws', status: 'ok', count: 6, truncated: false, capped: false };
        const azure = { key: '/icons/azure', name: 'Azure', configured: '/icons/azure', status: 'ok', count: 1, truncated: false, capped: false };
        const names = ['Amazon Simple Storage Service', 'Amazon Simple Storage Service S3 Standard', 'Amazon Simple Queue Service',
            'AWS Identity and Access Management', 'Amazon Elastic Kubernetes Service', 'AWS Systems Manager'];
        await setup(page, canvasOf([]), {
            libraries: [aws, azure],
            icons: names.map((n, i) => ({ lib: 0, path: `a/${i}.svg`, name: n, category: 'Services', ext: 'svg' }))
                .concat([{ lib: 1, path: 'z/vm.svg', name: 'Virtual Machine', category: 'compute', ext: 'svg' }]),
        });
        await openIcons(page);
        const find = async (q: string) => { await search(page).fill(q); return tileNames(page); };
        expect(await find('s3')).toEqual(['Amazon Simple Storage Service', 'Amazon Simple Storage Service S3 Standard']);
        expect(await find('aws s3')).toEqual(['Amazon Simple Storage Service', 'Amazon Simple Storage Service S3 Standard']);
        expect(await find('sqs')).toEqual(['Amazon Simple Queue Service']);
        expect(await find('iam')).toEqual(['AWS Identity and Access Management']);
        expect(await find('eks')).toEqual(['Amazon Elastic Kubernetes Service']);
        expect(await find('ssm')).toEqual(['AWS Systems Manager']);
        expect(await find('vm')).toEqual(['Virtual Machine']);
        expect(await find('azure vm')).toEqual(['Virtual Machine']);
    });

    test('IC-AC-2: 設定のアイコン集が変わったら（host の canvasIconsChanged）、アイコンの一覧を出していればすぐ頼み直して入れ替える。出していなければ頼まず、次に出したときに頼む', async ({ page }) => {
        await setup(page, canvasOf([]));
        await openIcons(page);
        await expect(iconTiles(page)).toHaveCount(4);
        const one = (name: string) => ({
            libraries: [{ key: '/icons/new', name: 'new', configured: '/icons/new', status: 'ok', count: 1, truncated: false, capped: false }],
            icons: [{ lib: 0, path: `${name}.svg`, name, category: '', ext: 'svg' }],
        });
        await page.evaluate((d) => (window as any).__testApi.setIconStubs(d), one('Added Later'));
        await page.evaluate(() => (window as any).__testApi.sendHostMessage({ type: 'canvasIconsChanged' }));
        await expect.poll(() => tileNames(page)).toEqual(['Added Later']);
        expect(await hostMessages(page, 'requestCanvasIcons')).toHaveLength(2);
        // 図形のタブを出している間は頼まない（次にアイコンのタブを出したときに頼む）
        await shapesTab(page).click();
        await page.evaluate((d) => (window as any).__testApi.setIconStubs(d), one('Third'));
        await page.evaluate(() => (window as any).__testApi.sendHostMessage({ type: 'canvasIconsChanged' }));
        await page.waitForTimeout(100);
        expect(await hostMessages(page, 'requestCanvasIcons')).toHaveLength(2);
        await iconsTab(page).click();
        await expect.poll(() => tileNames(page)).toEqual(['Third']);
        expect(await hostMessages(page, 'requestCanvasIcons')).toHaveLength(3);
    });

    test('IC-AC-2: 見本をドラッグしている間に一覧が届いて並びが変わっても、落とすとドラッグした見本のアイコンを置く（見本の印は集 + パス — 一覧の番号ではない）', async ({ page }) => {
        await setup(page, canvasOf([]));
        await openIcons(page);
        await expect(iconTiles(page)).toHaveCount(4);
        // 次の一覧（フォルダを拾い直した — 前に 1 つ増えて並びがずれる）は返事を止めておき、タブを出し直して頼ませる
        const shifted = twoLibraries();
        shifted.icons.unshift({ lib: 0, path: 'Architecture-Group-Icons/AWS-Cloud_32.svg', name: 'AWS Cloud', category: 'Architecture Group Icons', ext: 'svg', thumb: svgUrl('#232F3E') });
        await page.evaluate((d) => (window as any).__testApi.setIconStubs(d, { hold: true }), shifted);
        await shapesTab(page).click();
        await iconsTab(page).click();
        await expect(iconTiles(page)).toHaveCount(4);   // 返事が来るまで前の一覧のまま
        // EC2 の見本を押して動かし始めた所で一覧が届く（描き直される）→ 落とす
        const tb = (await iconTile(page, 'Amazon EC2').boundingBox())!;
        await page.mouse.move(tb.x + tb.width / 2, tb.y + tb.height / 2);
        await page.mouse.down();
        await page.mouse.move(tb.x + tb.width / 2 + 20, tb.y + tb.height / 2 + 5, { steps: 3 });
        await page.evaluate(() => (window as any).__testApi.replyIcons());
        await expect(iconTiles(page)).toHaveCount(5);
        const to = await screenOf(page, { x: 300, y: 250 });
        await page.mouse.move(to.x, to.y, { steps: 8 });
        await page.mouse.up();
        await expect.poll(async () => (await doc(page)).items.length).toBe(1);
        expect(await hostMessages(page, 'placeCanvasIcon')).toEqual([{ type: 'placeCanvasIcon', requestId: expect.any(String), library: '/icons/aws', path: EC2 }]);
        expect(await lastItem(page)).toMatchObject({ label: 'Amazon EC2', x: 300 - 32, y: 250 - 32 });
    });
});
