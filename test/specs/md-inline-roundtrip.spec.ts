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
 *
 * 2026-12-17（3 回目 — 2 回目の担当が見つけて直していなかった 5 件 + もとからの 2 件）
 * 10. ` と `` の両方を含むインラインのコードを段落の頭に置くと ``` で書かれ（中の列のどれとも違う、いちばん短い列）、開き直すとコードブロックになった
 *     直し: 読み取りを CommonMark のとおりに — ` の列の後ろに ` がある行は囲みのコードの開きではない（正典 MarkdownLinkParser.codeFenceOpen。
 *     md エディタ・host の目次 / H1・MCP の見出し・サイドパネルの目次・クリッパーの H1 が同じ関数）。書き出しは今の形のまま（CommonMark でも段落）。
 *     コードブロックの言語に ` があれば ~~~ で囲む。リストの項目の中のコードブロックの言語も同じ決まり（前は英数字だけ — c++・js"x が文字になった）
 * 11. 読み取りの正規表現の限界で往復で形が変わった並び: ***x**y*（→ ***x****y*）・1 行に *** が 2 つ（***a*b** と **a *b*** — 意味も崩れていた）・
 *     _x_ → *x*・__x__ → **x**。直し: *** のある行は CommonMark の組み方でも読み、書き出しが元の md に戻るほうを使う（前の読み取りで戻る行は
 *     そのまま）。_ の印は data-md-underscore に持ち、書き出しは読み直して戻るときだけ _ のまま。
 *     決めたこと: 隣り合う同じ書式・同じ色・同じリンク（行き先・title も同じ）の要素は 1 つにまとめて書く（**a****b** → **ab**・[a](u)[b](u) → [ab](u)）
 *     — 画面の文字・書式・リンクの行き先は変わらない（意味が同じ）ので今までどおり
 * 12. HTML の <del> / <s> / <strike> を貼ると ~x~ になり、~ が文字のまま出た → ~~x~~（書き出しと同じ）。中に ``` の行があるコードを貼ると囲みが閉じていた
 * 13. Chrome のウェブクリッパーの変換（chrome-extension/lib/html-md-converter.js）にリンクの中の書式・<del> の直しが届いていなかった → 本体の写し
 *     （scripts/copy-clipper-libs.js — npm run compile が写す）。md の読み取りの決まり（lib/markdown-link-parser.js）も本体の写し
 * 14. Outliner のセルのリンク（outliner-cell.js）の href / title に " を escape せずに入れていた（表示だけ — 属性が切れる）
 * 15. （もとから）タスクの項目の続きの行の字下げが保存で 6 つの空白になった（`- [ ] タスク` の続きの 2 つの空白）→ 元の字下げのまま
 * 16. （もとから）リストの項目の中のコードブロックの言語に " があるとコードブロックにならなかった → 10 の決まり
 *
 * TC-MIR-20  段落の頭の ``` a`b``c ```（リスト・見出し・引用・リンクの文字も）: 往復・段落のまま・保存の口・開き直した画面 / 書き出し /
 *            コードブロックの言語の `（~~~）・リストの中のコードブロックの言語（c++・js"x）/ 今のコードブロックの書き方は変わらない
 * TC-MIR-21  ***x**y*・1 行に *** が 2 つ・*** とリンク / コード / 色 / 取り消し線（段落・リスト・見出し・引用・表）: 往復・保存の口・開き直した画面 /
 *            前の書き方は変えない / 見出しの文字の正典 headingText = 画面の文字
 * TC-MIR-22  _ の印（_x_・__x__・___x___ — 段落・リスト・見出し・引用・表）は _ のまま / _ が印にならない所は * / まとめる決まり
 * TC-MIR-23  host の目次・H1（extractToc・extractFirstH1・setFirstH1・mdExcerpt）・MCP の見出し（scanHeadings）・リンクの複製の所・
 *            サイドパネルの目次（md エディタ・Outliner）・クリッパーの H1 が、md エディタと同じ行を囲みのコードと読む
 * TC-MIR-24  HTML の貼り付け: <del> / <s> / <strike> → ~~x~~・中に ``` のあるコード / クリッパーの変換は本体の写しで、同じ試験が通る
 * TC-MIR-25  Outliner のセルのリンク: href / title に " があっても属性が切れない
 * TC-MIR-26  Notes の md・サイドパネルの md の保存の口・外の変更の取り込み（3-way）・サイドパネルの目次でも 10・11・15・16 の形が残る
 * TC-MIR-27  リストの項目の続きの行の字下げ（タスク・番号・入れ子）は元のまま / 書き出しが項目の行の字下げを変えるときは今までどおり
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

        // 斜体の中の太字が斜体と同じ所で始まる並び: 前は読み取りの正規表現が取り違えるので塊ごとに書いていた（***x****y*）。
        // 2026-12-17 から読み取りが組み方を選べる（TC-MIR-21）ので入れ子のまま書き（***x**y*）、開き直しても同じ
        const tangled = await page.evaluate(() => {
            document.getElementById('editor')!.innerHTML = '<p><em><strong>x</strong>y</em></p>';
            return (window as any).__testApi.getMarkdown();
        });
        expect(tangled).toBe('***x**y*\n');
        const tangledReopened = await roundtrip(page, tangled);
        expect(tangledReopened.out).toBe(tangled);
        expect(tangledReopened.html).toContain('<em><strong>x</strong>y</em>');
        // 前の書き方（***x****y*）も今までどおり（開き直しても変わらない）
        expect((await roundtrip(page, '***x****y*\n')).out).toBe('***x****y*\n');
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

// ═══════════════════════════════════════════════════════════════════════════
// 2026-12-17（3 回目）10. 段落の頭の ``` a`b``c ```（囲みのコードの開きの決まり — CommonMark）
// ═══════════════════════════════════════════════════════════════════════════

const inlineCodes = (html: string) => Array.from(html.matchAll(/<code>([^<]*)<\/code>/g)).map((m) => m[1]);

test.describe('10. 段落の頭の ``` a`b``c ```', () => {
    test.beforeEach(async ({ page }) => { await openEditor(page); });

    test('TC-MIR-20 段落の頭の ``` a`b``c ```: 往復・段落のまま・保存の口・開き直した画面 / 書き出し / コードブロックの言語の `・リストの中のコードブロックの言語', async ({ page }) => {
        // 段落の頭（前は ``` で始まる行を全部コードブロックの開きにしていて、後ろの文書ごとコードブロックになった）
        await expectRoundtripAndSave(page, '``` a`b``c ``` を使う', (e) => {
            expect(e.html).toMatch(/^<p><code>a`b``c<\/code> を使う<\/p>/);
            expect(e.html).not.toContain('<pre');
        });
        // 後ろの見出し・段落は見出し・段落のまま（前はコードブロックに入っていた）
        await expectRoundtripAndSave(page, '``` a`b``c ```\n\n# 後ろの見出し\n\n後ろの段落', (e) => {
            expect(e.html).toMatch(/^<p><code>a`b``c<\/code><\/p>/);
            expect(e.html).toContain('<h1>後ろの見出し</h1>');
            expect(e.html).not.toContain('<pre');
        });
        // ほかの塊（リスト・見出し・引用・リンクの文字）
        for (const md of ['- ``` a`b``c ``` x\n- 次', '# ``` a`b``c ``` の見出し', '> ``` a`b``c ```', '[``` a`b``c ```](u) と後ろ']) {
            await expectRoundtripAndSave(page, md, (e) => {
                expect(inlineCodes(e.html)).toContain('a`b``c');
                expect(e.html).not.toContain('<pre');
            });
        }
        // 画面で作ったコード（中に ` と `` の両方）の書き出し → 開き直しても段落のコード
        const written = await page.evaluate(() => {
            document.getElementById('editor')!.innerHTML = '<p><code>a`b``c</code> と後ろ</p><p>次の段落</p>';
            return (window as any).__testApi.getMarkdown();
        });
        expect(written).toBe('``` a`b``c ``` と後ろ\n次の段落\n');
        const reopened = await roundtrip(page, written);
        expect(reopened.out).toBe(written);
        expect(reopened.html).toMatch(/^<p><code>a`b``c<\/code> と後ろ<\/p><p>次の段落<\/p>/);

        // 今のコードブロックの書き方は変わらない（言語・4 つの列の中の ```・中の行の頭の ``` で始まるインラインのコード・空のコードブロック）
        for (const md of [
            '```js\nconst a = 1;\n```\n',
            '````\n```\ninner\n```\n````\n',
            '````\n``` a`b ``` は中の行\n````\n',
            '```\n\n```\n',
        ]) {
            const r = await roundtrip(page, md);
            expect(r.out, `今の書き方のまま: ${JSON.stringify(md)}`).toBe(md);
            expect(r.html).toContain('<pre');
            expect(r.html).not.toContain('<p><code>');
        }

        // コードブロックの言語に ` → ~~~ で書く（``` の後ろの ` は開きにならない）。~~~ の言語の ` はそのまま
        await expectRoundtripAndSave(page, '~~~a`b\ncode\n~~~', () => {});
        expect(await attrsOf(page, '~~~a`b\ncode\n~~~\n', 'pre', ['data-lang'])).toEqual([['a`b']]);
        const tildeWritten = await page.evaluate(() => {
            (window as any).__testApi.setMarkdown('```js\ncode\n```\n');
            document.querySelector('#editor pre')!.setAttribute('data-lang', 'a`b');
            return (window as any).__testApi.getMarkdown();
        });
        expect(tildeWritten).toBe('~~~a`b\ncode\n~~~\n');
        expect(await attrsOf(page, tildeWritten, 'pre', ['data-lang'])).toEqual([['a`b']]);
        // 中に ~~~ のある行: ~ の列はそれより長く
        const tildeLong = await page.evaluate(() => {
            (window as any).__testApi.setMarkdown('```js\n~~~\n```\n');
            document.querySelector('#editor pre')!.setAttribute('data-lang', 'a`b');
            return (window as any).__testApi.getMarkdown();
        });
        expect(tildeLong).toBe('~~~~a`b\n~~~\n~~~~\n');
        expect((await roundtrip(page, tildeLong)).out).toBe(tildeLong);

        // リストの項目の中のコードブロックの言語（前は英数字だけ — c++・js"x・c# は開き直すとリストの文字になっていた）
        for (const lang of ['c++', 'js"x', 'c#', 'objective-c']) {
            const md = '- 項目\n  ```' + lang + '\n  int a;\n  ```\n- 次';
            await expectRoundtripAndSave(page, md, () => {});
            expect(await attrsOf(page, md + '\n', 'li pre', ['data-lang']), lang).toEqual([[lang]]);
        }
        // リストの項目の中でも ``` の後ろに ` がある行はインラインのコード（囲みのコードの開きではない）
        await expectRoundtripAndSave(page, '- 項目\n  ``` a`b``c ``` は続きの行\n- 次', (e) => {
            expect(e.html).not.toContain('<pre');
            expect(inlineCodes(e.html)).toContain('a`b``c');
        });
        // 閉じの無いリストの中の開き（後ろに浅い行が来て続きの行の文字に戻す所）: 開きの行の文字のまま（前は ``` + 言語に作り直し、
        // ~~~~py が ```py になっていた）
        const unclosed = await roundtrip(page, '- 項目\n  ~~~~py\n  code\n次の段落\n');
        expect(unclosed.out).toBe('- 項目\n  ~~~~py\n  code\n次の段落\n');
        expect(unclosed.html).not.toContain('<pre');
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// 11. *** のある行（読み取りの正規表現が印を取り違える並び）・_ の印
// ═══════════════════════════════════════════════════════════════════════════

test.describe('11. *** のある行・_ の印', () => {
    test.beforeEach(async ({ page }) => { await openEditor(page); });

    // 画面に印（* _ ~~）の文字が出ない
    const noMarks = (e: { text: string }) => { expect(e.text).not.toMatch(/\*|~~|_/); };

    test('TC-MIR-21 ***x**y*・1 行に *** が 2 つ・*** とリンク / コード / 色 / 取り消し線: 往復・保存の口・開き直した画面 / 前の書き方は変えない / 見出しの文字', async ({ page }) => {
        // 斜体の中の太字が斜体と同じ所で始まる（前は ***x****y* に書き換えていた）
        await expectRoundtripAndSave(page, '***x**y*', (e) => {
            noMarks(e);
            expect(e.html).toMatch(/^<p><em><strong>x<\/strong>y<\/em><\/p>/);
        });
        // 1 行に *** が 2 つ（前は最初の *** と最後の *** を組にして、間の「 と 」まで太字・斜体になっていた — 意味も変わっていた）
        await expectRoundtripAndSave(page, '***a*b** と **a *b***', (e) => {
            noMarks(e);
            expect(e.html).toMatch(/^<p><strong><em>a<\/em>b<\/strong> と <strong>a <em>b<\/em><\/strong><\/p>/);
        });
        await expectRoundtripAndSave(page, '**a *b*** と ***c** d* と ***e*f** と ***x**y*', (e) => {
            noMarks(e);
            expect(e.html).toContain('<strong>a <em>b</em></strong> と <em><strong>c</strong> d</em> と <strong><em>e</em>f</strong> と <em><strong>x</strong>y</em>');
        });
        // 取り消し線・リンク・コード・色を挟む
        await expectRoundtripAndSave(page, '~~***a*b**~~ と ~~**a *b***~~ と ***[x](u)**y* と ***`c`**y* と ***<span style="color:#ef4444">赤</span>**y*', (e) => {
            noMarks(e);
            expect(e.html).toContain('<del><strong><em>a</em>b</strong></del>');
            expect(e.html).toContain('<em><strong><a href="u">x</a></strong>y</em>');
            expect(e.html).toContain('<em><strong><code>c</code></strong>y</em>');
            expect(e.html).toContain('<em><strong><span style="color:#ef4444">赤</span></strong>y</em>');
        });
        // 段落以外の塊（リスト・見出し・引用・表のセル）
        for (const md of [
            '- ***x**y*\n- [ ] ***a*b** と **a *b***',
            '## ***x**y* と ***a*b** と **a *b***',
            '> ***x**y* と ***a*b** と **a *b***',
            '| ***x**y* | ***a*b** と **a *b*** |\n| --- | --- |\n| x | y |',
        ]) {
            await expectRoundtripAndSave(page, md, noMarks);
        }

        // 前の書き方（前の読み取りで元に戻る並び — 前の書き出しが書いた塊ごとの形・文字の * を含む並び）は今までどおり
        for (const md of [
            '***x****y*\n', '***a*****b**\n', '**a*****b***\n', '***a*** と ***b***\n', '**太字の中の *****斜体***** も**\n',
            '*斜体の中の ****太字**** も*\n', '~~*~~~~**b**~~\n', '**x**y**\n', 'a *** b\n', '前 ***\n',
        ]) {
            const r = await roundtrip(page, md);
            expect(r.out, `前の書き方のまま: ${JSON.stringify(md)}`).toBe(md);
        }
        // 前の読み取りで戻る行は前の読み取りのまま（画面も同じ）: 文字の * を含む ~~***b**~~ は前と同じく ** の中に文字の * が入る
        const kept = await roundtrip(page, '~~***b**~~\n');
        expect(kept.out).toBe('~~***b**~~\n');
        expect(kept.html).toMatch(/^<p><del><strong>\*b<\/strong><\/del><\/p>/);

        // 見出しの文字の正典 headingText（host・MCP の見出しの文字）= 画面の見出しの文字（どちらの組み方でも印の文字は同じ）
        // 後ろの 2 つ: CommonMark の組み方だと文字のまま残る * が前の読み取りと違う行（画面の文字が変わるので前の読み取りのまま）
        const corpus = ['***x**y*', '***a*b** と **a *b***', '***[x](u)**y* と ***`c`**y*', '**a *b*** と ***c***', '~~***a*b**~~ と ~~**a *b***~~',
            '****`b`「*', 'a**`c#`***** `foo`**  *****'];
        const rows = await page.evaluate((list) => {
            const api = (window as any).__testApi;
            return list.map((inline: string) => {
                api.setMarkdown('# ' + inline + '\n');
                const h1 = document.querySelector('#editor h1');
                return { inline, dom: h1 ? (h1.textContent || '').trim() : null, canon: (window as any).MarkdownLinkParser.headingText(inline) };
            });
        }, corpus);
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const parser = require('../../src/shared/markdown-link-parser.js');
        rows.forEach((r: any, i: number) => {
            if (i < 5) { expect(r.dom).not.toMatch(/\*/); }
            expect(r.canon, `headingText(${JSON.stringify(r.inline)})`).toBe(r.dom);
            expect(parser.headingText(r.inline)).toBe(r.dom);
        });
    });

    test('TC-MIR-22 _ の印（_x_・__x__・___x___）は _ のまま / _ が印にならない所は * / まとめる決まり', async ({ page }) => {
        await expectRoundtripAndSave(page, '_斜体_ と __太字__ と ___両方___ と あ_い_う', (e) => {
            noMarks(e);
            expect(e.html).toMatch(/<em[^>]*>斜体<\/em> と <strong[^>]*>太字<\/strong> と <strong[^>]*><em[^>]*>両方<\/em><\/strong> と あ<em[^>]*>い<\/em>う/);
        });
        await expectRoundtripAndSave(page, '_a **b** c_ と **a _b_ c** と __a__**b** と _x_*y*', (e) => {
            noMarks(e);
            expect(e.html).toMatch(/<em[^>]*>a <strong>b<\/strong> c<\/em>/);
            expect(e.html).toMatch(/<strong>a <em[^>]*>b<\/em> c<\/strong>/);
        });
        // 段落以外の塊（リスト・見出し・引用・表のセル）
        for (const md of [
            '- _項目_\n- [ ] __タスク__\n\n1. ___番号___',
            '# _見出し_ と __太字__',
            '> _引用_ と __太字__\n> 2 行目 ___両方___',
            '| _x_ | __y__ |\n| --- | --- |\n| a _b_ c | ___z___ |',
        ]) {
            await expectRoundtripAndSave(page, md, noMarks);
        }
        // 文字の _（snake_case・前後が英数字）は文字のまま
        for (const md of ['snake_case_word と file_name.png\n', 'a_x_b と _x_y\n']) {
            const r = await roundtrip(page, md);
            expect(r.out).toBe(md);
            expect(r.html).not.toContain('<em');
        }
        // _ の印で読んだ斜体の前後に英数字が付いた（書き換えで _ が印にならなくなった）ときは今までどおり * で書く（書式を落とさない）
        const edited = await page.evaluate(() => {
            const api = (window as any).__testApi;
            api.setMarkdown('x _b_ y\n');
            const p = document.querySelector('#editor p')!;
            p.innerHTML = p.innerHTML.replace('x ', 'x').replace(' y', 'y');   // 前後の空白を消した（x<em>b</em>y）
            return api.getMarkdown();
        });
        expect(edited).toBe('x*b*y\n');
        expect((await roundtrip(page, edited)).html).toMatch(/^<p>x<em>b<\/em>y<\/p>/);
        // ツールバーで付けた斜体・太字は今までどおり * / **
        const toolbar = await page.evaluate(() => {
            const api = (window as any).__testApi;
            api.setMarkdown('前 ことば 後\n');
            const ed = document.getElementById('editor')!;
            ed.focus();
            const t = ed.querySelector('p')!.firstChild as Text;
            const r = document.createRange();
            r.setStart(t, 2);
            r.setEnd(t, 5);
            const s = window.getSelection()!;
            s.removeAllRanges();
            s.addRange(r);
            api.applyInlineFormat('em');
            return api.getMarkdown();
        });
        expect(toolbar).toBe('前 *ことば* 後\n');

        // まとめる決まり（決めたこと）: 隣り合う同じ書式・同じ色・同じリンク（行き先・title も同じ）の要素は 1 つにまとめて書く。
        // 画面の文字・書式・リンクの行き先は変わらない（意味が同じ）。_ と * の違う印の要素はまとめない（__a__**b**）
        const merged = [
            { md: '**a****b**\n', out: '**ab**\n' },
            { md: '*a**b*\n', out: '*ab*\n' },
            { md: '~~a~~~~b~~\n', out: '~~ab~~\n' },
            { md: '<span style="color:#ef4444">a</span><span style="color:#ef4444">b</span>\n', out: '<span style="color:#ef4444">ab</span>\n' },
            { md: '[a](u)[b](u)\n', out: '[ab](u)\n' },
        ];
        for (const m of merged) {
            const before = await roundtrip(page, m.md);
            expect(before.out, `まとめる: ${JSON.stringify(m.md)}`).toBe(m.out);
            const after = await roundtrip(page, m.out);
            expect(after.text).toBe(before.text);
            expect(after.out).toBe(m.out);
        }
        // 行き先・title・subpage が違うリンク、色が違う span はまとめない
        for (const md of ['[a](u)[b](v)\n', '[a](u "t")[b](u)\n', '[[a]](s.md)[b](s.md)\n', '<span style="color:#ef4444">a</span><span style="color:#3b82f6">b</span>\n']) {
            expect((await roundtrip(page, md)).out, `まとめない: ${JSON.stringify(md)}`).toBe(md);
        }
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// 10. の続き: 見出しを md から読む所（host・MCP・webview の目次・クリッパー）も同じ行を囲みのコードと読む
// ═══════════════════════════════════════════════════════════════════════════

// 囲みのコードの決まりで見出しの読み方が分かれる文書（前は「``` で始まる行」で開き / 閉じを切り替えていた）
const FENCE_DOCS = [
    '``` a`b``c ``` を使う\n\n# 見出し A\n\n本文\n\n## 見出し B\n',
    '前の段落\n``` a`b ``` と ``` c ```\n\n# 後ろの H1\n',
    '~~~\n# 中の見出し\n~~~\n\n# 外の見出し\n',
    '````\n```\n# 中\n```\n````\n\n# 外\n',
    '```js\n# 中\n```js\n# まだ中\n```\n\n# 外\n',
    '# 最初\n\n```\n# 中\n```\n\n## 次\n\n``` a`b``c ```\n\n### 最後\n',
    '```\n# 閉じの無い開きの中\n',
];

test('TC-MIR-23 host の目次・H1・抜き出し・MCP の見出し・リンクの複製の所・Outliner のサイドパネルの目次・クリッパーの H1 が、md エディタと同じ行を囲みのコードと読む', async ({ page }) => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { extractToc } = require('../../src/shared/toc-utils');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { extractFirstH1, setFirstH1 } = require('../../src/shared/md-h1-utils');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { mdExcerpt } = require('../../src/shared/notes-canvas-host');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const parser = require('../../src/shared/markdown-link-parser.js');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const clipper = require('../../chrome-extension/lib/folder-registry.js');

    // md エディタの見出し（本文の h1〜h6 — 画面に出る見出し）
    await openEditor(page);
    const editorHeadings = await page.evaluate((docs) => docs.map((md: string) => {
        (window as any).__testApi.setMarkdown(md);
        return Array.from(document.querySelectorAll('#editor > h1, #editor > h2, #editor > h3, #editor > h4, #editor > h5, #editor > h6'))
            .map((h) => ({ level: Number(h.tagName.slice(1)), text: (h.textContent || '').trim() }));
    }), FENCE_DOCS);
    expect(editorHeadings[0]).toEqual([{ level: 1, text: '見出し A' }, { level: 2, text: '見出し B' }]);
    expect(editorHeadings[2]).toEqual([{ level: 1, text: '外の見出し' }]);
    expect(editorHeadings[6]).toEqual([]);

    for (let i = 0; i < FENCE_DOCS.length; i++) {
        const md = FENCE_DOCS[i];
        const want = editorHeadings[i];
        const firstH1 = want.find((h: any) => h.level === 1);
        expect(extractToc(md).map((t: any) => ({ level: t.level, text: t.text })), `extractToc: ${JSON.stringify(md)}`).toEqual(want);
        expect(extractFirstH1(md), `extractFirstH1: ${JSON.stringify(md)}`).toBe(firstH1 ? firstH1.text : null);
        expect(clipper.extractFirstH1FromMd(md), `クリッパーの H1: ${JSON.stringify(md)}`).toBe(firstH1 ? firstH1.text : null);
        // CRLF の md も囲みのコードの行は同じ（host は \n で割る — 行の末の \r）・H1 も同じ
        expect(parser.codeFenceLineFlags(md.replace(/\n/g, '\r\n').split('\n')), `codeFenceLineFlags CRLF: ${JSON.stringify(md)}`)
            .toEqual(parser.codeFenceLineFlags(md.split('\n')));
        expect(extractFirstH1(md.replace(/\n/g, '\r\n')), `extractFirstH1 CRLF: ${JSON.stringify(md)}`).toBe(firstH1 ? firstH1.text : null);
    }
    // ツリーの題 → H1（setFirstH1）: 書き換えるのは md エディタが H1 に描く行（前は囲みの中の ```js で外に出たとみなし、中の行を書き換えた）
    expect(setFirstH1(FENCE_DOCS[4], '新しい題')).toBe(FENCE_DOCS[4].replace('# 外', '# 新しい題'));
    // 抜き出し（キャンバスのカード）: 段落の頭のコードの後ろの文字も出る（前はコードブロックの中とみなして何も出なかった）
    expect(mdExcerpt(FENCE_DOCS[0])).toContain('本文');
    expect(mdExcerpt(FENCE_DOCS[2])).not.toContain('中の見出し');
    // リンクの複製の所（md エディタの右クリックの Duplicate・MCP — 正典 insertDuplicateLink）: 画面がリンクに描く行のリンクは見える
    expect(parser.findVisibleLink('``` a`b``c ```\n\n[リンク](u)\n', 'u', 0)).not.toBeNull();
    expect(parser.findVisibleLink('```\n[コードの中](u)\n```\n', 'u', 0)).toBeNull();
    // 正典の決まり（開き・閉じ）
    expect(parser.codeFenceOpen('``` a`b``c ```')).toBeNull();
    expect(parser.codeFenceOpen('```js')).toMatchObject({ char: '`', length: 3, info: 'js' });
    expect(parser.codeFenceOpen('~~~a`b')).toMatchObject({ char: '~', length: 3, info: 'a`b' });
    expect(parser.codeFenceOpen('  ```js')).toBeNull();
    expect(parser.codeFenceOpen('  ```js', 3)).toMatchObject({ indent: 2 });
    expect(parser.isCodeFenceClose('````', { char: '`', length: 3 })).toBe(true);
    expect(parser.isCodeFenceClose('```js', { char: '`', length: 3 })).toBe(false);
    expect(parser.isCodeFenceClose('~~~', { char: '`', length: 3 })).toBe(false);

    // Outliner のサイドパネルの目次（webview の updateSidePanelTocFromMarkdown — 正典 codeFenceLineFlags）= host の extractToc
    await page.goto('/standalone-outliner.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    await page.evaluate(() => {
        (window as any).__testApi.initOutliner({
            version: 1, rootIds: ['nP'],
            nodes: { nP: { id: 'nP', parentId: null, children: [], text: '見出し A', tags: [], isPage: true, pageId: 'pP' } },
        });
    });
    await page.evaluate((md) => {
        (window as any).__hostMessageHandler({ type: 'openSidePanel', markdown: md, filePath: '/note1/pP.md', fileName: 'pP.md', toc: [], documentBaseUri: '' });
    }, FENCE_DOCS[0]);
    await page.waitForSelector('.side-panel-iframe-container .editor h1');
    // H1 の文字を変えた md（段落の頭のコードの後ろの H1）→ 目次も、ページの node の文字（H1 → node の同期 — 同じ正典で H1 を読む）も変わる
    // （前は段落の頭のコードの行から後ろを囲みのコードの中とみなし、目次は空・H1 の変更が node に届かなかった）
    for (const md of [FENCE_DOCS[0].replace('# 見出し A', '# 見出し A2'), FENCE_DOCS[5]]) {
        await page.evaluate((m) => {
            (window as any).__hostMessageHandler({ type: 'sidePanelMessage', data: { type: 'update', content: m, filePath: '/note1/pP.md' } });
        }, md);
        const want = extractToc(md).map((t: any) => t.text);
        expect(want.length).toBeGreaterThan(0);
        await page.waitForFunction((w) => Array.from(document.querySelectorAll('.side-panel-toc-item')).map((a) => a.textContent).join('\n') === w.join('\n'), want);
        if (md.indexOf('見出し A2') !== -1) {
            await expect.poll(() => page.evaluate(() => (window as any).__testApi.getModel().getNode('nP').text)).toBe('見出し A2');
        }
    }
});

test('TC-MIR-23b MCP（plugin の server — 本番と同じ道）: fractal_get の h1・headings も md エディタと同じ見出し', async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { McpTestClient, MCP_SERVER } = require('../utils/mcp-client');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require('fs');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const os = require('os');
    expect(fs.existsSync(MCP_SERVER), 'plugin/server/server.mjs が無い（npm run compile か node agent-capability/server-src/build.mjs）').toBe(true);
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mir-mcp-'));
    // HOME も一時のフォルダ（利用者の ~/.fractal に書かない）
    const c = new McpTestClient({ HOME: root, FRACTAL_TRASH_DIR: path.join(root, '_trash') });
    try {
        await c.init();
        const expected = [
            { h1: '見出し A', headings: [{ level: 1, text: '見出し A' }, { level: 2, text: '見出し B' }] },
            { h1: '後ろの H1', headings: [{ level: 1, text: '後ろの H1' }] },
            { h1: '外の見出し', headings: [{ level: 1, text: '外の見出し' }] },
            { h1: '外', headings: [{ level: 1, text: '外' }] },
            { h1: '外', headings: [{ level: 1, text: '外' }] },
            { h1: '最初', headings: [{ level: 1, text: '最初' }, { level: 2, text: '次' }, { level: 3, text: '最後' }] },
        ];
        for (let i = 0; i < expected.length; i++) {
            const dir = path.join(root, 'n' + i);
            fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(path.join(dir, 'outline.note'), JSON.stringify({
                version: 1, rootIds: ['doc'], items: { doc: { type: 'file', id: 'doc', title: expected[i].h1, ext: 'md' } }, noteTitle: 'n' + i,
            }));
            fs.writeFileSync(path.join(dir, 'doc.md'), FENCE_DOCS[i]);
            const r = await c.call('fractal_get', { path: path.join(dir, 'doc.md') });
            expect(r.isError, r.text).toBe(false);
            expect({ h1: r.json.h1, headings: r.json.headings.map((h: any) => ({ level: h.level, text: h.text })) }, JSON.stringify(FENCE_DOCS[i])).toEqual(expected[i]);
        }
    } finally {
        c.close();
        fs.rmSync(root, { recursive: true, force: true });
    }
});

// ═══════════════════════════════════════════════════════════════════════════
// 12・13. HTML の貼り付けの取り消し線・コードブロック / Chrome のウェブクリッパーの変換（本体の写し）
// ═══════════════════════════════════════════════════════════════════════════

// 貼り付けの変換の試験（本体の貼り付けとクリッパーで同じものを通す）: HTML → md
const CONVERTER_CASES: Array<{ html: string; md: string }> = [
    // 取り消し線（前は ~x~ — Fractal では ~ が文字のまま出た）
    { html: '<del>x</del>', md: '~~x~~' },
    { html: '<s>x</s>', md: '~~x~~' },
    { html: '<strike>x</strike>', md: '~~x~~' },
    { html: '<p>前 <del>消し</del> 後</p>', md: '前 ~~消し~~ 後' },
    { html: '<del><b>x</b></del>', md: '~~**x**~~' },
    // リンクの中の書式はリンクの外（2 回目の直し — クリッパーには届いていなかった）
    { html: '<a href="https://example.com"><b>x</b></a>', md: '**[x](https://example.com)**' },
    { html: '<a href="https://example.com"><del>x</del></a>', md: '~~[x](https://example.com)~~' },
    { html: '<a href="https://example.com"><span style="font-weight:700">x</span></a>', md: '**[x](https://example.com)**' },
    { html: '<a href="https://example.com"><b>a <i>b</i> c</b></a>', md: '**[a](https://example.com) *[b](https://example.com)* [c](https://example.com)**' },
];

test.describe('16. 打ってすぐの書式（space / Enter — 2026-12-17 ユーザー指摘）', () => {
    /** 空の md に打って key（Space / Enter）→ 続けて after を打つ。画面・保存した md・開き直した画面・もう一度保存した md */
    async function typeAndReopen(page: Page, typed: string, key: string, after: string) {
        await openEditor(page);
        await page.evaluate(() => (window as any).__testApi.setMarkdown(''));
        await page.click('#editor');
        await page.keyboard.type(typed);
        await page.keyboard.press(key);
        await page.keyboard.type(after);
        return page.evaluate(() => {
            const api = (window as any).__testApi;
            const ed = document.getElementById('editor')!;
            const strip = (h: string) => h.replace(/\u200B/g, '');
            const html1 = strip(ed.querySelector('p')!.innerHTML);
            const md = api.getMarkdown();
            api.setMarkdown(md);
            const html2 = strip(ed.querySelector('p')!.innerHTML);
            return { html1, md, html2, md2: api.getMarkdown() };
        });
    }

    test('TC-MIR-28 _斜体_・__太字__・***太字斜体***・___太字斜体___ も *斜体*・**太字** と同じく space / Enter で書式になる（前後の印が文字で残らない・続けて打った文字は書式の外）。保存は打った印のまま、開き直しても同じ画面', async ({ page }) => {
        const cases: Array<[string, string]> = [
            ['_斜体_', '<em data-md-underscore="">斜体</em>あと'],
            ['__太字__', '<strong data-md-underscore="">太字</strong>あと'],
            ['***太字斜体***', '<strong><em>太字斜体</em></strong>あと'],
            ['___太字斜体___', '<strong data-md-underscore=""><em data-md-underscore="">太字斜体</em></strong>あと'],
            ['*斜体*', '<em>斜体</em>あと'],
            ['**太字**', '<strong>太字</strong>あと'],
        ];
        for (const key of ['Space', 'Enter']) {
            for (const [typed, html] of cases) {
                const r = await typeAndReopen(page, typed, key, 'あと');
                const what = `${key} ${typed}`;
                expect(r.html1, `${what}: 画面`).toBe(html);
                expect(r.md, `${what}: 保存`).toBe(`${typed}あと\n`);
                expect(r.html2, `${what}: 開き直した画面`).toBe(html);
                expect(r.md2, `${what}: もう一度保存`).toBe(r.md);
            }
        }
    });

    test('TC-MIR-28 _ の印の後ろに英数字を続けて打つと、保存は * の印（_x_text は書式にならない — 開き直しても斜体のまま）。英数字にはさまれた _（a_b_c・snake_case）は書式にしない。印とカーソルの間にあった文字の後ろで続けて打てる', async ({ page }) => {
        let r = await typeAndReopen(page, '_italic_', 'Space', 'text');
        expect(r.md).toBe('*italic*text\n');
        expect(r.html2).toBe('<em>italic</em>text');
        r = await typeAndReopen(page, '__bold__', 'Space', 'text');
        expect(r.md).toBe('**bold**text\n');
        expect(r.html2).toBe('<strong>bold</strong>text');
        r = await typeAndReopen(page, 'a_b_c', 'Space', 'x');
        expect(r.html1).toBe('a_b_c x');
        expect(r.md).toBe('a_b_c x\n');
        r = await typeAndReopen(page, 'snake_case_name', 'Space', 'x');
        expect(r.md).toBe('snake_case_name x\n');
        // **a** の後ろに b を打ってから space: **a** が太字になり、カーソルは b の後ろのまま（続けて打った c は b の後ろ）
        r = await typeAndReopen(page, '**a**b', 'Space', 'c');
        expect(r.html1).toBe('<strong>a</strong>bc');
        expect(r.md).toBe('**a**bc\n');
    });
});

test.describe('17. 行の頭が書式の行で、行の頭の印を打って space（2026-12-17 ユーザー指摘）', () => {
    test('TC-MIR-29 **sss**・*sss*・[sss](u) の行の頭で # / ## / - / 1. / > を打って space → 印が書式の中に入っても外して見出し・リスト・引用に（書式は残る — 前は # **#sss** になった）', async ({ page }) => {
        const lines: Array<[string, string]> = [['**sss**', '**sss**'], ['*sss*', '*sss*'], ['[sss](https://example.com/)', '[sss](https://example.com/)']];
        const marks: Array<[string, string]> = [['#', '# '], ['##', '## '], ['-', '- '], ['1.', '1. '], ['>', '> ']];
        for (const [md, inner] of lines) {
            for (const [typed, prefix] of marks) {
                await openEditor(page);
                await page.evaluate((m) => (window as any).__testApi.setMarkdown(m + '\n'), md);
                await page.evaluate(() => {
                    const p = document.querySelector('#editor p')!;
                    const r = document.createRange(); r.setStart(p, 0); r.collapse(true);
                    const s = window.getSelection()!; s.removeAllRanges(); s.addRange(r);
                    (document.getElementById('editor') as HTMLElement).focus();
                });
                await page.keyboard.type(typed);
                await page.keyboard.press('Space');
                const out = await page.evaluate(() => (window as any).__testApi.getMarkdown());
                expect(out.split('\n')[0], `${md} の頭で ${typed} + space`).toBe(prefix + inner);
            }
        }
    });
});

test.describe('12. HTML の貼り付け（取り消し線・コードブロック）', () => {
    test.beforeEach(async ({ page }) => { await openEditor(page); });

    async function pasteHtml(page: Page, html: string) {
        await page.evaluate(() => (window as any).__testApi.setMarkdown('終わり\n'));
        return pasteAtEnd(page, { md: '', plain: 'x', html });
    }

    test('TC-MIR-24 <del> / <s> / <strike> → ~~x~~・中に ``` のあるコード / クリッパーの変換は本体の写しで、同じ試験が通る', async ({ page }) => {
        for (const c of CONVERTER_CASES) {
            const r = await pasteHtml(page, c.html);
            expect(r.md, `貼ったあとの md: ${c.html}`).toBe('終わり\n' + c.md + '\n');
            expect(r.pastedHtml, `貼った画面に印が出ない: ${c.html}`).not.toMatch(/~|\*/);
            const reopened = await roundtrip(page, r.md);
            expect(reopened.out, `開き直して往復: ${c.html}`).toBe(r.md);
            expect(reopened.text).not.toMatch(/~|\*/);
        }
        const del = await pasteHtml(page, '<p>前 <del>消し</del> 後</p>');
        expect(del.pastedHtml).toContain('<del>消し</del>');

        // 中に ``` の行があるコード（前は ``` で囲み、そこで閉じていた — 後ろが段落になった）
        const code = await pasteHtml(page, '<pre><code class="language-md">前\n```\n中\n```\n後</code></pre>');
        expect(code.md).toBe('終わり\n````md\n前\n```\n中\n```\n後\n````\n');
        const codeReopened = await roundtrip(page, code.md);
        expect(codeReopened.out).toBe(code.md);
        expect((codeReopened.html.match(/<pre/g) || []).length).toBe(1);

        // クリッパー: 変換（lib/html-md-converter.js）と md の読み取りの決まり（lib/markdown-link-parser.js）は本体のファイルの写し
        // （scripts/copy-clipper-libs.js — npm run compile が写す。写しを直接直さない）
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const fs = require('fs');
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { CLIPPER_COPIES } = require('../../scripts/copy-clipper-libs.js');
        const root = path.resolve(__dirname, '../..');
        expect(CLIPPER_COPIES.map((p: string[]) => p[1])).toEqual(['chrome-extension/lib/html-md-converter.js', 'chrome-extension/lib/markdown-link-parser.js']);
        for (const [from, to] of CLIPPER_COPIES) {
            expect(fs.readFileSync(path.join(root, to), 'utf8'), `${to} は ${from} の写し（node scripts/copy-clipper-libs.js）`).toBe(fs.readFileSync(path.join(root, from), 'utf8'));
        }
        // クリッパーが読み込む所（popup・設定・quick clip の service worker）は md の読み取りの決まりを folder-registry より先に読む
        const ext = path.join(root, 'chrome-extension');
        for (const file of ['popup.html', 'options.html']) {
            const t = fs.readFileSync(path.join(ext, file), 'utf8');
            expect(t.indexOf('lib/markdown-link-parser.js'), file).toBeGreaterThan(-1);
            expect(t.indexOf('lib/markdown-link-parser.js'), file).toBeLessThan(t.indexOf('lib/folder-registry.js'));
        }
        const bg = fs.readFileSync(path.join(ext, 'background.js'), 'utf8');
        expect(bg.indexOf("'lib/markdown-link-parser.js'")).toBeGreaterThan(-1);
        expect(bg.indexOf("'lib/markdown-link-parser.js'")).toBeLessThan(bg.indexOf("'lib/folder-registry.js'"));
        // 拡張のページと同じ順で lib を読み込むと、folder-registry が md の読み取りの決まりを使える（node の require の道でなく global の道）
        const libPage = await page.context().newPage();
        try {
            await libPage.setContent('<!doctype html><html><body></body></html>');
            for (const lib of ['idb.js', 'flat-layout-mirror.js', 'fractal-list.js', 'markdown-link-parser.js', 'folder-registry.js']) {
                await libPage.addScriptTag({ path: path.join(ext, 'lib', lib) });
            }
            expect(await libPage.evaluate((md) => (window as any).FractalFolders.extractFirstH1FromMd(md), FENCE_DOCS[0])).toBe('見出し A');
        } finally {
            await libPage.close();
        }
        // クリッパーの変換に同じ試験を通す（クリッパーはページに lib/html-md-converter.js を入れて HtmlMdConverter.htmlToMarkdown を呼ぶ — background.js / popup.js）
        const clip = await page.context().newPage();
        try {
            await clip.setContent('<!doctype html><html><body></body></html>');
            await clip.addScriptTag({ path: path.join(ext, 'lib/html-md-converter.js') });
            const got = await clip.evaluate((cases) => cases.map((c: any) => (window as any).HtmlMdConverter.htmlToMarkdown(c.html)), CONVERTER_CASES);
            expect(got).toEqual(CONVERTER_CASES.map((c) => c.md));
            const clipCode = await clip.evaluate(() => (window as any).HtmlMdConverter.htmlToMarkdown('<pre><code class="language-md">前\n```\n中\n```\n後</code></pre>'));
            expect(clipCode).toBe('````md\n前\n```\n中\n```\n後\n````');
        } finally {
            await clip.close();
        }
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// 14. Outliner のセルのリンクの属性（表示）
// ═══════════════════════════════════════════════════════════════════════════

test('TC-MIR-25 Outliner のセルのリンク: href / title に " があっても属性が切れない（表示・開く口の URL）', async ({ page }) => {
    await page.goto('/standalone-outliner.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    const TEXT = 'a [c](u"v) と [d](https://example.com/?q="x" onmouseover="y) と [e](https://example.com/e) 後';
    // 正典の描き方（OutlinerCell.renderInlineText — Outliner・表のビュー・マインドマップ）
    const parsed = await page.evaluate((t) => {
        const div = document.createElement('div');
        div.innerHTML = (window as any).OutlinerCell.renderInlineText(t);
        return Array.from(div.querySelectorAll('a')).map((a) => ({
            href: a.getAttribute('href'), title: a.getAttribute('title'), text: a.textContent, attrs: a.getAttributeNames().sort(),
        }));
    }, TEXT);
    expect(parsed).toEqual([
        { href: 'u"v', title: 'u"v', text: 'c', attrs: ['href', 'title'] },
        { href: 'https://example.com/?q="x" onmouseover="y', title: 'https://example.com/?q="x" onmouseover="y', text: 'd', attrs: ['href', 'title'] },
        { href: 'https://example.com/e', title: 'https://example.com/e', text: 'e', attrs: ['href', 'title'] },
    ]);
    // 画面の node の文字（入力していないときの表示）でも同じ
    await page.evaluate((t) => {
        (window as any).__testApi.initOutliner({
            version: 1, rootIds: ['n1'], nodes: { n1: { id: 'n1', parentId: null, children: [], text: t, tags: [] } },
        });
    }, TEXT);
    await page.waitForSelector('.outliner-text a');
    const shown = await page.evaluate(() => Array.from(document.querySelectorAll('.outliner-text a')).map((a) => ({
        href: a.getAttribute('href'), extra: a.getAttributeNames().filter((n) => !['href', 'title', 'class'].includes(n)),
    })));
    expect(shown.map((s) => s.href)).toEqual(['u"v', 'https://example.com/?q="x" onmouseover="y', 'https://example.com/e']);
    for (const s of shown) { expect(s.extra).toEqual([]); }
});

// ═══════════════════════════════════════════════════════════════════════════
// 15. リストの項目の続きの行の字下げ
// ═══════════════════════════════════════════════════════════════════════════

test.describe('15. リストの項目の続きの行の字下げ', () => {
    test.beforeEach(async ({ page }) => { await openEditor(page); });

    test('TC-MIR-27 続きの行の字下げ（タスク・番号・入れ子）は元のまま / 書き出しが項目の行の字下げを変えるときは今までどおり / 新しい続きの行は印の幅', async ({ page }) => {
        // タスクの続きの行の 2 つの空白（前は保存で 6 つになった）・6 つの空白（前の書き出しの形）・番号・入れ子・2 行
        for (const md of [
            '- [ ] タスク\n  続きの行\n- 次',
            '- [x] タスク\n      続きの行\n- 次',
            '1. 番号\n   続き\n  二つ目は 2 つ',
            '- 親\n  - 子\n    子の続き\n      深い続き',
            '- [ ] a\n  b\n  c',
        ]) {
            await expectRoundtripAndSave(page, md, (e) => {
                expect(e.html).toContain('<br');
                expect(e.html).not.toContain('<p>続き');
            });
        }
        // 書き出しの字下げと同じ続きの行は <br> に何も持たない（画面は前と同じ）
        expect((await roundtrip(page, '- item\n  cont one\n  cont two\n')).html).toContain('<li>item<br>cont one<br>cont two</li>');
        // 項目の行の字下げを書き出しが変える（4 つの空白の入れ子 → 2 つ）ときは、続きの行も今までどおり書き出しの字下げ
        const nested = await roundtrip(page, '1. parent\n    1. child\n    2. Risk 説明\n        (補足)\n');
        expect(nested.out).toBe('1. parent\n  1. child\n  2. Risk 説明\n     (補足)\n');
        expect(nested.html).toContain('<li>Risk 説明<br>(補足)</li>');
        // 画面で足した続きの行（Shift+Enter）は印の幅（今までどおり）
        const added = await page.evaluate(() => {
            const api = (window as any).__testApi;
            api.setMarkdown('- [ ] タスク\n- 次\n');
            const li = document.querySelector('#editor li')!;
            li.appendChild(document.createElement('br'));
            li.appendChild(document.createTextNode('足した行'));
            return api.getMarkdown();
        });
        expect(added).toBe('- [ ] タスク\n      足した行\n- 次\n');
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// Notes の md・サイドパネルの md・外の変更の取り込み（3 回目の形）
// ═══════════════════════════════════════════════════════════════════════════

const MD_ALL3 = [
    '``` a`b``c ``` は段落の頭のコード',
    '',
    '# 見出し（段落の頭のコードの後ろ）',
    '',
    '***x**y* と ***a*b** と **a *b***',
    '',
    '_斜体_ と __太字__ と ___両方___',
    '',
    '- [ ] タスク',
    '  続きの行',
    '- 項目',
    '  ```c++',
    '  int a;',
    '  ```',
    '',
    '~~~a`b',
    'code',
    '~~~',
    '',
    '本文の段落',
    '',
    '終わり',
    '',
].join('\n');

test.describe('Notes・サイドパネルの md も同じ（3 回目の形）', () => {
    test('TC-MIR-26 Notes の md（notesSaveCurrentMd）・サイドパネルの md（saveSidePanelFile）の保存の口・外の変更の取り込み（3-way）・サイドパネルの目次で形が残る', async ({ page }) => {
        const NOTES_MAIN = '.markdown-container .editor';
        const openNotes = async () => {
            await page.goto('/standalone-notes.html');
            await page.waitForFunction(() => (window as any).__testApi?.ready);
            await page.evaluate(() => {
                const files = [{ filePath: '/n/doc.md', title: '見出し（段落の頭のコードの後ろ）', id: 'doc', kind: 'md' }];
                const structure = { version: 1, rootIds: ['doc'], items: { doc: { type: 'file', id: 'doc', title: '見出し（段落の頭のコードの後ろ）', ext: 'md', filePath: '/n/doc.md' } } };
                (window as any).__testApi.initNotesPanel(files, '/n/doc.md', structure);
            });
            await page.evaluate((m) => {
                (window as any).__hostMessageHandler({ type: 'updateData', kind: 'md', markdown: m, filePath: '/n/doc.md', documentBaseUri: '' });
            }, MD_ALL3);
            await page.waitForSelector(`${NOTES_MAIN} h1`);
        };
        // Notes の md（メインペイン）
        await openNotes();
        expect(await page.locator(`${NOTES_MAIN} pre`).count()).toBe(2);   // li の中の c++ と ~~~a`b（段落の頭のコードはコードブロックではない）
        await typeAtEndOfParagraph(page, NOTES_MAIN, '本文の段落', 'を書き換え');
        const notesSaved = await waitSaved(page, 'notesSaveCurrentMd', 'を書き換え');
        expect(notesSaved).toBe(MD_ALL3.replace('本文の段落', '本文の段落を書き換え'));

        // 外の変更の取り込み（基準つきの 3-way）: 書き換えていない画面が形を壊して保存しない
        await openNotes();
        await page.evaluate(() => { (window as any).__testApi.messages.length = 0; });
        const ext = MD_ALL3.replace('終わり', '終わり（外から）');
        await page.evaluate(({ md, base }) => {
            (window as any).__hostMessageHandler({
                type: 'updateData', kind: 'md', markdown: md, filePath: '/n/doc.md', documentBaseUri: '',
                externalUpdate: true, externalBase: base,
            });
        }, { md: ext, base: MD_ALL3 });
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

        // サイドパネルの md（page の md）: 保存の口・目次（段落の頭のコードの後ろの見出しも目次に出る）
        const SP_EDITOR = '.side-panel-iframe-container .editor';
        await page.goto('/standalone-outliner.html');
        await page.waitForFunction(() => (window as any).__testApi?.ready);
        await page.evaluate(() => {
            (window as any).__testApi.initOutliner({
                version: 1, rootIds: ['nP'],
                nodes: { nP: { id: 'nP', parentId: null, children: [], text: '見出し（段落の頭のコードの後ろ）', tags: [], isPage: true, pageId: 'pP' } },
            });
        });
        await page.evaluate((md) => {
            (window as any).__hostMessageHandler({ type: 'openSidePanel', markdown: md, filePath: '/note1/pP.md', fileName: 'pP.md', toc: [], documentBaseUri: '' });
        }, MD_ALL3);
        await page.waitForSelector(`${SP_EDITOR} h1`);
        await typeAtEndOfParagraph(page, SP_EDITOR, '本文の段落', 'を書き換え');
        const spSaved = await waitSaved(page, 'saveSidePanelFile', 'を書き換え');
        expect(spSaved).toBe(MD_ALL3.replace('本文の段落', '本文の段落を書き換え'));
        await page.waitForFunction(() => Array.from(document.querySelectorAll('.side-panel-toc-item')).map((a) => a.textContent).join('|') === '見出し（段落の頭のコードの後ろ）');
        expect(await page.evaluate(() => (window as any).__testApi.getModel().getNode('nP').text)).toBe('見出し（段落の頭のコードの後ろ）');
    });
});
