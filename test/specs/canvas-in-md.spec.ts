/**
 * canvas-in-md.spec.ts — md の中のキャンバス（spec 20261208-1235-canvas-as-attachment D2 / D6 / D7 / D10）の UI。
 *
 * CAA-AC-2: md の Cmd+/ の「キャンバスを足す」で作って入れ絵が出る（サイドパネルの md でも）・直すと絵が変わる・空 / 読めない / 無いは
 *   カード。ダブルクリック・開く・Cmd 単独のクリック = 今のタブ（戻るで md へ）、Cmd+Shift+クリック・中ボタン = 新しいタブ（2026-12-13 の改め —
 *   ADRL-0112）。改めの確かめ: この作業の前の src の写し（/tmp/caa2-before）で test/build-standalone-notes.js を回した html を別の port（3100）で
 *   配り CAA_SRC=/tmp/caa2-before/src で回すと、開き方の 1 件が落ちる（Cmd 単独が新しいタブ・ヒントの文が Cmd/Ctrl+click）
 *
 * ハーネス（test/utils/caa-harness.ts）: 本物の Notes の webview（standalone-notes.html）⇄ 本物の NotesEditorProvider（mock は vscode だけ）。
 * 絵は正典 canvas-model で読んだ中身を canvas-render の renderStaticSvg で SVG にしたもの（md の DOM には印 data-canvas-pic だけ —
 * 絵は CSS の規則）。テストは絵の SVG（規則の data URL）を開いて中身を確かめる。
 *
 * 直す前に落ちることの確かめ（2026-12-12 に実施）: webview の変更を外した src（HEAD の webview・shared の .js / .css）で
 * test/build-standalone-notes.js を回した html を別の port で配って回すと 5 件とも落ちる（絵のカード・「キャンバスを足す」が無い）
 */
import { test, expect, Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { bootNotes, cleanupTmp, MOD, MAIN_MD, SIDE_MD, mdOf, ledger, rootCanvases, stickyCanvasText, NotesEnv, sleep } from '../utils/caa-harness';

test.afterAll(() => { cleanupTmp(); });
test.use({ viewport: { width: 1400, height: 900 } });

const embed = (page: Page, scope: string, href?: string) =>
    page.locator(scope + ' a.md-canvas-embed' + (href ? '[data-markdown-path="' + href + '"]' : ''));

/** 絵の SVG（data-canvas-pic の印の CSS の規則の data URL を開く） */
async function pictureSvg(page: Page, scope: string, href: string): Promise<string | null> {
    return page.evaluate(({ scope, href }) => {
        const a = document.querySelector(scope + ' a.md-canvas-embed[data-markdown-path="' + href + '"]');
        const pic = a ? a.querySelector('.md-canvas-pic') : null;
        const key = pic ? pic.getAttribute('data-canvas-pic') : null;
        if (!key) { return null; }
        for (const sh of Array.from(document.styleSheets)) {
            let rules: CSSRuleList;
            try { rules = sh.cssRules; } catch (e) { continue; }
            for (const r of Array.from(rules)) {
                const sr = r as CSSStyleRule;
                if (sr.selectorText && sr.selectorText.indexOf('data-canvas-pic="' + key + '"') >= 0) {
                    const m = /url\("data:image\/svg\+xml;base64,([^"]+)"\)/.exec(sr.style.backgroundImage || sr.cssText);
                    if (!m) { return null; }
                    const bin = atob(m[1]);
                    const bytes = new Uint8Array(bin.length);
                    for (let i = 0; i < bin.length; i++) { bytes[i] = bin.charCodeAt(i); }
                    return new TextDecoder().decode(bytes);
                }
            }
        }
        return null;
    }, { scope, href });
}

/** note: md「メモ」（ツリーにある）が `[[ボード]](board1.canvas)` を持つ。board1 は付箋 1 枚（ツリーに無い — md のキャンバス） */
function setupMemoWithBoard(note: string, NFM: any, CM: any): { mdPath: string; canvasPath: string } {
    const fm = new NFM(note);
    fm.loadStructure();
    const mdPath: string = fm.createMarkdownFile('メモ', null, null);
    fs.writeFileSync(mdPath, '# メモ\n\n最初の段落\n\n[[ボード]](board1.canvas)\n\n終わりの段落\n');
    const canvasPath = path.join(note, 'board1.canvas');
    fs.writeFileSync(canvasPath, stickyCanvasText(CM, 'board1', 'ボード', '付箋のことば'));
    return { mdPath, canvasPath };
}

test.describe('CAA-AC-2 md の中のキャンバスの絵', () => {
    test('CAA-AC-2: md を開くと [[題]](x.canvas) は絵のカード（題・開く・止まった絵）になり、md の文字は変わらない。絵の中身は正典 canvas-model の中身から描く', async ({ page }) => {
        let paths: { mdPath: string; canvasPath: string } = { mdPath: '', canvasPath: '' };
        const env = await bootNotes(page, {
            setup: (note, NFM) => { paths = setupMemoWithBoard(note, NFM, require('../../src/shared/canvas-model.js')); },
            open: () => paths.mdPath,
        });
        try {
            await expect(embed(page, MAIN_MD, 'board1.canvas')).toHaveCount(1);
            await expect.poll(async () => { await env.pump(); return embed(page, MAIN_MD, 'board1.canvas').getAttribute('data-canvas-state'); }).toBe('ok');
            const card = embed(page, MAIN_MD, 'board1.canvas');
            await expect(card.locator('.md-canvas-embed-title')).toHaveText('ボード');
            await expect(card).toHaveAttribute('contenteditable', 'false');
            const svg = await pictureSvg(page, MAIN_MD, 'board1.canvas');
            expect(svg, '絵の CSS の規則が無い').toBeTruthy();
            expect(svg!).toContain('付箋のことば');
            // md の文字は今までどおり（絵・開くは文字を持たない飾り）
            expect(await mdOf(page)).toBe(fs.readFileSync(paths.mdPath, 'utf8'));
            // ツリーに出ない（md のキャンバス — D1）
            expect(Object.keys(ledger(env.note).items || {})).not.toContain('board1');
        } finally { env.dispose(); }
    });

    test('CAA-AC-2: Cmd+/ の「キャンバスを足す」= note の直下に新しいキャンバスを作り、カーソルの所に [[題]](<id>.canvas) を入れて絵を出す（ツリーに出ない）。キャンバスを直すと絵が変わる。1 回の undo で md から外れる（ファイルは残る — Add Page と同じ）', async ({ page }) => {
        let mdPath = '';
        const env = await bootNotes(page, {
            setup: (note, NFM) => {
                const fm = new NFM(note); fm.loadStructure();
                mdPath = fm.createMarkdownFile('メモ', null, null);
                fs.writeFileSync(mdPath, '# メモ\n\n段落A\n\n段落B\n');
            },
            open: () => mdPath,
        });
        try {
            const before = rootCanvases(env.note);
            await page.locator(MAIN_MD + ' p', { hasText: '段落A' }).click();
            await page.keyboard.press('End');
            await page.keyboard.press(`${MOD}+/`);
            await expect(page.locator('.command-palette:visible')).toHaveCount(1);
            await expect(page.locator('.command-palette:visible .command-palette-item[data-action="addCanvas"]')).toHaveCount(1);
            await page.keyboard.type('addCanvas');
            await page.keyboard.press('Enter');
            const sent = await env.pump();
            const create = sent.filter((m) => m.type === 'notesMdCreateCanvasAuto');
            expect(create, '「キャンバスを足す」の頼みは 1 回').toHaveLength(1);
            expect(create[0].filePath).toBe(mdPath);
            const added = rootCanvases(env.note).filter((id) => before.indexOf(id) < 0);
            expect(added, 'note の直下に 1 つ').toHaveLength(1);
            const id = added[0];
            const href = id + '.canvas';
            await expect(embed(page, MAIN_MD, href)).toHaveCount(1);
            // 段落A の後ろ（カーソルの所）
            expect(await mdOf(page)).toContain('段落A[[New canvas]](' + href + ')');
            await expect.poll(async () => { await env.pump(); return embed(page, MAIN_MD, href).getAttribute('data-canvas-state'); }).toBe('empty');
            await expect(embed(page, MAIN_MD, href).locator('.md-canvas-pic')).toHaveAttribute('data-canvas-msg', 'Empty canvas');
            expect(Object.keys(ledger(env.note).items || {}), 'ツリーに出ない（md のキャンバス — D1）').not.toContain(id);
            // 保存された md も同じ
            await env.pump();
            expect(fs.readFileSync(mdPath, 'utf8')).toContain('[[New canvas]](' + href + ')');

            // キャンバスを直す（ほかのタブ・外の変更）→ そのキャンバスの絵だけ描き直す
            fs.writeFileSync(path.join(env.note, href), stickyCanvasText(env.CM, id, 'New canvas', '足した付箋'));
            await env.canvasChanged(path.join(env.note, href));
            await expect.poll(async () => { await env.pump(); return embed(page, MAIN_MD, href).getAttribute('data-canvas-state'); }).toBe('ok');
            expect(await pictureSvg(page, MAIN_MD, href)).toContain('足した付箋');

            // 1 回の undo で入れる前へ（キャンバスのファイルは残る — 掃除の候補 D9）
            await page.locator(MAIN_MD).click({ position: { x: 5, y: 5 } });
            await page.keyboard.press(`${MOD}+z`);
            await expect(embed(page, MAIN_MD, href)).toHaveCount(0);
            expect(await mdOf(page)).not.toContain(href);
            expect(fs.existsSync(path.join(env.note, href))).toBe(true);
        } finally { env.dispose(); }
    });

    test('CAA-AC-2: サイドパネルの md でも Cmd+/ の「キャンバスを足す」で入れて絵が出る（サイドパネルの md の note の直下・返事はサイドパネルへ）', async ({ page }) => {
        let outPath = '';
        let pagePath = '';
        const env = await bootNotes(page, {
            setup: (note, NFM) => {
                const fm = new NFM(note); fm.loadStructure();
                outPath = fm.createFile('計画', null, null);
                const od = JSON.parse(fs.readFileSync(outPath, 'utf8'));
                od.nodes = Object.assign(od.nodes || {}, { pg: { id: 'pg', parentId: null, children: [], text: 'ページ', tags: [], isPage: true, pageId: 'page-1', collapsed: false, checked: null, subtext: '', images: [], filePath: null } });
                od.rootIds = ['pg'];
                fs.writeFileSync(outPath, JSON.stringify(od, null, 2));
                fm.openFile(outPath);
                pagePath = fm.getPageFilePath('page-1');
                fs.writeFileSync(pagePath, '# ページ\n\nページの段落\n');
            },
            open: () => outPath,
        });
        try {
            await page.locator('.outliner-node[data-id="pg"] .outliner-page-icon').click();
            await env.pump();
            await expect(page.locator('.side-panel.open')).toBeVisible();
            await expect(page.locator(SIDE_MD)).toContainText('ページの段落');
            const before = rootCanvases(env.note);
            await page.locator(SIDE_MD + ' p', { hasText: 'ページの段落' }).click();
            await page.keyboard.press('End');
            await page.keyboard.press(`${MOD}+/`);
            await expect(page.locator('.command-palette:visible .command-palette-item[data-action="addCanvas"]')).toHaveCount(1);
            await page.keyboard.type('addCanvas');
            await page.keyboard.press('Enter');
            const sent = await env.pump();
            const create = sent.filter((m) => m.type === 'createCanvasAutoForSidePanel');
            expect(create, 'サイドパネルの頼み（宛先 = サイドパネルの md）').toHaveLength(1);
            expect(create[0].sidePanelFilePath).toBe(pagePath);
            const added = rootCanvases(env.note).filter((id) => before.indexOf(id) < 0);
            expect(added).toHaveLength(1);
            const href = added[0] + '.canvas';
            await expect(embed(page, SIDE_MD, href)).toHaveCount(1);
            await expect(embed(page, MAIN_MD, href), 'メインペインには入れない').toHaveCount(0);
            await expect.poll(async () => { await env.pump(); return embed(page, SIDE_MD, href).getAttribute('data-canvas-state'); }).toBe('empty');
            const preview = env.sent.filter((m) => m.type === 'notesCanvasPreview');
            expect(preview.length).toBeGreaterThanOrEqual(1);
            expect(preview[preview.length - 1].fromPath, '絵の材料はサイドパネルの md から解く').toBe(pagePath);
            expect(await mdOf(page, 'side')).toContain('ページの段落[[New canvas]](' + href + ')');
        } finally { env.dispose(); }
    });

    test('CAA-AC-2: 空・読めない・無い・大きすぎるキャンバスは題とカード（空のキャンバス / 開けません）、ふつうのリンク [題](x.canvas) は絵にしない。md の文字は壊さない', async ({ page }) => {
        let mdPath = '';
        const body = '# メモ\n\n[[付箋]](ok.canvas)\n\n[[空]](empty.canvas)\n\n[[壊れた]](bad.canvas)\n\n[[無い]](none.canvas)\n\n[[大きい]](big.canvas)\n\n[ふつうのリンク](ok.canvas)\n';
        const env = await bootNotes(page, {
            setup: (note, NFM) => {
                const CM = require('../../src/shared/canvas-model.js');
                const fm = new NFM(note); fm.loadStructure();
                mdPath = fm.createMarkdownFile('メモ', null, null);
                fs.writeFileSync(mdPath, body);
                fs.writeFileSync(path.join(note, 'ok.canvas'), stickyCanvasText(CM, 'ok', 'OK', 'ある付箋'));
                fs.writeFileSync(path.join(note, 'empty.canvas'), CM.serializeCanvas(CM.createCanvas({ id: 'empty', title: '空' })));
                fs.writeFileSync(path.join(note, 'bad.canvas'), '{ これは JSON ではない');
                fs.writeFileSync(path.join(note, 'big.canvas'), '{"version":1,"id":"big","items":[],"edges":[],"pad":"' + 'x'.repeat(9 * 1024 * 1024) + '"}');
            },
            open: () => mdPath,
        });
        try {
            await expect.poll(async () => { await env.pump(); return page.locator(MAIN_MD + ' a.md-canvas-embed[data-canvas-state="loading"]').count(); }).toBe(0);
            const states = await page.evaluate((sel) => Array.from(document.querySelectorAll(sel + ' a.md-canvas-embed')).map((a) => [
                a.getAttribute('data-markdown-path'), a.getAttribute('data-canvas-state'), (a.querySelector('.md-canvas-embed-title') as HTMLElement).textContent,
                a.querySelector('.md-canvas-pic')!.getAttribute('data-canvas-msg')]), MAIN_MD);
            expect(states).toEqual([
                ['ok.canvas', 'ok', '付箋', ''],
                ['empty.canvas', 'empty', '空', 'Empty canvas'],
                ['bad.canvas', 'unreadable', '壊れた', 'Cannot open'],
                ['none.canvas', 'missing', '無い', 'Cannot open'],
                ['big.canvas', 'too-large', '大きい', 'Too large to show a picture'],
            ]);
            // ふつうのリンク（持たない参照 — D4）はカードにしない（キャンバスのアイコンのリンク）
            await expect(page.locator(MAIN_MD + ' a.link-canvas')).toHaveText('ふつうのリンク');
            expect(await mdOf(page), 'md の文字はそのまま').toBe(body);
        } finally { env.dispose(); }
    });

    // 2026-12-13 の改め（spec D7 — ADRL-0112 と同じ修飾）: 新しいタブは Cmd/Ctrl+Shift+クリック（カード・「開く」）・Cmd/Ctrl 単独のクリックは
    // ふつうに開く（今のタブ）。前のこの test は Cmd/Ctrl+クリック = 新しいタブを確かめていた（修飾を改め、Cmd 単独・「開く」の Shift・ヒントの文を足した）
    test('CAA-AC-2: ダブルクリック・「開く」・Cmd/Ctrl 単独のクリック = 今のタブで開き、戻るで md へ。Cmd/Ctrl+Shift+クリック（カード・「開く」）・中ボタン = 新しいタブ（クリックは選ぶだけ）', async ({ page }) => {
        let paths: { mdPath: string; canvasPath: string } = { mdPath: '', canvasPath: '' };
        const env = await bootNotes(page, {
            setup: (note, NFM) => { paths = setupMemoWithBoard(note, NFM, require('../../src/shared/canvas-model.js')); },
            open: () => paths.mdPath,
        });
        const tabs = () => page.evaluate(() => (window as any).__testApi.tabManager.getTabs().map((t: any) => [t.kind, t.filePath]));
        const active = () => page.evaluate(() => { const tm = (window as any).__testApi.tabManager; const t = tm.getActiveTab(); return [t.kind, t.filePath]; });
        const opens = () => env.sent.filter((m) => m.type === 'notesOpenCanvasAttachment').map((m) => [m.href, m.fromPath, m.newTab]);
        try {
            const card = embed(page, MAIN_MD, 'board1.canvas');
            await expect.poll(async () => { await env.pump(); return card.getAttribute('data-canvas-state'); }).toBe('ok');
            // クリック = 選ぶだけ（開かない）
            await card.locator('.md-canvas-pic').click();
            await env.pump();
            expect(opens()).toEqual([]);
            await expect(card).toHaveClass(/md-canvas-embed--selected/);
            // カードのヒント（title）も新しい修飾（Cmd/Ctrl+Shift+クリック）
            expect(await card.getAttribute('title')).toMatch(/Cmd\/Ctrl\+Shift\+/);

            // Cmd/Ctrl+Shift+クリック = 新しいタブ（md のタブは残る）
            await card.locator('.md-canvas-pic').click({ modifiers: [MOD as 'Meta' | 'Control', 'Shift'] });
            await env.pump();
            expect(opens()).toEqual([['board1.canvas', paths.mdPath, true]]);
            await expect.poll(async () => { await env.pump(); return tabs(); }).toEqual([['md', paths.mdPath], ['canvas', paths.canvasPath]]);
            await expect(page.locator('.canvas-container .canvas-root')).toBeVisible();
            // md のタブへ戻って中ボタン = 新しいタブ
            await page.evaluate(() => { const tm = (window as any).__testApi.tabManager; tm.activateTab(tm.getTabs()[0].id); });
            await env.pump();
            await expect(card).toBeVisible();
            await card.locator('.md-canvas-pic').click({ button: 'middle' });
            await env.pump();
            expect(opens()[1]).toEqual(['board1.canvas', paths.mdPath, true]);
            await expect.poll(async () => { await env.pump(); return (await tabs()).length; }).toBe(3);
            // md のタブへ戻って「開く」を Cmd/Ctrl+Shift+クリック = 新しいタブ
            await page.evaluate(() => { const tm = (window as any).__testApi.tabManager; tm.activateTab(tm.getTabs()[0].id); });
            await env.pump();
            await expect.poll(async () => { await env.pump(); return card.getAttribute('data-canvas-state'); }).toBe('ok');
            await card.hover();
            await card.locator('.md-canvas-embed-open').click({ modifiers: [MOD as 'Meta' | 'Control', 'Shift'] });
            await env.pump();
            expect(opens()[2]).toEqual(['board1.canvas', paths.mdPath, true]);
            await expect.poll(async () => { await env.pump(); return (await tabs()).length; }).toBe(4);

            // 1 つ目のタブ（md）に戻って Cmd/Ctrl 単独のクリック = ふつうに開く（今のタブ — md の <a> の Cmd 単独と同じ）→ 戻るで md
            await page.evaluate(() => { const tm = (window as any).__testApi.tabManager; tm.activateTab(tm.getTabs()[0].id); });
            await env.pump();
            await expect.poll(async () => { await env.pump(); return card.getAttribute('data-canvas-state'); }).toBe('ok');
            await card.locator('.md-canvas-pic').click({ modifiers: [MOD as 'Meta' | 'Control'] });
            await env.pump();
            expect(opens()[3]).toEqual(['board1.canvas', paths.mdPath, false]);
            await expect.poll(async () => { await env.pump(); return active(); }).toEqual(['canvas', paths.canvasPath]);
            expect((await tabs()).length, '今のタブ（タブは増えない）').toBe(4);
            await page.locator('#notesHistoryBack').click();
            await expect.poll(async () => { await env.pump(); return active(); }).toEqual(['md', paths.mdPath]);

            // ダブルクリック = 今のタブで開く → 戻るで md
            await expect.poll(async () => { await env.pump(); return embed(page, MAIN_MD, 'board1.canvas').getAttribute('data-canvas-state'); }).toBe('ok');
            await embed(page, MAIN_MD, 'board1.canvas').locator('.md-canvas-pic').dblclick();
            await env.pump();
            expect(opens()[4]).toEqual(['board1.canvas', paths.mdPath, false]);
            await expect.poll(async () => { await env.pump(); return active(); }).toEqual(['canvas', paths.canvasPath]);
            expect((await tabs()).length, '今のタブ（タブは増えない）').toBe(4);
            await expect(page.locator('#notesHistoryBack')).toBeEnabled();
            await page.locator('#notesHistoryBack').click();
            await expect.poll(async () => { await env.pump(); return active(); }).toEqual(['md', paths.mdPath]);
            await expect(embed(page, MAIN_MD, 'board1.canvas')).toHaveCount(1);

            // 「開く」のボタン = 今のタブ
            await expect.poll(async () => { await env.pump(); return embed(page, MAIN_MD, 'board1.canvas').getAttribute('data-canvas-state'); }).toBe('ok');
            await embed(page, MAIN_MD, 'board1.canvas').hover();
            await embed(page, MAIN_MD, 'board1.canvas').locator('.md-canvas-embed-open').click();
            await env.pump();
            expect(opens()[5]).toEqual(['board1.canvas', paths.mdPath, false]);
            await expect.poll(async () => { await env.pump(); return active(); }).toEqual(['canvas', paths.canvasPath]);
        } finally { env.dispose(); }
    });
});

// ── レビュー（2026-12-12）の直し: カードの選び方（F3）・名前の変更（F5）・右クリックのメニュー（F7） ──
// 直す前に落ちることの確かめ: 直す前の src（/tmp/caa-r-before-repo/src）で test/build-standalone-notes.js を回した html を別の port で配り、
// CAA_SRC=/tmp/caa-r-before-repo/src で回すと 2 件とも落ちる（クリックでカードが範囲になり Enter で消える / メニューに Duplicate が無い）
test.describe('CAA-AC-2 絵のカードの選び方・名前・メニュー（レビュー F3 / F5 / F7）', () => {
    test('CAA-AC-2: 絵のカードをクリックしたあとの Enter・文字・Cmd+/ の「キャンバスを足す」はカードの後ろへ入り、カードは消えない。Backspace・Cmd+X は印のカードだけを外し 1 回の undo で戻る / Cmd+C はカードの [[題]](x.canvas) を写す', async ({ page }) => {
        let paths: { mdPath: string; canvasPath: string } = { mdPath: '', canvasPath: '' };
        const env = await bootNotes(page, {
            setup: (note, NFM) => { paths = setupMemoWithBoard(note, NFM, require('../../src/shared/canvas-model.js')); },
            open: () => paths.mdPath,
        });
        const LINK = '[[ボード]](board1.canvas)';
        try {
            const card = embed(page, MAIN_MD, 'board1.canvas');
            await expect.poll(async () => { await env.pump(); return card.getAttribute('data-canvas-state'); }).toBe('ok');
            const pic = card.locator('.md-canvas-pic');
            // クリック = 印を付けるだけ（選んだ範囲はカードにならない — caret はカードの後ろ）
            await pic.click();
            await expect(card).toHaveClass(/md-canvas-embed--selected/);
            expect(await page.evaluate(() => window.getSelection()!.isCollapsed)).toBe(true);
            // Enter = カードの後ろで改行（カードは消えない）
            await page.keyboard.press('Enter');
            await env.pump();
            expect(await mdOf(page)).toContain(LINK);
            // 文字 = カードの後ろに入る（カードを置き換えない）
            await pic.click();
            await page.keyboard.type('z');
            await env.pump();
            const afterType = await mdOf(page);
            expect(afterType).toContain(LINK);
            expect(afterType).toContain(LINK + 'z');
            // Cmd+/ の「キャンバスを足す」= 新しいカードが入り、元のカードは残る
            const before = rootCanvases(env.note);
            await pic.click();
            await page.keyboard.press(`${MOD}+/`);
            await expect(page.locator('.command-palette:visible')).toHaveCount(1);
            await page.keyboard.type('addCanvas');
            await page.keyboard.press('Enter');
            await env.pump();
            const added = rootCanvases(env.note).filter((id) => before.indexOf(id) < 0);
            expect(added).toHaveLength(1);
            await expect(embed(page, MAIN_MD, added[0] + '.canvas')).toHaveCount(1);
            expect(await mdOf(page)).toContain(LINK);
            // Cmd+C = 印のカードを写す（カードも印も残る）
            await pic.click();
            await page.keyboard.press(`${MOD}+c`);
            await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('board1.canvas');
            await expect(card).toHaveClass(/md-canvas-embed--selected/);
            expect(await mdOf(page)).toContain(LINK);
            // Backspace = 印のカードだけを外す（ほかの文字・カードは残る）→ 1 回の undo で戻る
            await pic.click();
            await page.keyboard.press('Backspace');
            await env.pump();
            let md = await mdOf(page);
            expect(md).not.toContain('board1.canvas');
            expect(md).toContain('最初の段落');
            expect(md).toContain('終わりの段落');
            expect(md).toContain(added[0] + '.canvas');
            await page.keyboard.press(`${MOD}+z`);
            await env.pump();
            expect(await mdOf(page)).toContain(LINK);
            // Cmd+X = 印のカードを切り取る（写して外す）→ 1 回の undo で戻る
            await expect.poll(async () => { await env.pump(); return embed(page, MAIN_MD, 'board1.canvas').getAttribute('data-canvas-state'); }).toBe('ok');
            await embed(page, MAIN_MD, 'board1.canvas').locator('.md-canvas-pic').click();
            await page.evaluate(() => navigator.clipboard.writeText(''));
            await page.keyboard.press(`${MOD}+x`);
            await env.pump();
            md = await mdOf(page);
            expect(md).not.toContain('board1.canvas');
            await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('board1.canvas');
            await page.keyboard.press(`${MOD}+z`);
            await env.pump();
            expect(await mdOf(page)).toContain(LINK);
            expect(fs.existsSync(paths.canvasPath), 'キャンバスのファイルはどの操作でも残る').toBe(true);
        } finally { env.dispose(); }
    });

    test('CAA-AC-2: 絵のカードの右クリック — 名前の変更でキャンバスの題も変わる・Duplicate で新しい id のキャンバスのカードが直下に入る・Copy Path は絶対パス・Reveal in Finder（md のサブページと同じ）', async ({ page }) => {
        let paths: { mdPath: string; canvasPath: string } = { mdPath: '', canvasPath: '' };
        const env = await bootNotes(page, {
            setup: (note, NFM) => { paths = setupMemoWithBoard(note, NFM, require('../../src/shared/canvas-model.js')); },
            open: () => paths.mdPath,
        });
        const copied: string[] = [];
        env.h.vscode.env.clipboard.writeText = async (s: string) => { copied.push(s); };
        const menuItem = (label: string) => page.locator('.editor-context-menu .editor-context-menu-item', { hasText: label });
        const openMenu = async () => {
            await embed(page, MAIN_MD, 'board1.canvas').locator('.md-canvas-embed-title').click({ button: 'right' });
            await expect(page.locator('.editor-context-menu')).toBeVisible();
        };
        try {
            const card = embed(page, MAIN_MD, 'board1.canvas');
            await expect.poll(async () => { await env.pump(); return card.getAttribute('data-canvas-state'); }).toBe('ok');
            // 名前の変更 = md のリンクの文字とキャンバスの題（Add Page のリンクの名前 → page の H1 と同じ）
            await openMenu();
            await menuItem('Rename Link').click();
            const input = page.locator('.rename-link-modal input');
            await expect(input).toBeVisible();
            await input.fill('設計の絵');
            await page.keyboard.press('Enter');
            await env.pump();
            expect(await mdOf(page)).toContain('[[設計の絵]](board1.canvas)');
            await expect.poll(async () => { await env.pump(); return JSON.parse(fs.readFileSync(paths.canvasPath, 'utf8')).title; }).toBe('設計の絵');
            expect(Object.keys(ledger(env.note).items || {}), 'ツリーには出さない').not.toContain('board1');

            // メニューの項目（md のサブページと同じ: Copy Path・Duplicate・Reveal in Finder）
            await openMenu();
            await expect(menuItem('Duplicate')).toHaveCount(1);
            await expect(menuItem('Reveal in Finder')).toHaveCount(1);
            // Copy Path = 絶対パス（相対の href を写さない）
            await menuItem('Copy Path').click();
            await expect.poll(async () => { await env.pump(); return copied; }).toEqual([paths.canvasPath]);
            // Reveal in Finder
            await openMenu();
            await menuItem('Reveal in Finder').click();
            await expect.poll(async () => { await env.pump(); return env.h.opened.filter((o: any) => o.cmd === 'revealFileInOS').map((o: any) => o.args[0].fsPath); }).toEqual([paths.canvasPath]);
            // Duplicate = 新しい id で写したキャンバスのカードが直下に（中身も同じ — Cmd+C → Cmd+V と同じ実体の写し）
            const before = rootCanvases(env.note);
            await openMenu();
            await menuItem('Duplicate').click();
            await env.pump();
            const added = rootCanvases(env.note).filter((id) => before.indexOf(id) < 0);
            expect(added).toHaveLength(1);
            await expect(embed(page, MAIN_MD, added[0] + '.canvas')).toHaveCount(1);
            const md = await mdOf(page);
            expect(md).toContain('[[設計の絵]](board1.canvas)');
            expect(md).toContain('[[設計の絵]](' + added[0] + '.canvas)');
            expect(md.indexOf('board1.canvas')).toBeLessThan(md.indexOf(added[0] + '.canvas'));
            expect(JSON.parse(fs.readFileSync(path.join(env.note, added[0] + '.canvas'), 'utf8')).items.some((it: any) => it.text === '付箋のことば')).toBe(true);
            expect(Object.keys(ledger(env.note).items || {}), '写しもツリーに出さない（md のキャンバス）').not.toContain(added[0]);
        } finally { env.dispose(); }
    });
});

// ── レビュー（2026-12-13）の直し: サイドパネルの md のキャンバスのリンク・In-App のキャンバスのリンクの Cmd/Ctrl+Shift+クリック ──
// 前は、サイドパネルの md の新しいタブ（SidePanelHostBridge.openLinkInTab）が md のパスを付けずに href だけを送り、ヘッダーの「タブで開く」の
// 絶対パスの口（Notes の openLinkInTab → openFileInEditor('board1.canvas')）が別のファイルを開いた。In-App のキャンバスのリンクは notesMdOpenLinkInTab が
// page の形しか解かず、今のタブ（navigate）で開いた。
// 直す前に落ちることの確かめ（2026-12-13）: editor.js の md のリンクのクリックの Cmd/Ctrl+Shift の枝・notesMdOpenLinkInTab の In-App のキャンバスの枝・
// resolveCanvasOpenTarget の In-App の枝を前に戻して（test:build:all で html を作り直して）回すと 2 件とも落ちる
test.describe('CAA-AC-2 サイドパネルの md・In-App のキャンバスのリンクの新しいタブ（レビュー 2026-12-13）', () => {
    /** note「Note」: .out「計画」のページのノード pg（page-1.md）。page の md はふつうのキャンバスのリンク・In-App のキャンバスのリンク・絵のカードを持つ */
    function setupPageWithCanvasLinks(note: string, NFM: any): { outPath: string; pagePath: string; canvasPath: string } {
        const CM = require('../../src/shared/canvas-model.js');
        const fm = new NFM(note); fm.loadStructure();
        const outPath: string = fm.createFile('計画', null, null);
        const od = JSON.parse(fs.readFileSync(outPath, 'utf8'));
        od.nodes = Object.assign(od.nodes || {}, { pg: { id: 'pg', parentId: null, children: [], text: 'ページ', tags: [], isPage: true, pageId: 'page-1', collapsed: false, checked: null, subtext: '', images: [], filePath: null } });
        od.rootIds = ['pg'];
        fs.writeFileSync(outPath, JSON.stringify(od, null, 2));
        fm.openFile(outPath);
        const pagePath: string = fm.getPageFilePath('page-1');
        fs.writeFileSync(pagePath, '# ページ\n\n[ふつうの図](board1.canvas)\n\n[In-App の図](fractal://note/Note/canvas/board1)\n\n[[カードの図]](board1.canvas)\n');
        const canvasPath = path.join(note, 'board1.canvas');
        fs.writeFileSync(canvasPath, stickyCanvasText(CM, 'board1', 'ボード', '付箋のことば'));
        return { outPath, pagePath, canvasPath };
    }

    test('CAA-AC-2: Notes のサイドパネルの md — ふつうのキャンバスのリンク・In-App のキャンバスのリンク・絵のカードの Cmd/Ctrl+Shift+クリック = 新しいタブ（サイドパネルの md から解く — 別のファイルを開かない）。Cmd/Ctrl 単独のクリック = 今のタブ', async ({ page }) => {
        let p = { outPath: '', pagePath: '', canvasPath: '' };
        const env = await bootNotes(page, { setup: (note, NFM) => { p = setupPageWithCanvasLinks(note, NFM); }, open: () => p.outPath });
        const tabs = () => page.evaluate(() => (window as any).__testApi.tabManager.getTabs().map((t: any) => [t.kind, t.filePath]));
        const active = () => page.evaluate(() => { const t = (window as any).__testApi.tabManager.getActiveTab(); return [t.kind, t.filePath]; });
        const backToOutliner = async () => {
            await page.evaluate(() => { const tm = (window as any).__testApi.tabManager; tm.activateTab(tm.getTabs()[0].id); });
            await env.pump();
            if (!(await page.locator('.side-panel.open').isVisible())) {
                await page.locator('.outliner-node[data-id="pg"] .outliner-page-icon').click();
                await env.pump();
            }
            await expect(page.locator(SIDE_MD)).toContainText('ふつうの図');
        };
        const openedElsewhere = () => env.h.opened.filter((o: any) => o.cmd === 'vscode.openWith');
        try {
            await page.locator('.outliner-node[data-id="pg"] .outliner-page-icon').click();
            await env.pump();
            await expect(page.locator('.side-panel.open')).toBeVisible();
            await expect(page.locator(SIDE_MD)).toContainText('ふつうの図');
            const mod = MOD as 'Meta' | 'Control';

            // ふつうのリンク [ふつうの図](board1.canvas) の Cmd/Ctrl+Shift+クリック = 新しいタブ（.out のタブは残る）
            await page.locator(SIDE_MD + ' a.link-canvas', { hasText: 'ふつうの図' }).click({ modifiers: [mod, 'Shift'] });
            await expect.poll(async () => { await env.pump(); return tabs(); }).toEqual([['out', p.outPath], ['canvas', p.canvasPath]]);
            const open1 = env.sent.filter((m) => m.type === 'notesOpenCanvasAttachment');
            expect(open1.map((m) => [m.href, m.fromPath, m.newTab]), 'サイドパネルの md から解く').toEqual([['board1.canvas', p.pagePath, true]]);
            expect(env.sent.filter((m) => m.type === 'openLinkInTab'), 'ヘッダーの「タブで開く」の口へ相対の href を渡さない').toEqual([]);
            expect(openedElsewhere(), '別のファイル（/board1.canvas）を VS Code のエディタで開かない').toEqual([]);
            expect(env.h.notices).toEqual([]);

            // In-App のキャンバスのリンクの Cmd/Ctrl+Shift+クリック = 新しいタブ
            await backToOutliner();
            await page.locator(SIDE_MD + ' a', { hasText: 'In-App の図' }).click({ modifiers: [mod, 'Shift'] });
            await expect.poll(async () => { await env.pump(); return (await tabs()).length; }).toBe(3);
            expect(await active()).toEqual(['canvas', p.canvasPath]);

            // 絵のカードの Cmd/Ctrl+Shift+クリック = 新しいタブ（前から — 同じ口）
            await backToOutliner();
            const card = embed(page, SIDE_MD, 'board1.canvas');
            await expect.poll(async () => { await env.pump(); return card.getAttribute('data-canvas-state'); }).toBe('ok');
            await card.locator('.md-canvas-pic').click({ modifiers: [mod, 'Shift'] });
            await expect.poll(async () => { await env.pump(); return (await tabs()).length; }).toBe(4);
            expect(await active()).toEqual(['canvas', p.canvasPath]);

            // ふつうのリンクの Cmd/Ctrl 単独のクリック = 今のタブ（タブは増えない — 戻るで outliner へ）
            await backToOutliner();
            await page.locator(SIDE_MD + ' a.link-canvas', { hasText: 'ふつうの図' }).click({ modifiers: [mod] });
            await expect.poll(async () => { await env.pump(); return active(); }).toEqual(['canvas', p.canvasPath]);
            expect((await tabs()).length, '今のタブ（タブは増えない）').toBe(4);
            expect(openedElsewhere()).toEqual([]);
            expect(env.h.notices).toEqual([]);
        } finally { env.dispose(); }
    });

    test('CAA-AC-2: メインペインの md の In-App のキャンバスのリンク — Cmd/Ctrl+Shift+クリック = 新しいタブ・クリック = 今のタブ。host の notesMdOpenLinkInTab も In-App のキャンバスのリンクを新しいタブで開く（ほかの note のものは今までどおり navigate）', async ({ page }) => {
        let paths: { mdPath: string; canvasPath: string } = { mdPath: '', canvasPath: '' };
        const env = await bootNotes(page, {
            setup: (note, NFM) => {
                paths = setupMemoWithBoard(note, NFM, require('../../src/shared/canvas-model.js'));
                fs.writeFileSync(paths.mdPath, '# メモ\n\n[In-App の図](fractal://note/Note/canvas/board1)\n');
            },
            open: () => paths.mdPath,
        });
        const tabs = () => page.evaluate(() => (window as any).__testApi.tabManager.getTabs().map((t: any) => [t.kind, t.filePath]));
        const active = () => page.evaluate(() => { const t = (window as any).__testApi.tabManager.getActiveTab(); return [t.kind, t.filePath]; });
        try {
            const link = page.locator(MAIN_MD + ' a', { hasText: 'In-App の図' });
            await expect(link).toHaveCount(1);
            await link.click({ modifiers: [MOD as 'Meta' | 'Control', 'Shift'] });
            await expect.poll(async () => { await env.pump(); return tabs(); }).toEqual([['md', paths.mdPath], ['canvas', paths.canvasPath]]);
            expect(await active()).toEqual(['canvas', paths.canvasPath]);

            // md のタブへ戻ってクリック = 今のタブ（In-App リンクの道 — タブは増えない）
            await page.evaluate(() => { const tm = (window as any).__testApi.tabManager; tm.activateTab(tm.getTabs()[0].id); });
            await env.pump();
            await page.locator(MAIN_MD + ' a', { hasText: 'In-App の図' }).click();
            await expect.poll(async () => { await env.pump(); return active(); }).toEqual(['canvas', paths.canvasPath]);
            expect((await tabs()).length).toBe(2);

            // host の口（notesMdOpenLinkInTab — メインペインの md の Cmd/Ctrl+Shift+クリックが前に通った道）も、この note のキャンバスは新しいタブ
            env.h.out.length = 0;
            await env.h.onMessage({ type: 'notesMdOpenLinkInTab', filePath: paths.mdPath, href: 'fractal://note/Note/canvas/board1' });
            await sleep(30);
            expect(env.h.out.filter((m: any) => m.type === 'openInWebviewTab').map((m: any) => [m.filePath, m.kind])).toEqual([[paths.canvasPath, 'canvas']]);
            expect(env.h.out.filter((m: any) => m.type === 'notesNavigateInAppLink'), '今のタブで開かない').toEqual([]);
            // ほかの note（このテストには無い — navigate の道へ）・無いキャンバスは今までどおり navigate（タブを作らない）
            env.h.out.length = 0;
            const before = env.h.opened.length;
            await env.h.onMessage({ type: 'notesMdOpenLinkInTab', filePath: paths.mdPath, href: 'fractal://note/OtherNote/canvas/board1' });
            await env.h.onMessage({ type: 'notesMdOpenLinkInTab', filePath: paths.mdPath, href: 'fractal://note/Note/canvas/nothere' });
            await sleep(30);
            expect(env.h.out.filter((m: any) => m.type === 'openInWebviewTab')).toEqual([]);
            expect(env.h.opened.slice(before).filter((o: any) => o.cmd === 'fractal.navigateInAppLink').map((o: any) => o.args[0]))
                .toEqual(['fractal://note/OtherNote/canvas/board1', 'fractal://note/Note/canvas/nothere']);
            // webview のキャンバスを開く口（notesOpenCanvasAttachment — md の In-App のキャンバスのリンクの Cmd/Ctrl+Shift+クリックの道）でも、この note に
            // 無いもの・ほかの note のものは In-App リンクの道へ（「キャンバスが見つかりません」にしない — 今までと同じ知らせ）
            const before2 = env.h.opened.length;
            const notices0 = env.h.notices.length;
            await env.h.onMessage({ type: 'notesOpenCanvasAttachment', fromPath: paths.mdPath, href: 'fractal://note/OtherNote/canvas/board1', newTab: true });
            await sleep(30);
            expect(env.h.opened.slice(before2).filter((o: any) => o.cmd === 'fractal.navigateInAppLink').map((o: any) => o.args[0])).toEqual(['fractal://note/OtherNote/canvas/board1']);
            expect(env.h.notices.slice(notices0).filter((n: string) => /canvas was not found/i.test(n))).toEqual([]);
        } finally { env.dispose(); }
    });

    test('CAA-AC-2: VS Code 単体の outliner のサイドパネルの md — 絵のカード・ふつうのキャンバスのリンクの Cmd/Ctrl+Shift+クリック・カードの中ボタンは、サイドパネルの md から解いて canvas のエディタで開く（sidePanelOpenLink → SidePanelManager — ヘッダーの「タブで開く」の絶対パスの口へ相対の href を渡さない）', async ({ page }) => {
        const node = (id: string, text: string, extra: Record<string, unknown> = {}) => Object.assign({ id, parentId: null, children: [], text, tags: [], isPage: false, pageId: null, collapsed: false, checked: null, subtext: '', images: [], filePath: null }, extra);
        await page.goto('/standalone-outliner.html');
        await page.waitForFunction(() => (window as any).__testApi?.ready);
        await page.evaluate((d) => { (window as any).__testApi.initOutliner(d); }, { version: 1, rootIds: ['pg'], nodes: { pg: node('pg', 'Page node', { isPage: true, pageId: 'page-aaa' }) } });
        const spPath = '/x/pages/page-aaa.md';
        await page.evaluate((fp) => {
            (window as any).__hostMessageHandler({ type: 'openSidePanel', markdown: '# Page\n\n[ふつうの図](board1.canvas)\n\n[[カードの図]](board1.canvas)\n', filePath: fp, fileName: 'page-aaa.md', toc: [], documentBaseUri: '' });
        }, spPath);
        await expect(page.locator('.side-panel.open')).toBeVisible();
        const opens = () => page.evaluate(() => (window as any).__testApi.messages
            .filter((m: any) => m.type === 'sidePanelOpenLink' || m.type === 'openLinkInTab' || m.type === 'openLink')
            .map((m: any) => [m.type, m.href, m.sidePanelFilePath || null]));
        await page.evaluate(() => { (window as any).__testApi.messages.length = 0; });
        const mod = MOD as 'Meta' | 'Control';
        await page.locator(SIDE_MD + ' a.link-canvas', { hasText: 'ふつうの図' }).click({ modifiers: [mod, 'Shift'] });
        const card = page.locator(SIDE_MD + ' a.md-canvas-embed[data-markdown-path="board1.canvas"]');
        await expect(card).toHaveCount(1);
        await card.click({ modifiers: [mod, 'Shift'] });
        await card.click({ button: 'middle' });
        await expect.poll(opens).toEqual([
            ['sidePanelOpenLink', 'board1.canvas', spPath],
            ['sidePanelOpenLink', 'board1.canvas', spPath],
            ['sidePanelOpenLink', 'board1.canvas', spPath],
        ]);

        // host（SidePanelManager.handleOpenLink — VS Code 単体の outliner / md エディタの sidePanelOpenLink の受け口）: サイドパネルの md から解いて
        // canvas のエディタ（fractal.canvas）の VS Code のタブで開く
        const dir = fs.realpathSync(fs.mkdtempSync(path.join(require('os').tmpdir(), 'caa-sp-standalone-')));
        try {
            fs.mkdirSync(path.join(dir, 'pages'));
            fs.writeFileSync(path.join(dir, 'pages', 'board1.canvas'), stickyCanvasText(require('../../src/shared/canvas-model.js'), 'board1', 'ボード', 'x'));
            const commands: unknown[][] = [];
            const vscodeMock = {
                Uri: {
                    file: (p: string) => ({ fsPath: p, path: p }),
                    parse: (s: string) => ({ toString: () => s }),
                    joinPath: (base: any, ...parts: string[]) => ({ fsPath: path.join(base.fsPath || '', ...parts) }),
                },
                env: { openExternal: async () => true },
                commands: { executeCommand: async (...a: unknown[]) => { commands.push(a); } },
                workspace: {
                    fs: { readFile: async () => Buffer.from('') },
                    getConfiguration: () => ({ get: (_k: string, d: unknown) => d }),
                    createFileSystemWatcher: () => ({ onDidChange: () => ({ dispose() { /* noop */ } }), onDidCreate: () => ({ dispose() { /* noop */ } }), onDidDelete: () => ({ dispose() { /* noop */ } }), dispose() { /* noop */ } }),
                },
                window: { showErrorMessage: () => undefined, showWarningMessage: () => undefined },
                RelativePattern: class { /* stub */ },
            };
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const Module = require('module');
            const origLoad = Module._load;
            Module._load = function (request: string, ...rest: unknown[]) { return request === 'vscode' ? vscodeMock : origLoad.call(this, request, ...rest); };
            let SidePanelManager: any;
            try {
                const modPath = require.resolve('../../src/shared/sidePanelManager');
                delete require.cache[modPath];
                SidePanelManager = require('../../src/shared/sidePanelManager').SidePanelManager;
            } finally { Module._load = origLoad; }
            const mgr = new SidePanelManager({ postMessage: () => undefined, asWebviewUri: (u: any) => ({ toString: () => String(u.fsPath) }) }, {});
            await mgr.handleOpenLink('board1.canvas', path.join(dir, 'pages', 'page-aaa.md'));
            expect(commands).toEqual([['vscode.openWith', expect.objectContaining({ fsPath: path.join(dir, 'pages', 'board1.canvas') }), 'fractal.canvas']]);
        } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    });
});
