/**
 * viewer-html/index.mjs — HTML viewer の埋め込み（spec 20261119-1746-html-asset-import D6 / paths.md V1）
 *
 * sandbox の blob iframe（opaque origin）からはローカルの資源が読めない（Electron は request guard が断る —
 * ADR-0014。VS Code も service worker が答えない）。そこで親（viewer。webview の資源の URL を fetch できる）が
 * HTML が参照する画像・CSS・フォント・script（下の一覧に載るもの）を読み、data: / inline にして HTML に埋め込んでから blob にする。
 * iframe の sandbox・継承 CSP・request guard は変えない（埋め込んだ画像は HTML の script から読める — 受容）。
 *
 * - 埋め込むのは、host が実体（realpath）で範囲の中と確かめた一覧（opts.embedAllow — htmlEmbedAllowList を webview の
 *   資源の URL にしたもの）に、参照の URL の復号した path が完全一致で載っているものだけ（HTML と同じ origin）。
 *   一覧の無い面（古い host）は何も埋め込まない（base だけ）。webview は URL の字面しか見えず、範囲の中の symlink が
 *   外のファイルを指していても分からないため（spec 20261119-1746 SEC-1 / D2）。符号化した区切り（%2F 等）は一覧にあっても読まない
 * - 画像（img src・srcset・video poster・input src・svg の image・CSS の url()）とフォント（CSS の url()）→ data:
 * - <link rel=stylesheet> → <style>（中の url() と @import も CSS の URL から同じ決まりで。@import は CSS_MAX_DEPTH 段まで）
 * - classic な <script src>（type=module・nomodule 以外）→ src を data: に（defer・async・順番はそのまま。
 *   実行できるかは今までどおり nonce で決まる — script を許可していない面では動かない）
 * - それ以外（PDF・HTML・a href・iframe・動画の本体など）は埋め込まない。1 ファイル 20MB・合計 100MB まで
 *   （data: は元の約 1.33 倍のメモリを使う）。読めない・上限を超えた参照は元のまま（base が効く）
 * URL の位置は host の転送・cleanup と同じ src/shared/html-asset-refs.js で拾う（D13）。
 */
import refsLib from '../../shared/html-asset-refs.js';

const { scanHtmlRefs, scanCssRefs, isLocalRef, splitRefSuffix, decodeEntities, sniffCssCharset } = refsLib;

/** 1 ファイルの上限（D6） */
export const MAX_FILE_BYTES = 20 * 1024 * 1024;
/** 1 つの HTML に埋め込む合計（D6）。同じ資源を何度使っても使うたびに数える（出来上がる HTML の大きさの上限） */
export const MAX_TOTAL_BYTES = 100 * 1024 * 1024;
/** 同時に読む数 */
export const FETCH_CONCURRENCY = 4;
/** CSS の @import をたどる段数（<link> の CSS が 1 段目） */
export const CSS_MAX_DEPTH = 8;
/** 1 つの HTML から読む資源の数（同じ URL は 1 回。viewer の上限 — 転送の FOLDER_IMPORT_MAX_FILES とは別物） */
export const MAX_ASSETS = 2000;

const IMAGE_MIME = {
    png: 'image/png', apng: 'image/apng', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
    webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp', ico: 'image/x-icon', avif: 'image/avif',
};
const FONT_MIME = {
    woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', eot: 'application/vnd.ms-fontobject',
};
// charset は付けない（BOM → script の charset 属性 → 文書の文字コード = 外部 script と同じ決まりで読まれる）
const SCRIPT_MIME = 'text/javascript';

function safeDecode(s) {
    try { return decodeURIComponent(s); } catch (e) { return null; }
}

/** path の最後の名前の拡張子（小文字。無ければ ''） */
function extOf(pathname) {
    const name = pathname.slice(pathname.lastIndexOf('/') + 1);
    const dot = name.lastIndexOf('.');
    return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/** 参照の `#…`（元の書き方のまま。`?…` は data: の中身を壊すので付けない） */
function hashOf(u) {
    const suffix = splitRefSuffix(String(u || '').trim()).suffix;
    const h = suffix.indexOf('#');
    return h >= 0 ? suffix.slice(h) : '';
}

function keyOf(u) {
    return u.href.split('#')[0];
}

/** ローカルを指す参照だけ URL にする（http(s)・data:・#… 等は null = 触らない） */
function resolveLocal(ref, base) {
    if (!isLocalRef(ref)) { return null; }
    try { return new URL(String(ref).trim(), base); } catch (e) { return null; }
}

/**
 * 埋め込んでよいか: 同じ origin で、復号した path が host の一覧に完全一致で載っている（spec 20261119-1746 SEC-1）。
 * %2F %5C %00（符号化した区切り・NUL）と、点と空白だけの名前（Windows で .. に化ける）は一覧にあっても読まない
 */
function isAllowed(u, allow) {
    if (u.origin !== allow.origin) { return false; }
    const p = u.pathname;
    if (/%(?:2f|5c|00)/i.test(p)) { return false; }
    const d = safeDecode(p);
    if (d === null || d.indexOf('\\') >= 0) { return false; }
    if (d.split('/').some((seg) => seg !== '' && /^[. ]+$/.test(seg))) { return false; }
    return allow.paths.has(d);
}

/**
 * 許す一覧: host が渡した embedAllow（webview の資源の絶対 URL。`/` で始まる path も同じ origin の path として受ける）を、
 * HTML と同じ origin のものだけ復号した path の集合にする。相対・別の origin・壊れた項目は捨てる。
 * 一覧が無い・空なら paths は空（= 何も埋め込まない）。HTML の URL が opaque origin（file: 等）なら null
 */
export function allowedPlaces(htmlUrl, embedAllow) {
    let base;
    try { base = new URL(htmlUrl); } catch (e) { return null; }
    if (!base.origin || base.origin === 'null') { return null; } // file: 等の opaque origin では比べられない
    const paths = new Set();
    for (const entry of Array.isArray(embedAllow) ? embedAllow : []) {
        const s = String(entry || '');
        if (!/^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(s)) { continue; } // 絶対 URL か絶対 path だけ
        let u;
        try { u = new URL(s, base); } catch (e) { continue; }
        if (u.origin !== base.origin) { continue; }
        const d = safeDecode(u.pathname);
        if (d) { paths.add(d); }
    }
    return { origin: base.origin, paths };
}

/** 同時に n 本まで fn を走らせる（fn は throw しない前提。throw したら null） */
function createLimiter(n) {
    let active = 0;
    const queue = [];
    const pump = () => {
        while (active < n && queue.length > 0) {
            const job = queue.shift();
            active++;
            Promise.resolve().then(job.fn).then(job.resolve, () => job.resolve(null)).finally(() => {
                active--;
                pump();
            });
        }
    };
    return (fn) => new Promise((resolve) => { queue.push({ fn, resolve }); pump(); });
}

/** body を max バイトまで読む（超えたら読むのをやめて null） */
async function readCapped(resp, max) {
    const len = Number(resp.headers && resp.headers.get('content-length'));
    if (len > max) {
        try { if (resp.body) { await resp.body.cancel(); } } catch (e) { /* best-effort */ }
        return null;
    }
    if (!resp.body || typeof resp.body.getReader !== 'function') {
        const buf = new Uint8Array(await resp.arrayBuffer());
        return buf.byteLength > max ? null : buf;
    }
    const reader = resp.body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) { break; }
        total += value.byteLength;
        if (total > max) {
            try { await reader.cancel(); } catch (e) { /* best-effort */ }
            return null;
        }
        chunks.push(value);
    }
    const out = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) { out.set(c, off); off += c.byteLength; }
    return out;
}

function toDataUrl(bytes, mime) {
    if (typeof FileReader === 'function') {
        // FileReader は base64 化を main thread の外で行う（大きな画像でも UI を固めない）
        return new Promise((resolve, reject) => {
            const fr = new FileReader();
            fr.onload = () => resolve(String(fr.result));
            fr.onerror = () => reject(fr.error || new Error('read failed'));
            fr.readAsDataURL(new Blob([bytes], { type: mime }));
        });
    }
    // FileReader の無い環境（Node の単体テスト）
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
        bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return Promise.resolve(`data:${mime};base64,${btoa(bin)}`);
}

/** CSS のバイト列 → 文字列（BOM → @charset → utf-8。@charset の utf-16 は utf-8 として読む — CSS の決まり） */
function decodeCss(bytes) {
    let label = 'utf-8';
    if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
        label = 'utf-16be';
    } else if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
        label = 'utf-16le';
    } else if (!(bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf)) {
        const head = String.fromCharCode.apply(null, bytes.subarray(0, Math.min(bytes.length, 1024)));
        const cs = sniffCssCharset(head);
        if (cs && !/^utf-?16/.test(cs)) { label = cs; }
    }
    try { return new TextDecoder(label).decode(bytes); } catch (e) { return new TextDecoder('utf-8').decode(bytes); }
}

function createContext(htmlUrl, o) {
    const allow = allowedPlaces(htmlUrl, o.embedAllow);
    // 一覧の無い面（古い host・host が確かめられなかった）は何も読まない・埋め込まない（base だけ — SEC-1）
    if (!allow || allow.paths.size === 0) { return null; }
    const fetchFn = typeof o.fetch === 'function' ? o.fetch : (u) => fetch(u);
    const limit = createLimiter(o.concurrency || FETCH_CONCURRENCY);
    const maxFile = o.maxFileBytes || MAX_FILE_BYTES;
    const maxTotal = o.maxTotalBytes || MAX_TOTAL_BYTES;
    const cache = new Map();
    const ctx = {
        htmlUrl: new URL(htmlUrl).href,
        allow,
        left: maxTotal,   // 埋め込める残り（使うたびに減らす）
        fetched: 0,       // 読んだ量（合計の上限に達したら新しくは読まない）
        inlined: 0,
        charge(n) {
            if (n > ctx.left) { return false; }
            ctx.left -= n;
            return true;
        },
        fetchBytes(key) {
            return limit(async () => {
                if (ctx.fetched >= maxTotal) { return null; }
                try {
                    const resp = await fetchFn(key);
                    if (!resp || !resp.ok) { return null; }
                    const bytes = await readCapped(resp, maxFile);
                    if (bytes) { ctx.fetched += bytes.byteLength; }
                    return bytes;
                } catch (e) {
                    return null;
                }
            });
        },
        cached(k, fn) {
            if (cache.has(k)) { return cache.get(k); }
            if (cache.size >= MAX_ASSETS) { return Promise.resolve(null); }
            const p = fn().catch(() => null);
            cache.set(k, p);
            return p;
        },
        /** 画像・フォント・script → { dataUrl, size }（同じ URL は 1 回だけ読む） */
        asset(u, mime) {
            const key = keyOf(u);
            return ctx.cached('a:' + key, async () => {
                const bytes = await ctx.fetchBytes(key);
                if (!bytes) { return null; }
                return { dataUrl: await toDataUrl(bytes, mime), size: bytes.byteLength };
            });
        },
        /** CSS → { text, size, url, key } */
        css(u) {
            const key = keyOf(u);
            return ctx.cached('c:' + key, async () => {
                const bytes = await ctx.fetchBytes(key);
                if (!bytes) { return null; }
                return { text: decodeCss(bytes), size: bytes.byteLength, url: u.href, key };
            });
        },
    };
    return ctx;
}

/** 位置の重ならない差し替えを左から当てる（重なるものは後のほうを捨てる） */
function applyEdits(text, edits) {
    if (edits.length === 0) { return text; }
    edits.sort((a, b) => a.start - b.start);
    const parts = [];
    let pos = 0;
    for (const e of edits) {
        if (e.start < pos) { continue; }
        parts.push(text.slice(pos, e.start), e.text);
        pos = e.end;
    }
    parts.push(text.slice(pos));
    return parts.join('');
}

/** <style> に入れる CSS: `</` を CSS のエスケープ `<\/` にする（`</style` で要素が閉じない・`</head` を探す注入とぶつからない） */
function escapeForStyleElement(css) {
    return css.replace(/<\//g, '<\\/');
}

function escAttr(s) {
    return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

/** 移した CSS の中で埋め込まなかった相対 URL を CSS の場所で絶対にする（引用符なしの url() でも壊れない形） */
function absoluteRefText(u) {
    return u.href.replace(/[()'"\s\\]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'));
}

function attrOf(tagText, name) {
    const m = new RegExp('\\s' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s"\'>]+))', 'i').exec(tagText);
    if (!m) { return null; }
    return decodeEntities(m[1] !== undefined ? m[1] : (m[2] !== undefined ? m[2] : m[3]));
}

function hasAttr(tagText, name) {
    return new RegExp('\\s' + name + '(?=[\\s=/>])', 'i').test(tagText);
}

/** classic script か（type なし・空・JavaScript の MIME。module・nomodule・ほかの type は埋め込まない） */
function isClassicScriptTag(tagText) {
    if (hasAttr(tagText, 'nomodule')) { return false; }
    const t = attrOf(tagText, 'type');
    if (t === null) { return true; }
    const essence = t.split(';')[0].trim().toLowerCase();
    return essence === ''
        || /^(?:text|application)\/(?:x-)?(?:java|ecma)script$|^text\/javascript1\.[0-5]$|^text\/(?:jscript|livescript)$/.test(essence);
}

/** `</name` の位置（html-asset-refs の終了タグ探しと同じ判定） */
function findCloseTagStart(lower, from, name) {
    const needle = '</' + name;
    let i = from;
    for (;;) {
        const p = lower.indexOf(needle, i);
        if (p < 0) { return lower.length; }
        const after = lower.charAt(p + needle.length);
        if (after === '' || after === '>' || after === '/' || /\s/.test(after)) { return p; }
        i = p + needle.length;
    }
}

/**
 * `@import` の規則の範囲（`@import` から `;` まで）と、URL の後ろの条件（media 等）。壊れていれば null
 */
function importRuleRange(text, lower, r) {
    const at = lower.lastIndexOf('@import', r.start);
    if (at < 0) { return null; }
    const n = text.length;
    let i = r.end;
    const q = text.charAt(i);
    if (q === '"' || q === "'") { i++; }
    if (/url\(\s*["']?$/.test(lower.slice(at + 7, r.start))) {
        const close = text.indexOf(')', i);
        if (close < 0) { return null; }
        i = close + 1;
    }
    const condStart = i;
    let depth = 0;
    while (i < n) {
        const ch = text.charAt(i);
        if (ch === '"' || ch === "'") {
            const e = text.indexOf(ch, i + 1);
            if (e < 0) { return null; }
            i = e + 1;
            continue;
        }
        if (ch === '(') {
            depth++;
        } else if (ch === ')') {
            depth = Math.max(0, depth - 1);
        } else if (depth === 0 && ch === ';') {
            break;
        } else if (depth === 0 && (ch === '{' || ch === '}')) {
            return null;
        }
        i++;
    }
    return { start: at, end: i < n ? i + 1 : n, cond: text.slice(condStart, i) };
}

/** media の条件だけか（layer・supports つきの @import は中身に置き換えると意味が変わるので埋め込まない） */
function isMediaOnlyCondition(cond) {
    return !/\blayer\b|\bsupports\s*\(/i.test(cond);
}

function planCssRef(r, text, lower, sheetUrl, ctx, depth, stack) {
    const u = resolveLocal(r.url, sheetUrl);
    if (r.kind === 'css-import') {
        const rule = importRuleRange(text, lower, r);
        let css = null;
        if (u && rule && depth < CSS_MAX_DEPTH && isAllowed(u, ctx.allow) && extOf(u.pathname) === 'css'
            && isMediaOnlyCondition(rule.cond) && stack.indexOf(keyOf(u)) < 0) {
            css = ctx.css(u);
        }
        return { type: 'import', r, u, rule, css };
    }
    if (!u) { return null; }
    const ext = extOf(u.pathname);
    const mime = IMAGE_MIME[ext] || FONT_MIME[ext];
    return { type: 'asset', r, u, asset: (mime && isAllowed(u, ctx.allow)) ? ctx.asset(u, mime) : null };
}

/**
 * CSS の url() と @import を埋め込む。返り値 { imports, body }:
 * imports = 先頭へ移した @import（前の @import を中身に置き換えると、後ろの @import は規則の後ろになって効かなくなるため）
 * absolutize = この CSS を元の場所から動かす（<link> の CSS・@import の中身）。埋め込まなかった相対 URL を CSS の場所で絶対にする
 */
async function buildCss(text, sheetUrl, ctx, depth, absolutize, stack) {
    const out = { imports: [], body: text };
    const refs = scanCssRefs(text);
    if (refs.length === 0) { return out; }
    const lower = text.toLowerCase();
    // 読み込みは先に全部始め、置き換えは CSS の中の順に（上限の数え方を順番どおりにする）
    const plans = refs.map((r) => planCssRef(r, text, lower, sheetUrl, ctx, depth, stack));
    const edits = [];
    let inlinedImport = false;
    for (const p of plans) {
        if (!p) { continue; }
        if (p.type === 'asset') {
            const a = p.asset ? await p.asset : null;
            if (a && ctx.charge(a.size)) {
                ctx.inlined++;
                edits.push({ start: p.r.start, end: p.r.end, text: a.dataUrl + hashOf(p.r.raw) });
                continue;
            }
        } else {
            const c = p.css ? await p.css : null;
            if (c && ctx.charge(c.size)) {
                const child = await buildCss(c.text, c.url, ctx, depth + 1, true, stack.concat(c.key));
                ctx.inlined++;
                const cond = p.rule.cond.trim();
                let body = child.body;
                if (cond) {
                    // 条件つきは @media で包む。中で埋め込めなかった @import は @media の中では効かないので落とす
                    body = `@media ${cond} {\n${child.body}\n}`;
                } else {
                    out.imports.push(...child.imports);
                }
                edits.push({ start: p.rule.start, end: p.rule.end, text: body });
                inlinedImport = true;
                continue;
            }
            if (inlinedImport && p.rule) {
                const urlText = (absolutize && p.u) ? absoluteRefText(p.u) : p.r.raw;
                let rule = text.slice(p.rule.start, p.r.start) + urlText + text.slice(p.r.end, p.rule.end);
                if (!/;\s*$/.test(rule)) { rule += ';'; }
                out.imports.push(rule);
                edits.push({ start: p.rule.start, end: p.rule.end, text: '' });
                continue;
            }
        }
        if (absolutize && p.u) {
            edits.push({ start: p.r.start, end: p.r.end, text: absoluteRefText(p.u) });
        }
    }
    out.body = applyEdits(text, edits);
    return out;
}

function joinCss(flat) {
    return flat.imports.length > 0 ? flat.imports.join('\n') + '\n' + flat.body : flat.body;
}

/** HTML の 1 つの参照をどう埋め込むか（埋め込まないなら null）。読み込みはここで始める */
function planHtmlRef(r, html, ctx) {
    if (r.kind !== 'style' && r.kind !== 'script' && r.kind !== 'img' && r.kind !== 'srcset'
        && !(r.kind === 'css-url' && r.attr === 'style')) {
        return null; // nav（a href）・frame・media・use・link（stylesheet 以外）は埋め込まない
    }
    const u = resolveLocal(r.url, ctx.htmlUrl);
    if (!u || !isAllowed(u, ctx.allow)) { return null; }
    const ext = extOf(u.pathname);
    if (r.kind === 'style') {
        // <link rel=stylesheet>。alternate（既定では効かない）と disabled はそのまま
        if (ext !== 'css' || /(^|\s)alternate(\s|$)/.test(r.rel || '')) { return null; }
        const tagText = html.slice(r.tagStart, r.tagEnd);
        if (hasAttr(tagText, 'disabled')) { return null; }
        return { type: 'link', start: r.tagStart, end: r.tagEnd, media: attrOf(tagText, 'media'), css: ctx.css(u) };
    }
    if (r.kind === 'script') {
        if (r.tag !== 'script' || ext !== 'js' || !isClassicScriptTag(html.slice(r.tagStart, r.tagEnd))) { return null; }
        return { type: 'asset', start: r.start, end: r.end, raw: r.raw, asset: ctx.asset(u, SCRIPT_MIME) };
    }
    if (r.tag === 'link') { return null; } // icon は iframe の中では見えない
    const mime = IMAGE_MIME[ext] || (r.kind === 'css-url' ? FONT_MIME[ext] : undefined);
    if (!mime) { return null; }
    return { type: 'asset', start: r.start, end: r.end, raw: r.raw, asset: ctx.asset(u, mime) };
}

/**
 * HTML の中のローカルの画像・CSS・フォント・script を埋め込んだ HTML を返す。
 * @param {string} html 文書（文字列）
 * @param {string} htmlUrl HTML 自身の絶対 URL（webview の資源の URL。相対参照の基準）
 * @param {{embedAllow?: string[], fetch?: (url: string) => Promise<Response>, maxFileBytes?: number, maxTotalBytes?: number, concurrency?: number}} [opts]
 *   embedAllow = 埋め込んでよいファイルの webview の URL（host の htmlEmbedAllowList。無ければ何も埋め込まない — SEC-1）
 * @returns {Promise<{html: string, inlined: number}>} inlined = 埋め込んだ参照の数（0 なら html は元のまま）
 * throw しない（読めないものは元のまま）。文書の <base href> が外部なら何もしない（D12 と同じ）
 */
export async function inlineHtmlAssets(html, htmlUrl, opts) {
    const src = String(html === undefined || html === null ? '' : html);
    const result = { html: src, inlined: 0 };
    const ctx = createContext(htmlUrl, opts || {});
    if (!ctx) { return result; }
    const scan = scanHtmlRefs(src);
    if (scan.baseHref && !isLocalRef(scan.baseHref)) { return result; }
    const jobs = [];
    const styleSeen = new Set();
    let lower = null;
    for (const r of scan.refs) {
        if (r.tag === 'style' && !r.attr) {
            // <style> の中は要素ごと（url() と @import をまとめて CSS として — 1 要素 1 回）
            if (styleSeen.has(r.tagStart)) { continue; }
            styleSeen.add(r.tagStart);
            if (lower === null) { lower = src.toLowerCase(); }
            jobs.push({ type: 'styleEl', start: r.tagEnd, end: findCloseTagStart(lower, r.tagEnd, 'style') });
            continue;
        }
        const job = planHtmlRef(r, src, ctx);
        if (job) { jobs.push(job); }
    }
    const edits = [];
    for (const j of jobs) {
        if (j.type === 'asset') {
            const a = await j.asset;
            if (a && ctx.charge(a.size)) {
                ctx.inlined++;
                edits.push({ start: j.start, end: j.end, text: a.dataUrl + hashOf(j.raw) });
            }
        } else if (j.type === 'link') {
            const c = await j.css;
            if (c && ctx.charge(c.size)) {
                const flat = await buildCss(c.text, c.url, ctx, 1, true, [c.key]);
                ctx.inlined++;
                const media = j.media ? ` media="${escAttr(j.media)}"` : '';
                edits.push({ start: j.start, end: j.end, text: `<style${media}>${escapeForStyleElement(joinCss(flat))}</style>` });
            }
        } else {
            const text = src.slice(j.start, j.end);
            const flatText = joinCss(await buildCss(text, ctx.htmlUrl, ctx, 0, false, []));
            if (flatText !== text) { edits.push({ start: j.start, end: j.end, text: escapeForStyleElement(flatText) }); }
        }
    }
    result.html = applyEdits(src, edits);
    result.inlined = ctx.inlined;
    return result;
}

export default { inlineHtmlAssets };
