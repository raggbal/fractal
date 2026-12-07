/**
 * fv-residual-refs — linkedfd 残留参照スキャナ（NFR-ACD-02 — sprint 20260822-051129 / FR-ACD-01）。
 *
 * spec 20261207-1323-cleanup-reference-safety D1（CV-1）: linkedfd の移動の後始末はもうこれを使わない（md と HTML しか読まず、同じ
 * フォルダの canvas・.out が使う画像を消していた）。後始末は正典 note-references の collectFolderReferences（notes-asset-mover.
 * planSourceCleanup — Clean Unused Files と同じ読み方）で数える。ここは古いテストの counterfactual のために残す（新しく使わない）。
 *
 * fv 起点 md 移動の削除フェーズで「source に残る他 md がまだ参照している資産」を温存するための
 * 参照集合を作る。既存 collectSurvivingMdLinkRefs（notes-asset-mover.ts）は note 直下一段のみ走査
 * （サブフォルダ盲点 — ADRL-0082 が v1 温存の理由に挙げた実体）のため流用せず新設。
 *
 * - linkedfd root 配下の .md を再帰走査し、各 md の画像/📎 参照 + subpage/md リンクを md 基準で
 *   resolve して絶対パス集合にする（参照の種別は問わない — 「誰かが指しているものは消さない」安全側）
 * - excludeMdAbs（移動した md + 削除予定 closure md）は走査対象外
 * - dotfile dir（.git 等）・symlink は非走査（fv 一覧と同じ規律 = NFR-FLV-01）
 * - 上限（既定 maxFiles=2000 / maxDepth=20）超過 → aborted=true（呼び出し側は削除見送り = 安全側）。maxFiles は md の数
 * - spec 20261119-1746-html-asset-import D5 / D8（paths.md R3）: .html/.htm も読む（今までは md だけで、md を動かすと残る HTML が
 *   使う画像を消しえた）。HTML の参照は正典 collectHtmlRefsUnion（→ collectHtmlAssetClosure。転送が運ぶのと同じ集合 —
 *   リンク先の HTML・CSS とその参照先も。containment は linkedfd の root）で数える。
 *   動かす HTML と一緒に消す予定の HTML は opts.excludeHtmlAbs（excludeMdAbs でもよい）で起点から外す。外さなかった HTML は
 *   残る HTML としてそれ自身も refs に入る（消さない）。残る md が 📎 でつなぐ HTML・残る HTML がリンクする HTML は、外した HTML
 *   でもその参照先を数える（リンクが残る = 消さない側）。
 *   spec 20261119-1746（regressions F6）: HTML の数・closure の段数では打ち切らない（上限で aborted にすると、その linkedfd の
 *   md の移動はいつも資産を残して孤児が溜まる）。linkedfd の中に閉じ、1 回の走査の読み・stat は createHtmlWalkCache で 1 回
 * - spec 20261119-1746（data-safety F3）: 同じ形どうしで比べる。refs には字面（md の URL は decode した形も — normalizeMdLinkKeys）と
 *   実体（realpathSync.native = ディスク上の大文字小文字）の両方を入れ、照合は fvRefsHas（字面か実体のどちらかで当たれば残る）。
 *   md の参照の実体は、opts.candidates（消す候補）を渡されたら名前が候補と同じになりうるものと、走査で見つけた symlink の別名だけ引く
 *   （HTML の参照は collectHtmlRefsUnion が実体も返す）
 *
 * path/fs のみ（vscode 非依存 — unit 直 require 可）。
 */
import * as fs from 'fs';
import * as path from 'path';
import { extractAllAssetRefs, normalizeMdLinkKeys } from './paste-asset-handler';
import { collectHtmlRefsUnion } from './cleanup-core';
import { createHtmlWalkCache, isHtmlFileName } from './html-asset-transfer';

export interface FvResidualLimits {
    maxFiles?: number;  // 走査する md 数の上限（既定 2000）。HTML の数では打ち切らない
    maxDepth?: number;  // 再帰深さ上限（既定 20）
}

export interface FvResidualOpts extends FvResidualLimits {
    /**
     * spec 20261119-1746-html-asset-import D8: 起点にしない HTML（絶対パス）。動かす HTML と、それと一緒に消す予定の HTML
     * （report.copied の HTML）を渡す。excludeMdAbs に入れても同じ（どちらも「起点にしない文書」）
     */
    excludeHtmlAbs?: Set<string>;
    /**
     * spec 20261119-1746（data-safety F3）: 消す候補（cleanupFvMoveSource の report.copied）。渡すと、md の参照の実体
     * （realpath）は、名前が候補と同じになりうるもの（大文字小文字・Unicode の正規化を無視した下比べ）と、走査で見つけた
     * symlink だけ求める（realpath は 1 回 数十 µs。2000 件の md の参照を全部引くと移動ごとに秒単位で固まる）。
     * 渡さなければ全部の参照の実体を求める
     */
    candidates?: Iterable<string>;
}

/** ディスク上の実体（native = macOS / Windows でディスク上の大文字小文字）。無ければ null */
function realNative(p: string): string | null {
    try { return fs.realpathSync.native(p); } catch { return null; }
}

/** 名前の下比べ用（大文字小文字・NFC / NFD の違いを吸収。同じ実体かの判定は realpath で行う） */
function nameKey(p: string): string {
    return path.basename(p).normalize('NFC').toLowerCase();
}

/**
 * spec 20261119-1746（data-safety F3）: abs が残る参照（collectFvSurvivingAssetRefs の refs）に入っているか。
 * 字面（path.resolve）と実体（realpathSync.native）の両方で見る（report.copied の URL の書き方 — %エンコード・大文字小文字・
 * symlink 越し — が残る文書と違っても、同じ実体なら残す）
 */
export function fvRefsHas(refs: Set<string>, abs: string): boolean {
    if (refs.has(path.resolve(abs))) { return true; }
    const real = realNative(abs);
    return !!real && refs.has(real);
}

export function collectFvSurvivingAssetRefs(
    rootAbs: string,
    excludeMdAbs: Set<string>,
    limits?: FvResidualOpts
): { refs: Set<string>; aborted: boolean } {
    const maxFiles = limits?.maxFiles ?? 2000;
    const maxDepth = limits?.maxDepth ?? 20;
    // realpath はこの 1 回の走査の中で同じパスを 2 度引かない
    const realMemo = new Map<string, string | null>();
    const realOf = (p: string): string | null => {
        const k = path.resolve(p);
        if (!realMemo.has(k)) { realMemo.set(k, realNative(k)); }
        return realMemo.get(k) as string | null;
    };
    // 外す文書も字面と実体の両方で持つ（report.copied の書き方と readdir の名前が違っても外れる）
    const excl = new Set<string>();
    const exclNames = new Set<string>();
    for (const p of [...excludeMdAbs, ...(limits?.excludeHtmlAbs ?? [])]) {
        excl.add(path.resolve(p));
        exclNames.add(nameKey(p));
        const real = realOf(p);
        if (real) { excl.add(real); exclNames.add(nameKey(real)); }
    }
    // 走査で見る文書は symlink ではない = 実体の名前は readdir の名前。名前が外す文書と違えば実体を引くまでもない
    const excluded = (abs: string): boolean => {
        if (excl.has(path.resolve(abs))) { return true; }
        if (!exclNames.has(nameKey(abs))) { return false; }
        const real = realOf(abs);
        return !!real && excl.has(real);
    };
    // 消す候補の名前（字面と実体）。md の参照の実体は、名前が候補と同じになりうるものと symlink だけ引く
    let candNames: Set<string> | null = null;
    if (limits?.candidates) {
        candNames = new Set<string>();
        for (const c of limits.candidates) {
            candNames.add(nameKey(c));
            const real = realOf(c);
            if (real) { candNames.add(nameKey(real)); }
        }
    }
    const symlinkReal = new Map<string, string>();   // 走査で見つけた symlink（字面）→ 実体（別の名前の別名を候補と当てる）
    const rootRes = path.resolve(rootAbs);
    const refs = new Set<string>();
    const addRef = (abs: string): void => {
        refs.add(abs);
        const viaLink = symlinkReal.get(abs);
        if (viaLink) { refs.add(viaLink); }
        if (candNames && !candNames.has(nameKey(abs))) { return; }
        const real = realOf(abs);
        if (real) { refs.add(real); }
    };
    const htmlRoots: string[] = [];
    const mdTargets: string[] = [];   // md の参照先（走査の後で addRef — 後から見つかる symlink も当てる）
    let scanned = 0;
    let aborted = false;
    const insideRoot = (abs: string): boolean => {
        const rel = path.relative(rootRes, abs);
        return !!rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
    };

    function walk(dirAbs: string, depth: number): void {
        if (aborted) { return; }
        if (depth > maxDepth) { aborted = true; return; }
        let dirents: fs.Dirent[];
        try { dirents = fs.readdirSync(dirAbs, { withFileTypes: true }); } catch { return; }
        for (const d of dirents) {
            if (aborted) { return; }
            const name = String(d.name);
            if (name.startsWith('.')) { continue; }   // dotfile dir/file 非走査（fv 一覧と同じ規律）
            const abs = path.join(dirAbs, name);
            if (d.isSymbolicLink()) {                  // symlink 非追従（NFR-FLV-01）。実体だけ控える（md の参照の別名を当てる）
                const real = realOf(abs);
                if (real) { symlinkReal.set(abs, real); }
                continue;
            }
            if (d.isDirectory()) { walk(abs, depth + 1); continue; }
            if (d.isFile() && isHtmlFileName(name)) {
                // spec 20261119-1746 D5: HTML は起点として集め、走査の後でまとめてたどる（同じ HTML・CSS を読み直さない）。
                // 数では打ち切らない（regressions F6）
                if (!excluded(abs)) { htmlRoots.push(abs); }
                continue;
            }
            if (!d.isFile() || !/\.md$/i.test(name)) { continue; }
            if (excluded(abs)) { continue; }
            if (++scanned > maxFiles) { aborted = true; return; }
            let body = '';
            try { body = fs.readFileSync(abs, 'utf8'); } catch { continue; }
            const r = extractAllAssetRefs(body);
            const mdDir = path.dirname(abs);
            for (const ref of [...r.images, ...r.files, ...r.mdLinks]) {
                if (!ref || /^(https?:|data:|file:|fractal:|vscode-)/i.test(ref)) { continue; }
                // data-safety F3: URL の字面と decode した形の両方（images/my%20pic.png → images/my pic.png）
                for (const key of normalizeMdLinkKeys(ref)) {
                    if (!key) { continue; }
                    const target = path.isAbsolute(key) ? path.resolve(key) : path.resolve(mdDir, key);
                    mdTargets.push(target);
                    // spec 20261119-1746 D5: 残る md が 📎 でつなぐ HTML は、起点から外した HTML でもその参照先を数える
                    if (isHtmlFileName(target) && insideRoot(target)) { htmlRoots.push(target); }
                }
            }
        }
    }
    walk(rootRes, 0);
    for (const t of mdTargets) { addRef(t); }
    if (aborted || htmlRoots.length === 0) { return { refs, aborted }; }
    // regressions F6: 上限なし（linkedfd の中に閉じる）+ この 1 回の走査の中で読み・stat を使い回す
    const html = collectHtmlRefsUnion(htmlRoots, rootRes, { maxFiles: Infinity, maxDepth: Infinity, cache: createHtmlWalkCache() });
    for (const p of html.paths) { refs.add(p); } // 字面・実体・root の字面に戻した形が入っている（collectHtmlRefsUnion）
    return { refs, aborted: html.truncated };
}
