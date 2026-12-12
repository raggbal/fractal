/**
 * notes-asset-mover — 項目を動かす・消すときの、元に残るものの後始末（どれを消し、どれを残すか）。
 *
 * spec 20261207-1323-cleanup-reference-safety（D1 / D4 / D6 / D7）:
 *   - 「まだ使われているか」は正典 note-references の census で数える（Clean Unused Files と同じ数え方 — 写さない）。
 *     note は collectNoteReferences、linkedfd は collectFolderReferences。動かす・消す項目そのもの（subjects）と、一緒に出ていく
 *     文書（md・HTML・CSS・canvas・.out の候補）は参照元にしない。出ていく文書でも、残るものが指していれば残す（残す文書の参照も
 *     数え直す — 収まるまで繰り返す）
 *   - ほかの登録した note からの参照（In-App リンク・../<note>/… のパス）も Clean Unused Files と同じに数える（cleanupSources が
 *     消す直前に crossNoteCensusOptions で集める — 拡張機能・Electron・MCP が起動時に置いた登録簿の口。RN-4 / CU-12）
 *   - 数えきれない（読めない台帳・.out・canvas・md・HTML、知らない種類の項目、古い置き方、大きすぎるフォルダ、ほかの note を
 *     集められない）ときは何も消さない（D4）
 *   - 実体が note（linkedfd）の外にある候補（images/・files/ が共有のフォルダへの symlink など）と symlink そのものは消さない（D5 / GEN-2）
 *   - 消すのは OS のゴミ箱だけ（呼ぶ側が渡す trash — NotesFileManager.moveToTrash・vscode の useTrash）。ゴミ箱へ移せなければ消さずに
 *     残し、呼ぶ側が知らせる（完全に消す API は使わない — D6。DOD-24 の除外からこのファイルを外した）
 *   - 消すのは呼ぶ側が渡した候補（その項目が持っていて、移動先に写したもの・一緒に消すもの）だけ。リンクの先（In-App リンク・
 *     canvas のリンクカード）は候補にしない（L-20261124-nav-links-are-not-assets）
 *
 * 下の collectSurvivingAssetRefs / hasSurvivingRef / collectSurvivingMdLinkRefs は古い数え方（basename・md と .out の一部の書き方だけ）。
 * 削除の判定にはもう使わない（古いテストの counterfactual のために残す — 新しく使わない）。
 */
import * as fs from 'fs';
import * as path from 'path';
import { extractAllAssetRefs, normalizeMdLinkKeys } from './paste-asset-handler';
import { collectHtmlRefsUnion, listAllFilesSync } from './cleanup-core';
import { isHtmlFileName, isCssFileName } from './html-asset-transfer';
import { collectNoteReferences, collectFolderReferences, crossNoteCensusOptions } from './note-references';
import type { CensusOptions, CensusProblem, NoteReferenceCensus } from './note-references';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const mdLinkParser = require('./markdown-link-parser');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const canvasModel = require('./canvas-model');

const IMG_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.bmp', '.ico']);

// ── spec 20261207-1323: 正典 census で決める後始末 ─────────────────────────────

/** 後始末の候補（その項目が持っていたもの。treeId = 台帳の md 項目なら、その id — 出ていくなら台帳でも数えない） */
export interface SourceCleanupCandidate {
    absPath: string;
    treeId?: string;
}

export interface SourceCleanupInput {
    /** note のフォルダ（kind 'folder' なら linkedfd の root） */
    root: string;
    kind: 'note' | 'folder';
    /** 動かす・消す項目そのもの（ここでは消さない。参照元にしない） */
    subjects: Iterable<string>;
    /** 動かす・消す項目の台帳の id（台帳の項目として数えない） */
    subjectTreeIds?: Iterable<string>;
    /** その項目が持っていたもの（どこからも使われていなければ消す） */
    candidates: Iterable<SourceCleanupCandidate>;
    /**
     * census に足すもの（ほかの note からの In-App リンク・パス・切り取り中の node の参照 — Clean Unused Files と同じ口）。
     * cleanupSources は、省略すると（kind 'note'）登録した note から集める（crossNoteCensusOptions — D1 / D3）
     */
    census?: Pick<CensusOptions, 'externalInAppLinks' | 'extraRefs'>;
}

/**
 * referenced = まだ使われている / unchecked = 数えきれなかった / outside = 実体が note（linkedfd）の外（symlink の先 — 共有のフォルダの
 * 本物を消さない。D5 / GEN-2）か、候補そのものが symlink（Clean Unused Files も候補にしない場所）/
 * owned = ツリーのキャンバスを消す・別の note へ移すとき、md の `[[題]](x.canvas)`・ノードの canvasId も持っていたので本体を残して
 * ツリーからだけ外した（spec 20261208-1235-canvas-as-attachment — レビュー F11。NotesFileManager が付ける）
 */
export type SourceCleanupKeepReason = 'referenced' | 'unchecked' | 'outside' | 'owned';

export interface SourceCleanupPlan {
    /** 消してよい（どこからも使われていない）候補 */
    remove: SourceCleanupCandidate[];
    /** 残す候補（referenced = まだ使われている / unchecked = 数えきれなかった） */
    keep: Array<{ absPath: string; reason: SourceCleanupKeepReason; treeId?: string }>;
    /** 数えきれなかった理由（空でなければ remove は空 — D4） */
    problems: CensusProblem[];
}

/** 参照元として読む文書か（出ていく候補のうち、残るかどうかを収まるまで決め直すもの） */
function isSourceDoc(p: string): boolean {
    const lower = p.toLowerCase();
    return lower.endsWith('.md') || lower.endsWith('.markdown') || lower.endsWith('.canvas') || lower.endsWith('.out')
        || isHtmlFileName(p) || isCssFileName(p);
}

/** 何かあるか（ファイル・フォルダ・リンク切れの symlink — lstat） */
function lexists(p: string): boolean {
    try { fs.lstatSync(p); return true; } catch { return false; }
}

/**
 * spec 20261207-1323 D5 / GEN-2: 消してはいけない場所か — 候補そのものが symlink、または実体（入っているフォルダの realpath）が root の
 * realpath の外（images/・files/ が共有のフォルダへの symlink など。ゴミ箱へ移すと note の外の本物が消える）。Clean Unused Files が
 * 見ない範囲（note-references の walkManaged — symlink には降りない）と同じ
 */
function isOutsideRoot(p: string, rootReal: string | null): boolean {
    try { if (fs.lstatSync(p).isSymbolicLink()) { return true; } } catch { return false; }
    if (!rootReal) { return true; }
    let dirReal: string;
    try { dirReal = fs.realpathSync.native(path.dirname(p)); } catch { return true; }
    const rel = path.relative(rootReal, dirReal);
    return rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel);
}

/**
 * どの候補を消してよいかを決める（読むだけ）。出ていく文書（候補の md・HTML・CSS・canvas・.out）は参照元にしないが、残るものが
 * 指していれば残し、その文書の参照も数え直す（収まるまで — 1 回ごとに census を作り直す）。数えきれなければ全部残す（D4）
 */
export function planSourceCleanup(input: SourceCleanupInput): SourceCleanupPlan {
    const subjects = Array.from(input.subjects, (p) => path.resolve(p));
    const subjectIds = Array.from(input.subjectTreeIds ?? [], String);
    const seen = new Set<string>();
    const candidates: SourceCleanupCandidate[] = [];
    for (const c of input.candidates) {
        if (!c || typeof c.absPath !== 'string' || !c.absPath) { continue; }
        const abs = path.resolve(c.absPath);
        if (seen.has(abs) || subjects.includes(abs)) { continue; }
        seen.add(abs);
        candidates.push({ absPath: abs, ...(c.treeId ? { treeId: c.treeId } : {}) });
    }
    if (candidates.length === 0) { return { remove: [], keep: [], problems: [] }; }
    const leaving = new Set(candidates.filter((c) => isSourceDoc(c.absPath)).map((c) => c.absPath));
    const treeIdOf = new Map(candidates.filter((c) => c.treeId).map((c) => [c.absPath, c.treeId as string]));
    const count = (): NoteReferenceCensus => {
        const excludeSources = [...subjects, ...leaving];
        if (input.kind === 'folder') {
            return collectFolderReferences(input.root, { excludeSources, extraRefs: input.census?.extraRefs });
        }
        const excludeTreeIds = [...subjectIds, ...Array.from(leaving, (p) => treeIdOf.get(p)).filter((x): x is string => !!x)];
        // 残るもの（どこからも使われていない md・HTML も — この操作では消さない）の参照も数える（readUnreferenced）
        return collectNoteReferences(input.root, { ...(input.census ?? {}), excludeSources, excludeTreeIds, readUnreferenced: true });
    };
    let census = count();
    // 出ていく文書のうち、残るものが指すものは残す（その参照も数える）。文書の数で必ず終わる
    for (let guard = 0; census.problems.length === 0 && guard <= candidates.length; guard++) {
        const stay = Array.from(leaving).filter((p) => census.isReferencedSameFile(p));
        if (stay.length === 0) { break; }
        for (const p of stay) { leaving.delete(p); }
        census = count();
    }
    if (census.problems.length > 0) {
        return { remove: [], keep: candidates.map((c) => ({ absPath: c.absPath, reason: 'unchecked' as const, ...(c.treeId ? { treeId: c.treeId } : {}) })), problems: census.problems };
    }
    const remove: SourceCleanupCandidate[] = [];
    const keep: SourceCleanupPlan['keep'] = [];
    let rootReal: string | null = null;
    try { rootReal = fs.realpathSync.native(path.resolve(input.root)); } catch { rootReal = null; }
    for (const c of candidates) {
        if (!lexists(c.absPath)) { continue; }
        if (isOutsideRoot(c.absPath, rootReal)) { keep.push({ absPath: c.absPath, reason: 'outside', ...(c.treeId ? { treeId: c.treeId } : {}) }); continue; }
        if (census.isReferencedSameFile(c.absPath)) { keep.push({ absPath: c.absPath, reason: 'referenced', ...(c.treeId ? { treeId: c.treeId } : {}) }); continue; }
        remove.push(c);
    }
    return { remove, keep, problems: [] };
}

/** ゴミ箱へ移す（無ければ何もしない。移せなかったものは failed — 消さずに残る） */
export async function trashPaths(
    paths: Iterable<string>,
    trash: (absPath: string) => Promise<void>,
): Promise<{ trashed: string[]; failed: Array<{ absPath: string; error: string }> }> {
    const trashed: string[] = [];
    const failed: Array<{ absPath: string; error: string }> = [];
    for (const p of paths) {
        if (!lexists(p)) { continue; }
        try {
            await trash(p);
        } catch (e) {
            failed.push({ absPath: p, error: String((e as Error)?.message || e) });
            continue;
        }
        if (lexists(p)) { failed.push({ absPath: p, error: 'still exists after moving to the trash' }); } else { trashed.push(p); }
    }
    return { trashed, failed };
}

/** 後始末の結果（呼ぶ側が知らせる・MCP が返す） */
export interface SourceCleanupReport {
    /** ゴミ箱へ移したもの（項目そのものを含む） */
    trashed: string[];
    /** 残したもの（まだ使われている・数えきれなかった） */
    kept: Array<{ absPath: string; reason: SourceCleanupKeepReason }>;
    /** ゴミ箱へ移せなかったので残したもの */
    failed: Array<{ absPath: string; error: string }>;
    /** 数えきれなかった理由（D4 — 候補は全部残した） */
    problems: CensusProblem[];
    /** 項目そのものをゴミ箱へ移せなかった（移動は複製になった・削除はされていない） */
    subjectKept: boolean;
}

export function emptyCleanupReport(): SourceCleanupReport {
    return { trashed: [], kept: [], failed: [], problems: [], subjectKept: false };
}

/**
 * 後始末をまとめて行う: 項目そのもの（subjects）をゴミ箱へ → 残った参照を数え直して、使われていない候補だけをゴミ箱へ。
 * 項目そのものを移せなければ候補には触らない（項目がまだ候補を使っている）。消す直前に数える（D6 — 項目を移したあと）
 */
export async function cleanupSources(
    input: SourceCleanupInput,
    trash: (absPath: string) => Promise<void>,
    report: SourceCleanupReport = emptyCleanupReport(),
): Promise<SourceCleanupReport> {
    const subjects = Array.from(input.subjects, (p) => path.resolve(p));
    const s = await trashPaths(subjects, trash);
    report.trashed.push(...s.trashed);
    report.failed.push(...s.failed);
    if (s.failed.length > 0) {
        report.subjectKept = true;
        return report;
    }
    const candidates = Array.from(input.candidates).filter((c) => c && typeof c.absPath === 'string' && c.absPath);
    if (candidates.length === 0) { return report; }
    // ほかの登録した note からの参照（In-App リンク・../<note>/… のパス）も Clean Unused Files と同じに数える（D1 / D3 — 消す直前に集める）。
    // 集められなければ数えきれない（候補は全部残す — D4）
    let census = input.census;
    if (!census && input.kind === 'note') {
        try {
            census = await crossNoteCensusOptions(input.root);
        } catch (e) {
            report.problems.push({ kind: 'other-notes-unreadable', path: path.resolve(input.root), detail: String((e as Error)?.message || e) });
            for (const c of candidates) { if (lexists(c.absPath)) { report.kept.push({ absPath: path.resolve(c.absPath), reason: 'unchecked' }); } }
            return report;
        }
    }
    const plan = planSourceCleanup({ ...input, subjects, candidates, census });
    report.kept.push(...plan.keep.map((k) => ({ absPath: k.absPath, reason: k.reason })));
    report.problems.push(...plan.problems);
    const r = await trashPaths(plan.remove.map((c) => c.absPath), trash);
    report.trashed.push(...r.trashed);
    report.failed.push(...r.failed);
    return report;
}

// ── 古い数え方（削除の判定には使わない — 上の正典を使う） ─────────────────────────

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

export const __testHelpers = { refBasenames, extractMdLinkUrls, IMG_EXTS };
