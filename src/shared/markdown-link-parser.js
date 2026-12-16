'use strict';
/**
 * Markdown link/image parser (balanced paren 対応)
 *
 * 半角 ( ) をネスト対応でバランスカウントし、全角括弧は文字として扱う。
 * 1 パス O(n)。CommonJS + global 両対応 (webview は global として読み込み)。
 *
 * NOTE: このファイルは webview / host 両方から使われる共通モジュール。
 * 同ロジックの inline 複製が .claude/skills/fractal-md/scripts/fractal-md.mjs
 * にも存在する。変更時は必ず両方同期すること。
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.MarkdownLinkParser = factory();
    }
}(typeof self !== 'undefined' ? self : this, function () {

    /**
     * pos 位置の '(' に対応する ')' を探して index を返す。
     * 見つからなければ -1。半角のみカウント (全角 （） は通常文字)。
     */
    function findBalancedClose(text, openPos) {
        if (text.charAt(openPos) !== '(') return -1;
        var depth = 0;
        for (var i = openPos; i < text.length; i++) {
            var ch = text.charAt(i);
            if (ch === '(') depth++;
            else if (ch === ')') {
                depth--;
                if (depth === 0) return i;
            }
        }
        return -1;
    }

    /**
     * text を走査して ![alt](url) / [text](url) を抽出。
     * Return: Array<{kind: 'image'|'link', alt, url, start, end}>
     *   start = 先頭 ('!' または '[') の index
     *   end   = ')' の次の index (exclusive)
     * ネストした [] は扱わない (現状 editor.js 相当)。
     */
    function parseMarkdownLinks(text) {
        var result = [];
        if (!text) return result;
        var len = text.length;
        var i = 0;
        while (i < len) {
            var isImage = false;
            var tokenStart = -1;
            var bracketOpen = -1;
            if (text.charAt(i) === '!' && text.charAt(i + 1) === '[') {
                isImage = true;
                tokenStart = i;
                bracketOpen = i + 1;
            } else if (text.charAt(i) === '[') {
                tokenStart = i;
                bracketOpen = i;
            } else {
                i++;
                continue;
            }
            // 二重ブラケット判定:
            //   `[[label]](url)`  = `[[` + label + `]]` + `(url)`  → subpage marker (isSubpage=true)
            //   `[[label](url)]`  = 外側 `[` literal + 内側 `[label](url)` + `]`  → Wikipedia 引用 (従来通り)
            // 直前が `!` の場合は画像 (`![[alt]](url)`) なので subpage 判定に入らない
            // (i を進めて再走査したとき、消費済み `!` の直後の `[` を subpage と誤検出しないため)
            var precededByBang = (bracketOpen > 0 && text.charAt(bracketOpen - 1) === '!');
            var isSubpage = false;
            if (!isImage && !precededByBang && text.charAt(bracketOpen + 1) === '[') {
                // 内側の label 終わり `]` を探す (label に `]` は含まない前提 = 現行 indexOf と同じ制約)
                var lblClose = text.indexOf(']', bracketOpen + 2);
                if (lblClose !== -1 && text.charAt(lblClose + 1) === ']' && text.charAt(lblClose + 2) === '(') {
                    // `[[label]](` パターン = subpage。label = bracketOpen+2 .. lblClose、url = (lblClose+2 の '(' から)
                    var spCloseParen = findBalancedClose(text, lblClose + 2);
                    if (spCloseParen !== -1) {
                        var spAlt = text.slice(bracketOpen + 2, lblClose);
                        var spUrl = text.slice(lblClose + 3, spCloseParen);
                        result.push({
                            kind: 'link',
                            alt: spAlt,
                            url: spUrl,
                            isSubpage: true,
                            start: tokenStart,        // 外側 `[[` の先頭
                            end: spCloseParen + 1     // 末尾 `)` の次
                        });
                        i = spCloseParen + 1;
                        continue;
                    }
                }
                // Handle `[[text](url)]` wrapper pattern (e.g. Wikipedia citation `[40]`):
                // outer `[...]` is literal text, inner `[text](url)` is the link.
                // Detect: next char is `[`, and there's a complete inner link whose end is
                // immediately followed by `]`. In that case skip the outer `[` so the inner
                // one parses as the link.
                var innerCloseBr = text.indexOf(']', bracketOpen + 2);
                if (innerCloseBr !== -1 && text.charAt(innerCloseBr + 1) === '(') {
                    var innerCloseParen = findBalancedClose(text, innerCloseBr + 1);
                    if (innerCloseParen !== -1 && text.charAt(innerCloseParen + 1) === ']') {
                        i++;
                        continue;
                    }
                }
            }
            var closeBracket = text.indexOf(']', bracketOpen + 1);
            if (closeBracket === -1 || text.charAt(closeBracket + 1) !== '(') {
                i++;
                continue;
            }
            var openParen = closeBracket + 1;
            var closeParen = findBalancedClose(text, openParen);
            if (closeParen === -1) {
                i++;
                continue;
            }
            var alt = text.slice(bracketOpen + 1, closeBracket);
            var url = text.slice(openParen + 1, closeParen);
            result.push({
                kind: isImage ? 'image' : 'link',
                alt: alt,
                url: url,
                isSubpage: false,        // 参照リンク・画像は false
                start: tokenStart,
                end: closeParen + 1
            });
            i = closeParen + 1;
        }
        return result;
    }

    /**
     * .md 本文から参照される画像のローカル相対パスを抽出。
     * http/data/file/絶対パスを除外、クエリ/フラグメントを除去。
     * HTML <img src="..."> もサポート。
     */
    var HTML_IMG_RE = /<img\s+[^>]*?src\s*=\s*["']([^"']+)["'][^>]*>/gi;
    function extractImagePaths(md) {
        var results = [];
        var seen = Object.create(null);
        function push(p) {
            if (!p) return;
            var trimmed = p.trim().replace(/^<|>$/g, '');
            if (!trimmed) return;
            if (/^(https?:|data:|file:)/i.test(trimmed)) return;
            if (trimmed.charAt(0) === '/') return;
            var cleaned = trimmed.split(/[?#]/)[0];
            if (!cleaned || seen[cleaned]) return;
            seen[cleaned] = true;
            results.push(cleaned);
        }
        var links = parseMarkdownLinks(md || '');
        for (var i = 0; i < links.length; i++) {
            if (links[i].kind === 'image') push(links[i].url);
        }
        HTML_IMG_RE.lastIndex = 0;
        var m;
        while ((m = HTML_IMG_RE.exec(md || '')) !== null) push(m[1]);
        return results;
    }

    /**
     * .md 本文から [📎 filename](path) 形式のファイルリンクを抽出。
     * alt text が 📎 で始まる link を対象とする。
     * http/data/file/絶対パスを除外、クエリ/フラグメントを除去。
     */
    function extractMarkdownFileLinks(md) {
        var results = [];
        var seen = Object.create(null);
        function push(p) {
            if (!p) return;
            var trimmed = p.trim().replace(/^<|>$/g, '');
            if (!trimmed) return;
            if (/^(https?:|data:|file:)/i.test(trimmed)) return;
            if (trimmed.charAt(0) === '/') return;
            var cleaned = trimmed.split(/[?#]/)[0];
            if (!cleaned || seen[cleaned]) return;
            seen[cleaned] = true;
            results.push(cleaned);
        }
        var links = parseMarkdownLinks(md || '');
        for (var i = 0; i < links.length; i++) {
            var link = links[i];
            // Check if it's a link (not image) and alt text contains 📎
            // 📎 is U+1F4CE, which is a surrogate pair: \uD83D\uDCCE
            if (link.kind === 'link' && link.alt) {
                var altTrimmed = link.alt.trim();
                // Check if alt starts with 📎 or contains it (flexible matching)
                if (altTrimmed.indexOf('\uD83D\uDCCE') === 0 ||
                    altTrimmed.indexOf('📎') === 0) {
                    push(link.url);
                }
            }
        }
        return results;
    }

    /**
     * text[startIndex] から始まる生 URL を balanced paren 対応で検出。
     * - プロトコルは http:// / https:// のみ
     * - 空白 / 改行 / タブ / < > " ' で停止
     * - URL 内で '(' が開いていれば対応する ')' まで含める
     * - 末尾の句読点 .,;:!? は URL に含めない (depth=0 の場合のみ)
     * Return: {url, endIndex} / 失敗時 null
     */
    var URL_STOP_RE = /[\s<>"']/;
    var TRAILING_PUNCT_RE = /[.,;:!?]/;
    function extractUrlWithBalancedParens(text, startIndex) {
        if (!text) return null;
        var head = text.slice(startIndex, startIndex + 8).toLowerCase();
        var proto = null;
        if (head.indexOf('https://') === 0) proto = 'https://';
        else if (head.indexOf('http://') === 0) proto = 'http://';
        if (!proto) return null;
        var i = startIndex + proto.length;
        var depth = 0;
        while (i < text.length) {
            var ch = text.charAt(i);
            if (URL_STOP_RE.test(ch)) break;
            if (ch === '(') { depth++; i++; continue; }
            if (ch === ')') {
                if (depth === 0) break;
                depth--; i++; continue;
            }
            i++;
        }
        var end = i;
        while (end > startIndex + proto.length && depth === 0) {
            var tail = text.charAt(end - 1);
            if (TRAILING_PUNCT_RE.test(tail)) { end--; } else break;
        }
        if (end <= startIndex + proto.length) return null;
        return { url: text.slice(startIndex, end), endIndex: end };
    }

    // ── file 添付の表示アイコン（2026-08-23 ユーザー要望）───────────────────────
    // 表示のみの写像（serialize の [📎 ...] マーカーは不変）。office/pdf/html は種別アイコン、
    // text viewer 系（txt/js 等）は md の 📄 と紛らわしいため意図的にクリップ据え置き。
    // 全消費面（editor ::before / outliner 添付 / mindmap / folder view / file panel）の単一真実。
    var FILE_ICON_GLYPHS = {
        pdf: '📕',
        doc: '📘', docx: '📘',
        xls: '📗', xlsx: '📗',
        ppt: '📙', pptx: '📙',
        html: '🌐', htm: '🌐'
    };

    /** ファイル名/パス/URL → 表示 glyph（該当なしは 📎 クリップ） */
    function fileIconGlyph(nameOrPath) {
        var base = String(nameOrPath || '').split(/[?#]/)[0]; // query/fragment を除去してから拡張子判定
        var m = /\.([a-z0-9]+)$/i.exec(base);
        var ext = m ? m[1].toLowerCase() : '';
        return FILE_ICON_GLYPHS[ext] || '📎'; // 📎
    }

    // ── 見出しの「文字」（インラインの md → 画面に出る文字。2026-12-15）──────────────────────
    // md エディタ（editor.js parseInline）がインラインの md を描いたときに画面に出る文字（その要素の textContent）を、
    // DOM を使わずに返す。md の見出しの文字（H1 → ツリー・page のタイトル、目次、アンカー、MCP の見出し）を md から
    // 読むときの正典（webview / host / MCP 共通）。md の見出しは書式（太字・リンク・コード・文字色・画像）ごと保存する
    // ので、文字を使う所はこれで印を外す（書式の印を混ぜない）。
    // parseInline と同じ順・同じ規則で外す — parseInline（と editor-utils.js の parseInlineCode）を変えたらここも変える
    // （番人: test/specs/md-heading-inline-roundtrip.spec.ts が parseInline の textContent と突き合わせる）。
    //   `code` → 中身 / [文字](url)・[[文字]](url) → 文字（📎 の印は外す）/ ![alt](src) → ''（画像は文字を持たない）/
    //   ***・___・**・__・*・_・~~ → 中身 / 文字色の span（安全な hex だけ）→ 中身 / <br> → '' / ほかの文字はそのまま
    var EDITOR_TEXT_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;' };
    function escapeLikeEditor(s) {
        return s.replace(/[&<>]/g, function (c) { return EDITOR_TEXT_ESCAPES[c]; });
    }
    function unescapeLikeEditor(s) {
        return s.replace(/&(amp|lt|gt);/g, function (_m, n) { return n === 'amp' ? '&' : (n === 'lt' ? '<' : '>'); });
    }
    // 文字色の正典 inline-color.js（webview は window.InlineColor・host は require）。無い所では parseInline と同じく外さない
    function inlineColorCore() {
        if (typeof InlineColor !== 'undefined' && InlineColor) { return InlineColor; }
        if (typeof window !== 'undefined' && window.InlineColor) { return window.InlineColor; }
        if (typeof require === 'function') {
            try { return require('./inline-color'); } catch (_e) { /* 無い */ }
        }
        return null;
    }
    // editor-utils.js parseInlineCode と同じ切り方（CommonMark の backtick 列。同じ長さの列で閉じる・両端が空白なら 1 つずつ落とす・
    // 閉じが無ければ残りは文字のまま）。code の中身を onCode(中身) の返す文字列に置き換える
    function replaceInlineCodeLikeEditor(text, onCode) {
        var result = '';
        var i = 0;
        while (i < text.length) {
            if (text.charAt(i) !== '`') {
                result += text.charAt(i);
                i++;
                continue;
            }
            var openStart = i;
            while (i < text.length && text.charAt(i) === '`') { i++; }
            var openLen = i - openStart;
            var contentStart = i;
            var found = false;
            while (i < text.length) {
                if (text.charAt(i) !== '`') { i++; continue; }
                var closeStart = i;
                while (i < text.length && text.charAt(i) === '`') { i++; }
                if (i - closeStart === openLen) {
                    var content = text.substring(contentStart, closeStart);
                    if (content.length > 1 && content.charAt(0) === ' ' && content.charAt(content.length - 1) === ' ') {
                        content = content.slice(1, -1);
                    }
                    result += onCode(content);
                    found = true;
                    break;
                }
            }
            if (!found) { result += text.substring(openStart, i); }
        }
        return result;
    }

    /** インラインの md → md エディタが画面に出す文字（前後の空白はそのまま） */
    function inlineMarkdownToText(text) {
        if (text === null || text === undefined) { return ''; }
        // 印の目印（\x00…\x00）とぶつかる NUL は落とす（DOM も文字にしない）
        var t = String(text).replace(/\x00/g, '');
        if (!t) { return ''; }
        // (1) 文字色の span（parseInline と同じく code を先に退避して、code の中の span は拾わない）
        var colorTexts = [];
        var ic = inlineColorCore();
        if (ic) {
            var rawCode = [];
            var restoreRawCode = function (s) {
                return s.replace(/\x00RAWCODE(\d+)\x00/g, function (_m, n) { return rawCode[parseInt(n, 10)]; });
            };
            t = t.replace(/`[^`]+`/g, function (m) {
                rawCode.push(m);
                return '\x00RAWCODE' + (rawCode.length - 1) + '\x00';
            });
            t = t.replace(ic.makeColorSpanRe(), function (m, hex, inner) {
                if (!ic.isSafeColorValue(hex)) { return m; } // 危険な span は文字のまま（parseInline も escape して文字にする）
                // 色の中の `…` は文字のまま（parseInline と同じく退避の印を戻す — 2026-12-16）
                colorTexts.push(escapeLikeEditor(restoreRawCode(inner)));
                return '\x00COLOR' + (colorTexts.length - 1) + '\x00';
            });
            t = restoreRawCode(t);
        }
        // (2) parseInline と同じく escape してから印を外す（_ の印の境界は escape 後の文字で決まる）
        var html = escapeLikeEditor(t).replace(/&lt;br&gt;/gi, '<br>');
        var held = [];
        var hold = function (kind, s) {
            held.push(s);
            return '\x00' + kind + (held.length - 1) + '\x00';
        };
        html = replaceInlineCodeLikeEditor(html, function (content) { return hold('CODE', content); });
        var links = parseMarkdownLinks(html).slice().sort(function (a, b) { return b.end - a.end; });
        for (var k = 0; k < links.length; k++) {
            var ln = links[k];
            var ph = null;
            if (ln.kind === 'image') {
                ph = hold('IMG', '');
            } else if (ln.kind === 'link' && ln.alt.length > 0) {
                var alt = ln.alt;
                // 📎 添付の印（画面では ::before のアイコン — 文字ではない）
                if (!ln.isSubpage && alt.trim().indexOf('📎') === 0) {
                    alt = alt.replace(/^\s*📎\s*/, '') || ln.alt;
                }
                ph = hold('LINK', alt);
            }
            if (ph !== null) { html = html.slice(0, ln.start) + ph + html.slice(ln.end); }
        }
        // (3) 太字・斜体・取り消し線（parseInline と同じ正規表現・同じ順。タグにして、あとの _ の印の境界を同じにする）
        html = html.replace(/\*\*\*(.+?)\*\*\*/g, '<strong><em>$1</em></strong>');
        html = html.replace(/(^|[^\w])___([^_]+)___([^\w]|$)/g, '$1<strong><em>$2</em></strong>$3');
        html = html.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
        html = html.replace(/(^|[^\w])__([^_]+)__([^\w]|$)/g, '$1<strong>$2</strong>$3');
        html = html.replace(/\*(.+?)\*/g, '<em>$1</em>');
        html = html.replace(/(^|[^\w])_([^_]+)_([^\w]|$)/g, '$1<em>$2</em>$3');
        html = html.replace(/~~(.+?)~~/g, '<del>$1</del>');
        // (4) 印を中身の文字に戻す（リンクの文字の中の code も — 2 段まで）→ 文字色 → タグを外す → escape を戻す
        for (var pass = 0; pass < 3 && html.indexOf('\x00') !== -1; pass++) {
            html = html.replace(/\x00(?:CODE|IMG|LINK)(\d+)\x00/g, function (_m, n) {
                var s = held[parseInt(n, 10)];
                return s === undefined ? '' : s;
            });
        }
        if (colorTexts.length) {
            html = html.replace(/\x00COLOR(\d+)\x00/g, function (_m, n) {
                var s = colorTexts[parseInt(n, 10)];
                return s === undefined ? '' : s;
            });
        }
        return unescapeLikeEditor(html.replace(/<[^>]*>/g, '').replace(/\x00/g, ''));
    }

    /**
     * 見出しの中身（`# ` の後ろのインラインの md）→ 見出しの文字（印を外して前後の空白を落とす）。
     * = md エディタの見出しの textContent.trim()（書式を保存しなかった頃の見出しの書き出しと同じ文字）
     */
    function headingText(inline) {
        return inlineMarkdownToText(inline).trim();
    }

    // ── 囲みのコード（``` / ~~~）の行（2026-12-17）────────────────────────────────────────────────
    // md エディタ（editor.js markdownToHtmlFragment）が囲みのコードにする行の決まりの正典（webview / host / MCP 共通 — 目次・H1・
    // 見出しの一覧・抜き出し・リンクの複製の所も、同じ行を囲みのコードと読む）:
    //   開き: 行の頭の ` か ~ の 3 つ以上の列 + 後ろ（言語など）。` の列の後ろに ` があれば開きではない（CommonMark の info string の
    //         決まり — 段落の頭のインラインのコード ``` a`b``c ``` は囲みのコードにしない）
    //   閉じ: 開きと同じ文字で開き以上の長さの列だけの行（後ろは空白だけ）
    //   字下げ: md エディタの本文の囲みは字下げ無し（maxIndent 0 — 既定）。字下げの囲み（リストの項目の中）も数える所は maxIndent 3
    // 前は「``` で始まる行」で開き・閉じを切り替えていて、` と `` の両方を含むコードを段落の頭に置くと開き直すとコードブロックになり、
    // 目次・H1 はその後ろの見出しを囲みの中とみなしていた（2026-12-17）
    var FENCE_OPEN_RE = /^( *)(`{3,}|~{3,})(.*)$/;
    var FENCE_CLOSE_RE = /^( *)(`{3,}|~{3,})\s*$/;
    /** 囲みのコードの開きの行なら { char, length, info（後ろの文字のまま）, indent }、でなければ null */
    function codeFenceOpen(line, maxIndent) {
        var m = FENCE_OPEN_RE.exec(String(line == null ? '' : line).replace(/\r$/, ''));
        if (!m || m[1].length > (maxIndent || 0)) { return null; }
        if (m[2].charAt(0) === '`' && m[3].indexOf('`') !== -1) { return null; }
        return { char: m[2].charAt(0), length: m[2].length, info: m[3], indent: m[1].length };
    }
    /** open（codeFenceOpen の返り値）の囲みを閉じる行か */
    function isCodeFenceClose(line, open, maxIndent) {
        if (!open) { return false; }
        var m = FENCE_CLOSE_RE.exec(String(line == null ? '' : line).replace(/\r$/, ''));
        return !!m && m[1].length <= (maxIndent || 0) && m[2].charAt(0) === open.char && m[2].length >= open.length;
    }
    /** 行ごとに、囲みのコードの行（開き・中・閉じ）なら true。閉じの無い開きは文書の終わりまで（md エディタと同じ） */
    function codeFenceLineFlags(lines, maxIndent) {
        var out = [];
        var open = null;
        for (var i = 0; i < lines.length; i++) {
            if (open) {
                out.push(true);
                if (isCodeFenceClose(lines[i], open, maxIndent)) { open = null; }
                continue;
            }
            open = codeFenceOpen(lines[i], maxIndent);
            out.push(!!open);
        }
        return out;
    }

    // ── md のリンクの Duplicate の複製を入れる所（2026-12-16 — spec 20261216-0102-mcp-remaining-parity 見直し 3 回目 b の 4）──────────────
    // md エディタ（editor.js の duplicateLinkEntityResult — 右クリックの Duplicate）と MCP の fractal_attach duplicate-link が同じ関数で決めて md に
    // 入れる（写さない — editor はこの md を描き直す。undo と同じ道）。決まり（前の editor が DOM で入れていた所 — 元のリンクに一番近い li / p / 見出しの
    // 直後 — を md で書いたもの。editor は 1 行を 1 段落に、引用はひとかたまりの文字に、表はセルに描く）:
    //   箇条書きの項目の中 → 同じ深さの次の項目（項目の下の字下げの行の後ろ）。番号付きは次の番号にして、後ろの同じ深さの項目の番号を 1 つずつ送る。
    //     チェックボックスは付けない
    //   段落の行・見出し → その行の直後の行
    //   引用・表の中など（li / p / 見出しの中ではない）→ 文書の末尾に（空行を挟んで）
    //   コードの中のリンクは数えない（editor はリンクに描かない）。同じ href のリンクが 2 つ以上なら occurrence 番目（0 から — 画面は右クリックした所）

    var DUP_LIST_ITEM_RE = /^(\s*)([-*+]|\d+[.)])(\s+)(\[[ xX]\]\s+)?/;
    function dupIndentOf(line) {
        var m = /^[ \t]*/.exec(line);
        return m ? m[0].replace(/\t/g, '    ').length : 0;
    }
    /** リンクの行き先の比べる形（<…> を外す・title を外す・前後の空白） */
    function dupLinkDest(url) {
        var u = String(url == null ? '' : url).trim();
        if (u.charAt(0) === '<') {
            var close = u.indexOf('>');
            return close > 0 ? u.slice(1, close) : u.slice(1);
        }
        var sp = u.search(/\s/);
        return sp >= 0 ? u.slice(0, sp) : u;
    }
    /** 行ごとの文字と、その行の先頭の位置（\r\n も \n も） */
    function dupLines(text) {
        var lines = [];
        var starts = [];
        var pos = 0;
        while (true) {
            var nl = text.indexOf('\n', pos);
            starts.push(pos);
            if (nl === -1) { lines.push(text.slice(pos)); break; }
            var end = nl > pos && text.charAt(nl - 1) === '\r' ? nl - 1 : nl;
            lines.push(text.slice(pos, end));
            pos = nl + 1;
        }
        return { lines: lines, starts: starts };
    }
    /** 囲みのコード（``` / ~~~）の中の行（リストの項目の中の字下げの囲みも — 正典 codeFenceLineFlags） */
    function dupFencedLines(lines) {
        return codeFenceLineFlags(lines, 3);
    }
    /** 行の中のインラインのコード（` の列 — replaceInlineCodeLikeEditor と同じ切り方）の [start, end) */
    function dupInlineCodeRanges(line) {
        var ranges = [];
        var i = 0;
        while (i < line.length) {
            if (line.charAt(i) !== '`') { i++; continue; }
            var openStart = i;
            while (i < line.length && line.charAt(i) === '`') { i++; }
            var openLen = i - openStart;
            var found = false;
            while (i < line.length) {
                if (line.charAt(i) !== '`') { i++; continue; }
                var closeStart = i;
                while (i < line.length && line.charAt(i) === '`') { i++; }
                if (i - closeStart === openLen) { ranges.push([openStart, i]); found = true; break; }
            }
            if (!found) { i = openStart + openLen; }
        }
        return ranges;
    }
    /** editor がリンクに描く md のリンク（コードの中・行をまたぐものを除く）。{ ...token, line } */
    function visibleLinkTokens(md) {
        var text = String(md == null ? '' : md);
        var L = dupLines(text);
        var fenced = dupFencedLines(L.lines);
        var codeByLine = {};
        var out = [];
        var toks = parseMarkdownLinks(text);
        var li = 0;
        for (var t = 0; t < toks.length; t++) {
            var tok = toks[t];
            if (tok.kind !== 'link') { continue; }
            while (li + 1 < L.starts.length && L.starts[li + 1] <= tok.start) { li++; }
            var lineEnd = L.starts[li] + L.lines[li].length;
            if (tok.end > lineEnd) { continue; }   // 行をまたぐ（editor は 1 行ずつ描く — リンクにならない）
            if (fenced[li]) { continue; }
            if (!codeByLine[li]) { codeByLine[li] = dupInlineCodeRanges(L.lines[li]); }
            var col = tok.start - L.starts[li];
            var inCode = false;
            for (var r = 0; r < codeByLine[li].length; r++) {
                if (col >= codeByLine[li][r][0] && col < codeByLine[li][r][1]) { inCode = true; break; }
            }
            if (inCode) { continue; }
            out.push({ kind: tok.kind, alt: tok.alt, url: tok.url, isSubpage: tok.isSubpage, start: tok.start, end: tok.end, line: li });
        }
        return out;
    }
    /** href のリンクの occurrence 番目（0 から）。無ければ null */
    function findVisibleLink(md, href, occurrence) {
        var want = dupLinkDest(href);
        var n = 0;
        var toks = visibleLinkTokens(md);
        for (var i = 0; i < toks.length; i++) {
            if (dupLinkDest(toks[i].url) !== want) { continue; }
            if (n === (occurrence || 0)) { return toks[i]; }
            n++;
        }
        return null;
    }
    /** 📎 の添付のリンク `[📎 名前](相対パス)`（名前の ] と改行はリンクを壊すので置き換える — notes-ops-core.buildFileLinkMarkdown もこれ） */
    function fileLinkMarkdown(name, relPath) {
        var safe = String(name == null ? '' : name).replace(/\]/g, '］').replace(/[\r\n]+/g, ' ');
        return '[📎 ' + safe + '](' + relPath + ')';
    }
    /** Duplicate の複製のリンクの md（kind: 'file' = 📎 / 'canvas'・'md' = isSubpage なら [[名前]]・でなければ [名前]） */
    function duplicateLinkMarkdown(kind, newHref, label, isSubpage) {
        if (kind === 'file') { return fileLinkMarkdown(label, newHref); }
        var text = String(label == null ? '' : label).replace(/[\r\n]+/g, ' ');
        if (kind === 'canvas' && isSubpage && !text.trim()) { text = 'Canvas'; }
        return isSubpage ? '[[' + text + ']](' + newHref + ')' : '[' + text + '](' + newHref + ')';
    }
    /**
     * md の href のリンク（occurrence 番目）の複製 linkMd を、上の決まりの所に入れた md。href が null・見つからない → 文書の末尾に。
     * 返り値 { body, insertedAtLine（1 から — 入れた行）, placement: 'item' | 'line' | 'end' }
     */
    function insertDuplicateLink(md, href, occurrence, linkMd) {
        var text = String(md == null ? '' : md);
        var eol = text.indexOf('\r\n') !== -1 ? '\r\n' : '\n';
        var lines = dupLines(text).lines;
        var tok = href == null ? null : findVisibleLink(text, href, occurrence);
        var fenced = dupFencedLines(lines);
        var placement = 'end';
        var at = -1;
        if (tok) {
            var L = tok.line;
            var line = lines[L];
            // 箇条書きの項目（項目の行・その下の字下げの続きの行）
            var S = -1;
            if (DUP_LIST_ITEM_RE.test(line)) {
                S = L;
            } else if (line.trim() !== '' && dupIndentOf(line) > 0) {
                for (var k = L - 1; k >= 0; k--) {
                    if (lines[k].trim() === '' || fenced[k]) { break; }
                    if (DUP_LIST_ITEM_RE.test(lines[k]) && dupIndentOf(lines[k]) < dupIndentOf(line)) { S = k; break; }
                }
            }
            if (S >= 0) {
                var m = DUP_LIST_ITEM_RE.exec(lines[S]);
                var I = dupIndentOf(lines[S]);
                var E = S + 1;
                while (E < lines.length && lines[E].trim() !== '' && dupIndentOf(lines[E]) > I) { E++; }
                var num = /^(\d+)([.)])$/.exec(m[2]);
                var next = num ? Number(num[1]) + 1 : 0;
                lines.splice(E, 0, m[1] + (num ? next + num[2] : m[2]) + m[3] + linkMd);
                if (num) {
                    // 後ろの同じ深さの項目の番号を 1 つずつ送る（editor は番号を振り直して保存する）
                    for (var j = E + 1; j < lines.length; j++) {
                        if (lines[j].trim() === '') { break; }
                        var ind = dupIndentOf(lines[j]);
                        if (ind < I) { break; }
                        if (ind > I) { continue; }
                        var mj = /^(\s*)(\d+)([.)])(\s+)/.exec(lines[j]);
                        if (!mj) { break; }
                        next++;
                        lines[j] = mj[1] + next + mj[3] + mj[4] + lines[j].slice(mj[0].length);
                    }
                }
                placement = 'item';
                at = E;
            } else if (!/^\s{0,3}>/.test(line) && !/^\s*\|/.test(line)) {
                // 段落の行・見出し — その行の直後
                lines.splice(L + 1, 0, linkMd);
                placement = 'line';
                at = L + 1;
            }
        }
        if (at < 0) {
            while (lines.length && lines[lines.length - 1].trim() === '') { lines.pop(); }
            if (lines.length) { lines.push(''); }
            at = lines.length;
            lines.push(linkMd, '');
            placement = 'end';
        }
        return { body: lines.join(eol), insertedAtLine: at + 1, placement: placement };
    }

    return {
        parseMarkdownLinks: parseMarkdownLinks,
        extractImagePaths: extractImagePaths,
        extractMarkdownFileLinks: extractMarkdownFileLinks,
        extractUrlWithBalancedParens: extractUrlWithBalancedParens,
        findBalancedClose: findBalancedClose,
        fileIconGlyph: fileIconGlyph,
        inlineMarkdownToText: inlineMarkdownToText,
        headingText: headingText,
        codeFenceOpen: codeFenceOpen,
        isCodeFenceClose: isCodeFenceClose,
        codeFenceLineFlags: codeFenceLineFlags,
        visibleLinkTokens: visibleLinkTokens,
        findVisibleLink: findVisibleLink,
        fileLinkMarkdown: fileLinkMarkdown,
        duplicateLinkMarkdown: duplicateLinkMarkdown,
        insertDuplicateLink: insertDuplicateLink
    };
}));
