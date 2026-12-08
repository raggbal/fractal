/**
 * html-asset-transfer.ts — HTML を、参照するローカルの画像・ファイルごと運ぶ正典
 *
 * spec 20261119-1746-html-asset-import（paths.md の全経路がここを呼ぶ）:
 * - D1 置き場: 画像 → dest.imageDir、ほか（別の HTML・CSS・PDF 等）→ dest.fileDir、HTML 本体 → dest.htmlDir
 *   （note: htmlDestForNote = files/ + images/、実フォルダ: htmlDestAdjacent = HTML の隣の images/ files/）
 * - D2 containment: コピーするのは「HTML のフォルダ」と呼ぶ側が許した sourceRoots の中を指す参照だけ。
 *   判定は realpath（外を指す symlink も外）。外・無い参照はコピーせず URL もそのまま（L-20260820-g09）
 * - D7 HTML がリンクする HTML・CSS も中を読んで運ぶ（FOLDER_IMPORT_MAX_FILES 件・FOLDER_IMPORT_MAX_DEPTH 段まで）
 * - D11 名前は元のまま + 衝突時 -N（generateUniqueFileNamePreserving）。1 回の転送で同じ実体は 1 回だけ
 * - D12 バイト列のまま扱う（latin1 で文字列にして位置で差し替える）。書き換えた URL 以外のバイトは変わらない
 *
 * copy semantics（元は触らない）。移動の元の後処理は呼ぶ側の責務（transferMdWithAssets と同じ 2 段構成）。
 * 読む・数えるだけの collectHtmlAssetClosure（cleanup・フォルダ取り込みの closure・残っている参照の判定）も
 * 同じ走査を使う（closure ≡ 複製集合 — ADRL-0110 を HTML に広げる）。
 */
import * as fs from 'fs';
import * as path from 'path';
import * as url from 'url';
import { isViewerTarget, VIEWER_SIZE_LIMIT } from './viewer-target';
import type { MdPasteAssetReport } from './paste-asset-handler';
import { digestBuffer } from './moved-copy-check';
import type { BodyDigest } from './moved-copy-check';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const refsLib = require('./html-asset-refs');

// 循環 import を避けるため、paste-asset-handler / drop-import / folder-import は使う時に require する
// （どれも将来この module を require する側になる）
function uniquify(dir: string, name: string): string {
    const lower = name.toLowerCase();
    if (isViewerTarget(lower) === 'drawio' && /\.(drawio|dio)\.(svg|png)$/i.test(lower)) {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { buildUniqueDrawioName } = require('./drawioTemplate');
        return buildUniqueDrawioName(name, (n: string) => fs.existsSync(path.join(dir, n)));
    }
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require('./paste-asset-handler').generateUniqueFileNamePreserving(dir, name);
}
function defaultLimits(): { maxFiles: number; maxDepth: number } {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fi = require('./folder-import');
    return { maxFiles: fi.FOLDER_IMPORT_MAX_FILES, maxDepth: fi.FOLDER_IMPORT_MAX_DEPTH };
}
function isImageName(name: string): boolean {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require('./drop-import').classifyDroppedFile({ name }) === 'image';
}

/** HTML か（判定は isViewerTarget が正典 — 拡張子リストを複製しない） */
export function isHtmlFileName(name: string): boolean {
    return isViewerTarget(String(name || '')) === 'html';
}
export function isCssFileName(name: string): boolean {
    return /\.css$/i.test(String(name || ''));
}

/** 運ぶ先。htmlDir = HTML 本体の置き場、imageDir = 画像、fileDir = ほかのファイル */
export interface HtmlDest { htmlDir: string; imageDir: string; fileDir: string }

/** note・standalone outliner・md の添付先: HTML は files/、画像は images/、ほかは files/ */
export function htmlDestForNote(imageDir: string, fileDir: string): HtmlDest {
    return { htmlDir: fileDir, imageDir, fileDir };
}

/** 実フォルダ（linkedfd・Export folder 等）: HTML は dir、隣に images/ と files/ */
export function htmlDestAdjacent(dir: string): HtmlDest {
    return { htmlDir: dir, imageDir: path.join(dir, 'images'), fileDir: path.join(dir, 'files') };
}

/** 参照先の置き場（drawio の画像は md と同じく files/ — MD-41） */
function assetDestDir(name: string, dest: HtmlDest): string {
    if (isViewerTarget(name) === 'drawio') { return dest.fileDir; }
    return isImageName(name) ? dest.imageDir : dest.fileDir;
}

export interface HtmlClosureOpts {
    /** HTML のフォルダのほかにコピーを許すフォルダ（note の中で動かすなら note、linkedfd なら linkedfd の root、フォルダ取り込みならそのフォルダ） */
    sourceRoots?: string[];
    /**
     * true = HTML そのもの（realpath）も sourceRoots の中になければ運ばない（HtmlSourceOutsideRootsError を投げる）。
     * md の 📎 のように、呼ぶ側が文字列だけで中かどうかを見た参照（symlink で外を指しうる）を運ぶときに使う — L-20260820-g09
     */
    requireSourceUnderRoots?: boolean;
    maxFiles?: number;
    maxDepth?: number;
    /**
     * 'all'（既定）= `<a href>`・`<area href>` の先の HTML・md 等も運ぶ（D7。note へ取り込む・note の外へ出すとき）。
     * 'embedded' = 埋め込まれるもの（画像・CSS・script・フォント・iframe 等）だけ運び、`<a href>` の先は運ばずに
     * 元の場所を指すように書き換える（同じ linkedfd の中で動かす・複製するとき。リンクでつながったページを巻き込まない）
     */
    followLinks?: 'all' | 'embedded';
    /** 同じ計算の中で何度も closure をたどるとき（フォルダ取り込み等）の読み・stat の使い回し（createHtmlWalkCache） */
    cache?: HtmlWalkCache;
}

/** 1 回の計算（フォルダ取り込み・cleanup の 1 回）の中だけで使う。ファイルを書いた後には使い回さない */
export interface HtmlWalkCache {
    docs: Map<string, ParsedDoc>;
    stats: Map<string, { real: string | null; st: fs.Stats | null }>;
}
export function createHtmlWalkCache(): HtmlWalkCache {
    return { docs: new Map(), stats: new Map() };
}

export interface HtmlTransferOpts extends HtmlClosureOpts {
    /** 運んだ先の HTML の名前（既定 = 元の名前。衝突したら -N） */
    preferredName?: string;
    /** MdPasteAssetReport と同じ形の結果（copied = 運んだ参照先の元のパス / copyFailed / skipped = 外・無い） */
    report?: MdPasteAssetReport;
    /**
     * spec 20261207-1323（2026-12-08 追記）: HTML 本体の URL を書き換えて写したときだけ、「読んだ元」と「書いた写し」の大きさと
     * ハッシュを入れる受け皿（opt-in — 移動の後始末が、ゴミ箱の無い環境で元を完全に消す前に確かめる）。書き換えなかったら
     * 入れない（バイトのままのコピー = 確かめる側が今の元と今の写しを比べる）
     */
    bodyDigest?: BodyDigest;
}

export interface HtmlTransferResult {
    destHtmlPath: string;
    newName: string;
    /** 運んだ参照先（元の絶対パス。HTML 本体は含まない） */
    copied: string[];
    /** コピーに失敗した参照先（URL は元のまま） */
    failed: string[];
    /** HTML のフォルダ・sourceRoots の外を指す参照（コピーせず URL もそのまま） */
    outside: string[];
    /** 実体が無い参照 */
    missing: string[];
    /** 上限（件数・段）に当たって運ばなかった参照があった */
    truncated: boolean;
}

export interface HtmlClosure {
    /** 参照先の絶対パス（HTML の場所から path.resolve した形。比べるときは path.resolve した値どうしで） */
    assets: string[];
    /** 同じ順の realpath */
    assetsReal: string[];
    outside: string[];
    missing: string[];
    truncated: boolean;
    /**
     * spec 20261207-1323-cleanup-reference-safety D4（CU-15）: 中を読まなかった文書（起点の HTML・たどった HTML / CSS — 大きすぎる・UTF-16・
     * 読めない）。その参照先は分からないので、「使っているか」を数える側は安全側に倒す（数えきれない扱い）
     */
    unreadable: string[];
}

type RefStatus = 'local' | 'missing' | 'outside' | 'skip' | 'truncated' | 'nav-keep';
interface ScannedRef {
    start: number;
    end: number;
    raw: string;
    status: RefStatus;
    targetReal: string | null;
    /** 'nav-keep'（followLinks: 'embedded' の `<a href>`）: 運ばずに指し続ける元のファイル（字面の絶対パス） */
    keepAbs?: string;
}
/** 1 つの文書を読んで拾ったローカルの参照（文書ごとに 1 回だけ作る。HtmlWalkCache で使い回す） */
interface ParsedDoc {
    text: string | null;
    baseDir: string;
    baseRel: string | null;
    refs: Array<{ start: number; end: number; raw: string; u: string; kind: string }>;
}
interface ScannedDoc {
    abs: string;
    real: string;
    text: string | null;    // latin1。null = 中を読まなかった（大きすぎる・UTF-16）
    refs: ScannedRef[];
    baseRel: string | null; // 相対の <base href> の dir（文書の dir から）。null = <base> なし
}
interface AssetEntry { abs: string; real: string; depth: number }
interface WalkResult {
    rootReal: string;
    docs: ScannedDoc[];
    assets: Map<string, AssetEntry>;
    outside: string[];
    missing: string[];
    truncated: boolean;
}

function realOrNull(p: string): string | null {
    // native = ディスク上の大文字小文字で返す（macOS / Windows で Images/Logo.png と images/logo.png を同じ実体にする）
    try { return fs.realpathSync.native(p); } catch { return null; }
}

function underAny(real: string, roots: string[]): boolean {
    return roots.some((r) => real === r || real.startsWith(r.endsWith(path.sep) ? r : r + path.sep));
}

/** requireSourceUnderRoots で、HTML そのものが許したフォルダの外（symlink 越しを含む）だったとき */
export class HtmlSourceOutsideRootsError extends Error {
    constructor(srcAbs: string) {
        super(`html-asset-transfer: source is outside the allowed folders: ${srcAbs}`);
        this.name = 'HtmlSourceOutsideRootsError';
    }
}

/** abs の実体（realpath）が roots（の realpath）のどれかの中か。空の root は数えない */
export function isRealPathUnderRoots(abs: string, roots: Array<string | null | undefined>): boolean {
    const real = realOrNull(abs);
    if (!real) { return false; }
    const rr = roots
        .filter((r): r is string => typeof r === 'string' && r.trim() !== '')
        .map((r) => realOrNull(r))
        .filter((r): r is string => !!r);
    return underAny(real, rr);
}

/** バイト列の文字コード（BOM → 宣言 → utf-8）。UTF-16 は null（latin1 で構文を読めないので中を読まない） */
function detectCharset(buf: Buffer, text: string, kind: 'html' | 'css'): string | null {
    if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) { return 'utf-8'; }
    if (buf.length >= 2 && ((buf[0] === 0xfe && buf[1] === 0xff) || (buf[0] === 0xff && buf[1] === 0xfe))) { return null; }
    const declared = kind === 'html' ? refsLib.sniffHtmlCharset(text) : refsLib.sniffCssCharset(text);
    if (declared && /^utf-?16/i.test(declared)) { return null; }
    return declared || 'utf-8';
}

function decodeBytes(rawLatin1: string, charset: string): string {
    const bytes = Buffer.from(rawLatin1, 'latin1');
    if (/^(utf-?8|us-ascii|ascii)$/i.test(charset)) { return bytes.toString('utf8'); }
    try {
        return new TextDecoder(charset).decode(bytes);
    } catch {
        return bytes.toString('utf8');
    }
}

/**
 * URL（文字参照・文字コードを戻したもの）→ ファイルの絶対パス。`?…` `#…` は外す。
 * `\` は `/` として扱う。file: は fileURLToPath、`/…` は絶対パス、ほかは baseDir から。
 */
function resolveRefPath(u: string, baseDir: string): string | null {
    const s = String(u || '').trim().replace(/\\/g, '/');
    const { path: p } = refsLib.splitRefSuffix(s);
    if (!p) { return null; }
    if (/^file:/i.test(p)) {
        try { return path.normalize(url.fileURLToPath(p)); } catch { return null; }
    }
    let dec = p;
    try { dec = decodeURIComponent(p); } catch { /* 不正な % はそのまま */ }
    if (!dec) { return null; }
    if (/^[a-zA-Z]:\//.test(dec) || dec.startsWith('/')) { return path.normalize(dec); }
    return path.resolve(baseDir, dec);
}

function isTextDocName(name: string): 'html' | 'css' | null {
    if (isHtmlFileName(name)) { return 'html'; }
    if (isCssFileName(name)) { return 'css'; }
    return null;
}

/** 文書を読み、ローカルを指す参照を拾う（<base> の扱いもここで決める）。読めない・大きすぎる・UTF-16 は text = null */
function parseDoc(abs: string, real: string, kind: 'html' | 'css', cache?: HtmlWalkCache): ParsedDoc {
    const key = kind + ':' + abs;
    const hit = cache?.docs.get(key);
    if (hit) { return hit; }
    const out: ParsedDoc = { text: null, baseDir: path.dirname(abs), baseRel: null, refs: [] };
    cache?.docs.set(key, out);
    let buf: Buffer;
    try {
        if (fs.statSync(real).size > VIEWER_SIZE_LIMIT) { return out; }
        buf = fs.readFileSync(real);
    } catch { return out; }
    const text = buf.toString('latin1');
    const charset = detectCharset(buf, text, kind);
    if (!charset) { return out; }
    out.text = text;
    let remoteBase = false;
    let absoluteBase = false;
    let found: Array<{ start: number; end: number; raw: string; url: string; kind: string; attr: string }>;
    if (kind === 'html') {
        const sc = refsLib.scanHtmlRefs(text);
        found = sc.refs;
        if (typeof sc.baseHref === 'string' && sc.baseHref !== '') {
            const bh = decodeBytes(refsLib.decodeEntities(sc.baseHref), charset);
            const bhPath = bh.trim().replace(/\\/g, '/');
            if (!refsLib.isLocalRef(bh)) {
                remoteBase = true; // 外部の <base>: file: 以外は全部外部
            } else if (/^file:/i.test(bhPath) || bhPath.startsWith('/') || /^[a-zA-Z]:\//.test(bhPath)) {
                absoluteBase = true; // 絶対パスの <base>: 運んだ先でも元の場所を指し続けるので、相対の参照は触らない
            } else {
                const b = resolveRefPath(bh, out.baseDir);
                if (b) {
                    const bd = /[/\\]$/.test(bhPath.split(/[?#]/)[0]) ? b : path.dirname(b);
                    // 相対の <base> は運んだ先でも同じだけずれるので、書き換えの起点もそこに合わせる
                    out.baseRel = path.relative(out.baseDir, bd);
                    out.baseDir = bd;
                }
            }
        }
    } else {
        found = refsLib.scanCssRefs(text);
    }
    for (const r of found) {
        // 文字参照は HTML の属性（style 属性の中の CSS を含む）だけ。<style> と CSS ファイルの中は戻さない
        const entityDecoded = !(r.kind === 'css-url' || r.kind === 'css-import') || r.attr === 'style';
        const bytesDecoded = decodeBytes(r.raw, charset);
        const u = entityDecoded ? refsLib.decodeEntities(bytesDecoded) : bytesDecoded;
        if (!refsLib.isLocalRef(u)) { continue; }
        const ut = u.trim().replace(/\\/g, '/');
        const absRef = /^file:/i.test(ut) || ut.startsWith('/') || /^[a-zA-Z]:\//.test(ut);
        if (remoteBase && !/^file:/i.test(ut)) { continue; } // 外部の <base> の下はローカルではない
        if (absoluteBase && !absRef) { continue; }           // 絶対パスの <base> の下の相対は触らない
        out.refs.push({ start: r.start, end: r.end, raw: r.raw, u, kind: r.kind });
    }
    return out;
}

/**
 * HTML（root）から参照をたどる。root と、中を読んだ HTML・CSS の参照を位置つきで返す。
 * assets は root 以外の参照先（realpath で重複を除く・出てきた順）。
 */
function walkClosure(rootAbs: string, opts?: HtmlClosureOpts): WalkResult {
    const cache = opts?.cache;
    const statOf = (abs: string): { real: string | null; st: fs.Stats | null } => {
        let hit = cache?.stats.get(abs);
        if (!hit) {
            const real = realOrNull(abs);
            let st: fs.Stats | null = null;
            if (real) { try { st = fs.statSync(real); } catch { st = null; } }
            hit = { real, st };
            cache?.stats.set(abs, hit);
        }
        return hit;
    };
    const rootReal = realOrNull(rootAbs);
    if (!rootReal) { throw new Error(`html-asset-transfer: source not found: ${rootAbs}`); }
    const lim = defaultLimits();
    const maxFiles = opts?.maxFiles ?? lim.maxFiles;
    const maxDepth = opts?.maxDepth ?? lim.maxDepth;
    const navEmbedded = opts?.followLinks === 'embedded';
    // 空の root は落とす（realpath('') は cwd = 「全部許す」になる。md の選択範囲の Export folder は src dir が ''）
    const callerRoots = (opts?.sourceRoots || []).filter((r) => typeof r === 'string' && r.trim() !== '');
    if (opts?.requireSourceUnderRoots && !isRealPathUnderRoots(rootAbs, callerRoots)) {
        throw new HtmlSourceOutsideRootsError(rootAbs);
    }
    // HTML の（字面の）フォルダは常に許す。symlink の HTML の実体のフォルダは、呼ぶ側が root を渡したときは
    // その中にあるときだけ許す（note の中の symlink が note の外のフォルダを開けないように — D2）
    const callerReal = callerRoots.map((r) => realOrNull(r)).filter((r): r is string => !!r);
    const realFolder = path.dirname(rootReal);
    const roots = Array.from(new Set(
        [realOrNull(path.dirname(rootAbs)), ...callerReal,
            (callerReal.length === 0 || underAny(realFolder, callerReal)) ? realFolder : null]
            .filter((r): r is string => !!r)
    ));
    const assets = new Map<string, AssetEntry>();
    const docs: ScannedDoc[] = [];
    const outside = new Set<string>();
    const missing = new Set<string>();
    let truncated = false;
    const scanned = new Set<string>([rootReal]);
    const queue: { abs: string; real: string; kind: 'html' | 'css'; depth: number }[] = [
        { abs: rootAbs, real: rootReal, kind: 'html', depth: 0 },
    ];
    while (queue.length > 0) {
        const cur = queue.shift()!;
        const parsed = parseDoc(cur.abs, cur.real, cur.kind, cache);
        const doc: ScannedDoc = { abs: cur.abs, real: cur.real, text: parsed.text, refs: [], baseRel: parsed.baseRel };
        docs.push(doc);
        if (parsed.text === null) { continue; }
        for (const r of parsed.refs) {
            const sr: ScannedRef = { start: r.start, end: r.end, raw: r.raw, status: 'skip', targetReal: null };
            doc.refs.push(sr);
            const abs = resolveRefPath(r.u, parsed.baseDir);
            if (!abs) { continue; }
            const { real, st } = statOf(abs);
            const isNav = navEmbedded && r.kind === 'nav';
            if (!real || !st) {
                if (!isNav) { sr.status = 'missing'; missing.add(abs); }
                continue;
            }
            if (!st.isFile()) { continue; } // フォルダ等はそのまま
            if (!underAny(real, roots)) {
                if (!isNav) { sr.status = 'outside'; outside.add(abs); }
                continue;
            }
            if (real === rootReal) { sr.status = 'local'; sr.targetReal = rootReal; continue; }
            if (isNav) { sr.status = 'nav-keep'; sr.keepAbs = abs; continue; } // 運ばずに元のファイルを指し続ける
            if (!assets.has(real)) {
                if (assets.size >= maxFiles) { sr.status = 'truncated'; truncated = true; continue; }
                assets.set(real, { abs, real, depth: cur.depth + 1 });
                const tk = isTextDocName(real);
                if (tk && !scanned.has(real)) {
                    scanned.add(real);
                    if (cur.depth + 1 <= maxDepth) {
                        queue.push({ abs, real, kind: tk, depth: cur.depth + 1 });
                    } else {
                        truncated = true; // 運ぶが中は読まない
                    }
                }
            }
            sr.status = 'local';
            sr.targetReal = real;
        }
    }
    return { rootReal, docs, assets, outside: Array.from(outside), missing: Array.from(missing), truncated };
}

function ensureDir(dir: string): void {
    if (!fs.existsSync(dir)) { fs.mkdirSync(dir, { recursive: true }); }
}

/**
 * HTML を参照先ごと dest へ運ぶ（コピー。元は触らない）。
 * - HTML 本体は dest.htmlDir に（名前の衝突は -N）。本体のコピーに失敗したら throw（呼ぶ側の既存の catch に乗せる）
 * - 参照先は画像 → dest.imageDir、ほか → dest.fileDir（あるときだけ作る）。失敗した参照先は URL を元のまま残す
 * - 参照の無い HTML・中を読めない HTML は 1 バイトも変えずにコピーする
 */
export function transferHtmlWithAssets(srcHtmlAbs: string, dest: HtmlDest, opts?: HtmlTransferOpts): HtmlTransferResult {
    const w = walkClosure(srcHtmlAbs, opts);
    ensureDir(dest.htmlDir);
    const newName = uniquify(dest.htmlDir, path.basename(opts?.preferredName || path.basename(srcHtmlAbs)));
    const destHtmlPath = path.join(dest.htmlDir, newName);
    // 名前を押さえる（中身は下で書き換える）。EXCL = 同じ名前が既にあれば書かない（リンク切れの symlink 越しに外へ書かない）
    fs.copyFileSync(w.rootReal, destHtmlPath, fs.constants.COPYFILE_EXCL);
    const destOf = new Map<string, string>([[w.rootReal, destHtmlPath]]);
    const copied: string[] = [];
    const failed: string[] = [];
    for (const a of w.assets.values()) {
        const dir = assetDestDir(path.basename(a.abs), dest);
        try {
            ensureDir(dir);
            const d = path.join(dir, uniquify(dir, path.basename(a.abs)));
            fs.copyFileSync(a.real, d, fs.constants.COPYFILE_EXCL);
            if (!fs.existsSync(d)) { throw new Error('copy did not land'); }
            destOf.set(a.real, d);
            copied.push(a.abs);
        } catch {
            failed.push(a.abs);
        }
    }
    for (const doc of w.docs) {
        const destDoc = destOf.get(doc.real);
        if (!destDoc || doc.text === null) { continue; }
        const edits: { start: number; end: number; text: string }[] = [];
        for (const sr of doc.refs) {
            const keep = sr.status === 'nav-keep' && sr.keepAbs ? sr.keepAbs : null;
            if (!keep && (sr.status !== 'local' || !sr.targetReal)) { continue; }
            const t = keep || destOf.get(sr.targetReal as string);
            if (!t) { continue; }
            const fromDir = doc.baseRel !== null ? path.resolve(path.dirname(destDoc), doc.baseRel) : path.dirname(destDoc);
            let rel = path.relative(fromDir, t).split(path.sep).join('/');
            if (!rel) { rel = path.basename(t); }
            const next = refsLib.encodeUrlPath(rel) + refsLib.splitRefSuffix(sr.raw).suffix;
            if (next !== sr.raw) { edits.push({ start: sr.start, end: sr.end, text: next }); }
        }
        if (edits.length === 0) { continue; }
        edits.sort((x, y) => y.start - x.start);
        let out = doc.text;
        for (const e of edits) { out = out.slice(0, e.start) + e.text + out.slice(e.end); }
        const outBuf = Buffer.from(out, 'latin1');
        fs.writeFileSync(destDoc, outBuf);
        if (opts?.bodyDigest && doc.real === w.rootReal) {
            // latin1 はバイトをそのまま 1 文字にするので、text から元のバイトに戻せる（D12）
            opts.bodyDigest.source = digestBuffer(Buffer.from(doc.text, 'latin1'));
            opts.bodyDigest.written = digestBuffer(outBuf);
        }
    }
    if (opts?.report) {
        opts.report.copied.push(...copied);
        opts.report.copyFailed.push(...failed);
        opts.report.skipped.push(...w.outside, ...w.missing);
    }
    return { destHtmlPath, newName, copied, failed, outside: w.outside, missing: w.missing, truncated: w.truncated };
}

/** 読むだけ: HTML がたどる参照先（cleanup の「使用中」・フォルダ取り込みの closure・残っている参照の判定に使う） */
export function collectHtmlAssetClosure(srcHtmlAbs: string, opts?: HtmlClosureOpts): HtmlClosure {
    const w = walkClosure(srcHtmlAbs, opts);
    const list = Array.from(w.assets.values());
    return {
        assets: list.map((a) => path.resolve(a.abs)),
        assetsReal: list.map((a) => a.real),
        outside: w.outside,
        missing: w.missing,
        truncated: w.truncated,
        unreadable: w.docs.filter((d) => d.text === null).map((d) => path.resolve(d.abs)),
    };
}

/**
 * 中身だけ届いた（場所の分からない）HTML・md が、ローカルの画像・ファイルを何件参照しているか（D4 の案内用）。
 * HTML: ローカルを指す URL の数（同じ URL は 1 件）。外部の <base> の下なら 0。md: 画像・📎・subpage の数（http 等は除く）。
 */
export function countLocalRefsInContent(name: string, content: Buffer | string): number {
    if (isHtmlFileName(name)) {
        const buf = typeof content === 'string' ? Buffer.from(content, 'utf8') : content;
        const text = buf.toString('latin1');
        const charset = detectCharset(buf, text, 'html');
        if (!charset) { return 0; }
        const sc = refsLib.scanHtmlRefs(text);
        if (sc.baseHref && !refsLib.isLocalRef(decodeBytes(sc.baseHref, charset))) { return 0; }
        const seen = new Set<string>();
        for (const r of sc.refs) {
            const entityDecoded = !(r.kind === 'css-url' || r.kind === 'css-import') || r.attr === 'style';
            const b = decodeBytes(r.raw, charset);
            const u = entityDecoded ? refsLib.decodeEntities(b) : b;
            if (refsLib.isLocalRef(u)) { seen.add(refsLib.splitRefSuffix(u.trim()).path); }
        }
        return seen.size;
    }
    if (/\.(md|markdown)$/i.test(String(name || ''))) {
        const text = typeof content === 'string' ? content : content.toString('utf8');
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const refs = require('./paste-asset-handler').extractAllAssetRefs(text);
        const seen = new Set<string>([...refs.images, ...refs.files]);
        for (const r of refs.mdLinkRefs) { if (r.isSubpage) { seen.add(r.url); } }
        return seen.size;
    }
    return 0;
}

// ── viewer（D6）と Export ─────────────────────────────────────────────

/**
 * HTML の参照先を読んでよい範囲: HTML のフォルダ。HTML が files/ にあれば（note・outliner の並び）その親
 * （= note・outliner のフォルダ。画像の置き場が images/ 以外 — .out の imageDir のヒント — でも中に入る）。
 */
export function htmlAssetRootsOf(htmlAbs: string): string[] {
    const dir = path.dirname(htmlAbs);
    return path.basename(dir) === 'files' ? [dir, path.dirname(dir)] : [dir];
}

/** viewer が HTML に埋め込んでよい種類（画像・フォント・CSS・script）。PDF・HTML・ほかの添付は埋め込まない */
const EMBEDDABLE_EXT = /\.(png|jpe?g|gif|webp|svg|bmp|ico|avif|apng|woff2?|ttf|otf|eot|css|m?js)$/i;

/**
 * viewer が埋め込んでよいファイル（字面の絶対パス）。host が実体（realpath）で範囲の中か確かめて作る
 * （webview の URL の文字列だけで決めると、範囲の中の symlink が外のファイルを指していても読んでしまう — D6 / D2）。
 * `<a href>` の先はたどらない（埋め込みに要るものだけ）。読めない・HTML でない・失敗したら空。
 */
export function htmlEmbedAllowList(htmlAbs: string): string[] {
    if (!isHtmlFileName(htmlAbs)) { return []; }
    try {
        const c = collectHtmlAssetClosure(htmlAbs, { sourceRoots: htmlAssetRootsOf(htmlAbs), followLinks: 'embedded' });
        return c.assets.filter((a) => EMBEDDABLE_EXT.test(a));
    } catch {
        return [];
    }
}

/**
 * viewer の Export: HTML を参照先ごと書き出す（targetAbs の隣に images/ と files/）。参照先は衝突したら -N。
 * targetAbs が既にあるとき（保存ダイアログで上書きを選んだ）は、呼ぶ側が先にゴミ箱へ移す。残っていれば HTML も -N になる。
 */
export function exportHtmlWithAssets(srcHtmlAbs: string, targetAbs: string): HtmlTransferResult {
    return transferHtmlWithAssets(srcHtmlAbs, htmlDestAdjacent(path.dirname(targetAbs)), {
        preferredName: path.basename(targetAbs), sourceRoots: htmlAssetRootsOf(srcHtmlAbs),
    });
}
