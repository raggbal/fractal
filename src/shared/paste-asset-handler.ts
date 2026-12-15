/**
 * paste-asset-handler — page/images/files の copy/move 時のファイル操作を一元化
 *
 * - copyPageAssets: 新 filename で画像を実体コピー + .md 本文の参照を rewrite + .md 本体を保存
 * - movePageAssets: 画像と .md を src → dest にコピー (同一 dir なら no-op、元ファイルは削除しない — cleanup が管理)
 * - copyImageAssets / moveImageAssets: 非 isPage ノードの images[] 用 (move も元を削除しない)
 * - copyFileAsset / moveFileAsset: filePath 付きノードのファイル用 (original name 保持、move も元を削除しない)
 *
 * すべて同期的なファイル操作。失敗時は個別にスキップ (try/catch)。
 */

import * as fs from 'fs';
import * as path from 'path';
import { extractMarkdownImagePaths } from './markdown-image-utils';
import { buildUniqueDrawioName } from './drawioTemplate';
import {
    HtmlSourceOutsideRootsError, isHtmlFileName, htmlDestForNote, htmlDestAdjacent, transferHtmlWithAssets, isRealPathUnderRoots,
} from './html-asset-transfer';
import type { HtmlDest, HtmlTransferResult } from './html-asset-transfer';
import { digestBuffer } from './moved-copy-check';
import type { BodyDigest } from './moved-copy-check';
// spec 20261208-1235-canvas-as-attachment: md・ノードのキャンバスの正典（md の `[[題]](x.canvas)` の読み・解決・写し）
import {
    extractCanvasLinks, resolveCanvasLinkFromMd, copyCanvasAsAttachment, relCanvasUrl, normalizeLinkUrl, canvasIdInNoteRoot,
    canvasNoteDirForMd, nodeCanvasIdOf, readCanvasTitle, carryNodeCanvas,
} from './canvas-attachment';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const parser = require('./markdown-link-parser');

export interface PasteAssetResult {
    newNodeImages: string[];
}

function ensureDir(dir: string): void {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

/** decodeURIComponent（壊れた %xx はそのまま） */
function decodeURIComponentSafe(s: string): string {
    try { return decodeURIComponent(s); } catch { return s; }
}

// ────────────────────────────────────────────────────────────────────────────
// spec 20261119-1746-html-asset-import: file 実体のコピーで HTML を参照先ごと運ぶ（paths.md の C1〜C7 / E1）
// ────────────────────────────────────────────────────────────────────────────

/**
 * 運んだ HTML 1 つ分の結果（name = 元の HTML の名前）。opt-in の out-param / 返り値で呼ぶ側へ返す。
 * 呼ぶ側は 1 回の操作ぶん集めてから notifyHtmlAssetResults に 1 回だけ渡す（vscode はここでは触らない）。
 */
export interface HtmlAssetOutcome {
    name: string;
    result: HtmlTransferResult;
}

/**
 * containment の root から空・重複を落とす。空文字は realpath で cwd になり「全部許す」になるため必ず落とす
 * （md の選択範囲の Export folder は srcOutDir = '' で呼ぶ）。
 */
function htmlRoots(roots: Array<string | null | undefined>): string[] {
    return Array.from(new Set(roots.filter((r): r is string => typeof r === 'string' && r.trim() !== '')));
}

/**
 * md の 📎 が HTML のとき（C2 / C3 / C4）: 参照先ごと md と同じ座標へ運ぶ
 * （HTML = destFileDir、画像 = destImageDir、ほか = destFileDir）。HTML の本文は非信頼入力なので
 * containment は sourceRoots（呼ぶ側の restrictSourceRoots か元 note の座標）で必ず掛ける — L-20260820-g09。
 * report: 参照先はエンジンが記録し、HTML 本体はここで copied / copyFailed に記録する。
 * @returns 運んだ HTML の絶対パス / null = HTML 本体を運べなかった（リンクは元のまま）
 */
function transferMdAttachedHtml(
    srcAbs: string,
    destImageDir: string,
    destFileDir: string,
    sourceRoots: Array<string | null | undefined>,
    report?: MdPasteAssetReport,
    htmlResults?: HtmlAssetOutcome[],
    // spec 20261119-1746: 同じ linkedfd の中で動かす・複製するときは 'embedded'（<a href> の先は運ばず元を指す）
    followLinks?: 'all' | 'embedded',
): string | null {
    const roots = htmlRoots(sourceRoots);
    try {
        // 📎 の中かどうかは呼ぶ側が文字列で見ている。symlink で外の HTML を指していたら運ばない（実体で判定 — L-20260820-g09）
        const r = transferHtmlWithAssets(srcAbs, htmlDestForNote(destImageDir, destFileDir), {
            sourceRoots: roots, report, requireSourceUnderRoots: roots.length > 0, followLinks,
        });
        report?.copied.push(srcAbs);
        htmlResults?.push({ name: path.basename(srcAbs), result: r });
        return r.destHtmlPath;
    } catch (e) {
        if (e instanceof HtmlSourceOutsideRootsError) { report?.skipped.push(srcAbs); return null; }
        report?.copyFailed.push(srcAbs);
        return null;
    }
}

/**
 * md の 1 枚取り込み（D3）で、元のフォルダの外を指して運ばなかった参照を HTML と同じ通知の形にする（D2「件数を知らせる」）。
 * report.skipped のうち実在するもの = 外を指した参照（無いものは数えない）。0 件なら null。
 * reported（任意）: 同じ取り込みで 📎 の HTML が自分の outcome に出した外の参照（report.skipped にも入る）は引く
 * （同じパスを md と HTML の 2 回数えない — spec 20261119-1746）。
 */
export function mdOutsideOutcome(
    name: string,
    report: MdPasteAssetReport,
    reported?: Array<{ result: { outside: string[] } } | null | undefined>,
): HtmlAssetOutcome | null {
    const already = new Set<string>();
    for (const o of reported || []) { for (const p of o?.result?.outside || []) { already.add(path.resolve(p)); } }
    const outside = Array.from(new Set(report.skipped.filter((p) => {
        if (already.has(path.resolve(p))) { return false; }
        try { return fs.existsSync(p); } catch { return false; }
    })));
    if (outside.length === 0) { return null; }
    return { name, result: { destHtmlPath: '', newName: name, copied: [], failed: [], outside, missing: [], truncated: false } };
}

function resolveSourceImage(ref: string, srcOutDir: string, srcPagesDir: string): string | null {
    const candA = path.isAbsolute(ref) ? ref : path.resolve(srcOutDir, ref);
    if (fs.existsSync(candA)) return candA;
    const candB = path.resolve(srcPagesDir, ref);
    if (fs.existsSync(candB)) return candB;
    return null;
}

// ────────────────────────────────────────────────────────────────────────────
// paste-image-1to1-ownership (2026-07-09): 貼り付け画像の 1:1 所有権保証ファクトリ
// ────────────────────────────────────────────────────────────────────────────

/**
 * 1 paste 呼び出しにつき 1 インスタンス。destImagesDir に対する unique 名採番 + 同一 src dedup。
 *
 * 返す closure `(srcAbs, desiredName) => destAbs`:
 * - `srcAbsToDest.has(srcAbs)` → 既存の dest を返す（同一物理ソース = 1 コピー共有、1:1 OK）。
 * - それ以外 → existence + used-set の連番退避（`name-1.ext`, `name-2.ext`…）で必ず別名を割当て、
 *   物理コピー（`srcAbs===destAbs` の自己コピーのみ skip）してから srcAbsToDest に記録、destAbs を返す。
 *
 * ★basename 衝突 skip は廃止: 別 src（src 絶対が違う）は必ず別名 → 物理コピーされる（データロス防止）。
 * 手本 = handlePageAssets のインライン `usedImgNames`/`srcAbsToDestImg`/`uniqueImgName` と同一ロジック。
 */
function makeUniqueImageCopier(destImagesDir: string): (srcAbs: string, desiredName: string) => string {
    const used = new Set<string>();                 // 既に割当済みの dest ファイル名
    const srcAbsToDest = new Map<string, string>(); // src 絶対 → dest 絶対（同一物理ソースの再コピー防止）
    const uniqueName = (desired: string): string => {
        if (!used.has(desired) && !fs.existsSync(path.join(destImagesDir, desired))) {
            used.add(desired);
            return desired;
        }
        const ext = path.extname(desired);
        const stem = desired.slice(0, desired.length - ext.length);
        let n = 1;
        let cand = `${stem}-${n}${ext}`;
        while (used.has(cand) || fs.existsSync(path.join(destImagesDir, cand))) {
            n++;
            cand = `${stem}-${n}${ext}`;
        }
        used.add(cand);
        return cand;
    };
    return (srcAbs: string, desiredName: string): string => {
        const key = path.resolve(srcAbs);
        const hit = srcAbsToDest.get(key);
        if (hit) return hit; // 同一物理ソース → 既存コピーを共有（1:1 OK）
        const destName = uniqueName(desiredName);
        const destAbs = path.join(destImagesDir, destName);
        if (path.resolve(srcAbs) !== path.resolve(destAbs)) {
            try { fs.copyFileSync(srcAbs, destAbs); } catch { /* ignore */ }
        }
        srcAbsToDest.set(key, destAbs);
        return destAbs;
    };
}

// ────────────────────────────────────────────────────────────────────────────
// md-link-recursive-copy (2026-07-07): md-to-md リンクの再帰複製 closure 収集
// ────────────────────────────────────────────────────────────────────────────

/**
 * target が noteDir（末尾 sep 付きで比較）配下かを判定する純関数。
 * flat/legacy いずれのレイアウトでも noteDir が md 置き場 dir を指していれば成立。
 * - `..` エスケープ → resolve 後に noteDir 外になり false
 * - sibling-prefix（noteDir=/a/pages に対する /a/pagesX/…）→ 末尾 sep 比較で false
 */
export function isUnderNoteDir(target: string, noteDir: string): boolean {
    const nd = path.resolve(noteDir);
    const withSep = nd.endsWith(path.sep) ? nd : nd + path.sep;
    const t = path.resolve(target);
    return t === nd || t.startsWith(withSep);
}

/**
 * source containment（reviewer iter1 SEC-1）: 解決済み資産パスが許可 roots のいずれかの配下か。
 * roots 未指定 = 制限なし（paste 直接経路の既存挙動 — 絶対パス import は spec pin 済みの仕様）。
 * 指定時 = ディスク上の md 本文（非信頼入力）由来の絶対パス /../ escape 参照を複製対象から外す。
 * 判定は実体（参照先も roots も realpath）。roots の中の symlink が外を指していたら外（spec 20261119-1746 D2 / SEC-2）。
 */
function isRefUnderRoots(srcAbs: string, roots?: string[]): boolean {
    if (!roots || roots.length === 0) return true;
    return isRealPathUnderRoots(srcAbs, roots);
}

/**
 * 複製結果報告（NFR-ACD-01 — sprint 20260822-051129）。opt-in の out-param:
 * 呼び出し側が渡した場合のみ記録する（未指定 = 従来どおり無記録・挙動 byte 不変）。
 * - copied: 複製に成功した source 絶対パス（画像/📎/drawio/closure md）
 * - copyFailed: 複製を試みて失敗（削除フェーズの全成功判定はこれが空であること）
 * - skipped: missing（元々 broken）/ containment-skip（境界外 = 複製対象外）— ブロックしない
 */
export interface MdPasteAssetReport {
    copied: string[];
    copyFailed: string[];
    skipped: string[];
}

/**
 * 起点 md（rootMdAbs）を出発点に md-to-md リンクを BFS で辿り、
 * 「自note内（sourceMdDir 配下）に実在する複製対象 md（起点除く）」の closure と、
 * 「自note外/解決不能を指したリンク先絶対パス」の external を返す。
 *
 * ★循環検出: visited に入れてから push（A→B→A は B 処理時に A が visited 済みで打ち切り）。
 * ★収集フェーズ専用（複製は呼び出し側のフェーズ B）。extractAllAssetRefs は function 宣言で hoist される。
 *
 * @param rootMdAbs   起点 md の絶対パス（貼り付け元の md 実体。読めなくても rootBody を渡せる）
 * @param sourceMdDir 自note の md 置き場 dir
 * @param rootBody    起点 md 本文（省略時は rootMdAbs を読む）
 */
export function collectMdLinkClosure(
    rootMdAbs: string,
    sourceMdDir: string,
    rootBody?: string,
): { closure: string[]; external: Set<string>; visitedCount: number } {
    const visited = new Set<string>();
    const closure: string[] = [];
    const external = new Set<string>();
    const rootAbs = path.resolve(rootMdAbs);
    visited.add(rootAbs); // 起点は複製済み扱い（自己参照・循環の打ち切り点）

    const queue: { mdAbs: string; body: string | null }[] = [
        { mdAbs: rootAbs, body: rootBody != null ? rootBody : null },
    ];

    while (queue.length > 0) {
        const cur = queue.shift()!;
        let body = cur.body;
        if (body == null) {
            try { body = fs.readFileSync(cur.mdAbs, 'utf8'); } catch { body = ''; }
        }
        const curDir = path.dirname(cur.mdAbs);
        // ★subpage (`[[]]`) だけ follow して複製する（参照リンク `[]` は複製しない = ゲート反転・ADR-0009）。
        //   mdLinkRefs で種別付き。参照リンクの URL 書換は rewriteMdLinksInBody が mdLinks（両種別）で別途行う。
        for (const ref of extractAllAssetRefs(body).mdLinkRefs) {
            if (!ref.isSubpage) { continue; } // 参照リンクは follow しない（複製しない）
            const url = ref.url;
            const target = path.isAbsolute(url) ? path.resolve(url) : path.resolve(curDir, url);
            // 中かどうかは実体で見る（sourceMdDir の中の symlink が外の md を指していたら外 — spec 20261119-1746 SEC-2）
            if (!fs.existsSync(target) || !isRealPathUnderRoots(target, [sourceMdDir])) {
                external.add(target); // 自note外 subpage or 解決不能 → 複製しない（ADRL-0002）
                continue;
            }
            if (visited.has(target)) { continue; } // ★循環検出
            visited.add(target);
            closure.push(target);
            queue.push({ mdAbs: target, body: null });
        }
    }
    return { closure, external, visitedCount: visited.size };
}

/**
 * body 内の md-to-md リンクを書き換える（複製はしない、書換のみ）。
 * - closure 内（closureNameMap にある src）→ dest 相対（複製先）
 * - closure 外（自note外/外部）→ dest（destMdDir）から元 md への相対パス（★絶対パスにしない = 可搬性原則）
 * - 解決不能（実在しない）→ 触らない
 * @param curDir その md の dir（相対リンクの resolve 基準）
 */
function rewriteMdLinksInBody(
    body: string,
    curDir: string,
    destMdDir: string,
    closureNameMap: Map<string, string>,
): string {
    // oldRef → newRef を確定してから whole-link-target 置換（部分文字列誤置換を防ぐ）
    const renames = new Map<string, string>();
    for (const ref of extractAllAssetRefs(body).mdLinks) {
        const target = path.isAbsolute(ref) ? path.resolve(ref) : path.resolve(curDir, ref);
        let newRef: string | null = null;
        if (closureNameMap.has(target)) {
            newRef = closureNameMap.get(target)!; // closure 内 → 複製先 dest 相対
        } else if (fs.existsSync(target)) {
            // 自note外だが実在 → dest から元 md への相対パス（絶対パス化しない）
            newRef = path.relative(destMdDir, target).replace(/\\/g, '/');
        } else {
            continue; // 解決不能 → 触らない
        }
        if (newRef && newRef !== ref) renames.set(ref, newRef);
    }
    return applyLinkUrlRewrites(body, renames);
}

/**
 * markdown 本文中の各リンク/画像の **URL span のみ**を renames に従って差し替える。
 * `parseMarkdownLinks` の {start,end,url} で url 位置を特定し、右→左で splice するので
 * `note.md` の書換が `mynote.md` を巻き込む部分文字列誤置換が起きない（HIGH バグ修正）。
 * renames のキーは「本文に現れる生の url 文字列」（extractAllAssetRefs / extract*Paths が返す値）。
 * 加えて `normalizeMdLinkKeys(url)` の正規化キー（title strip 済み）でも照合する（TASK-51 / reviewer iteration 6 QUAL6-1）:
 * raw 正規化 `norm`（title を含む）で外れたときだけ候補を試すので、raw キーで渡す既存 caller の挙動は不変。
 * title 付き `[x](y.md "t")` は url 部（`y.md`）だけが置換され title は温存される。
 */
export function applyLinkUrlRewrites(body: string, renames: Map<string, string>): string {
    if (renames.size === 0) return body;
    const links = parser.parseMarkdownLinks(body) as Array<{ url: string; start: number; end: number }>;
    // url span を特定するため、各リンクトークン内で url 部分の絶対 index を求める。
    // トークンは `...](url)`。url は closeParen 直前まで。token 文字列内の url の開始 = end-1-url.length。
    type Edit = { at: number; len: number; repl: string };
    const edits: Edit[] = [];
    for (const lk of links) {
        // parseMarkdownLinks の url は raw（trim/クエリ除去前）。extractAllAssetRefs 側は
        // trim + <>除去 + ?# 分割後の値なので、raw url を同じ正規化して renames と突き合わせる。
        const norm = (lk.url || '').trim().replace(/^<|>$/g, '').split(/[?#]/)[0];
        let key = norm;
        let repl = renames.get(norm);
        if (repl == null) {
            // raw 正規化で外れたら、title strip 込みの正規化キー（normalizeMdLinkKeys）で再照合する（TASK-51）。
            // decoded 候補は raw 内に現れないので下の indexOf で自然に skip される。
            for (const k of normalizeMdLinkKeys(lk.url || '')) {
                const r = renames.get(k);
                if (r != null) { key = k; repl = r; break; }
            }
        }
        if (repl == null || repl === key) continue;
        // token 内の url 実体位置: token = body.slice(lk.start, lk.end)、url は `(` の次〜`)` の前。
        const token = body.slice(lk.start, lk.end);
        const urlIdxInToken = token.lastIndexOf(lk.url);
        if (urlIdxInToken < 0) continue;
        // key と raw が違う（<> / ?# / title 付き）場合は raw 内の key 位置に限定して置換
        const rawUrl = lk.url;
        const keyIdxInRaw = rawUrl.indexOf(key);
        if (keyIdxInRaw < 0) continue;
        const at = lk.start + urlIdxInToken + keyIdxInRaw;
        edits.push({ at, len: key.length, repl });
    }
    // 右→左で適用（index を保つ）
    edits.sort((a, b) => b.at - a.at);
    let out = body;
    for (const e of edits) out = out.slice(0, e.at) + e.repl + out.slice(e.at + e.len);
    return out;
}

// ────────────────────────────────────────────────────────────────────────────
// spec 20261208-1235-canvas-as-attachment D3 / D4 / D8: md が持つキャンバス（`[[題]](x.canvas)`）を md と一緒に運ぶ
// ────────────────────────────────────────────────────────────────────────────

/**
 * 1 回の操作（貼り付け・複製・closure の写し）でキャンバスを運ぶときの文脈。carried は操作の中で共有する
 * （同じキャンバスを 2 枚の md が持っていても 1 回だけ写す — 1:1 所有。closure の md 群・起点の md で同じものを渡す）
 */
export interface MdCanvasCarryCtx {
    /** 元のキャンバスの置き場（元の md の note — 中だけ運ぶ。実体で比べる） */
    srcNoteDir: string;
    /** 写す先（貼り付け先の md の note の直下） */
    dstNoteDir: string;
    /**
     * 'copy' = 複製（新しい id。同じ note の中でも写す — md のサブページの複製と同じ）/
     * 'move' = 移動（同じ note ならそのまま指す、別の note なら空いていれば同じ id で写す）
     */
    mode: 'copy' | 'move';
    /** 元の絶対パス → 写した先（1 回の操作の中で共有） */
    carried: Map<string, { abs: string; id: string }>;
    /** 写した id（1 回の操作の中で重ならない） */
    taken?: Set<string>;
    /** 写す先の台帳の項目（id が重ならない） */
    dstItems?: Record<string, unknown> | null;
    /** 写せなかった（元が無い・読めない）キャンバスの元の絶対パス */
    failed?: string[];
}

/** 2 つのフォルダが同じか（字面が違っても実体が同じなら同じ） */
function sameDirReal(a: string, b: string): boolean {
    if (path.resolve(a) === path.resolve(b)) { return true; }
    try { return fs.realpathSync.native(a) === fs.realpathSync.native(b); } catch { return false; }
}

/**
 * md 1 枚の本文のキャンバスのリンクを運ぶ（md のサブページの closure と同じ扱い — D4）。
 * - `[[題]](x.canvas)`（その md が持つキャンバス）: 写す（ctx.mode）。リンクは写した md の場所（destMdDir）からの相対に書き換える
 * - `[題](x.canvas)`（持たない参照）: 運ばない。元のキャンバスがあれば、写した md の場所からの相対に書き換える（md の参照リンクと同じ —
 *   rewriteMdLinksInBody）
 * - リンクカードの先（キャンバスの中の In-App リンク）は運ばない（copyCanvasEntityTo — L-20261124-nav-links-are-not-assets）
 * 元のキャンバスは ctx.srcNoteDir の中のものだけ（`..` で外へ出る・絶対パス・無いものはそのまま）
 * @param srcMdDir 本文の相対リンクを解く場所（元の md の dir）
 */
export function carryCanvasLinksInMd(body: string, srcMdDir: string, destMdDir: string, ctx: MdCanvasCarryCtx): string {
    const links = extractCanvasLinks(body);
    if (links.length === 0) { return body; }
    const probe = path.join(srcMdDir, '__canvas_probe__.md');
    const renames = new Map<string, string>();
    const sameNote = sameDirReal(ctx.srcNoteDir, ctx.dstNoteDir);
    // 持つキャンバス（[[ ]]）を先に写してから、ふつうのリンクを書き換える（同じキャンバスを指すふつうのリンクは写しを指す —
    // md の参照リンクが closure の写しを指すのと同じ）
    const ordered = links.filter((l) => l.isSubpage).concat(links.filter((l) => !l.isSubpage));
    for (const l of ordered) {
        const src = resolveCanvasLinkFromMd(probe, l.url, ctx.srcNoteDir);
        if (!src) { continue; }
        const key = normalizeLinkUrl(l.url);
        if (renames.has(key)) { continue; }
        const k = path.resolve(src);
        let target = src;
        if (l.isSubpage && !(ctx.mode === 'move' && sameNote)) {
            let hit = ctx.carried.get(k);
            if (!hit) {
                const r = copyCanvasAsAttachment(src, ctx.dstNoteDir, {
                    keepId: ctx.mode === 'move', taken: ctx.taken, items: ctx.dstItems ?? null, srcNoteDir: ctx.srcNoteDir,
                });
                if (!r) { ctx.failed?.push(k); continue; }
                hit = { abs: r.abs, id: r.id };
                ctx.carried.set(k, hit);
            }
            target = hit.abs;
        } else if (!l.isSubpage) {
            const hit = ctx.carried.get(k);
            if (hit) { target = hit.abs; }
        }
        const rel = relCanvasUrl(destMdDir, target);
        if (rel !== key) { renames.set(key, rel); }
    }
    return renames.size > 0 ? applyLinkUrlRewrites(body, renames) : body;
}

/**
 * 1 枚の md（curDir 基準）が参照する画像/添付を dest（共有 destImageDir/destFileDir）へ複製し、
 * body 内のリンクを複製先相対（destMdDir でなく当該 md の位置 = destMdDir と同じ）に書換える。
 * closure md は destMdDir 直下に複製されるので、画像/添付への相対は起点と同じ基準になる。
 */
function copyAssetsAndRewriteForMd(
    body: string,
    curDir: string,
    destImageDir: string,
    destFileDir: string,
    destMdAbs: string,
    imgCopier?: (srcAbs: string, desiredName: string) => string,
    restrictSourceRoots?: string[],
    report?: MdPasteAssetReport,
    // spec 20261119-1746 C3: 📎 の HTML の containment（restrictSourceRoots が無い paste 経路では元 note の座標）と結果の受け皿
    html?: { sourceRoots?: string[]; results?: HtmlAssetOutcome[]; followLinks?: 'all' | 'embedded' },
): string {
    const destMdDir = path.dirname(destMdAbs);
    const refs = extractAllAssetRefs(body);
    const isDrawio = (p: string): boolean => {
        const l = (p || '').toLowerCase();
        return l.endsWith('.drawio.svg') || l.endsWith('.drawio.png');
    };
    // 1:1 所有権保証: 同一物理 src は 1 コピー共有・別 src 同名は連番退避で別ファイル化。
    // closure ループから共有 copier を受ければ closure md 群で used セットを共有する（同名別画像の衝突回避）。
    // 未指定なら関数内で生成（単独呼び出しの後方互換）。
    const copyImg = imgCopier || makeUniqueImageCopier(destImageDir);
    // oldRef → newRef を確定してから whole-link-target 置換（部分文字列誤置換を防ぐ）
    const renames = new Map<string, string>();
    // 画像（drawio 以外）→ destImageDir
    for (const ref of refs.images.filter(p => !isDrawio(p))) {
        const src = path.resolve(curDir, ref);
        if (!fs.existsSync(src)) { report?.skipped.push(src); continue; }
        if (!isRefUnderRoots(src, restrictSourceRoots)) { report?.skipped.push(src); continue; } // SEC-1: roots 外は複製しない（書換なし温存）
        ensureDir(destImageDir);   // FR-ACC-02: 実体をコピーするときだけ作る（copier は dir を作らない）
        const destAbs = copyImg(path.resolve(src), `copy-${Date.now()}-${path.basename(ref)}`);
        // QUAL-1（reviewer iter1）: makeUniqueImageCopier は copy 失敗を握って destAbs を返す —
        // report 指定時（= 削除フェーズの全成功判定に使う transfer 経路）のみ実在検証して copyFailed に落とす
        if (report) {
            if (!fs.existsSync(destAbs)) { report.copyFailed.push(src); continue; }
            report.copied.push(src);
        }
        renames.set(ref, path.relative(destMdDir, destAbs).replace(/\\/g, '/'));
    }
    // drawio 画像 + 添付（📎）→ destFileDir
    const fileLikeRefs = [...refs.images.filter(isDrawio), ...refs.files];
    for (const ref of fileLikeRefs) {
        const src = path.resolve(curDir, ref);
        if (!fs.existsSync(src)) { report?.skipped.push(src); continue; }
        if (!isRefUnderRoots(src, restrictSourceRoots)) { report?.skipped.push(src); continue; } // SEC-1: roots 外は複製しない
        ensureDir(destFileDir);   // FR-ACC-02: 実体をコピーするときだけ作る
        if (!isDrawio(ref) && isHtmlFileName(src)) {
            // spec 20261119-1746 C3: subpage closure の 📎 の HTML も参照先ごと（画像 → destImageDir・ほか → destFileDir）
            const roots = restrictSourceRoots && restrictSourceRoots.length > 0
                ? restrictSourceRoots : (html?.sourceRoots || [curDir]);
            const d = transferMdAttachedHtml(src, destImageDir, destFileDir, roots, report, html?.results, html?.followLinks);
            if (d) { renames.set(ref, path.relative(destMdDir, d).replace(/\\/g, '/')); }
            continue;
        }
        const originalName = path.basename(ref);
        const lower = originalName.toLowerCase();
        const isMultiExt = lower.endsWith('.drawio.svg') || lower.endsWith('.drawio.png');
        const newName = isMultiExt
            ? buildUniqueDrawioName(originalName, (n) => fs.existsSync(path.join(destFileDir, n)))
            : generateUniqueFileNamePreserving(destFileDir, originalName);
        const destAbs = path.join(destFileDir, newName);
        try { if (!fs.existsSync(destAbs)) fs.copyFileSync(src, destAbs); } catch { report?.copyFailed.push(src); continue; }
        report?.copied.push(src);
        renames.set(ref, path.relative(destMdDir, destAbs).replace(/\\/g, '/'));
    }
    return applyLinkUrlRewrites(body, renames);
}

// ────────────────────────────────────────────────────────────────────────────
// Unified Functions (v9.1)
// ────────────────────────────────────────────────────────────────────────────

/**
 * Unified page asset handler.
 * - newPageId=null: copy without rename (cut behavior)
 * - newPageId set: copy with rename prefix (copy behavior)
 * - sameDirSkip=true + same dir: no-op
 */
/**
 * cross paste の cut/copy セマンティクス確定（sprint 20260728-200503 — 両 provider の単一施行点）。
 * webview の message.isCut は OS クリップボードの HTML メタ由来で、clipboard.write 失敗等で
 * **過去の cut 操作の stale メタ**を拾いうる。host の Store には copy/cut 時に OS クリップボードと
 * 無関係の直接 message で真実の isCut が保存されているため、両者の AND を実効値とする:
 * - webview=cut / Store=copy → stale cut メタ確定 → copy に矯正（staleCutCorrected=true。
 *   呼び出し側は新 pageId を発行し updateNodePageId で webview に postback する）
 * - webview=copy / Store=cut → copy のまま（新 id での複製は常に安全。cut の元削除は
 *   ソース webview が実施済みで、残 md は orphan として cleanup が回収）
 */
export function resolveCrossPasteCut(messageIsCut: boolean, storeIsCut: boolean): {
    effectiveIsCut: boolean;
    staleCutCorrected: boolean;
} {
    const effectiveIsCut = !!messageIsCut && !!storeIsCut;
    return { effectiveIsCut, staleCutCorrected: !!messageIsCut && !storeIsCut };
}

export function handlePageAssets(opts: {
    srcOutDir: string;
    srcPagesDir: string;
    destOutDir: string;
    destPagesDir: string;
    pageId: string;
    newPageId: string | null;
    nodeImages: string[];
    sameDirSkip?: boolean;
    /** spec 20261119-1746 C4: page md（と subpage）の 📎 の HTML を運んだ結果の受け皿（opt-in。呼ぶ側が 1 回だけ通知する） */
    htmlResults?: HtmlAssetOutcome[];
}): PasteAssetResult {
    // Same-dir check (only when sameDirSkip=true)
    if (opts.sameDirSkip && opts.srcPagesDir === opts.destPagesDir) {
        return { newNodeImages: opts.nodeImages || [] };
    }

    ensureDir(opts.destPagesDir);
    const isCut = opts.newPageId === null;
    const sourcePageId = opts.pageId;
    const targetPageId = isCut ? opts.pageId : opts.newPageId;

    const srcMdPath = path.join(opts.srcPagesDir, `${sourcePageId}.md`);
    const destMdPath = path.join(opts.destPagesDir, `${targetPageId}.md`);

    let mdContent = '';
    if (fs.existsSync(srcMdPath)) {
        try { mdContent = fs.readFileSync(srcMdPath, 'utf8'); } catch { /* ignore */ }
    }

    // 修正2（バックストップ）: copy 経路（!isCut）で src の page md が存在しない場合は
    // dest md を書かない。src md が無ければ本文参照アセットも複製しようがないので
    // nodeImages はそのまま返す。webview が stale pageId を送った際の 0 バイト md 残渣を防ぐ防御。
    // cut 経路は同一 note 内移動の従来挙動を温存するため対象外。
    if (!isCut && !fs.existsSync(srcMdPath)) {
        return { newNodeImages: opts.nodeImages || [] };
    }

    // Extract all image references
    // MD-41: drawio.svg / drawio.png は ![]() 構文だが意味的には file (pages/files/ 配下)。
    // images から分離して file 側で処理する。
    const isDrawioAsset = (p: string): boolean => {
        const lower = (p || '').toLowerCase();
        return lower.endsWith('.drawio.svg') || lower.endsWith('.drawio.png');
    };
    const bodyRefsRaw = extractMarkdownImagePaths(mdContent);
    const bodyDrawioRefs = bodyRefsRaw.filter(isDrawioAsset);
    const bodyImageRefs = bodyRefsRaw.filter((p) => !isDrawioAsset(p));
    // nodeImages 側に drawio が紛れ込むケース (通常起きない) も考慮
    const nodeImagesArr = opts.nodeImages || [];
    const nodeImageOnly = nodeImagesArr.filter((p) => !isDrawioAsset(p));
    const nodeImageDrawio = nodeImagesArr.filter(isDrawioAsset);
    const allRefs = Array.from(new Set([...nodeImageOnly, ...bodyImageRefs]));

    const destImagesDir = path.join(opts.destPagesDir, 'images');
    const destFilesDir = path.join(opts.destPagesDir, 'files');
    const destMdDir = opts.destPagesDir; // 起点 md の dir（= 書換の resolve/相対の基準）

    // ── Images ──────────────────────────────────────────────────────────────
    // scope2: 部分文字列誤置換 + basename 衝突を解消するため、
    //   - 本文書換は「本文中の生 ref → destMdDir 基準の新相対」を renames に集約 → applyLinkUrlRewrites で一括。
    //   - dest ファイル名は既定で `copy-<targetPageId>-<basename>`（後方互換 NFR-U-04）。同一 dest 名が
    //     別の物理ファイルに既に割り当て済みなら `-<n>` を basename 前に付けて衝突回避（TC-HPA-02）。
    //   - 同一物理ファイルを指す複数 ref（body ref と nodeImage ref が別文字列で同一ファイル）は
    //     source 絶対パスで dedupe して 1 回だけコピーし、両 ref に同じ dest を割り当てる。
    // cut 経路は従来どおり basename 維持（rename しない）。
    const imgRenames = new Map<string, string>();       // 本文 ref → destMdDir 基準の新相対（本文書換用）
    const nodeImgRename = new Map<string, string>();     // nodeImage ref → destOutDir 基準の新相対
    const srcAbsToDestImg = new Map<string, string>();   // src 絶対 → dest 絶対（同一物理ファイルの再コピー防止 + nodeImage 追従）
    // 1:1 所有権保証ファクトリ（copy 経路のみ）。同一 src dedup + 別 src 同名は連番退避で別ファイル化。
    const copyImg = makeUniqueImageCopier(destImagesDir);

    // body ref を先に処理してから nodeImage-only を処理する（本文書換の対象を優先）。
    const bodyImageSet = new Set(bodyImageRefs);
    const imageRefsOrdered = [...bodyImageRefs, ...nodeImageOnly.filter(r => !bodyImageSet.has(r))];
    const allImageRefs = Array.from(new Set(imageRefsOrdered));
    for (const ref of allImageRefs) {
        const srcImg = resolveSourceImage(ref, opts.srcOutDir, opts.srcPagesDir);
        if (!srcImg) continue;
        ensureDir(destImagesDir);   // FR-ACC-02: 実体をコピーするときだけ作る
        const srcAbs = path.resolve(srcImg);
        let destImg = srcAbsToDestImg.get(srcAbs);
        if (!destImg) {
            const base = path.basename(ref);
            if (isCut) {
                // cut は移動セマンティクス: basename 維持・存在時 skip（従来どおり）。
                destImg = path.join(destImagesDir, base);
                if (srcAbs !== path.resolve(destImg)) {
                    try {
                        if (!fs.existsSync(destImg)) fs.copyFileSync(srcImg, destImg);
                    } catch { /* ignore */ }
                }
            } else {
                destImg = copyImg(srcAbs, `copy-${targetPageId}-${base}`);
            }
            srcAbsToDestImg.set(srcAbs, destImg);
        }
        // 本文用: destMdDir 基準の相対（body ref はこの md 基準で書かれている）
        if (bodyImageSet.has(ref)) {
            imgRenames.set(ref, path.relative(destMdDir, destImg).replace(/\\/g, '/'));
        }
    }
    // nodeImage 用マップ: nodeImage ref → destOutDir 基準の新相対
    for (const ref of nodeImageOnly) {
        const srcImg = resolveSourceImage(ref, opts.srcOutDir, opts.srcPagesDir);
        if (!srcImg) continue;
        const destImg = srcAbsToDestImg.get(path.resolve(srcImg));
        if (!destImg) continue;
        nodeImgRename.set(ref, path.relative(opts.destOutDir, destImg).replace(/\\/g, '/'));
    }

    // Rewrite image links in MD content (only for copy, not for cut)
    let newMdContent = mdContent;
    if (!isCut) {
        newMdContent = applyLinkUrlRewrites(newMdContent, imgRenames);
    }

    // ── Files + drawio (image syntax の drawio.svg/png も file 扱い) ──────────
    const regularFileRefs: string[] = parser.extractMarkdownFileLinks(mdContent);
    const fileRefs: string[] = Array.from(new Set([...regularFileRefs, ...bodyDrawioRefs, ...nodeImageDrawio]));
    if (fileRefs.length > 0) {
        const fileRenames = new Map<string, string>();
        const htmlRenames = new Map<string, string>();   // spec 20261119-1746 C4: cut でも書き換える（新しい名前で運ぶため）
        for (const fileRef of fileRefs) {
            const srcFile = resolveSourceImage(fileRef, opts.srcOutDir, opts.srcPagesDir);
            if (!srcFile) continue;
            ensureDir(destFilesDir);   // FR-ACC-02: 実体をコピーするときだけ作る
            if (!isDrawioAsset(fileRef) && isHtmlFileName(srcFile)) {
                // spec 20261119-1746 C4: 📎 の HTML は参照先ごと（HTML → files/、画像 → images/）。
                // cut でも新しい名前で運ぶ（同名の別の HTML を指さない）。元が既にその場所にある cut だけは何もしない
                if (isCut && path.resolve(srcFile) === path.resolve(destFilesDir, path.basename(srcFile))) { continue; }
                const d = transferMdAttachedHtml(srcFile, destImagesDir, destFilesDir,
                    [opts.srcOutDir, opts.srcPagesDir], undefined, opts.htmlResults);
                if (d) { htmlRenames.set(fileRef, path.relative(destMdDir, d).replace(/\\/g, '/')); }
                continue;
            }
            const originalName = path.basename(fileRef);
            // TC-03: drawio.svg/png は多重拡張子 suffix 対応
            const lowerOrig = originalName.toLowerCase();
            const isMultiExt = lowerOrig.endsWith('.drawio.svg') || lowerOrig.endsWith('.drawio.png');
            let newName: string;
            if (isCut) {
                newName = originalName;
            } else if (isMultiExt) {
                newName = buildUniqueDrawioName(originalName, (n) =>
                    fs.existsSync(path.join(destFilesDir, n))
                );
            } else {
                newName = generateUniqueFileNamePreserving(destFilesDir, originalName);
            }
            const destFile = path.join(destFilesDir, newName);
            if (path.resolve(srcFile) === path.resolve(destFile)) continue;
            try {
                if (!fs.existsSync(destFile)) fs.copyFileSync(srcFile, destFile);
            } catch { /* ignore */ }
            // 本文書換: 生 ref → destMdDir 基準の新相対（whole-link-target）
            if (!isCut && bodyDrawioRefs.includes(fileRef)) {
                // drawio は本文中 ![]() 構文の image ref なので imgRenames に集約して後で処理
                imgRenames.set(fileRef, path.relative(destMdDir, destFile).replace(/\\/g, '/'));
            } else if (!isCut) {
                fileRenames.set(fileRef, path.relative(destMdDir, destFile).replace(/\\/g, '/'));
            }
        }
        if (!isCut) {
            // drawio（image 構文）分は imgRenames に入っているので再度画像書換を適用
            newMdContent = applyLinkUrlRewrites(newMdContent, imgRenames);
            newMdContent = applyLinkUrlRewrites(newMdContent, fileRenames);
        }
        newMdContent = applyLinkUrlRewrites(newMdContent, htmlRenames);
    }

    // spec 20261208-1235-canvas-as-attachment D4 / D8: page md（と closure の md）が持つキャンバス（`[[題]](x.canvas)`）。
    // copy = 新しい id で写す（md のサブページの closure と同じ）/ cut = 移動（別の note へは空いていれば同じ id で写す。同じ dir への cut は
    // 上の sameDirSkip で何もしない）。キャンバスの置き場は page md の dir（flat の note = note の直下 — D1）
    const pageCanvasCtx: MdCanvasCarryCtx = {
        srcNoteDir: opts.srcPagesDir, dstNoteDir: opts.destPagesDir, mode: isCut ? 'move' : 'copy', carried: new Map(), taken: new Set(),
    };

    // ── mdLinks: [text](*.md) の完全再帰複製（scope3） ────────────────────────
    // cut 経路は再帰しない（同一 note 内移動 / 名前維持の従来挙動を温存）。
    if (!isCut) {
        // sourceMdDir = srcPagesDir（page md が置かれる dir）を自note境界とする。
        const sourceMdDir = opts.srcPagesDir;
        const syntheticRoot = path.join(sourceMdDir, '__page_paste_root__.md');
        const { closure } = collectMdLinkClosure(syntheticRoot, sourceMdDir, mdContent);
        // closure 複製（uniquify 予約 → 複製 → 資産複製 + リンク書換）はエンジンに集約（TASK-04）。
        const closureNameMap = replicateMdClosureToDest({
            closure, destMdDir: opts.destPagesDir, destImageDir: destImagesDir, destFileDir: destFilesDir,
            htmlSourceRoots: [opts.srcOutDir, opts.srcPagesDir], htmlResults: opts.htmlResults, // spec 20261119-1746 C3
            canvasCtx: pageCanvasCtx,
        });
        // 起点(newMdContent) の md-link のみ書換（★LOW-1: 起点の画像/添付は scope2 で処理済み・二重処理しない）
        newMdContent = rewriteMdLinksInBody(newMdContent, sourceMdDir, opts.destPagesDir, closureNameMap);
    }
    newMdContent = carryCanvasLinksInMd(newMdContent, opts.srcPagesDir, opts.destPagesDir, pageCanvasCtx);

    try { fs.writeFileSync(destMdPath, newMdContent, 'utf8'); } catch { /* ignore */ }

    // Build newNodeImages（ref キー単位で解決。ヒットしない = コピー対象外は原値維持）
    const newNodeImages = (opts.nodeImages || []).map(orig =>
        nodeImgRename.get(orig) ?? orig);

    return { newNodeImages };
}

/**
 * Unified image asset handler.
 * - renamePrefix=null: copy without rename (cut behavior)
 * - renamePrefix set: copy with prefix (copy behavior)
 * - sameDirSkip=true + same dir: no-op
 */
export function handleImageAssets(opts: {
    srcOutDir: string;
    srcPagesDir: string;
    destOutDir: string;
    destPagesDir: string;
    renamePrefix: string | null;
    nodeImages: string[];
    sameDirSkip?: boolean;
}): PasteAssetResult {
    const images = opts.nodeImages || [];
    if (images.length === 0) return { newNodeImages: [] };

    // Same-dir check (only when sameDirSkip=true)
    if (opts.sameDirSkip && opts.srcPagesDir === opts.destPagesDir) {
        return { newNodeImages: images };
    }

    ensureDir(opts.destPagesDir);
    const destImagesDir = path.join(opts.destPagesDir, 'images');
    // images/ は実体が見つかった時だけ作る（FR-ACC-02）— 下の各ループで ensureDir

    const isCut = opts.renamePrefix === null;
    const destImagesRelToOut = path
        .relative(opts.destOutDir, destImagesDir)
        .replace(/\\/g, '/');

    // cut 経路（renamePrefix===null）: 移動セマンティクスで従来どおり basename 維持（既に 1:1）。
    if (isCut) {
        for (const ref of images) {
            const base = path.basename(ref);
            const srcImg = resolveSourceImage(ref, opts.srcOutDir, opts.srcPagesDir);
            if (!srcImg) continue;
            ensureDir(destImagesDir);   // FR-ACC-02: 実体をコピーするときだけ作る
            const destImg = path.join(destImagesDir, base);
            if (srcImg === destImg) continue;
            try {
                if (!fs.existsSync(destImg)) fs.copyFileSync(srcImg, destImg);
            } catch { /* ignore */ }
        }
        const newNodeImages = images.map(orig => {
            const base = path.basename(orig);
            return destImagesRelToOut ? `${destImagesRelToOut}/${base}` : base;
        });
        return { newNodeImages };
    }

    // copy 経路: 1:1 所有権保証。ref ごとに src 絶対を解決し copier で dest を決定する。
    // basename キー renameMap（旧）だと同名別 dir 参照が同一 dest に畳まれ 1 枚消失したため、
    // per-ref マップ（ref → dest 相対）に置き換える。別 src 同名は連番退避で別ファイル化。
    const copyImg = makeUniqueImageCopier(destImagesDir);
    const refToNodeImage = new Map<string, string>(); // ref → destOutDir 基準の新相対
    for (const ref of images) {
        const srcImg = resolveSourceImage(ref, opts.srcOutDir, opts.srcPagesDir);
        if (!srcImg) continue;
        ensureDir(destImagesDir);   // FR-ACC-02: 実体をコピーするときだけ作る
        const destAbs = copyImg(path.resolve(srcImg), opts.renamePrefix + path.basename(ref));
        refToNodeImage.set(ref, path.relative(opts.destOutDir, destAbs).replace(/\\/g, '/'));
    }
    const newNodeImages = images.map(orig => {
        const hit = refToNodeImage.get(orig);
        if (hit) return hit;
        // 解決不能（src 不在）は後方互換で従来の basename 命名を返す。
        const base = path.basename(orig);
        const newBase = opts.renamePrefix + base;
        return destImagesRelToOut ? `${destImagesRelToOut}/${newBase}` : newBase;
    });

    return { newNodeImages };
}

/**
 * Unified file asset handler.
 * - useCollisionSuffix=true: add collision suffix (copy behavior)
 * - useCollisionSuffix=false: use original name (cut behavior)
 * - sameDirSkip=true + same dir: no-op
 */
export function handleFileAsset(opts: {
    srcOutDir: string;
    srcFileDir: string;
    destOutDir: string;
    destFileDir: string;
    filePath: string;
    useCollisionSuffix?: boolean;
    sameDirSkip?: boolean;
    /**
     * FR-EXF-03（Export folder）: dest 側の希望ファイル名（拡張子込み）。
     * 未指定なら従来どおり `basename(src)`（既存呼び出し面の挙動は不変）。
     * 衝突時は useCollisionSuffix に従って既存 uniquify 規則で連番になる。
     */
    destName?: string;
    /** spec 20261119-1746 D1: HTML の参照先の画像の置き場（既定 = destFileDir の隣の images/） */
    destImageDir?: string;
    /** spec 20261119-1746 D2: HTML の参照先をコピーしてよいフォルダ（既定 = [srcOutDir]。HTML のフォルダは常に許す） */
    sourceRoots?: string[];
    /** spec 20261119-1746 D1: HTML の置き場の上書き（実フォルダ = htmlDestAdjacent。Export folder が使う） */
    htmlDest?: HtmlDest;
}): { newFilePath: string | null; html?: HtmlTransferResult } {
    // Same-dir check (only when sameDirSkip=true)
    if (opts.sameDirSkip && opts.srcFileDir === opts.destFileDir) {
        return { newFilePath: opts.filePath };
    }

    const srcFilePath = path.isAbsolute(opts.filePath)
        ? opts.filePath
        : path.resolve(opts.srcOutDir, opts.filePath);

    if (!fs.existsSync(srcFilePath)) {
        return { newFilePath: null };
    }
    // destName 指定時はそれを希望名にする（Export folder = node text 名。未指定は従来どおり src の basename）
    const originalName = opts.destName ? path.basename(opts.destName) : path.basename(srcFilePath);

    if (isHtmlFileName(srcFilePath)) {
        // spec 20261119-1746 C1: HTML は参照先ごと運ぶ（画像 → images/、ほか → files/、URL を書き換え）。
        // cut でも常に新しい名前で複製する（同名の別の HTML を指さない — 中身と参照先が違いうる）。
        // 元がそのまま運び先にある cut（下の非 HTML の srcFilePath === destFilePath と同じ）だけは何もしない
        const dest = opts.htmlDest
            || htmlDestForNote(opts.destImageDir || path.join(path.dirname(opts.destFileDir), 'images'), opts.destFileDir);
        if (!opts.useCollisionSuffix && path.resolve(srcFilePath) === path.resolve(dest.htmlDir, originalName)) {
            return { newFilePath: opts.filePath };
        }
        try {
            const r = transferHtmlWithAssets(srcFilePath, dest, {
                preferredName: originalName,
                sourceRoots: htmlRoots(opts.sourceRoots || [opts.srcOutDir]),
            });
            return { newFilePath: path.relative(opts.destOutDir, r.destHtmlPath).replace(/\\/g, '/'), html: r };
        } catch {
            return { newFilePath: null };
        }
    }
    ensureDir(opts.destFileDir);   // FR-ACC-02: 実体をコピーするときだけ作る
    // TC-03 仕様準拠: 多重拡張子 (.drawio.svg / .drawio.png) は suffix を多重拡張子の前に付ける
    // (foo.drawio.svg → foo-1.drawio.svg、generateUniqueFileNamePreserving だと foo.drawio-1.svg になる)
    const lowerName = originalName.toLowerCase();
    const isMultiExt = lowerName.endsWith('.drawio.svg') || lowerName.endsWith('.drawio.png');
    let uniqueName: string;
    if (!opts.useCollisionSuffix) {
        uniqueName = originalName;
    } else if (isMultiExt) {
        uniqueName = buildUniqueDrawioName(originalName, (n) =>
            fs.existsSync(path.join(opts.destFileDir, n))
        );
    } else {
        uniqueName = generateUniqueFileNamePreserving(opts.destFileDir, originalName);
    }
    const destFilePath = path.join(opts.destFileDir, uniqueName);

    if (srcFilePath === destFilePath) {
        return { newFilePath: opts.filePath };
    }

    try {
        if (!fs.existsSync(destFilePath) || opts.useCollisionSuffix) {
            fs.copyFileSync(srcFilePath, destFilePath);
        }
    } catch {
        return { newFilePath: null };
    }

    const relPath = path.relative(opts.destOutDir, destFilePath).replace(/\\/g, '/');
    return { newFilePath: relPath };
}

// ────────────────────────────────────────────────────────────────────────────
// Legacy Functions (backward compatibility wrappers)
// ────────────────────────────────────────────────────────────────────────────

/**
 * 新 filename で画像・ファイルを実体コピーし、.md 本文の参照も rewrite する。
 * cmd+c 経路。srcPagesDir === destPagesDir でも常に新 filename を発行する。
 * @deprecated Use handlePageAssets with newPageId set
 */
export function copyPageAssets(opts: {
    srcOutDir: string;
    srcPagesDir: string;
    destOutDir: string;
    destPagesDir: string;
    sourcePageId: string;
    newPageId: string;
    nodeImages: string[];
}): PasteAssetResult {
    return handlePageAssets({
        srcOutDir: opts.srcOutDir,
        srcPagesDir: opts.srcPagesDir,
        destOutDir: opts.destOutDir,
        destPagesDir: opts.destPagesDir,
        pageId: opts.sourcePageId,
        newPageId: opts.newPageId,
        nodeImages: opts.nodeImages,
        sameDirSkip: false
    });
}

/**
 * .md と画像・ファイルを src → dest にコピー (filename 不変、元ファイルは削除しない — cleanup が管理)。
 * srcPagesDir === destPagesDir の場合は no-op で元の nodeImages を返す。
 * cmd+x 経路。
 * @deprecated Use handlePageAssets with newPageId=null and sameDirSkip=true
 */
export function movePageAssets(opts: {
    srcOutDir: string;
    srcPagesDir: string;
    destOutDir: string;
    destPagesDir: string;
    pageId: string;
    nodeImages: string[];
}): PasteAssetResult {
    return handlePageAssets({
        srcOutDir: opts.srcOutDir,
        srcPagesDir: opts.srcPagesDir,
        destOutDir: opts.destOutDir,
        destPagesDir: opts.destPagesDir,
        pageId: opts.pageId,
        newPageId: null,
        nodeImages: opts.nodeImages,
        sameDirSkip: true
    });
}

/**
 * 非 isPage ノードの images[] を新 filename で実体コピー。
 * srcPagesDir === destPagesDir でも常に新 filename を発行する。
 * @deprecated Use handleImageAssets with renamePrefix set
 */
export function copyImageAssets(opts: {
    srcOutDir: string;
    srcPagesDir: string;
    destOutDir: string;
    destPagesDir: string;
    newNodeId: string;
    nodeImages: string[];
}): PasteAssetResult {
    return handleImageAssets({
        srcOutDir: opts.srcOutDir,
        srcPagesDir: opts.srcPagesDir,
        destOutDir: opts.destOutDir,
        destPagesDir: opts.destPagesDir,
        renamePrefix: `copy-${opts.newNodeId}-`,
        nodeImages: opts.nodeImages,
        sameDirSkip: false
    });
}

/**
 * 非 isPage ノードの images[] を src → dest にコピー (filename 不変、元ファイルは削除しない — cleanup が管理)。
 * srcPagesDir === destPagesDir の場合は no-op。
 * @deprecated Use handleImageAssets with renamePrefix=null and sameDirSkip=true
 */
export function moveImageAssets(opts: {
    srcOutDir: string;
    srcPagesDir: string;
    destOutDir: string;
    destPagesDir: string;
    nodeImages: string[];
}): PasteAssetResult {
    return handleImageAssets({
        srcOutDir: opts.srcOutDir,
        srcPagesDir: opts.srcPagesDir,
        destOutDir: opts.destOutDir,
        destPagesDir: opts.destPagesDir,
        renamePrefix: null,
        nodeImages: opts.nodeImages,
        sameDirSkip: true
    });
}

/**
 * filePath 付きノードを copy 時にファイルを新 filename で実体コピー。
 * 元の名前を保ちつつ collision suffix (-1, -2, etc.) を付与する。
 * @deprecated Use handleFileAsset with useCollisionSuffix=true
 */
export function copyFileAsset(opts: {
    srcOutDir: string;
    srcFileDir: string;
    destOutDir: string;
    destFileDir: string;
    filePath: string; // relative from srcOutDir
}): { newFilePath: string | null; html?: HtmlTransferResult } {
    return handleFileAsset({
        srcOutDir: opts.srcOutDir,
        srcFileDir: opts.srcFileDir,
        destOutDir: opts.destOutDir,
        destFileDir: opts.destFileDir,
        filePath: opts.filePath,
        useCollisionSuffix: true,
        sameDirSkip: false
    });
}

/**
 * filePath 付きノードを cut+cross-file 時にファイルを src → dest にコピー (元ファイルは削除しない — cleanup が管理)。
 * 同 dir なら no-op (元の filePath を返す)。
 * @deprecated Use handleFileAsset with useCollisionSuffix=false and sameDirSkip=true
 */
export function moveFileAsset(opts: {
    srcOutDir: string;
    srcFileDir: string;
    destOutDir: string;
    destFileDir: string;
    filePath: string;
}): { newFilePath: string | null; html?: HtmlTransferResult } {
    return handleFileAsset({
        srcOutDir: opts.srcOutDir,
        srcFileDir: opts.srcFileDir,
        destOutDir: opts.destOutDir,
        destFileDir: opts.destFileDir,
        filePath: opts.filePath,
        useCollisionSuffix: false,
        sameDirSkip: true
    });
}

/**
 * Generate unique filename preserving original name with collision suffix.
 * Examples: report.pdf, report-1.pdf, report-2.pdf
 * sprint 20260801-200307 (FR-DDX-02, TASK-04): 入口で basename 化 + 厳密名 `.`/`..` ガード。
 * 共有 export 版に防御を置くことで全 caller（editorProvider / notesEditorProvider の
 * Notes md 面 4 経路）が一律に守られる。global な `..` replace は正当な連続ドット名
 * （archive..tar.gz 等）を破壊するため使わない — path.basename() がディレクトリ成分を
 * 除去済みで、残る危険は厳密名 `.`/`..` のみ。
 */
export function generateUniqueFileNamePreserving(
    targetDir: string,
    originalName: string,
    opts?: { treatAsDir?: boolean }
): string {
    originalName = path.basename(String(originalName || 'file'));
    if (!originalName || originalName === '.' || originalName === '..') originalName = 'file';
    // FR-CFL-01（TASK-12・ユーザー裁定 2026-09-12）: **フォルダは拡張子と見ない**。
    // 既定では `assets.bak` の `.bak` が拡張子として切られ `assets-1.bak` になってしまう。
    // フォルダ名としては `assets.bak-1` が自然（採番ループ本体は共有し ext 判定だけ切り替える）。
    const ext = opts?.treatAsDir === true ? '' : path.extname(originalName);
    const baseName = ext ? path.basename(originalName, ext) : originalName;

    let candidate = originalName;
    let suffix = 0;

    while (fs.existsSync(path.join(targetDir, candidate))) {
        suffix++;
        candidate = `${baseName}-${suffix}${ext}`;
    }

    return candidate;
}

/**
 * md closure 複製エンジン（sprint 20260819-231621 TASK-03 — copyMdPasteAssets フェーズ B と
 * handlePageAssets mdLinks ブロックの逐語重複 ~35 行 × 2 を集約）。
 * closure 各 md を destMdDir へ uniquify 複製し、各複製 md の資産（画像/📎）を
 * destImage/FileDir へ複製 + 全リンクを dest 相対で書換える。
 * closure の収集（collectMdLinkClosure・syntheticRoot）と起点 md のリンク書換は
 * 呼び出し側の責務（返り値 closureNameMap を rewriteMdLinksInBody に渡す）。
 * @returns closureNameMap: srcAbs → destMdDir 基準の複製先相対パス（'/' 区切り）
 */
export function replicateMdClosureToDest(opts: {
    closure: string[];
    destMdDir: string;
    destImageDir: string;
    destFileDir: string;
    restrictSourceRoots?: string[]; // SEC-1: closure member の資産参照にも source containment を通す
    report?: MdPasteAssetReport;    // NFR-ACD-01: opt-in 複製結果報告
    /** spec 20261119-1746 C3: 📎 の HTML の参照先の containment（restrictSourceRoots が無いときに使う = 元 note の座標） */
    htmlSourceRoots?: string[];
    /** spec 20261119-1746: 📎 の HTML を運んだ結果の受け皿（opt-in） */
    htmlResults?: HtmlAssetOutcome[];
    /** spec 20261119-1746: 📎 の HTML の `<a href>` の先を運ぶか（'embedded' = 運ばず元を指す） */
    htmlFollowLinks?: 'all' | 'embedded';
    /** spec 20261208-1235-canvas-as-attachment D4: closure の md が持つキャンバス（`[[題]](x.canvas)`）も運ぶ文脈（無ければ運ばない） */
    canvasCtx?: MdCanvasCarryCtx;
}): Map<string, string> {
    const { closure, destMdDir, destImageDir, destFileDir } = opts;
    if (closure.length > 0) ensureDir(destMdDir);
    const closureNameMap = new Map<string, string>(); // srcAbs → destRelFromDestMdDir ('/' 区切り)
    const closureDestAbs = new Map<string, string>(); // srcAbs → destAbs
    for (const srcAbs of closure) {
        const uniqueName = generateUniqueFileNamePreserving(destMdDir, path.basename(srcAbs));
        const destAbs = path.join(destMdDir, uniqueName);
        try {
            fs.copyFileSync(srcAbs, destAbs);
        } catch {
            opts.report?.copyFailed.push(srcAbs);
            continue;
        }
        opts.report?.copied.push(srcAbs);
        closureNameMap.set(srcAbs, path.relative(destMdDir, destAbs).replace(/\\/g, '/'));
        closureDestAbs.set(srcAbs, destAbs);
    }
    // dest の images/ files/ は事前作成しない（FR-ACC-02「資産がある時のみ作成」— sprint 20260930-192647 TASK-08）。
    // closure md に資産が無いのに空 dir が残っていた。作成は copyAssetsAndRewriteForMd が実体をコピーする直前に行う。
    // closure md 群で 1 つの copier を共有（別 md が同名別画像を持っても連番退避で別ファイル化 = 1:1 所有権保証）。
    const closureImgCopier = makeUniqueImageCopier(destImageDir);
    for (const srcAbs of closure) {
        const destAbs = closureDestAbs.get(srcAbs);
        if (!destAbs) continue; // 複製失敗はスキップ
        const curSrcDir = path.dirname(srcAbs); // ★resolve 基準 = その md 自身の dir
        let body = '';
        try { body = fs.readFileSync(destAbs, 'utf8'); } catch { continue; }
        body = copyAssetsAndRewriteForMd(body, curSrcDir, destImageDir, destFileDir, destAbs, closureImgCopier, opts.restrictSourceRoots, opts.report,
            { sourceRoots: opts.htmlSourceRoots, results: opts.htmlResults, followLinks: opts.htmlFollowLinks });
        body = rewriteMdLinksInBody(body, curSrcDir, destMdDir, closureNameMap);
        // spec 20261208-1235 D4: closure の md が持つキャンバスも写す（その md の場所から解き、写した md の場所からの相対に）
        if (opts.canvasCtx) { body = carryCanvasLinksInMd(body, curSrcDir, path.dirname(destAbs), opts.canvasCtx); }
        try { fs.writeFileSync(destAbs, body, 'utf8'); } catch { /* ignore */ }
    }
    return closureNameMap;
}

// ─────────────────────────────────────────────────────────────────────────────
// 随伴転送（sprint 20260820-063902 / ADRL-ACC-1）
// md ファイルを資産（images / 📎files / subpage 再帰閉包）ごと dest 座標へ複製する adapter。
// 実体は copyMdPasteAssets（正典・無改造）— 座標指定だけでフラット⇄隣接（fv）レイアウト変換が
// 成立する。copy semantics（source 不触 — 移動の source 側処理は呼び出し面の責務 = 2 段構成）。
// ─────────────────────────────────────────────────────────────────────────────

export interface TransferCoords {
    sourceMdDir: string;
    sourceImageDir: string;
    sourceFileDir: string;
    destMdDir: string;
    destImageDir: string;
    destFileDir: string;
}

/** 座標半組（source/dest どちらか片側）。noteCoords / adjacentCoords / mdCoords が返す共通形 */
export interface CoordHalf { mdDir: string; imageDir: string; fileDir: string }

/** note フラット座標（共有 images//files/ + note 直下）。flat-layout 正典 resolver の束ね */
export function noteCoords(mainFolderAbs: string): CoordHalf {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const flatLayout = require('./flat-layout');
    return {
        mdDir: flatLayout.resolveMdRootDir(mainFolderAbs),
        imageDir: flatLayout.resolveMdImagesDir(mainFolderAbs),
        fileDir: flatLayout.resolveMdFilesDir(mainFolderAbs),
    };
}

/** 隣接座標（fv / md 隣の images//files/ — resolveImagesDirForMd と同型の dirname ベース） */
export function adjacentCoords(mdDirAbs: string): CoordHalf {
    return {
        mdDir: mdDirAbs,
        imageDir: path.join(mdDirAbs, 'images'),
        fileDir: path.join(mdDirAbs, 'files'),
    };
}

/** md 自身の座標半組（resolve*ForMd 正典 — flat note では共有 dir・legacy pages/ でも親共有 dir に解決） */
export function mdCoords(mdAbs: string): CoordHalf {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const flatLayout = require('./flat-layout');
    return {
        mdDir: path.dirname(mdAbs),
        imageDir: flatLayout.resolveImagesDirForMd(mdAbs),
        fileDir: flatLayout.resolveFilesDirForMd(mdAbs),
    };
}

/** source/dest の座標半組から TransferCoords を組む（半組の生成は noteCoords / adjacentCoords / mdCoords に一本化 — reviewer iter1 QUAL-1/DESIGN-1） */
export function makeTransferCoords(src: CoordHalf, dest: CoordHalf): TransferCoords {
    return {
        sourceMdDir: src.mdDir, sourceImageDir: src.imageDir, sourceFileDir: src.fileDir,
        destMdDir: dest.mdDir, destImageDir: dest.imageDir, destFileDir: dest.fileDir,
    };
}

/**
 * md ファイルを資産随伴で dest へ複製（FR-ACC-01）。
 * - 随伴内容・命名・closure 再帰は copyMdPasteAssets の既存挙動そのまま
 *   （画像 = copy-<ts>- prefix / 📎・closure md = 元名維持 + -N uniquify・参照リンクは書換のみ）
 * - dest の images//files/ は資産がある時のみ作成（正典挙動）
 * - throw = source 不在 / 書込失敗（呼び出し側の既存 catch 経路に乗せる — 新 message を足さない）
 */
export function transferMdWithAssets(
    srcMdAbs: string,
    coords: TransferCoords,
    preferredName?: string,
    // NFR-ACC-02b rev2: fv 起点移動は linkedfd root を追加 root として許容（linkedfd 内共有フォルダ運用の随伴）
    // NFR-ACD-01: report = opt-in 複製結果報告（削除フェーズの全成功判定に使う）
    // spec 20261119-1746: htmlResults = 📎 の HTML を運んだ結果の受け皿（opt-in。返り値の shape は変えない）
    // spec 20261207-1323（2026-12-08 追記）: bodyDigest = md 本体の「読んだ元」と「書いた写し」の大きさとハッシュの受け皿（opt-in —
    //   移動の後始末が、ゴミ箱の無い環境で元を完全に消す前に確かめる。moved-copy-check.verifyMovedCopy）
    opts?: { extraSourceRoots?: string[]; report?: MdPasteAssetReport; htmlResults?: HtmlAssetOutcome[]; htmlFollowLinks?: 'all' | 'embedded'; bodyDigest?: BodyDigest }
): { destMdPath: string; newName: string } {
    if (!fs.existsSync(srcMdAbs) || !fs.statSync(srcMdAbs).isFile()) {
        throw new Error(`transferMdWithAssets: source not found: ${srcMdAbs}`);
    }
    const raw = fs.readFileSync(srcMdAbs);
    const body = raw.toString('utf8');
    const { rewrittenMarkdown } = copyMdPasteAssets({
        markdown: body,
        sourceMdDir: coords.sourceMdDir,
        sourceImageDir: coords.sourceImageDir,
        sourceFileDir: coords.sourceFileDir,
        destImageDir: coords.destImageDir,
        destFileDir: coords.destFileDir,
        destMdDir: coords.destMdDir,
        // SEC-1: ディスク上の md 本文は非信頼入力 — 資産の読取は source 座標 3 dir（+ 呼び出し面が明示した追加 root）に contain する
        restrictSourceRoots: [coords.sourceMdDir, coords.sourceImageDir, coords.sourceFileDir, ...(opts?.extraSourceRoots || [])],
        report: opts?.report,
        htmlResults: opts?.htmlResults,
        htmlFollowLinks: opts?.htmlFollowLinks,
    });
    ensureDir(coords.destMdDir);
    const newName = generateUniqueFileNamePreserving(
        coords.destMdDir,
        path.basename(preferredName || path.basename(srcMdAbs))
    );
    const destMdPath = path.join(coords.destMdDir, newName);
    const out = Buffer.from(rewrittenMarkdown, 'utf8');
    fs.writeFileSync(destMdPath, out);
    // 読んだ元が UTF-8 として読みきれた（読み直すと同じバイト）ときだけ受け合う。読みきれない md は書き換えで元のバイトが
    // 変わる（U+FFFD）ので残さない = 確かめる側はバイトのコピーとして比べる（合わない = 元を残す）
    if (opts?.bodyDigest && Buffer.from(body, 'utf8').equals(raw)) {
        opts.bodyDigest.source = digestBuffer(raw);
        opts.bodyDigest.written = digestBuffer(out);
    }
    return { destMdPath, newName };
}

/**
 * file 実体コピーの正典（uniquify + copyFileSync — sprint 20260819-231621 TASK-01 で
 * notes-message-handler の module-local から export 移設。uniquify 正典の隣が置き場）。
 * 成功 = dst 絶対パス / 失敗 = null（元は無傷・例外は swallow — folder-view 系の既存契約を維持）。
 */
export function copyEntityWithUniquify(srcAbs: string, dstDirAbs: string, preferredName: string): string | null {
    try {
        const uniqueName = generateUniqueFileNamePreserving(dstDirAbs, preferredName);
        const dstAbs = path.join(dstDirAbs, uniqueName);
        fs.copyFileSync(srcAbs, dstAbs);
        if (!fs.existsSync(dstAbs)) { return null; }
        return dstAbs;
    } catch {
        return null;
    }
}

/**
 * file 実体を 1 つ運ぶ正典（spec 20261119-1746-html-asset-import）。HTML なら参照先ごと
 * （transferHtmlWithAssets — 画像 → dest.imageDir・ほか → dest.fileDir・URL 書き換え・containment）、
 * それ以外は copyEntityWithUniquify（dest.htmlDir へ uniquify コピー）。
 * dest.htmlDir = 実体そのものの置き場（note なら files/、実フォルダならそのフォルダ）。
 * 成功 = 運んだ先 / 失敗 = null（元は無傷・例外は swallow — copyEntityWithUniquify と同じ契約）。
 * html は HTML のときだけ結果（outside / failed / truncated を呼ぶ側が notifyHtmlAssetResults で知らせる）。
 */
export function copyFileEntity(
    srcAbs: string,
    dest: { htmlDir: string; imageDir: string; fileDir: string },
    preferredName: string,
    // bodyDigest = HTML 本体を書き換えて写したときの「読んだ元」「書いた写し」の受け皿（opt-in — transferHtmlWithAssets と同じ）
    opts?: { sourceRoots?: string[]; report?: MdPasteAssetReport; bodyDigest?: BodyDigest }
): { destAbs: string; newName: string; html: HtmlTransferResult | null } | null {
    if (isHtmlFileName(preferredName || srcAbs) || isHtmlFileName(srcAbs)) {
        try {
            // 空の root は落とす（realpath('') = cwd で containment が効かなくなる）
            const r = transferHtmlWithAssets(srcAbs, dest, { preferredName, sourceRoots: htmlRoots(opts?.sourceRoots || []), report: opts?.report, bodyDigest: opts?.bodyDigest });
            return { destAbs: r.destHtmlPath, newName: r.newName, html: r };
        } catch {
            return null;
        }
    }
    try { fs.mkdirSync(dest.htmlDir, { recursive: true }); } catch { /* copyEntityWithUniquify が失敗を返す */ }
    const d = copyEntityWithUniquify(srcAbs, dest.htmlDir, preferredName);
    return d ? { destAbs: d, newName: path.basename(d), html: null } : null;
}

/**
 * MD paste asset copy: extract image/file links from markdown, copy assets to dest, rewrite paths.
 * Used by MD editor copy/paste (side panel cross-outliner paste).
 */
export interface MdPasteAssetResult {
    rewrittenMarkdown: string;
}

/**
 * webview の resource URL 接頭辞を strip する。
 * cleanImageSrc が完全に剥がせなかったり、Turndown 経由の絶対 URL が
 * markdown に紛れた場合に「フルパス化」を防ぐため、複製前に正規化する。
 */
function stripWebviewUrlPrefixes(md: string): string {
    if (!md) return md;
    md = md.replace(/https:\/\/file\+\.vscode-resource\.vscode-cdn\.net/g, '');
    md = md.replace(/https:\/\/file%2B\.vscode-resource\.vscode-cdn\.net/g, '');
    md = md.replace(/vscode-resource:\/\//g, '');
    md = md.replace(/vscode-webview:\/\//g, '');
    return md;
}

/**
 * markdown から ![alt](url) / [📎...](url) / [text](*.md) を抽出する。
 * extractImagePaths と違い **絶対パス・http(s) URL も結果に含める** (copyMdPasteAssets が後段でコピー判断)。
 * - images: `![](url)`
 * - files:  `[📎 ...](url)` (添付ファイル指定)
 * - mdLinks: `[text](url)` で url が `.md` で終わるもの (📎 でも image でもない通常リンク)。両種別 (subpage `[[]]` + 参照 `[]`)
 * - mdLinkRefs: mdLinks を種別付き ({ url, isSubpage }) で返す。複製ゲート (collectMdLinkClosure) が subpage だけ follow するのに使う
 */
export function extractAllAssetRefs(md: string): {
    images: string[]; files: string[];
    mdLinks: string[];
    mdLinkRefs: { url: string; isSubpage: boolean }[];
} {
    const images = new Set<string>();
    const files = new Set<string>();
    const mdLinks = new Set<string>();
    const mdLinkRefs: { url: string; isSubpage: boolean }[] = [];
    if (!md) return { images: [], files: [], mdLinks: [], mdLinkRefs: [] };
    // images / files: 正典パーサ parseMarkdownLinks で抽出する（bugfix 2026-08-09:
    // 旧 regex `[^)\s"]+` はスペース入りファイル名 `files/my file.docx` にマッチせず
    // 複製から silent 脱落していた。パーサは括弧バランス走査でスペースを扱える）。
    // url 正規化は旧 regex と同一: trim → <>strip → 末尾 title strip → ?# 除去。
    const normalizeAssetUrl = (raw: string): string => {
        let u = (raw || '').trim().replace(/^<|>$/g, '');
        u = u.replace(/\s+["'][^"']*["']\s*$/, ''); // 末尾 title ("..." / '...') を除去
        return u.split(/[?#]/)[0];
    };
    for (const tok of parser.parseMarkdownLinks(md) as Array<{ kind: string; alt: string; url: string }>) {
        const url = normalizeAssetUrl(tok.url);
        if (!url) continue;
        if (/^(data:|https?:|file:)/i.test(url)) continue; // remote / data は除外
        if (tok.kind === 'image') {
            images.add(url);
        } else if (tok.kind === 'link' && (tok.alt || '').trim().indexOf('📎') === 0) {
            files.add(url);
        }
    }
    // mdLinks / mdLinkRefs: parser.parseMarkdownLinks で subpage 判別を一元化 (`[[]]` も拾う)
    // url 正規化: title strip (`[x](y.md "title")`) → クエリ/フラグメント除去
    const normalizeMdUrl = (raw: string): string => {
        let u = (raw || '').trim().replace(/^<|>$/g, '');
        u = u.replace(/\s+["'][^"']*["']\s*$/, ''); // 末尾 title ("..." / '...') を除去
        return u.split(/[?#]/)[0];
    };
    const seenRef = new Set<string>();
    for (const tok of parser.parseMarkdownLinks(md) as Array<{ kind: string; alt: string; url: string; isSubpage?: boolean }>) {
        if (tok.kind !== 'link') continue;
        const altTrim = (tok.alt || '').trim();
        if (altTrim.indexOf('📎') === 0) continue; // 📎 添付は files 側
        const url = normalizeMdUrl(tok.url);
        if (!url) continue;
        if (/^(data:|https?:|file:|fractal:)/i.test(url)) continue;
        if (url.startsWith('#')) continue; // anchor link
        const lower = url.toLowerCase();
        if (!lower.endsWith('.md') && !lower.endsWith('.markdown')) continue;
        mdLinks.add(url);
        const key = url + '|' + (tok.isSubpage ? '1' : '0');
        if (!seenRef.has(key)) { seenRef.add(key); mdLinkRefs.push({ url, isSubpage: !!tok.isSubpage }); }
    }
    return { images: Array.from(images), files: Array.from(files), mdLinks: Array.from(mdLinks), mdLinkRefs };
}

/**
 * md リンク url の正規化キー候補を返す（trim → `<>`strip → 末尾 title strip → `?#` 除去 + decode 両候補）。
 * flat-migrate の subpage 昇格 allowlist 構築側と、promoteMdLinksToSubpage の body 照合側が **同一実装**を通すことで
 * `![](images/a%20b.png)`（decode で一致・raw で不一致）や title 付き `[x](y.md "t")` の表現差を吸収する（M1-a）。
 */
export function normalizeMdLinkKeys(url: string): string[] {
    let u = (url || '').trim().replace(/^<|>$/g, '').replace(/\s+["'][^"']*["']\s*$/, '').split(/[?#]/)[0];
    const keys = [u];
    try { const d = decodeURIComponent(u); if (d !== u) keys.push(d); } catch { /* 不正 encode は raw のみ */ }
    return keys;
}

/**
 * 本文中のプレーン md リンク `[label](x.md)` を subpage marker `[[label]](x.md)` に昇格する。
 * - 既に `[[]]`（subpage）のものは触らない（冪等）。
 * - 画像 `![]()`・📎 添付・http/data/file/fractal/anchor は対象外。
 * - `onlyUrls` 指定時: normalizeMdLinkKeys(t.url) のいずれかが onlyUrls に含まれるリンクだけ昇格
 *   （FR-MG-13 = 条件付き昇格。同 stem・node/note 未参照の subpage だけを flat-migrate 側が allowlist で渡す）。
 * - `onlyUrls` 省略時: 全 .md リンクを昇格（後方互換。src では未使用だが他 caller・既存 TC 温存のため残す）。
 * flat-migrate が旧フォルダ note の md 本文に適用する（applyLinkUrlRewrites は url span しか置換できず括弧を足せないため新規）。
 */
export function promoteMdLinksToSubpage(body: string, onlyUrls?: Set<string>): string {
    if (!body) return body;
    const toks = parser.parseMarkdownLinks(body) as Array<{ kind: string; alt: string; url: string; isSubpage?: boolean; start: number; end: number }>;
    // end 降順で置換（index ズレ回避・parseInline と同じパターン）
    const targets = toks
        .filter((t) => t.kind === 'link' && !t.isSubpage)
        .filter((t) => {
            // title strip してから .md 判定
            const u = (t.url || '').replace(/\s+["'][^"']*["']\s*$/, '').split(/[?#]/)[0].toLowerCase();
            return (u.endsWith('.md') || u.endsWith('.markdown'))
                && !/^(https?:|data:|file:|fractal:)/i.test(t.url) && !t.url.startsWith('#');
        })
        .filter((t) => (t.alt || '').trim().indexOf('📎') !== 0) // 📎 添付は除外
        // ★FR-MG-13: onlyUrls 指定時は allowlist に一致する url だけ昇格（正規化キーで照合）
        .filter((t) => !onlyUrls || normalizeMdLinkKeys(t.url).some((k) => onlyUrls.has(k)))
        .sort((a, b) => b.end - a.end);
    let out = body;
    for (const t of targets) {
        const replacement = '[[' + t.alt + ']](' + t.url + ')';
        out = out.slice(0, t.start) + replacement + out.slice(t.end);
    }
    return out;
}

export function copyMdPasteAssets(opts: {
    markdown: string;
    sourceMdDir: string;
    sourceImageDir: string;
    sourceFileDir: string;
    destImageDir: string;
    destFileDir: string;
    destMdDir: string;
    /** SEC-1（reviewer iter1）: 指定時、解決済み資産参照が roots 配下でなければ複製しない（書換なし温存）。
     *  未指定 = 制限なし — clipboard paste 直接経路の「絶対パス入力でも複製」pin（cross-outliner /
     *  location-matrix spec）を壊さないための opt-in。ディスク上の md 本文を流す構造的操作
     *  （transferMdWithAssets 経由の Duplicate / D&D / Move）だけが指定する。 */
    restrictSourceRoots?: string[];
    /** NFR-ACD-01: opt-in 複製結果報告（未指定 = 従来どおり無記録・挙動不変） */
    report?: MdPasteAssetReport;
    /**
     * 起点 md の実パス（opt-in・sprint 20260901-075849 再オープン TASK-43 / ADRL-0110）。
     * 指定すると subpage closure の収集がこのパスを **visited の起点**にするため、subpage 側の
     * 「戻りリンク」（`b.md` → `[[a]](a.md)`）で**起点 md 自身を subpage として再複製しない**
     * （未指定 = 従来の synthetic root `__paste_root__.md` で byte 不変。paste 経路は起点がディスク上に無い）。
     * Import folder（`markdown-import.ts`）だけが渡す。
     */
    sourceMdAbs?: string;
    /** spec 20261119-1746: 📎 の HTML（subpage の 📎 を含む）を運んだ結果の受け皿（opt-in。呼ぶ側が 1 回だけ通知する） */
    htmlResults?: HtmlAssetOutcome[];
    /** spec 20261119-1746: 📎 の HTML の `<a href>` の先を運ぶか（同じ linkedfd の中では 'embedded'） */
    htmlFollowLinks?: 'all' | 'embedded';
    /**
     * spec 20261208-1235-canvas-as-attachment D4 / D8: md が持つキャンバス（`[[題]](x.canvas)`）の運び方。省略 = 複製（新しい id —
     * md のサブページの closure と同じ。元の note = sourceFileDir の 1 つ上、写す先 = destFileDir の 1 つ上 = note の直下）。
     * 渡せば 1 回の操作の中で共有する（同じキャンバスを 1 回だけ写す）。false = 運ばない（リンクも触らない）
     */
    canvasCtx?: MdCanvasCarryCtx | false;
}): MdPasteAssetResult {
    // spec 20261208-1235 D4: md が持つキャンバスの運び方（既定 = 複製。note = 添付の置き場の 1 つ上）
    const canvasCtx: MdCanvasCarryCtx | null = opts.canvasCtx === false ? null : (opts.canvasCtx || {
        srcNoteDir: path.dirname(path.resolve(opts.sourceFileDir || path.join(opts.sourceMdDir, 'files'))),
        dstNoteDir: path.dirname(path.resolve(opts.destFileDir || path.join(opts.destMdDir, 'files'))),
        mode: 'copy',
        carried: new Map(),
        taken: new Set(),
    });
    // Step 1: webview URL 接頭辞を strip して、後段が絶対パスとして扱えるようにする
    let rewrittenMarkdown = stripWebviewUrlPrefixes(opts.markdown);

    // spec 20261119-1746 C2 / C3: 📎 の HTML の参照先の containment。restrictSourceRoots があればそれ、
    // 無い paste 経路でも元 note の座標に閉じる（md の paste は絶対パスも運ぶが、HTML の本文は非信頼入力 — L-20260820-g09）
    const htmlSourceRoots = opts.restrictSourceRoots && opts.restrictSourceRoots.length > 0
        ? opts.restrictSourceRoots
        : htmlRoots([opts.sourceMdDir, opts.sourceImageDir, opts.sourceFileDir]);

    // Step 2: ![]() / [📎]() を全件抽出 (絶対パスも含める。extractImagePaths は絶対パスをスキップするので使わない)
    const refs = extractAllAssetRefs(rewrittenMarkdown);

    // MD-41 拡張: drawio.svg / drawio.png は ![]() 構文だが file 系（destFileDir）へ振り分ける
    const isDrawioAsset = (p: string): boolean => {
        const lower = (p || '').toLowerCase();
        return lower.endsWith('.drawio.svg') || lower.endsWith('.drawio.png');
    };
    const imagePaths = refs.images.filter((p: string) => !isDrawioAsset(p));
    const drawioImagePaths = refs.images.filter((p: string) => isDrawioAsset(p));

    // Extract file paths from markdown (📎 attached files)
    const filePaths = refs.files;

    // dest の images/ files/ は事前作成しない（FR-ACC-02 — 参照があっても実体が無ければ作らない）。
    // 各ループで実体の存在と roots の検査を通った直後に ensureDir する（TASK-09 / reviewer iter4 QUAL-4）。

    // Copy images with rename pattern: copy-{timestamp}-{originalName}
    // 1:1 所有権保証: 別 dir 同名の別実体は連番退避で別ファイル化・同一物理 src は 1 コピー集約。
    // basename 衝突 skip（旧 `if(!existsSync) skip`）は廃止（別 src が 1 枚目に畳まれるデータロスを防止）。
    const timestamp = Date.now();
    const imageRenameMap = new Map<string, string>();
    const copyImg = makeUniqueImageCopier(opts.destImageDir);

    for (const imagePath of imagePaths) {
        const srcAbsolute = path.resolve(opts.sourceMdDir, imagePath);
        if (!fs.existsSync(srcAbsolute)) {
            opts.report?.skipped.push(srcAbsolute);
            continue; // Skip missing files
        }
        if (!isRefUnderRoots(srcAbsolute, opts.restrictSourceRoots)) { opts.report?.skipped.push(srcAbsolute); continue; } // SEC-1
        ensureDir(opts.destImageDir);   // FR-ACC-02: 実体をコピーするときだけ作る

        const originalName = path.basename(imagePath);
        const destAbsolute = copyImg(path.resolve(srcAbsolute), `copy-${timestamp}-${originalName}`);
        // QUAL-1（reviewer iter1）: 画像 copier は失敗 swallow — report 指定時のみ実在検証
        if (opts.report) {
            if (!fs.existsSync(destAbsolute)) { opts.report.copyFailed.push(srcAbsolute); continue; }
            opts.report.copied.push(srcAbsolute);
        }

        // Calculate new relative path from destMdDir
        const newRelativePath = path.relative(opts.destMdDir, destAbsolute).replace(/\\/g, '/');
        imageRenameMap.set(imagePath, newRelativePath);
    }

    // MD-41 拡張: drawio asset を destFileDir にコピー（imageDir には保存しない）
    // TC-03 / TC-15: 衝突 suffix は多重拡張子の前 (foo-1.drawio.svg) — buildUniqueDrawioName を使用
    for (const drawioPath of drawioImagePaths) {
        const srcAbsolute = path.resolve(opts.sourceMdDir, drawioPath);
        if (!fs.existsSync(srcAbsolute)) { opts.report?.skipped.push(srcAbsolute); continue; }
        if (!isRefUnderRoots(srcAbsolute, opts.restrictSourceRoots)) { opts.report?.skipped.push(srcAbsolute); continue; } // SEC-1
        ensureDir(opts.destFileDir);   // FR-ACC-02: 実体をコピーするときだけ作る（drawio 画像は files/）
        const originalName = path.basename(drawioPath);
        const uniqueName = buildUniqueDrawioName(originalName, (n) =>
            fs.existsSync(path.join(opts.destFileDir, n))
        );
        const destAbsolute = path.join(opts.destFileDir, uniqueName);
        try {
            fs.copyFileSync(srcAbsolute, destAbsolute);
        } catch {
            opts.report?.copyFailed.push(srcAbsolute);
            continue;
        }
        opts.report?.copied.push(srcAbsolute);
        const newRelativePath = path.relative(opts.destMdDir, destAbsolute).replace(/\\/g, '/');
        imageRenameMap.set(drawioPath, newRelativePath);
    }

    // Rewrite image paths in markdown（whole-link-target: 部分文字列誤置換を防ぐ。TASK-05）
    rewrittenMarkdown = applyLinkUrlRewrites(rewrittenMarkdown, imageRenameMap);

    // Copy files with original name + collision suffix
    const fileRenameMap = new Map<string, string>();

    for (const filePath of filePaths) {
        const srcAbsolute = path.resolve(opts.sourceMdDir, filePath);
        if (!fs.existsSync(srcAbsolute)) {
            opts.report?.skipped.push(srcAbsolute);
            continue; // Skip missing files
        }
        if (!isRefUnderRoots(srcAbsolute, opts.restrictSourceRoots)) { opts.report?.skipped.push(srcAbsolute); continue; } // SEC-1
        ensureDir(opts.destFileDir);   // FR-ACC-02: 実体をコピーするときだけ作る

        if (isHtmlFileName(srcAbsolute)) {
            // spec 20261119-1746 C2: 📎 の HTML は参照先ごと md と同じ座標へ（HTML → destFileDir、画像 → destImageDir）
            const d = transferMdAttachedHtml(srcAbsolute, opts.destImageDir, opts.destFileDir, htmlSourceRoots, opts.report, opts.htmlResults, opts.htmlFollowLinks);
            if (d) { fileRenameMap.set(filePath, path.relative(opts.destMdDir, d).replace(/\\/g, '/')); }
            continue;
        }

        const originalName = path.basename(filePath);
        const uniqueName = generateUniqueFileNamePreserving(opts.destFileDir, originalName);
        const destAbsolute = path.join(opts.destFileDir, uniqueName);

        // Copy file
        try {
            fs.copyFileSync(srcAbsolute, destAbsolute);
        } catch {
            opts.report?.copyFailed.push(srcAbsolute);
            continue; // Skip on error
        }
        opts.report?.copied.push(srcAbsolute);

        // Calculate new relative path from destMdDir
        const newRelativePath = path.relative(opts.destMdDir, destAbsolute).replace(/\\/g, '/');
        fileRenameMap.set(filePath, newRelativePath);
    }

    // Rewrite file paths in markdown（whole-link-target。TASK-05）
    rewrittenMarkdown = applyLinkUrlRewrites(rewrittenMarkdown, fileRenameMap);

    // mdLinks: [text](*.md) 通常リンク → **自note内は再帰複製**、外部は相対パス書換のみ。
    // md-link-recursive-copy (2026-07-07): 収集フェーズ（closure）→ 複製フェーズ（per-md 書換）の 2 パス。
    // 起点は webview 文字列（opts.markdown = rewrittenMarkdown の元）なので、
    // synthetic root abs（sourceMdDir 直下）を使い rootBody を渡して closure を収集する。
    // 起点の実パスが分かる呼び出し面（Import folder）は実パスを visited 起点にする（循環の戻りリンクで起点を再複製しない）。
    const rootAbsForClosure = opts.sourceMdAbs ? path.resolve(opts.sourceMdAbs) : path.join(opts.sourceMdDir, '__paste_root__.md');
    const { closure } = collectMdLinkClosure(rootAbsForClosure, opts.sourceMdDir, opts.markdown);

    // closure 複製（uniquify 予約 → 複製 → 資産複製 + リンク書換）はエンジンに集約（TASK-03）。
    const closureNameMap = replicateMdClosureToDest({
        closure, destMdDir: opts.destMdDir, destImageDir: opts.destImageDir, destFileDir: opts.destFileDir,
        restrictSourceRoots: opts.restrictSourceRoots,
        report: opts.report,
        htmlSourceRoots, htmlResults: opts.htmlResults, htmlFollowLinks: opts.htmlFollowLinks, // spec 20261119-1746 C3
        canvasCtx: canvasCtx ?? undefined,   // spec 20261208-1235 D4: closure の md のキャンバスも
    });

    // 起点 md（rewrittenMarkdown）の md-link 書換のみ呼び出し側で実施
    //（起点の画像/添付は上で処理済み — closure 内→dest 相対 / external→dest からの相対）。
    rewrittenMarkdown = rewriteMdLinksInBody(
        rewrittenMarkdown, opts.sourceMdDir, opts.destMdDir, closureNameMap,
    );
    // spec 20261208-1235 D4 / D8: 起点の md が持つキャンバス（`[[題]](x.canvas)`）を写してリンクを書き換える（ふつうのリンクは元を指す）
    if (canvasCtx) { rewrittenMarkdown = carryCanvasLinksInMd(rewrittenMarkdown, opts.sourceMdDir, opts.destMdDir, canvasCtx); }

    return { rewrittenMarkdown };
}

// ─────────────────────────────────────────────────────────────────────────────
// outliner node リスト → md editor paste の添付複製 (sprint 20260727-124904 / ADRL-0001)
// FR-NP-02..04: nodes (OutlinerClipboardStore 由来) からインデント md リストを組み立て、
//   - isPage node → page md を dirname(destMd) に複製 + 行末に subpage リンク [[title]](<id>.md)
//   - filePath node → destFilesDir に複製 + 行末に [📎 name](<相対>)
//   - images node → destImagesDir に複製 + 直後行に ![](<相対>)
// 既存プリミティブ (handlePageAssets / handleFileAsset) を再利用。1:1 所有 (NFR-NP-04)。
// ─────────────────────────────────────────────────────────────────────────────

/** subpage リンクラベルのサニタイズ (markdown-link-parser の [[label]] は `]` 単体で切れる制約。
 *  clipper-core.sanitizeSubpageTitle と同規約: `]`→`］` / `[`→`［` / 改行→空白 / 空→(untitled)) */
export function sanitizeSubpageLabel(title: string): string {
    const t = String(title || '').replace(/[\r\n]+/g, ' ').trim();
    if (!t) return '(untitled)';
    return t.replace(/\]/g, '］').replace(/\[/g, '［');
}

export interface OutlinerPasteNode {
    text: string;
    level: number;
    isPage?: boolean;
    pageId?: string | null;
    images?: string[];
    filePath?: string | null;
    /** spec 20261208-1235-canvas-as-attachment D5: ノードのキャンバス（元の note の直下の `<canvasId>.canvas` — srcOutDir の中） */
    canvasId?: string | null;
}

export function buildOutlinerNodesPasteMd(opts: {
    nodes: OutlinerPasteNode[];
    srcOutDir: string;
    srcPagesDir: string;
    srcFileDir: string;
    destMdPath: string;      // 貼り付け先 md の絶対パス (subpage md は dirname に置く)
    destFilesDir: string;    // resolveFilesDirForMd(destMdPath)
    destImagesDir: string;   // resolveImagesDirForMd(destMdPath)
    generatePageId?: () => string; // テスト注入用 (default: crypto.randomUUID)
    /**
     * W9: 同じ note の中への cut（移動）。呼び出し側が「cut で、同じ note で、linkedfd の境界をまたがない」と
     * 判定したときだけ true にする（outliner → outliner の cut と同じ規約: 同じ dir なら実体はそのまま参照、
     * dir が違えば名前を保って置く。元の実体は消さない = Clean Notes が回収）。false / 省略 = 従来どおり複製。
     */
    isCut?: boolean;
    /** spec 20261119-1746: file 添付・page md の 📎 の HTML を運んだ結果の受け皿（opt-in） */
    htmlResults?: HtmlAssetOutcome[];
}): { markdown: string } {
    const destMdDir = path.dirname(opts.destMdPath);
    const isCut = !!opts.isCut;
    const genId = opts.generatePageId
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        || (() => (require('crypto') as typeof import('crypto')).randomUUID());
    const lines: string[] = [];
    // spec 20261208-1235-canvas-as-attachment D8: ノードのキャンバスの写し先（貼り付け先の md の note の直下 — D1）と、この貼り付けで写した id
    const canvasDstNote = canvasNoteDirForMd(opts.destMdPath);
    const canvasTaken = new Set<string>();

    for (const node of opts.nodes || []) {
        const indent = '  '.repeat(Math.max(0, node.level || 0));
        const plainText = String(node.text || '').replace(/\n/g, ' ');
        let line = `${indent}- ${plainText}`;

        // (a) page md → 複製 + subpage リンク (FR-NP-02)
        if (node.isPage && node.pageId) {
            const srcMd = path.join(opts.srcPagesDir, `${node.pageId}.md`);
            if (isCut && fs.existsSync(srcMd)) {
                // W9: cut = 移動。同じ dir ならその md をそのまま指す（newPageId=null + sameDirSkip は
                // outliner → outliner の cut（handlePageAssetsCross）と同じ呼び方）
                handlePageAssets({
                    srcOutDir: opts.srcOutDir,
                    srcPagesDir: opts.srcPagesDir,
                    destOutDir: destMdDir,
                    destPagesDir: destMdDir,
                    pageId: node.pageId,
                    newPageId: null,
                    nodeImages: node.images || [],
                    sameDirSkip: path.resolve(opts.srcPagesDir) === path.resolve(destMdDir),
                    htmlResults: opts.htmlResults,
                });
                line = `${indent}- [[${sanitizeSubpageLabel(node.text)}]](${node.pageId}.md)`;
            } else if (fs.existsSync(srcMd)) {
                const newPageId = genId();
                // handlePageAssets が md 複製 + 本文参照 images/files の再帰複製 + リンク書換を行う
                // (destPagesDir = destMdDir: 新規 subpage md は「dirname(対象 md)」に置く —
                //  ADRL-0018 decision 4。note 直下固定は禁止)
                handlePageAssets({
                    srcOutDir: opts.srcOutDir,
                    srcPagesDir: opts.srcPagesDir,
                    destOutDir: destMdDir,
                    destPagesDir: destMdDir,
                    pageId: node.pageId,
                    newPageId: newPageId,
                    nodeImages: node.images || [],
                    htmlResults: opts.htmlResults,
                });
                // 改善2 (手動検収): label = nodetext なので素の text を繰り返さずリンクのみにする
                line = `${indent}- [[${sanitizeSubpageLabel(node.text)}]](${newPageId}.md)`;
            } else {
                // 参照切れ: リンクなしで行は残す (FR-NP-02。paste 全体は失敗させない)
                console.warn(`[buildOutlinerNodesPasteMd] page md not found: ${srcMd}`);
            }
        }

        // (a') spec 20261208-1235 D5 / D8: ノードのキャンバス → md のキャンバス `[[題]](<id>.canvas)`（page と同じ規則: cut で同じ note =
        //      そのキャンバスをそのまま指す / それ以外 = 新しい id で写す — 画像・ファイルも）。1 つのノードにはページかキャンバスのどちらか
        const nodeCanvas = (node.isPage && node.pageId) ? null : nodeCanvasIdOf(node);
        if (nodeCanvas) {
            const r = carryNodeCanvas({ srcNoteDir: opts.srcOutDir, dstNoteDir: canvasDstNote, canvasId: nodeCanvas, isCut, taken: canvasTaken });
            if (r.canvasId) {
                const canvasAbs = path.join(canvasDstNote, `${r.canvasId}.canvas`);
                const label = sanitizeSubpageLabel(node.text || readCanvasTitle(canvasAbs));
                line = `${indent}- [[${label}]](${relCanvasUrl(destMdDir, canvasAbs)})`;
            } else {
                // 参照切れ: リンクなしで行は残す（page と同じ — 貼り付け全体は失敗させない）
                console.warn(`[buildOutlinerNodesPasteMd] canvas not found: ${nodeCanvas}`);
            }
        }

        // (b) ファイル添付 → 複製 + 📎 リンク (FR-NP-03)
        if (node.filePath) {
            // W9: cut = 移動。同じ files/ なら実体をそのまま指す（handleFileAssetCross の cut と同じ呼び方）
            const sameFileDir = isCut && path.resolve(opts.srcFileDir) === path.resolve(opts.destFilesDir);
            const r = handleFileAsset({
                srcOutDir: opts.srcOutDir,
                srcFileDir: opts.srcFileDir,
                destOutDir: destMdDir,
                destFileDir: opts.destFilesDir,
                filePath: node.filePath,
                // 実体をそのまま指すのは同じ files/ のときだけ。files/ が違えば cut でも複製になるので、
                // 先に同名の別ファイルがあっても上書きも流用もしない（uniquify = copy と同じ）
                useCollisionSuffix: !sameFileDir,
                sameDirSkip: sameFileDir,
                // spec 20261119-1746 C1: HTML の参照先の画像は貼り付け先 md の images/（export bundle では bundle の images/）
                destImageDir: opts.destImagesDir,
            });
            if (r.html) { opts.htmlResults?.push({ name: path.basename(node.filePath), result: r.html }); }
            if (sameFileDir && !fs.existsSync(path.resolve(opts.srcOutDir, node.filePath))) { r.newFilePath = null; }
            if (r.newFilePath) {
                // sameDirSkip は元の filePath（.out 基準）をそのまま返すので、そのときは .out の dir から解決する
                const abs = path.isAbsolute(r.newFilePath)
                    ? r.newFilePath
                    : path.resolve(sameFileDir ? opts.srcOutDir : destMdDir, r.newFilePath);
                const rel = path.relative(destMdDir, abs).replace(/\\/g, '/');
                // 改善2: nodetext をリンクテキストに使い、素の text の繰り返しを避ける
                // (page 添付と併存する場合は line が既にリンク化済みなので append)
                if ((node.isPage && node.pageId) || nodeCanvas) {
                    line += ` [📎 ${path.basename(abs)}](${rel})`;
                } else {
                    line = `${indent}- [📎 ${plainText || path.basename(abs)}](${rel})`;
                }
            } else {
                console.warn(`[buildOutlinerNodesPasteMd] attached file not found: ${node.filePath}`);
            }
        }

        lines.push(line);

        // (c) node 直付き画像 (非 page) → 複製 + 画像行 (FR-NP-04)。
        //     page node の images は handlePageAssets が処理済みなので対象外。
        if (!node.isPage && node.images && node.images.length) {
            for (const ref of node.images) {
                const srcImg = resolveSourceImage(ref, opts.srcOutDir, opts.srcPagesDir);
                if (!srcImg) {
                    console.warn(`[buildOutlinerNodesPasteMd] node image not found: ${ref}`);
                    continue;
                }
                if (isCut && path.resolve(path.dirname(srcImg)) === path.resolve(opts.destImagesDir)) {
                    // W9: cut = 移動。同じ images/ ならその画像をそのまま指す
                    lines.push(`${indent}  ![](${path.relative(destMdDir, srcImg).replace(/\\/g, '/')})`);
                    continue;
                }
                ensureDir(opts.destImagesDir);   // FR-ACC-02: 実体をコピーするときだけ作る
                // 1:1 所有: 常に新実体 (衝突時 uniquify)
                const destName = generateUniqueFileNamePreserving(opts.destImagesDir, path.basename(srcImg));
                try { fs.copyFileSync(srcImg, path.join(opts.destImagesDir, destName)); } catch { continue; }
                const rel = path.relative(destMdDir, path.join(opts.destImagesDir, destName)).replace(/\\/g, '/');
                lines.push(`${indent}  ![](${rel})`);
            }
        }
    }

    return { markdown: lines.join('\n') + '\n' };
}

/**
 * pasteOutlinerNodesWithAssets の host 側共通処理 (4 provider から呼ばれる)。
 * OutlinerClipboardStore からソース dir + nodes を取得し、buildOutlinerNodesPasteMd で
 * 複製 + md 組み立て。Store miss 時は fallbackNodes (webview 検知用 nodes) から
 * リストのみ (添付リンクなし) を組む — エラーにしない (ADRL-0001 Consequences)。
 * 戻り値の markdown を呼び出し側が pasteWithAssetCopyResult で postback する。
 */
export function runOutlinerNodesPaste(opts: {
    plainText: string;
    fallbackNodes: OutlinerPasteNode[];
    destMdPath: string;
    // 循環 import 回避のため Store は呼び出し側から関数注入
    getClipboard: (plainText: string) => {
        nodes: OutlinerPasteNode[];
        sourcePagesDirPath: string;
        sourceFileDirPath: string;
        sourceOutDir: string;
        sourceOutFilePath?: string;
        isCut?: boolean;
    } | null;
    destFilesDir: string;
    destImagesDir: string;
    /** W9: 貼り付け元が cut か（webview の clipboard メタ）。真実は Store の isCut と両方が真のときだけ（resolveCrossPasteCut） */
    isCut?: boolean;
    /** W9: 同じ note の中で、linkedfd の境界もまたがないか（呼び出し側の host が決める）。偽なら cut でも複製 */
    canMove?: (store: { sourceOutDir: string; sourceOutFilePath?: string }) => boolean;
    /** W9: 移動として貼ったら呼ぶ（Store の cut を消費する = 2 回目の貼り付けは複製にして、同じ実体を 2 か所が指さないようにする） */
    onCutConsumed?: () => void;
}): { markdown: string; moved?: boolean; html?: HtmlAssetOutcome[] } {
    const store = opts.getClipboard(opts.plainText);
    if (!store) {
        // fallback: 添付なしリストのみ (複製はソース dir が不明なため不可)
        const lines = (opts.fallbackNodes || []).map(n =>
            `${'  '.repeat(Math.max(0, n.level || 0))}- ${String(n.text || '').replace(/\n/g, ' ')}`);
        return { markdown: lines.join('\n') + '\n' };
    }
    const storeIsCut = !!store.isCut;
    const moved = resolveCrossPasteCut(!!opts.isCut, storeIsCut).effectiveIsCut
        && (typeof opts.canMove === 'function' ? opts.canMove(store) : false);
    const html: HtmlAssetOutcome[] = []; // spec 20261119-1746: 呼ぶ側が 1 回だけ notifyHtmlAssetResults(html) する
    const r = buildOutlinerNodesPasteMd({
        nodes: store.nodes,
        srcOutDir: store.sourceOutDir,
        srcPagesDir: store.sourcePagesDirPath,
        srcFileDir: store.sourceFileDirPath,
        destMdPath: opts.destMdPath,
        destFilesDir: opts.destFilesDir,
        destImagesDir: opts.destImagesDir,
        isCut: moved,
        htmlResults: html,
    });
    if (moved && typeof opts.onCutConsumed === 'function') { opts.onCutConsumed(); }
    return { markdown: r.markdown, moved, html };
}

/**
 * outliner node subtree の Export bundle core (FR-EB-03/04/05)。
 * <dest>/<nodeId>/ を作成し <nodeId>.md + page md 複製 + files/ を出力。
 * node 直付き画像 (node.images) はここで [] に強制して無視する (FR-EB-04 単一施行点。
 * page md 本文参照画像は handlePageAssets が images/ に複製する = 「page md 添付」の一部)。
 * dialog は呼び出し側 (export-bundle-host)。dest 確定後にのみ呼ぶこと (NFR-04)。
 */
export function runOutlinerNodesExportBundle(opts: {
    nodeId: string;
    nodes: OutlinerPasteNode[];
    srcOutDir: string;
    srcPagesDir: string;
    srcFileDir: string;
    dest: string;                      // ダイアログで選択済みの出力先フォルダ
    generatePageId?: () => string;     // テスト注入
}): { ok: boolean; bundleDir?: string; error?: string; html?: HtmlAssetOutcome[] } {
    try {
        // nodeId は webview message 経由 (.out から verbatim ロード = 外部由来になりうる) で
        // 信頼境界を越えるため、path に使う前に basename 化して traversal を遮断する
        // (通常の node id 't...'/'n...' 形式には no-op)。空/./.. は generic 名にフォールバック。
        const safeName = path.basename(String(opts.nodeId || ''));
        const base = (!safeName || safeName === '.' || safeName === '..') ? 'export' : safeName;

        // FR-EB-05: <dest>/<nodeId>/ 衝突時サフィックス (md-export-core uniqueDir と同パターン)
        let cand = base;
        let i = 1;
        while (fs.existsSync(path.join(opts.dest, cand))) { cand = `${base}-${i++}`; }
        const bundleDir = path.join(opts.dest, cand);
        fs.mkdirSync(bundleDir, { recursive: true });

        // FR-EB-04: node 直付き画像は無視 (単一施行点)
        const stripped = (opts.nodes || []).map(n => ({ ...n, images: [] as string[] }));

        const destMdPath = path.join(bundleDir, `${base}.md`);
        const html: HtmlAssetOutcome[] = [];
        const r = buildOutlinerNodesPasteMd({
            nodes: stripped,
            srcOutDir: opts.srcOutDir,
            srcPagesDir: opts.srcPagesDir,
            srcFileDir: opts.srcFileDir,
            destMdPath: destMdPath,                         // dirname = bundleDir → page md は bundleDir 直下 (FR-EB-03)
            destFilesDir: path.join(bundleDir, 'files'),    // file 添付 → files/
            // 非 page 画像は stripped で不発。page 本文画像は handlePageAssets 側。
            // spec 20261119-1746 E1: file node の HTML が参照する画像もここ（bundle の中で閉じる）
            destImagesDir: path.join(bundleDir, 'images'),
            generatePageId: opts.generatePageId,
            htmlResults: html,
        });
        fs.writeFileSync(destMdPath, r.markdown);
        return { ok: true, bundleDir, html };
    } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
}

/**
 * FR-XP-01 (sprint 20260808-000219): pasteWithAssetCopy の宛先 md 解決 seam。
 * sidepanel 経路は message.sidePanelFilePath が畳まれているのでそれを使い、
 * main md 経路（sidePanelFilePath なし）は host が知る自 document のパスに fallback する。
 * 従来は sidePanelFilePath 必須ガードで main md paste が silent no-op だった
 * （notes-host-bridge.js:265-276 の pasteOutlinerNodesWithAssets override と同型の穴）。
 * pure 関数（fs/vscode 非依存）— unit から直接 require して behavioral 検証する。
 */
export function resolvePasteWithAssetCopyDest(
    sidePanelFilePath: string | undefined | null,
    documentFsPath: string | undefined | null
): string | null {
    if (sidePanelFilePath) return sidePanelFilePath;
    if (documentFsPath) return documentFsPath;
    return null;
}

// ─────────────────────────────────────────────────────────────────────────────
// md 範囲選択 copy → outliner paste の添付 node 化 + asset 複製
// (sprint 20260808-000219 FR-XP-02 / ADRL-md-paste-transport「単一 postback」)
// webview (outliner.js handleNodePaste) が text/x-any-md + context を host へ送り
// (pasteMdIntoOutliner)、host が本関数で複製 + 行→node 変換を一括実行して
// pasteMdIntoOutlinerResult で確定 node 配列を返す。per-line cross message
// (updateNodeFilePath 等の placeholder 上書き postback) は使わない。
// ─────────────────────────────────────────────────────────────────────────────

interface MdLinkToken { kind: string; alt: string; url: string; isSubpage?: boolean; start: number; end: number }

/**
 * md のリンク token 1 個を 画像 / 📎 file / subpage に分ける（それ以外 = null）。
 * runMdIntoOutlinerPaste の行分類と W11 の extractMdClipFileLinks が共有する（判定を 2 か所に書かない）。
 */
function classifyMdLinkToken(t: MdLinkToken): { kind: 'image' | 'file' | 'subpage' | 'canvas'; alt: string; url: string } | null {
    const url = (t.url || '').trim().replace(/^<|>$/g, '').split(/[?#]/)[0];
    if (!url) return null;
    const altTrim = (t.alt || '').trim();
    if (t.kind === 'image') return { kind: 'image', alt: altTrim, url };
    if (t.isSubpage && url.toLowerCase().endsWith('.md')) return { kind: 'subpage', alt: altTrim, url };
    // spec 20261208-1235-canvas-as-attachment D4: `[[題]](x.canvas)` = md が持つキャンバス（サブページと同じ形）
    if (t.isSubpage && url.toLowerCase().endsWith('.canvas')) { return { kind: 'canvas', alt: altTrim, url }; }
    if (altTrim.indexOf('📎') === 0) return { kind: 'file', alt: altTrim.replace(/^📎\s*/, ''), url };
    return null;
}

/**
 * W11: md の clipboard（text/x-any-md）から 📎 file / subpage リンクを**文書順に**取り出す。
 * 間の文字・画像は運ばない（範囲選択の中のファイル参照だけが行き先へ行く = 複数選択 D&D と同じ決め）。
 * @returns `{ kind, href, title }`（href は元 md の dir 基準の相対のまま。解決と containment は呼び出し側）
 */
export function extractMdClipFileLinks(md: string): { kind: 'file' | 'subpage' | 'canvas'; href: string; title: string }[] {
    const out: { kind: 'file' | 'subpage' | 'canvas'; href: string; title: string }[] = [];
    const toks = parser.parseMarkdownLinks(String(md || '')) as MdLinkToken[];
    for (const t of toks) {
        const c = classifyMdLinkToken(t);
        if (!c || c.kind === 'image') { continue; }
        out.push({ kind: c.kind, href: c.url, title: c.alt });
    }
    return out;
}

export interface MdOutlinerPasteNode {
    text: string;
    level: number;
    images?: string[];
    filePath?: string;
    isPage?: boolean;
    pageId?: string;
    /** spec 20261208-1235-canvas-as-attachment D8: 行全体が `[[題]](x.canvas)` → キャンバスのノード（note の直下の `<canvasId>.canvas`） */
    canvasId?: string;
}

/**
 * FR-XP-02: md テキストを outliner node 記述の配列に変換する。
 * - 実体複製は copyMdPasteAssets（既存エンジン・無変更）に委譲し、書換済み md の
 *   行を分類する: 行全体が画像リンク → 画像 node / 行全体が 📎 → file 添付 node /
 *   行全体が subpage [[t]](x.md) → page node（pageId = 複製後 md の stem）/ それ以外 → text node
 * - cut + sameOutliner（sourceCtx と dest の imageDir+fileDir 文字列一致 = editor.js:18611 の
 *   分岐と同一規則）は複製せず参照そのまま node 化（同一 note 内 move セマンティクス）。
 * - source 実体は消さない（orphan → cleanup 回収。cut の統一規約）。
 * pure 寄り関数（fs は copyMdPasteAssets 経由のみ）— unit から直接 require して behavioral 検証。
 */
export function runMdIntoOutlinerPaste(opts: {
    mdText: string;
    sourceContext: { imageDir: string; fileDir: string; mdDir: string };
    isCut: boolean;
    destOutDir: string;
    destPagesDir: string;
    destImagesDir: string;
    destFilesDir: string;
    /** spec 20261119-1746 N9: 📎 の HTML を運んだ結果の受け皿（opt-in） */
    htmlResults?: HtmlAssetOutcome[];
    /**
     * spec 20261216-0102-mcp-remaining-parity: copyMdPasteAssets の SEC-1 と同じ — 渡せば、この下にある参照だけを写す（MCP の fractal_modify
     * paste は md のフォルダ・その images / files に閉じる。画面の貼り付けは渡さない = 今までどおり）
     */
    restrictSourceRoots?: string[];
    /** spec 20261216-0102: 写した参照の元の絶対パス（opt-in — copyMdPasteAssets の report。MCP が秘密の置き場のファイルを断るのに使う） */
    report?: MdPasteAssetReport;
}): { nodes: MdOutlinerPasteNode[] } {
    // SEC-4 (reviewer): sourceContext は OS クリップボード由来の外部入力。
    // 3 フィールドが string でなければ複製せずプレーンテキスト扱い（型ガード）。
    const ctx = opts.sourceContext;
    if (!ctx || typeof ctx.imageDir !== 'string' || typeof ctx.fileDir !== 'string' || typeof ctx.mdDir !== 'string') {
        opts = { ...opts, isCut: true, sourceContext: { imageDir: opts.destImagesDir, fileDir: opts.destFilesDir, mdDir: opts.destPagesDir } };
    }
    const sameOutliner = !!opts.sourceContext
        && opts.sourceContext.imageDir === opts.destImagesDir
        && opts.sourceContext.fileDir === opts.destFilesDir;

    let body = opts.mdText || '';
    if (!(opts.isCut && sameOutliner)) {
        // copy / cross-cut: 実体を dest note へ複製しリンクを書換（既存エンジン流用）
        const r = copyMdPasteAssets({
            markdown: body,
            sourceMdDir: opts.sourceContext.mdDir,
            sourceImageDir: opts.sourceContext.imageDir,
            sourceFileDir: opts.sourceContext.fileDir,
            destImageDir: opts.destImagesDir,
            destFileDir: opts.destFilesDir,
            destMdDir: opts.destPagesDir,
            htmlResults: opts.htmlResults,
            ...(opts.restrictSourceRoots ? { restrictSourceRoots: opts.restrictSourceRoots } : {}),
            ...(opts.report ? { report: opts.report } : {}),
        });
        body = r.rewrittenMarkdown;
    }

    // 行→node 変換。インデント規則は outliner.js pasteNodesFromText の外部経路と同一
    // （タブ / 2〜4 スペース = 1 レベル・空行スキップ・先頭バレット除去）。
    // リンク相対パスは destPagesDir 基準（copyMdPasteAssets の destMdDir）なので、
    // node.images / node.filePath は destOutDir 基準に付け替える。
    const toOutRel = (rel: string): string => {
        const abs = path.resolve(opts.destPagesDir, rel);
        return path.relative(opts.destOutDir, abs).replace(/\\/g, '/');
    };

    // 行全体が単一リンクか（bugfix 2026-08-09: 旧 regex `[^)\s"]+` はスペース入り
    // ファイル名にマッチせず、docx がテキスト node に落ちてリンク切れになった。
    // 正典パーサで解析し「行 == リンクトークン 1 個」を判定する）。
    const classifyLine = (content: string): { kind: 'image' | 'file' | 'subpage' | 'canvas'; alt: string; url: string } | null => {
        const toks = parser.parseMarkdownLinks(content) as MdLinkToken[];
        if (toks.length !== 1) return null;
        const t = toks[0];
        if (t.start !== 0 || t.end !== content.length) return null; // 行内混在はテキスト node
        return classifyMdLinkToken(t);
    };

    const nodes: MdOutlinerPasteNode[] = [];
    for (const rawLine of body.split('\n')) {
        let j = 0;
        let level = 0;
        let sawTab = false;
        while (j < rawLine.length) {
            if (rawLine[j] === '\t') { level++; j++; sawTab = true; }
            else if (rawLine[j] === ' ' && !sawTab) {
                let spaces = 0;
                while (j < rawLine.length && rawLine[j] === ' ') { spaces++; j++; }
                level += Math.max(1, Math.round(spaces / 2));
            } else { break; }
        }
        let content = rawLine.substring(j).replace(/^(?:[-*+]|\d+\.)[ \t]+/, '').trim();
        if (content === '') continue;

        const cls = classifyLine(content);
        if (cls && cls.kind === 'image') {
            nodes.push({ text: cls.alt, level, images: [toOutRel(cls.url)] });
        } else if (cls && cls.kind === 'file') {
            nodes.push({ text: cls.alt, level, filePath: toOutRel(cls.url) });
        } else if (cls && cls.kind === 'subpage') {
            const stem = path.basename(cls.url, '.md');
            nodes.push({ text: cls.alt, level, isPage: true, pageId: stem });
        } else if (cls && cls.kind === 'canvas') {
            // spec 20261208-1235 D8: md のキャンバス → キャンバスのノード。リンクは destPagesDir 基準（写した先 / cut + 同じ outliner は元）。
            // ノードが指せるのは note の直下のキャンバスだけ（それ以外 — 写せなかった・note の外 — は文字のノード）
            const abs = path.resolve(opts.destPagesDir, decodeURIComponentSafe(cls.url));
            const cid = canvasIdInNoteRoot(abs, opts.destOutDir);
            if (cid && fs.existsSync(abs)) {
                nodes.push({ text: cls.alt || readCanvasTitle(abs), level, canvasId: cid });
            } else {
                nodes.push({ text: content, level });
            }
        } else {
            nodes.push({ text: content, level });
        }
    }
    return { nodes };
}

// ─────────────────────────────────────────────────────────────────────────────
// DuplicationCore（sprint 20260818-183407 / ADRL-0078）
//
// Duplicate 系 3 面（md リンク Duplicate = FR-MDM-02 / tree item Duplicate = FR-FTM-03）の
// 実体複製エンジン。asset 1:1 所有 invariant を 1 箇所に閉じ込める:
// naive fs.copyFile 単体は「複製 md が元 asset を共有 → 片方削除で他方リンク切れ /
// Clean Notes 誤回収」の invariant 破り。
// uniquify は generateUniqueFileNamePreserving（本ファイル :808 正典）のみ（ADRL-0005 =
// 新規衝突解決ロジック禁止）。
// clamp（noteDir 配下検査）は呼び出し側 provider の責務（core は与えられた abs パスを信頼する
// 既存流儀 — copyMdPasteAssets 等と同じ）。
// outliner node の Duplicate（FR-OCM-03）はこの core を使わない — 既存 cmd+v 経路
// （pasteNodesFromText + per-node asset 複製）が同 invariant を実装済みのため二重実装しない。
// ─────────────────────────────────────────────────────────────────────────────

/**
 * files/ 実体の複製。同 dir に uniquify 新名でコピーし新 filename を返す。
 * 元 filename が存在しない場合は throw（呼び出し側がエラー通知 — silent 握り禁止）。
 * spec 20261119-1746 C5: HTML は参照先も複製する（1:1 — 複製どうしで画像・CSS を共有しない）。
 * files/ の HTML は note の座標（画像 → 隣の images/、ほか → files/、containment = note）、
 * files/ 以外（実フォルダ）の HTML は隣の images/ files/（containment = そのフォルダ）。
 */
export function duplicateFileEntity(filesDirAbs: string, filename: string, opts?: { htmlResults?: HtmlAssetOutcome[] }): string {
    const srcAbs = path.join(filesDirAbs, path.basename(String(filename || '')));
    if (!fs.existsSync(srcAbs) || !fs.statSync(srcAbs).isFile()) {
        throw new Error(`duplicateFileEntity: source not found: ${srcAbs}`);
    }
    if (isHtmlFileName(srcAbs)) {
        const inFilesDir = path.basename(filesDirAbs).toLowerCase() === 'files';
        const r = transferHtmlWithAssets(srcAbs, inFilesDir
            ? htmlDestForNote(path.join(path.dirname(filesDirAbs), 'images'), filesDirAbs)
            : htmlDestAdjacent(filesDirAbs), {
            sourceRoots: [inFilesDir ? path.dirname(filesDirAbs) : filesDirAbs],
        });
        opts?.htmlResults?.push({ name: path.basename(srcAbs), result: r });
        return r.newName;
    }
    const newName = generateUniqueFileNamePreserving(filesDirAbs, path.basename(srcAbs));
    fs.copyFileSync(srcAbs, path.join(filesDirAbs, newName));
    return newName;
}

/** rel パス（'images/a.png' 等）の basename だけを newName に差し替える（区切りは '/' で正規化） */
function replaceRelBasename(rel: string, newName: string): string {
    const dir = path.dirname(rel);
    return (dir === '.' ? newName : dir.replace(/\\/g, '/') + '/' + newName);
}

/** 同じフォルダか（字面が違っても実体が同じなら同じ — macOS の大文字小文字・symlink） */
function isSameDir(a: string, b: string): boolean {
    if (path.resolve(a) === path.resolve(b)) { return true; }
    try { return fs.realpathSync.native(a) === fs.realpathSync.native(b); } catch { return false; }
}

/**
 * md 実体の複製。本文参照 asset（画像 / 📎 添付）を各 uniquify 複製して本文リンクを
 * whole-link-target で書換え、md 自体を同 dir に uniquify 新名で書き出す。
 * subpage リンク（`[[]]`）は **再帰的に複製**する（ADRL-0078 改訂版 2026-08-19 —
 * 収集は collectMdLinkClosure 正典: visited set 循環打ち切り・noteDir 境界 clamp・
 * 自note外/解決不能は複製しない）。参照リンク（非 subpage の md リンク）は複製しない
 * （共有参照温存 — subpage = 所有 / 参照リンク = 共有のゲート反転は ADR-0009 と同じ）。
 * spec 20261119-1746 C6: 📎 の HTML は参照先も複製する（HTML は元と同じ dir。参照先は md の files/ の HTML なら
 * md の images/ files/、ほかの場所の HTML なら HTML の隣の images/ files/。containment = noteDir）。
 * 画像・📎 の containment は実体（noteDir の中の symlink が外を指していたら複製しない — D2 / SEC-2 と同じ）。
 * @param noteDirAbs 再帰の note 境界（省略時 = dirname(mdPathAbs)）
 * @param opts.htmlFollowLinks 📎 の HTML の `<a href>` の先（既定 'all' = 複製。同じ linkedfd の中の Duplicate は 'embedded' = 元を指す — D7）
 */
export function duplicateMdEntity(
    mdPathAbs: string,
    noteDirAbs?: string,
    opts?: { htmlResults?: HtmlAssetOutcome[]; htmlFollowLinks?: 'all' | 'embedded' },
): { newMdPath: string; newStem: string } {
    if (!fs.existsSync(mdPathAbs) || !fs.statSync(mdPathAbs).isFile()) {
        throw new Error(`duplicateMdEntity: source not found: ${mdPathAbs}`);
    }
    const rootAbs = path.resolve(mdPathAbs);
    const noteDir = noteDirAbs || path.dirname(rootAbs);
    // subpage closure（起点含む複製対象の全 md）
    const { closure } = collectMdLinkClosure(rootAbs, noteDir);
    const members = [rootAbs, ...closure];
    // pass 1: 全 member の新名を先に予約（placeholder 書出 — uniquify が後続 member の
    // 予約済み名を見えるようにし、member 間の名前衝突を防ぐ）
    const nameMap = new Map<string, { newAbs: string; newName: string }>();
    for (const abs of members) {
        const dir = path.dirname(abs);
        const newName = generateUniqueFileNamePreserving(dir, path.basename(abs));
        const newAbs = path.join(dir, newName);
        fs.writeFileSync(newAbs, '');
        nameMap.set(abs, { newAbs, newName });
    }
    // spec 20261208-1235-canvas-as-attachment D4: 複製する md（起点・closure）が持つキャンバスも新しい id で写す（同じ note の直下 —
    // md のサブページの複製と同じく 1:1 所有。複製の中で同じキャンバスは 1 回だけ）
    const dupCanvasCtx: MdCanvasCarryCtx = { srcNoteDir: noteDir, dstNoteDir: noteDir, mode: 'copy', carried: new Map(), taken: new Set() };
    // pass 2: 各 member の asset 複製 + リンク書換 → 予約先へ書出
    for (const abs of members) {
        const dir = path.dirname(abs);
        const body = fs.readFileSync(abs, 'utf8');
        const refs = extractAllAssetRefs(body);
        const renames = new Map<string, string>();
        for (const rel of [...refs.images, ...refs.files]) {
            if (renames.has(rel)) continue;
            if (path.isAbsolute(rel)) continue; // 絶対パス参照は複製対象外（所有外）
            const srcAbs = path.resolve(dir, rel);
            if (!fs.existsSync(srcAbs)) continue; // 欠損参照は skip（既存の best-effort 流儀）
            // SEC-1: `../` escape も所有外（境界 = noteDir。外部 dir への複製書込を遮断）。
            // 判定は実体（中の symlink が外を指していたら外 — spec 20261119-1746 SEC-2。subpage の collectMdLinkClosure と同じ）
            if (!isRealPathUnderRoots(srcAbs, [noteDir])) continue;
            const assetDir = path.dirname(srcAbs);
            if (isHtmlFileName(srcAbs) && refs.files.includes(rel)) {
                // spec 20261119-1746 C6: HTML は元と同じ dir に複製（1:1）。参照先は、md の files/ の HTML なら md の座標、
                // ほかの場所の HTML なら HTML の隣の images/ files/（duplicateFileEntity の inFilesDir と同じ決まり。
                // md の images/ に入れると HTML のフォルダの外になり viewer が埋め込めない — レビュー F6）
                const c = mdCoords(abs);
                const r = transferHtmlWithAssets(srcAbs, isSameDir(assetDir, c.fileDir)
                    ? { htmlDir: assetDir, imageDir: c.imageDir, fileDir: c.fileDir }
                    : htmlDestAdjacent(assetDir), {
                    sourceRoots: [noteDir], followLinks: opts?.htmlFollowLinks,
                });
                opts?.htmlResults?.push({ name: path.basename(srcAbs), result: r });
                renames.set(rel, replaceRelBasename(rel, r.newName));
                continue;
            }
            const newName = generateUniqueFileNamePreserving(assetDir, path.basename(srcAbs));
            fs.copyFileSync(srcAbs, path.join(assetDir, newName));
            renames.set(rel, replaceRelBasename(rel, newName));
        }
        // subpage リンクのうち複製 member を指すものだけ新名へ（複製先は元と同 dir なので
        // basename 差し替えで相対構造が保たれる）。参照リンクは温存
        for (const ref of refs.mdLinkRefs) {
            if (!ref.isSubpage || renames.has(ref.url)) continue;
            const target = path.isAbsolute(ref.url) ? path.resolve(ref.url) : path.resolve(dir, ref.url);
            const mapped = nameMap.get(target);
            if (mapped) { renames.set(ref.url, replaceRelBasename(ref.url, mapped.newName)); }
        }
        const renamed = renames.size > 0 ? applyLinkUrlRewrites(body, renames) : body;
        const newBody = carryCanvasLinksInMd(renamed, dir, dir, dupCanvasCtx);
        fs.writeFileSync(nameMap.get(abs)!.newAbs, newBody);
    }
    const rootNew = nameMap.get(rootAbs)!;
    return { newMdPath: rootNew.newAbs, newStem: path.basename(rootNew.newName, path.extname(rootNew.newName)) };
}

/**
 * .out 実体の複製（deep copy）。全 node の pageId（page md + その本文 asset の 2 段）・
 * filePath・images[] を複製して参照を書換えた新 .out を同 dir に uniquify 新名で書き出す。
 * 複製後の 2 つの .out は資産を一切共有しない。
 * title は uniquify 結果のサフィックスに追従（'My Out' + '-1' — 名前の発明はしない）。
 * spec 20261119-1746 C7: filePath が HTML なら参照先も複製する（HTML は元と同じ dir、画像・ほかは .out の images/ files/）。
 */
export function duplicateOutEntity(outPathAbs: string, noteDirAbs: string, opts?: { htmlResults?: HtmlAssetOutcome[] }): { newOutPath: string; newOutId: string } {
    if (!fs.existsSync(outPathAbs) || !fs.statSync(outPathAbs).isFile()) {
        throw new Error(`duplicateOutEntity: source not found: ${outPathAbs}`);
    }
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const flatLayout = require('./flat-layout');
    const outDir = path.dirname(outPathAbs);
    const data = JSON.parse(fs.readFileSync(outPathAbs, 'utf8'));
    const dup = JSON.parse(JSON.stringify(data));
    const nodes = (dup && dup.nodes && typeof dup.nodes === 'object') ? dup.nodes : {};
    const dupCanvasIds = new Set<string>();   // spec 20261208-1235: この複製で写したキャンバスの id（重ならない）
    for (const id of Object.keys(nodes)) {
        const node = nodes[id];
        if (!node || typeof node !== 'object') continue;
        // page md（+ 本文 asset）— flat-layout 正典で実体を解決（hints = .out の pageDir 等）
        if (node.pageId) {
            const pageAbs = flatLayout.resolvePageFilePath(outPathAbs, node.pageId, noteDirAbs, dup);
            if (pageAbs && fs.existsSync(pageAbs)) {
                // noteDirAbs 伝搬で page md 本文の subpage も再帰複製される（ADRL-0078 改訂版）
                const r = duplicateMdEntity(pageAbs, noteDirAbs, opts);
                node.pageId = r.newStem;
            }
        }
        // file 添付（outDir 相対 — cleanup-core と同じ基準）
        if (node.filePath && typeof node.filePath === 'string' && !path.isAbsolute(node.filePath)) {
            const srcAbs = path.resolve(outDir, node.filePath);
            if (fs.existsSync(srcAbs)) {
                const assetDir = path.dirname(srcAbs);
                if (isHtmlFileName(srcAbs)) {
                    // spec 20261119-1746 C7: HTML は元と同じ dir に複製し、参照先は .out の images/ files/ へ（1:1）
                    const r = transferHtmlWithAssets(srcAbs, {
                        htmlDir: assetDir,
                        imageDir: flatLayout.resolveImagesDir(outPathAbs, noteDirAbs, dup),
                        fileDir: flatLayout.resolveFilesDir(outPathAbs, noteDirAbs, dup),
                    }, { sourceRoots: htmlRoots([noteDirAbs]) });
                    opts?.htmlResults?.push({ name: path.basename(srcAbs), result: r });
                    node.filePath = replaceRelBasename(node.filePath, r.newName);
                } else {
                    const newName = generateUniqueFileNamePreserving(assetDir, path.basename(srcAbs));
                    fs.copyFileSync(srcAbs, path.join(assetDir, newName));
                    node.filePath = replaceRelBasename(node.filePath, newName);
                }
            }
        }
        // spec 20261208-1235-canvas-as-attachment D5 / D8: ノードのキャンバスも新しい id で写す（画像・ファイルも — page md と同じく 1:1 所有）。
        // 写せなければ欄を外す（2 つの .out が同じキャンバスを指さない）
        const cid = nodeCanvasIdOf(node);
        if (cid) {
            const r = carryNodeCanvas({ srcNoteDir: outDir, dstNoteDir: outDir, canvasId: cid, isCut: false, taken: dupCanvasIds });
            if (r.canvasId) { node.canvasId = r.canvasId; } else { delete node.canvasId; }
        }
        // 画像（outDir 相対）
        if (Array.isArray(node.images)) {
            node.images = node.images.map((rel: string) => {
                if (!rel || typeof rel !== 'string' || path.isAbsolute(rel)) return rel;
                const srcAbs = path.resolve(outDir, rel);
                if (!fs.existsSync(srcAbs)) return rel;
                const assetDir = path.dirname(srcAbs);
                const newName = generateUniqueFileNamePreserving(assetDir, path.basename(srcAbs));
                fs.copyFileSync(srcAbs, path.join(assetDir, newName));
                return replaceRelBasename(rel, newName);
            });
        }
    }
    const oldName = path.basename(outPathAbs);
    const oldStem = path.basename(oldName, path.extname(oldName));
    const newOutName = generateUniqueFileNamePreserving(outDir, oldName);
    const newOutId = path.basename(newOutName, path.extname(newOutName));
    // title は uniquify サフィックス追従（stem 'myout' → 'myout-1' なら title 'My Out' → 'My Out-1'）
    if (typeof dup.title === 'string' && dup.title && newOutId.startsWith(oldStem)) {
        dup.title = dup.title + newOutId.slice(oldStem.length);
    }
    // spec 20261211-1033-db-relations-two-way D6: 写した先の DB リンク列はつながりの切れた列（組は写さない — 正典
    // disconnectCopiedDbLinkColumns。20261207-1302 の「自分自身を相手にした列は複製を指す」はこれに替わった）。
    // 遅延 require（読み込みの時に輪を作らない — 前の outliner-dblink-host と同じ）
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    require('./outline-relations').disconnectCopiedDbLinkColumns(dup);
    const newOutPath = path.join(outDir, newOutName);
    fs.writeFileSync(newOutPath, JSON.stringify(dup, null, 2));
    return { newOutPath, newOutId };
}

/**
 * FR-MDM-03 (sprint 20260818-183407): Copy (file link full path) の変換 core。
 * md テキスト中の md/subpage リンクと 📎 file リンクの URL 部だけを resolver の返す
 * 絶対パスへ whole-link-target 置換する（applyLinkUrlRewrites 正典）。
 * 通常 URL リンク（https 等）・画像・ラベル・平文は不変。resolver が null（clamp 棄却・
 * 解決不能）のリンクは変換せずそのまま残す。
 */
export function convertMdLinksToFullPaths(
    md: string,
    resolvers: { resolveMd: (url: string) => string | null; resolveFile: (url: string) => string | null }
): string {
    if (!md) return md;
    const refs = extractAllAssetRefs(md);
    const renames = new Map<string, string>();
    for (const url of refs.mdLinks) {
        if (renames.has(url)) continue;
        const abs = resolvers.resolveMd(url);
        if (abs) renames.set(url, abs);
    }
    for (const url of refs.files) {
        if (renames.has(url)) continue;
        const abs = resolvers.resolveFile(url);
        if (abs) renames.set(url, abs);
    }
    return renames.size > 0 ? applyLinkUrlRewrites(md, renames) : md;
}
