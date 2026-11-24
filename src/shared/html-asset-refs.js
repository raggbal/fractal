'use strict';
/**
 * html-asset-refs.js — HTML / CSS の中の URL を位置つきで拾う純関数（fs を触らない）
 *
 * spec 20261119-1746-html-asset-import（D12 / D13）: HTML の参照先を運ぶ処理（取り込み・移動・複製）、
 * 「使っているか」を数える処理（Clean Notes 等）、viewer の埋め込みが同じこの 1 本を使う。
 * CommonJS + global 両対応（host は require、viewer は esbuild で bundle、webview は global HtmlAssetRefs）。
 *
 * 入力は文字列。バイトを保つ用途では、呼び出し側が Buffer を latin1 で文字列にして渡す
 * （ASCII の構文は 1 文字 = 1 バイトなので、返す位置はそのままバイト位置になる）。
 * 返す ref の [start, end) は URL の文字列そのものの位置（引用符・`url(` `)` を含まない、前後の空白も除く）。
 * 右から順に差し替えれば、ほかのバイトは変わらない。
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.HtmlAssetRefs = factory();
    }
}(typeof self !== 'undefined' ? self : this, function () {

    // 中身を markup として読まない要素（終了タグまで飛ばす）。style だけは中を CSS として読む。
    // noscript は読む（script を切った表示で出る画像も参照先として運ぶ）
    var RAW_TEXT = { script: 1, style: 1, xmp: 1, iframe: 1, noembed: 1, noframes: 1, textarea: 1, title: 1, plaintext: 1 };

    // タグごとの URL を持つ属性 → kind
    //   img: 画像として読み込まれる / srcset: srcset 構文 / media: 動画・音声 / frame: 埋め込み文書
    //   nav: リンク（a href）/ script / style（stylesheet）/ link（rel が stylesheet・icon 以外の link）/ use（svg）
    var URL_ATTRS = {
        a: { href: 'nav', 'xlink:href': 'nav' },
        area: { href: 'nav' },
        img: { src: 'img', srcset: 'srcset' },
        source: { src: 'media', srcset: 'srcset' },
        video: { src: 'media', poster: 'img' },
        audio: { src: 'media' },
        track: { src: 'media' },
        embed: { src: 'frame' },
        object: { data: 'frame' },
        iframe: { src: 'frame' },
        frame: { src: 'frame' },
        input: { src: 'img' },
        script: { src: 'script', href: 'script', 'xlink:href': 'script' },
        link: { href: 'link' },
        body: { background: 'img' },
        table: { background: 'img' },
        tr: { background: 'img' },
        td: { background: 'img' },
        th: { background: 'img' },
        image: { href: 'img', 'xlink:href': 'img' },
        feimage: { href: 'img', 'xlink:href': 'img' },
        use: { href: 'use', 'xlink:href': 'use' }
    };

    var NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };

    /** HTML の文字参照を戻す（数値参照と、URL に出てくる主な名前付き参照だけ。知らない名前はそのまま） */
    function decodeEntities(s) {
        if (!s || s.indexOf('&') < 0) { return s; }
        return s.replace(/&(#[xX][0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]*);?/g, function (m, body) {
            if (body.charAt(0) === '#') {
                var hex = body.charAt(1) === 'x' || body.charAt(1) === 'X';
                var code = parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
                if (!isFinite(code) || code < 0 || code > 0x10ffff) { return m; }
                try { return String.fromCodePoint(code); } catch (e) { return m; }
            }
            var v = NAMED_ENTITIES[body.toLowerCase()];
            return v !== undefined ? v : m;
        });
    }

    function isSpace(ch) {
        return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f';
    }

    /** 属性値（raw）の前後の空白を除いた位置 */
    function trimSpan(text, start, end) {
        while (start < end && isSpace(text.charAt(start))) { start++; }
        while (end > start && isSpace(text.charAt(end - 1))) { end--; }
        return { start: start, end: end };
    }

    /**
     * `<` の位置から開始タグを読む。返り値: { name, attrs:[{name, start, end, quote}], end }（end = `>` の次）。
     * 属性値の start/end は引用符の内側。タグが閉じずに文書が終わったら null（以降は text 扱い）。
     */
    function parseStartTag(text, lt) {
        var n = text.length;
        var j = lt + 1;
        var nameStart = j;
        while (j < n && !isSpace(text.charAt(j)) && text.charAt(j) !== '/' && text.charAt(j) !== '>') { j++; }
        var name = text.slice(nameStart, j).toLowerCase();
        var attrs = [];
        for (;;) {
            while (j < n && (isSpace(text.charAt(j)) || text.charAt(j) === '/')) { j++; }
            if (j >= n) { return null; }
            if (text.charAt(j) === '>') { j++; break; }
            var an = j;
            // 属性名の 1 文字目は `=` でもよい（仕様どおり）。以降は空白・/・>・= まで
            j++;
            while (j < n && !isSpace(text.charAt(j)) && text.charAt(j) !== '/' && text.charAt(j) !== '>' && text.charAt(j) !== '=') { j++; }
            var attrName = text.slice(an, j).toLowerCase();
            var k = j;
            while (k < n && isSpace(text.charAt(k))) { k++; }
            if (k < n && text.charAt(k) === '=') {
                k++;
                while (k < n && isSpace(text.charAt(k))) { k++; }
                if (k >= n) { return null; }
                var q = text.charAt(k);
                if (q === '"' || q === "'") {
                    var close = text.indexOf(q, k + 1);
                    if (close < 0) { return null; }
                    attrs.push({ name: attrName, start: k + 1, end: close, quote: q });
                    j = close + 1;
                } else {
                    var vs = k;
                    while (k < n && !isSpace(text.charAt(k)) && text.charAt(k) !== '>') { k++; }
                    attrs.push({ name: attrName, start: vs, end: k, quote: '' });
                    j = k;
                }
            } else {
                attrs.push({ name: attrName, start: -1, end: -1, quote: '' });
                // 値なし属性: j はそのまま（次の属性へ）
            }
        }
        return { name: name, attrs: attrs, end: j };
    }

    /** raw text 要素の終了タグ `</name` を探す（大文字小文字を区別しない）。返り値: { start, end }（end = `>` の次） */
    function findCloseTag(text, lower, from, name) {
        var needle = '</' + name;
        var i = from;
        for (;;) {
            var p = lower.indexOf(needle, i);
            if (p < 0) { return { start: text.length, end: text.length }; }
            var after = text.charAt(p + needle.length);
            if (after === '' || after === '>' || after === '/' || isSpace(after)) {
                var gt = text.indexOf('>', p + needle.length);
                return { start: p, end: gt < 0 ? text.length : gt + 1 };
            }
            i = p + needle.length;
        }
    }

    function attrValue(text, attr) {
        if (!attr || attr.start < 0) { return ''; }
        return decodeEntities(text.slice(attr.start, attr.end));
    }

    function makeRef(text, start, end, info) {
        var sp = trimSpan(text, start, end);
        var raw = text.slice(sp.start, sp.end);
        var ref = {
            start: sp.start,
            end: sp.end,
            raw: raw,
            url: info.decode === false ? raw : decodeEntities(raw),
            kind: info.kind,
            tag: info.tag || '',
            attr: info.attr || '',
            tagStart: (info.tagStart !== undefined && info.tagStart !== null) ? info.tagStart : -1,
            tagEnd: (info.tagEnd !== undefined && info.tagEnd !== null) ? info.tagEnd : -1
        };
        if (info.rel) { ref.rel = info.rel; }
        return ref;
    }

    /**
     * srcset の値（raw）から各候補の URL の位置を拾う（HTML の srcset 構文: URL は空白を含まない連なり、
     * 末尾の `,` は区切り、記述子は `,` まで）。
     */
    function scanSrcset(text, start, end, info, out) {
        var i = start;
        while (i < end) {
            while (i < end && (isSpace(text.charAt(i)) || text.charAt(i) === ',')) { i++; }
            if (i >= end) { break; }
            var us = i;
            while (i < end && !isSpace(text.charAt(i))) { i++; }
            var ue = i;
            // URL の末尾の `,` は候補の区切り（記述子なし）
            var hadComma = false;
            while (ue > us && text.charAt(ue - 1) === ',') { ue--; hadComma = true; }
            if (ue > us) { out.push(makeRef(text, us, ue, info)); }
            if (hadComma) { continue; }
            // 記述子を `,` まで飛ばす（括弧の中の `,` は区切りではない）
            var depth = 0;
            while (i < end) {
                var ch = text.charAt(i);
                if (ch === '(') { depth++; } else if (ch === ')') { if (depth > 0) { depth--; } } else if (ch === ',' && depth === 0) { i++; break; }
                i++;
            }
        }
    }

    // 属性の中の CSS で引用符として扱う文字参照（style="background:url(&quot;a.png&quot;)"）
    var ATTR_QUOTE_ENTITIES = ['&quot;', '&#34;', '&#x22;', '&#X22;', '&apos;', '&#39;', '&#x27;', '&#X27;'];

    function quoteAt(text, i, inAttr) {
        var ch = text.charAt(i);
        if (ch === '"' || ch === "'") { return ch; }
        if (inAttr && ch === '&') {
            for (var k = 0; k < ATTR_QUOTE_ENTITIES.length; k++) {
                var e = ATTR_QUOTE_ENTITIES[k];
                if (text.substr(i, e.length) === e) { return e; }
            }
        }
        return '';
    }

    /** 引用符 q（文字または文字参照）で始まる文字列の終わり（閉じ引用符の位置）。CSS の `\` エスケープを飛ばす */
    function findQuoteEnd(text, from, end, q) {
        var i = from;
        while (i < end) {
            var ch = text.charAt(i);
            if (ch === '\\') { i += 2; continue; }
            if (q.length === 1 ? ch === q : text.substr(i, q.length) === q) { return i; }
            if (ch === '\n' && q.length === 1) { return -1; } // CSS の文字列は改行で壊れる
            i++;
        }
        return -1;
    }

    /**
     * CSS の中の `url(...)` と `@import "..."` の URL を拾う。text の [start, end) を CSS として読む。
     * opts.inAttr = style 属性の中（`&quot;` 等を引用符として扱う）。
     * `\` エスケープを含む URL は拾わない（書き換えで壊さないため — まれ）。
     */
    function scanCssRange(text, start, end, opts, out) {
        var inAttr = !!(opts && opts.inAttr);
        var base = { tag: (opts && opts.tag) || '', attr: (opts && opts.attr) || '', tagStart: opts && opts.tagStart, tagEnd: opts && opts.tagEnd, decode: inAttr };
        // 範囲だけ小文字にする（文書全体を style 属性ごとに小文字化すると O(n×属性数) になる）
        var lowerSeg = text.slice(start, end).toLowerCase();
        var lowerAt = function (pos, len) { return lowerSeg.substr(pos - start, len); };
        var i = start;
        var pendingImport = false;
        while (i < end) {
            var ch = text.charAt(i);
            if (ch === '/' && text.charAt(i + 1) === '*') {
                var ce = text.indexOf('*/', i + 2);
                i = ce < 0 || ce >= end ? end : ce + 2;
                continue;
            }
            var q = quoteAt(text, i, inAttr);
            if (q) {
                var qe = findQuoteEnd(text, i + q.length, end, q);
                if (qe < 0) { i += q.length; continue; }
                if (pendingImport) {
                    var s1 = i + q.length;
                    if (text.slice(s1, qe).indexOf('\\') < 0) {
                        out.push(makeRef(text, s1, qe, { kind: 'css-import', tag: base.tag, attr: base.attr, tagStart: base.tagStart, tagEnd: base.tagEnd, decode: base.decode }));
                    }
                    pendingImport = false;
                }
                i = qe + q.length;
                continue;
            }
            if (ch === '@' && lowerAt(i, 7) === '@import') {
                pendingImport = true;
                i += 7;
                continue;
            }
            if ((ch === 'u' || ch === 'U') && lowerAt(i, 4) === 'url(' && !/[a-zA-Z0-9_-]/.test(text.charAt(i - 1) || ' ')) {
                var j = i + 4;
                while (j < end && isSpace(text.charAt(j))) { j++; }
                var uq = quoteAt(text, j, inAttr);
                var us, ue, after;
                if (uq) {
                    us = j + uq.length;
                    ue = findQuoteEnd(text, us, end, uq);
                    if (ue < 0) { i = j + uq.length; continue; }
                    after = text.indexOf(')', ue + uq.length);
                    if (after < 0 || after >= end) { after = end; }
                } else {
                    us = j;
                    ue = j;
                    while (ue < end && text.charAt(ue) !== ')' && !isSpace(text.charAt(ue)) && text.charAt(ue) !== '"' && text.charAt(ue) !== "'") { ue++; }
                    after = text.indexOf(')', ue);
                    if (after < 0 || after >= end) { after = end; }
                }
                if (ue > us && text.slice(us, ue).indexOf('\\') < 0) {
                    out.push(makeRef(text, us, ue, { kind: pendingImport ? 'css-import' : 'css-url', tag: base.tag, attr: base.attr, tagStart: base.tagStart, tagEnd: base.tagEnd, decode: base.decode }));
                }
                pendingImport = false;
                i = after + 1;
                continue;
            }
            if (ch === ';' || ch === '{' || ch === '}') { pendingImport = false; }
            i++;
        }
    }

    /** CSS 文字列全体を読む（.css ファイル用）。位置は text の中の位置 */
    function scanCssRefs(text) {
        var out = [];
        scanCssRange(String(text || ''), 0, String(text || '').length, null, out);
        return out;
    }

    /**
     * HTML の中の URL を全部拾う。返り値: { refs, baseHref }
     * - refs: 文書順。kind は URL_ATTRS の値 / 'srcset' / 'css-url' / 'css-import'（style 属性・<style> の中）。
     *   link は rel で kind を分ける（stylesheet → 'style'、icon 系 → 'img'、ほか 'link'）。
     *   script の ref には elementEnd（`</script>` の次）を付ける（viewer が inline に差し替えるため）。
     * - baseHref: 最初の `<base href>` の値（文字参照を戻したもの）。無ければ null。
     */
    function scanHtmlRefs(text) {
        text = String(text || '');
        var refs = [];
        var baseHref = null;
        var n = text.length;
        var lower = null; // 終了タグ探し用（raw text 要素が出たときに 1 回だけ作る）
        var i = 0;
        while (i < n) {
            var lt = text.indexOf('<', i);
            if (lt < 0) { break; }
            if (text.substr(lt, 4) === '<!--') {
                var ce = text.indexOf('-->', lt + 4);
                i = ce < 0 ? n : ce + 3;
                continue;
            }
            if (text.substr(lt, 9) === '<![CDATA[') {
                var cd = text.indexOf(']]>', lt + 9);
                i = cd < 0 ? n : cd + 3;
                continue;
            }
            var c1 = text.charAt(lt + 1);
            if (c1 === '!' || c1 === '?' || c1 === '/') {
                var gt = text.indexOf('>', lt + 2);
                i = gt < 0 ? n : gt + 1;
                continue;
            }
            if (!/[A-Za-z]/.test(c1)) { i = lt + 1; continue; }
            var tag = parseStartTag(text, lt);
            if (!tag) { break; }
            var name = tag.name;
            var map = URL_ATTRS[name] || null;
            var rel = '';
            if (name === 'link') {
                for (var r = 0; r < tag.attrs.length; r++) {
                    if (tag.attrs[r].name === 'rel') { rel = attrValue(text, tag.attrs[r]).toLowerCase(); }
                }
            }
            var scriptRef = null;
            for (var a = 0; a < tag.attrs.length; a++) {
                var at = tag.attrs[a];
                if (at.start < 0) { continue; }
                if (name === 'base' && at.name === 'href') {
                    if (baseHref === null) { baseHref = attrValue(text, at).trim(); }
                    continue;
                }
                if (at.name === 'style') {
                    scanCssRange(text, at.start, at.end, { inAttr: true, tag: name, attr: 'style', tagStart: lt, tagEnd: tag.end }, refs);
                    continue;
                }
                var kind = map && Object.prototype.hasOwnProperty.call(map, at.name) ? map[at.name] : null;
                if (!kind) { continue; }
                if (name === 'link') {
                    var relTokens = rel.split(/\s+/);
                    if (relTokens.indexOf('stylesheet') >= 0) { kind = 'style'; } else if (/(^|\s)(icon|apple-touch-icon|apple-touch-icon-precomposed|mask-icon)(\s|$)/.test(rel)) { kind = 'img'; }
                }
                var info = { kind: kind, tag: name, attr: at.name, tagStart: lt, tagEnd: tag.end, rel: rel || undefined };
                if (kind === 'srcset') {
                    scanSrcset(text, at.start, at.end, info, refs);
                } else {
                    var ref = makeRef(text, at.start, at.end, info);
                    if (ref.end > ref.start) {
                        refs.push(ref);
                        if (name === 'script' && kind === 'script') { scriptRef = ref; }
                    }
                }
            }
            i = tag.end;
            if (RAW_TEXT[name]) {
                if (name === 'plaintext') { break; }
                if (lower === null) { lower = text.toLowerCase(); }
                var close = findCloseTag(text, lower, tag.end, name);
                if (name === 'style') {
                    scanCssRange(text, tag.end, close.start, { tag: 'style', attr: '', tagStart: lt, tagEnd: tag.end }, refs);
                }
                if (scriptRef) { scriptRef.elementEnd = close.end; }
                i = close.end;
            }
        }
        return { refs: refs, baseHref: baseHref };
    }

    /**
     * ローカルを指す URL か（コピー・埋め込みの対象になりうるか）。
     * false: 空 / `#…` だけ / `//host/…` / scheme 付き（http・https・data・blob・mailto・javascript・fractal 等）。
     * true: 相対パス / `/…` の絶対パス / `C:\…` / `file:`。
     */
    function isLocalRef(u) {
        var s = String(u === undefined || u === null ? '' : u).trim();
        if (!s || s.charAt(0) === '#' || s.charAt(0) === '?') { return false; }
        var t = s.replace(/\\/g, '/');
        if (t.substr(0, 2) === '//') { return false; }
        if (/^[a-zA-Z]:\//.test(t)) { return true; }
        var m = /^([a-zA-Z][a-zA-Z0-9+.\-]*):/.exec(t);
        if (m) { return m[1].toLowerCase() === 'file'; }
        if (/^\{\{|^\$\{|^<%/.test(s)) { return false; } // テンプレートの差し込み（実体のパスではない）
        return true;
    }

    /** URL を「パス」と「`?…` `#…` の後ろ」に分ける */
    function splitRefSuffix(u) {
        var s = String(u === undefined || u === null ? '' : u);
        var q = s.indexOf('?');
        var h = s.indexOf('#');
        var k = q < 0 ? h : (h < 0 ? q : Math.min(q, h));
        if (k < 0) { return { path: s, suffix: '' }; }
        return { path: s.slice(0, k), suffix: s.slice(k) };
    }

    /**
     * 相対パス（`/` 区切り）を URL に書ける ASCII にする。セグメントごとに percent-encode し、
     * 引用符なしの属性・CSS の url() でも壊れないよう `'` `(` `)` `*` `!` も符号化する。`.` `..` はそのまま。
     */
    function encodeUrlPath(relPosix) {
        return String(relPosix || '').split('/').map(function (seg) {
            if (seg === '' || seg === '.' || seg === '..') { return seg; }
            return encodeURIComponent(seg).replace(/[!'()*]/g, function (c) {
                return '%' + c.charCodeAt(0).toString(16).toUpperCase();
            });
        }).join('/');
    }

    /**
     * 文書の先頭（1024 文字）の `<meta charset>` / `<meta http-equiv=Content-Type content="...charset=...">` の値。
     * 無ければ null（呼び出し側の既定は utf-8）。
     */
    function sniffHtmlCharset(text) {
        var head = String(text || '').slice(0, 1024);
        var m = /<meta[^>]*?charset\s*=\s*["']?\s*([A-Za-z0-9._:\-]+)/i.exec(head);
        return m ? m[1].toLowerCase() : null;
    }

    /** CSS の先頭の `@charset "…";`。無ければ null */
    function sniffCssCharset(text) {
        var m = /^@charset\s+"([A-Za-z0-9._:\-]+)"\s*;/i.exec(String(text || ''));
        return m ? m[1].toLowerCase() : null;
    }

    return {
        scanHtmlRefs: scanHtmlRefs,
        scanCssRefs: scanCssRefs,
        isLocalRef: isLocalRef,
        splitRefSuffix: splitRefSuffix,
        encodeUrlPath: encodeUrlPath,
        decodeEntities: decodeEntities,
        sniffHtmlCharset: sniffHtmlCharset,
        sniffCssCharset: sniffCssCharset
    };
}));
