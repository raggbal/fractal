/**
 * 修正1: 引用ブロック先頭でBackspace → 各行が個別の段落に変換される
 * 修正2: コードブロック編集モードで先頭行先頭Backspace → 空でなければ何もしない
 */

import { test, expect } from '@playwright/test';
import { EditorTestHelper } from '../utils/editor-test-helper';

test.describe('引用の Backspace（2026-12-17 ユーザー確認 — 先頭行の先頭でだけ引用を外す）', () => {
    test.beforeEach(async ({ page }) => {
        await page.goto('/standalone-editor.html');
        await page.waitForFunction(() => (window as any).__testApi?.ready);
    });
    const caretAt = (page: any, sel: string, nth: number) => page.evaluate(({ sel, nth }: any) => {
        const el = document.querySelector(sel) as HTMLElement;
        // nth 番目の行（<br> で区切った行）の先頭
        let line = 0, node: Node | null = null;
        for (const c of Array.from(el.childNodes)) {
            if (line === nth && c.nodeType === 3) { node = c; break; }
            if (c.nodeName === 'BR') { line++; }
        }
        const r = document.createRange();
        r.setStart(node!, 0);
        r.collapse(true);
        const s = window.getSelection()!;
        s.removeAllRanges();
        s.addRange(r);
        (document.getElementById('editor') as HTMLElement).focus();
    }, { sel, nth });

    test('2 行目以降の先頭で Backspace → 引用は外さず、前の行とつなげる。先頭行の先頭で Backspace → 各行を段落に・Cmd+Z 1 回で引用に戻る', async ({ page }) => {
        await page.evaluate(() => (window as any).__testApi.setMarkdown('> 一行目\n> 二行目\n> 三行目\n'));
        await page.evaluate(() => { const ed = document.getElementById('editor')!; const bq = ed.querySelector('blockquote')!; bq.innerHTML = '一行目<br>二行目<br>三行目'; });
        await caretAt(page, '#editor blockquote', 1);
        await page.keyboard.press('Backspace');
        await page.waitForTimeout(200);
        let s = await page.evaluate(() => ({ bq: document.querySelectorAll('#editor blockquote').length, text: document.querySelector('#editor blockquote')?.textContent, ps: document.querySelectorAll('#editor > p').length }));
        expect(s.bq).toBe(1);
        expect(s.text).toBe('一行目二行目三行目');   // 2 行目の先頭の Backspace は前の行とつなげる（<br> を消す）
        // 先頭行の先頭
        await caretAt(page, '#editor blockquote', 0);
        await page.keyboard.press('Backspace');
        await page.waitForTimeout(200);
        s = await page.evaluate(() => ({ bq: document.querySelectorAll('#editor blockquote').length, text: Array.from(document.querySelectorAll('#editor > p')).map((p) => p.textContent).filter((x) => x) as any, ps: 0 }));
        expect(s.bq).toBe(0);
        expect(s.text).toEqual(['一行目二行目', '三行目']);
        // Cmd+Z 1 回で引用に戻る
        await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
        await page.waitForTimeout(300);
        s = await page.evaluate(() => ({ bq: document.querySelectorAll('#editor blockquote').length, text: document.querySelector('#editor blockquote')?.textContent as any, ps: 0 }));
        expect(s.bq).toBe(1);
        // 戻った引用の行（行の区切りは読み直した形では \n の文字 — <br> と同じ 2 行）
        expect(String(s.text).split('\n')).toEqual(['一行目二行目', '三行目']);
    });

    test('リストの中の引用の先頭行の先頭で Backspace → 引用を外して、項目の続きの行に（文字は消えない）', async ({ page }) => {
        await page.evaluate(() => (window as any).__testApi.setMarkdown('- 項目\n  > 引用A\n  > 引用B\n'));
        const before = await page.evaluate(() => document.querySelector('#editor li blockquote') ? true : false);
        expect(before).toBe(true);
        await page.evaluate(() => {
            const bq = document.querySelector('#editor li blockquote')!;
            const walker = document.createTreeWalker(bq, NodeFilter.SHOW_TEXT);
            const first = walker.nextNode()!;
            const r = document.createRange();
            r.setStart(first, 0);
            r.collapse(true);
            const s = window.getSelection()!;
            s.removeAllRanges();
            s.addRange(r);
            (document.getElementById('editor') as HTMLElement).focus();
        });
        await page.keyboard.press('Backspace');
        await page.waitForTimeout(300);
        const r = await page.evaluate(() => ({ bq: !!document.querySelector('#editor li blockquote'), li: document.querySelector('#editor li')?.textContent, md: (window as any).__testApi.getMarkdown() }));
        expect(r.bq).toBe(false);
        expect(r.li).toContain('項目');
        expect(r.li).toContain('引用A');
        expect(r.li).toContain('引用B');
        expect(r.md).not.toContain('>');
    });
});

test.describe('《修正1》引用ブロック先頭Backspace → 各行が個別段落に変換', () => {
    let editor: EditorTestHelper;

    test.beforeEach(async ({ page }) => {
        await page.goto('/standalone-editor.html');
        await page.waitForSelector('#editor');
        editor = new EditorTestHelper(page);
        await editor.focus();
    });

    test('3行の引用ブロックで先頭Backspace → 3つの段落に変換', async ({ page }) => {
        // setMarkdownで引用ブロックを設定
        await page.evaluate(() => {
            const testApi = (window as any).__testApi;
            testApi.setMarkdown('> a\n> b\n> c');
        });
        await page.waitForTimeout(300);

        // 引用ブロック内の先頭にカーソルを設定
        await page.evaluate(() => {
            const bq = document.querySelector('#editor blockquote');
            if (!bq) throw new Error('blockquote not found');
            const sel = window.getSelection()!;
            const range = document.createRange();
            // 先頭のテキストノードの先頭にカーソルを置く
            const firstText = bq.firstChild;
            if (firstText && firstText.nodeType === 3) {
                range.setStart(firstText, 0);
            } else {
                range.setStart(bq, 0);
            }
            range.collapse(true);
            sel.removeAllRanges();
            sel.addRange(range);
        });
        await page.waitForTimeout(100);

        // Backspaceを押す
        await editor.press('Backspace');
        await page.waitForTimeout(300);

        // HTMLを確認: blockquoteがなくなり、各行が個別の<p>になっている
        const html = await editor.getHtml();
        expect(html).not.toContain('<blockquote>');
        expect(html).toContain('<p>a</p>');
        expect(html).toContain('<p>b</p>');
        expect(html).toContain('<p>c</p>');
    });

    test('2行の引用ブロックで先頭Backspace → 2つの段落に変換', async ({ page }) => {
        await page.evaluate(() => {
            const testApi = (window as any).__testApi;
            testApi.setMarkdown('> hello\n> world');
        });
        await page.waitForTimeout(300);

        // 引用ブロック先頭にカーソル
        await page.evaluate(() => {
            const bq = document.querySelector('#editor blockquote');
            if (!bq) throw new Error('blockquote not found');
            const sel = window.getSelection()!;
            const range = document.createRange();
            const firstText = bq.firstChild;
            if (firstText && firstText.nodeType === 3) {
                range.setStart(firstText, 0);
            } else {
                range.setStart(bq, 0);
            }
            range.collapse(true);
            sel.removeAllRanges();
            sel.addRange(range);
        });
        await page.waitForTimeout(100);

        await editor.press('Backspace');
        await page.waitForTimeout(300);

        const html = await editor.getHtml();
        expect(html).not.toContain('<blockquote>');
        expect(html).toContain('<p>hello</p>');
        expect(html).toContain('<p>world</p>');
    });

    test('1行の引用ブロックで先頭Backspace → 1つの段落に変換', async ({ page }) => {
        await page.evaluate(() => {
            const testApi = (window as any).__testApi;
            testApi.setMarkdown('> single line');
        });
        await page.waitForTimeout(300);

        await page.evaluate(() => {
            const bq = document.querySelector('#editor blockquote');
            if (!bq) throw new Error('blockquote not found');
            const sel = window.getSelection()!;
            const range = document.createRange();
            const firstText = bq.firstChild;
            if (firstText && firstText.nodeType === 3) {
                range.setStart(firstText, 0);
            } else {
                range.setStart(bq, 0);
            }
            range.collapse(true);
            sel.removeAllRanges();
            sel.addRange(range);
        });
        await page.waitForTimeout(100);

        await editor.press('Backspace');
        await page.waitForTimeout(300);

        const html = await editor.getHtml();
        expect(html).not.toContain('<blockquote>');
        expect(html).toContain('<p>single line</p>');
    });
});

test.describe('《修正2》コードブロック編集モード先頭Backspace → 空でなければ無効', () => {
    let editor: EditorTestHelper;

    test.beforeEach(async ({ page }) => {
        await page.goto('/standalone-editor.html');
        await page.waitForSelector('#editor');
        editor = new EditorTestHelper(page);
        await editor.focus();
    });

    test('内容ありコードブロックの先頭でBackspace → 何もしない(上の要素が消えない)', async ({ page }) => {
        // 上に段落、下にコードブロック
        await page.evaluate(() => {
            const testApi = (window as any).__testApi;
            testApi.setMarkdown('paragraph above\n\n```\ncode content\n```');
        });
        await page.waitForTimeout(300);

        // コードブロックを編集モードにしてカーソルを先頭に設定
        await page.evaluate(async () => {
            const pre = document.querySelector('#editor pre');
            if (!pre) throw new Error('pre not found');
            const code = pre.querySelector('code');
            if (!code) throw new Error('code not found');

            // Enter edit mode manually
            pre.setAttribute('data-mode', 'edit');
            code.setAttribute('contenteditable', 'true');
            // Strip syntax highlighting - get plain text and rebuild
            const text = code.textContent || '';
            code.innerHTML = text.replace(/\n/g, '<br>');

            // Set cursor to the very start of code
            code.focus();
            const sel = window.getSelection()!;
            const range = document.createRange();
            const firstNode = code.firstChild;
            if (firstNode && firstNode.nodeType === 3) {
                range.setStart(firstNode, 0);
            } else {
                range.setStart(code, 0);
            }
            range.collapse(true);
            sel.removeAllRanges();
            sel.addRange(range);

            await new Promise(r => setTimeout(r, 100));
        });
        await page.waitForTimeout(200);

        // Backspaceを押す
        await editor.press('Backspace');
        await page.waitForTimeout(300);

        // 段落が残っていることを確認(上の要素が消えていない)
        const html = await editor.getHtml();
        expect(html).toContain('paragraph above');
        // コードブロックも残っている
        expect(html).toContain('<pre');
        expect(html).toContain('code content');
    });

    test('連続コードブロックの下側先頭でBackspace → 上のコードブロックが消えない', async ({ page }) => {
        await page.evaluate(() => {
            const testApi = (window as any).__testApi;
            testApi.setMarkdown('```\nb\n```\n\n```\na\n```');
        });
        await page.waitForTimeout(300);

        // 2番目のコードブロックを編集モードにしてカーソルを先頭に設定
        await page.evaluate(async () => {
            const pres = document.querySelectorAll('#editor pre');
            const pre = pres[1];
            if (!pre) throw new Error('second pre not found');
            const code = pre.querySelector('code');
            if (!code) throw new Error('code not found');

            // Enter edit mode manually
            pre.setAttribute('data-mode', 'edit');
            code.setAttribute('contenteditable', 'true');
            const text = code.textContent || '';
            code.innerHTML = text.replace(/\n/g, '<br>');

            // Set cursor to the very start of code
            code.focus();
            const sel = window.getSelection()!;
            const range = document.createRange();
            const firstNode = code.firstChild;
            if (firstNode && firstNode.nodeType === 3) {
                range.setStart(firstNode, 0);
            } else {
                range.setStart(code, 0);
            }
            range.collapse(true);
            sel.removeAllRanges();
            sel.addRange(range);

            await new Promise(r => setTimeout(r, 100));
        });
        await page.waitForTimeout(200);

        await editor.press('Backspace');
        await page.waitForTimeout(300);

        // 両方のコードブロックが残っている
        const html = await editor.getHtml();
        const preCount = (html.match(/<pre/g) || []).length;
        expect(preCount).toBe(2);
        expect(html).toContain('b');
        expect(html).toContain('a');
    });

    test('空のコードブロックでBackspace → 段落に変換(既存動作維持)', async ({ page }) => {
        await page.evaluate(() => {
            const testApi = (window as any).__testApi;
            testApi.setMarkdown('```\n\n```');
        });
        await page.waitForTimeout(300);

        // コードブロックを編集モードにしてカーソル設定
        await page.evaluate(async () => {
            const pre = document.querySelector('#editor pre');
            if (!pre) throw new Error('pre not found');
            const code = pre.querySelector('code');
            if (!code) throw new Error('code not found');

            // Enter edit mode manually
            pre.setAttribute('data-mode', 'edit');
            code.setAttribute('contenteditable', 'true');
            code.innerHTML = '<br>';

            // Set cursor inside
            code.focus();
            const sel = window.getSelection()!;
            const range = document.createRange();
            range.setStart(code, 0);
            range.collapse(true);
            sel.removeAllRanges();
            sel.addRange(range);

            await new Promise(r => setTimeout(r, 100));
        });
        await page.waitForTimeout(200);

        await editor.press('Backspace');
        await page.waitForTimeout(300);

        const html = await editor.getHtml();
        expect(html).not.toContain('<pre');
        expect(html).toContain('<p>');
    });
});
