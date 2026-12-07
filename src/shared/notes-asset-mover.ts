/**
 * notes-asset-mover — cross-note move の「移動元アセット削除」を安全に行うヘルパ。
 *
 * sprint 20260707-124018-notes-flat-storage (reviewer iter1 TASK-09/10):
 *   共有フラットレイアウト（images/・files/ を Note 内の全 item で共有）では、
 *   ある item を別 Note へ移動して「移動元の共有アセットを削除」する際、
 *   残留 item がそのアセットをまだ参照していると削除でデータロスになる。
 *
 * このモジュールは:
 *   1. 削除前に「src Note の残留 item（他 .out の node.images/filePath + 他 .md 本文）が
 *      同じアセットを参照していないか」を走査し、参照ありなら削除をスキップする。
 *      spec 20261119-1746-html-asset-import D5: files/ の HTML（とそれがリンクする HTML・CSS）の参照も数える。
 *   2. アセット参照判定を basename の部分文字列一致でなく、md リンク/相対パスの
 *      完全一致で行う（`a.png` が `banana.png` に誤マッチしない）。
 *
 * DOD-24（src/ の即時 delete API 禁止）の allowlist に paste-asset-handler.ts と同じ
 * 「move semantics」理由で加える（このファイルは move の src cleanup 専用）。削除は
 * cross-note move の一部であり、コピー検証済みの元ファイルを消す move セマンティクス。
 */
import * as fs from 'fs';
import * as path from 'path';
import { extractAllAssetRefs, normalizeMdLinkKeys } from './paste-asset-handler';
import { collectHtmlRefsUnion, listAllFilesSync } from './cleanup-core';
import { isHtmlFileName } from './html-asset-transfer';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const mdLinkParser = require('./markdown-link-parser');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const canvasModel = require('./canvas-model');

const IMG_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.bmp', '.ico']);

/**
 * spec 20261119-1746 data-safety F3c: macOS・Windows の既定のファイルシステムは名前の大文字小文字（macOS は Unicode の正規化も）を
 * 区別しない。`Images/Logo.png` と書いた md・HTML も images/logo.png を使っている。残っている参照はたたんだ名前でも数え、
 * たたんだ名前で比べる（多めに残す = 消しすぎない側）。
 */
const FOLD_NAMES = process.platform === 'darwin' || process.platform === 'win32';
function foldName(name: string): string {
    return name.normalize('NFC').toLowerCase();
}

/** collectSurvivingAssetRefs の結果に basename があるか（macOS・Windows はたたんだ名前で比べる） */
export function hasSurvivingRef(surviving: Set<string>, basename: string): boolean {
    return surviving.has(basename) || (FOLD_NAMES && surviving.has(foldName(basename)));
}

/** md 本文 or .out の参照文字列からアセット basename の集合を抽出（相対パスの最終要素）。 */
function refBasenames(refs: string[]): Set<string> {
    const set = new Set<string>();
    for (const r of refs) {
        if (typeof r !== 'string' || !r) { continue; }
        // URL / 絶対 / データURI はスキップ
        if (/^(https?:|data:|file:)/i.test(r) || r.startsWith('/')) { continue; }
        set.add(path.posix.basename(r.replace(/\\/g, '/')));
    }
    return set;
}

/**
 * md 本文から画像/添付リンクの URL を抽出（![alt](url) と [text](url) の両方）。
 * spec 20261119-1746 data-safety F3c: 正典 parseMarkdownLinks で拾う（`<images/my pic.png>`・空白入りの URL・title も扱える。
 * 旧 regex `[^)\s]+` は空白で切れて `<images/my` を数え、使用中の画像を消していた）。URL は normalizeMdLinkKeys で
 * `<>`・title・`?#` を外し、生の形と decode した形の両方を返す（`my%20pic.png` は `my pic.png` も使っている）。
 */
function extractMdLinkUrls(body: string): string[] {
    const urls: string[] = [];
    for (const tok of mdLinkParser.parseMarkdownLinks(body) as Array<{ url?: string }>) {
        for (const k of normalizeMdLinkKeys(tok.url || '')) { if (k) { urls.push(k); } }
    }
    return urls;
}

export interface SurvivingRefOpts {
    /**
     * spec 20261119-1746-html-asset-import D5: 出ていく HTML（files/ の絶対パス）。この HTML は起点にしない（その参照も、その HTML
     * 自身の名前も「残っている参照」に数えない）。それ以外の files/ の HTML は残る HTML として、その名前と参照する画像・ファイルを
     * 残っている参照に数える。出ていく HTML でも、残る HTML がリンクしていれば、その HTML と参照先はリンク先として数える（消さない）。
     */
    excludeHtmlFiles?: Set<string>;
}

/**
 * spec 20261119-1746-html-asset-import D5（paths.md R2）: note の files/（と {id}/files/・_notes_md/files/ — cleanup-core の
 * listAllFilesSync と同じ範囲）の HTML（= 残る HTML）の名前と、それがたどる画像・ファイル（リンク先の HTML・CSS とその参照先も）の
 * basename を refs に足す。使われている HTML かは問わない（安全側 = 消さない）。たどるのは正典（collectHtmlRefsUnion →
 * collectHtmlAssetClosure）で、URL の文字参照・percent-encode・文字コードを戻した実体の名前で数える（`my%20pic.png` は `my pic.png`）。
 * 上限なし: 上限で切ると残っている参照を落として消す側に倒れる。note の中に閉じるので note のファイル数で頭打ち。
 */
function addHtmlRefBasenames(mainFolderPath: string, exclude: Set<string> | undefined, refs: Set<string>): void {
    const exLex = new Set<string>();
    const exReal = new Set<string>();
    for (const p of exclude ?? []) {
        exLex.add(path.resolve(p));
        try { exReal.add(fs.realpathSync(p)); } catch { /* 無い HTML は一覧にも出ない */ }
    }
    let listed: string[] = [];
    try { listed = listAllFilesSync(mainFolderPath); } catch { return; }
    const roots = listed.filter((p) => {
        if (!isHtmlFileName(p) || exLex.has(path.resolve(p))) { return false; }
        try { return !exReal.has(fs.realpathSync(p)); } catch { return false; }
    });
    if (roots.length === 0) { return; }
    const { paths } = collectHtmlRefsUnion(roots, mainFolderPath, { maxFiles: Infinity, maxDepth: Infinity });
    for (const p of paths) { refs.add(path.basename(p)); }
}

/**
 * src Note フォルダ内で、moving item（除外 id）を除いた残留 item が参照するアセット basename の集合を返す。
 * - 各 .out の node.images / node.filePath
 * - 各 .canvas の画像の src（spec 20261201-1713-canvas D5）とファイルのカードの src（spec 20261207-0011-canvas-round2 D10）
 * - 各 .md（Note 直下 + legacy _notes_md/）の本文リンク（正典 parseMarkdownLinks。生の URL と decode した URL の両方 — spec 20261119-1746）
 * - spec 20261119-1746-html-asset-import D5: files/ の HTML（opts.excludeHtmlFiles を除く）の名前と、それがたどる画像・ファイル
 * - macOS・Windows は上の全部のたたんだ名前（小文字・NFC）も。照合は hasSurvivingRef で
 */
export function collectSurvivingAssetRefs(mainFolderPath: string, excludeIds: Set<string>, opts?: SurvivingRefOpts): Set<string> {
    const refs = new Set<string>();
    const addAll = (s: Set<string>) => { for (const x of s) { refs.add(x); } };

    let entries: string[] = [];
    try { entries = fs.readdirSync(mainFolderPath); } catch { return refs; }

    for (const entry of entries) {
        const full = path.join(mainFolderPath, entry);
        let stat: fs.Stats;
        try { stat = fs.statSync(full); } catch { continue; }

        if (stat.isFile() && entry.endsWith('.out')) {
            const id = entry.replace(/\.out$/, '');
            if (excludeIds.has(id)) { continue; }
            try {
                const data = JSON.parse(fs.readFileSync(full, 'utf8'));
                const nodes = (data.nodes || {}) as Record<string, { images?: unknown; filePath?: unknown }>;
                for (const n of Object.values(nodes)) {
                    if (Array.isArray(n.images)) { addAll(refBasenames(n.images as string[])); }
                    if (typeof n.filePath === 'string') { addAll(refBasenames([n.filePath])); }
                }
            } catch { /* parse error は無視 */ }
        } else if (stat.isFile() && entry.endsWith('.md')) {
            const id = entry.replace(/\.md$/, '');
            if (excludeIds.has(id)) { continue; }
            try {
                addAll(refBasenames(extractMdLinkUrls(fs.readFileSync(full, 'utf8'))));
            } catch { /* 無視 */ }
        } else if (stat.isFile() && entry.endsWith('.canvas')) {
            // spec 20261201-1713-canvas D5: canvas の画像（item.src）も残っている参照に数える（ほかの item を動かしても消さない）
            const id = entry.replace(/\.canvas$/, '');
            if (excludeIds.has(id)) { continue; }
            try {
                const text = fs.readFileSync(full, 'utf8');
                const parsed = canvasModel.parseCanvas(text);
                if (parsed.canvas) { addAll(refBasenames(canvasModel.listImageSrcs(parsed.canvas))); }
                // spec 20261207-0011-canvas-round2 D10: ファイルのカードの実体（files/）も（`..` を含む src は数えない — isSafeFileSrc）
                if (parsed.canvas) { addAll(refBasenames((canvasModel.listFileSrcs(parsed.canvas) as string[]).filter((s) => canvasModel.isSafeFileSrc(s)))); }
                // round2 D2: 書ける canvas の、この版が知らない種類の item・欄が指す src も（"src" を全部 — 多めに残す側）
                if (parsed.ok && !parsed.readOnly && parsed.canvas) { addAll(refBasenames(canvasModel.listUnknownSrcsLoose(parsed.canvas))); }
                // 壊れた JSON・未知の version（D6 / D9 — 開けない・書き換えない canvas）も使っている画像を数える
                //（中身の "src" を全部拾う = 多めに残す側。数えないと、直したときには画像が消えている）
                if (!parsed.ok || parsed.readOnly) { addAll(refBasenames(canvasModel.listImageSrcsLoose(text))); }
            } catch { /* 無視 */ }
        } else if (stat.isDirectory() && entry === '_notes_md') {
            // legacy notes-md も走査（新旧混在時の残留参照）
            let mds: string[] = [];
            try { mds = fs.readdirSync(full); } catch { /* 無視 */ }
            for (const f of mds) {
                if (!f.endsWith('.md')) { continue; }
                const id = f.replace(/\.md$/, '');
                if (excludeIds.has(id)) { continue; }
                try { addAll(refBasenames(extractMdLinkUrls(fs.readFileSync(path.join(full, f), 'utf8')))); } catch { /* 無視 */ }
            }
        }
    }
    addHtmlRefBasenames(mainFolderPath, opts?.excludeHtmlFiles, refs);
    // spec 20261119-1746 data-safety F3c: macOS・Windows はたたんだ名前も（比べるのは hasSurvivingRef）
    if (FOLD_NAMES) { for (const r of Array.from(refs)) { refs.add(foldName(r)); } }
    return refs;
}

/**
 * move-other-note-recursive-md: src Note フォルダ内で、moving item（excludeIds）を除いた
 * 残留 item が参照する **md-to-md リンク先の絶対パス集合** を返す。
 *
 * collectSurvivingAssetRefs（images/files の basename 版）と役割は同じだが、md-link は
 * 参照元 md の dir 基準で resolve した **絶対パス**で判定する（basename でない）ため別実装。
 * closure md の move/copy 判定に使う: 返り値に当該 md の絶対パスが含まれる = まだ他が参照中 → copy。
 */
export function collectSurvivingMdLinkRefs(mainFolderPath: string, excludeIds: Set<string>): Set<string> {
    const refs = new Set<string>();
    // md 本文から md-link（.md/.markdown）の解決先絶対パスを、その md の dir 基準で集める
    const addMdLinksFrom = (mdAbs: string) => {
        let body = '';
        try { body = fs.readFileSync(mdAbs, 'utf8'); } catch { return; }
        const dir = path.dirname(mdAbs);
        for (const ref of extractAllAssetRefs(body).mdLinks) {
            const abs = path.isAbsolute(ref) ? path.resolve(ref) : path.resolve(dir, ref);
            refs.add(abs);
        }
    };

    let entries: string[] = [];
    try { entries = fs.readdirSync(mainFolderPath); } catch { return refs; }

    for (const entry of entries) {
        const full = path.join(mainFolderPath, entry);
        let stat: fs.Stats;
        try { stat = fs.statSync(full); } catch { continue; }

        if (stat.isFile() && entry.endsWith('.out')) {
            const id = entry.replace(/\.out$/, '');
            if (excludeIds.has(id)) { continue; }
            // .out の page md 本文からも md-link を辿る
            try {
                const data = JSON.parse(fs.readFileSync(full, 'utf8'));
                const nodes = (data.nodes || {}) as Record<string, { isPage?: boolean; pageId?: string }>;
                for (const n of Object.values(nodes)) {
                    if (n && n.isPage && n.pageId) {
                        addMdLinksFrom(path.join(mainFolderPath, `${n.pageId}.md`));
                    }
                }
            } catch { /* 無視 */ }
        } else if (stat.isFile() && entry.endsWith('.md')) {
            const id = entry.replace(/\.md$/, '');
            if (excludeIds.has(id)) { continue; }
            addMdLinksFrom(full);
        } else if (stat.isDirectory() && entry === '_notes_md') {
            let mds: string[] = [];
            try { mds = fs.readdirSync(full); } catch { /* 無視 */ }
            for (const f of mds) {
                if (!f.endsWith('.md')) { continue; }
                const id = f.replace(/\.md$/, '');
                if (excludeIds.has(id)) { continue; }
                addMdLinksFrom(path.join(full, f));
            }
        }
    }
    return refs;
}

/**
 * cross-note move の src cleanup: 収集した削除候補のうち、残留 item がまだ参照する
 * 共有アセット（images/・files/ 配下）は削除をスキップする。それ以外（page md 本体・
 * per-id フォルダ・非参照アセット）は削除する。
 *
 * @param mainFolderPath 移動元 Note フォルダ
 * @param movedIds       移動した item の id（残留参照走査の除外対象。移動元/移動後 id 両方入れる）
 * @param deleteCandidates 削除候補 {absPath, recursive, isSharedAsset}
 * @returns 実際に削除したパスのリスト
 */
export function cleanupMovedAssets(
    mainFolderPath: string,
    movedIds: Set<string>,
    deleteCandidates: { absPath: string; recursive: boolean; isSharedAsset: boolean }[],
    opts?: SurvivingRefOpts
): string[] {
    const surviving = collectSurvivingAssetRefs(mainFolderPath, movedIds, opts);
    const deleted: string[] = [];
    for (const c of deleteCandidates) {
        if (!fs.existsSync(c.absPath)) { continue; }
        if (c.isSharedAsset) {
            const base = path.basename(c.absPath);
            if (hasSurvivingRef(surviving, base)) {
                // 残留 item がまだ参照 → 削除しない（データロス防止）
                continue;
            }
        }
        // move semantics の即時削除（DOD-24 allowlist 対象。コピー検証済みの元を消す）
        fs.rmSync(c.absPath, { recursive: c.recursive, force: true });
        deleted.push(c.absPath);
    }
    return deleted;
}

export const __testHelpers = { refBasenames, extractMdLinkUrls, IMG_EXTS };
