/**
 * md のインラインの往復（2026-12-16 — 保存すると中身が変わってしまう不具合 5 件。見出しの直し 62da762 の担当が見つけた）。
 *
 * 1. リンクの文字の中のコード（[`x`](u)）が「CODE0」と出て、保存で [CODE0](u) と書かれていた
 *    原因: 読み取り（editor.js parseInline）が置き換えの印を前から 1 回ずつ戻していて、リンクの HTML の中に入ったコードの印が戻らなかった
 *    （色の中の `x` も「RAWCODE0」、画像の alt・リンクの URL のコードは「�CODE0�」になっていた）
 * 2. コード・リンクの文字・URL・画像の $& $$ $' $` が String.prototype.replace の置き換えの印として読まれていた（`$$` → `$`）
 *    原因: 印を戻す replace に中身を文字列で渡していた → 関数で渡す（同じ形の replace を全部 — 表のセルの読み取り・host の通知の文言・webview の HTML の組み立て）
 * 3. 太字のリンク **[x](u)** が保存で [**x**](u) になり、開き直すと ** が文字のまま出た
 *    原因: 書き出しがリンクの文字の中に印を書いていた（読み取りはリンクの文字の中の ** を太字にしない）。コード・画像・添付の太字は落としていた
 *    直し: 印はリンク・コード・画像の外に書く（読み取りと同じ形）。同じ書式の続きにリンク・コード・画像が入っていれば印は続き全体に 1 回
 * 4. 引用と表のセルの書き出しで文字色（<span style="color:…">）が落ちていた
 *    直し: 引用は段落と同じインラインの書き出し。表のセルは今の書き出し（入れ子の書式・| のエスケープ・<br>）のまま、文字色を段落と同じ形（最内）で書く
 * 5. 段落・リストの項目（と引用・表のセル）の文字だけを全部選んでコピーすると書式が消えていた（見出しは 62da762 で直した形と同じ）
 *
 * TC-MIR-01  リンクの文字の中のコード・画像の alt / リンクの URL のコード・色の中の `x`: 往復が元と同じ・画面に印が出ない・保存の口・開き直した画面
 * TC-MIR-02  コード・リンクの文字・URL・画像・添付・表のセルの $& $$ $' $` $1: 往復・画面の文字・保存の口・開き直した画面
 * TC-MIR-03  太字・斜体・取り消し線のリンク・コード・画像・添付・subpage（段落・リスト・見出し・引用・表）: 往復・画面が太字のリンク・保存の口・開き直した画面
 * TC-MIR-04  リンクの文字を太字にした（Cmd+B = <a><b>）→ 保存は **[x](u)**・開き直すと太字のリンク / 前の書き方 [**x**](u) は今までどおり
 * TC-MIR-05  引用・表のセル（見出し・本文）の文字色: 往復・保存の口・開き直した画面 / 今の引用・表の書き方は変わらない
 * TC-MIR-06  段落・リストの項目（- / 1. / - [x]）・引用・表のセル・見出しの文字を全部選んでコピー → 書式が残る・貼ると書式つき
 * TC-MIR-07  文字の一部だけを選んだコピー（文字だけ）・リンク / 画像を 1 つ選んだコピー（その塊だけ）は今までどおり
 * TC-MIR-08  正典 headingText = md エディタの文字（今回直した読み取り — リンクの文字の中のコード・$・色の中の `x`）
 * TC-MIR-09  Notes の md・サイドパネルの md の保存の口でも同じ（同じ editor.js）
 * TC-MIR-10  host の通知の文言・webview の HTML の組み立ての replace も、名前・パスの $& $$ $' をそのまま入れる
 * TC-MIR-11  外から md が書き換わったとき（基準つきの 3-way の取り込み）、書き換えていない画面が 5 件の形を壊して保存しない
 *
 * 2026-12-16（2 回目 — 上の 5 件を直した担当が見つけた残りの 4 件）
 * 6. " を含むリンク・画像の文字が " で切れて保存された（![a"b](x.png) → ![a](x.png)）・リンク / 画像の title（[x](url "説明")）が保存で消えた
 *    原因: 読み取り（parseInline）が URL・alt を " を escape せずに HTML の属性へ入れていた（属性が " で切れる）。title は URL ごと href に入れていた
 *    直し: 属性の値は " も escape する（コードブロックの言語・目次の属性も）。title は URL から分けて data-md-title に元の文字のまま持ち、
 *    書き出しが URL の後ろに戻す。href・src は URL だけ（リンクを開く口に渡すのも URL だけ — 今までどおり）
 * 7. 文字だけの入れ子の書式が崩れて保存された（**太字の中の *斜体* も** → **太字の中の *****斜体***** も**）
 *    原因: 書き出しが書式の変わり目ごとに印を閉じて開き直していた
 *    直し: 同じ要素の書式が隣の塊へ続く所は印を開いたまま入れ子で書く。読み直して同じ文字・書式・同じ md に戻るときだけ（戻らない並びは
 *    今までどおり）。前の書き出しが書いた形（**a****b**・~~a~~~~**b**~~・**a*****b***）は書き換えない
 * 8. 行の頭の ` を含むインラインのコード（`` `x` を使う ``）が ``` で書かれ、開き直すとコードブロックになった
 *    直し: 中の ` の列と長さの違う、いちばん短い列で囲む（`` — 3 つ以上になるのは中に ` と `` の両方があるときだけ）
 * 9. HTML の <a><b>x</b></a> を貼ると [**x**](u) になり、開き直すと ** が文字で出た
 *    直し: 貼り付けの変換（html-md-converter.js）も書式の印をリンクの外に（**[x](u)** — 書き出しと同じ）
 *
 * TC-MIR-12  " を含むリンクの文字・画像の alt・URL、リンク / 画像の title、色の入った alt、コードブロックの言語: 往復・画面の属性・保存の口・開き直した画面
 * TC-MIR-13  title のあるリンクを開くと、開く口（host の openLink）には URL だけ（title の無いリンクと同じ）
 * TC-MIR-14  入れ子の書式（段落・リスト・見出し・引用・表・リンク / コード / 色を挟む・ツールバーで付けた書式）: 往復・保存の口・開き直した画面 /
 *            前の書き出しが書いた形は変えない / 読み直すと変わる入れ子は使わない
 * TC-MIR-15  ` を含むインラインのコード（行の頭・行の中・リスト・見出し・引用・表・リンクの文字）: 往復・段落のまま（コードブロックにならない）・保存の口・開き直した画面
 * TC-MIR-16  HTML の貼り付け: リンクの中の太字・斜体（Google Docs の style の span も）→ 書式の印はリンクの外・貼った画面も開き直した画面も書式つきのリンク
 * TC-MIR-17  Notes の md・サイドパネルの md の保存の口・外の変更の取り込み（3-way）でも 4 件の形が残る
 * TC-MIR-18  サイドパネルの目次: " を含む見出しの title・アンカーが切れない
 * TC-MIR-19  ブロックの文字を全部選んだコピー → 貼り付け（md の中の貼り付け）でも 4 件の形が残る（同じ書き出し）
 */
import { test, expect, Page } from '@playwright/test';
import * as path from 'path';

const EDITOR = '#editor';

async function openEditor(page: Page) {
    await page.goto('/standalone-editor.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
}

/** setMarkdown → getMarkdown（開いてそのまま保存した中身）と、画面の情報 */
async function roundtrip(page: Page, md: string) {
    return page.evaluate((m) => {
        const api = (window as any).__testApi;
        api.setMarkdown(m);
        const ed = document.getElementById('editor')!;
        return { out: api.getMarkdown() as string, text: ed.textContent || '', html: ed.innerHTML };
    }, md);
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

/**
 * 1 つの文書で: 往復（setMarkdown → getMarkdown）が元と同じ → 本文を打って書き換える → 保存の口（syncContent = 'edit'）へ送る中身が
 * 元 + 打った文字 → 保存した中身を開き直すと、往復も画面も同じ。check は画面（#editor）を見る（開いたとき・開き直したとき）
 */
async function expectRoundtripAndSave(page: Page, md: string, check: (editor: { text: string; html: string }) => void) {
    const DOC = md + '\n\n本文の段落\n';
    const r = await roundtrip(page, DOC);
    expect(r.out, `往復が元と同じ: ${JSON.stringify(md)}`).toBe(DOC);
    check(r);
    await page.evaluate(() => { (window as any).__testApi.messages.length = 0; });
    await typeAtEndOfParagraph(page, EDITOR, '本文の段落', 'を書き換え');
    const saved = await waitSaved(page, 'edit', 'を書き換え');
    const expected = DOC.replace('本文の段落', '本文の段落を書き換え');
    expect(saved, `保存の口へ送る中身: ${JSON.stringify(md)}`).toBe(expected);
    const reopened = await roundtrip(page, saved);
    expect(reopened.out, `開き直して往復: ${JSON.stringify(md)}`).toBe(expected);
    check(reopened);
}

/** ブロック（sel）の中の文字を、最初の文字から最後の文字まで選んでコピーする（ブロックの要素は選ばない = 文字だけの選択） */
async function copyBlockText(page: Page, md: string, sel: string) {
    return page.evaluate(({ md, sel }) => {
        (window as any).__testApi.setMarkdown(md);
        const ed = document.getElementById('editor')!;
        const block = ed.querySelector(sel)!;
        // li はネストしたリストの文字を含めない
        const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT, {
            acceptNode: (n) => (block.tagName === 'LI' && n.parentElement && n.parentElement.closest('li') !== block)
                ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
        });
        const first = walker.nextNode() as Text;
        let last: Text = first;
        let n: Node | null;
        while ((n = walker.nextNode())) { last = n as Text; }
        const range = document.createRange();
        range.setStart(first, 0);
        range.setEnd(last, last.length);
        const s = window.getSelection()!;
        s.removeAllRanges();
        s.addRange(range);
        const dt = new DataTransfer();
        ed.dispatchEvent(new ClipboardEvent('copy', { clipboardData: dt, bubbles: true, cancelable: true }));
        return { md: dt.getData('text/x-any-md'), plain: dt.getData('text/plain'), html: dt.getData('text/html') };
    }, { md, sel });
}

/** 文書の末尾の段落（「終わり」）の後ろの空の段落へ貼る（コピーした md の貼り付けの道）→ 貼ったあとの md と、貼ったブロックの HTML */
async function pasteAtEnd(page: Page, data: { md: string; plain: string; html: string }) {
    return page.evaluate((d) => {
        const ed = document.getElementById('editor')!;
        const endP = Array.from(ed.querySelectorAll('p')).find((p) => p.textContent === '終わり')!;
        const np = document.createElement('p');
        np.innerHTML = '<br>';
        endP.after(np);
        ed.focus();
        const r = document.createRange();
        r.setStart(np, 0);
        r.collapse(true);
        const s = window.getSelection()!;
        s.removeAllRanges();
        s.addRange(r);
        const dt = new DataTransfer();
        dt.setData('text/plain', d.plain);
        dt.setData('text/html', d.html);
        dt.setData('text/x-any-md', d.md);
        ed.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
        const blocks = Array.from(ed.children);
        const at = blocks.indexOf(endP);
        return { md: (window as any).__testApi.getMarkdown() as string, pastedHtml: blocks.slice(at + 1).map((b) => b.outerHTML).join('') };
    }, data);
}

// ═══════════════════════════════════════════════════════════════════════════
// 1. リンクの文字の中のコード（置き換えの印が戻らない）
// ═══════════════════════════════════════════════════════════════════════════

test.describe('1. リンクの文字の中のコード', () => {
    test.beforeEach(async ({ page }) => { await openEditor(page); });

    test('TC-MIR-01 [`x`](u) などが「CODE0」にならない: 往復・保存の口・開き直した画面', async ({ page }) => {
        const noMarks = (e: { text: string }) => {
            expect(e.text).not.toMatch(/CODE\d|RAWCODE|�/);
        };
        // リンクの文字のコード → <a><code>
        await expectRoundtripAndSave(page, '[`x`](https://example.com) と [a `y` b](u) と [[`サブ`]](sub.md)', (e) => {
            noMarks(e);
            expect(e.html).toContain('<a href="https://example.com"><code>x</code></a>');
            expect(e.html).toContain('<a href="u">a <code>y</code> b</a>');
            expect(e.html).toMatch(/<a href="sub\.md"[^>]*data-subpage="true"[^>]*><code>サブ<\/code><\/a>/);
        });
        // 添付のリンクの文字のコード（📎 の文字はコードのまま書き戻す）
        await expectRoundtripAndSave(page, '[📎 `x`.pdf](files/x.pdf)', (e) => {
            noMarks(e);
            expect(e.html).toMatch(/data-is-file-attachment="true"[^>]*><code>x<\/code>\.pdf<\/a>/);
        });
        // 画像の alt・リンクの URL（属性 = 文字。コードは元の文字のまま）
        await expectRoundtripAndSave(page, '![`x`](images/a.png) と [a](`y`)', (e) => {
            noMarks(e);
            expect(e.html).toContain('alt="`x`"');
            expect(e.html).toContain('href="`y`"');
        });
        // 色の中の `x` は文字のまま（色の中身は文字だけ）
        await expectRoundtripAndSave(page, '<span style="color:#ef4444">a `x` b</span>', (e) => {
            noMarks(e);
            expect(e.html).toContain('<span style="color:#ef4444">a `x` b</span>');
        });
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// 2. $& $$ $' $` が置き換えの印にならない
// ═══════════════════════════════════════════════════════════════════════════

test.describe('2. 置き換えの印（$& $$ …）', () => {
    test.beforeEach(async ({ page }) => { await openEditor(page); });

    test('TC-MIR-02 コード・リンクの文字・URL・画像・添付・表のセルの $& $$ $\' $` $1 がそのまま: 往復・画面の文字・保存の口・開き直した画面', async ({ page }) => {
        const codes = (html: string) => Array.from(html.matchAll(/<code>([^<]*)<\/code>/g)).map((m) => m[1]);
        await expectRoundtripAndSave(page, '`$$` と `$&` と `$\'` と `a$1b` と `$<x>`', (e) => {
            expect(codes(e.html)).toEqual(['$$', '$&amp;', '$\'', 'a$1b', '$&lt;x&gt;']);
        });
        await expectRoundtripAndSave(page, '[$$ と $& と $\' と $` と $1](https://example.com/a$$b) と [[$&]](s$$.md)', (e) => {
            expect(e.text).toContain('$$ と $& と $\' と $` と $1');
            expect(e.html).toContain('href="https://example.com/a$$b"');
            expect(e.text).toContain('$&');
            expect(e.html).toContain('href="s$$.md"');
        });
        await expectRoundtripAndSave(page, '![$$](images/a$&.png) と [📎 $$.pdf](files/$$.pdf)', (e) => {
            expect(e.html).toContain('alt="$$"');
            expect(e.html).toContain('data-markdown-path="images/a$&amp;.png"');
            expect(e.html).toContain('data-markdown-path="files/$$.pdf"');
            expect(e.text).toContain('$$.pdf');
        });
        await expectRoundtripAndSave(page, '**$$** と <span style="color:#ef4444">$&</span> と [`$$`](u)', (e) => {
            expect(e.html).toContain('<strong>$$</strong>');
            expect(e.html).toContain('<a href="u"><code>$$</code></a>');
        });
        // 表のセル（セルの分け方 splitTableRow のコードの戻し方も）
        await expectRoundtripAndSave(page, '| `$$` | [$&](u) |\n| --- | --- |\n| `$\'` | `a$$b` と $& |', (e) => {
            expect(codes(e.html)).toEqual(['$$', '$\'', 'a$$b']);
            expect(e.text).toContain('$&');
        });
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// 3. 太字・斜体・取り消し線のリンク・コード・画像
// ═══════════════════════════════════════════════════════════════════════════

test.describe('3. 書式のついたリンク・コード・画像', () => {
    test.beforeEach(async ({ page }) => { await openEditor(page); });

    // 画面に印（** * ~~）の文字が出ない
    const noLiteralMarks = (e: { text: string }) => { expect(e.text).not.toMatch(/\*|~~/); };

    test('TC-MIR-03 **[x](u)** などの往復が元と同じ・画面は書式つきのリンク・保存の口・開き直した画面', async ({ page }) => {
        await expectRoundtripAndSave(page, '**[太字のリンク](https://example.com)**', (e) => {
            noLiteralMarks(e);
            expect(e.html).toContain('<strong><a href="https://example.com">太字のリンク</a></strong>');
        });
        await expectRoundtripAndSave(page, '*[斜体](u)* と ~~[消し](u)~~ と ***[太斜](u)*** と ~~**[消し太](u)**~~', (e) => {
            noLiteralMarks(e);
            expect(e.html).toContain('<em><a href="u">斜体</a></em>');
            expect(e.html).toContain('<del><a href="u">消し</a></del>');
            expect(e.html).toContain('<strong><em><a href="u">太斜</a></em></strong>');
            expect(e.html).toContain('<del><strong><a href="u">消し太</a></strong></del>');
        });
        // 太字の続きの中のリンク（印は続き全体に 1 回）
        await expectRoundtripAndSave(page, '**太字の中の [リンク](u) と続き** と **[a](u) [b](v)**', (e) => {
            noLiteralMarks(e);
            expect(e.html).toContain('<strong>太字の中の <a href="u">リンク</a> と続き</strong>');
            expect(e.html).toContain('<strong><a href="u">a</a> <a href="v">b</a></strong>');
        });
        // subpage・添付・画像・コードの太字（前は太字を落としていた）
        await expectRoundtripAndSave(page, '**[[サブ]](sub.md)** と **[📎 資料.pdf](files/資料.pdf)** と **![図](images/pic.png)** と **`code`** と **a `c` b**', (e) => {
            noLiteralMarks(e);
            expect(e.html).toMatch(/<strong><a href="sub\.md"[^>]*>サブ<\/a><\/strong>/);
            expect(e.html).toMatch(/<strong><a href="files\/資料\.pdf"[^>]*data-is-file-attachment="true"[^>]*>資料\.pdf<\/a><\/strong>/);
            expect(e.html).toMatch(/<strong><img [^>]*data-markdown-path="images\/pic\.png"[^>]*><\/strong>/);
            expect(e.html).toContain('<strong><code>code</code></strong>');
            expect(e.html).toContain('<strong>a <code>c</code> b</strong>');
        });
        // 段落以外の塊（リスト・見出し・引用・表）も同じ書き出し
        const blocks = [
            '- **[x](u)** と `c`\n- [ ] **[y](v)**\n\n1. *[z](w)*',
            '## **[見出しのリンク](u)** と ~~`c`~~',
            '> **[引用のリンク](u)** と **a [b](v) c**',
            '| **[x](u)** | **a [y](v)** |\n| --- | --- |\n| *[z](w)* | ~~`c`~~ |',
        ];
        for (const md of blocks) {
            await expectRoundtripAndSave(page, md, noLiteralMarks);
        }
    });

    test('TC-MIR-04 リンクの文字を太字にする（Cmd+B = <a><b>）→ 保存は **[x](u)**・開き直すと太字のリンク / 前の書き方 [**x**](u) は変えない', async ({ page }) => {
        const r = await page.evaluate(() => {
            const api = (window as any).__testApi;
            api.setMarkdown('前 [リンク](https://example.com) 後\n\n本文の段落\n');
            const ed = document.getElementById('editor')!;
            ed.focus();
            const a = ed.querySelector('a')!;
            const range = document.createRange();
            range.setStart(a.firstChild!, 0);
            range.setEnd(a.firstChild!, (a.firstChild as Text).length);
            const s = window.getSelection()!;
            s.removeAllRanges();
            s.addRange(range);
            api.applyInlineFormat('strong');   // ツールバー・Cmd+B と同じ関数
            return { html: ed.querySelector('p')!.innerHTML, md: api.getMarkdown() };
        });
        expect(r.html, 'リンクの中の太字（<a><b>）').toMatch(/<a href="https:\/\/example\.com"><(b|strong)>リンク<\/(b|strong)><\/a>/);
        expect(r.md).toBe('前 **[リンク](https://example.com)** 後\n\n本文の段落\n');
        const reopened = await roundtrip(page, r.md);
        expect(reopened.out).toBe(r.md);
        expect(reopened.html).toContain('<strong><a href="https://example.com">リンク</a></strong>');
        expect(reopened.text).not.toContain('**');

        // DOM で <a><strong> を直接作った場合も同じ（normalization.spec「リンク内の装飾が正しく処理される」と同じ形）
        const direct = await page.evaluate(() => {
            document.getElementById('editor')!.innerHTML = '<p><a href="https://example.com"><strong>text</strong></a></p>';
            return (window as any).__testApi.getMarkdown();
        });
        expect(direct.trim()).toBe('**[text](https://example.com)**');

        // 前の書き出しが書いた [**x**](u)（開くと ** が文字のまま）は、書き方を変えない（往復で元と同じ）
        const old = await roundtrip(page, '[**x**](u) と [*y*](v)\n');
        expect(old.out).toBe('[**x**](u) と [*y*](v)\n');
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// 4. 引用・表のセルの文字色
// ═══════════════════════════════════════════════════════════════════════════

test.describe('4. 引用・表のセルの文字色', () => {
    test.beforeEach(async ({ page }) => { await openEditor(page); });

    test('TC-MIR-05 引用・表のセル（見出し・本文）の文字色: 往復・保存の口・開き直した画面 / 今の引用・表の書き方は変わらない', async ({ page }) => {
        await expectRoundtripAndSave(page, '> <span style="color:#ef4444">赤</span> と **太字** と [リンク](u) と `code`', (e) => {
            expect(e.html).toContain('<blockquote><span style="color:#ef4444">赤</span> と <strong>太字</strong>');
        });
        await expectRoundtripAndSave(page, '> 1 行目 <span style="color:#3b82f6">青</span>\n> 2 行目 **<span style="color:#22c55e">緑の太字</span>** と [<span style="color:#ef4444">赤いリンク</span>](u)', (e) => {
            expect(e.html).toContain('1 行目 <span style="color:#3b82f6">青</span>');
            expect(e.html).toContain('<strong><span style="color:#22c55e">緑の太字</span></strong>');
            expect(e.html).toContain('<a href="u"><span style="color:#ef4444">赤いリンク</span></a>');
        });
        await expectRoundtripAndSave(page, [
            '| <span style="color:#ef4444">見出しの赤</span> | b |',
            '| --- | --- |',
            '| <span style="color:#3b82f6">青</span> と **<span style="color:#22c55e">緑</span>** | [<span style="color:#ef4444">赤いリンク</span>](u) |',
            '| <span style="color:#ef4444">a\\|b</span> | x<br><span style="color:#ef4444">y</span> |',
        ].join('\n'), (e) => {
            expect(e.html).toMatch(/<th[^>]*><span style="color:#ef4444">見出しの赤<\/span><\/th>/);
            expect(e.html).toMatch(/<td[^>]*><span style="color:#3b82f6">青<\/span> と <strong><span style="color:#22c55e">緑<\/span><\/strong><\/td>/);
            expect(e.html).toContain('<a href="u"><span style="color:#ef4444">赤いリンク</span></a>');
            expect(e.html).toContain('<span style="color:#ef4444">a|b</span>');
            expect(e.html).toContain('x<br><span style="color:#ef4444">y</span>');
        });

        // 今の引用・表の書き方（色の無いもの）は往復で元と同じ（書き方を変えない）
        const keep = [
            '> **a** と [x](u) と `c` と ![i](images/i.png)\n> 2 行目 *b* ~~c~~\n> \n> 4 行目\n',
            '> **a **b と [[サブ]](sub.md) と [📎 a.pdf](files/a.pdf)\n',
            '| h1 | h2 |\n| --- | --- |\n| **a *b* c** | `a|b` |\n| a\\|b | a<br>b |\n| **[x](u)** | [[サブ]](sub.md) |\n',
            '<!-- fractal-col-widths: 120,80 -->\n| a | b |\n| :---: | ---: |\n| x | y |\n',
        ];
        for (const md of keep) {
            const r = await roundtrip(page, md);
            expect(r.out, `今の書き方のまま: ${JSON.stringify(md)}`).toBe(md);
        }
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// 5. 文字だけを選んだコピー
// ═══════════════════════════════════════════════════════════════════════════

test.describe('5. 段落・リストの項目の文字を選んだコピー', () => {
    test.beforeEach(async ({ page }) => { await openEditor(page); });

    const INLINE = '**太字** と *斜体* と ~~消し~~ と `code` と <span style="color:#ef4444">赤</span>';
    const WITH_LINK = '**太字** と [リンク](https://example.com) と <span style="color:#3b82f6">青</span>';

    test('TC-MIR-06 段落・リスト（- / 1. / - [x]）・引用・表のセル・見出しの文字を全部選んでコピー → 書式が残る・貼ると書式つき', async ({ page }) => {
        const cases: Array<{ md: string; sel: string; copied: string }> = [
            { md: INLINE, sel: 'p', copied: INLINE },
            { md: WITH_LINK, sel: 'p', copied: WITH_LINK },               // リンクを含む断片（前は文字色が落ちていた）
            { md: '**全部太字**', sel: 'p', copied: '**全部太字**' },     // 選択が 1 つの書式の中（断片に書式の要素が入らない）
            { md: '- ' + INLINE + '\n- 次', sel: 'li', copied: '- ' + INLINE },
            { md: '- ' + WITH_LINK + '\n- 次', sel: 'li', copied: '- ' + WITH_LINK },   // 前はリストの印 - も落ちていた
            { md: '1. ' + INLINE + '\n2. 次', sel: 'li', copied: '1. ' + INLINE },
            { md: '- [x] ' + INLINE + '\n- [ ] 次', sel: 'li', copied: '- [x] ' + INLINE },
            { md: '- 親 ' + INLINE + '\n  - 子\n- 次', sel: 'li', copied: '- 親 ' + INLINE },
            { md: '> ' + INLINE, sel: 'blockquote', copied: '> ' + INLINE },
            { md: '| h |\n| --- |\n| ' + WITH_LINK + ' |', sel: 'td', copied: WITH_LINK },
            { md: '# **全部太字**', sel: 'h1', copied: '# **全部太字**' },   // 見出し（62da762）で漏れていた形も
            { md: '## ' + WITH_LINK, sel: 'h2', copied: '## ' + WITH_LINK },
        ];
        for (const c of cases) {
            const doc = c.md + '\n\n終わり\n';
            const got = await copyBlockText(page, doc, c.sel);
            expect(got.md, `text/x-any-md: ${JSON.stringify(c.md)}`).toBe(c.copied);
            expect(got.plain, `text/plain: ${JSON.stringify(c.md)}`).toBe(c.copied);
            // 貼ると書式つき（貼った md に書式の印が残り、貼ったブロックの画面も書式つき）
            const pasted = await pasteAtEnd(page, got);
            expect(pasted.md, `貼ったあとの md: ${JSON.stringify(c.md)}`).toContain('終わり\n' + c.copied);
            expect(pasted.pastedHtml).toMatch(/<strong>/);
            expect(pasted.pastedHtml).not.toMatch(/\*\*/);
        }
    });

    test('TC-MIR-07 文字の一部だけを選んだコピー・リンク / 画像を 1 つ選んだコピーは今までどおり', async ({ page }) => {
        const r = await page.evaluate((m) => {
            (window as any).__testApi.setMarkdown(m);
            const ed = document.getElementById('editor')!;
            const strong = ed.querySelector('strong')!;
            const em = ed.querySelector('em')!;
            const range = document.createRange();
            range.setStart(strong.firstChild!, 1);
            range.setEnd(em.firstChild!, 1);
            const s = window.getSelection()!;
            s.removeAllRanges();
            s.addRange(range);
            const dt = new DataTransfer();
            ed.dispatchEvent(new ClipboardEvent('copy', { clipboardData: dt, bubbles: true, cancelable: true }));
            return dt.getData('text/x-any-md');
        }, '**太字** と *斜体* と 後ろ\n');
        expect(r, '一部の選択は文字だけ').toBe('字 と 斜');

        // リンクだけのリストの項目でリンクの文字を選ぶ（リンクごとの選択に上がる）・画像だけの段落で画像を選ぶ → その塊だけ（ブロックの印は付けない）
        const atoms = await page.evaluate(() => {
            const api = (window as any).__testApi;
            const ed = document.getElementById('editor')!;
            const copy = (setup: (range: Range) => void) => {
                const range = document.createRange();
                setup(range);
                const s = window.getSelection()!;
                s.removeAllRanges();
                s.addRange(range);
                const dt = new DataTransfer();
                ed.dispatchEvent(new ClipboardEvent('copy', { clipboardData: dt, bubbles: true, cancelable: true }));
                return dt.getData('text/x-any-md');
            };
            api.setMarkdown('- [リンク](https://example.com)\n- 次\n');
            const link = copy((range) => {
                const a = ed.querySelector('li a')!;
                range.setStart(a.firstChild!, 0);
                range.setEnd(a.firstChild!, (a.firstChild as Text).length);
            });
            api.setMarkdown('![図](images/pic.png)\n\n次\n');
            const img = copy((range) => { range.selectNode(ed.querySelector('p img')!); });
            return { link, img };
        });
        expect(atoms.link).toBe('[リンク](https://example.com)');
        expect(atoms.img).toBe('![図](images/pic.png)');
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// 正典 headingText（見出しの文字）= 画面の文字（今回直した読み取り）
// ═══════════════════════════════════════════════════════════════════════════

test('TC-MIR-08 正典 headingText = md エディタの見出しの文字（リンクの文字の中のコード・$・色の中の `x`）', async ({ page }) => {
    await openEditor(page);
    const corpus = [
        '[`x`](u) と [a `y` b](u) と [[`サブ`]](sub.md)',
        '[📎 `x`.pdf](files/x.pdf) と ![`x`](images/a.png) 後 と [a](`y`)',
        '`$$` と `$&` と `$\'` と [$& と $$](u$$) と $` と $1',
        '<span style="color:#ef4444">a `x` b</span> と <span style="color:#3b82f6">$&</span>',
        '**[太字のリンク](u)** と **a `c` b** と **![図](images/p.png)**',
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
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const parser = require('../../src/shared/markdown-link-parser.js');
    for (const r of rows) {
        expect(r.dom, '画面に印が出ない').not.toMatch(/CODE\d|RAWCODE|�/);
        expect(r.canon, `headingText(${JSON.stringify(r.inline)})`).toBe(r.dom);
        expect(parser.headingText(r.inline), `host headingText(${JSON.stringify(r.inline)})`).toBe(r.dom);
    }
});

// ═══════════════════════════════════════════════════════════════════════════
// Notes の md・サイドパネルの md（同じ editor.js の別の保存の口）
// ═══════════════════════════════════════════════════════════════════════════

// 5 件の形を 1 つの文書に（本文の段落を書き換えて保存する）
const MD_ALL = [
    '# **[見出しのリンク](u)** と `$$`',
    '',
    '[`x`](https://example.com) と [$&](u) と **[太字のリンク](u)** と **a `c` b**',
    '',
    '> <span style="color:#ef4444">赤い引用</span> と **[x](u)**',
    '',
    '| <span style="color:#ef4444">赤</span> | `$$` |',
    '| --- | --- |',
    '| **[y](v)** | <span style="color:#3b82f6">青</span> |',
    '',
    '本文の段落',
    '',
    '終わり',
    '',
].join('\n');

test.describe('Notes・サイドパネルの md も同じ', () => {
    test('TC-MIR-09 Notes の md（notesSaveCurrentMd）・サイドパネルの md（saveSidePanelFile）の保存の口で 5 件の形が残る', async ({ page }) => {
        // Notes の md（メインペイン）
        const NOTES_MAIN = '.markdown-container .editor';
        await page.goto('/standalone-notes.html');
        await page.waitForFunction(() => (window as any).__testApi?.ready);
        await page.evaluate(() => {
            const files = [{ filePath: '/n/doc.md', title: '見出しのリンク と $$', id: 'doc', kind: 'md' }];
            const structure = { version: 1, rootIds: ['doc'], items: { doc: { type: 'file', id: 'doc', title: '見出しのリンク と $$', ext: 'md', filePath: '/n/doc.md' } } };
            (window as any).__testApi.initNotesPanel(files, '/n/doc.md', structure);
        });
        await page.evaluate((m) => {
            (window as any).__hostMessageHandler({ type: 'updateData', kind: 'md', markdown: m, filePath: '/n/doc.md', documentBaseUri: '' });
        }, MD_ALL);
        await page.waitForSelector(`${NOTES_MAIN} h1 strong a`);
        await typeAtEndOfParagraph(page, NOTES_MAIN, '本文の段落', 'を書き換え');
        const notesSaved = await waitSaved(page, 'notesSaveCurrentMd', 'を書き換え');
        expect(notesSaved).toBe(MD_ALL.replace('本文の段落', '本文の段落を書き換え'));

        // サイドパネルの md（page の md）
        const SP_EDITOR = '.side-panel-iframe-container .editor';
        await page.goto('/standalone-outliner.html');
        await page.waitForFunction(() => (window as any).__testApi?.ready);
        await page.evaluate(() => {
            (window as any).__testApi.initOutliner({
                version: 1, rootIds: ['nP'],
                nodes: { nP: { id: 'nP', parentId: null, children: [], text: '見出しのリンク と $$', tags: [], isPage: true, pageId: 'pP' } },
            });
        });
        await page.evaluate((md) => {
            (window as any).__hostMessageHandler({ type: 'openSidePanel', markdown: md, filePath: '/note1/pP.md', fileName: 'pP.md', toc: [], documentBaseUri: '' });
        }, MD_ALL);
        await page.waitForSelector(`${SP_EDITOR} h1 strong a`);
        await typeAtEndOfParagraph(page, SP_EDITOR, '本文の段落', 'を書き換え');
        const spSaved = await waitSaved(page, 'saveSidePanelFile', 'を書き換え');
        expect(spSaved).toBe(MD_ALL.replace('本文の段落', '本文の段落を書き換え'));
    });

    test('TC-MIR-11 外から md が書き換わったとき（基準つきの 3-way の取り込み）、書き換えていない画面が 5 件の形を壊して保存しない', async ({ page }) => {
        // 前は画面の md（htmlToMarkdown）が元と違う（CODE0・$・リンクの中の **・色の落ちた引用 / 表）ので「画面で書き換えた」とみなされ、
        // 外の変更と合成して壊れた中身を保存していた（MCP・AI が md を書き換えたとき — md-heading-inline-roundtrip TC-HIR-14 と同じ道）
        const NOTES_MAIN = '.markdown-container .editor';
        await page.goto('/standalone-notes.html');
        await page.waitForFunction(() => (window as any).__testApi?.ready);
        await page.evaluate(() => {
            const files = [{ filePath: '/n/doc.md', title: '見出しのリンク と $$', id: 'doc', kind: 'md' }];
            const structure = { version: 1, rootIds: ['doc'], items: { doc: { type: 'file', id: 'doc', title: '見出しのリンク と $$', ext: 'md', filePath: '/n/doc.md' } } };
            (window as any).__testApi.initNotesPanel(files, '/n/doc.md', structure);
        });
        await page.evaluate((m) => {
            (window as any).__hostMessageHandler({ type: 'updateData', kind: 'md', markdown: m, filePath: '/n/doc.md', documentBaseUri: '' });
        }, MD_ALL);
        await page.waitForSelector(`${NOTES_MAIN} h1 strong a`);
        await page.evaluate(() => { (window as any).__testApi.messages.length = 0; });
        const ext = MD_ALL.replace('終わり', '終わり（外から）');
        await page.evaluate(({ md, base }) => {
            (window as any).__hostMessageHandler({
                type: 'updateData', kind: 'md', markdown: md, filePath: '/n/doc.md', documentBaseUri: '',
                externalUpdate: true, externalBase: base,
            });
        }, { md: ext, base: MD_ALL });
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
        expect(r.shown, '画面は外の内容').toBe(ext);
        for (const s of r.saves) { expect(s, '保存するなら外の内容と同じ（壊した中身を書かない）').toBe(ext); }
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// 同じ形の replace（host の通知の文言・webview の HTML の組み立て）
// ═══════════════════════════════════════════════════════════════════════════

/** vscode を差し替えて host の module を読む（読んだ module のキャッシュは後で消す） */
function requireWithVscodeStub(modulePaths: string[], shown: string[]): any[] {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Module = require('module');
    const origLoad = Module._load;
    const srcRoot = path.resolve(__dirname, '../../src') + path.sep;
    const purge = () => { for (const k of Object.keys(require.cache)) { if (k.startsWith(srcRoot)) { delete require.cache[k]; } } };
    purge();
    Module._load = function (request: string) {
        if (request === 'vscode') {
            return {
                Uri: { file: (p: string) => ({ fsPath: p, toString: () => 'file://' + p }), joinPath: () => ({}) },
                window: {
                    showWarningMessage: (m: string) => { shown.push(m); return Promise.resolve(undefined); },
                    showInformationMessage: (m: string) => { shown.push(m); return Promise.resolve(undefined); },
                    showErrorMessage: (m: string) => { shown.push(m); return Promise.resolve(undefined); },
                },
                workspace: { getConfiguration: () => ({ get: () => undefined }) },
            };
        }
        // eslint-disable-next-line prefer-rest-params
        return origLoad.apply(this, arguments as any);
    };
    try {
        const mods = modulePaths.map((p) => require(p));
        require('../../src/i18n/messages').initLocale('en', 'en');
        return mods;
    } finally {
        Module._load = origLoad;
        purge();
    }
}

test('TC-MIR-10 host の通知の文言・webview の HTML の組み立ても、名前・パスの $& $$ $\' をそのまま入れる', () => {
    const shown: string[] = [];
    const [notify, content] = requireWithVscodeStub(['../../src/shared/html-asset-notify', '../../src/webviewContent'], shown);
    const NAME = 'a$&b$$c$\'d.html';
    notify.notifyHtmlAssetResults([{ name: NAME, result: { outside: ['x.png'], failed: [], truncated: false } }]);
    expect(shown).toHaveLength(1);
    expect(shown[0]).toContain(NAME);

    // md エディタの webview: 文書の場所（documentBaseUri — フォルダ名の $ がそのまま入る）
    const base = 'file:///Users/u/$&notes$$/';
    const webview = { cspSource: 'vscode-resource:', asWebviewUri: (u: any) => ({ toString: () => String(u.fsPath || '') }) };
    const html: string = content.getWebviewContent(webview, { fsPath: '/ext' }, '# x\n', {
        theme: 'auto', fontSize: 14, documentBaseUri: base, webviewMessages: {},
    });
    expect(html).toContain("|| '" + base + "'");
});

// ═══════════════════════════════════════════════════════════════════════════
// 2026-12-16（2 回目）6. " を含むリンク・画像の文字・URL・title（属性の escape）
// ═══════════════════════════════════════════════════════════════════════════

/** md を開いて、sel に当たる要素の属性の値（getAttribute — 画面の DOM のまま） */
async function attrsOf(page: Page, md: string, sel: string, names: string[]) {
    return page.evaluate(({ md, sel, names }) => {
        (window as any).__testApi.setMarkdown(md);
        return Array.from(document.querySelectorAll('#editor ' + sel)).map((el) => names.map((n) => el.getAttribute(n)));
    }, { md, sel, names });
}

test.describe('6. " を含むリンク・画像・title', () => {
    test.beforeEach(async ({ page }) => { await openEditor(page); });

    test('TC-MIR-12 " を含むリンクの文字・画像の alt・URL・title・色の入った alt・コードブロックの言語: 往復・画面の属性・保存の口・開き直した画面', async ({ page }) => {
        // リンクの文字・画像の alt・URL の "
        await expectRoundtripAndSave(page, '[彼は"OK"と言った](https://example.com) と ![a"b](images/x.png) と [c](u"v) と ![d](x"y.png)', (e) => {
            expect(e.text).toContain('彼は"OK"と言った');
            expect(e.html).toContain('<a href="https://example.com">彼は"OK"と言った</a>');
        });
        expect(await attrsOf(page, '![a"b](images/x.png) と [c](u"v) と ![d](x"y.png)\n', 'img, a', ['alt', 'href', 'data-markdown-path']))
            .toEqual([['a"b', null, 'images/x.png'], [null, 'u"v', null], ['d', null, 'x"y.png']]);

        // リンク・画像の title（"…" / '…' / 中の \"・前後の空白）— href・src は URL だけ、title は元の文字のまま書き戻す
        const TITLED = '[x](https://example.com "説明") と ![図](images/x.png "図の説明") と [y](https://example.com/y \'single\') と [z](u  "a \\"b\\" c"  )';
        await expectRoundtripAndSave(page, TITLED, (e) => { expect(e.text).not.toContain('説明'); });
        expect(await attrsOf(page, TITLED + '\n', 'a, img', ['href', 'data-markdown-path', 'data-md-title'])).toEqual([
            ['https://example.com', null, ' "説明"'],
            [null, 'images/x.png', ' "図の説明"'],
            ['https://example.com/y', null, " 'single'"],
            ['u', null, '  "a \\"b\\" c"  '],
        ]);
        // title の形でない " は URL のまま（[x](u "a "b" c") — 書き方を変えない）
        expect(await attrsOf(page, '[x](u "a "b" c")\n', 'a', ['href', 'data-md-title'])).toEqual([['u "a "b" c"', null]]);

        // subpage・添付・キャンバス・表のセル・見出し・リスト・引用・書式のついたリンク / 画像
        await expectRoundtripAndSave(page, '[[サブ]](sub.md "説明") と [📎 a.pdf](files/a.pdf "添付") と [[絵]](c.canvas "キャンバス") と [題](c.canvas "t")', (e) => {
            expect(e.html).toMatch(/<a href="sub\.md" class="link-internal-md link-subpage" data-subpage="true"[^>]*>サブ<\/a>/);
        });
        expect(await attrsOf(page, '[📎 a.pdf](files/a.pdf "添付")\n', 'a', ['href', 'data-markdown-path', 'data-md-title'])).toEqual([['files/a.pdf', 'files/a.pdf', ' "添付"']]);
        for (const md of [
            '| [x](u "説明") | ![a"b](images/x.png "t") |\n| --- | --- |\n| [c](u"v) | z |',
            '# [見出しのリンク](u "説明") と ![a"b](images/i.png)',
            '- [x](u "説明")\n- ![a"b](images/i.png)\n- [ ] [彼は"OK"と言った](u)',
            '> [x](u "引用") と ![a"b](images/i.png)',
            '**[x](u "太字")** と *![a"b](images/i.png "斜体")*',
        ]) {
            await expectRoundtripAndSave(page, md, () => {});
        }
        // 見出しの文字（正典 headingText）= 画面の見出しの文字（title・画像の alt は文字にならない）
        const h = await page.evaluate(() => {
            const inline = '[見出しのリンク](u "説明") と ![a"b](images/i.png) と [彼は"OK"](v)';
            (window as any).__testApi.setMarkdown('# ' + inline + '\n');
            return { dom: (document.querySelector('#editor h1')!.textContent || '').trim(), canon: (window as any).MarkdownLinkParser.headingText(inline) };
        });
        expect(h.canon).toBe(h.dom);
        expect(h.dom).toBe('見出しのリンク と  と 彼は"OK"');

        // 画像の alt・リンクの URL の色（属性 = 文字 — 元の md の文字のまま）
        await expectRoundtripAndSave(page, '![<span style="color:#ef4444">赤</span>](images/a.png) と [x](<span style="color:#3b82f6">u</span>)', () => {});
        expect(await attrsOf(page, '![<span style="color:#ef4444">赤</span>](images/a.png)\n', 'img', ['alt'])).toEqual([['<span style="color:#ef4444">赤</span>']]);

        // コードブロックの言語の "
        await expectRoundtripAndSave(page, '```js"x\ncode\n```', () => {});
        expect(await attrsOf(page, '```js"x\ncode\n```\n', 'pre', ['data-lang'])).toEqual([['js"x']]);
    });

    test('TC-MIR-13 title のあるリンクを開くと、開く口（host の openLink）には URL だけが渡る（title の無いリンクと同じ）', async ({ page }) => {
        await page.evaluate(() => (window as any).__testApi.setMarkdown(
            '[タイトルつき](https://example.com/a "説明") と [タイトルなし](https://example.com/a) と [[サブ]](sub.md "説明")\n'));
        const opened = async (text: string) => {
            await page.evaluate(() => { (window as any).__testApi.messages.length = 0; });
            await page.locator('#editor a', { hasText: text }).click();
            await expect.poll(() => page.evaluate(() => (window as any).__testApi.messages.filter((m: any) => m.type === 'openLink').length)).toBe(1);
            return page.evaluate(() => (window as any).__testApi.messages.filter((m: any) => m.type === 'openLink').map((m: any) => m.href));
        };
        expect(await opened('タイトルつき')).toEqual(['https://example.com/a']);
        expect(await opened('タイトルなし')).toEqual(['https://example.com/a']);
        expect(await opened('サブ')).toEqual(['sub.md']);
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// 7. 文字だけの入れ子の書式
// ═══════════════════════════════════════════════════════════════════════════

test.describe('7. 入れ子の書式', () => {
    test.beforeEach(async ({ page }) => { await openEditor(page); });

    // 画面に印（* ~~）の文字が出ない
    const noMarks = (e: { text: string }) => { expect(e.text).not.toMatch(/\*|~~/); };

    test('TC-MIR-14 入れ子の書式の往復が元と同じ・保存の口・開き直した画面 / 前の書き出しが書いた形は変えない / 読み直すと変わる入れ子は使わない', async ({ page }) => {
        await expectRoundtripAndSave(page, '**太字の中の *斜体* も**', (e) => {
            noMarks(e);
            expect(e.html).toContain('<strong>太字の中の <em>斜体</em> も</strong>');
        });
        await expectRoundtripAndSave(page, '*斜体の中の **太字** も* と ~~消しの中の **太字** も~~ と **太字の中の ~~消し~~ も** と **外 *中 ~~深~~ 中* 外**', (e) => {
            noMarks(e);
            expect(e.html).toContain('<em>斜体の中の <strong>太字</strong> も</em>');
            expect(e.html).toContain('<del>消しの中の <strong>太字</strong> も</del>');
            expect(e.html).toContain('<strong>太字の中の <del>消し</del> も</strong>');
            expect(e.html).toContain('<strong>外 <em>中 <del>深</del> 中</em> 外</strong>');
        });
        // リンク・コード・色を挟む入れ子・外と同じ所で始まる / 終わる内側（***a*b**・**a *b***）
        // （1 つの行に *** が 2 つあると読み取りの正規表現が *** と *** を組にするので、行を分ける）
        await expectRoundtripAndSave(page, '**a [x](u) *b* `c` d** と **<span style="color:#ef4444">赤</span>と *斜体***', (e) => {
            noMarks(e);
            expect(e.html).toContain('<strong>a <a href="u">x</a> <em>b</em> <code>c</code> d</strong>');
            expect(e.html).toContain('<strong><span style="color:#ef4444">赤</span>と <em>斜体</em></strong>');
        });
        await expectRoundtripAndSave(page, '***a*b** と 前', (e) => {
            noMarks(e);
            expect(e.html).toContain('<strong><em>a</em>b</strong>');
        });
        // 段落以外の塊（リスト — 項目の中の改行の続きの行も・見出し・引用・表）
        for (const md of [
            '- **項目の *斜体* も**\n- [ ] *a **b** c*\n\n1. ~~a **b** c~~',
            '- **項目の *斜体* も**\n  続きの行 *a **b** c*\n- 次',
            '## **見出しの *斜体* も**',
            '> **引用の *斜体* も**\n> 2 行目 *a ~~b~~ c*',
            '| **セルの *斜体* も** | *a **b** c* |\n| --- | --- |\n| x | y |',
        ]) {
            await expectRoundtripAndSave(page, md, noMarks);
        }

        // ツールバー・Cmd+I / Cmd+B と同じ関数で、書式の中の言葉に書式を付ける → 入れ子のまま保存
        const applied = await page.evaluate(() => {
            const api = (window as any).__testApi;
            const out: string[] = [];
            for (const c of [
                { md: '**太字の中の 斜体 も**\n', word: '斜体', fmt: 'em' },
                { md: '*斜体の中の 太字 も*\n', word: '太字', fmt: 'strong' },
                { md: '**太字の中の 消し も**\n', word: '消し', fmt: 'del' },
            ]) {
                api.setMarkdown(c.md);
                const ed = document.getElementById('editor')!;
                ed.focus();
                const t = ed.querySelector('p')!.firstChild!.firstChild as Text;
                const i = t.textContent!.indexOf(c.word);
                const range = document.createRange();
                range.setStart(t, i);
                range.setEnd(t, i + c.word.length);
                const s = window.getSelection()!;
                s.removeAllRanges();
                s.addRange(range);
                api.applyInlineFormat(c.fmt);
                out.push(api.getMarkdown());
            }
            return out;
        });
        expect(applied).toEqual(['**太字の中の *斜体* も**\n', '*斜体の中の **太字** も*\n', '**太字の中の ~~消し~~ も**\n']);

        // 前の書き出しが書いた形（書式の変わり目ごとに閉じて開き直す — 読み直すと別々の要素）は往復で変えない
        for (const md of [
            '**<span style="color:#ef4444">赤</span>****と**\n',
            '~~a~~~~**b**~~~~c~~\n',
            '**a**~~**b**~~**c**\n',
            '***a*****b**\n',
            '**a** *b*\n',
            // 前の書き出しが入れ子の書式を崩して書いたもの（読み取りが印を取り違えて中身の無い要素ができる）
            '**太字の中の *****斜体***** も**\n',
            '**a*****b***\n',
            '*斜体の中の ****太字**** も*\n',
        ]) {
            const r = await roundtrip(page, md);
            expect(r.out, `前の書き方のまま: ${JSON.stringify(md)}`).toBe(md);
        }

        // 入れ子で書くと読み取りが取り違える並び（斜体の中の太字が斜体と同じ所で始まる）は今までどおりの書き方（開き直しても変わらない）
        const tangled = await page.evaluate(() => {
            document.getElementById('editor')!.innerHTML = '<p><em><strong>x</strong>y</em></p>';
            return (window as any).__testApi.getMarkdown();
        });
        expect(tangled).toBe('***x****y*\n');
        expect((await roundtrip(page, tangled)).out).toBe(tangled);
        // 文字の * を含む並び: 入れ子で書くと（~~***b**~~）開き直したときに文字の * が太字に入る（同じ md に戻っても書式が違う）→
        // 今までどおりの書き方（文字の * は取り消し線だけ）
        const literal = await page.evaluate(() => {
            const ed = document.getElementById('editor')!;
            ed.innerHTML = '<p><del>*<strong>b</strong></del></p>';
            const md = (window as any).__testApi.getMarkdown();
            (window as any).__testApi.setMarkdown(md);
            return { md, html: ed.querySelector('p')!.innerHTML };
        });
        expect(literal.md).toBe('~~*~~~~**b**~~\n');
        expect(literal.html).toBe('<del>*</del><del><strong>b</strong></del>');
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// 8. ` を含むインラインのコード（行の頭でもコードブロックにならない）
// ═══════════════════════════════════════════════════════════════════════════

test.describe('8. ` を含むインラインのコード', () => {
    test.beforeEach(async ({ page }) => { await openEditor(page); });

    test('TC-MIR-15 ` を含むインラインのコード: 往復・段落のまま（コードブロックにならない）・保存の口・開き直した画面', async ({ page }) => {
        // 段落の頭（前は ``` で書き、開き直すとコードブロックになっていた）
        await expectRoundtripAndSave(page, '`` `x` を使う ``', (e) => {
            expect(e.html).toMatch(/^<p><code>`x` を使う<\/code><\/p>/);
            expect(e.html).not.toContain('<pre');
        });
        // 中に `` だけ（1 つで囲む）・行の中・前後が `
        await expectRoundtripAndSave(page, '` a``b ` と 前 `` `x` `` 後 と `` `x `` と `` x` ``', (e) => {
            expect(Array.from(e.html.matchAll(/<code>([^<]*)<\/code>/g)).map((m) => m[1])).toEqual(['a``b', '`x`', '`x', 'x`']);
        });
        // ほかの塊・リンクの文字・添付の文字
        for (const md of [
            '- `` `x` を使う ``\n- [ ] ` a``b `',
            '# `` `x` `` の見出し',
            '> `` `x` を使う ``',
            '| `` a`b `` | `` `|` `` |\n| --- | --- |\n| x | y |',
            '[`` `x` ``](u) と [📎 `` a`b ``.pdf](files/x.pdf)',
        ]) {
            await expectRoundtripAndSave(page, md, (e) => { expect(e.html).not.toContain('<pre'); });
        }
        // 画面で作ったコード（段落の頭のコード）の書き出し → 開き直しても段落のコード
        const written = await page.evaluate(() => {
            document.getElementById('editor')!.innerHTML = '<p><code>`x` を使う</code></p><p><code>a`b</code> と <code>``c``</code></p>';
            return (window as any).__testApi.getMarkdown();
        });
        expect(written).toBe('`` `x` を使う ``\n`` a`b `` と ` ``c`` `\n');
        const reopened = await roundtrip(page, written);
        expect(reopened.out).toBe(written);
        expect(reopened.html).toMatch(/^<p><code>`x` を使う<\/code><\/p><p><code>a`b<\/code> と <code>``c``<\/code><\/p>/);
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// 9. HTML の貼り付け: リンクの中の書式はリンクの外へ
// ═══════════════════════════════════════════════════════════════════════════

test.describe('9. HTML の貼り付け（リンクの中の書式）', () => {
    test.beforeEach(async ({ page }) => { await openEditor(page); });

    /** 文書の末尾の段落（「終わり」）の後ろの空の段落へ外の HTML を貼る（text/x-any-md の無い外からの貼り付け）→ 貼ったあとの md */
    async function pasteHtmlAtEnd(page: Page, html: string) {
        await page.evaluate(() => (window as any).__testApi.setMarkdown('終わり\n'));
        return pasteAtEnd(page, { md: '', plain: 'x', html });
    }

    test('TC-MIR-16 リンクの中の太字・斜体（style の span も）を貼る → 印はリンクの外・貼った画面も開き直した画面も書式つきのリンク', async ({ page }) => {
        const U = 'https://example.com';
        const cases: Array<{ html: string; md: string; sameAsWriter?: boolean }> = [
            { html: `<a href="${U}"><b>x</b></a>`, md: `**[x](${U})**`, sameAsWriter: true },
            { html: `<a href="${U}"><strong>x</strong></a>`, md: `**[x](${U})**`, sameAsWriter: true },
            { html: `<a href="${U}"><em>x</em></a>`, md: `*[x](${U})*`, sameAsWriter: true },
            { html: `<a href="${U}"><b><i>x</i></b></a>`, md: `***[x](${U})***`, sameAsWriter: true },
            { html: `<a href="${U}"><b><code>c</code></b></a>`, md: `**[\`c\`](${U})**`, sameAsWriter: true },
            // Google Docs（太字は style の span）
            { html: `<a href="${U}"><span style="font-weight:700">x</span></a>`, md: `**[x](${U})**` },
            // リンクの外にもう太字がある（二重にしない）・title（[x](url "説明") — 6. の直しで開き直しても残る）
            { html: `<b><a href="${U}"><b>x</b></a></b>`, md: `**[x](${U})**`, sameAsWriter: true },
            { html: `<a href="${U}" title="説明"><b>x</b></a>`, md: `**[x](${U} "説明")**` },
            // リンクの中で書式が変わる → 書式の変わり目でリンクを分ける（書き出しと同じ。共通の書式は外に 1 回）
            { html: `<a href="${U}"><b>Fractal</b> の使い方</a>`, md: `**[Fractal](${U})** [の使い方](${U})` },
            { html: `<a href="${U}"><b>a <i>b</i> c</b></a>`, md: `**[a](${U}) *[b](${U})* [c](${U})**` },
            { html: `<p>前 <a href="${U}"><b>x</b></a> 後</p>`, md: `前 **[x](${U})** 後` },
        ];
        for (const c of cases) {
            const r = await pasteHtmlAtEnd(page, c.html);
            expect(r.md, `貼ったあとの md: ${c.html}`).toBe('終わり\n' + c.md + '\n');
            expect(r.pastedHtml, `貼った画面に印が出ない: ${c.html}`).not.toMatch(/\*/);
            expect(r.pastedHtml).toMatch(/<(strong|em)>(<(strong|em)>)?<a /);
            const reopened = await roundtrip(page, r.md);
            expect(reopened.out, `開き直して往復: ${c.html}`).toBe(r.md);
            expect(reopened.text).not.toMatch(/\*/);
            if (c.sameAsWriter) {
                // 画面で同じ形（<a><b>x</b></a>）を書き出したときと同じ md
                const written = await page.evaluate((h) => {
                    document.getElementById('editor')!.innerHTML = '<p>' + h + '</p>';
                    return (window as any).__testApi.getMarkdown();
                }, c.html);
                expect(written.trim(), `書き出しと同じ: ${c.html}`).toBe(c.md);
            }
        }
        // 書式の無いリンク・画像だけのリンク・ブロックを含むリンクは今までどおり
        for (const c of [
            { html: `<a href="${U}">彼は"OK"と言った</a>`, md: `[彼は"OK"と言った](${U})` },
            { html: `<a href="${U}"><img src="${U}/a.png" alt="pic"></a>`, md: `![pic](${U}/a.png)` },
            { html: `<a href="${U}"><div>block</div></a>`, md: `[block](${U})` },
        ]) {
            const r = await pasteHtmlAtEnd(page, c.html);
            expect(r.md, `今までどおり: ${c.html}`).toBe('終わり\n' + c.md + '\n');
        }
    });
});

test.describe('10. md の中のコピーと貼り付け（4 件の形）', () => {
    test.beforeEach(async ({ page }) => { await openEditor(page); });

    test('TC-MIR-19 ブロックの文字を全部選んだコピー → 貼り付けでも 4 件の形が残る（保存と同じ書き出し）', async ({ page }) => {
        const cases: Array<{ md: string; sel: string }> = [
            { md: '**太字の中の *斜体* も** と `` `x` を使う ``', sel: 'p' },
            { md: '- *斜体の中の **太字** も* と ~~a **b** c~~', sel: 'li' },
            { md: '前 [x](https://example.com "説明") と ![a"b](images/i.png "図") と [彼は"OK"と言った](u) 後', sel: 'p' },
            { md: '> **引用の *斜体* も** と [y](v \'t\')', sel: 'blockquote' },
        ];
        for (const c of cases) {
            const got = await copyBlockText(page, c.md + '\n\n終わり\n', c.sel);
            expect(got.md, `text/x-any-md: ${JSON.stringify(c.md)}`).toBe(c.md);
            const pasted = await pasteAtEnd(page, got);
            expect(pasted.md, `貼ったあとの md: ${JSON.stringify(c.md)}`).toContain('終わり\n' + c.md);
            expect(pasted.pastedHtml).not.toMatch(/\*/);
        }
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// Notes の md・サイドパネルの md・外の変更の取り込み（4 件の形）
// ═══════════════════════════════════════════════════════════════════════════

const MD_ALL2 = [
    '# [見出しのリンク](u "説明") と **太字の中の *斜体* も**',
    '',
    '`` `x` を使う `` は段落の頭のコード',
    '',
    '[彼は"OK"と言った](https://example.com "説明") と ![a"b](images/x.png "図")',
    '',
    '- **項目の *斜体* も** と `` a`b ``',
    '',
    '> *引用の **太字** も*',
    '',
    '```js"x',
    'code',
    '```',
    '',
    '本文の段落',
    '',
    '終わり',
    '',
].join('\n');

test.describe('Notes・サイドパネルの md も同じ（4 件の形）', () => {
    test('TC-MIR-17 Notes の md（notesSaveCurrentMd）・サイドパネルの md（saveSidePanelFile）の保存の口・外の変更の取り込み（3-way）で 4 件の形が残る', async ({ page }) => {
        const NOTES_MAIN = '.markdown-container .editor';
        const openNotes = async () => {
            await page.goto('/standalone-notes.html');
            await page.waitForFunction(() => (window as any).__testApi?.ready);
            await page.evaluate(() => {
                const files = [{ filePath: '/n/doc.md', title: '見出しのリンク と 太字の中の 斜体 も', id: 'doc', kind: 'md' }];
                const structure = { version: 1, rootIds: ['doc'], items: { doc: { type: 'file', id: 'doc', title: '見出しのリンク と 太字の中の 斜体 も', ext: 'md', filePath: '/n/doc.md' } } };
                (window as any).__testApi.initNotesPanel(files, '/n/doc.md', structure);
            });
            await page.evaluate((m) => {
                (window as any).__hostMessageHandler({ type: 'updateData', kind: 'md', markdown: m, filePath: '/n/doc.md', documentBaseUri: '' });
            }, MD_ALL2);
            await page.waitForSelector(`${NOTES_MAIN} h1 a`);
        };
        // Notes の md（メインペイン）
        await openNotes();
        await typeAtEndOfParagraph(page, NOTES_MAIN, '本文の段落', 'を書き換え');
        const notesSaved = await waitSaved(page, 'notesSaveCurrentMd', 'を書き換え');
        expect(notesSaved).toBe(MD_ALL2.replace('本文の段落', '本文の段落を書き換え'));

        // 外の変更の取り込み（基準つきの 3-way）: 書き換えていない画面が 4 件の形を壊して保存しない
        await openNotes();
        await page.evaluate(() => { (window as any).__testApi.messages.length = 0; });
        const ext = MD_ALL2.replace('終わり', '終わり（外から）');
        await page.evaluate(({ md, base }) => {
            (window as any).__hostMessageHandler({
                type: 'updateData', kind: 'md', markdown: md, filePath: '/n/doc.md', documentBaseUri: '',
                externalUpdate: true, externalBase: base,
            });
        }, { md: ext, base: MD_ALL2 });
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
        expect(r.shown, '画面は外の内容').toBe(ext);
        for (const s of r.saves) { expect(s, '保存するなら外の内容と同じ').toBe(ext); }

        // サイドパネルの md（page の md）
        const SP_EDITOR = '.side-panel-iframe-container .editor';
        await page.goto('/standalone-outliner.html');
        await page.waitForFunction(() => (window as any).__testApi?.ready);
        await page.evaluate(() => {
            (window as any).__testApi.initOutliner({
                version: 1, rootIds: ['nP'],
                nodes: { nP: { id: 'nP', parentId: null, children: [], text: '見出しのリンク と 太字の中の 斜体 も', tags: [], isPage: true, pageId: 'pP' } },
            });
        });
        await page.evaluate((md) => {
            (window as any).__hostMessageHandler({ type: 'openSidePanel', markdown: md, filePath: '/note1/pP.md', fileName: 'pP.md', toc: [], documentBaseUri: '' });
        }, MD_ALL2);
        await page.waitForSelector(`${SP_EDITOR} h1 a`);
        await typeAtEndOfParagraph(page, SP_EDITOR, '本文の段落', 'を書き換え');
        const spSaved = await waitSaved(page, 'saveSidePanelFile', 'を書き換え');
        expect(spSaved).toBe(MD_ALL2.replace('本文の段落', '本文の段落を書き換え'));
    });

    test('TC-MIR-18 サイドパネルの目次: " を含む見出しの title・アンカーが切れない（属性の " を escape）', async ({ page }) => {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { extractToc } = require('../../src/shared/toc-utils');
        const MD = '# 彼は"OK"と言った\n\n本文\n\n## a "b" c\n';
        await page.goto('/standalone-outliner.html');
        await page.waitForFunction(() => (window as any).__testApi?.ready);
        await page.evaluate(() => {
            (window as any).__testApi.initOutliner({
                version: 1, rootIds: ['nP'],
                nodes: { nP: { id: 'nP', parentId: null, children: [], text: '彼は"OK"と言った', tags: [], isPage: true, pageId: 'pP' } },
            });
        });
        await page.evaluate((md) => {
            (window as any).__hostMessageHandler({ type: 'openSidePanel', markdown: md, filePath: '/note1/pP.md', fileName: 'pP.md', toc: [], documentBaseUri: '' });
        }, MD);
        await page.waitForSelector('.side-panel-iframe-container .editor h1');
        await page.evaluate((md) => {
            (window as any).__hostMessageHandler({ type: 'sidePanelMessage', data: { type: 'update', content: md, filePath: '/note1/pP.md' } });
        }, MD);
        await page.waitForFunction(() => document.querySelectorAll('.side-panel-toc-item').length === 2);
        const items = await page.evaluate(() => Array.from(document.querySelectorAll('.side-panel-toc-item')).map((a) => ({
            text: a.textContent, title: a.getAttribute('title'), anchor: (a as HTMLElement).dataset.anchor,
        })));
        const toc = extractToc(MD);
        expect(items).toEqual(toc.map((t: any) => ({ text: t.text, title: t.text, anchor: t.anchor })));
        expect(items[0].title).toBe('彼は"OK"と言った');
    });
});
