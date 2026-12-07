/**
 * canvas-file-card.spec.ts — キャンバスのファイルのカード（spec 20261207-0011-canvas-round2 D1 / D3 / D9 / AC-2）の webview
 *
 * R2-AC-2: ファイルをボタン・貼り付け・D&D・パスで置くと、host が note の files/ に写した src でファイルのカードになり、
 * ダブルクリックで host に開く依頼が行く。画像は今までどおり画像の item（D1）。大きさの上限はツリーの添付の取り込みと同じ（D9）。
 *
 * ハーネス: test/build-standalone-canvas.js → test/html/standalone-canvas.html（本物の ja の i18n の表を渡す）。
 * host はテスト bridge（saveCanvasImage の asFile = files/<名前>・resolveCanvasFiles = setFileStubs）。
 * 本物の host（files/ への写し・開く前の検査）と Notes の通しは test/unit/canvas-file-card-host.spec.ts。
 */
import { test, expect, Page } from '@playwright/test';

async function setup(page: Page, data: unknown = '', fileStubs?: Record<string, unknown>) {
    await page.goto('/standalone-canvas.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    await page.evaluate(({ d, stubs }) => {
        const api = (window as any).__testApi;
        api.setFileStubs(stubs || {});
        api.initCanvas(d);
    }, { d: data as any, stubs: fileStubs || null });
}

const saved = (page: Page) => page.evaluate(() => (window as any).__testApi.getSaved());
const sentMessages = (page: Page): Promise<any[]> => page.evaluate(() => (window as any).__testApi.messages.slice());
const fileItems = async (page: Page): Promise<any[]> => ((await saved(page)) || { items: [] }).items.filter((it: any) => it.type === 'file');

const PDF = Buffer.from('%PDF-1.4 報告書', 'utf8');
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGP4z8DAwPAfAAcAAf9+CLHQAAAAAElFTkSuQmCC';   // 2x1

type F = { name: string; type: string; b64: string };

/** clipboard にファイルを入れて canvas に貼る（Finder でコピーしたファイル・スクリーンショット） */
async function pasteFiles(page: Page, files: F[]) {
    await page.evaluate((fs) => {
        const dt = new DataTransfer();
        for (const f of fs) { dt.items.add(new File([Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0))], f.name, { type: f.type })); }
        document.querySelector('.canvas-root')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }, files);
}

/** Finder / エクスプローラーからファイルを落とす（dataTransfer.files）。at = viewport の中の位置 */
async function dropFiles(page: Page, files: F[], at = { x: 300, y: 200 }) {
    await page.evaluate(({ fs, at }) => {
        const dt = new DataTransfer();
        for (const f of fs) { dt.items.add(new File([Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0))], f.name, { type: f.type })); }
        const vp = document.querySelector('.canvas-viewport') as HTMLElement;
        const r = vp.getBoundingClientRect();
        const p = { clientX: r.left + at.x, clientY: r.top + at.y };
        for (const t of ['dragenter', 'dragover', 'drop']) { vp.dispatchEvent(new DragEvent(t, { bubbles: true, cancelable: true, dataTransfer: dt, ...p })); }
    }, { fs: files, at });
}

async function pasteText(page: Page, text: string) {
    await page.evaluate((t) => {
        const dt = new DataTransfer();
        dt.setData('text/plain', t);
        document.querySelector('.canvas-root')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }, text);
}

const b64 = (s: string | Buffer) => Buffer.from(s).toString('base64');

test.describe('R2-AC-2 ファイルのカード（webview）', () => {
    test('R2-AC-2: ツールバーの「ファイル」（隠れた file input — どんなファイルでも・複数）で選ぶと、画像でないファイルは host に files/ への保存を頼み（asFile）、返った src・名前・大きさでファイルのカードを置く（version 2 で保存）。画像は今までどおり画像の item', async ({ page }) => {
        await setup(page);
        const btn = page.locator('[data-canvas-action="add-file"]');
        await expect(btn).toHaveAttribute('title', 'ファイル');
        expect(await page.locator('.canvas-any-file-input').getAttribute('accept')).toBeNull();   // どんなファイルでも
        const [chooser] = await Promise.all([page.waitForEvent('filechooser'), btn.click()]);
        expect(chooser.isMultiple()).toBe(true);
        await chooser.setFiles([
            { name: '報告書.pdf', mimeType: 'application/pdf', buffer: PDF },
            { name: 'shot.png', mimeType: 'image/png', buffer: Buffer.from(PNG_B64, 'base64') },
        ]);
        await expect.poll(async () => ((await saved(page)) || { items: [] }).items.map((it: any) => it.type).sort()).toEqual(['file', 'image']);
        const s = await saved(page);
        expect(s.version).toBe(2);
        expect(s.items.find((it: any) => it.type === 'file')).toMatchObject({ type: 'file', src: 'files/報告書.pdf', name: '報告書.pdf', size: PDF.length });
        expect(s.items.find((it: any) => it.type === 'image').src).toMatch(/^images\//);
        const msgs = (await sentMessages(page)).filter((m) => m.type === 'saveCanvasImage');
        const fileMsg = msgs.find((m) => m.asFile);
        expect(fileMsg).toMatchObject({ asFile: true, fileName: '報告書.pdf' });
        expect(fileMsg.dataUrl.startsWith('data:application/pdf;base64,')).toBe(true);
        expect(msgs.find((m) => !m.asFile)).toMatchObject({ fileName: 'shot.png' });
        // 描画: 名前・拡張子と大きさ
        const card = page.locator('.canvas-item--file');
        await expect(card.locator('.canvas-file-name')).toHaveText('報告書.pdf');
        await expect(card.locator('.canvas-file-meta')).toHaveText(`PDF · ${PDF.length} B`);
    });

    test('R2-AC-2: ファイルの貼り付け・Finder / エクスプローラーからの D&D（dataTransfer.files）でも画像でないファイルはファイルのカード（D&D は落とした所が真ん中）。50MB を超えるものは置かずに知らせ（host に送らない）、保存できなかったものも置かずに知らせる', async ({ page }) => {
        await setup(page);
        await pasteFiles(page, [{ name: 'memo.txt', type: 'text/plain', b64: b64('メモ') }, { name: 'p.png', type: 'image/png', b64: PNG_B64 }]);
        await expect.poll(async () => ((await saved(page)) || { items: [] }).items.map((it: any) => it.type).sort()).toEqual(['file', 'image']);
        expect((await fileItems(page))[0]).toMatchObject({ src: 'files/memo.txt', name: 'memo.txt', size: Buffer.byteLength('メモ') });

        await dropFiles(page, [{ name: 'data.xlsx', type: '', b64: b64('PK data') }], { x: 400, y: 260 });
        await expect.poll(async () => (await fileItems(page)).map((it) => it.src)).toEqual(['files/memo.txt', 'files/data.xlsx']);
        const dropped = (await fileItems(page))[1];
        const view = await page.evaluate(() => (window as any).__testApi.getView());
        expect(Math.abs(dropped.x + dropped.w / 2 - (400 - view.x) / view.scale)).toBeLessThanOrEqual(1);
        expect(Math.abs(dropped.y + dropped.h / 2 - (260 - view.y) / view.scale)).toBeLessThanOrEqual(1);
        const dropMsg = (await sentMessages(page)).find((m) => m.type === 'saveCanvasImage' && m.fileName === 'data.xlsx');
        expect(dropMsg.dataUrl.startsWith('data:application/octet-stream;base64,')).toBe(true);   // type の無いファイルも

        // 50MB（ツリーの添付の取り込みと同じ上限）を超えるもの: 置かない・host に送らない・知らせる
        const before = (await sentMessages(page)).length;
        await page.evaluate(() => {
            const dt = new DataTransfer();
            dt.items.add(new File([new Uint8Array(50 * 1024 * 1024 + 1)], 'big.zip', { type: 'application/zip' }));
            document.querySelector('.canvas-root')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
        });
        await expect(page.locator('.canvas-notice')).toHaveText('ファイルが大きすぎます（最大 50MB）。');
        expect((await sentMessages(page)).slice(before).filter((m) => m.type === 'saveCanvasImage')).toEqual([]);

        // host が保存できなかった: 置かずに知らせる
        await page.evaluate(() => { (window as any).__testApi.setFileStubs({ __save: { error: 'write-failed' } }); });
        await pasteFiles(page, [{ name: 'x.bin', type: 'application/octet-stream', b64: b64('x') }]);
        await expect(page.locator('.canvas-notice')).toHaveText('ファイルを保存できませんでした。');
        await page.waitForTimeout(400);
        expect((await fileItems(page)).map((it) => it.src)).toEqual(['files/memo.txt', 'files/data.xlsx']);
    });

    test('R2-AC-2: 場所の分かる D&D（Electron 版の Finder — __fractalFinderDrop）は中身を送らずパスで host に頼み（ツリーへの D&D と同じ）、host が files/ へ写した fileSrc でファイルのカードにする。フォルダは置かない', async ({ page }) => {
        await setup(page);
        await page.evaluate(() => {
            const w = window as any;
            w.__fractalFinderDrop = { paths: () => [{ path: '/Users/me/Desktop/仕様書.pdf', isDir: false }, { path: '/Users/me/Desktop/資料', isDir: true }] };
            w.__testApi.setPathStubs({ '/Users/me/Desktop/仕様書.pdf': { fileSrc: 'files/仕様書.pdf', fileName: '仕様書.pdf', fileSize: 4096 } });
        });
        await dropFiles(page, [{ name: '仕様書.pdf', type: 'application/pdf', b64: b64(PDF) }, { name: '資料', type: '', b64: '' }]);
        await expect.poll(async () => (await fileItems(page)).map((it) => [it.src, it.name, it.size])).toEqual([['files/仕様書.pdf', '仕様書.pdf', 4096]]);
        const msgs = await sentMessages(page);
        expect(msgs.filter((m) => m.type === 'resolveCanvasPastePaths').map((m) => m.paths)).toEqual([['/Users/me/Desktop/仕様書.pdf']]);
        expect(msgs.filter((m) => m.type === 'saveCanvasImage')).toEqual([]);   // 中身（data URL）は送らない
    });

    test('R2-AC-2: 画像でないファイルのパスの貼り付け・Explorer の D&D（text/uri-list）は host が files/ へ写した fileSrc でファイルのカードにする（リンクカード・文字と並べて置く）。写せなかったものは置かずに知らせる', async ({ page }) => {
        await setup(page);
        await page.evaluate(() => {
            (window as any).__testApi.setPathStubs({
                '/n/a.md': 'fractal://note/n/md/a',
                '/tmp/a.pdf': { fileSrc: 'files/a.pdf', fileName: 'a.pdf', fileSize: 2048 },
                '/tmp/b.zip': { fileSrc: 'files/b.zip', fileName: 'b.zip', fileSize: 10 },
                '/tmp/big.iso': { fileError: 'too-large' },
                'file:///tmp/c.docx': { fileSrc: 'files/c.docx', fileName: 'c.docx', fileSize: 3 },
            });
        });
        await pasteText(page, '/n/a.md\n/tmp/a.pdf\n/tmp/b.zip\n/tmp/big.iso');
        await expect.poll(async () => ((await saved(page)) || { items: [] }).items.map((it: any) => [it.type, it.src || it.link])).toEqual([
            ['link', 'fractal://note/n/md/a'], ['file', 'files/a.pdf'], ['file', 'files/b.zip'],
        ]);
        const s = await saved(page);
        const link = s.items[0], fa = s.items[1], fb = s.items[2];
        expect(fa).toMatchObject({ name: 'a.pdf', size: 2048 });
        expect(fa.y).toBeGreaterThan(link.y + link.h);   // リンクカードの下の段
        expect(fb.y).toBe(fa.y);
        await expect(page.locator('.canvas-notice')).toHaveText('ファイルが大きすぎます（最大 50MB）。');
        // 写せなかった行は文字の付箋にもしない
        expect(s.items.some((it: any) => it.type === 'sticky')).toBe(false);

        await page.evaluate(() => {
            const dt = new DataTransfer();
            dt.setData('text/uri-list', 'file:///tmp/c.docx');
            const vp = document.querySelector('.canvas-viewport') as HTMLElement;
            const r = vp.getBoundingClientRect();
            for (const t of ['dragenter', 'dragover', 'drop']) { vp.dispatchEvent(new DragEvent(t, { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + 100, clientY: r.top + 100 })); }
        });
        await expect.poll(async () => (await fileItems(page)).map((it) => it.src)).toEqual(['files/a.pdf', 'files/b.zip', 'files/c.docx']);
    });

    test('R2-AC-2: ファイルのカードのダブルクリックで host に開く依頼（openCanvasFile — src を渡すだけ。外かどうかは host が決める）が行く。新しい版の canvas（読み取り専用）でも開ける。付箋のように文字の編集・新しい付箋にはならない', async ({ page }) => {
        const card = { id: 'f', type: 'file', x: 100, y: 100, w: 240, h: 64, src: 'files/x.pdf', name: 'x.pdf', size: 1536 };
        await setup(page, { version: 2, id: 'c', title: '', items: [card], edges: [] });
        await page.locator('.canvas-item[data-id="f"]').dblclick();
        await expect.poll(async () => (await sentMessages(page)).filter((m) => m.type === 'openCanvasFile')).toEqual([{ type: 'openCanvasFile', src: 'files/x.pdf' }]);
        expect(await page.locator('[contenteditable]').count()).toBe(0);
        expect((await page.evaluate(() => (window as any).FractalCanvas.getDoc())).items.length).toBe(1);

        await setup(page, { version: 99, id: 'c', title: '', items: [card], edges: [] });
        await expect(page.locator('.canvas-banner')).toBeVisible();
        await page.locator('.canvas-item[data-id="f"]').dblclick();
        await expect.poll(async () => (await sentMessages(page)).filter((m) => m.type === 'openCanvasFile')).toEqual([{ type: 'openCanvasFile', src: 'files/x.pdf' }]);
    });

    test('R2-AC-2: ファイルのカードは拡張子のアイコン・名前・大きさを出し（名前は文字のまま — HTML にしない）、host が実体が無いと答えたら「ファイルが見つかりません」。引き直し（canvasRefreshLinks）で聞き直す', async ({ page }) => {
        const evil = '<img src=x onerror="window.__xss=1">.txt';
        await setup(page, {
            version: 2, id: 'c', title: '',
            items: [
                { id: 'a', type: 'file', x: 0, y: 0, w: 240, h: 64, src: 'files/a.pdf', name: 'a.pdf', size: 1536 },
                { id: 'b', type: 'file', x: 0, y: 100, w: 240, h: 64, src: 'files/b.xlsx', name: 'b.xlsx', size: 3 * 1024 * 1024 },
                { id: 'g', type: 'file', x: 0, y: 200, w: 240, h: 64, src: 'files/gone.zip', name: 'gone.zip', size: 10 },
                { id: 'e', type: 'file', x: 0, y: 300, w: 240, h: 64, src: 'files/evil.txt', name: evil, size: 0 },
                { id: 'n', type: 'file', x: 0, y: 400, w: 240, h: 64, src: 'files/nosize.pdf', name: 'nosize.pdf' },
            ],
            edges: [],
        }, { 'files/gone.zip': { missing: true } });
        const meta = (id: string) => page.locator(`.canvas-item[data-id="${id}"] .canvas-file-meta`);
        await expect(meta('a')).toHaveText('PDF · 1.5 KB');
        await expect(meta('b')).toHaveText('XLSX · 3.0 MB');
        await expect(meta('g')).toHaveText('ファイルが見つかりません');
        await expect(meta('e')).toHaveText('TXT · 0 B');
        await expect(meta('n')).toHaveText('PDF');
        await expect(page.locator('.canvas-item[data-id="g"]')).toHaveClass(/canvas-item--missing/);
        await expect(page.locator('.canvas-item[data-id="a"]')).not.toHaveClass(/canvas-item--missing/);
        expect(await page.evaluate(() => ['a', 'b', 'g', 'e'].map((id) => document.querySelector(`.canvas-item[data-id="${id}"]`)!.getAttribute('data-file-kind'))))
            .toEqual(['pdf', 'sheet', 'archive', 'text']);
        expect(await page.locator('.canvas-item[data-id="a"] .canvas-file-icon svg').count()).toBe(1);
        // 名前は文字のまま（img を作らない・スクリプトが動かない）
        await expect(page.locator('.canvas-item[data-id="e"] .canvas-file-name')).toHaveText(evil);
        expect(await page.locator('.canvas-item[data-id="e"] img').count()).toBe(0);
        expect(await page.evaluate(() => (window as any).__xss)).toBeUndefined();
        // host に 1 回まとめて聞く。引き直しで聞き直す
        const asks = async () => (await sentMessages(page)).filter((m) => m.type === 'resolveCanvasFiles');
        expect((await asks()).map((m) => m.srcs)).toEqual([['files/a.pdf', 'files/b.xlsx', 'files/gone.zip', 'files/evil.txt', 'files/nosize.pdf']]);
        await page.evaluate(() => {
            const api = (window as any).__testApi;
            api.setFileStubs({});   // 実体が戻った
            api.sendHostMessage({ type: 'canvasRefreshLinks' });
        });
        await expect.poll(async () => (await asks()).length).toBe(2);
        await expect(meta('g')).toHaveText('ZIP · 10 B');
        await expect(page.locator('.canvas-item[data-id="g"]')).not.toHaveClass(/canvas-item--missing/);
    });

    test('R2-AC-2: アイコン・拡張子・大きさは開く実体（src の名前・host が数えた大きさ）から出す。中身の name・size では偽れない（name と拡張子が違えば実体の名前も出す）', async ({ page }) => {
        await setup(page, {
            version: 2, id: 'c', title: '',
            items: [
                // 外から来た canvas: 名前は PDF でも、開く（ダブルクリック）のは src の .command
                { id: 'x', type: 'file', x: 0, y: 0, w: 240, h: 64, src: 'files/run.command', name: '見積書.pdf', size: 120000 },
                // 空いた名前にした写し（拡張子は同じ）: 名前は置いたときのまま
                { id: 'r', type: 'file', x: 0, y: 100, w: 240, h: 64, src: 'files/報告書-1.pdf', name: '報告書.pdf', size: 99 },
            ],
            edges: [],
        }, { 'files/run.command': { missing: false, size: 2048 }, 'files/報告書-1.pdf': { missing: false, size: 1536 } });
        const card = (id: string) => page.locator(`.canvas-item[data-id="${id}"]`);
        await expect(card('x').locator('.canvas-file-meta')).toHaveText('COMMAND · 2.0 KB · run.command');
        await expect(card('x').locator('.canvas-file-name')).toHaveText('見積書.pdf');
        expect(await card('x').getAttribute('data-file-kind')).toBe('file');
        await expect(card('r').locator('.canvas-file-meta')).toHaveText('PDF · 1.5 KB');
        expect(await card('r').getAttribute('data-file-kind')).toBe('pdf');
    });
});
