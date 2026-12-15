/**
 * md の見出しの書式の往復（2026-12-15 — 見出しが保存で文字だけになっていた不具合）。
 *
 * 原因: md エディタの書き出し（editor.js mdProcessNode）が h1〜h6 だけ textContent で書いていた。表示（parseInline）は
 * 太字・リンク・コードにするので、見出しに書式のある md を開いてどこかを 1 文字でも書き換えると、保存（htmlToMarkdown =
 * 文書全体）で全部の見出しから書式と見出しの行の画像が消えていた。
 * 直し: 見出しも段落と同じインラインの書き出し（mdGetInlineMarkdown）。見出しの「文字」を使う所（H1 → ツリー・page の題、
 * 目次、アウトライン、アンカー、MCP の見出し）は、md から正典 MarkdownLinkParser.headingText（host は md-h1-utils.headingTextOf）
 * で印を外した文字を読む（文字は書式を保存しなかった頃と同じ）。
 *
 * TC-HIR-01  h1〜h6: 太字・斜体・取り消し線・コード・リンク・文字色・画像（+ subpage / 📎）の往復が元と同じ
 * TC-HIR-02  見出しの書き出し = 同じ中身の段落の書き出し（`**x**` を文字として打った見出しも段落と同じ — エスケープしない）
 * TC-HIR-03  本文の段落を打って書き換える → host へ送る中身（保存の口 syncContent）で見出しの書式が残る
 * TC-HIR-04  見出しの行に画像を入れる（落とした・貼った画像が host から入る道）→ 保存の口に残る
 * TC-HIR-05  サイドパネルの md（page の md）を打って書き換える → saveSidePanelFile の中身で書式が残る / node の題は変わらない
 * TC-HIR-06  Notes の md（メインペイン）を打って書き換える → notesSaveCurrentMd の中身で書式が残る
 * TC-HIR-07  見出しの文字を全部選んでコピー（mdProcessNode を通らない道）→ text/x-any-md に書式が残る
 * TC-HIR-08  正典 headingText = md エディタの見出しの textContent.trim()（parseInline と突き合わせる番人）
 * TC-HIR-09  host の見出しの文字（extractFirstH1 / parseAtxHeadingText / extractToc / mdExcerpt / resolveSubpageTitle）が、
 *            書式ありの md と前の書き出し（文字だけ）の md で同じ
 * TC-HIR-10  ツリーの題の同期（syncTitleFromH1 / setFirstH1）: 書式ありの H1 で題を変えない・題に印を混ぜない・書式を消さない
 * TC-HIR-11  page node ↔ H1（outliner のサイドパネル）: 本文の書き換えで node は変わらない / H1 の文字の変更は印の無い文字で入る /
 *            node の書式（**）は H1 の外からの更新で消えない
 * TC-HIR-12  目次（サイドパネルの TOC）・アウトラインの文字が書式ありの md と前の md で同じ / アウトライン・単語数が往復の前後で同じ /
 *            目次のアンカー（scrollToAnchor）で書式ありの見出しへ飛ぶ / アウトラインは見出しの文字を文字として出す
 * TC-HIR-13  MCP（plugin/server/server.mjs）: fractal_get の h1・headings が前の md と同じ文字 / 見出しは文字でも本文の行どおりでも引ける
 * TC-HIR-14  外から md が書き換わったとき（基準つきの 3-way の取り込み）、書き換えていない画面が書式の消えた見出しを保存しない
 */
import { test, expect, Page } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { extractFirstH1, parseAtxHeadingText, setFirstH1, titleMatchesHeadingText } from '../../src/shared/md-h1-utils';
import { extractToc } from '../../src/shared/toc-utils';
import { mdExcerpt } from '../../src/shared/notes-canvas-host';
import { resolveSubpageTitle } from '../../src/shared/md-subpage-utils';
import { NotesFileManager } from '../../src/shared/notes-file-manager';
import { McpTestClient, MCP_SERVER } from '../utils/mcp-client';

// 見出しに入る書式を全部（太字・斜体・取り消し線・コード・リンク・文字色・画像）
const INLINE_ALL = '**太字** *斜体* ~~取り消し~~ `code` [リンク](https://example.com) <span style="color:#ef4444">赤い字</span> ![図](images/pic.png)';
// md 独自のリンク（subpage / 📎 添付）
const INLINE_LINKS = '[[サブ]](sub.md) と [📎 資料.pdf](files/資料.pdf)';

// 書式のある見出しの md と、前の書き出し（見出しは textContent.trim() だけ）が同じ md から作っていた md
const MD_FMT = [
    '# **太字** と [リンク](https://example.com) と `code`',
    '',
    '本文の段落',
    '',
    '## *斜体* と ~~取り消し~~ と <span style="color:#ef4444">赤い字</span> ![図](images/pic.png)',
    '',
    '### ' + INLINE_LINKS,
    '',
    '終わり',
    '',
].join('\n');
const MD_OLD = [
    '# 太字 と リンク と code',
    '',
    '本文の段落',
    '',
    '## 斜体 と 取り消し と 赤い字',
    '',
    '### サブ と 資料.pdf',
    '',
    '終わり',
    '',
].join('\n');
const HEADING_TEXTS = ['太字 と リンク と code', '斜体 と 取り消し と 赤い字', 'サブ と 資料.pdf'];

// サイドパネルで開く page md（basename = pageId — page node との同期の逆引き）。試験のサーバーには取りに行かない
const SP_FP = '/note1/pP.md';
const SP_EDITOR = '.side-panel-iframe-container .editor';

async function openEditor(page: Page) {
    await page.goto('/standalone-editor.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
}

/** 本文の段落（文字が一致する p）の末尾に caret を置いて、キーボードで打つ（ユーザーの書き換えと同じ input の道） */
async function typeAtEndOfParagraph(page: Page, editorSel: string, paragraphText: string, typed: string) {
    await page.evaluate(({ sel, text }) => {
        const ed = document.querySelector(sel) as HTMLElement;
        const p = Array.from(ed.querySelectorAll('p')).find((x) => (x.textContent || '') === text);
        if (!p) { throw new Error('paragraph not found: ' + text); }
        ed.focus();
        const r = document.createRange();
        r.selectNodeContents(p);
        r.collapse(false);
        const s = window.getSelection()!;
        s.removeAllRanges();
        s.addRange(r);
    }, { sel: editorSel, text: paragraphText });
    await page.keyboard.type(typed);
}

/** __testApi.messages の中で、type が一致し content に needle を含む最後のもの */
async function waitSaved(page: Page, type: string, needle: string): Promise<string> {
    const handle = await page.waitForFunction(({ type, needle }) => {
        const ms = ((window as any).__testApi.messages || []).filter((m: any) => m.type === type && String(m.content || '').indexOf(needle) >= 0);
        return ms.length ? ms[ms.length - 1].content : null;
    }, { type, needle }, { timeout: 5000 });
    return (await handle.jsonValue()) as string;
}

// ═══════════════════════════════════════════════════════════════════════════
// 書き出し（standalone-editor = VS Code の md・デスクトップ版の md と同じ editor.js）
// ═══════════════════════════════════════════════════════════════════════════

test.describe('見出しの書式の往復（書き出し）', () => {
    test.beforeEach(async ({ page }) => { await openEditor(page); });

    test('TC-HIR-01 h1〜h6 で太字・斜体・取り消し線・コード・リンク・文字色・画像の往復が元と同じ', async ({ page }) => {
        for (let level = 1; level <= 6; level++) {
            for (const inline of [INLINE_ALL, INLINE_LINKS]) {
                const md = '#'.repeat(level) + ' ' + inline + '\n\n本文\n';
                const r = await page.evaluate((m) => {
                    const api = (window as any).__testApi;
                    api.setMarkdown(m);
                    const h = document.querySelector('#editor h1, #editor h2, #editor h3, #editor h4, #editor h5, #editor h6')!;
                    return {
                        out: api.getMarkdown(),
                        tag: h.tagName,
                        // 画面は書式つき（往復の前に表示が書式を持つことも確かめる）
                        tags: Array.from(h.querySelectorAll('strong, em, del, code, a, span[style], img')).map((e) => e.tagName.toLowerCase()),
                    };
                }, md);
                expect(r.tag, md).toBe('H' + level);
                expect(r.out, `往復で見出しの書式が残る: ${md}`).toBe(md);
                if (inline === INLINE_ALL) {
                    expect(r.tags).toEqual(['strong', 'em', 'del', 'code', 'a', 'span', 'img']);
                }
            }
        }
        // 1 つの文書に書式のある見出しが並んでも全部残る（保存は文書全体）
        const doc = await page.evaluate((m) => { const api = (window as any).__testApi; api.setMarkdown(m); return api.getMarkdown(); }, MD_FMT);
        expect(doc).toBe(MD_FMT);
    });

    test('TC-HIR-02 見出しの書き出しは同じ中身の段落と同じ（**x** を文字として打った見出しもエスケープしない）', async ({ page }) => {
        const r = await page.evaluate(() => {
            const api = (window as any).__testApi;
            const inner = '<strong>太字</strong> と <em>斜体</em> と <del>消し</del> と <code>a`b</code> と <span style="color:#3b82f6">青</span> と **文字の印** と a_b_c';
            const ed = document.getElementById('editor')!;
            const out: { h: string; p: string }[] = [];
            for (let lv = 1; lv <= 6; lv++) {
                ed.innerHTML = '<h' + lv + '>' + inner + '</h' + lv + '><p>' + inner + '</p>';
                const lines = api.getMarkdown().split('\n');
                out.push({ h: lines[0], p: lines[1] });
            }
            return out;
        });
        r.forEach((x, i) => {
            expect(x.h, `h${i + 1} の行 = '#' × ${i + 1} + 段落の行`).toBe('#'.repeat(i + 1) + ' ' + x.p);
        });
        // 段落の行は今の段落の書き方（文字の ** はそのまま・エスケープしない）
        // ` を含むコード（a`b）は `` で囲む（2026-12-16 に ``` から変えた — ``` は行の頭ではコードブロックの印で、段落の頭のコードが
        // 開き直すとコードブロックになっていた。中の ` の列と長さの違う、いちばん短い列で囲む — md-inline-roundtrip TC-MIR-15）
        expect(r[0].p).toBe('**太字** と *斜体* と ~~消し~~ と `` a`b `` と <span style="color:#3b82f6">青</span> と **文字の印** と a_b_c');
    });

    test('TC-HIR-03 本文の段落を書き換えると、保存の口（syncContent）へ送る中身で見出しの書式が残る', async ({ page }) => {
        await page.evaluate((m) => (window as any).__testApi.setMarkdown(m), MD_FMT);
        await typeAtEndOfParagraph(page, '#editor', '本文の段落', 'を書き換え');
        const saved = await waitSaved(page, 'edit', 'を書き換え');
        expect(saved).toBe(MD_FMT.replace('本文の段落', '本文の段落を書き換え'));
    });

    test('TC-HIR-04 見出しの行に画像を入れて保存しても残る（host が入れる画像 = 落とした・貼った画像の道）', async ({ page }) => {
        await page.evaluate(() => {
            (window as any).__testApi.setMarkdown('# **図の**見出し\n\n本文\n');
            const ed = document.getElementById('editor')!;
            const h1 = ed.querySelector('h1')!;
            ed.focus();
            const r = document.createRange();
            r.selectNodeContents(h1);
            r.collapse(false);
            const s = window.getSelection()!;
            s.removeAllRanges();
            s.addRange(r);
            (window as any).__hostMessageHandler({ type: 'insertImageHtml', markdownPath: 'images/drop.png', displayUri: 'images/drop.png' });
        });
        expect(await page.evaluate(() => !!document.querySelector('#editor h1 img'))).toBe(true);
        const saved = await waitSaved(page, 'edit', 'images/drop.png');
        expect(saved).toBe('# **図の**見出し![images/drop.png](images/drop.png)\n\n本文\n');
        expect(await page.evaluate(() => (window as any).__testApi.getMarkdown())).toBe(saved);
    });

    test('TC-HIR-07 見出しの文字を全部選んでコピー → text/x-any-md・text/plain に書式が残る（コピーの道）', async ({ page }) => {
        const inline = '**太字** *斜体* ~~取り消し~~ `code` <span style="color:#ef4444">赤い字</span>';
        for (let level = 1; level <= 6; level++) {
            const r = await page.evaluate(({ inline, level }) => {
                (window as any).__testApi.setMarkdown('#'.repeat(level) + ' ' + inline + '\n\n本文\n');
                const h = document.querySelector('#editor h' + level)!;
                // ブロックの中の文字の先頭〜末尾（見出しの要素は選ばない = mdProcessNode を通らない道）
                const walker = document.createTreeWalker(h, NodeFilter.SHOW_TEXT);
                const first = walker.nextNode() as Text;
                let last: Text = first;
                let n: Node | null;
                while ((n = walker.nextNode())) { last = n as Text; }
                const range = document.createRange();
                range.setStart(first, 0);
                range.setEnd(last, last.length);
                const sel = window.getSelection()!;
                sel.removeAllRanges();
                sel.addRange(range);
                const dt = new DataTransfer();
                document.getElementById('editor')!.dispatchEvent(new ClipboardEvent('copy', { clipboardData: dt, bubbles: true, cancelable: true }));
                return { md: dt.getData('text/x-any-md'), plain: dt.getData('text/plain') };
            }, { inline, level });
            expect(r.md).toBe('#'.repeat(level) + ' ' + inline);
            expect(r.plain).toBe(r.md);
        }
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// 正典 headingText（見出しの文字）= md エディタの見出しの textContent.trim()
// ═══════════════════════════════════════════════════════════════════════════

test('TC-HIR-08 正典 headingText は md エディタの見出しの textContent.trim() と同じ（parseInline との番人）', async ({ page }) => {
    await openEditor(page);
    // parseInline の既知の不具合だったもの（リンクの文字の中の code が CODE0 になる・code / リンクの文字の $& などが置換パターンになる）は
    // 2026-12-16 に直し、md-inline-roundtrip.spec.ts TC-MIR-08 が同じ突き合わせをする
    const corpus = [
        INLINE_ALL,
        INLINE_LINKS,
        '**太字** と [リンク](https://example.com) と `code`',
        '*斜体* と _斜体2_ と ***太斜*** と ___太斜2___ と __太2__',
        '~~取り消し~~ と <span style="color:#3b82f6">青</span> と <span style="color:#22c55e">**印のまま**</span>',
        '**<span style="color:#22c55e">緑の太字</span>** と [<span style="color:#ef4444">色のリンク</span>](u)',
        '![図](images/pic.png) 図の後ろ と ![](x.png)',
        '[[サブ]](sub page.md) と [📎 資料.pdf](files/資料.pdf) と [📎](files/x.pdf) と [](empty)',
        '[[ボード]](board1.canvas) と [キャンバス](b2.canvas)',
        'a * b * c と a*b*c と snake_case_name と _x_y_ と 2*3',
        'C# と F# と `` a`b `` と ``` x ``` と `未閉じ',
        '<br> と a<br>b と <BR> と &amp; と &lt;tag&gt; と <b>生の HTML</b>',
        '<span style="color:red">名前の色</span> と <span style="color:#ef4444;background:red">複合</span>',
        '[リンク **太字**](u) と **[太字のリンク](u)**',
        '`<span style="color:#ef4444">code の中の span</span>`',
        '  前後の空白  ',
        '全角　空白　と NBSP ',
        '_a_<br>_b_ と **a**_b_ と _a_&_b_',
        '**未閉じ と *未閉じ と ~~未閉じ と [未閉じ](',
        '[a](b(c)d) と [a](<x y>) と [[a](u)] と ![[a]](u)',
        '😀 と 漢字 と 한글 と Ελληνικά',
    ];
    const rows = await page.evaluate((list) => {
        const api = (window as any).__testApi;
        const P = (window as any).MarkdownLinkParser;
        return list.map((inline: string) => {
            api.setMarkdown('# ' + inline + '\n');
            const h1 = document.querySelector('#editor h1');
            return { inline, dom: h1 ? (h1.textContent || '').trim() : null, canon: P.headingText(inline) };
        });
    }, corpus);
    for (const r of rows) {
        expect(r.canon, `headingText(${JSON.stringify(r.inline)})`).toBe(r.dom);
    }
    // host（Node の require）でも同じ文字（webview と同じ関数）
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const parser = require('../../src/shared/markdown-link-parser.js');
    for (const r of rows) {
        expect(parser.headingText(r.inline), `host headingText(${JSON.stringify(r.inline)})`).toBe(r.dom);
    }
});

// ═══════════════════════════════════════════════════════════════════════════
// サイドパネルの md（page の md）/ Notes の md
// ═══════════════════════════════════════════════════════════════════════════

test.describe('サイドパネル・Notes の md も同じ editor.js で書式が残る', () => {
    test('TC-HIR-05 サイドパネルの md を書き換えると saveSidePanelFile の中身で見出しの書式が残り、node の題は変わらない', async ({ page }) => {
        await page.goto('/standalone-outliner.html');
        await page.waitForFunction(() => (window as any).__testApi?.ready);
        await page.evaluate(() => {
            (window as any).__testApi.initOutliner({
                version: 1, rootIds: ['nP'],
                nodes: { nP: { id: 'nP', parentId: null, children: [], text: '太字 と リンク と code', tags: [], isPage: true, pageId: 'pP' } },
            });
        });
        await page.evaluate(({ md, fp, doc }) => {
            (window as any).__hostMessageHandler({ type: 'openSidePanel', markdown: md, filePath: fp, fileName: 'pP.md', toc: [], documentBaseUri: doc });
        }, { md: MD_FMT, fp: SP_FP, doc: '' });
        await page.waitForSelector(`${SP_EDITOR} h1`);
        await typeAtEndOfParagraph(page, SP_EDITOR, '本文の段落', 'を書き換え');
        const saved = await waitSaved(page, 'saveSidePanelFile', 'を書き換え');
        expect(saved).toBe(MD_FMT.replace('本文の段落', '本文の段落を書き換え'));
        // 題（node の文字）は H1 の文字のまま — 書式の印は入らない
        expect(await page.evaluate(() => (window as any).__testApi.getModel().getNode('nP').text)).toBe('太字 と リンク と code');
    });

    const NOTES_MAIN = '.markdown-container .editor';
    async function openNotesMd(page: Page, md: string) {
        await page.goto('/standalone-notes.html');
        await page.waitForFunction(() => (window as any).__testApi?.ready);
        await page.evaluate(() => {
            const files = [{ filePath: '/n/doc.md', title: '太字 と リンク と code', id: 'doc', kind: 'md' }];
            const structure = { version: 1, rootIds: ['doc'], items: { doc: { type: 'file', id: 'doc', title: '太字 と リンク と code', ext: 'md', filePath: '/n/doc.md' } } };
            (window as any).__testApi.initNotesPanel(files, '/n/doc.md', structure);
        });
        await page.evaluate((m) => {
            (window as any).__hostMessageHandler({ type: 'updateData', kind: 'md', markdown: m, filePath: '/n/doc.md', documentBaseUri: '' });
        }, md);
        await page.waitForSelector(`${NOTES_MAIN} h1 strong`);
    }

    test('TC-HIR-06 Notes の md（メインペイン）を書き換えると notesSaveCurrentMd の中身で見出しの書式が残る', async ({ page }) => {
        await openNotesMd(page, MD_FMT);
        await typeAtEndOfParagraph(page, NOTES_MAIN, '本文の段落', 'を書き換え');
        const saved = await waitSaved(page, 'notesSaveCurrentMd', 'を書き換え');
        expect(saved).toBe(MD_FMT.replace('本文の段落', '本文の段落を書き換え'));
    });

    test('TC-HIR-14 外から md が書き換わったとき（基準つきの 3-way の取り込み）、書き換えていない画面が書式の消えた見出しを保存しない', async ({ page }) => {
        // 前は画面の md（htmlToMarkdown）が見出しの書式を落とすので「画面で見出しを書き換えた」とみなされ、
        // 外の変更と合成して書式の消えた見出しを保存していた（MCP・AI が md を書き換えたとき）
        await openNotesMd(page, MD_FMT);
        await page.evaluate(() => { (window as any).__testApi.messages.length = 0; });
        const ext = MD_FMT.replace('終わり', '終わり（外から）');
        await page.evaluate(({ md, base }) => {
            (window as any).__hostMessageHandler({
                type: 'updateData', kind: 'md', markdown: md, filePath: '/n/doc.md', documentBaseUri: '',
                externalUpdate: true, externalBase: base,
            });
        }, { md: ext, base: MD_FMT });
        await page.waitForFunction((sel) => ((document.querySelector(sel) as HTMLElement).innerText || '').indexOf('終わり（外から）') >= 0, NOTES_MAIN);
        await page.waitForTimeout(600); // 保存の debounce（300ms）より長く待つ
        const r = await page.evaluate((sel) => {
            const ed = document.querySelector(sel);
            const inst = (window as any).EditorInstance.instances.find((i: any) => i.container.querySelector('.editor') === ed);
            return {
                shown: inst._getMarkdown(),
                saves: (window as any).__testApi.messages.filter((m: any) => m.type === 'notesSaveCurrentMd').map((m: any) => m.content),
            };
        }, NOTES_MAIN);
        expect(r.shown, '画面は外の内容（書式つきの見出し）').toBe(ext);
        for (const s of r.saves) { expect(s, '保存するなら外の内容と同じ（書式の消えた見出しを書かない）').toBe(ext); }
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// 見出しの「文字」を使う所は文字のまま（書式の印を混ぜない・前の書き出しと同じ値）
// ═══════════════════════════════════════════════════════════════════════════

test.describe('見出しの文字を使う所は文字のまま（host）', () => {
    test('TC-HIR-09 extractFirstH1 / parseAtxHeadingText / extractToc / mdExcerpt / resolveSubpageTitle が書式ありの md と前の md で同じ', async ({ page }) => {
        // 前の md（MD_OLD）が前の書き出しどおりか: 画面の見出しの textContent.trim() = MD_OLD の見出しの文字
        await openEditor(page);
        const domTexts = await page.evaluate((m) => {
            (window as any).__testApi.setMarkdown(m);
            return Array.from(document.querySelectorAll('#editor h1, #editor h2, #editor h3')).map((h) => (h.textContent || '').trim());
        }, MD_FMT);
        expect(domTexts).toEqual(HEADING_TEXTS);

        expect(extractFirstH1(MD_FMT)).toBe('太字 と リンク と code');
        expect(extractFirstH1(MD_FMT)).toBe(extractFirstH1(MD_OLD));
        const headLines = (md: string) => md.split('\n').filter((l) => /^#{1,6} /.test(l)).map((l) => parseAtxHeadingText(l));
        expect(headLines(MD_FMT)).toEqual(HEADING_TEXTS);
        expect(headLines(MD_FMT)).toEqual(headLines(MD_OLD));
        expect(extractToc(MD_FMT)).toEqual(extractToc(MD_OLD));
        expect(extractToc(MD_FMT).map((t) => t.text)).toEqual(HEADING_TEXTS);
        expect(extractToc(MD_FMT).map((t) => t.anchor)).toEqual(['太字-と-リンク-と-code', '斜体-と-取り消し-と-赤い字', 'サブ-と-資料pdf']);
        expect(mdExcerpt(MD_FMT)).toBe(mdExcerpt(MD_OLD));
        expect(resolveSubpageTitle(MD_FMT, 'x.md')).toBe(resolveSubpageTitle(MD_OLD, 'x.md'));
        expect(resolveSubpageTitle(MD_FMT, 'x.md')).toBe('太字 と リンク と code');
        // 印の無い題・C#（閉じ # の規則）は今までどおり
        expect(extractFirstH1('# C# と **F#**')).toBe('C# と F#');
        expect(extractFirstH1('# Title #')).toBe('Title');
    });

    test('TC-HIR-10 ツリーの題の同期: 書式ありの H1 で題を変えない・変わるときは印の無い文字・setFirstH1 は書式を消さない', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hir-tree-'));
        try {
            fs.writeFileSync(path.join(dir, 'outline.note'), JSON.stringify({
                version: 1, rootIds: ['doc'],
                items: { doc: { type: 'file', id: 'doc', title: '太字 と リンク と code', ext: 'md' } },
            }));
            const mdPath = path.join(dir, 'doc.md');
            fs.writeFileSync(mdPath, MD_FMT);
            const fm = new NotesFileManager(dir);
            fm.getStructure();
            const title = () => (fm.getStructure().items.doc as { title: string }).title;
            // 書式ありの md を保存しても題は変わらない（前の書き出しの md と同じ）
            expect(fm.syncTitleFromH1(mdPath, MD_FMT)).toBe(false);
            expect(fm.syncTitleFromH1(mdPath, MD_OLD)).toBe(false);
            expect(title()).toBe('太字 と リンク と code');
            // H1 の書式だけを変えても題は変わらない
            expect(fm.syncTitleFromH1(mdPath, MD_FMT.replace('**太字**', '*太字*'))).toBe(false);
            // H1 の文字を変えると、題は印の無い文字
            expect(fm.syncTitleFromH1(mdPath, MD_FMT.replace('`code`', '`code` 改'))).toBe(true);
            expect(title()).toBe('太字 と リンク と code 改');
            // 題 → H1: 文字が同じなら書式を消さない / 違えば題で置き換える
            expect(setFirstH1(MD_FMT, '太字 と リンク と code')).toBe(MD_FMT);
            expect(setFirstH1(MD_FMT, '新しい題')).toBe(MD_FMT.replace(/^# .*$/m, '# 新しい題'));
            // rename で印の字を打った題（`a*b*c` → `# a*b*c`）は、保存の同期で書き換えない
            fm.renameTitle(mdPath, 'a*b*c');
            expect(fs.readFileSync(mdPath, 'utf8').split('\n')[0]).toBe('# a*b*c');
            expect(fm.syncTitleFromH1(mdPath, fs.readFileSync(mdPath, 'utf8'))).toBe(false);
            expect(title()).toBe('a*b*c');
            expect(titleMatchesHeadingText('**重要** 会議', '重要 会議')).toBe(true);
            expect(titleMatchesHeadingText('重要 会議', '重要 会議')).toBe(true);
            expect(titleMatchesHeadingText('重要 会議2', '重要 会議')).toBe(false);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});

test.describe('見出しの文字を使う所は文字のまま（webview）', () => {
    async function openOutlinerWithPage(page: Page, nodeText: string, md: string) {
        await page.goto('/standalone-outliner.html');
        await page.waitForFunction(() => (window as any).__testApi?.ready);
        await page.evaluate((text) => {
            (window as any).__testApi.initOutliner({
                version: 1, rootIds: ['nP'],
                nodes: { nP: { id: 'nP', parentId: null, children: [], text, tags: [], isPage: true, pageId: 'pP' } },
            });
        }, nodeText);
        await page.evaluate(({ md, fp, doc }) => {
            (window as any).__hostMessageHandler({ type: 'openSidePanel', markdown: md, filePath: fp, fileName: 'pP.md', toc: [], documentBaseUri: doc });
        }, { md, fp: SP_FP, doc: '' });
        await page.waitForSelector(`${SP_EDITOR} h1`);
    }
    const nodeText = (page: Page) => page.evaluate(() => (window as any).__testApi.getModel().getNode('nP').text as string);
    /** host が page md を書き換えたとき（外からの更新）と同じ道 */
    const externalUpdate = (page: Page, md: string) => page.evaluate(({ md, fp }) => {
        (window as any).__hostMessageHandler({ type: 'sidePanelMessage', data: { type: 'update', content: md, filePath: fp } });
    }, { md, fp: SP_FP });

    test('TC-HIR-11 page node ↔ H1: 本文の書き換えで node は変わらない / H1 の文字の変更は印の無い文字 / node の ** は外からの更新で消えない', async ({ page }) => {
        await openOutlinerWithPage(page, '太字 と リンク と code', MD_FMT);
        await page.evaluate((m) => (window as any).__testApi.editSidePanelMarkdown(m), MD_FMT.replace('本文の段落', '本文の段落 2'));
        expect(await nodeText(page), '本文だけの書き換え').toBe('太字 と リンク と code');
        await page.evaluate((m) => (window as any).__testApi.editSidePanelMarkdown(m), MD_FMT.replace('`code`', '`code` 改'));
        expect(await nodeText(page), 'H1 の文字の変更 → 印の無い文字').toBe('太字 と リンク と code 改');

        // node の文字の書式（outliner の **）: H1 に書いた形のまま外から更新されても node の ** は消えない
        await openOutlinerWithPage(page, '**重要** 会議', '# **重要** 会議\n\n本文\n');
        await externalUpdate(page, '# **重要** 会議\n\n本文 2\n');
        expect(await nodeText(page)).toBe('**重要** 会議');
        await page.evaluate(() => (window as any).__testApi.getModel().updateText('nP', '**重要** 会議2'));
        await externalUpdate(page, '# **重要** 会議2\n\n本文 2\n'); // node → H1 の同期で host が書いた md
        expect(await nodeText(page), 'node の書式は消えない').toBe('**重要** 会議2');
    });

    test('TC-HIR-12 目次・アウトラインの文字は前の md と同じ・アウトラインと単語数は往復で変わらない・アンカーで飛べる', async ({ page }) => {
        // サイドパネルの目次（webview の updateSidePanelTocFromMarkdown）= host の extractToc
        // （VS Code の md 単体の editor.js のサイドパネルはハーネスに DOM が無い — 同じ正典 headingText の 1 行）
        await openOutlinerWithPage(page, '太字 と リンク と code', MD_FMT);
        const toc = async (md: string) => {
            await externalUpdate(page, md);
            return page.evaluate(() => Array.from(document.querySelectorAll('.side-panel-toc-item')).map((a) => ({
                text: a.textContent, anchor: (a as HTMLElement).dataset.anchor, level: Number((a as HTMLElement).dataset.level),
            })));
        };
        const tocFmt = await toc(MD_FMT);
        const tocOld = await toc(MD_OLD);
        expect(tocFmt).toEqual(tocOld);
        expect(tocFmt).toEqual(extractToc(MD_FMT));

        // メインの md のアウトライン・単語数（保存のあとに描き直す）と、アンカーで書式ありの見出しへ飛べること
        await openEditor(page);
        const outlineOf = async (md: string) => {
            await page.evaluate((m) => {
                const api = (window as any).__testApi;
                api.messages.length = 0;
                api.setMarkdown(m);
                api.syncMarkdown();
            }, md);
            await page.waitForFunction(() => (window as any).__testApi.messages.some((m: any) => m.type === 'edit'));
            return page.evaluate(() => ({
                outline: Array.from(document.querySelectorAll('#outline .outline-item')).map((a) => a.textContent),
                words: document.getElementById('wordCount')!.textContent,
            }));
        };
        const fmt = await outlineOf(MD_FMT);
        // 往復（保存した md を開き直す）の前後で、アウトラインも単語数も同じ（前は往復で見出しの書式・画像が落ちて変わっていた）
        const saved = await page.evaluate(() => (window as any).__testApi.getMarkdown());
        expect(await outlineOf(saved)).toEqual(fmt);
        // アウトラインの文字は、前の書き出しの md と同じ（書式の印を混ぜない）
        const old = await outlineOf(MD_OLD);
        expect(fmt.outline).toEqual(HEADING_TEXTS);
        expect(fmt.outline).toEqual(old.outline);
        // アウトラインは見出しの文字を文字として出す（見出しの文字の < > を HTML にしない）
        expect((await outlineOf('# a <b>b</b> と &lt;\n\n本文\n')).outline).toEqual(['a <b>b</b> と &lt;']);

        await page.evaluate((m) => (window as any).__testApi.setMarkdown(m), MD_FMT);
        const hit = await page.evaluate((anchors) => anchors.map((anchor: string) => {
            const hs = Array.from(document.querySelectorAll('#editor h1, #editor h2, #editor h3')) as HTMLElement[];
            hs.forEach((h) => { h.style.backgroundColor = ''; });
            (window as any).__hostMessageHandler({ type: 'scrollToAnchor', anchor });   // headingIndex 無し = slug で探す道
            return hs.findIndex((h) => h.style.backgroundColor !== '');
        }), extractToc(MD_FMT).map((t) => t.anchor));
        expect(hit, '目次のアンカーで書式ありの見出しへ飛ぶ').toEqual([0, 1, 2]);
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// MCP（bundle = 本番と同じ道）
// ═══════════════════════════════════════════════════════════════════════════

test('TC-HIR-13 MCP: fractal_get の h1・headings は前の md と同じ文字・見出しは文字でも本文の行どおりでも引ける', async () => {
    expect(fs.existsSync(MCP_SERVER), 'plugin/server/server.mjs が無い（npm run compile か node agent-capability/server-src/build.mjs）').toBe(true);
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hir-mcp-'));
    const c = new McpTestClient({ FRACTAL_TRASH_DIR: path.join(root, '_trash') });
    try {
        await c.init();
        const mkNote = (name: string, md: string) => {
            const dir = path.join(root, name);
            fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(path.join(dir, 'outline.note'), JSON.stringify({
                version: 1, rootIds: ['doc'], items: { doc: { type: 'file', id: 'doc', title: '太字 と リンク と code', ext: 'md' } }, noteTitle: name,
            }));
            fs.writeFileSync(path.join(dir, 'doc.md'), md);
            return path.join(dir, 'doc.md');
        };
        const get = async (mdPath: string) => {
            const r = await c.call('fractal_get', { path: mdPath });
            expect(r.isError, r.text).toBe(false);
            return { h1: r.json.h1, headings: r.json.headings.map((h: any) => ({ level: h.level, text: h.text, path: h.path })) };
        };
        const fmtMd = mkNote('fmt', MD_FMT);
        const fmt = await get(fmtMd);
        const old = await get(mkNote('old', MD_OLD));
        expect(fmt.h1).toBe('太字 と リンク と code');
        expect(fmt.headings.map((h: any) => h.text)).toEqual(HEADING_TEXTS);
        expect(fmt).toEqual(old);
        // 見出しの指定: 文字（get の headings の text）でも、本文の行どおりの中身（exact）でも 1 件に決まる
        const byText = await c.call('fractal_resolve', { query: '斜体 と 取り消し と 赤い字', kind: 'heading', within: fmtMd });
        expect(byText.isError, byText.text).toBe(false);
        expect(byText.json.result).toMatchObject({ kind: 'heading', title: '斜体 と 取り消し と 赤い字', level: 2, line: 5 });
        const raw = MD_FMT.split('\n')[4].replace(/^## /, '');
        const byRaw = await c.call('fractal_resolve', { query: raw, kind: 'heading', within: fmtMd });
        expect(byRaw.isError, byRaw.text).toBe(false);
        expect(byRaw.json.result).toMatchObject({ kind: 'heading', title: '斜体 と 取り消し と 赤い字', line: 5 });
        // contains は文字だけに当てる（リンクの URL には当たらない）
        const byUrl = await c.call('fractal_resolve', { query: 'example.com', kind: 'heading', within: fmtMd, match: 'contains' });
        expect(byUrl.isError).toBe(true);
        expect(byUrl.json.error.code).toBe('NOT_FOUND');
    } finally {
        c.close();
        fs.rmSync(root, { recursive: true, force: true });
    }
});
