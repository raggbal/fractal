/**
 * note-references — 「note のこのファイルを使っているか」の正典（spec 20261207-1323-cleanup-reference-safety D1〜D5）。
 *
 * Clean Unused Files（cleanup-core.scanNoteCleanup）と、MCP の doctor・破壊的な操作の後始末がこの 1 本で数える
 * （写さない — L-20261027-mcp-mirror-drift）。移動・削除の後始末は excludeSources で「出ていくもの」を外して同じ関数を呼ぶ
 * （notes-asset-mover.planSourceCleanup — Move to Other Note・canvas の削除・.out の削除・linkedfd の移動）。linkedfd のフォルダは
 * collectFolderReferences、「項目が持っている物」（MCP の後始末）は collectReferencesFrom — 読み方はどれも同じ Census。
 * 消すかどうかの判定にだけ使うので、迷ったら数える側（多めに数える = 消しすぎない）。
 *
 * 数えるもの（参照元 → 参照先。比べるのは note からの相対パス — macOS・Windows は NFC + 小文字に畳む = 同じファイルとして開ける）:
 *   - 台帳（outline.note）: md 項目（<id>.md・_notes_md/<id>.md）・添付（ext 'file' → files/<filename>）・canvas・.out
 *   - .out（note 直下 + files/ の中）: node.images・node.filePath・node.pageId（page の場所は正典 resolvePagesDir）・node.canvasId
 *     （note の直下の `<id>.canvas` — spec 20261208-1235-canvas-as-attachment D9）、node の文字の md リンク・In-App リンク。ほかの欄も、
 *     どの深さでも文字の値を全部パスとして試す（新しい版が足した欄 — D4。直下のキャンバスの id と同じ値はノードのキャンバスとしても数える）
 *   - note の直下のキャンバスでツリーに無いもの（md・ノードのキャンバス）は、どこからも指されていなければ候補（'orphan-canvas' — D9）。
 *     md の `[[題]](x.canvas)`・ふつうのリンクは下の md の参照で数える。持っているか（ツリーへの自動の登録）は listOwnedCanvasIds（D1）
 *   - canvas（note 直下 + files/ の中）: 画像（フレームの角のアイコンの icon.src も — spec 20261211-1911-canvas-frame-style-icon-frame D5）・
 *     ファイルのカード・リンクカード（正典 canvas-model の listImageSrcs / listFileSrcs / listLinks）。知らない種類・欄・version・形も、
 *     どの欄名・深さでも文字の値を全部（"src" の名前に頼らない — CV-10 / CU-13。壊れた・知らない version の canvas の角のアイコンもここで拾う）
 *   - md（上の起点からたどれる md。.markdown も — CU-09）: 正典 parseMarkdownLinks（画像・リンク・[[ ]]。📎 の有無を問わない — RN-2）、
 *     `](` ごとの読み直し（リンクの中の画像・閉じていない [ の後・対にならない括弧 — RN-1 / CU-06）、参照スタイルの定義、
 *     生の HTML（src・srcset・href・poster・style の url() — 正典 html-asset-refs）、frontmatter、In-App リンク、file:// の URL
 *   - URL の正規化（D2）: <>・title・?#（外す前の生の形も）・%xx（decode した形も）・\・HTML の文字参照・file:・note の中を指す絶対パス・
 *     webview の resource URL。md の中の `../` は md のフォルダでなく note の中に収まるか（NEW-1）
 *   - 使われている HTML・CSS: 正典 collectHtmlAssetClosure（リンク先の HTML・CSS とその参照先も）
 *   - In-App リンク（fractal://note/<この note>/md|page|file|canvas|<out>/…）の先（D3）。ほかの note からのリンク・パスは呼ぶ側が渡す
 *     （collectCrossNoteReferences。削除の経路と MCP は crossNoteCensusOptions — 起動時に置いた登録簿の口で Clean Unused Files と同じに集める）
 *   - ユーザーのフォルダ・隠しフォルダの文書（md・HTML・canvas・.out — 候補にはしない。読めなくても止めない）が指す note の画像・添付
 *   - 呼ぶ側が渡す追加の参照（切り取り中の node が持つ page・画像・添付 — CU-14）
 * 数えきれないとき（problems — 呼ぶ側は何も消さない。D4）:
 *   outline.note が無い・読めない、知らない種類の台帳の項目、移行していない古い置き方（移行の画面と同じ planMigration）、
 *   note 直下の .out / canvas・使われている md / HTML / CSS・管理するフォルダが読めない（壊れた JSON・書きかけ・文字コード不明・大きすぎる・権限）
 * 見る範囲（D5）: note 直下・images/・files/（と、参照でたどれる note の中の md・HTML）。隠しフォルダ・入れ子の note・symlink・
 *   node_modules・ユーザーのフォルダは候補の一覧に入れない（excluded に理由を返す）
 *
 * vscode に依存しない（拡張機能・Electron・MCP・unit テストが同じ関数を呼ぶ）。読むだけ（書かない）。
 */
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { SYNC_TMP_NAME_RE } from './atomic-write';
import { resolvePagesDir, resolveMdFilePath, resolveMdFilesDir, LEGACY_MD_DIR } from './flat-layout';
import { collectHtmlAssetClosure, createHtmlWalkCache, isHtmlFileName, isCssFileName } from './html-asset-transfer';
import type { HtmlWalkCache } from './html-asset-transfer';
import { listUnknownTreeItems, isUnreadableLedgerCopy, isRebuiltLedgerMarker } from './tree-item-kinds';
import { planMigration, summarizePlan } from './flat-migrate';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const mdParser = require('./markdown-link-parser');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const htmlRefs = require('./html-asset-refs');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const canvasModel = require('./canvas-model');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const InAppLink = require('./inapp-link-utils');

/** macOS・Windows の既定のファイルシステムは名前の大文字小文字（macOS は Unicode の正規化も）を区別しない（notes-asset-mover F3c と同じ） */
const FOLD_NAMES = process.platform === 'darwin' || process.platform === 'win32';

/** Clean Unused Files が images/ の中で候補にする拡張子（今までの listAllImages と同じ — 候補の範囲は広げない） */
export const CLEANUP_IMAGE_EXTS: readonly string[] = ['.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp'];

/** note からの相対パス（`/` 区切り）を比べる形にする（macOS・Windows は NFC + 小文字） */
export function referenceKey(relPath: string): string {
    const s = String(relPath).split(path.sep).join('/');
    return FOLD_NAMES ? s.normalize('NFC').toLowerCase() : s;
}

/** 数えきれない理由（1 つでもあれば、この note では何も消さない） */
export type CensusProblemKind =
    | 'note-missing'          // note のフォルダが無い
    | 'ledger-missing'        // outline.note が無い（一度も開いていない・ユーザーのフォルダ）
    | 'ledger-unreadable'     // outline.note が読めない（壊れた JSON・書きかけ・競合の印・空）
    | 'unknown-tree-kind'     // この版が知らない種類の台帳の項目（新しい版の Fractal が足したもの — AC-5）
    | 'legacy-layout'         // 移行していない古い置き方（移行の画面が出る note・.note・_notes_md/pages）
    | 'migration-check-failed'
    | 'out-unreadable'        // note 直下の .out が読めない
    | 'canvas-unreadable'     // note 直下の canvas が読めない
    | 'md-unreadable'         // 使われている md が読めない
    | 'html-unreadable'       // 使われている HTML・CSS の中を読めない（UTF-16・大きすぎる・権限）
    | 'folder-unreadable'     // note・images/・files/ のフォルダを読めない
    | 'folder-too-large'      // linkedfd（collectFolderReferences）の文書・段が多すぎて読み切らなかった
    | 'other-notes-unreadable'; // ほかの登録した note からの参照を集められなかった（登録簿を読めない — crossNoteCensusOptions）

export interface CensusProblem {
    kind: CensusProblemKind;
    /** 読めなかったファイル・フォルダ（絶対パス） */
    path: string;
    detail?: string;
}

/** 候補の一覧に入れなかった場所（D5） */
export type ExcludedKind = 'hidden' | 'nested-note' | 'link' | 'link-outside' | 'not-managed' | 'legacy-folder' | 'user-folder';

export interface ExcludedPath {
    kind: ExcludedKind;
    absPath: string;
}

/**
 * Fractal が管理する場所のファイル（Clean Unused Files の候補になりうるもの）。
 * 'orphan-canvas'（spec 20261208-1235-canvas-as-attachment D9）: note の直下の .canvas で、ツリー（台帳）に無いもの
 * （md・ノードから外したキャンバス — どこからも指されていなければ候補。md と同じく既定では選ばない — CEN-11）
 */
export interface ManagedFile {
    absPath: string;
    relPath: string;
    type: 'orphan-md' | 'orphan-image' | 'orphan-file' | 'orphan-canvas';
}

export interface NoteReference {
    absPath: string;
    /** 参照元（note からの相対パス。外から渡したものは呼ぶ側が付けた名前） */
    from: string;
    /** 書き方（'md-image' / 'md-link' / 'md-link-loose' / 'md-html' / 'out-images' / 'canvas-image' / 'inapp-md' など） */
    form: string;
}

export interface CensusOptions {
    /**
     * 参照元として読まないファイル（絶対パス — 消す・移す canvas / md / .out / HTML）。ここから出る参照は数えない
     * （ほかの参照元が同じものを指していれば、そちらで数える）
     */
    excludeSources?: Iterable<string>;
    /** 台帳の項目のうち数えない id（移す・消す項目） */
    excludeTreeIds?: Iterable<string>;
    /** ほかの note で見つけた In-App リンク（collectInAppLinksFromNotes の結果）。この note を指すものだけ数える */
    externalInAppLinks?: Iterable<{ url: string; fromNote: string }>;
    /** 呼ぶ側が知っている参照（切り取り中の node が持つ page md・画像・添付など — 絶対パス）。md はたどる */
    extraRefs?: Iterable<{ absPath: string; from: string }>;
    /**
     * どこからも使われていない（Clean Unused Files が候補にする）md・HTML・canvas・.out も参照元として読む。移動・削除の後始末が使う
     * （spec 20261207-1323 D6 — その操作ではそれらを消さないので、残るものとして参照を数える。Clean Unused Files が「選ばなかった候補の
     * 参照も数え直す」のと同じ考え方。excludeSources のものは読まない）
     */
    readUnreferenced?: boolean;
}

export interface NoteReferenceCensus {
    noteDir: string;
    /** 数えきれない理由。空でなければ、この結果で何も消さない（D4） */
    problems: CensusProblem[];
    /** 候補の一覧に入れなかった場所（D5） */
    excluded: ExcludedPath[];
    /** Fractal が管理する場所のファイル（note 直下の md・images/ の画像・files/ の全部） */
    managedFiles: ManagedFile[];
    /** absPath を指す参照があるか */
    isReferenced(absPath: string): boolean;
    /**
     * isReferenced に加えて、同じ実体（symlink の別名・realpath の大文字小文字）を指す参照があるか（消す直前の確かめ — 削除の経路が使う。
     * 名前が同じ参照の realpath だけ引く — 全部の参照の realpath は引かない）
     */
    isReferencedSameFile(absPath: string): boolean;
    /** absPath を指す最初の参照（無ければ null） */
    referenceOf(absPath: string): NoteReference | null;
    /** 実在するファイルへの参照（1 つの参照先に 1 件 — テスト・doctor 用） */
    listReferences(): NoteReference[];
}

// ── URL・本文から参照を拾う（純関数 — export してテストでも使う） ─────────────────────────

function safeDecodeComponent(s: string): string | null {
    try { return decodeURIComponent(s); } catch { return null; }
}
function safeDecodeUri(s: string): string | null {
    try { return decodeURI(s); } catch { return null; }
}

/**
 * md・HTML・JSON の欄に書かれた URL から、ファイルのパスとして試す形を全部返す（相対 or 絶対。スキームの付いた外の URL・`#…` だけは空）。
 * <>・末尾の title（"…" '…' (…)）を外した形と外さない形、?# を外した形と外さない形（名前に # や ? を含むファイル — CU-06）、
 * %xx を decode した形、\ を / にした形、HTML の文字参照を戻した形、file: の URL（絶対パスにする）、webview の resource URL。
 */
export function urlPathVariants(raw: string): string[] {
    const out = new Set<string>();
    const s0 = String(raw === undefined || raw === null ? '' : raw).trim();
    if (!s0 || s0.length > 4096) { return []; }
    const bases = [s0];
    const titled = /^(.*?)\s+("[^"]*"|'[^']*'|\([^()]*\))\s*$/.exec(s0);
    if (titled && titled[1].trim()) { bases.push(titled[1].trim()); }
    for (let b of bases) {
        if (b.startsWith('<')) {
            const gt = b.indexOf('>');
            b = (gt > 0 ? b.slice(1, gt) : b.slice(1)).trim();
        }
        // webview の resource URL がそのまま本文に残った形（paste-asset-handler.stripWebviewUrlPrefixes と同じ前置き）
        b = b.replace(/^https?:\/\/file(?:\+|%2B)\.vscode-resource\.vscode-cdn\.net/i, '').replace(/^vscode-resource:\/\//i, '');
        if (!b) { continue; }
        if (/^file:/i.test(b)) {
            for (const x of [b, b.split(/[?#]/)[0]]) {
                try { out.add(fileURLToPath(x)); } catch { /* 読めない file: URL は数えない */ }
            }
            continue;
        }
        // スキーム付き（http・https・data・mailto・fractal 等）は note のファイルではない（C:\ のようなドライブは除く）
        if (/^[a-z][a-z0-9+.-]*:/i.test(b) && !/^[a-z]:[\\/]/i.test(b)) { continue; }
        if (b.startsWith('#') || b.startsWith('?')) { continue; }
        const forms = [b];
        const cut = b.search(/[?#]/);
        if (cut > 0) { forms.push(b.slice(0, cut)); }
        for (const f of forms) {
            out.add(f);
            for (const d of [safeDecodeComponent(f), safeDecodeUri(f), htmlRefs.decodeEntities(f) as string]) {
                if (d && d !== f) { out.add(d); }
            }
        }
    }
    for (const v of Array.from(out)) {
        if (v.includes('\\')) { out.add(v.replace(/\\/g, '/')); }
    }
    return Array.from(out);
}

/** md 本文から拾った参照の URL（書き方つき）と In-App リンク */
export interface MdReferenceUrls {
    refs: Array<{ url: string; form: string }>;
    inApp: string[];
}

/**
 * 本文の中の In-App リンク。`)` と `'` も含めて拾う（Fractal は id・note の名前を encodeURIComponent で書くので `(1)`・`it's` が
 * そのまま残る — 取り込んだ md の名前・note のフォルダ名。md のリンクの閉じ括弧・引用符まで拾った形は inAppVariants が切って試す）
 */
const FRACTAL_URL_RE = /fractal:\/\/note\/[^\s\]"<>`]+/g;
const FILE_URL_RE = /file:\/\/[^\s)\]"'<>`]+/g;
const REF_DEF_RE = /^[ \t]{0,3}\[[^\]\n]+\]:[ \t]*(\S.*)$/gm;
const HTML_TAG_RE = /<[A-Za-z][^<>]{0,4000}>/g;
const STYLE_BLOCK_RE = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
const FRONTMATTER_RE = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/;
/** `](` 1 つから試す `)` の数・文字数の上限（対にならない括弧の名前 — CU-06。病的な行で遅くしない） */
const LOOSE_CLOSE_MAX = 16;
const LOOSE_SPAN_MAX = 2048;

/**
 * md 本文の参照（D2）。正典 parseMarkdownLinks（画像・リンク・[[ ]] — 📎 の有無を問わない）に加えて、
 * - `](` ごとに URL を読み直す（`[![a](images/x.svg)](https://…)` のリンクの中の画像・閉じていない `[` の後の画像・対にならない `)` を
 *   含む名前。同じ行の `)` ごとに切った形を全部試す — 実在しない形は数えても害が無い）
 * - 参照スタイルの定義 `[id]: images/x.png`
 * - 生の HTML（正典 html-asset-refs で 1 つのタグずつ: src・srcset・href・poster・style の url()）と <style> の中の url()
 * - frontmatter の値（`cover: images/c.png`）
 * - 本文のどこかにある In-App リンク・file:// の URL
 */
export function extractMdReferenceUrls(text: string): MdReferenceUrls {
    const refs: Array<{ url: string; form: string }> = [];
    const seen = new Set<string>();
    const push = (url: unknown, form: string) => {
        if (typeof url !== 'string') { return; }
        const u = url.trim();
        if (!u || seen.has(u)) { return; }
        seen.add(u);
        refs.push({ url: u, form });
    };
    const body = String(text || '');
    if (!body) { return { refs, inApp: [] }; }

    for (const tok of mdParser.parseMarkdownLinks(body) as Array<{ kind: string; alt?: string; url?: string; isSubpage?: boolean }>) {
        const alt = (tok.alt || '').trim();
        const form = tok.kind === 'image' ? 'md-image'
            : tok.isSubpage ? 'md-subpage'
                : alt.indexOf('\uD83D\uDCCE') === 0 ? 'md-attachment' : 'md-link';
        push(tok.url, form);
    }

    for (let i = body.indexOf(']('); i >= 0; i = body.indexOf('](', i + 2)) {
        const s = i + 2;
        const nl = body.indexOf('\n', s);
        const end = Math.min(nl < 0 ? body.length : nl, s + LOOSE_SPAN_MAX);
        if (body.charAt(s) === '<') {
            const gt = body.indexOf('>', s + 1);
            if (gt > 0 && gt < end) { push(body.slice(s, gt + 1), 'md-link-loose'); }
        }
        let n = 0;
        for (let j = body.indexOf(')', s); j >= 0 && j < end && n < LOOSE_CLOSE_MAX; j = body.indexOf(')', j + 1)) {
            push(body.slice(s, j), 'md-link-loose');
            n++;
        }
    }

    REF_DEF_RE.lastIndex = 0;
    for (let m = REF_DEF_RE.exec(body); m; m = REF_DEF_RE.exec(body)) { push(m[1], 'md-refdef'); }

    if (body.indexOf('<') >= 0) {
        HTML_TAG_RE.lastIndex = 0;
        for (let m = HTML_TAG_RE.exec(body); m; m = HTML_TAG_RE.exec(body)) {
            let sc: { refs: Array<{ url?: string }> } | null = null;
            try { sc = htmlRefs.scanHtmlRefs(m[0]); } catch { sc = null; }
            for (const r of (sc && sc.refs) || []) { push(r.url, 'md-html'); }
        }
        STYLE_BLOCK_RE.lastIndex = 0;
        for (let m = STYLE_BLOCK_RE.exec(body); m; m = STYLE_BLOCK_RE.exec(body)) {
            let css: Array<{ url?: string }> = [];
            try { css = htmlRefs.scanCssRefs(m[1]); } catch { css = []; }
            for (const r of css) { push(r.url, 'md-html'); }
        }
    }

    const fm = FRONTMATTER_RE.exec(body);
    if (fm) {
        for (const line of fm[1].split(/\r?\n/)) {
            const m = /^\s*(?:-\s+|[^:#\s][^:#]*:\s*)(.+?)\s*$/.exec(line);
            if (m) { push(m[1].replace(/^["']|["']$/g, ''), 'md-frontmatter'); }
        }
    }

    FILE_URL_RE.lastIndex = 0;
    for (let m = FILE_URL_RE.exec(body); m; m = FILE_URL_RE.exec(body)) { push(m[0], 'md-file-url'); }

    const inApp: string[] = [];
    const seenApp = new Set<string>();
    const pushApp = (u: string) => { if (u && !seenApp.has(u)) { seenApp.add(u); inApp.push(u); } };
    // md のリンクとして読んだ URL（括弧の対を数える正典の parser と `](` の読み直し）の In-App リンク。urlPathVariants はスキーム付きを
    // ファイルとして試さないので、ここで拾う（`[Sub](fractal://note/N/md/sub%20(1))` — 正規表現だけだと `(1` で切れる）
    for (const r of refs) {
        const u = r.url.replace(/^<\s*/, '').replace(/\s*>$/, '');
        if (/^fractal:\/\/note\//i.test(u)) { pushApp(u); }
    }
    FRACTAL_URL_RE.lastIndex = 0;
    for (let m = FRACTAL_URL_RE.exec(body); m; m = FRACTAL_URL_RE.exec(body)) { pushApp(m[0]); }
    return { refs, inApp };
}

/** inAppVariants が `)`・`'` ごとに切って試す数の上限（病的な行で遅くしない） */
const INAPP_CUT_MAX = 16;

/**
 * In-App リンクとして読む形: そのまま、`)`・`'` の手前ごとに切った形（md のリンクの閉じ括弧・引用符まで拾った形と、id・note の名前に
 * `(1)`・`'` を含む形の両方を試す）、末尾の句読点を外した形、#/? の後ろを外した形。実在しない形は数えても害が無い（多めに数える側）
 */
function inAppVariants(url: string): string[] {
    const bases = [url];
    for (let i = 0, n = 0; i < url.length && n < INAPP_CUT_MAX; i++) {
        const ch = url.charAt(i);
        if (ch === ')' || ch === '\'') { bases.push(url.slice(0, i)); n++; }
    }
    const out = new Set<string>();
    for (const b of bases) {
        const trimmed = b.replace(/[.,;:!?]+$/, '');
        for (const u of [b, trimmed]) {
            out.add(u);
            out.add(u.replace(/^(fractal:\/\/note\/[^?#]*)[?#].*$/, '$1'));
        }
    }
    return Array.from(out);
}

/** JSON の中の文字の値を全部（欄の名前・深さに関係なく — D4）。数の上限は 1 ファイルの読み過ぎの番人 */
function collectJsonStrings(v: unknown, out: string[], depth = 0): void {
    if (out.length >= 500000 || depth > 64) { return; }
    if (typeof v === 'string') { out.push(v); return; }
    if (Array.isArray(v)) { for (const x of v) { collectJsonStrings(x, out, depth + 1); } return; }
    if (v && typeof v === 'object') {
        for (const x of Object.values(v as Record<string, unknown>)) { collectJsonStrings(x, out, depth + 1); }
    }
}

/** JSON として読めない中身から、"…" の文字列を全部（loose — 壊れていない部分の参照を拾う） */
function looseJsonStrings(text: string): string[] {
    const out: string[] = [];
    const re = /"((?:[^"\\]|\\.)*)"/g;
    for (let m = re.exec(text); m && out.length < 500000; m = re.exec(text)) {
        let v: unknown;
        try { v = JSON.parse('"' + m[1] + '"'); } catch { v = m[1]; }
        if (typeof v === 'string' && v) { out.push(v); }
    }
    return out;
}

function errCode(e: unknown): string {
    return e && typeof e === 'object' && 'code' in e ? String((e as { code?: unknown }).code) : '';
}

/**
 * 無い（ENOENT・ENOTDIR）・フォルダ（EISDIR）・ありえない名前（ENAMETOOLONG・EINVAL・ELOOP — 試しに作った形）は「参照元が無い」—
 * 読めない（権限など）のとは別
 */
function isAbsentError(e: unknown): boolean {
    const c = errCode(e);
    return c === 'ENOENT' || c === 'ENOTDIR' || c === 'EISDIR' || c === 'ENAMETOOLONG' || c === 'EINVAL' || c === 'ELOOP';
}

// ── census ──────────────────────────────────────────────────────────────

type SourceKind = 'md' | 'html' | 'css' | 'out' | 'canvas';

/** 名前から参照元の種類（md・HTML・CSS・canvas・.out）。ほかは null */
function sourceKindOf(name: string): SourceKind | null {
    const lower = String(name).toLowerCase();
    if (lower.endsWith('.md') || lower.endsWith('.markdown')) { return 'md'; }
    if (isHtmlFileName(name)) { return 'html'; }
    if (isCssFileName(name)) { return 'css'; }
    if (lower.endsWith('.canvas')) { return 'canvas'; }
    if (lower.endsWith('.out')) { return 'out'; }
    return null;
}

/** 名前の下比べ用（大文字小文字・NFC / NFD を畳む。同じ実体かは realpath で決める） */
function foldedBaseName(p: string): string {
    return path.basename(p).normalize('NFC').toLowerCase();
}

/**
 * census の読み方（spec 20261207-1323 D1 — 削除の経路が同じ正典で数える）:
 *   note   = note（台帳・note 直下・images/・files/ から。Clean Unused Files・Move to Other Note・canvas の削除）
 *   folder = linkedfd のフォルダ（中の md・HTML・canvas・.out を全部参照元にする。台帳は無い — linkedfd の移動の後始末）
 *   roots  = 渡した参照元・参照先だけから（項目が持っているもの — MCP の後始末が「消した項目が持っていた物」を集める）
 */
type CensusMode =
    | { kind: 'note' }
    | { kind: 'folder'; maxDepth: number; maxDocs: number; maxEntries: number }
    | { kind: 'roots'; sources: string[]; refs: string[]; outNodes: Array<{ outPath: string; node: unknown }>; followInApp: boolean };

class Census implements NoteReferenceCensus {
    readonly noteDir: string;
    readonly problems: CensusProblem[] = [];
    readonly excluded: ExcludedPath[] = [];
    readonly managedFiles: ManagedFile[] = [];

    private readonly noteLex: string;
    private readonly noteReal: string | null;
    private readonly noteName: string;
    private readonly live = new Map<string, NoteReference>();
    private readonly visited = new Set<string>();
    /**
     * 読む参照元。strict = 読めなければ数えきれない（note 直下の .out / canvas）。lenient = 読めなくても数えきれない扱いにしない
     * （ユーザーのフォルダ・隠しフォルダの文書 — 候補ではないが、そこから note の画像・添付を指していれば数える）。md・HTML は
     * どちらでもなければ、読めないとき数えきれない（使われている md・HTML）
     */
    private readonly queue: Array<{ abs: string; kind: SourceKind; strict: boolean; from: string; lenient: boolean }> = [];
    /** findDocsIn が見つけた文書（使われているものを先に読み終えてから、残りを lenient で読む — 使われている md を lenient にしない） */
    private readonly deferredDocs: Array<{ abs: string; kind: SourceKind; from: string }> = [];
    /**
     * 読み終えた HTML・CSS（起点にしたものと、その closure に入っていたもの）。closure に入っていた HTML は起点にし直さない
     * （containment はどれも note — その closure は部分集合。起点にし直すと、互いにリンクした N 枚の HTML で N² になる — 旧
     * collectHtmlRefsUnion の done と同じ）
     */
    private readonly htmlDone = new Set<string>();
    private readonly excludeSources = new Set<string>();
    private readonly excludeTreeIds = new Set<string>();
    private readonly rootMdNames = new Set<string>();
    /** note の直下の .canvas の名前（referenceKey — 知らない版の .out の文字の値をノードの canvasId としても試す。spec 20261208-1235 D9） */
    private readonly rootCanvasNames = new Set<string>();
    private readonly outHints = new Map<string, { pageDir?: string; imageDir?: string; fileDir?: string }>();
    private readonly htmlCache: HtmlWalkCache = createHtmlWalkCache();
    private items: Record<string, any> = {};
    /** ユーザーのフォルダで canvas・.out を探すときに見るエントリの数の上限（findDocsIn） */
    private docWalkBudget = 200000;
    private readonly mode: CensusMode;
    /** isReferencedSameFile の下比べ（畳んだ名前 → 参照）。初めて使うときに作る */
    private nameIndex: Map<string, NoteReference[]> | null = null;
    /** isReferencedSameFile: symlink の参照の実体（初めて使うときに作る） */
    private symlinkTargets: Set<string> | null = null;

    constructor(noteDir: string, opts?: CensusOptions, mode?: CensusMode) {
        this.noteDir = noteDir;
        this.noteLex = path.resolve(noteDir);
        let real: string | null = null;
        try { real = fs.realpathSync.native(this.noteLex); } catch { real = null; }
        this.noteReal = real;
        this.noteName = path.basename(this.noteLex);
        this.mode = mode ?? { kind: 'note' };
        for (const p of opts?.excludeSources ?? []) { this.excludeSources.add(this.sourceKey(p)); }
        for (const id of opts?.excludeTreeIds ?? []) { this.excludeTreeIds.add(String(id)); }
        this.run(opts);
    }

    // ── 公開 ──

    isReferenced(absPath: string): boolean {
        const k = this.keyOf(absPath);
        return k !== null && this.live.has(k);
    }

    isReferencedSameFile(absPath: string): boolean {
        if (this.isReferenced(absPath)) { return true; }
        let real: string | null = null;
        try { real = fs.realpathSync.native(absPath); } catch { real = null; }
        if (!real) { return false; }
        if (real !== path.resolve(absPath) && this.isReferenced(real)) { return true; }
        if (!this.nameIndex) {
            this.nameIndex = new Map();
            for (const r of this.live.values()) {
                const k = foldedBaseName(r.absPath);
                const arr = this.nameIndex.get(k);
                if (arr) { arr.push(r); } else { this.nameIndex.set(k, [r]); }
            }
        }
        for (const r of this.nameIndex.get(foldedBaseName(real)) ?? []) {
            try { if (fs.realpathSync.native(r.absPath) === real) { return true; } } catch { /* 試しただけの形 */ }
        }
        // 別の名前の symlink（images/alias.png → photo.png）で指している参照: symlink の参照だけ realpath を引く（1 回だけ作る）
        if (!this.symlinkTargets) {
            this.symlinkTargets = new Set();
            for (const r of this.live.values()) {
                try {
                    if (fs.lstatSync(r.absPath).isSymbolicLink()) { this.symlinkTargets.add(fs.realpathSync.native(r.absPath)); }
                } catch { /* 無い形 */ }
            }
        }
        return this.symlinkTargets.has(real);
    }

    referenceOf(absPath: string): NoteReference | null {
        const k = this.keyOf(absPath);
        return k === null ? null : (this.live.get(k) ?? null);
    }

    listReferences(): NoteReference[] {
        const out: NoteReference[] = [];
        for (const r of this.live.values()) {
            try { if (fs.statSync(r.absPath).isFile()) { out.push(r); } } catch { /* 実在しない形（試しただけ）は出さない */ }
        }
        return out;
    }

    // ── 位置 ──

    /** note からの相対パスのキー。note の外（字面でも実体でも）は null */
    private keyOf(abs: string): string | null {
        const a = path.resolve(abs);
        const inside = (root: string): string | null => {
            const rel = path.relative(root, a);
            if (rel === '' || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) { return null; }
            return rel;
        };
        const rel = inside(this.noteLex) ?? (this.noteReal && this.noteReal !== this.noteLex ? inside(this.noteReal) : null);
        return rel === null ? null : referenceKey(rel);
    }

    private sourceKey(p: string): string {
        return this.keyOf(p) ?? path.resolve(p);
    }

    private relOf(abs: string): string {
        const rel = path.relative(this.noteLex, abs);
        return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep).join('/') : abs;
    }

    private problem(kind: CensusProblemKind, p: string, detail?: string): void {
        this.problems.push({ kind, path: p, ...(detail ? { detail } : {}) });
    }

    // ── 参照を足す ──

    /** abs を使用中にする。md・HTML・CSS・canvas・.out なら中も読む（実在するときだけ） */
    private addRef(abs: string, from: string, form: string): void {
        const key = this.keyOf(abs);
        if (key === null) { return; }
        const a = path.resolve(abs);
        if (!this.live.has(key)) { this.live.set(key, { absPath: a, from, form }); }
        const lower = a.toLowerCase();
        let kind: SourceKind | null = null;
        if (lower.endsWith('.md') || lower.endsWith('.markdown')) { kind = 'md'; }
        else if (isHtmlFileName(a)) { kind = 'html'; }
        else if (isCssFileName(a)) { kind = 'css'; }
        else if (lower.endsWith('.canvas')) { kind = 'canvas'; }
        else if (lower.endsWith('.out')) { kind = 'out'; }
        if (kind) { this.enqueue(a, kind, false, from); }
    }

    /** url（本文・欄に書かれた形）を baseDir から解いて足す */
    private addUrl(url: string, baseDir: string, from: string, form: string): void {
        for (const v of urlPathVariants(url)) {
            const abs = path.isAbsolute(v) ? path.normalize(v) : path.resolve(baseDir, v);
            this.addRef(abs, from, form);
        }
    }

    private enqueue(abs: string, kind: SourceKind, strict: boolean, from: string, lenient = false): void {
        const k = this.sourceKey(abs);
        if (this.visited.has(k) || this.excludeSources.has(k)) { return; }
        this.visited.add(k);
        // note 直下の .out / canvas はツリーの項目（Fractal が開いて書く台帳）: 読めなければ数えきれない（どの経路で見つけても同じ — D4）
        const atRoot = path.dirname(path.resolve(abs)) === this.noteLex;
        const isStrict = strict || ((kind === 'out' || kind === 'canvas') && atRoot);
        this.queue.push({ abs, kind, strict: isStrict, from, lenient: lenient && !isStrict });
    }

    /** queue を読み終えるまで（読んでいる間に足されたものも） */
    private drainQueue(): void {
        for (; this.queueAt < this.queue.length; this.queueAt++) {
            const q = this.queue[this.queueAt];
            switch (q.kind) {
                case 'md': this.readMd(q.abs, q.lenient); break;
                case 'html': this.readHtml(q.abs, q.lenient); break;
                case 'css': this.readCss(q.abs, q.lenient); break;
                case 'out': this.readOut(q.abs, q.strict); break;
                case 'canvas': this.readCanvas(q.abs, q.strict); break;
            }
        }
    }
    private queueAt = 0;

    // ── 流れ ──

    private run(opts?: CensusOptions): void {
        let st: fs.Stats | null = null;
        try { st = fs.statSync(this.noteLex); } catch { st = null; }
        if (!st || !st.isDirectory()) {
            this.problem('note-missing', this.noteLex);
            return;
        }
        if (this.mode.kind === 'folder') {
            // linkedfd: 台帳は無い。中の md・HTML・canvas・.out を全部参照元にする（読み切れなければ数えきれない — D4）
            if (!this.listFolderDocs(this.mode)) { return; }
        } else if (this.mode.kind === 'roots') {
            // 渡した参照元・参照先だけ（項目が持っているもの）。読めない参照元は problems に出る（呼ぶ側が決める）
            for (const s of this.mode.sources) { if (sourceKindOf(s)) { this.addRef(s, this.relOf(s), 'source'); } }
            for (const r of this.mode.refs) { this.addRef(r, 'item', 'item'); }
            this.readGivenOutNodes(this.mode.outNodes);
        } else {
            this.readLedger();
            this.checkLegacyLayout();
            // 台帳が無い・読めない・古い置き方の note はここで止める（中を読んでも消さない。古い置き方の大きな note を読み切らない）
            if (this.problems.length > 0) { return; }
            this.listRoot();
            if (opts?.readUnreferenced) {
                for (const f of this.managedFiles) {
                    const kind = sourceKindOf(f.absPath);
                    if (kind && kind !== 'css') { this.enqueue(f.absPath, kind, false, f.relPath); }
                }
            }
        }
        for (const r of opts?.extraRefs ?? []) {
            if (r && typeof r.absPath === 'string') { this.addRef(r.absPath, r.from || 'extra', 'extra'); }
        }
        for (const l of opts?.externalInAppLinks ?? []) {
            if (!l || typeof l.url !== 'string') { continue; }
            if (l.fromNote && path.resolve(l.fromNote) === this.noteLex) { continue; } // 自分の note のリンクは自分で読む（使われているものからだけ）
            this.resolveInApp(l.url, l.fromNote ? `${path.basename(l.fromNote)} (other note)` : 'other note');
        }
        this.drainQueue();
        // ユーザーのフォルダ・隠しフォルダの文書（findDocsIn）: 使われていて読んだもの以外を、読めなくても止めない参照元として読む
        for (const d of this.deferredDocs.splice(0)) { this.enqueue(d.abs, d.kind, false, d.from, true); }
        this.drainQueue();
    }

    /** 台帳（outline.note） */
    private readLedger(): void {
        const notePath = path.join(this.noteLex, 'outline.note');
        let text: string;
        try {
            text = fs.readFileSync(notePath, 'utf8');
        } catch (e) {
            if (!isAbsentError(e)) { this.problem('ledger-unreadable', notePath, errCode(e)); return; }
            // 旧 .note しか無い note は、開いたときに outline.note へ改名・移行される（loadStructure）。開く前は消さない
            if (fs.existsSync(path.join(this.noteLex, '.note'))) { this.problem('legacy-layout', path.join(this.noteLex, '.note'), '.note'); }
            else { this.problem('ledger-missing', notePath); }
            return;
        }
        let structure: any;
        try { structure = JSON.parse(text); } catch { structure = null; }
        if (!structure || typeof structure !== 'object' || Array.isArray(structure)
            || !structure.items || typeof structure.items !== 'object' || Array.isArray(structure.items)) {
            this.problem('ledger-unreadable', notePath);
            return;
        }
        // 開いたときに読めなかった（空・無かったも）台帳を作り直した note（NotesFileManager.loadStructure が元の中身・印を残した —
        // CEN-02 / CU-01）: 今の台帳からは消えた md 項目・添付があるかもしれない。戻すか消すまで数えきれない
        let rootNames: string[] = [];
        try { rootNames = fs.readdirSync(this.noteLex); } catch { rootNames = []; }
        for (const name of rootNames) {
            if (isUnreadableLedgerCopy(name)) { this.problem('ledger-unreadable', path.join(this.noteLex, name), 'kept-unreadable-ledger'); }
            else if (isRebuiltLedgerMarker(name)) { this.problem('ledger-unreadable', path.join(this.noteLex, name), 'rebuilt-ledger'); }
        }
        const unknown = listUnknownTreeItems(structure);
        if (unknown.length > 0) {
            this.problem('unknown-tree-kind', notePath, unknown.map((u) => u.ext ?? u.type).join(', '));
        }
        this.items = structure.items as Record<string, any>;
        const filesDir = resolveMdFilesDir(this.noteLex);
        for (const [id, item] of Object.entries(this.items)) {
            if (this.excludeTreeIds.has(id) || !item || typeof item !== 'object') { continue; }
            if (item.type === 'file') {
                const ext = item.ext;
                if (ext === 'md') {
                    this.addRef(path.join(this.noteLex, `${id}.md`), 'outline.note', 'ledger-md');
                    this.addRef(path.join(this.noteLex, LEGACY_MD_DIR, `${id}.md`), 'outline.note', 'ledger-md');
                    this.addRef(resolveMdFilePath(this.noteLex, id), 'outline.note', 'ledger-md');
                } else if (ext === 'file') {
                    if (typeof item.filename === 'string' && item.filename) {
                        this.addRef(path.resolve(filesDir, item.filename), 'outline.note', 'ledger-file');
                    }
                } else if (ext === 'canvas') {
                    this.addRef(path.join(this.noteLex, `${id}.canvas`), 'outline.note', 'ledger-canvas');
                } else if (ext === undefined || ext === null || ext === 'out') {
                    this.addRef(path.join(this.noteLex, `${id}.out`), 'outline.note', 'ledger-out');
                }
            }
            // 項目のほかの欄（新しい版が足した欄）も文字の値をパスとして試す
            const strs: string[] = [];
            collectJsonStrings(item, strs);
            for (const s of strs) { this.addLooseString(s, this.noteLex, 'outline.note', 'ledger-loose', false); }
        }
    }

    /** 移行していない古い置き方（D5 / CEN-04・CU-04）: 移行の画面と同じ判定 + 開いたときに動く古い md の置き場 */
    private checkLegacyLayout(): void {
        if (this.problems.length > 0) { return; }
        try {
            const s = summarizePlan(planMigration(this.noteLex));
            if (s.total > 0) { this.problem('legacy-layout', this.noteLex, `pages:${s.pages} images:${s.images} files:${s.files}`); }
        } catch (e) {
            this.problem('migration-check-failed', this.noteLex, String((e as Error)?.message || e));
        }
        // v0.207.76 の _notes_md/pages/<id>.md・<note>/pages/<id>.md（md 項目の実体がそこにしか無い — 開くと loadStructure が動かす）
        for (const [id, item] of Object.entries(this.items)) {
            if (!item || item.type !== 'file' || item.ext !== 'md') { continue; }
            const flat = path.join(this.noteLex, `${id}.md`);
            const legacy = path.join(this.noteLex, LEGACY_MD_DIR, `${id}.md`);
            if (fs.existsSync(flat) || fs.existsSync(legacy)) { continue; }
            for (const old of [path.join(this.noteLex, LEGACY_MD_DIR, 'pages', `${id}.md`), path.join(this.noteLex, 'pages', `${id}.md`)]) {
                if (fs.existsSync(old)) { this.problem('legacy-layout', old, 'md item in a legacy pages/ folder'); break; }
            }
        }
    }

    /** note 直下: md（候補）・.out / canvas（参照元）・images/ と files/（管理する場所）。ほかのフォルダは見ない（D5） */
    private listRoot(): void {
        let entries: fs.Dirent[];
        try { entries = fs.readdirSync(this.noteLex, { withFileTypes: true }); } catch (e) {
            this.problem('folder-unreadable', this.noteLex, errCode(e));
            return;
        }
        const outStems = new Set(entries.filter((e) => e.name.toLowerCase().endsWith('.out')).map((e) => e.name.slice(0, -4)));
        for (const e of entries) {
            const abs = path.join(this.noteLex, e.name);
            const lower = e.name.toLowerCase();
            if (e.name === 'outline.note' || e.name === '.note') { continue; }
            if (e.isSymbolicLink()) {
                // note 直下の canvas / .out の symlink はツリーに出る（statSync）ので中を読む（CV-9）。候補にはしない（消すと先の実体が動きうる）
                let target: fs.Stats | null = null;
                try { target = fs.statSync(abs); } catch { target = null; }
                if (target && target.isFile() && lower.endsWith('.canvas')) { this.rootCanvasNames.add(referenceKey(e.name)); this.enqueue(abs, 'canvas', true, e.name); }
                else if (target && target.isFile() && lower.endsWith('.out')) { this.enqueue(abs, 'out', true, e.name); }
                this.excluded.push({ kind: this.linkPointsOutside(abs) ? 'link-outside' : 'link', absPath: abs });
                continue;
            }
            if (e.isDirectory()) {
                const folded = FOLD_NAMES ? lower : e.name;
                if (folded === 'images' || folded === 'files') {
                    this.walkManaged(abs, folded === 'images' ? 'images' : 'files', 0);
                } else if (e.name.startsWith('.')) {
                    this.excluded.push({ kind: 'hidden', absPath: abs });
                    // 候補にはしないが、そこの文書が note の画像・添付を指していれば数える（下のユーザーのフォルダと同じ。.git の中は文書ではない。
                    // 同期・plugin の一時の名前 .fractal-sync-<16 進>.tmp — 受け取りの途中・ゴミ箱へ移す前の保留 — も文書の置き場ではない）
                    if (e.name !== '.git' && !SYNC_TMP_NAME_RE.test(e.name)) { this.findDocsIn(abs, 1); }
                } else if (e.name === 'node_modules') {
                    this.excluded.push({ kind: 'not-managed', absPath: abs });
                } else if (fs.existsSync(path.join(abs, 'outline.note')) || fs.existsSync(path.join(abs, '.note'))) {
                    this.excluded.push({ kind: 'nested-note', absPath: abs });
                } else if (e.name === LEGACY_MD_DIR || e.name === 'pages' || outStems.has(e.name)) {
                    this.excluded.push({ kind: 'legacy-folder', absPath: abs });
                    this.findDocsIn(abs, 1);
                } else {
                    this.excluded.push({ kind: 'user-folder', absPath: abs });
                    // 候補にはしないが、そこの文書（md・HTML・canvas・.out）が `../images/…` などで指す note の画像・添付は数える
                    // （CV-8 / D5 — 一覧に出ない md だけが使う画像を候補にしない。迷ったら数える側）
                    this.findDocsIn(abs, 1);
                }
                continue;
            }
            if (!e.isFile()) { continue; }
            if (lower.endsWith('.out')) { this.enqueue(abs, 'out', true, e.name); continue; }
            if (lower.endsWith('.canvas')) {
                this.rootCanvasNames.add(referenceKey(e.name));
                this.enqueue(abs, 'canvas', true, e.name);
                // spec 20261208-1235 D9: ツリー（台帳）に無い直下のキャンバス（md・ノードのキャンバス）は候補になりうる（どこからも指されて
                // いなければ — md と同じく既定では選ばない）。中は上で読む（その画像・ファイルは、キャンバスが残る間は使っている — 消すより残す）
                const id = e.name.slice(0, -'.canvas'.length);
                const it = Object.prototype.hasOwnProperty.call(this.items, id) ? this.items[id] : null;
                if (!(it && typeof it === 'object' && it.type === 'file' && it.ext === 'canvas') && !e.name.startsWith('.')) {
                    this.managedFiles.push({ absPath: abs, relPath: e.name, type: 'orphan-canvas' });
                }
                continue;
            }
            if (e.name.startsWith('.')) { continue; }
            if (lower.endsWith('.md')) {
                this.rootMdNames.add(referenceKey(e.name));
                this.managedFiles.push({ absPath: abs, relPath: e.name, type: 'orphan-md' });
            }
        }
    }

    /**
     * ユーザーのフォルダ・隠しフォルダ・古い置き方の残りのフォルダの中の文書（md・.markdown・HTML・canvas・.out）を参照元として読む
     * （候補にはしない。読めなくても数えきれない扱いにはしない — lenient。使われているものを読み終えてから読む — deferredDocs）。
     * その下の隠しフォルダ・入れ子の note・node_modules・symlink には降りない。大きなフォルダで止まらないよう、見る数に上限
     */
    private findDocsIn(dir: string, depth: number): void {
        if (depth > 32 || this.docWalkBudget <= 0) { return; }
        let entries: fs.Dirent[];
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
        if (entries.some((e) => e.name === 'outline.note' || e.name === '.note')) { return; }
        for (const e of entries) {
            if (--this.docWalkBudget <= 0) { return; }
            if (e.name.startsWith('.') || e.isSymbolicLink()) { continue; }
            const abs = path.join(dir, e.name);
            if (e.isDirectory()) {
                if (e.name !== 'node_modules') { this.findDocsIn(abs, depth + 1); }
            } else if (e.isFile()) {
                const kind = sourceKindOf(e.name);
                if (kind && kind !== 'css') { this.deferredDocs.push({ abs, kind, from: this.relOf(abs) }); }   // CSS は HTML からたどる
            }
        }
    }

    /**
     * folder の読み方（linkedfd）: フォルダの下の md・.markdown・HTML・canvas・.out を全部参照元にする（使われているかは問わない —
     * 多めに数える側。fv-residual-refs と同じく隠しフォルダ・symlink・node_modules には降りない）。読めない文書・フォルダ、上限を
     * 超える大きさは数えきれない（problems）。@returns 読み切れたか
     */
    private listFolderDocs(m: { maxDepth: number; maxDocs: number; maxEntries: number }): boolean {
        let entries = 0;
        let docs = 0;
        const walk = (dir: string, depth: number): boolean => {
            if (depth > m.maxDepth) { this.problem('folder-too-large', dir, `depth>${m.maxDepth}`); return false; }
            let ents: fs.Dirent[];
            try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) {
                if (!isAbsentError(e)) { this.problem('folder-unreadable', dir, errCode(e)); }
                return true;
            }
            for (const e of ents) {
                if (++entries > m.maxEntries) { this.problem('folder-too-large', this.noteLex, `entries>${m.maxEntries}`); return false; }
                if (e.name.startsWith('.') || e.isSymbolicLink()) { continue; }
                const abs = path.join(dir, e.name);
                if (e.isDirectory()) {
                    if (e.name !== 'node_modules' && !walk(abs, depth + 1)) { return false; }
                    continue;
                }
                if (!e.isFile()) { continue; }
                const kind = sourceKindOf(e.name);
                if (!kind || kind === 'css') { continue; }   // CSS は HTML からたどる
                if (++docs > m.maxDocs) { this.problem('folder-too-large', this.noteLex, `docs>${m.maxDocs}`); return false; }
                this.enqueue(abs, kind, true, this.relOf(abs));
            }
            return true;
        };
        return walk(this.noteLex, 0);
    }

    private linkPointsOutside(abs: string): boolean {
        let real: string | null = null;
        try { real = fs.realpathSync.native(abs); } catch { return true; }
        const root = this.noteReal ?? this.noteLex;
        const rel = path.relative(root, real);
        return rel === '' || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel);
    }

    /** images/・files/ の中（隠しフォルダ・入れ子の note・symlink・node_modules には降りない — D5 / GEN-2） */
    private walkManaged(dir: string, area: 'images' | 'files', depth: number): void {
        if (depth > 0 && (fs.existsSync(path.join(dir, 'outline.note')) || fs.existsSync(path.join(dir, '.note')))) {
            this.excluded.push({ kind: 'nested-note', absPath: dir });
            return;
        }
        if (depth > 64) { return; }
        let entries: fs.Dirent[];
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) {
            this.problem('folder-unreadable', dir, errCode(e));
            return;
        }
        for (const e of entries) {
            const abs = path.join(dir, e.name);
            if (e.name.startsWith('.')) { this.excluded.push({ kind: 'hidden', absPath: abs }); continue; }
            if (e.isSymbolicLink()) { this.excluded.push({ kind: this.linkPointsOutside(abs) ? 'link-outside' : 'link', absPath: abs }); continue; }
            if (e.isDirectory()) {
                if (e.name === 'node_modules') { this.excluded.push({ kind: 'not-managed', absPath: abs }); continue; }
                this.walkManaged(abs, area, depth + 1);
                continue;
            }
            if (!e.isFile()) { continue; }
            const lower = e.name.toLowerCase();
            const rel = path.relative(this.noteLex, abs);
            if (area === 'files') {
                this.managedFiles.push({ absPath: abs, relPath: rel, type: 'orphan-file' });
                // files/ の canvas・.out（外から落としたファイルのカード等）も中を読む（CV-8）。読めなくても数えきれない扱いにはしない
                if (lower.endsWith('.canvas')) { this.enqueue(abs, 'canvas', false, rel); }
                else if (lower.endsWith('.out')) { this.enqueue(abs, 'out', false, rel); }
            } else if (CLEANUP_IMAGE_EXTS.includes(path.extname(lower))) {
                this.managedFiles.push({ absPath: abs, relPath: rel, type: 'orphan-image' });
            }
        }
    }

    // ── 参照元を読む ──

    /** 文字の値 1 つ: パスとして試す・md の書き方があれば md として読む・In-App リンク（.out は page の id としても） */
    private addLooseString(s: string, baseDir: string, from: string, form: string, pageIdFor: string | false): void {
        if (!s) { return; }
        if (s.length <= 1024 && !/[\r\n]/.test(s)) {
            this.addUrl(s, baseDir, from, form);
            if (pageIdFor !== false && /^[\w.\-]{1,200}$/.test(s) && this.rootMdNames.has(referenceKey(`${s}.md`))) {
                this.addRef(path.join(pageIdFor, `${s}.md`), from, 'out-page-loose');
                this.addRef(path.join(this.noteLex, `${s}.md`), from, 'out-page-loose');
            }
            // spec 20261208-1235 D9: 知らない版・欄の .out の文字の値も、直下のキャンバスの id ならノードのキャンバスとして数える（消すより残す）。
            // id は ASCII に限らない（Finder で置いた「設計図.canvas」も id のままツリー・ノードへ行く — 持ち物の数え方 listOwnedCanvasIds と同じ
            // 広さ: 200 字まで・`/`・`\` を含まない 1 段の名前。直下のキャンバスの名前と同じものだけなので広げても数えすぎない — レビュー F18）
            if (pageIdFor !== false && s.length <= 200 && !/[/\\]/.test(s) && this.rootCanvasNames.has(referenceKey(`${s}.canvas`))) {
                this.addRef(path.join(this.noteLex, `${s}.canvas`), from, 'out-canvas-loose');
            }
        }
        if (s.indexOf('](') >= 0 || s.indexOf('<') >= 0 || s.indexOf('fractal://') >= 0 || s.indexOf('file://') >= 0) {
            this.addMdText(s, baseDir, from);
        }
    }

    private addMdText(text: string, baseDir: string, from: string): void {
        const { refs, inApp } = extractMdReferenceUrls(text);
        for (const r of refs) { this.addUrl(r.url, baseDir, from, r.form); }
        for (const u of inApp) { this.resolveInApp(u, from); }
    }

    /** @param report 読めないときに出す理由（null = 出さない — 読めなくても数えきれない扱いにしない参照元） */
    private readText(abs: string, report: CensusProblemKind | null): string | null {
        try {
            return fs.readFileSync(abs, 'utf8');
        } catch (e) {
            if (isAbsentError(e)) { return null; }
            if (report) { this.problem(report, abs, errCode(e)); }
            return null;
        }
    }

    /** @param lenient 読めなくても数えきれない扱いにしない（ユーザーのフォルダ・隠しフォルダの md — findDocsIn） */
    private readMd(abs: string, lenient: boolean): void {
        const text = this.readText(abs, lenient ? null : 'md-unreadable');
        if (text === null) { return; }
        this.addMdText(text, path.dirname(abs), this.relOf(abs));
    }

    /** HTML・CSS を読み終えた印（字面と、実体を note の字面に戻した形の両方） */
    private markHtmlDone(lex: string, real: string | null | undefined): void {
        this.htmlDone.add(this.sourceKey(lex));
        if (real && this.noteReal) {
            const rel = path.relative(this.noteReal, real);
            if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) { this.htmlDone.add(this.sourceKey(path.join(this.noteLex, rel))); }
        }
    }

    /** @param lenient 読めなくても数えきれない扱いにしない（ユーザーのフォルダ・隠しフォルダの HTML — findDocsIn） */
    private readHtml(abs: string, lenient = false): void {
        // ほかの HTML の closure に入っていた HTML は起点にし直さない（その closure は部分集合で、参照先はもう数えた — htmlDone）
        if (this.htmlDone.has(this.sourceKey(abs))) { return; }
        let st: fs.Stats;
        try { st = fs.statSync(abs); } catch (e) {
            if (!isAbsentError(e) && !lenient) { this.problem('html-unreadable', abs, errCode(e)); }
            return;
        }
        if (!st.isFile()) { return; }
        let c: ReturnType<typeof collectHtmlAssetClosure>;
        try {
            c = collectHtmlAssetClosure(abs, { sourceRoots: [this.noteLex], maxFiles: Infinity, maxDepth: Infinity, cache: this.htmlCache });
        } catch (e) {
            if (!lenient) { this.problem('html-unreadable', abs, String((e as Error)?.message || e)); }
            return;
        }
        let startReal: string | null = null;
        try { startReal = fs.realpathSync.native(abs); } catch { startReal = null; }
        this.markHtmlDone(abs, startReal);
        const from = this.relOf(abs);
        for (let i = 0; i < c.assets.length; i++) {
            const a = c.assets[i];
            const real = c.assetsReal[i];
            // closure の中の HTML・CSS は、この closure で中まで読んだ（containment は同じ note）。先に印を付けて起点にし直さない
            if (isHtmlFileName(a) || isCssFileName(a)) { this.markHtmlDone(a, real); }
            this.addRef(a, from, 'html');
            if (real && this.noteReal) {
                const rel = path.relative(this.noteReal, real);
                if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) { this.addRef(path.join(this.noteLex, rel), from, 'html'); }
            }
        }
        // 中を読めなかった文書（UTF-16・大きすぎる・権限）の参照先は分からない → 数えきれない（CU-15）
        if (!lenient) { for (const u of c.unreadable ?? []) { this.problem('html-unreadable', u); } }
    }

    private readCss(abs: string, lenient = false): void {
        // HTML の closure の中で読んだ CSS（url() の先も closure に入っている）
        if (this.htmlDone.has(this.sourceKey(abs))) { return; }
        let buf: Buffer;
        try { buf = fs.readFileSync(abs); } catch (e) {
            if (!isAbsentError(e) && !lenient) { this.problem('html-unreadable', abs, errCode(e)); }
            return;
        }
        if (buf.length >= 2 && ((buf[0] === 0xfe && buf[1] === 0xff) || (buf[0] === 0xff && buf[1] === 0xfe))) {
            if (!lenient) { this.problem('html-unreadable', abs, 'utf-16'); }
            return;
        }
        let refs: Array<{ url?: string }> = [];
        try { refs = htmlRefs.scanCssRefs(buf.toString('utf8')); } catch { refs = []; }
        const from = this.relOf(abs);
        for (const r of refs) { if (typeof r.url === 'string') { this.addUrl(r.url, path.dirname(abs), from, 'css'); } }
    }

    private hintsOf(outAbs: string): { pageDir?: string; imageDir?: string; fileDir?: string } {
        const k = path.resolve(outAbs);
        const hit = this.outHints.get(k);
        if (hit) { return hit; }
        let hints: { pageDir?: string; imageDir?: string; fileDir?: string } = {};
        try {
            const d = JSON.parse(fs.readFileSync(outAbs, 'utf8'));
            if (d && typeof d === 'object') { hints = { pageDir: d.pageDir, imageDir: d.imageDir, fileDir: d.fileDir }; }
        } catch { /* 読めない .out は既定の置き場 */ }
        this.outHints.set(k, hints);
        return hints;
    }

    private pagesDirOf(outAbs: string, hints: { pageDir?: string; imageDir?: string; fileDir?: string }): string {
        try { return resolvePagesDir(outAbs, this.noteLex, hints); } catch { return path.dirname(outAbs); }
    }

    private readOut(abs: string, strict: boolean): void {
        const text = this.readText(abs, strict ? 'out-unreadable' : null);
        if (text === null) { return; }
        const from = this.relOf(abs);
        const outDir = path.dirname(abs);
        let data: any;
        try { data = JSON.parse(text); } catch { data = undefined; }
        if (!data || typeof data !== 'object' || Array.isArray(data)) {
            // 壊れた・書きかけの .out（2 世代混在など — CEN-03）。note 直下のものは数えきれない。files/ の中の添付は読める範囲で拾う
            if (strict) { this.problem('out-unreadable', abs, 'invalid-json'); return; }
            for (const s of looseJsonStrings(text)) { this.addLooseString(s, outDir, from, 'out-loose', outDir); }
            return;
        }
        const hints = { pageDir: data.pageDir, imageDir: data.imageDir, fileDir: data.fileDir };
        this.outHints.set(path.resolve(abs), hints);
        const pagesDir = this.pagesDirOf(abs, hints);
        const nodes = data.nodes;
        if (nodes && typeof nodes === 'object' && !Array.isArray(nodes)) {
            for (const node of Object.values(nodes as Record<string, any>)) { this.readOutNode(node, outDir, pagesDir, from); }
        }
        // 知らない version・形・欄（D4）: 文字の値を全部パス・page の id として試す
        const strs: string[] = [];
        collectJsonStrings(data, strs);
        for (const s of strs) { this.addLooseString(s, outDir, from, 'out-loose', pagesDir); }
    }

    /** .out の node 1 つ（node.images / node.filePath は .out の dir 基準 — 保存側 path.relative(outDir, dest) と同じ。page は pagesDir） */
    private readOutNode(node: any, outDir: string, pagesDir: string, from: string): void {
        if (!node || typeof node !== 'object') { return; }
        if (Array.isArray(node.images)) {
            for (const img of node.images) { if (typeof img === 'string') { this.addUrl(img, outDir, from, 'out-images'); } }
        }
        if (typeof node.filePath === 'string' && node.filePath) { this.addUrl(node.filePath, outDir, from, 'out-file'); }
        if (typeof node.pageId === 'string' && node.pageId) {
            this.addRef(path.join(pagesDir, `${node.pageId}.md`), from, 'out-page');
        }
        // spec 20261208-1235-canvas-as-attachment D5 / D9: ノードのキャンバス（欄 canvasId — `<id>.canvas` は note の直下。.out の dir も試す —
        // linkedfd の .out は note の直下を持たない）。1 段の名前だけ（`/`・`\` を含む値はパスとして下の文字の値で試す）
        if (typeof node.canvasId === 'string' && node.canvasId && !/[/\\]/.test(node.canvasId)) {
            this.addRef(path.join(this.noteLex, `${node.canvasId}.canvas`), from, 'out-canvas');
            if (path.resolve(outDir) !== this.noteLex) { this.addRef(path.join(outDir, `${node.canvasId}.canvas`), from, 'out-canvas'); }
        }
        for (const f of ['text', 'subtext']) {
            if (typeof node[f] === 'string' && node[f]) { this.addMdText(node[f], outDir, from); }
        }
    }

    /**
     * roots の読み方: .out の中の node（MCP が消す・外す node — 書き換える前のもの）を参照元として読む（readOut と同じ読み方。node の
     * 知らない欄の文字の値もパスとして試す）
     */
    private readGivenOutNodes(list: Array<{ outPath: string; node: unknown }>): void {
        for (const { outPath, node } of list) {
            if (!node || typeof node !== 'object') { continue; }
            const outAbs = path.resolve(outPath);
            const outDir = path.dirname(outAbs);
            const pagesDir = this.pagesDirOf(outAbs, this.hintsOf(outAbs));
            const from = `${this.relOf(outAbs)} (node)`;
            this.readOutNode(node, outDir, pagesDir, from);
            const strs: string[] = [];
            collectJsonStrings(node, strs);
            for (const x of strs) { this.addLooseString(x, outDir, from, 'out-loose', pagesDir); }
        }
    }

    private readCanvas(abs: string, strict: boolean): void {
        const text = this.readText(abs, strict ? 'canvas-unreadable' : null);
        if (text === null) { return; }
        const from = this.relOf(abs);
        const dir = path.dirname(abs);
        let parsed: { ok: boolean; canvas: any; readOnly: boolean; error?: string };
        try { parsed = canvasModel.parseCanvas(text); } catch { parsed = { ok: false, canvas: null, readOnly: true, error: 'invalid-json' }; }
        let raw: unknown;
        try { raw = JSON.parse(text); } catch { raw = undefined; }
        if (raw === undefined && !/^\s*$/.test(text)) {
            // 壊れた・書きかけの canvas。note 直下のものは数えきれない（中の参照が欠けているかもしれない — D4 / CV-2）
            if (strict) { this.problem('canvas-unreadable', abs, parsed.error || 'invalid-json'); return; }
            for (const s of looseJsonStrings(text)) { this.addLooseString(s, dir, from, 'canvas-loose', false); }
            return;
        }
        if (parsed.ok && !parsed.readOnly && parsed.canvas) {
            // 書ける canvas: 正典の一覧（画像 — フレームの角のアイコンも: spec 20261211-1911-canvas-frame-style-icon-frame D5・ファイルのカード・リンクカード）
            try {
                for (const src of canvasModel.listImageSrcs(parsed.canvas) as unknown[]) { if (typeof src === 'string') { this.addUrl(src, dir, from, 'canvas-image'); } }
                for (const src of canvasModel.listFileSrcs(parsed.canvas) as unknown[]) { if (typeof src === 'string') { this.addUrl(src, dir, from, 'canvas-file'); } }
                for (const link of canvasModel.listLinks(parsed.canvas) as unknown[]) { if (typeof link === 'string') { this.resolveInApp(link, from); } }
            } catch { /* 下の文字の値で拾う */ }
        }
        // 知らない種類・欄・version・形（D4 / CV-2 / CV-10）: どの欄名・深さでも文字の値を全部
        const strs: string[] = [];
        collectJsonStrings(raw, strs);
        for (const s of strs) { this.addLooseString(s, dir, from, 'canvas-loose', false); }
    }

    // ── In-App リンク（D3） ──

    private sameNoteName(name: unknown): boolean {
        if (typeof name !== 'string') { return false; }
        if (name === this.noteName) { return true; }
        return FOLD_NAMES && name.normalize('NFC').toLowerCase() === this.noteName.normalize('NFC').toLowerCase();
    }

    /** In-App リンクの先（開くときの解決と同じ: md = resolveMdFilePath・page = その .out の page の場所・file = 台帳の filename） */
    private resolveInApp(url: string, from: string): void {
        // roots の読み方で「項目が持っている物」を集めるときは、リンク（In-App リンク・canvas のリンクカード）の先は持ち物にしない
        // （運ばないのと同じく消さない — L-20261124-nav-links-are-not-assets。使用中かどうかの数え方では数える）
        if (this.mode.kind === 'roots' && !this.mode.followInApp) { return; }
        // 形の違う読み方（#見出し・末尾の句読点を外した形）を全部試す。実在しない形は数えても害が無い
        for (const u of inAppVariants(String(url || ''))) {
            let p: any = null;
            try { p = InAppLink.parseFractalLink(u); } catch { p = null; }
            if (!p || !this.sameNoteName(p.noteFolderName)) { continue; }
            if (p.mdFileId) {
                const id = String(p.mdFileId).replace(/\.(md|markdown)$/i, '');
                this.addRef(resolveMdFilePath(this.noteLex, id), from, 'inapp-md');
            } else if (p.fileId) {
                const it = this.items[String(p.fileId)];
                if (it && it.ext === 'file' && typeof it.filename === 'string' && it.filename) {
                    this.addRef(path.resolve(resolveMdFilesDir(this.noteLex), it.filename), from, 'inapp-file');
                }
            } else if (p.canvasId) {
                const id = String(p.canvasId);
                if (!/[/\\]/.test(id)) { this.addRef(path.join(this.noteLex, `${id}.canvas`), from, 'inapp-canvas'); }
            } else if (p.outFileId) {
                const outId = String(p.outFileId);
                if (/[/\\]/.test(outId)) { continue; }
                const outAbs = path.join(this.noteLex, `${outId}.out`);
                this.addRef(outAbs, from, 'inapp-out');
                if (p.pageId) {
                    const pageId = path.basename(String(p.pageId));
                    this.addRef(path.join(this.pagesDirOf(outAbs, this.hintsOf(outAbs)), `${pageId}.md`), from, 'inapp-page');
                    this.addRef(path.join(this.noteLex, `${pageId}.md`), from, 'inapp-page');
                }
            }
        }
    }
}

/**
 * note の参照を全部数える（正典 — D1）。読むだけ。problems が空でなければ、その結果で何も消さない。
 */
export function collectNoteReferences(noteDir: string, opts?: CensusOptions): NoteReferenceCensus {
    return new Census(noteDir, opts);
}

/** collectFolderReferences の上限（fv-residual-refs と同じ系譜: 文書 2000・段 20。見るエントリの数も） */
export const FOLDER_CENSUS_LIMITS = { maxDepth: 20, maxDocs: 2000, maxEntries: 200000 };

/**
 * linkedfd（note に登録した普通のフォルダ）の参照を数える（spec 20261207-1323 D1 — linkedfd の移動の後始末・CV-1）。
 * 台帳は無いので、フォルダの下の md・.markdown・HTML・canvas・.out を全部参照元にする（note の数え方と同じ読み方 — 画像・添付・
 * md のリンク・生の HTML・canvas の画像・カード・知らない欄・.out の node の画像・添付・page）。隠しフォルダ・symlink・node_modules は
 * 見ない。読めない文書・上限を超える大きさは problems（呼ぶ側は何も消さない）。excludeSources = 出ていく文書。managedFiles は空
 */
export function collectFolderReferences(
    rootDir: string,
    opts?: Pick<CensusOptions, 'excludeSources' | 'extraRefs'> & Partial<typeof FOLDER_CENSUS_LIMITS>,
): NoteReferenceCensus {
    return new Census(rootDir, { excludeSources: opts?.excludeSources, extraRefs: opts?.extraRefs }, {
        kind: 'folder',
        maxDepth: opts?.maxDepth ?? FOLDER_CENSUS_LIMITS.maxDepth,
        maxDocs: opts?.maxDocs ?? FOLDER_CENSUS_LIMITS.maxDocs,
        maxEntries: opts?.maxEntries ?? FOLDER_CENSUS_LIMITS.maxEntries,
    });
}

/**
 * 渡した参照元（sources — md・HTML・canvas・.out のファイル、outNodes — .out の中の node）と参照先（refs）から、たどれるものだけを数える（spec 20261207-1323
 * CU-05 — MCP の破壊的な操作が「消した項目が持っていた物」を、操作の前に集める）。読み方は note と同じ（md の画像・添付・サブページ、
 * .out の node の画像・添付・page、canvas の画像・カード、HTML の参照先）。followInApp が false（既定）なら In-App リンク・canvas の
 * リンクカードの先は入れない（リンクの先は持ち物ではない）。note の外は数えない
 */
export function collectReferencesFrom(
    noteDir: string,
    what: { sources?: Iterable<string>; refs?: Iterable<string>; outNodes?: Iterable<{ outPath: string; node: unknown }>; followInApp?: boolean },
): NoteReferenceCensus {
    return new Census(noteDir, undefined, {
        kind: 'roots',
        sources: Array.from(what.sources ?? [], (p) => path.resolve(p)),
        refs: Array.from(what.refs ?? [], (p) => path.resolve(p)),
        outNodes: Array.from(what.outNodes ?? []),
        followInApp: !!what.followInApp,
    });
}

// ── spec 20261208-1235-canvas-as-attachment D1: md・ノードが持っているキャンバス ─────────────────────────

/** 持ち物を探す文書の大きさの上限（超えたものは読まない — 読まなかった文書は持っていない扱い = そのキャンバスはツリーに出る側） */
const OWNED_SCAN_MAX_BYTES = 32 * 1024 * 1024;
/** 持ち物を探すときに見るエントリの数・深さの上限（大きな files/ で止まらない） */
const OWNED_SCAN_MAX_ENTRIES = 200000;
const OWNED_SCAN_MAX_DEPTH = 20;
/** `]](…x.canvas)` の読み直し（正典の parser が読めない書きかけの `[[題]](…)`）— 1 行の中だけ */
const LOOSE_CANVAS_SUBPAGE_RE = /\]\]\(\s*<?([^)\n>]*?\.canvas)\s*>?(?:\s+["'][^"'\n]*["'])?\s*\)/gi;
/** .out の中のノードの欄 canvasId（壊れた JSON でも文字のまま拾う） */
const CANVAS_ID_FIELD_RE = /"canvasId"\s*:\s*"((?:[^"\\\n]|\\.){1,400})"/g;

/**
 * spec 20261208-1235 D1: note の md・.out が「持っている」キャンバス（md の `[[題]](x.canvas)`・ノードの欄 canvasId）の id
 * （note の直下の `<id>.canvas` のもの）。ツリーへの自動の登録（NotesFileManager.syncStructureWithDisk・保存の ensureCanvasRegistered）は、
 * これに入らない直下のキャンバスだけを足す（md に入れた・ノードに付けたキャンバスはツリーに出さない — md のサブページ・ノードのページと同じ）。
 * - 読むのは note の直下・_notes_md・files/ の中の md（.markdown も）と .out。使われているかは問わない（迷ったら持っている側 = ツリーに出さない。
 *   消すかどうかは census が別に数える）
 * - 壊れた .out・知らない版の .out も、文字の `"canvasId": "…"` を拾う（L-20261202-new-file-kind-sites）
 * - ふつうのリンク `[題](x.canvas)`・In-App リンク・キャンバスのリンクカード（持たない参照）は数えない（ツリーのキャンバスがほかから
 *   リンクされていても、古い版が台帳から外せばツリーへ戻る — spec 20261201-1713-canvas AC-5）
 * 読むだけ（書かない）。読めない文書は飛ばす。opts.want を渡すと、その id が全部見つかった所で読むのをやめる（開いたときのツリーの
 * 読み直し — 孤児のキャンバスが全部持ち物なら note の全部の md を読まない。比べ方は macOS・Windows では大文字小文字・NFC / NFD を畳む）
 */
export function listOwnedCanvasIds(noteDir: string, opts?: { want?: Iterable<string> }): Set<string> {
    const root = path.resolve(noteDir);
    const owned = new Set<string>();
    const fold = (x: string) => (FOLD_NAMES ? x.normalize('NFC').toLowerCase() : x);
    const want = opts?.want ? new Set(Array.from(opts.want, fold)) : null;
    const wantAny = want !== null && want.size > 0;
    const addOwned = (id: string): void => {
        owned.add(id);
        if (want) { want.delete(fold(id)); }
    };
    const allFound = (): boolean => wantAny && want !== null && want.size === 0;
    const mdDocs: string[] = [];
    const outDocs: string[] = [];
    let budget = OWNED_SCAN_MAX_ENTRIES;
    const take = (abs: string, name: string): void => {
        const lower = name.toLowerCase();
        if (lower.endsWith('.md') || lower.endsWith('.markdown')) { mdDocs.push(abs); }
        else if (lower.endsWith('.out')) { outDocs.push(abs); }
    };
    const walk = (dir: string, depth: number): void => {
        if (depth > OWNED_SCAN_MAX_DEPTH || budget <= 0) { return; }
        let ents: fs.Dirent[];
        try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
        if (depth > 0 && ents.some((e) => e.name === 'outline.note' || e.name === '.note')) { return; }   // 入れ子の note
        for (const e of ents) {
            if (--budget <= 0) { return; }
            if (e.name.startsWith('.') || e.isSymbolicLink()) { continue; }
            const abs = path.join(dir, e.name);
            if (e.isDirectory()) { if (e.name !== 'node_modules') { walk(abs, depth + 1); } continue; }
            if (e.isFile()) { take(abs, e.name); }
        }
    };
    let rootEnts: fs.Dirent[] = [];
    try { rootEnts = fs.readdirSync(root, { withFileTypes: true }); } catch { return owned; }
    for (const e of rootEnts) {
        if (e.name.startsWith('.')) { continue; }
        const abs = path.join(root, e.name);
        if (e.isFile()) { take(abs, e.name); continue; }
        if (e.isDirectory() && (e.name === 'files' || e.name === LEGACY_MD_DIR)) { walk(abs, 1); }
    }
    const readSmall = (abs: string): string | null => {
        try {
            const st = fs.statSync(abs);
            if (!st.isFile() || st.size > OWNED_SCAN_MAX_BYTES) { return null; }
            return fs.readFileSync(abs, 'utf8');
        } catch { return null; }
    };
    const addIfRootCanvas = (abs: string): void => {
        if (!/\.canvas$/i.test(abs) || path.dirname(path.resolve(abs)) !== root) { return; }
        addOwned(path.basename(abs).replace(/\.canvas$/i, ''));
    };
    for (const md of mdDocs) {
        const text = readSmall(md);
        if (text === null || text.toLowerCase().indexOf('.canvas') < 0) { continue; }
        const urls: string[] = [];
        for (const tok of mdParser.parseMarkdownLinks(text) as Array<{ kind: string; url?: string; isSubpage?: boolean }>) {
            if (tok.kind === 'link' && tok.isSubpage && typeof tok.url === 'string') { urls.push(tok.url); }
        }
        LOOSE_CANVAS_SUBPAGE_RE.lastIndex = 0;
        for (let m = LOOSE_CANVAS_SUBPAGE_RE.exec(text); m; m = LOOSE_CANVAS_SUBPAGE_RE.exec(text)) { urls.push(m[1]); }
        for (const u of urls) {
            for (const v of urlPathVariants(u)) {
                if (!/\.canvas$/i.test(v)) { continue; }
                addIfRootCanvas(path.isAbsolute(v) ? path.normalize(v) : path.resolve(path.dirname(md), v));
            }
        }
        if (allFound()) { return owned; }
    }
    for (const out of outDocs) {
        const text = readSmall(out);
        if (text === null || text.indexOf('canvasId') < 0) { continue; }
        CANVAS_ID_FIELD_RE.lastIndex = 0;
        for (let m = CANVAS_ID_FIELD_RE.exec(text); m; m = CANVAS_ID_FIELD_RE.exec(text)) {
            let id: unknown;
            try { id = JSON.parse('"' + m[1] + '"'); } catch { id = m[1]; }
            if (typeof id === 'string' && id && !/[/\\]/.test(id) && id !== '.' && id !== '..') { addOwned(id); }
        }
        if (allFound()) { return owned; }
    }
    return owned;
}

/**
 * 登録した note（folders）の本文・.out・canvas にある In-App リンク（fractal://note/…）を集める（ほかの note からのリンクを数える — RN-4）。
 * 読むのは note 直下の md / .markdown / .out / canvas、_notes_md の md、files/ の中の md / canvas / .out（隠しフォルダ・入れ子の note は見ない）。
 * 使われていない md のリンクも数える（多めに数える側）。md の中の別の note を指すパスも要るなら collectCrossNoteReferences
 */
export function collectInAppLinksFromNotes(folders: Iterable<string>, opts?: CrossNoteOptions): Array<{ url: string; fromNote: string }> {
    return collectCrossNoteReferences(folders, opts).inAppLinks;
}

/** ほかの note から集めた参照（collectCrossNoteReferences） */
export interface CrossNoteReferences {
    /** In-App リンク（fractal://note/…）。census の externalInAppLinks に渡す */
    inAppLinks: Array<{ url: string; fromNote: string }>;
    /** ほかの note の md が相対パス（`../B/images/x.png`）・絶対パス・file:// で指す、登録した別の note の中のファイル（CU-12）。census の extraRefs に渡す */
    paths: Array<{ absPath: string; fromNote: string }>;
}

export interface CrossNoteOptions {
    /**
     * 参照の先として数える note（省略 = folders の全部）。結果はこの note を指すものだけ。1 つだけなら、その note 自身は読まない
     * （自分の中の参照は、その note の census が数える — Clean Unused Files の Current Note・削除の後始末を速くする）
     */
    targets?: Iterable<string>;
}

function isStrictlyInside(dir: string, p: string): boolean {
    const rel = path.relative(dir, p);
    return !!rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

/** 同じ note のフォルダか（macOS・Windows は大文字小文字・NFC / NFD を畳む） */
function sameFolder(a: string, b: string): boolean {
    const x = path.resolve(a);
    const y = path.resolve(b);
    return x === y || (FOLD_NAMES && x.normalize('NFC').toLowerCase() === y.normalize('NFC').toLowerCase());
}

/** 1 つのファイルから拾った、ほかの note を指しうる参照（In-App リンク全部と、自分の note の外へ出るパス） */
interface CrossFileRefs { mtimeMs: number; size: number; ino: number; inApp: string[]; outward: string[] }

/**
 * ファイルごとの読み取り結果（mtime・大きさ・inode が同じなら読み直さない — spec 20261207-1323 の性能: Clean Unused Files・削除の後始末・
 * MCP の後始末がそのたびに集める。読み直すのは変わったファイルだけ。1 回目は全部読む）。outward（別の note の中を指すか）は登録した
 * note の一覧に依るので、一覧が変わったら作り直す。読めなかったファイルは入れない（次にまた読む）
 */
const crossCache: { sig: string; files: Map<string, CrossFileRefs> } = { sig: '', files: new Map() };
/** これより大きい文書は読まない（今までと同じ） */
const CROSS_FILE_MAX_BYTES = 64 * 1024 * 1024;
/** 非同期で読むときに同時に読む数 */
const CROSS_READ_CONCURRENCY = 16;

interface CrossScanPlan {
    notes: string[];
    targets: string[];
    /** 読む note（targets が 1 つなら、それを除いた登録した note） */
    sources: string[];
    /** 読む note → そのファイルの cache の key */
    keysOf: Map<string, string[]>;
    /** 読み直すファイル */
    misses: Array<{ key: string; abs: string; note: string; st: fs.Stats }>;
}

const isCrossText = (name: string) => /\.(md|markdown|out|canvas)$/i.test(name);

/** 集め始め: note の一覧・targets・読む note（targets が 1 つなら、それを除く）。一覧が変わったら cache を作り直す */
function startCrossNoteScan(folders: Iterable<string>, opts?: CrossNoteOptions): CrossScanPlan {
    const notes = Array.from(new Set(Array.from(folders, (f) => path.resolve(f))));
    const sig = notes.join('\0');
    if (crossCache.sig !== sig) { crossCache.sig = sig; crossCache.files.clear(); }
    const targets = opts?.targets ? Array.from(new Set(Array.from(opts.targets, (t) => path.resolve(t)))) : notes;
    const sources = targets.length === 1 ? notes.filter((n) => !sameFolder(n, targets[0])) : notes;
    return { notes, targets, sources, keysOf: new Map(), misses: [] };
}

/** 読む文書か（note 直下の md・.out・canvas と、files/・_notes_md の下。隠しフォルダ・入れ子の note は見ない） */
const crossRootEntry = (e: fs.Dirent): 'file' | 'dir' | null => {
    if (e.name.startsWith('.')) { return null; }
    if (e.isFile() || e.isSymbolicLink()) { return isCrossText(e.name) ? 'file' : null; }
    return e.isDirectory() && (e.name === 'files' || e.name === LEGACY_MD_DIR) ? 'dir' : null;
};
const isNestedNote = (ents: fs.Dirent[]) => ents.some((e) => e.name === 'outline.note' || e.name === '.note');

/** note の読む文書の一覧（同期） */
function listCrossFilesSync(note: string): string[] {
    const out: string[] = [];
    const walk = (dir: string, depth: number) => {
        if (depth > 32) { return; }
        let ents: fs.Dirent[];
        try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
        if (isNestedNote(ents)) { return; }
        for (const e of ents) {
            if (e.name.startsWith('.')) { continue; }
            const abs = path.join(dir, e.name);
            if (e.isDirectory()) { walk(abs, depth + 1); } else if (e.isFile() && isCrossText(e.name)) { out.push(abs); }
        }
    };
    let ents: fs.Dirent[] = [];
    try { ents = fs.readdirSync(note, { withFileTypes: true }); } catch { ents = []; }
    for (const e of ents) {
        const k = crossRootEntry(e);
        if (k === 'file') { out.push(path.join(note, e.name)); } else if (k === 'dir') { walk(path.join(note, e.name), 1); }
    }
    return out;
}

/** note の読む文書の一覧（非同期 — 大きな note でも拡張機能のホストを止めない） */
async function listCrossFilesAsync(note: string): Promise<string[]> {
    const out: string[] = [];
    const walk = async (dir: string, depth: number): Promise<void> => {
        if (depth > 32) { return; }
        let ents: fs.Dirent[];
        try { ents = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
        if (isNestedNote(ents)) { return; }
        for (const e of ents) {
            if (e.name.startsWith('.')) { continue; }
            const abs = path.join(dir, e.name);
            if (e.isDirectory()) { await walk(abs, depth + 1); } else if (e.isFile() && isCrossText(e.name)) { out.push(abs); }
        }
    };
    let ents: fs.Dirent[] = [];
    try { ents = await fs.promises.readdir(note, { withFileTypes: true }); } catch { ents = []; }
    for (const e of ents) {
        const k = crossRootEntry(e);
        if (k === 'file') { out.push(path.join(note, e.name)); } else if (k === 'dir') { await walk(path.join(note, e.name), 1); }
    }
    return out;
}

/** 1 つの文書の stat から: cache が使えるか・読み直すか */
function considerCrossFile(plan: CrossScanPlan, note: string, abs: string, st: fs.Stats | null, keys: string[], seen: Set<string>): void {
    if (!st || !st.isFile()) { return; }
    const key = note + '\0' + abs;
    keys.push(key);
    seen.add(key);
    const hit = crossCache.files.get(key);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size && hit.ino === st.ino) { return; }
    if (st.size > CROSS_FILE_MAX_BYTES) { crossCache.files.set(key, { mtimeMs: st.mtimeMs, size: st.size, ino: st.ino, inApp: [], outward: [] }); return; }
    plan.misses.push({ key, abs, note, st });
}

/** 読んだ note のうち、もう無いファイルの分を捨てる（cache を大きくし続けない） */
function pruneCrossCache(plan: CrossScanPlan, seen: Set<string>): void {
    const walked = new Set(plan.sources);
    for (const key of Array.from(crossCache.files.keys())) {
        if (!seen.has(key) && walked.has(key.slice(0, key.indexOf('\0')))) { crossCache.files.delete(key); }
    }
}

/** 読む文書の一覧と stat（同期 — 中を読むのは後） */
function planCrossNoteScan(folders: Iterable<string>, opts?: CrossNoteOptions): CrossScanPlan {
    const plan = startCrossNoteScan(folders, opts);
    const seen = new Set<string>();
    for (const note of plan.sources) {
        const keys: string[] = [];
        for (const abs of listCrossFilesSync(note)) {
            let st: fs.Stats | null = null;
            try { st = fs.statSync(abs); } catch { st = null; }
            considerCrossFile(plan, note, abs, st, keys, seen);
        }
        plan.keysOf.set(note, keys);
    }
    pruneCrossCache(plan, seen);
    return plan;
}

/** 同じ（非同期。stat は同時に CROSS_READ_CONCURRENCY 本まで） */
async function planCrossNoteScanAsync(folders: Iterable<string>, opts?: CrossNoteOptions): Promise<CrossScanPlan> {
    const plan = startCrossNoteScan(folders, opts);
    const seen = new Set<string>();
    for (const note of plan.sources) {
        const keys: string[] = [];
        const list = await listCrossFilesAsync(note);
        const stats: Array<fs.Stats | null> = new Array(list.length).fill(null);
        let next = 0;
        const worker = async () => {
            while (next < list.length) {
                const i = next++;
                try { stats[i] = await fs.promises.stat(list[i]); } catch { stats[i] = null; }
            }
        };
        await Promise.all(Array.from({ length: Math.min(CROSS_READ_CONCURRENCY, list.length) }, worker));
        list.forEach((abs, i) => considerCrossFile(plan, note, abs, stats[i], keys, seen));
        plan.keysOf.set(note, keys);
    }
    pruneCrossCache(plan, seen);
    return plan;
}

/** 1 つの文書から: In-App リンク（全部）と、md の中の自分の note の外を指す、登録した別の note の中のパス（RN-4 / CU-12） */
function extractCrossRefs(text: string, abs: string, note: string, notes: string[]): { inApp: string[]; outward: string[] } {
    const inApp = new Set<string>();
    const outward = new Set<string>();
    if (text.indexOf('fractal://note/') >= 0) {
        FRACTAL_URL_RE.lastIndex = 0;
        for (let m = FRACTAL_URL_RE.exec(text); m; m = FRACTAL_URL_RE.exec(text)) { inApp.add(m[0]); }
    }
    // JSON の中の In-App リンクは / が \/ のこともある
    if (text.indexOf('fractal:\\/\\/') >= 0) {
        for (const s of looseJsonStrings(text)) {
            FRACTAL_URL_RE.lastIndex = 0;
            for (let m = FRACTAL_URL_RE.exec(s); m; m = FRACTAL_URL_RE.exec(s)) { inApp.add(m[0]); }
        }
    }
    // md のリンク（括弧の対を数える正典の parser — `[Sub](fractal://note/N/md/sub%20(1))`）の In-App リンクも
    const isMd = /\.(md|markdown)$/i.test(abs);
    if (isMd && inApp.size > 0) { for (const u of extractMdReferenceUrls(text).inApp) { inApp.add(u); } }
    // md の中の、別の note を指すパス（note の外へ出る形 — ../<別の note の名前>・絶対パス・file:// — があるときだけ読む）
    if (isMd && notes.length > 1) {
        const others = notes.filter((n) => n !== note);
        const climbs = (text.indexOf('../') >= 0 || text.indexOf('..\\') >= 0)
            && others.some((n) => { const nm = path.basename(n); return text.indexOf(nm) >= 0 || text.indexOf(encodeURIComponent(nm)) >= 0; });
        if (climbs || text.indexOf('file://') >= 0 || others.some((n) => text.indexOf(n.split(path.sep).join('/')) >= 0 || text.indexOf(n) >= 0)) {
            const dir = path.dirname(abs);
            for (const r of extractMdReferenceUrls(text).refs) {
                for (const v of urlPathVariants(r.url)) {
                    const target = path.isAbsolute(v) ? path.normalize(v) : path.resolve(dir, v);
                    if (isStrictlyInside(note, target)) { continue; }
                    if (others.some((n) => isStrictlyInside(n, target))) { outward.add(target); }
                }
            }
        }
    }
    return { inApp: Array.from(inApp), outward: Array.from(outward) };
}

function storeCrossRefs(plan: CrossScanPlan, m: CrossScanPlan['misses'][number], text: string): void {
    crossCache.files.set(m.key, { mtimeMs: m.st.mtimeMs, size: m.st.size, ino: m.st.ino, ...extractCrossRefs(text, m.abs, m.note, plan.notes) });
}

/** In-App リンクの note の名前（fractal://note/<名前>/…）が targets のどれかか（census の sameNoteName が正しく比べる — ここは絞るだけ） */
function linkMayPointTo(url: string, targetNames: Set<string>): boolean {
    const m = /^fractal:\/\/note\/([^/?#]+)/i.exec(url);
    if (!m) { return false; }
    const fold = (x: string) => (FOLD_NAMES ? x.normalize('NFC').toLowerCase() : x);
    if (targetNames.has(fold(m[1]))) { return true; }
    const d = safeDecodeComponent(m[1]);
    return d !== null && targetNames.has(fold(d));
}

function assembleCrossNoteRefs(plan: CrossScanPlan): CrossNoteReferences {
    const fold = (x: string) => (FOLD_NAMES ? x.normalize('NFC').toLowerCase() : x);
    const targetNames = new Set(plan.targets.map((t) => fold(path.basename(t))));
    const inAppLinks: CrossNoteReferences['inAppLinks'] = [];
    const paths: CrossNoteReferences['paths'] = [];
    const seen = new Set<string>();
    for (const note of plan.sources) {
        for (const key of plan.keysOf.get(note) ?? []) {
            const e = crossCache.files.get(key);
            if (!e) { continue; }
            for (const url of e.inApp) {
                if (!linkMayPointTo(url, targetNames)) { continue; }
                const k = 'l\0' + note + '\0' + url;
                if (!seen.has(k)) { seen.add(k); inAppLinks.push({ url, fromNote: note }); }
            }
            for (const t of e.outward) {
                if (!plan.targets.some((tg) => !sameFolder(tg, note) && isStrictlyInside(tg, t))) { continue; }
                const k = 'p\0' + note + '\0' + t;
                if (!seen.has(k)) { seen.add(k); paths.push({ absPath: t, fromNote: note }); }
            }
        }
    }
    return { inAppLinks, paths };
}

/**
 * 登録した note（folders）どうしの参照を集める: In-App リンクと、md の中の別の note を指すパス（RN-4 / CU-12）。
 * 読むのは collectInAppLinksFromNotes と同じ範囲。使われていない md の参照も数える（多めに数える側）。読めないファイルは飛ばす
 * （ほかの note の文書 — 読めなくても、この note を数えきれない扱いにはしない）。変わっていないファイルは読み直さない（crossCache）
 */
export function collectCrossNoteReferences(folders: Iterable<string>, opts?: CrossNoteOptions): CrossNoteReferences {
    const plan = planCrossNoteScan(folders, opts);
    for (const m of plan.misses) {
        let text: string | null = null;
        try { text = fs.readFileSync(m.abs, 'utf8'); } catch { text = null; }
        if (text !== null) { storeCrossRefs(plan, m, text); }
    }
    return assembleCrossNoteRefs(plan);
}

/** collectCrossNoteReferences と同じ。変わったファイルを非同期で読む（拡張機能のホストを読み終えるまで止めない — 1 回目は全部読む） */
export async function collectCrossNoteReferencesAsync(folders: Iterable<string>, opts?: CrossNoteOptions): Promise<CrossNoteReferences> {
    const plan = await planCrossNoteScanAsync(folders, opts);
    let next = 0;
    const worker = async () => {
        while (next < plan.misses.length) {
            const m = plan.misses[next++];
            let text: string | null = null;
            try { text = await fs.promises.readFile(m.abs, 'utf8'); } catch { text = null; }
            if (text !== null) { storeCrossRefs(plan, m, text); }
        }
    };
    await Promise.all(Array.from({ length: Math.min(CROSS_READ_CONCURRENCY, plan.misses.length) }, worker));
    return assembleCrossNoteRefs(plan);
}

// ── 登録した note の一覧（削除の経路・MCP が、ほかの note からの参照を Clean Unused Files と同じに数える — D1 / D3 / D7） ──

/** 登録した note の一覧を返す口（拡張機能・Electron = notesFolderProvider の全一覧、MCP = fractal_list_folders と同じ登録簿） */
export type RegisteredNotesProvider = () => string[] | Promise<string[]>;
let registeredNotesProvider: RegisteredNotesProvider | null = null;
/** MCP の dryRun（Notes フォルダの写しの上で動かす）: 写しのパス ↔ 本物のパス */
let crossNotePathView: { toReal(p: string): string; toWork(p: string): string } | null = null;

/** 登録した note の一覧の口を置く（起動時に 1 回。null = 外す）。前の口を返す */
export function setRegisteredNotesProvider(fn: RegisteredNotesProvider | null): RegisteredNotesProvider | null {
    const prev = registeredNotesProvider;
    registeredNotesProvider = fn;
    return prev;
}
export function getRegisteredNotesProvider(): RegisteredNotesProvider | null {
    return registeredNotesProvider;
}
/** 写しの上で動かす間だけ（MCP の dryRun — 1 本ずつ）: 渡す note は写しのパス、登録簿・ほかの note は本物。前の値を返す */
export function setCrossNotePathView(view: { toReal(p: string): string; toWork(p: string): string } | null): typeof crossNotePathView {
    const prev = crossNotePathView;
    crossNotePathView = view;
    return prev;
}

/**
 * 削除・移動の後始末（notes-asset-mover.cleanupSources）と MCP の後始末・doctor が census に足す、ほかの登録した note からの参照
 * （Clean Unused Files と同じ数え方 — D1 / D3。RN-4 / CU-12）。口が無い（登録簿を知らない — unit テスト等）・この note が登録した note で
 * なければ空（In-App リンクは登録した note の名前で開く）。登録簿を読めなければ throw（呼ぶ側は数えきれない扱い — D4）
 */
export async function crossNoteCensusOptions(noteDir: string): Promise<Pick<CensusOptions, 'externalInAppLinks' | 'extraRefs'>> {
    const provider = registeredNotesProvider;
    if (!provider) { return {}; }
    const view = crossNotePathView;
    const work = path.resolve(noteDir);
    const real = view ? path.resolve(view.toReal(work)) : work;
    const folders = Array.from(await provider(), (f) => path.resolve(f));
    if (!folders.some((f) => sameFolder(f, real))) { return {}; }
    const cross = await collectCrossNoteReferencesAsync(folders, { targets: [real] });
    const toWork = (p: string) => (view ? view.toWork(p) : p);
    return {
        externalInAppLinks: cross.inAppLinks.map((l) => ({ url: l.url, fromNote: toWork(l.fromNote) })),
        extraRefs: cross.paths.map((p) => ({ absPath: toWork(p.absPath), from: `${path.basename(p.fromNote)} (other note)` })),
    };
}
