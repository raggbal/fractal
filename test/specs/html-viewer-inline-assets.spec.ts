/**
 * AC-11 — HTML viewer が HTML の参照する画像・CSS・フォント・script を親で読んで埋め込む
 * （spec 20261119-1746-html-asset-import D6 / paths.md V1・V2 / SEC-1・F4）
 *
 * 埋め込むのは host が実体（realpath）で範囲の中と確かめた一覧（htmlEmbedAllowList → message・config の embedAllow）に
 * 載っているものだけ。一覧の無い面（古い host）は何も埋め込まない。ハーネスのテストでも一覧は本番と同じ htmlEmbedAllowList を
 * fixture のディスクに当てて作り、ハーネスの URL（test/html を配る）にして渡す（範囲 = htmlAssetRootsOf: files/ の HTML なら
 * note・outliner のフォルダ、ほかは HTML のフォルダ）。
 *
 * ハーネス: standalone-viewer.html（本番 fileViewerContent.ts の CSP を再現）と standalone-viewer-notescsp.html
 * （notes / outliner 面の CSP）。blob iframe はこの CSP を継承するので、埋め込んだ data: / <style> / script が
 * 本番と同じ CSP の下で効くかをここで見る。note 面の file タブは standalone-notes.html。
 * 実行前に: node scripts/build-viewer-modules.js && node test/build-standalone-viewer.js && node test/build-standalone-notes.js
 *
 * 観測: iframe に渡した HTML そのもの（URL.createObjectURL に渡った Blob）を html-asset-refs で読み直し、
 * 埋め込んだ data: が元のファイルと同じバイトか・埋め込むべき参照が残っていないか・外を指す参照が元のままかを確かめる。
 */
import { test, expect, Page, Frame } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as url from 'url';
import * as zlib from 'zlib';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const refsLib = require('../../src/shared/html-asset-refs');

const ROOT = path.join(__dirname, '..', '..');
/** ハーネスを配るフォルダ（playwright.config の webServer = serve test/html） */
const HTML_ROOT = path.join(ROOT, 'test', 'html');
const FIX = path.join(HTML_ROOT, 'viewer-fixtures', 'html-inline');
/** fixture のフォルダの URL（ハーネスと同じ origin — 配る口は設定の baseURL しだい） */
function fixUrl(page: Page): string {
    return new URL('/viewer-fixtures/html-inline/', page.url()).href;
}

function crc32(buf: Buffer): number {
    let crc = 0xffffffff;
    for (const b of buf) {
        crc ^= b;
        for (let k = 0; k < 8; k++) { crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1)); }
    }
    return (crc ^ 0xffffffff) >>> 0;
}
/** w×h の単色 PNG（大きさで「どの画像が出たか」を見分ける） */
function png(w: number, h: number, rgb: [number, number, number]): Buffer {
    const chunk = (type: string, data: Buffer): Buffer => {
        const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
        const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
        const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
        return Buffer.concat([len, td, crc]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
    const row = Buffer.alloc(1 + w * 3);
    for (let x = 0; x < w; x++) { row[1 + x * 3] = rgb[0]; row[2 + x * 3] = rgb[1]; row[3 + x * 3] = rgb[2]; }
    const raw = Buffer.concat(Array.from({ length: h }, () => row));
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
    ]);
}

const PNG_A = png(3, 2, [200, 30, 30]);     // note/images/a.png（../images/ の画像）
const PNG_BG = png(2, 2, [30, 200, 30]);    // note/files/bg.png（CSS の url()）
const PNG_OUT = png(5, 5, [0, 0, 0]);       // html-inline/outside.png（note の外）
const PNG_SECRET = png(4, 4, [9, 9, 9]);    // note/secret/s.png（note の中だが files/・images/ の外 — 範囲 = note なので埋め込む）
const PNG_FD = png(6, 1, [30, 30, 200]);    // fd/images/a.png（linkedfd の並び）
const PNG_MEDIA = png(7, 3, [200, 200, 30]); // note/media/m.png（.out の imageDir のヒント = media/ の並び — F4）
const FONT = Buffer.from('wOF2-fixture-font-bytes');

/** fixture を書く（beforeAll は worker ごとに走る — 同じ中身なら書かず、書くときは rename で差し替えて読みかけを壊さない） */
function write(rel: string, data: string | Buffer): void {
    const p = path.join(FIX, rel);
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
    try { if (fs.readFileSync(p).equals(buf)) { return; } } catch { /* まだ無い */ }
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const tmp = `${p}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, p);
}

test.beforeAll(() => {
    write('outside.png', PNG_OUT);
    // note の並び（D1）: HTML は files/、画像は images/、CSS・フォント・script・PDF は files/
    write('note/images/a.png', PNG_A);
    write('note/secret/s.png', PNG_SECRET);
    write('note/files/bg.png', PNG_BG);
    write('note/files/font.woff2', FONT);
    write('note/files/doc.pdf', '%PDF-1.4 fixture');
    write('note/files/style.css', [
        '@import url(sub/more.css);',
        'body { background-image: url(bg.png); }',
        '@font-face { font-family: "Fx"; src: url("font.woff2") format("woff2"); }',
        '.css-outside { background-image: url(../../outside.png); }',
    ].join('\n'));
    write('note/files/sub/more.css', '.more { background-image: url(../bg.png); }');
    // defer: 文書を読み終えてから動く（埋め込んでも defer のまま = src を data: にする方式の番人）
    write('note/files/app.js', 'document.getElementById("out").textContent = "APP RAN"; var s = "</script>";');
    write('note/files/page.html', [
        '<!DOCTYPE html><html><head><meta charset="utf-8">',
        '<link rel="stylesheet" href="style.css">',
        '<script defer src="app.js"></script>',
        '<style>.inline-bg { background-image: url("../images/a.png"); } .st-secret { background-image: url(../secret/s.png); }</style>',
        '</head><body>',
        '<img id="img-note" src="../images/a.png">',
        '<img id="img-srcset" srcset="../images/a.png 1x, bg.png 2x">',
        '<img id="img-outside" src="../../outside.png">',
        '<img id="img-secret" src="../secret/s.png">',
        '<img id="img-encoded" src="..%2F..%2Foutside.png">',
        '<div id="style-attr" style="background-image:url(&quot;../images/a.png&quot;)">s</div>',
        '<a id="pdf-link" href="doc.pdf">pdf</a>',
        '<div id="out"></div>',
        '<div id="more" class="more">m</div>',
        '<div id="inline-bg" class="inline-bg">i</div>',
        '</body></html>',
    ].join('\n'));
    // F4: outliner の画像の置き場が images/ でない（.out の imageDir のヒント = media/）とき、files/ の HTML は ../media/ を指す
    write('note/media/m.png', PNG_MEDIA);
    write('note/files/media.html', [
        '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>',
        '<img id="img-media" src="../media/m.png">',
        '<img id="img-out" src="../../outside.png">',
        '</body></html>',
    ].join('\n'));
    // linkedfd・Export folder の並び（D1）: HTML の隣に images/ と files/
    write('fd/images/a.png', PNG_FD);
    write('fd/files/s.css', 'body { background-image: url(../images/a.png); }');
    write('fd/page.html', [
        '<!DOCTYPE html><html><head><meta charset="utf-8"><link rel="stylesheet" href="files/s.css"></head><body>',
        '<img id="img-fd" src="images/a.png">',
        '<img id="img-up" src="../note/images/a.png">',
        '</body></html>',
    ].join('\n'));
});

/** #viewer-root の iframe が今指している blob の frame */
async function currentBlobFrame(page: Page, timeoutMs = 10000): Promise<Frame> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const src = await page.evaluate(() =>
            (document.querySelector('#viewer-root iframe') as HTMLIFrameElement | null)?.src || '');
        if (src.startsWith('blob:')) {
            const frame = page.frames().find((f) => f.url() === src);
            if (frame) { return frame; }
        }
        await page.waitForTimeout(100);
    }
    throw new Error('blob frame が現れない');
}

/** test/html の下のファイル → ハーネスの URL（本番の asWebviewUri に当たる変換） */
function harnessUrlOf(page: Page, abs: string): string {
    const rel = path.relative(HTML_ROOT, abs).split(path.sep).map(encodeURIComponent).join('/');
    return new URL('/' + rel, page.url()).href;
}

/**
 * host と同じ埋め込みの一覧: 本番の htmlEmbedAllowList（実体で範囲の中か確かめる）を fixture のディスクに当て、
 * ハーネスの URL にする（本番は htmlEmbedAllowUris が asWebviewUri で URL にする）
 */
function hostAllowList(page: Page, rel: string): string[] {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { htmlEmbedAllowList } = require('../../src/shared/html-asset-transfer');
    return (htmlEmbedAllowList(path.join(FIX, rel)) as string[]).map((abs) => harnessUrlOf(page, abs));
}

/** iframe に渡した HTML（Blob）と、親（viewer）が fetch した URL を記録する */
async function recordViewer(page: Page): Promise<void> {
    await page.evaluate(() => {
        const w = window as any;
        w.__fvBlobs = [];
        w.__fvFetches = [];
        const orig = URL.createObjectURL.bind(URL);
        URL.createObjectURL = (b: Blob) => { if (b instanceof Blob && /text\/html/.test(b.type)) { w.__fvBlobs.push(b); } return orig(b); };
        const origFetch = window.fetch.bind(window);
        window.fetch = ((u: RequestInfo | URL, init?: RequestInit) => {
            w.__fvFetches.push(new URL(String(u), location.href).href);
            return origFetch(u, init);
        }) as typeof window.fetch;
    });
}

/**
 * viewer で開く。embedAllow を省くと host と同じ一覧（hostAllowList）を渡し、null なら一覧を渡さない（古い host）
 */
async function openHtml(page: Page, harness: string, rel: string, opts?: { embedAllow?: string[] | null }): Promise<Frame> {
    await page.goto(harness);
    await recordViewer(page);
    const embedAllow = opts && opts.embedAllow === null ? null : ((opts && opts.embedAllow) || hostAllowList(page, rel));
    await page.evaluate(({ u, fsPath, allow }) => {
        (window as any).__fileViewer.open('html', u, document.getElementById('viewer-root'), fsPath, allow ? { embedAllow: allow } : undefined);
    }, { u: './viewer-fixtures/html-inline/' + rel, fsPath: '/tmp/html-inline/' + rel, allow: embedAllow });
    return currentBlobFrame(page);
}

/** 最後に iframe に渡した HTML の本文 */
async function producedHtml(page: Page): Promise<string> {
    return page.evaluate(async () => {
        const blobs = (window as any).__fvBlobs as Blob[];
        return blobs.length ? await blobs[blobs.length - 1].text() : '';
    });
}

function dataUrlBytes(u: string): Buffer {
    const m = /^data:[^;,]+(?:;[^;,]+)*;base64,([^#]*)/.exec(u);
    expect(m, `base64 の data: URL ではない: ${u.slice(0, 60)}`).toBeTruthy();
    return Buffer.from(m![1], 'base64');
}

async function waitImgLoaded(frame: Frame, id: string): Promise<{ src: string; w: number; h: number }> {
    await expect.poll(() => frame.evaluate((i) => {
        const im = document.getElementById(i) as HTMLImageElement | null;
        return !!(im && im.complete && im.naturalWidth > 0);
    }, id), { timeout: 10000, message: `${id} が表示されない` }).toBe(true);
    return frame.evaluate((i) => {
        const im = document.getElementById(i) as HTMLImageElement;
        return { src: im.getAttribute('src') || '', w: im.naturalWidth, h: im.naturalHeight };
    }, id);
}

const IMAGE_OR_FONT = /\.(png|apng|jpe?g|gif|webp|svg|bmp|ico|avif|woff2?|ttf|otf|eot)$/i;

/**
 * 出来上がった HTML を html-asset-refs で読み直し、埋め込むべき参照（host の一覧に載る画像・フォント・CSS・classic script）が
 * 残っていないこと、data: が元のファイルのどれかと同じバイトであることを確かめる。残ったローカル参照の一覧を返す
 */
function checkProduced(html: string, folderUrl: string, allowUrls: string[], sources: Buffer[]): string[] {
    const allowed = new Set(allowUrls.map((a) => decodeURIComponent(new URL(a).pathname)));
    const { refs } = refsLib.scanHtmlRefs(html);
    const leftovers: string[] = [];
    for (const r of refs) {
        const u = String(r.url).trim();
        if (/^data:/i.test(u)) {
            const bytes = dataUrlBytes(u);
            expect(sources.some((s) => s.equals(bytes)), `data: が元のファイルのどれとも一致しない（${r.tag} ${r.attr}）`).toBe(true);
            continue;
        }
        if (!refsLib.isLocalRef(u)) { continue; }
        leftovers.push(u);
        const abs = new URL(u, folderUrl);
        const listed = allowed.has(decodeURIComponent(abs.pathname)) && !/%(2f|5c)/i.test(abs.pathname);
        const inlinable = (r.kind === 'img' || r.kind === 'srcset' || r.kind === 'css-url') && IMAGE_OR_FONT.test(abs.pathname)
            || (r.kind === 'style' && /\.css$/i.test(abs.pathname))
            || (r.kind === 'script' && /\.js$/i.test(abs.pathname));
        expect(listed && inlinable, `埋め込むべき参照が残っている: ${u}`).toBe(false);
    }
    return leftovers;
}

for (const harness of ['/standalone-viewer.html', '/standalone-viewer-notescsp.html']) {
    test(`AC-11 note の files/ の HTML: host の一覧に載る note の中の画像・CSS（中の画像・フォント・@import）・script が埋め込まれ、note の外・符号化した区切り・PDF は元のまま（${harness}）`, async ({ page }) => {
        const frame = await openHtml(page, harness, 'note/files/page.html');

        // ../images/ の画像は data: で、実際に表示される（3×2 = a.png。継承 CSP の img-src data: で通る）
        const img = await waitImgLoaded(frame, 'img-note');
        expect(img.src.startsWith('data:image/png;base64,'), `img src が data: でない: ${img.src.slice(0, 40)}`).toBe(true);
        expect(dataUrlBytes(img.src).equals(PNG_A)).toBe(true);
        expect([img.w, img.h]).toEqual([3, 2]);
        // srcset の候補ごと
        const srcset = await frame.evaluate(() => document.getElementById('img-srcset')!.getAttribute('srcset') || '');
        const cands = srcset.split(/,\s+(?=data:)/).map((c) => c.trim().split(/\s+/));
        expect(cands.map((c) => c[1])).toEqual(['1x', '2x']);
        expect(dataUrlBytes(cands[0][0]).equals(PNG_A)).toBe(true);
        expect(dataUrlBytes(cands[1][0]).equals(PNG_BG)).toBe(true);
        // style 属性の url(&quot;…&quot;)
        const styleAttr = await frame.evaluate(() => getComputedStyle(document.getElementById('style-attr')!).backgroundImage);
        expect(styleAttr.startsWith('url("data:image/png;base64,'), styleAttr.slice(0, 50)).toBe(true);

        // <link rel=stylesheet> は <style> になり、中の url()・フォント・@import の中身まで data: で効いている
        expect(await frame.evaluate(() => document.querySelectorAll('link[rel="stylesheet"]').length)).toBe(0);
        const bodyBg = await frame.evaluate(() => getComputedStyle(document.body).backgroundImage);
        expect(bodyBg.startsWith('url("data:image/png;base64,'), `stylesheet が効いていない: ${bodyBg.slice(0, 50)}`).toBe(true);
        expect(dataUrlBytes(bodyBg.slice(5, -2)).equals(PNG_BG)).toBe(true);
        const moreBg = await frame.evaluate(() => getComputedStyle(document.getElementById('more')!).backgroundImage);
        expect(moreBg.startsWith('url("data:image/png;base64,'), `@import の中身が効いていない: ${moreBg.slice(0, 50)}`).toBe(true);
        expect(dataUrlBytes(moreBg.slice(5, -2)).equals(PNG_BG), '@import の中の ../bg.png は CSS の場所から解決する').toBe(true);
        const cssText = await frame.evaluate(() => Array.from(document.querySelectorAll('style')).map((s) => s.textContent).join('\n'));
        const font = /url\("?(data:font\/woff2;base64,[^")]+)"?\)/.exec(cssText);
        expect(font, 'フォントが data: になっていない').toBeTruthy();
        expect(dataUrlBytes(font![1]).equals(FONT)).toBe(true);
        // 文書の <style> の中も（../images/ も、note の中の secret/ も一覧に載るので埋め込む — 範囲は note のフォルダ: F4）
        const inlineBg = await frame.evaluate(() => getComputedStyle(document.getElementById('inline-bg')!).backgroundImage);
        expect(inlineBg.startsWith('url("data:image/png;base64,'), inlineBg.slice(0, 50)).toBe(true);
        expect(cssText).not.toContain('url(../secret/s.png)');
        const secret = await waitImgLoaded(frame, 'img-secret');
        expect(dataUrlBytes(secret.src).equals(PNG_SECRET)).toBe(true);
        // 動かした CSS の中の外を指す参照は埋め込まず、CSS の場所で絶対にする（<style> に置くと基準が変わるため）
        expect(cssText).toContain(`url(${fixUrl(page)}outside.png)`);

        // classic script は src が data: になり、defer のまま動く（既定 = script 許可 ON）
        await expect.poll(() => frame.evaluate(() => document.getElementById('out')!.textContent), { timeout: 10000 }).toBe('APP RAN');
        const scriptSrc = await frame.evaluate(() => (document.querySelector('script[defer]') as HTMLScriptElement).getAttribute('src') || '');
        expect(scriptSrc.startsWith('data:text/javascript;base64,'), scriptSrc.slice(0, 40)).toBe(true);

        // 外を指す参照（note の外・符号化した区切り）と PDF のリンクは元のまま（host の一覧に載らない）
        const kept = await frame.evaluate(() => ({
            outside: document.getElementById('img-outside')!.getAttribute('src'),
            encoded: document.getElementById('img-encoded')!.getAttribute('src'),
            pdf: document.getElementById('pdf-link')!.getAttribute('href'),
        }));
        expect(kept).toEqual({ outside: '../../outside.png', encoded: '..%2F..%2Foutside.png', pdf: 'doc.pdf' });

        // iframe に渡した HTML を読み直す: data: は元のファイルと同じバイト、一覧に載る画像・CSS・script は残っていない
        const html = await producedHtml(page);
        const fx = fixUrl(page);
        const allow = hostAllowList(page, 'note/files/page.html');
        expect(allow, 'note の外・PDF は host の一覧に載らない').not.toContain(fx + 'outside.png');
        expect(allow).not.toContain(fx + 'note/files/doc.pdf');
        const leftovers = checkProduced(html, fx + 'note/files/', allow,
            [PNG_A, PNG_BG, PNG_SECRET, FONT, fs.readFileSync(path.join(FIX, 'note/files/app.js'))]);
        expect(leftovers.sort()).toEqual(['../../outside.png', '..%2F..%2Foutside.png', 'doc.pdf'].sort());
        // 親が読んだのは一覧に載るものと HTML だけ
        const fetched: string[] = await page.evaluate(() => (window as any).__fvFetches);
        for (const f of fetched) {
            expect(f === fx + 'note/files/page.html' || allow.includes(f), `一覧に無いものを読んだ: ${f}`).toBe(true);
        }

        // sandbox はリテラル allow-scripts のまま（allow-same-origin を足さない — 不変条件 6）
        const sandbox = await page.evaluate(() => document.querySelector('#viewer-root iframe')!.getAttribute('sandbox'));
        expect(sandbox).toBe('allow-scripts');
    });
}

test('AC-11 linkedfd の HTML: 隣の images/ と files/ の CSS が埋め込まれ、フォルダの外（../）は元のまま', async ({ page }) => {
    const frame = await openHtml(page, '/standalone-viewer.html', 'fd/page.html');
    const img = await waitImgLoaded(frame, 'img-fd');
    expect(dataUrlBytes(img.src).equals(PNG_FD)).toBe(true);
    expect([img.w, img.h]).toEqual([6, 1]);
    const bodyBg = await frame.evaluate(() => getComputedStyle(document.body).backgroundImage);
    expect(bodyBg.startsWith('url("data:image/png;base64,'), bodyBg.slice(0, 50)).toBe(true);
    expect(dataUrlBytes(bodyBg.slice(5, -2)).equals(PNG_FD)).toBe(true);
    // fd/ の外（../note/images/）は、files/ の並びでないので範囲は fd/ だけ（host の一覧に載らない）→ 元のまま
    expect(await frame.evaluate(() => document.getElementById('img-up')!.getAttribute('src'))).toBe('../note/images/a.png');
    const allow = hostAllowList(page, 'fd/page.html');
    expect(allow.sort()).toEqual([fixUrl(page) + 'fd/files/s.css', fixUrl(page) + 'fd/images/a.png'].sort());
    const leftovers = checkProduced(await producedHtml(page), fixUrl(page) + 'fd/', allow, [PNG_FD]);
    expect(leftovers).toEqual(['../note/images/a.png']);
    expect(await page.evaluate(() => document.querySelector('#viewer-root iframe')!.getAttribute('sandbox'))).toBe('allow-scripts');
});

test('AC-11 埋め込みは開くたびに 1 回: script のトグルで作り直しても読み直さず、埋め込んだまま', async ({ page }) => {
    const hits: string[] = [];
    page.on('request', (r) => { if (/html-inline\/note\/(images\/a\.png|files\/style\.css)$/.test(r.url())) { hits.push(r.url()); } });
    let frame = await openHtml(page, '/standalone-viewer.html', 'note/files/page.html');
    await waitImgLoaded(frame, 'img-note');
    const first = hits.length;
    expect(first, '親が a.png と style.css を 1 回ずつ読む').toBe(2);
    const before = await page.evaluate(() => (document.querySelector('#viewer-root iframe') as HTMLIFrameElement).src);
    await page.click('.viewer-script-toggle');   // ON → OFF（render() の作り直し）
    await expect.poll(() => page.evaluate(() => (document.querySelector('#viewer-root iframe') as HTMLIFrameElement).src)).not.toBe(before);
    frame = await currentBlobFrame(page);
    const img = await waitImgLoaded(frame, 'img-note');
    expect(img.src.startsWith('data:image/png;base64,')).toBe(true);
    // script を止めた面では埋め込んだ script も動かない（nonce の扱いは今までどおり）
    await page.waitForTimeout(300);
    expect(await frame.evaluate(() => document.getElementById('out')!.textContent)).toBe('');
    expect(hits.length, '作り直しで資源を読み直した').toBe(first);
});

test('AC-11 埋め込みのモジュールが無い面では、今までどおり元の HTML（base だけ）で開く', async ({ page }) => {
    await page.goto('/standalone-viewer.html');
    // 一覧はある（モジュールが無いことだけが理由で埋め込まない）
    const allow = hostAllowList(page, 'note/files/page.html');
    await page.evaluate((a) => {
        delete (window as any).__viewerConfig.viewerModuleUris.html;
        (window as any).__fileViewer.open('html', './viewer-fixtures/html-inline/note/files/page.html', document.getElementById('viewer-root'), undefined, { embedAllow: a });
    }, allow);
    const frame = await currentBlobFrame(page);
    await expect.poll(() => frame.evaluate(() => !!document.getElementById('img-note'))).toBe(true);
    expect(await frame.evaluate(() => document.getElementById('img-note')!.getAttribute('src'))).toBe('../images/a.png');
    expect(await page.evaluate(() => document.querySelector('#viewer-root iframe')!.getAttribute('sandbox'))).toBe('allow-scripts');
});

test('AC-11 host の一覧が無い（古い host）と、親は資源を 1 つも読まず何も埋め込まない。<base> は今までどおり入る', async ({ page }) => {
    const frame = await openHtml(page, '/standalone-viewer.html', 'note/files/page.html', { embedAllow: null });
    await expect.poll(() => frame.evaluate(() => !!document.getElementById('img-note'))).toBe(true);
    expect(await frame.evaluate(() => document.getElementById('img-note')!.getAttribute('src'))).toBe('../images/a.png');
    expect(await frame.evaluate(() => document.querySelectorAll('link[rel="stylesheet"]').length), '<link> は <style> にならない').toBe(1);
    const html = await producedHtml(page);
    expect(refsLib.scanHtmlRefs(html).refs.some((r: any) => /^data:/i.test(String(r.url).trim())), 'data: が 1 つも無い').toBe(false);
    expect(html).toContain(`<base href="${fixUrl(page)}note/files/">`);
    // 親が読んだのは HTML だけ（埋め込みのための fetch をしない）
    expect(await page.evaluate(() => (window as any).__fvFetches)).toEqual([fixUrl(page) + 'note/files/page.html']);
    expect(await page.evaluate(() => document.querySelector('#viewer-root iframe')!.getAttribute('sandbox'))).toBe('allow-scripts');
});

test('AC-11 F4: outliner の画像の置き場が images/ でない（.out の imageDir のヒント = media/）とき、files/ の HTML の ../media/ の画像が出る', async ({ page }) => {
    const frame = await openHtml(page, '/standalone-viewer.html', 'note/files/media.html');
    const img = await waitImgLoaded(frame, 'img-media');
    expect(dataUrlBytes(img.src).equals(PNG_MEDIA)).toBe(true);
    expect([img.w, img.h]).toEqual([7, 3]);
    // host の範囲（htmlAssetRootsOf = files/ の HTML なら note のフォルダ）が media/ を含み、note の外は含まない
    expect(hostAllowList(page, 'note/files/media.html')).toEqual([fixUrl(page) + 'note/media/m.png']);
    expect(await frame.evaluate(() => document.getElementById('img-out')!.getAttribute('src'))).toBe('../../outside.png');
    expect(await page.evaluate(() => document.querySelector('#viewer-root iframe')!.getAttribute('sandbox'))).toBe('allow-scripts');
});

// ── 埋め込みの決まり（モジュールを直接。fetch は fixture の表） ──────────────────────────────
type Files = Record<string, string | Buffer>;
function stubFetch(files: Files, log?: string[]) {
    return async (u: string) => {
        const p = new URL(u).pathname;
        if (log) { log.push(p); }
        if (!(p in files)) { return { ok: false, status: 404 } as any; }
        const b = Buffer.isBuffer(files[p]) ? files[p] as Buffer : Buffer.from(files[p] as string);
        const ab = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
        return { ok: true, status: 200, headers: { get: () => null }, body: null, arrayBuffer: async () => ab } as any;
    };
}
async function loadModule(): Promise<any> {
    return import(url.pathToFileURL(path.join(ROOT, 'src', 'webview', 'viewer-html', 'index.mjs')).href);
}
/** fixture の表のファイルを全部載せた一覧（host が全部を範囲の中と確かめた場合） */
function allowAll(files: Files, origin = 'http://h'): string[] {
    return Object.keys(files).map((p) => origin + p);
}

test('AC-11 上限: 1 ファイルの上限を超えたもの・合計の上限を超えた分は元のまま', async () => {
    const mod = await loadModule();
    const files: Files = { '/n/files/big.png': Buffer.alloc(300, 1), '/n/files/a.png': Buffer.alloc(100, 2), '/n/files/b.png': Buffer.alloc(100, 3) };
    const html = '<img id=big src="big.png"><img src="a.png"><img src="b.png"><img src="a.png">';
    const r = await mod.inlineHtmlAssets(html, 'http://h/n/files/page.html', { fetch: stubFetch(files), embedAllow: allowAll(files), maxFileBytes: 200, maxTotalBytes: 250 });
    const srcs = refsLib.scanHtmlRefs(r.html).refs.map((x: any) => x.url.slice(0, 22));
    // big は 1 ファイルの上限で読まない。a・b で 200、2 回目の a は合計 250 を超えるので元のまま（使うたびに数える）
    expect(srcs).toEqual(['big.png', 'data:image/png;base64,', 'data:image/png;base64,', 'a.png']);
    expect(r.inlined).toBe(2);
});

test('AC-11 境界: host の一覧に完全一致で載る同じ origin のものだけ。一覧に無い・別の origin の項目・符号化した区切り・外部の <base> は触らず、読みにも行かない', async () => {
    const mod = await loadModule();
    const files: Files = {
        '/n/files/a.png': 'A', '/n/images/b.png': 'B', '/n/c.png': 'C', '/n/other/d.png': 'D', '/x.png': 'X',
        '/n/files/x.js': 'X()', '/n/files/m.js': 'M()',
    };
    // host の一覧: URL の形と、同じ origin の path の形（/n/other/d.png）。/n/c.png は別の origin の URL なので数えない。
    // /x.png・/n/files/a.png の親（/n/files）など、載っていないものは同じフォルダでも埋め込まない
    const embedAllow = [
        'http://h/n/files/a.png', 'http://h/n/images/b.png', '/n/other/d.png', 'http://h/n/files/x.js', 'http://h/n/files/m.js',
        'http://other/n/c.png', 'c.png', 'not a url',
    ];
    const log: string[] = [];
    const html = [
        '<img src="a.png"><img src="../images/b.png"><img src="../c.png"><img src="../other/d.png">',
        '<img src="/x.png"><img src="..%2f..%2fx.png"><img src="%2e%2e/c.png"><img src="..%5Cc.png">',
        '<img src="http://h/n/files/a.png"><img src="//h/n/files/a.png"><img src="file:///n/files/a.png">',
        '<script src="x.js"></script><script type="module" src="m.js"></script><script nomodule src="m.js"></script>',
        '<iframe src="a.png"></iframe><a href="a.png">a</a><link rel="icon" href="a.png">',
    ].join('');
    const r = await mod.inlineHtmlAssets(html, 'http://h/n/files/page.html', { fetch: stubFetch(files, log), embedAllow });
    const urls = refsLib.scanHtmlRefs(r.html).refs.map((x: any) => x.url.startsWith('data:') ? 'DATA' : x.url);
    expect(urls).toEqual([
        'DATA', 'DATA', '../c.png', 'DATA',
        '/x.png', '..%2f..%2fx.png', '%2e%2e/c.png', '..%5Cc.png',
        'http://h/n/files/a.png', '//h/n/files/a.png', 'file:///n/files/a.png',
        'DATA', 'm.js', 'm.js',
        'a.png', 'a.png', 'a.png',
    ]);
    // 一覧に無いものは読みにも行かない
    expect(log.sort()).toEqual(['/n/files/a.png', '/n/files/x.js', '/n/images/b.png', '/n/other/d.png']);
    // 符号化した区切りは、復号した path が一覧に載っていても読まない（files%2Fa.png → /n/files/a.png）
    const log2: string[] = [];
    const r2 = await mod.inlineHtmlAssets('<img src="files%2Fa.png"><img src="files%5Ca.png">', 'http://h/n/page.html', { fetch: stubFetch(files, log2), embedAllow });
    expect(r2.inlined).toBe(0);
    expect(log2).toEqual([]);
    // 一覧が無い・空 = 古い host: 何も読まず埋め込まない（base だけ）
    for (const opts of [{}, { embedAllow: [] }, { embedAllow: 'http://h/n/files/a.png' }]) {
        const log3: string[] = [];
        const r3 = await mod.inlineHtmlAssets('<img src="a.png"><style>.x{background:url(a.png)}</style>', 'http://h/n/files/page.html', { fetch: stubFetch(files, log3), ...opts });
        expect(r3, JSON.stringify(opts)).toEqual({ html: '<img src="a.png"><style>.x{background:url(a.png)}</style>', inlined: 0 });
        expect(log3).toEqual([]);
    }
    // 文書の <base href> が外部なら何もしない（D12）
    const r4 = await mod.inlineHtmlAssets('<base href="https://example.com/"><img src="a.png">', 'http://h/n/files/page.html', { fetch: stubFetch(files), embedAllow });
    expect(r4.html).toBe('<base href="https://example.com/"><img src="a.png">');
});

test('AC-11 CSS: @import は中身に置き換え（media は @media で包む・循環と段数は止める）、後ろに残る @import は先頭へ', async () => {
    const mod = await loadModule();
    const files: Files = {
        '/n/files/a.css': '@import url(b.css) print;\n@import "https://fonts.example/f.css";\n.a{background:url(i.png)}',
        '/n/files/b.css': '@import url(a.css);\n.b{background:url(sub/../i.png#frag)}',
        '/n/files/i.png': 'I',
    };
    const r = await mod.inlineHtmlAssets('<head><link rel=stylesheet href=a.css media="screen and (min-width: 1px)"></head>', 'http://h/n/files/p.html', { fetch: stubFetch(files), embedAllow: allowAll(files) });
    const m = /^<head><style media="screen and \(min-width: 1px\)">([\s\S]*)<\/style><\/head>$/.exec(r.html);
    expect(m, r.html).toBeTruthy();
    const css = m![1];
    // 外部の @import は先頭へ（中身に置き換えた @import の後ろでは効かない）
    expect(css.startsWith('@import "https://fonts.example/f.css";')).toBe(true);
    // b.css は @media print で包まれ、中の循環（a.css）は埋め込まず CSS の場所で絶対にした @import のまま
    expect(css).toContain('@media print {');
    expect(css).toContain('@import url(http://h/n/files/a.css);');
    expect(css).toContain('.b{background:url(data:image/png;base64,SQ==#frag)}');
    expect(css).toContain('.a{background:url(data:image/png;base64,SQ==)}');
    // 埋め込んだ CSS に </style> は出ない（<\/ にする）
    const xcss: Files = { '/n/files/x.css': '.x::after{content:"</style><img src=x onerror=alert(1)>"}' };
    const r2 = await mod.inlineHtmlAssets('<link rel=stylesheet href=x.css>', 'http://h/n/files/p.html', { fetch: stubFetch(xcss), embedAllow: allowAll(xcss) });
    expect(r2.html).toBe('<style>.x::after{content:"<\\/style><img src=x onerror=alert(1)>"}</style>');
});

// ── 配線（3 面の config・ビルド・ハーネス）と Open in Standalone（V2） ──────────────────────
const SRC_PREFIX = path.join(ROOT, 'src') + path.sep;
function purgeSrcCache(): void {
    for (const key of Object.keys(require.cache)) {
        if (key.startsWith(SRC_PREFIX)) { delete require.cache[key]; }
    }
}
function requireWithVscodeStub(modulePath: string, stub: any): any {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Mod = require('module');
    const origLoad = Mod._load;
    purgeSrcCache();
    Mod._load = function (request: string) {
        if (request === 'vscode') { return stub; }
        // eslint-disable-next-line prefer-rest-params
        return origLoad.apply(this, arguments as any);
    };
    try { return require(modulePath); } finally { Mod._load = origLoad; purgeSrcCache(); }
}
function vscodeStub(): any {
    const uri = (p: string) => ({ fsPath: p, toString: () => 'file://' + p });
    return {
        workspace: {
            getConfiguration: () => ({ get: (_k: string, d: any) => d }),
            fs: { stat: async () => ({ size: 10 }) },
            onDidChangeConfiguration: () => ({ dispose() { /* noop */ } }),
        },
        Uri: { file: uri, joinPath: (base: any, ...parts: string[]) => uri(path.join((base && base.fsPath) || '', ...parts)) },
        window: { showWarningMessage: () => undefined, registerCustomEditorProvider: () => ({ dispose() { /* noop */ } }) },
        env: { openExternal: async () => true, clipboard: { writeText: async () => undefined } },
        commands: { executeCommand: async () => undefined },
        EventEmitter: class { },
    };
}
const webviewStub = {
    asWebviewUri: (u: any) => 'vscode-resource://' + ((u && u.fsPath) || String(u)),
    cspSource: 'vscode-webview:',
};

test('AC-11 Open in Standalone: files/ の HTML だけ note・outliner のフォルダ（images/ も imageDir のヒントの media/ も）を読める（V2 / F4）', async () => {
    const { FileViewerProvider } = requireWithVscodeStub('../../src/fileViewerProvider', vscodeStub());
    const rootsFor = async (fsPath: string): Promise<string[]> => {
        const provider = new FileViewerProvider({ extensionUri: { fsPath: '/ext' }, subscriptions: [] } as any);
        const panel: any = {
            webview: { ...webviewStub, options: {}, html: '', onDidReceiveMessage: () => ({ dispose() { /* noop */ } }), postMessage: async () => true },
            onDidDispose: () => ({ dispose() { /* noop */ } }),
        };
        await provider.resolveCustomEditor({ uri: { fsPath } } as any, panel);
        return (panel.webview.options.localResourceRoots || []).map((u: any) => u.fsPath);
    };
    const inFiles = await rootsFor('/x/note/files/page.html');
    expect(inFiles).toContain('/x/note/files');
    // 埋め込みの範囲（htmlAssetRootsOf）= note のフォルダ。../images/ も ../media/ もこの下
    expect(inFiles).toContain('/x/note');
    // files/ でない HTML は HTML のフォルダだけ・files/ の HTML でないものには足さない
    const fd = await rootsFor('/x/fd/page.html');
    expect(fd).toContain('/x/fd');
    expect(fd).not.toContain('/x');
    expect(await rootsFor('/x/note/files/doc.pdf')).not.toContain('/x/note');
});

test('AC-11 配線: 3 面の __viewerConfig・ビルド・ハーネスに viewer-html モジュールがある', () => {
    const stub = vscodeStub();
    const standalone = requireWithVscodeStub('../../src/fileViewerContent', stub)
        .getFileViewerHtml(webviewStub, { fsPath: ROOT }, { fsPath: '/tmp/a.html' }, 'html');
    const notes = requireWithVscodeStub('../../src/notesWebviewContent', stub).getNotesWebviewContent(webviewStub, { fsPath: ROOT }, {
        webviewMessages: {}, fontSize: 14, theme: 'light', toolbarMode: 'full', showTranslateButtons: false,
        showOpenInTextEditor: false, enableDebugLogging: false, documentBaseUri: '', folderName: 'note',
    } as any, {
        jsonContent: JSON.stringify({ version: 1, rootIds: [], nodes: {} }), currentFilePath: '/x/a.out', currentFileTitle: 'a',
        fileChangeId: 0, fileList: [], structure: { version: 1, rootIds: [], items: {} }, history: [], historyPanelCollapsed: true,
        historyPanelHeight: 120, initialMd: null, noteFolderName: 'note', noteSidePanelWidth: null, noteSidePanelOutlineWidth: null,
    } as any);
    const outliner = requireWithVscodeStub('../../src/outlinerWebviewContent', stub).getOutlinerWebviewContent(webviewStub, { fsPath: ROOT },
        JSON.stringify({ version: 1, rootIds: [], nodes: {} }), { webviewMessages: {} } as any, 'k1');
    for (const [name, html] of [['standalone', standalone], ['notes', notes], ['outliner', outliner]] as const) {
        const cfg = html.slice(html.indexOf('viewerModuleUris'), html.indexOf('viewerModuleUris') + 2000);
        expect(cfg, `${name}: viewer-html.mjs`).toContain(path.join('out', 'webview', 'viewer-html.mjs'));
    }
    expect(fs.readFileSync(path.join(ROOT, 'scripts', 'build-viewer-modules.js'), 'utf8')).toMatch(/KINDS = \[[^\]]*'html'/);
    expect(fs.readFileSync(path.join(ROOT, 'test', 'html', 'standalone-viewer.html'), 'utf8')).toContain("html: './viewer-modules/viewer-html.mjs'");
    // 生成物は shared の tokenizer を畳み込んでいる（D13 — 別実装を持たない）
    const bundle = fs.readFileSync(path.join(ROOT, 'out', 'webview', 'viewer-html.mjs'), 'utf8');
    expect(bundle).toContain('scanHtmlRefs');
});

// ── SEC-1: host が実体で確かめた一覧（3 面の host → message / config → viewer） ─────────────────
/** VS Code の asWebviewUri と同じ形の URL（https://file+.vscode-resource.vscode-cdn.net/<path>） */
const RESOURCE_ORIGIN = 'https://file+.vscode-resource.vscode-cdn.net';
function webviewUrlOf(abs: string): string {
    return RESOURCE_ORIGIN + url.pathToFileURL(abs).pathname;
}
const vsWebview = { asWebviewUri: (u: { fsPath: string }) => ({ toString: () => webviewUrlOf(u.fsPath) }) };
/** VS Code の資源の読み込みと同じく URL の path のファイルを読む（symlink は追う — 範囲の判定はしない = 最悪の場合） */
function fsFetch(log: string[]) {
    return async (u: string) => {
        const p = decodeURIComponent(new URL(u).pathname);
        log.push(p);
        let b: Buffer;
        try { b = fs.readFileSync(p); } catch { return { ok: false, status: 404 } as any; }
        const ab = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
        return { ok: true, status: 200, headers: { get: () => null }, body: null, arrayBuffer: async () => ab } as any;
    };
}
function tmpDir(prefix: string): string {
    return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}
function put(p: string, data: string | Buffer): void {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, data);
}

test('AC-11 範囲の中の symlink が外のファイル・フォルダを指していると、viewer が読めても埋め込まない（host の一覧は実体で確かめる）。同じ名前の普通のファイルなら埋め込む（counterfactual）', async () => {
    const mod = await loadModule();
    const { SidePanelManager } = requireWithVscodeStub('../../src/shared/sidePanelManager', vscodeStub());
    const root = tmpDir('hvi-sym-');
    try {
        const site = path.join(root, 'site');
        const secret = path.join(root, 'secret');
        put(path.join(secret, 'key.png'), 'SECRET-KEY');
        put(path.join(secret, 'theme.css'), '.t{color:red}');
        put(path.join(site, 'ok.png'), 'OK-PNG');
        const htmlAbs = path.join(site, 'index.html');
        put(htmlAbs, '<link rel="stylesheet" href="theme.css"><img id="ok" src="ok.png"><img id="lnk" src="logo.png"><img id="dir" src="assets/key.png">');
        // clone したリポジトリ・展開したアーカイブにある形: 兄弟のファイルとフォルダが外（secret/）を指す
        fs.symlinkSync(path.join('..', 'secret', 'key.png'), path.join(site, 'logo.png'));
        fs.symlinkSync(path.join('..', 'secret', 'theme.css'), path.join(site, 'theme.css'));
        fs.symlinkSync(path.join('..', 'secret'), path.join(site, 'assets'), 'dir');

        /** host（sidepanel の tryOpenViewerPanel）が送る message の一覧で viewer が埋め込む */
        const openThroughHost = async () => {
            const posted: any[] = [];
            const mgr = new SidePanelManager({ postMessage: (m: any) => { posted.push(m); }, ...vsWebview }, {});
            expect(await mgr.tryOpenViewerPanel(htmlAbs)).toBe(true);
            const msg = posted.find((m) => m.type === 'openViewerPanel');
            const log: string[] = [];
            const r = await mod.inlineHtmlAssets(fs.readFileSync(htmlAbs, 'utf8'), msg.fileUri, { fetch: fsFetch(log), embedAllow: msg.embedAllow });
            const urls = refsLib.scanHtmlRefs(r.html).refs.map((x: any) =>
                String(x.url).startsWith('data:') ? 'DATA:' + dataUrlBytes(String(x.url)).toString() : x.url);
            return { msg, log, html: r.html as string, urls };
        };

        const a = await openThroughHost();
        expect(a.msg.embedAllow, 'host の一覧に外を指す symlink（ファイル・フォルダの中）は載らない').toEqual([webviewUrlOf(path.join(site, 'ok.png'))]);
        expect(a.urls).toEqual(['theme.css', 'DATA:OK-PNG', 'logo.png', 'assets/key.png']);
        expect(a.html).not.toContain('SECRET-KEY');
        expect(a.html).not.toContain('color:red');
        expect(a.log, '一覧に無いものは読みにも行かない').toEqual([path.join(site, 'ok.png')]);
        // viewer が読みに行けば読めてしまう（守っているのは URL の字面ではなく host の一覧）
        const leak = await fsFetch([])(webviewUrlOf(path.join(site, 'logo.png')));
        expect(Buffer.from(await leak.arrayBuffer()).toString()).toBe('SECRET-KEY');

        // counterfactual: 同じ名前の普通のファイル（実体が範囲の中）なら一覧に載り、埋め込まれる
        for (const n of ['logo.png', 'theme.css', 'assets']) { fs.unlinkSync(path.join(site, n)); }
        put(path.join(site, 'logo.png'), 'LOGO');
        put(path.join(site, 'theme.css'), '.t{color:blue}');
        put(path.join(site, 'assets', 'key.png'), 'ASSET-KEY');
        const b = await openThroughHost();
        expect([...b.msg.embedAllow].sort()).toEqual(
            ['theme.css', 'ok.png', 'logo.png', path.join('assets', 'key.png')].map((n) => webviewUrlOf(path.join(site, n))).sort());
        expect(b.urls).toEqual(['DATA:OK-PNG', 'DATA:LOGO', 'DATA:ASSET-KEY']);
        expect(b.html).toContain('<style>.t{color:blue}</style>');
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('AC-11 host: Notes の note 面（tryShowNoteViewer）・sidepanel（tryOpenViewerPanel）・standalone（fileViewerProvider）は html のときだけ同じ一覧を渡す', async () => {
    const root = tmpDir('hvi-host-');
    try {
        const note = path.join(root, 'note');
        put(path.join(root, 'outside.png'), 'O');
        put(path.join(note, 'images', 'a.png'), 'A');
        put(path.join(note, 'media', 'm.png'), 'M');
        put(path.join(note, 'files', 'doc.pdf'), '%PDF-1.4');
        const htmlAbs = path.join(note, 'files', 'page.html');
        put(htmlAbs, '<img src="../images/a.png"><img src="../media/m.png"><img src="../../outside.png"><a href="doc.pdf">pdf</a>');
        const pdfAbs = path.join(note, 'files', 'doc.pdf');
        // note の中（images/ も imageDir のヒントの media/ も）だけ。note の外・<a href> の PDF は載らない
        const expected = [webviewUrlOf(path.join(note, 'images', 'a.png')), webviewUrlOf(path.join(note, 'media', 'm.png'))];
        const summary = (list: any[]) => list.map((m) => [m.type, m.kind, m.embedAllow]);

        // Notes の note 面: ツリー・検索・Recent・In-App リンクから開く全経路が tryShowNoteViewer を通る
        const { NotesEditorProvider } = requireWithVscodeStub('../../src/notesEditorProvider', { ...vscodeStub(), ViewColumn: { One: 1, Beside: -2 } });
        const shown: any[] = [];
        const sender = { postMessage: (m: any) => { shown.push(m); } };
        expect(NotesEditorProvider.prototype.tryShowNoteViewer.call({}, { webview: vsWebview }, sender, htmlAbs)).toBe(true);
        expect(NotesEditorProvider.prototype.tryShowNoteViewer.call({}, { webview: vsWebview }, sender, pdfAbs)).toBe(true);
        expect(summary(shown)).toEqual([['showNoteViewer', 'html', expected], ['showNoteViewer', 'pdf', undefined]]);
        expect('embedAllow' in shown[1], 'html でなければ一覧を送らない').toBe(false);

        // sidepanel: outliner の 📎・folder view・sidepanel md のリンク・Recent の Back / Forward が tryOpenViewerPanel を通る
        const { SidePanelManager } = requireWithVscodeStub('../../src/shared/sidePanelManager', vscodeStub());
        const posted: any[] = [];
        const mgr = new SidePanelManager({ postMessage: (m: any) => { posted.push(m); }, ...vsWebview }, {});
        await mgr.tryOpenViewerPanel(htmlAbs);
        await mgr.tryOpenViewerPanel(pdfAbs);
        expect(summary(posted)).toEqual([['openViewerPanel', 'html', expected], ['openViewerPanel', 'pdf', undefined]]);

        // standalone（Open in Standalone・standalone md の 📎・outliner の node の新しいタブ）: __viewerConfig.embedAllow
        const { FileViewerProvider } = requireWithVscodeStub('../../src/fileViewerProvider', vscodeStub());
        const configOf = async (fsPath: string) => {
            const provider = new FileViewerProvider({ extensionUri: { fsPath: '/ext' }, subscriptions: [] } as any);
            const panel: any = {
                webview: { ...vsWebview, cspSource: 'vscode-webview:', options: {}, html: '', onDidReceiveMessage: () => ({ dispose() { /* noop */ } }), postMessage: async () => true },
                onDidDispose: () => ({ dispose() { /* noop */ } }),
            };
            await provider.resolveCustomEditor({ uri: { fsPath } } as any, panel);
            const m = /window\.__viewerConfig = (\{[\s\S]*?\});<\/script>/.exec(panel.webview.html);
            expect(m, 'standalone の HTML に __viewerConfig が無い').toBeTruthy();
            return JSON.parse(m![1]);
        };
        expect((await configOf(htmlAbs)).embedAllow).toEqual(expected);
        expect('embedAllow' in (await configOf(pdfAbs))).toBe(false);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('AC-11 note 面: host の一覧は file タブの state に残り、Open in new tab・タブの開き直し・＋（複製）でも同じ一覧で埋め込む。一覧の無いタブは埋め込まない', async ({ page }) => {
    await page.goto('/standalone-notes.html');
    await page.waitForFunction(() => (window as any).__viewerDispatcher && (window as any).__testApi);
    await page.evaluate(() => { (window as any).__testApi.initTabManager(); });
    await recordViewer(page);
    const fileUri = fixUrl(page) + 'note/files/media.html';
    const filePath = '/x/note/files/media.html';
    const allow = hostAllowList(page, 'note/files/media.html');
    /** n 枚目の iframe の HTML に埋め込まれた画像（m.png なら 'media'） */
    const inlinedOf = async (n: number): Promise<string[]> => {
        await expect.poll(() => page.evaluate(() => ((window as any).__fvBlobs || []).length), { timeout: 10000 }).toBeGreaterThanOrEqual(n);
        const html: string = await page.evaluate(async (i) => (window as any).__fvBlobs[i - 1].text(), n);
        return refsLib.scanHtmlRefs(html).refs
            .filter((r: any) => /^data:/i.test(String(r.url).trim()))
            .map((r: any) => (dataUrlBytes(String(r.url).trim()).equals(PNG_MEDIA) ? 'media' : 'other'));
    };
    const activeTab = () => page.evaluate(() => {
        const tm = (window as any).__notesTabManager;
        return tm.getTabs().find((t: any) => t.id === tm.getActiveId());
    });

    // host の showNoteViewer（tryShowNoteViewer と同じ形）→ viewer-dispatcher が一覧を viewer へ渡す
    await page.evaluate(({ u, fp, a }) => {
        window.postMessage({ type: 'showNoteViewer', kind: 'html', fileUri: u, fileName: 'media.html', filePath: fp, embedAllow: a }, '*');
    }, { u: fileUri, fp: filePath, a: allow });
    expect(await inlinedOf(1)).toEqual(['media']);

    // viewer のツールバーの Open in new tab → file タブの state に一覧が入る
    await page.click('#viewerContainer .viewer-open-in-new-tab');
    expect(await inlinedOf(2)).toEqual(['media']);
    const fileTab = await activeTab();
    expect(fileTab.kind).toBe('file');
    expect(fileTab.viewerEmbedAllow).toEqual(allow);

    // md タブへ切り替えて戻す（タブの開き直し）→ 同じ一覧で埋め込む
    await page.evaluate(() => { (window as any).__notesTabManager.openInNewTab('/x/a.md', 'md'); });
    await page.evaluate(() => { (window as any).__testApi.mdDispatcher.loadMarkdown('# a', '/x/a.md', ''); });
    await page.evaluate((id) => { (window as any).__notesTabManager.activateTab(id); }, fileTab.id);
    expect(await inlinedOf(3)).toEqual(['media']);

    // ＋（今のタブを複製）でも一覧ごと複製する（viewer の表示素材を引き継がないと開けもしない）
    await page.click('#notesTabBar .notes-tab-add');
    expect(await inlinedOf(4)).toEqual(['media']);
    const dup = await activeTab();
    expect(dup.id).not.toBe(fileTab.id);
    expect(dup.viewerEmbedAllow).toEqual(allow);

    // 一覧の無い file タブ（古い host）は埋め込まない
    await page.evaluate(({ u, fp }) => {
        (window as any).__notesTabManager.openInNewTab(fp, 'file', 'media.html', { viewerKind: 'html', viewerFileUri: u });
    }, { u: fileUri, fp: filePath });
    expect(await inlinedOf(5)).toEqual([]);
});

test('AC-11 standalone 面: fileViewerProvider の __viewerConfig.embedAllow で自動で開いた HTML に埋め込む（config に一覧が無ければ埋め込まない）', async ({ page }) => {
    // 本番の standalone 面は fileViewerContent.ts が __viewerConfig に kind・fileUri・embedAllow を入れ、file-viewer.js が自動で開く。
    // ハーネスの __viewerConfig にそれを足して同じ自動オープンの経路を通す
    await page.goto('/standalone-viewer.html');
    const allow = hostAllowList(page, 'note/files/media.html');
    expect(allow).toEqual([fixUrl(page) + 'note/media/m.png']);
    await page.addInitScript(() => {
        const w = window as any;
        w.__fvBlobs = [];
        const orig = URL.createObjectURL.bind(URL);
        URL.createObjectURL = (b: Blob) => { if (b instanceof Blob && /text\/html/.test(b.type)) { w.__fvBlobs.push(b); } return orig(b); };
    });
    const openStandalone = async (list: string[] | null): Promise<string[]> => {
        await page.unrouteAll();
        await page.route('**/standalone-viewer.html', async (route) => {
            const resp = await route.fetch();
            const extra = `kind: 'html', fileUri: ${JSON.stringify(fixUrl(page) + 'note/files/media.html')},`
                + (list ? ` embedAllow: ${JSON.stringify(list)},` : '');
            const body = (await resp.text()).replace('window.__viewerConfig = {', 'window.__viewerConfig = {' + extra);
            await route.fulfill({ response: resp, body });
        });
        await page.goto('/standalone-viewer.html');
        await currentBlobFrame(page);
        return refsLib.scanHtmlRefs(await producedHtml(page)).refs.map((r: any) =>
            (String(r.url).startsWith('data:') ? (dataUrlBytes(String(r.url)).equals(PNG_MEDIA) ? 'DATA:media' : 'DATA:other') : r.url));
    };
    expect(await openStandalone(allow)).toEqual(['DATA:media', '../../outside.png']);
    expect(await openStandalone(null)).toEqual(['../media/m.png', '../../outside.png']);
    expect(await page.evaluate(() => document.querySelector('#viewer-root iframe')!.getAttribute('sandbox'))).toBe('allow-scripts');
});
