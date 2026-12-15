/**
 * folder-view-ops.ts — リンクしたフォルダ（folder link の先 = linkedfd）の中の操作と、linkedfd ⇄ note の運び方の正典
 * （spec 20261216-0102-mcp-remaining-parity D1 / D3 / ADR-0022）。
 *
 * 前は notes-message-handler.ts の中にあった（あの module は vscode を import する通知の口を持つので MCP の bundle に入れられない）。
 * 画面（notesEditorProvider → notes-message-handler が re-export）と MCP の fractal_folder が同じ関数を通る（写さない —
 * L-20261027-mcp-mirror-drift）。vscode に依存しない: 通知（運べなかった参照・後始末で残したもの）は setFolderViewHostNotices で
 * 差し込む（notes-message-handler が読み込まれるときに画面の通知 — html-asset-notify / cleanup-reasons — を入れる。MCP は入れない:
 * 受け皿 htmlResults で結果を受け、文は deps.showErrorMessage で受ける）。fs の書き込みは今までどおり（MCP は guard の withAtomicWrites で
 * tmp + rename・記録から戻す）。
 *
 * - 中の操作: folderViewCreate（New Markdown / New Folder）・folderViewRename・folderViewDelete（ゴミ箱）・folderViewDuplicate・
 *   folderViewMove（移動 / 複製 — md・HTML は資産ごと運び、後始末は正典 census）。どれも root の引き方（FolderRootResolver）と DI の deps だけを受ける
 * - linkedfd → note ツリー（取り込み — 複製）: copyLinkedEntryIntoTree（画面の folderViewMoveToTree が呼ぶ中身。md は資産ごと・フォルダは
 *   registerFolderTreeFromFs・canvas は画像ごと・HTML は参照先ごと）
 * - 画面に出るものの決まり: readFolderEntriesAt（symlink はたどらない・隠しは showHidden のときだけ・フォルダが先）
 */
import * as fs from 'fs';
import * as path from 'path';
import { NotesFileManager } from './notes-file-manager';
import { walkFolderEntries, copyFolderRecursive, DirWalkEntry } from './folder-copy-engine';
import {
    copyFileEntity, generateUniqueFileNamePreserving, transferMdWithAssets, noteCoords, adjacentCoords, mdCoords, makeTransferCoords,
    duplicateMdEntity, HtmlAssetOutcome, MdPasteAssetReport,
} from './paste-asset-handler';
import { isHtmlFileName, htmlDestAdjacent, transferHtmlWithAssets, HtmlTransferResult, HtmlDest } from './html-asset-transfer';
import { emptyCleanupReport, planSourceCleanup } from './notes-asset-mover';
import type { SourceCleanupReport } from './notes-asset-mover';
import { verifyMovedCopy } from './moved-copy-check';
import type { BodyDigest, MovedCopy } from './moved-copy-check';
import { computeHtmlClosure, hasNonClosureDescendant, FolderImportEntry } from './folder-import';
import { safeResolveUnderFolderRoot } from './path-safety';
import { readFolderViewExpanded, saveFolderViewExpanded, readFolderViewShowHidden, saveFolderViewShowHidden } from './folderview-state';
import { classifyRenameTarget, renameThroughFreeName } from './case-only-rename';
import { isViewerTarget } from './viewer-target';
import { extractFirstH1 } from './md-h1-utils';
import { resolveSubpageTitle } from './md-subpage-utils';
import { linkedfdRootOf } from './linkedfd-boundary';
import { isCanvasFilePath } from './tree-item-kinds';
import { FolderViewEntry, joinRel, readFolderEntriesAt } from './folder-view-entries';
export { joinRel, readFolderEntriesAt };
export type { FolderViewEntry };

/** 画面へ送る口（notes-message-handler の NotesSender と同じ形） */
export interface FolderViewSender {
    postMessage(message: unknown): void;
}

/** folder link の id → リンク先の実フォルダ（NotesFileManager.resolveFolderRoot。MCP は guard が確かめた 1 つだけを返す） */
export type FolderRootResolver = Pick<NotesFileManager, 'resolveFolderRoot'>;

/**
 * 画面にだけある知らせ（vscode の通知 — notes-message-handler が読み込まれるときに入れる）。入れないとき（MCP）は何も知らせない
 * （運べなかった参照は受け皿 htmlResults・後始末の文は deps.showErrorMessage に既定の文で届く）
 */
export interface FolderViewHostNotices {
    /** 運んだ HTML・md の参照先のうち運べなかったものを 1 回の操作で 1 回知らせる（画面: html-asset-notify の notifyHtmlAssetResults） */
    notifyHtml(items: HtmlAssetOutcome[]): void;
    /** 後始末で数えきれなかった・残したものの文（画面: cleanup-reasons の sourceCleanupWarnings — 7 つの言語） */
    cleanupWarnings(kind: 'folder-move', root: string, report: SourceCleanupReport, subjectName: string): string[];
}

const DEFAULT_HOST_NOTICES: FolderViewHostNotices = {
    notifyHtml: () => undefined,
    cleanupWarnings: (_kind, folderRoot, report, subjectName) => (report.problems.length
        ? [`${subjectName}: リンクしたフォルダの中を数えきれなかったので、一緒に運んだ画像・添付は元の所に残しました（${report.problems.map((p) => `${p.kind}: ${path.relative(folderRoot, p.path) || '.'}`).join(', ')}）`]
        : []),
};
let hostNotices: FolderViewHostNotices = DEFAULT_HOST_NOTICES;

/** 画面の知らせを入れる（notes-message-handler — 画面だけ）。null で既定（何も知らせない）に戻す */
export function setFolderViewHostNotices(n: FolderViewHostNotices | null): void {
    hostNotices = n || DEFAULT_HOST_NOTICES;
}

/** FR-MSEL-04 / NFR-MSEL-03 (§4-4): batch 実行の集計結果（通知は 1 回だけ）。 */
export interface BatchOutcome {
    succeeded: number;
    failed: number;
    skipped: number;
    /** skip / fail の理由ごとの件数（通知文の材料）。 */
    reasons: Record<string, number>;
}

/** FR-FLV: 面間移動（複製成功 → 元 trash = INV-5）の VS Code 依存注入。 */
export interface FolderMoveDeps {
    showErrorMessage(message: string): void;
    t(key: string): string | undefined;
    /** trash 削除（workspace.fs.delete {useTrash:true}） */
    trashDelete(absPath: string, recursive: boolean): Promise<void>;
    /** 完全削除（useTrash:false）— FR-FLV-34: 移動系の trash 失敗フォールバック専用（純削除には使わない） */
    deleteFile?(absPath: string, recursive: boolean): Promise<void>;
    /** 画像 insert 用の表示 URI（asWebviewUri） */
    toDisplayUri(absPath: string): string;
    // ── FR-MSEL-02/04 / NFR-MSEL-02/03 (§4-3b / §4-4): 複数選択 D&D の batch 実行 ──
    // 🔴 optional にしているのは既存の単一経路の呼び出しを壊さないため。**batch 経路では必須**
    //（未注入なら `runBatchTransfer` の既定に落ちず ゲートを迂回するので、batch 関数の冒頭で検査する）
    /** 201〜2000 件の確認 modal（false = 取り込まない） */
    confirmLarge?(totalCount: number): Promise<boolean> | boolean;
    /**
     * FR-FDP-09 / NFR-FDP-06（TASK-08）: 「何が動いたか」の集計内訳通知。
     * undo が無い面なので、これがユーザーの唯一の手がかりになる（optional = 既存の単一経路を壊さない）。
     */
    showInformationMessage?(message: string): void;
    /** 2000 件超の上限通知（1 回だけ） */
    notifyLimitExceeded?(error: 'too_many' | 'too_deep'): void;
    /** 集計通知（**1 回だけ**。全成功なら呼ばれない） */
    notifyOutcome?(outcome: BatchOutcome): void;
}

/** 元実体を trash（best-effort — 失敗しても複製済みなのでデータ損失なし。ログのみ）。@returns 消せたか（ゴミ箱か完全削除のフォールバック） */
/** relPath（'' = root）の親 dir 相対を返す（notes-folder-view.js の parentRelOf と同義の host 版） */
export function parentRelOf(relPath: string): string {
    return relPath.indexOf('/') >= 0 ? relPath.slice(0, relPath.lastIndexOf('/')) : '';
}

/** folder view fs 操作の失敗通知（例外は message のみ整形して埋め込む — 生 `${e}` を出さない） */
export function notifyOperationFailed(
    deps: { showErrorMessage: (m: string) => void; t: (k: string) => string | undefined },
    e: unknown
): void {
    const detail = e instanceof Error ? e.message : String(e);
    deps.showErrorMessage(deps.t('folderViewOperationFailed') || `Operation failed: ${detail}`);
}

/**
 * 動かした本体（移動先への複製を確かめた md・HTML・ファイル）をゴミ箱へ。ゴミ箱が使えなければ FR-FLV-34 / ADRL-FVR-2 の完全削除へ
 * 切り替える（本体だけ — 移動先に写しがある）。一緒に運んだ資産には使わない（spec 20261207-1323 D6 — 資産はゴミ箱だけ。
 * 残る参照の数え違いで消すと戻せない — CV-1）
 * spec 20261207-1323（2026-12-08 追記 / CRS-AC-7）: 完全に消す前に、移動先の写し（copy）が (1) 元と別の実体で (2) 中身が元と同じかを
 * 確かめる（verifyMovedCopy）。どちらかが合わない・確かめられない・写しを渡されていないなら消さずに元を残して知らせる。
 * ゴミ箱へ移す経路は今までどおり（確かめない — 戻せる）。
 * export はテスト（cleanup-delete-paths の CRS-AC-7 — 移動の経路からは作れない「写しが元そのもの」を直に渡す）のため。
 * 呼ぶのは移動の後始末（cleanupFvMoveSource・finalizeSourceSide）だけ
 */
export async function trashSourceBestEffort(deps: FolderMoveDeps, absPath: string, copy: MovedCopy | null): Promise<boolean> {
    try {
        await deps.trashDelete(absPath, false);
        return true;
    } catch (e) {
        // FR-FLV-34 / ADRL-FVR-2（ユーザー裁定 2026-08-21 — W2 裁定の部分改訂）: 本関数の呼び出し面は
        // 制御フロー上すべて「dest への複製成功後」= 完全削除してもデータは dest に実在。trash 不能環境
        //（vscode server 等）で「移動が複製になる」縮退を解消する。純削除（Delete/Rename）は対象外。
        if (deps.deleteFile) {
            // spec 20261207-1323（2026-12-08 追記）: 「データは dest に実在」を消す直前に確かめる。大文字小文字だけ違う名前・symlink・
            // hard link の先が元そのもの（消すと何も残らない）、写しが切れている・書き換わった・元が写したあとに書き換わった、のどれでも消さない
            const check = await verifyMovedCopy(absPath, copy);
            if (!check.ok) {
                console.warn('[Notes] folder view move: trash unavailable and the copy at the destination could not be verified — original kept:',
                    check.reason, absPath, copy ? copy.absPath : '(no copy)');
                try {
                    deps.showErrorMessage(
                        (deps.t('folderViewMoveCopyUnverified')
                            || 'Moved copy created, but Trash is unavailable and the copy could not be verified as a separate file with the same content, so the original was kept: ')
                        + path.basename(absPath)
                    );
                } catch { /* 通知自体の失敗は握る（元は残っている） */ }
                return false;
            }
            try {
                await deps.deleteFile(absPath, false);
                console.warn('[Notes] folder view move: trash unavailable — source removed permanently (copy verified at dest):', absPath);
                return true; // 移動成立（通知不要）
            } catch (e2) {
                console.error('[Notes] folder view move: permanent-delete fallback also failed:', e2);
            }
        }
        // W2（2026-08-18）: silent 握り禁止 — 「コピーは作成済み・元の削除に失敗」を可視化して元は残す
        console.error('[Notes] folder view move: source trash failed (copy already done, no data loss):', e);
        try {
            deps.showErrorMessage(
                (deps.t('folderViewTrashFailed') || 'Moved copy created, but failed to move the original to Trash: ')
                + path.basename(absPath)
            );
        } catch { /* 通知自体の失敗は握る（本体は既に完了） */ }
        return false;
    }
}

/**
 * FR-ACD-01（sprint 20260822-051129 — ユーザー裁定）: fv 起点 md 移動の source 側削除フェーズ。
 * - 全成功条件: copyFailed が 1 件でもあれば **md 含め何も削除しない**（部分成功での削除はデータ不整合）
 * - 削除対象 = 実際に複製された資産（report.copied）のみ。missing/containment-skip（skipped）は対象外
 * - spec 20261207-1323-cleanup-reference-safety D1 / D4 / D6（CV-1）: 残る参照は正典 census（notes-asset-mover.planSourceCleanup —
 *   linkedfd の中の md・HTML・canvas・.out を全部読む。md の生の HTML・canvas の画像とカード・.out の node の画像・添付も数える）で数え、
 *   どれも使っていない資産だけをゴミ箱へ。今までは md と HTML しか読まず、同じフォルダの canvas・.out が使う画像を消していた。
 *   数えきれない（読めない文書・大きすぎるフォルダ）ときは資産を全部残して知らせる。
 * - 資産はゴミ箱だけ（ゴミ箱が使えなければ残して知らせる — D6。完全に消すフォールバックは使わない）。動かした md・HTML 本体は
 *   今までどおり trashSourceBestEffort（ADRL-FVR-2: 移動先に写しを確かめた本体だけ、ゴミ箱が無い環境では完全に消す）。本体を
 *   消せなかったら資産には触らない（本体がまだ資産を使っている）
 * - note 起点（MoveIn/MoveFromMd）・cross-note は従来どおり温存（本関数を呼ばない）
 * - spec 20261119-1746-html-asset-import D8: HTML の移動も同じ形（srcAbs = 動かす HTML・report = transferHtmlWithAssets の report）。
 *   一緒に運んだ md・HTML（report.copied の md・HTML）は残る参照の起点にしない（ほかの md・HTML・canvas・.out が指していれば残す）
 * - spec 20261119-1746（data-safety F2 / regressions F4）: 同じ linkedfd の中の移動は followLinks: 'embedded' で運ぶので、
 *   report.copied は埋め込まれるもの（画像・CSS・script・フォント・iframe）だけ。`<a href>` の先のページは運ばず・消さない。
 *   htmlOutcomes（この移動で運んだ HTML の結果 — md の 📎 の HTML を含む）に failed・truncated があれば部分失敗 = 何も消さない
 * - spec 20261207-1323（2026-12-08 追記 / CRS-AC-7）: copy = 移動先に作った本体の写し（ゴミ箱が使えないとき、完全に消す前に
 *   trashSourceBestEffort が確かめる。md・HTML はリンクを書き換えて写すので、写す関数が残した BodyDigest と比べる）
 */
export async function cleanupFvMoveSource(
    deps: FolderMoveDeps,
    rootAbs: string,
    srcAbs: string,
    copy: MovedCopy | null,
    report: MdPasteAssetReport,
    htmlOutcomes?: HtmlAssetOutcome[]
): Promise<{ partialFail: boolean }> {
    if (report.copyFailed.length > 0 || htmlOutcomesIncomplete(htmlOutcomes)) {
        console.error('[Notes] fv move: partial attachment copy failure — source untouched:', report.copyFailed);
        deps.showErrorMessage(
            (deps.t('folderViewMovePartialFail') || 'Moved copy created, but some attachments failed to copy — original files were kept: ')
            + path.basename(srcAbs)
        );
        // TASK-18 (QUAL-6): batch 経路が「成功」に数えないよう部分失敗を戻り値でも伝える
        // （通知の抑止だけでは集計に穴が残り、利用者が失敗を検知できない）
        return { partialFail: true };
    }
    // md・HTML 本体（残る参照を数える前 — 上の data-safety F2）。本体を消せなかった（知らせ済み）なら資産はそのまま（本体がまだ使っている）
    if (!(await trashSourceBestEffort(deps, srcAbs, copy))) { return { partialFail: false }; }
    const plan = planSourceCleanup({ root: rootAbs, kind: 'folder', subjects: [srcAbs], candidates: report.copied.map((p) => ({ absPath: p })) });
    if (plan.problems.length > 0) {
        console.warn('[Notes] fv move: the linked folder could not be checked completely — accompanied assets kept (safe side):', plan.problems);
        deps.showErrorMessage(hostNotices.cleanupWarnings('folder-move', rootAbs, { ...emptyCleanupReport(), problems: plan.problems }, path.basename(srcAbs)).join(' '));
        return { partialFail: false };
    }
    const failed: string[] = [];
    for (const c of plan.remove) {
        try {
            await deps.trashDelete(c.absPath, false);
        } catch (e) {
            console.error('[Notes] fv move: an accompanied asset could not be moved to the trash (kept):', c.absPath, e);
            failed.push(c.absPath);
        }
    }
    if (failed.length > 0) {
        deps.showErrorMessage((deps.t('folderViewTrashFailed') || 'Moved copy created, but failed to move the original to Trash: ')
            + failed.map((p) => path.relative(rootAbs, p) || path.basename(p)).join(', '));
    }
    return { partialFail: false };
}

/** spec 20261119-1746（data-safety F2）: 運んだ HTML の結果に、コピーできなかった・上限で運ばなかった参照があるか */
export function htmlOutcomesIncomplete(items?: HtmlAssetOutcome[]): boolean {
    return (items || []).some((o) => !!o && !!o.result && (o.result.truncated || o.result.failed.length > 0));
}

/**
 * spec 20261119-1746（data-safety F2 / regressions F4）: 元と先がどれも同じ linkedfd（root）の中なら 'embedded'
 * （`<a href>` の先のページは運ばず元のファイルを指す — 移動の後始末でリンク先のページを巻き込まない）。
 * linkedfd をまたぐ・Fractal との間は 'all'（D7: リンク先も運ぶ）。判定は host が実パスで行う（linkedfdRootOf）
 */
export function fvFollowLinks(root: string, paths: Array<string | null | undefined>): 'all' | 'embedded' {
    const r = linkedfdRootOf([root], root);
    if (!r) { return 'all'; }
    return paths.every((p) => !!p && linkedfdRootOf([root], p) === r) ? 'embedded' : 'all';
}

/**
 * spec 20261119-1746（data-safety F2）: linkedfd の経路で file 実体を 1 つ運ぶ。copyFileEntity と同じ契約（成功 = 運んだ先 /
 * 失敗 = null・元は無傷）で、HTML のときだけ followLinks を渡す（'all' は copyFileEntity そのもの）
 * bodyDigest = HTML 本体を書き換えて写したときの「読んだ元」「書いた写し」（CRS-AC-7 — 完全に消す前の確かめに使う。opt-in）
 */
export function copyFvFileEntity(
    srcAbs: string,
    dest: HtmlDest,
    preferredName: string,
    opts: { sourceRoots: string[]; report?: MdPasteAssetReport; followLinks: 'all' | 'embedded'; bodyDigest?: BodyDigest }
): { destAbs: string; newName: string; html: HtmlTransferResult | null } | null {
    if (opts.followLinks === 'all' || !(isHtmlFileName(preferredName || srcAbs) || isHtmlFileName(srcAbs))) {
        return copyFileEntity(srcAbs, dest, preferredName, { sourceRoots: opts.sourceRoots, report: opts.report, bodyDigest: opts.bodyDigest });
    }
    try {
        const r = transferHtmlWithAssets(srcAbs, dest, {
            preferredName, sourceRoots: opts.sourceRoots, report: opts.report, followLinks: 'embedded', bodyDigest: opts.bodyDigest,
        });
        return { destAbs: r.destHtmlPath, newName: r.newName, html: r };
    } catch {
        return null;
    }
}

/**
 * spec 20261119-1746-html-asset-import: linkedfd の経路（paths.md の L1〜L11）で運んだ HTML の結果の受け皿。
 * 知らせるのは 1 回の操作で 1 回: batch が受け皿（outer）を渡したら成功した分をそこへ積むだけ（batch がループの後に
 * notifyHtmlAssetResults を 1 回呼ぶ）、渡されない単発の操作は commit で自分の分を 1 回知らせる。
 * commit は成功したときだけ呼ぶ（失敗した操作は失敗の通知が別に出ている）。
 */
export function fvHtmlSink(outer?: HtmlAssetOutcome[]): { items: HtmlAssetOutcome[]; commit(): void } {
    const items: HtmlAssetOutcome[] = [];
    return {
        items,
        commit: () => {
            if (outer) { outer.push(...items); } else { hostNotices.notifyHtml(items); }
            items.length = 0;
        },
    };
}

/** spec 20261119-1746 D9: walkFolderEntries の平らな列 → folder-import の木（並びは walk の順。親フォルダは子より先に出る） */
export function folderImportTreeOf(entries: DirWalkEntry[]): { roots: FolderImportEntry[]; dirs: Map<string, FolderImportEntry> } {
    const roots: FolderImportEntry[] = [];
    const kids = new Map<string, FolderImportEntry[]>([['.', roots]]);
    const dirs = new Map<string, FolderImportEntry>();
    for (const e of entries) {
        const list = kids.get(path.dirname(e.rel));
        if (!list) { continue; }
        const name = path.basename(e.rel);
        if (e.kind === 'dir') {
            const children: FolderImportEntry[] = [];
            const node: FolderImportEntry = { kind: 'dir', name, children };
            kids.set(e.rel, children);
            dirs.set(e.rel, node);
            list.push(node);
        } else {
            list.push(/\.md$/i.test(name) ? { kind: 'md', name, absPath: e.abs } : { kind: 'file', name, absPath: e.abs });
        }
    }
    return { roots, dirs };
}

/**
 * FR-FDP-05 / ADRL-0128（TASK-10）: linkedfd のフォルダを **note ツリーへ複製**する正典。
 *
 * 責務を 2 層に分ける:
 * - **層 1（走査）** = `walkFolderEntries`（エンジン）。symlink skip / `showHidden` 追従 /
 *   フォルダ先行の昇順を複製・件数と**共有**する。walk が root を出ないので containment（NFR-FDP-02）が成立。
 * - **層 2（台帳登録）** = 既存 API（`createFolder` / `registerExistingMdFile` / `registerTreeFile`）。
 *   台帳の形は変えない（既存の登録テストが生きる）。
 *
 * 旧 `registerFolderIntoTreeAt` の 3 欠陥をここで同時に塞ぐ:
 *   ① `statSync` 追従 + 入口 1 回だけの clamp → linkedfd root 外へ脱出しうる
 *   ② `registerMarkdownFile(content)` で本文をそのまま登録 → **フォルダ内 md の資産随伴が無い**
 *   ③ `.filter(n => !n.startsWith('.'))` が無条件 → `showHidden` ON で dotfile が黙って消える
 *
 * spec 20261119-1746-html-asset-import（paths.md L4 / D9）: HTML は registerTreeFileFromPath で参照先ごと note の
 * images/ files/ へ（containment = linkedfd root）。HTML が参照するファイル（computeHtmlClosure）は別の項目にせず
 * （HTML と一緒に運ぶ = 二重にコピーしない）、それだけが入ったフォルダも作らない（Import folder と同じ hasNonClosureDescendant）。
 * opts.htmlResults = 運んだ HTML の結果の受け皿（知らせるのは呼ぶ側）。
 */
export async function registerFolderTreeFromFs(
    fileManager: NotesFileManager,
    root: string,
    srcAbs: string,
    parentId: string | null,
    index: number,
    deps: FolderMoveDeps,
    opts?: { showHidden?: boolean; accompanyMd?: boolean; htmlResults?: HtmlAssetOutcome[]; copiedSources?: string[] }
): Promise<{ ok: boolean; folders: number; files: number; skipped: number }> {
    const showHidden = opts?.showHidden === true;
    const accompanyMd = opts?.accompanyMd !== false;   // 既定で随伴（FR-FDP-05 の受け入れ条件）
    const { plan, entries } = await walkFolderEntries(srcAbs, { showHidden });
    if (!plan.ok) {
        // 上限超過・深すぎ・読めない → **0 件処理**（台帳に何も作らない = 既存 canon の 1 段目）
        if (plan.abort === 'too_many_files' || plan.abort === 'too_deep') {
            deps.notifyLimitExceeded?.(plan.abort === 'too_deep' ? 'too_deep' : 'too_many');
        }
        return { ok: false, folders: 0, files: 0, skipped: plan.skipped.length };
    }

    /** rel（src root 相対）→ 作った仮想フォルダ item id。'' は drop 先の親。 */
    const dirIds = new Map<string, string | null>();
    dirIds.set('', parentId);
    const cursors = new Map<string, number>();
    cursors.set('', index);

    const nextIndex = (dirRel: string): number => {
        const c = cursors.get(dirRel) ?? 0;
        cursors.set(dirRel, c + 1);
        return c;
    };
    const createFolderUnder = (dirRel: string, name: string): string | null => {
        const pid = dirIds.get(dirRel) ?? null;
        const st = fileManager.getStructure();
        const siblings = pid && st.items[pid] && (st.items[pid] as { type?: string }).type === 'folder'
            ? ((st.items[pid] as unknown as { childIds: string[] }).childIds) : st.rootIds;
        const at = nextIndex(dirRel);
        const safeIndex = Math.max(0, Math.min(at, siblings.length));
        const afterId = safeIndex > 0 ? siblings[safeIndex - 1] : null;
        const before = new Set(Object.keys(st.items));
        const after = fileManager.createFolder(name || 'folder', pid, afterId);
        const made = Object.keys(after.items).find(
            (id) => !before.has(id) && (after.items[id] as unknown as { type?: string }).type === 'folder');
        return made ?? null;
    };

    // src root 自身のフォルダを作る（`docs` を落としたら note 側に `docs` ができる）
    const rootId = createFolderUnder('', path.basename(srcAbs) || 'folder');
    if (!rootId) { return { ok: false, folders: 0, files: 0, skipped: plan.skipped.length }; }
    dirIds.set('.', rootId);
    cursors.set('.', 0);

    // spec 20261119-1746 D9: HTML が運ぶ参照先（closure ≡ 転送が運ぶ集合）。HTML が無ければ空 = 今までどおり
    const tree = folderImportTreeOf(entries);
    const htmlClosure = computeHtmlClosure(tree.roots, srcAbs);
    const onlyHtmlClosure = (dirRel: string): boolean => {
        const node = tree.dirs.get(dirRel);
        return htmlClosure.size > 0 && !!node && !hasNonClosureDescendant(node, htmlClosure);
    };

    let folders = 1; let files = 0;
    for (const e of entries) {
        const parentRel = path.dirname(e.rel) === '.' ? '.' : path.dirname(e.rel);
        const pid = dirIds.get(parentRel);
        if (pid === undefined) { continue; }   // 親が作れていない（0 件処理の残骸を作らない）
        const name = path.basename(e.rel);
        if (e.kind === 'dir') {
            if (onlyHtmlClosure(e.rel)) { continue; }   // 中身は全部 HTML の参照先（HTML と一緒に note の images/ files/ へ）
            const id = createFolderUnder(parentRel, name);
            if (id) { dirIds.set(e.rel, id); cursors.set(e.rel, 0); folders++; }
            continue;
        }
        if (htmlClosure.has(path.resolve(e.abs))) { continue; }   // D9: HTML の参照先は別の項目にしない
        try {
            if (/\.md$/i.test(name)) {
                if (accompanyMd) {
                    // ② の解消: 画像 / 📎 / subpage 閉包を note 座標へ複製しリンクを書換える。
                    // フォルダ外を指す参照は containment（`extraSourceRoots` = linkedfd root）で
                    // 複製せず原文温存（FR-FDP-05 / NFR-ACC-02b rev2）。
                    const content = fs.readFileSync(e.abs, 'utf8');
                    const title = extractFirstH1(content) || name.replace(/\.md$/i, '');
                    // spec 20261216-0102 D3: copiedSources（MCP の取り込み — 写した元を確かめる）を渡されたときだけ report を付ける（記録だけ — 運び方は同じ）
                    const report: MdPasteAssetReport | undefined = opts?.copiedSources ? { copied: [], copyFailed: [], skipped: [] } : undefined;
                    const r = transferMdWithAssets(
                        e.abs,
                        makeTransferCoords(mdCoords(e.abs), noteCoords(fileManager.getMainFolderPath())),
                        undefined,
                        { extraSourceRoots: [root], htmlResults: opts?.htmlResults, report });
                    if (report && opts?.copiedSources) { opts.copiedSources.push(...report.copied); }
                    fileManager.registerExistingMdFile(path.basename(r.newName, '.md'), title, pid, nextIndex(parentRel));
                } else {
                    const content = fs.readFileSync(e.abs, 'utf8');
                    fileManager.registerMarkdownFile(content, resolveSubpageTitle(content, name), pid, nextIndex(parentRel));
                }
            } else if (isCanvasFilePath(name)) {
                // spec 20261201-1713-canvas: .md と同じく canvas の項目に（画像は note の images/ へ写して src を書き換える。
                // containment = linkedfd root）。読めない canvas（壊れた JSON・未知の version）は今までどおり添付（同じ位置）
                const at = nextIndex(parentRel);
                if (!fileManager.importCanvasFileFromPath(e.abs, pid, at, { sourceRoots: [root] })) {
                    fileManager.registerTreeFile(name, name, pid, at, fs.readFileSync(e.abs));
                }
            } else if (isHtmlFileName(name)) {
                // spec 20261119-1746 L4: HTML は参照先ごと note の images/ files/ へ（containment = linkedfd root）。運べなければ飛ばす
                const reg = fileManager.registerTreeFileFromPath(e.abs, name, pid, nextIndex(parentRel), { sourceRoots: [root] });
                if (!reg) { continue; }
                if (reg.html) { opts?.htmlResults?.push({ name, result: reg.html }); }
            } else {
                fileManager.registerTreeFile(name, name, pid, nextIndex(parentRel), fs.readFileSync(e.abs));
            }
            files++;
        } catch (e2) {
            console.error('[Notes] registerFolderTreeFromFs skip:', e.abs, e2);
        }
    }
    return { ok: true, folders, files, skipped: plan.skipped.length };
}

/**
 * linkedfd のエントリ 1 件（ファイル / フォルダ）を note ツリーへ**複製**する中身（FR-FLV-20 / FR-DCP-01 — linkedfd 側は残す）。
 * 画面の folderViewMoveToTree（notes-message-handler — この後に後始末の分岐 finalizeSourceSide('duplicate') と画面の出し直し）と MCP の
 * fractal_folder の import が同じ関数を通る。md は資産ごと（fv 隣接 → note フラット）・フォルダは registerFolderTreeFromFs・canvas は
 * 画像ごと（読めない canvas は添付）・HTML は参照先ごと（containment = linkedfd root）。失敗したら deps.showErrorMessage（台帳は書かない
 * — INV-5）。copiedSources = 一緒に写した元（md の資産 — MCP が秘密の置き場を確かめる。画面は渡さない）
 * @returns ok（false = 何も登録していない）・root・srcAbs・isDir・mdReport（md の運んだ結果）
 */
export async function copyLinkedEntryIntoTree(
    fileManager: NotesFileManager,
    folderLinkId: string,
    relPath: string,
    parentId: string | null,
    index: number,
    deps: FolderMoveDeps,
    htmlItems: HtmlAssetOutcome[],
    copiedSources?: string[]
): Promise<{ ok: false } | { ok: true; root: string; srcAbs: string; isDir: boolean; mdReport: MdPasteAssetReport | null }> {
    const root = fileManager.resolveFolderRoot(folderLinkId);
    if (!root) {
        deps.showErrorMessage(deps.t('folderLinkBroken') || 'Linked folder not found. Re-link it first.');
        return { ok: false };
    }
    const srcAbs = safeResolveUnderFolderRoot(root, relPath);
    if (!srcAbs || !fs.existsSync(srcAbs)) { return { ok: false }; }
    // FR-FDP-05 / ADRL-0128（TASK-10）: **フォルダも受理する**（旧実装はここで拒否していた）。
    // 走査 + 台帳登録は正典 `registerFolderTreeFromFs` に委譲し、意味論は複製（linkedfd 側は残す）。
    if (fs.lstatSync(srcAbs).isDirectory()) {
        const r = await registerFolderTreeFromFs(
            fileManager, root, srcAbs, parentId, index, deps,
            { showHidden: readFolderViewShowHidden(root), accompanyMd: true, htmlResults: htmlItems, copiedSources });
        return r.ok ? { ok: true, root, srcAbs, isDir: true, mdReport: null } : { ok: false };
    }
    const base = path.basename(srcAbs);
    let mdMoveReport: MdPasteAssetReport | null = null; // FR-ACD-01: md 分岐の複製結果（file 分岐は従来経路）
    try {
        if (/\.md$/i.test(base)) {
            const content = fs.readFileSync(srcAbs, 'utf8');
            const title = extractFirstH1(content) || base.replace(/\.md$/i, '');
            // 随伴転送（FR-ACC-02: fv 隣接座標 → note フラット座標へ変換）。台帳登録は新 md 1 件のみ
            //（closure md は台帳外 = liveness は md-link closure）。throw は外側 catch = 従来の失敗経路
            const report: MdPasteAssetReport = { copied: [], copyFailed: [], skipped: [] };
            const r = transferMdWithAssets(srcAbs, makeTransferCoords(mdCoords(srcAbs), noteCoords(fileManager.getMainFolderPath())), undefined, { extraSourceRoots: [root], report, htmlResults: htmlItems }); // NFR-ACC-02b rev2: linkedfd root 境界
            if (copiedSources) { copiedSources.push(...report.copied); }
            fileManager.registerExistingMdFile(path.basename(r.newName, '.md'), title, parentId, index);
            mdMoveReport = report;
        } else {
            // spec 20261201-1713-canvas: .canvas は .md と同じく note の canvas の項目にする（importCanvasFileFromPath — 画像は
            // note の images/ へ空いた名前で写して src を書き換える。containment = linkedfd root。リンクカードの先は運ばない）。
            // 読めない canvas（壊れた JSON・未知の version）は null → 下の添付（今までどおり）
            const canvasId = isCanvasFilePath(base)
                ? fileManager.importCanvasFileFromPath(srcAbs, parentId, index, { sourceRoots: [root] })
                : null;
            if (!canvasId) {
                // spec 20261119-1746 L4: 場所が分かるので registerTreeFileFromPath（HTML は参照先ごと note の images/ files/ へ。
                // containment = linkedfd root）。ほかは今までどおり files/ へ sanitize + uniquify してコピー。運べなければ失敗の経路へ
                const reg = fileManager.registerTreeFileFromPath(srcAbs, base, parentId, index, { sourceRoots: [root] });
                if (!reg) { throw new Error(`copy failed: ${base}`); }
                if (reg.html) { htmlItems.push({ name: base, result: reg.html }); }
            }
        }
    } catch (e) {
        notifyOperationFailed(deps, e);
        return { ok: false }; // 登録失敗 → 元不変（INV-5）
    }
    return { ok: true, root, srcAbs, isDir: false, mdReport: mdMoveReport };
}

/**
 * FR-FLV: folder view fs 操作の VS Code 依存注入（unit テストは明示 recorder）。
 */
export interface FolderViewDeps {
    showInputBox(options: any): Promise<string | undefined>;
    showErrorMessage(message: string): void;
    t(key: string): string | undefined;
    /** trash 削除（workspace.fs.delete {useTrash:true, recursive} — 恒久削除 API は使わない） */
    trashDelete(absPath: string, recursive: boolean): Promise<void>;
    /** md → md sidepanel（SidePanelManager.openFile） */
    openMdInSidePanel(absPath: string): void | Promise<void>;
    /** pdf/html → viewer sidepanel（tryOpenViewerPanel） */
    openViewerPanel(absPath: string): void | Promise<void>;
    /** その他 → OS 既定アプリ */
    openExternal(absPath: string): void | Promise<void>;
    /** folderRoot を webview localResourceRoots へ union（ensureResourceRootForFile precedent） */
    ensureResourceRoot(rootAbs: string): void;
    /** fs.rename の注入 seam（unit で EXDEV 等を再現するため。provider は fs.renameSync を渡す） */
    renameFs(absSrc: string, absDst: string): void;
    /** FR-FLV-15 (#17): エントリを OS ファイラで表示（revealFileInOS） */
    revealInOS(absPath: string): void;
    /** FR-FLV-15 (#18): エントリ絶対パスを OS clipboard へ（webview に返さない） */
    clipboardWriteText(text: string): void;
}

const FOLDER_VIEW_SEARCH_VISIT_CAP = 10000;
const FOLDER_VIEW_SEARCH_HIT_CAP = 500;
const FOLDER_VIEW_SEARCH_CHUNK = 500;

// 一覧の決まり（FolderViewEntry・joinRel・readFolderEntriesAt）は folder-view-entries（MCP の guard も同じ関数 — 前の import 先も保つため re-export）

/** 操作後のリフレッシュ用: 対象 dir の list 結果を送る（clamp 失敗・読めない場合は送らない）。 */
export function sendFolderViewList(fileManager: FolderRootResolver, folderLinkId: string, relPath: string, sender: FolderViewSender): void {
    const root = fileManager.resolveFolderRoot(folderLinkId);
    if (!root) { return; }
    const absDir = safeResolveUnderFolderRoot(root, relPath);
    if (!absDir) { return; }
    const showHidden = readFolderViewShowHidden(root);
    let entries: FolderViewEntry[] = [];
    try { entries = readFolderEntriesAt(absDir, relPath, showHidden); } catch { return; }
    sender.postMessage({ type: 'folderViewListResult', folderLinkId, relPath, entries, showHidden });
}

/** FR-FLV-11 (#6): 1 階層 list。broken/clamp 違反は error 付き応答（entries 空）。 */
export async function folderViewList(
    fileManager: FolderRootResolver,
    folderLinkId: string,
    relPath: string,
    sender: FolderViewSender
): Promise<boolean> {
    const root = fileManager.resolveFolderRoot(folderLinkId);
    if (!root) {
        sender.postMessage({ type: 'folderViewListResult', folderLinkId, relPath, entries: [], error: 'broken' });
        return false;
    }
    const absDir = safeResolveUnderFolderRoot(root, relPath);
    if (!absDir) {
        sender.postMessage({ type: 'folderViewListResult', folderLinkId, relPath, entries: [], error: 'clamp' });
        return false;
    }
    const showHidden = readFolderViewShowHidden(root);
    let entries: FolderViewEntry[] = [];
    try {
        entries = readFolderEntriesAt(absDir, relPath, showHidden);
    } catch {
        sender.postMessage({ type: 'folderViewListResult', folderLinkId, relPath, entries: [], error: 'read' });
        return false;
    }
    // FR-FLV-26 (#6 改訂): root の list に開閉状態を同梱（現状 fs 優先 — 実在する dir のみ。
    // 消滅分は sidecar からも prune 保存 = 「読み込んだときの食い違いは現状優先・無ければ隠しファイルからも削除」）
    if (relPath === '') {
        const saved = readFolderViewExpanded(root);
        const alive = saved.filter((rel) => {
            const abs = safeResolveUnderFolderRoot(root, rel);
            try { return !!abs && fs.existsSync(abs) && fs.statSync(abs).isDirectory(); } catch { return false; }
        });
        if (alive.length !== saved.length) { saveFolderViewExpanded(root, alive); }
        sender.postMessage({ type: 'folderViewListResult', folderLinkId, relPath, entries, savedExpanded: alive, showHidden });
        return true;
    }
    sender.postMessage({ type: 'folderViewListResult', folderLinkId, relPath, entries, showHidden });
    return true;
}

/**
 * FR-FLV-12 (#7): 名前部分一致検索（case-insensitive）。非同期チャンク走査 +
 * 上限（累計 10,000 走査 or 500 ヒットで truncated 打ち切り — NFR-FLV-02）。
 */
export async function folderViewSearch(
    fileManager: FolderRootResolver,
    folderLinkId: string,
    query: string,
    sender: FolderViewSender
): Promise<boolean> {
    const root = fileManager.resolveFolderRoot(folderLinkId);
    if (!root) {
        sender.postMessage({ type: 'folderViewSearchResult', folderLinkId, query, hits: [], truncated: false, error: 'broken' });
        return false;
    }
    const q = String(query || '').toLowerCase();
    const hits: FolderViewEntry[] = [];
    let visited = 0;
    let truncated = false;
    // BFS（root から）。symlink 非追従・隠し除外は readFolderEntriesAt と同一規律
    //（QUAL-2 = FR-FLV-31: dotfile 除外は showHidden トグルに追従 — list に見えるのに検索で見つからない非対称を作らない）。
    const showHidden = readFolderViewShowHidden(root);
    const queue: string[] = [''];
    outer: while (queue.length > 0) {
        const rel = queue.shift() as string;
        const absDir = safeResolveUnderFolderRoot(root, rel);
        if (!absDir) { continue; }
        let dirents: fs.Dirent[];
        try { dirents = fs.readdirSync(absDir, { withFileTypes: true }); } catch { continue; }
        for (const d of dirents) {
            const name = String(d.name);
            if ((!showHidden && name.startsWith('.')) || d.isSymbolicLink()) { continue; }
            if (!d.isDirectory() && !d.isFile()) { continue; }
            visited++;
            if (q && name.toLowerCase().includes(q)) {
                hits.push({ name, relPath: joinRel(rel, name), isDir: d.isDirectory() });
                if (hits.length >= FOLDER_VIEW_SEARCH_HIT_CAP) { truncated = true; break outer; }
            }
            if (d.isDirectory()) { queue.push(joinRel(rel, name)); }
            if (visited >= FOLDER_VIEW_SEARCH_VISIT_CAP) { truncated = true; break outer; }
            if (visited % FOLDER_VIEW_SEARCH_CHUNK === 0) {
                await new Promise<void>((resolve) => setImmediate(resolve)); // UI ブロック禁止（非同期チャンク）
            }
        }
    }
    sender.postMessage({ type: 'folderViewSearchResult', folderLinkId, query, hits, truncated });
    return true;
}

/** FR-FLV-14/23 (#8): open 分岐 — md=sidepanel / viewer 対象=viewer sidepanel / 他=外部起動。 */
export async function folderViewOpen(
    fileManager: Pick<NotesFileManager, 'resolveFolderRoot' | 'recordViewerFileHistory'>,
    folderLinkId: string,
    relPath: string,
    deps: FolderViewDeps
): Promise<boolean> {
    const root = fileManager.resolveFolderRoot(folderLinkId);
    if (!root) {
        deps.showErrorMessage(deps.t('folderLinkBroken') || 'Linked folder not found. Re-link it first.');
        return false;
    }
    const abs = safeResolveUnderFolderRoot(root, relPath);
    if (!abs || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
        deps.showErrorMessage(deps.t('folderViewOpenFailed') || 'Cannot open the selected file.');
        return false;
    }
    deps.ensureResourceRoot(root); // note 外パスの webview 到達（ensureResourceRootForFile precedent）
    const base = path.basename(abs);
    const isMdOpen = /\.md$/i.test(base);
    if (!isMdOpen) {
        // FR-RCT-02: fv からの file open を Recent に記録。viewer sidepanel / 外部起動 = side（D2。md は
        // openMdInSidePanel → sidePanel.openFile の onFileOpened が side で記録する）
        fileManager.recordViewerFileHistory(abs, 'side');
    }
    if (isMdOpen) {
        await deps.openMdInSidePanel(abs);
    } else if (isViewerTarget(base)) {
        await deps.openViewerPanel(abs);
    } else {
        await deps.openExternal(abs);
    }
    return true;
}

/** FR-FLV-31: 隠しファイル表示トグル（sidecar upsert → root list 再送。filter は list 生成の一点共有）。 */
export async function folderViewToggleHidden(
    fileManager: FolderRootResolver,
    folderLinkId: string,
    sender: FolderViewSender
): Promise<boolean> {
    const root = fileManager.resolveFolderRoot(folderLinkId);
    if (!root) {
        sender.postMessage({ type: 'folderViewListResult', folderLinkId, relPath: '', entries: [], error: 'broken' });
        return false;
    }
    saveFolderViewShowHidden(root, !readFolderViewShowHidden(root));
    return folderViewList(fileManager, folderLinkId, '', sender);
}

/** FR-FLV-15 (#9): New Markdown / New Folder（showInputBox → 同名エラー中断）。 */
export async function folderViewCreate(
    fileManager: FolderRootResolver,
    folderLinkId: string,
    parentRelPath: string,
    kind: 'md' | 'folder',
    deps: FolderViewDeps,
    sender: FolderViewSender
): Promise<boolean> {
    const root = fileManager.resolveFolderRoot(folderLinkId);
    if (!root) {
        deps.showErrorMessage(deps.t('folderLinkBroken') || 'Linked folder not found. Re-link it first.');
        return false;
    }
    const name = await deps.showInputBox({
        prompt: kind === 'md'
            ? (deps.t('folderViewNewMarkdownPrompt') || 'New Markdown file name')
            : (deps.t('folderViewNewFolderPrompt') || 'New folder name'),
    });
    if (name === undefined || name === null || String(name).trim() === '') { return false; } // キャンセル = 副作用ゼロ
    let entryName = String(name).trim();
    if (kind === 'md' && !/\.md$/i.test(entryName)) { entryName += '.md'; }
    const abs = safeResolveUnderFolderRoot(root, joinRel(parentRelPath, entryName));
    if (!abs) {
        deps.showErrorMessage(deps.t('folderViewInvalidName') || 'Invalid name.');
        return false;
    }
    if (fs.existsSync(abs)) {
        deps.showErrorMessage(deps.t('folderViewNameConflict') || 'An entry with the same name already exists.');
        return false;
    }
    try {
        if (kind === 'md') {
            // FR-FLV-15 再オープン①: 入力名を H1 として初期内容に書く（空ファイル禁止）。stem = .md strip 後
            const stem = entryName.replace(/\.md$/i, '');
            fs.writeFileSync(abs, `# ${stem}\n`);
        } else {
            fs.mkdirSync(abs);
        }
    } catch (e) {
        notifyOperationFailed(deps, e);
        return false;
    }
    sendFolderViewList(fileManager, folderLinkId, parentRelPath, sender);
    return true;
}

/** FR-FLV-15/28 (#10): rename（同名エラー中断・元名維持）。newName は webview インライン編集で確定済み
 *（FR-FLV-28 再オープン① — showInputBox 方式は廃止。空・不変は no-op）。
 * spec 20261208-1354-fv-case-only-rename: 大文字小文字（と NFC / NFD）だけを変える付け直し（Memo.md → memo.md）は同名衝突に数えない。 */
export async function folderViewRename(
    fileManager: FolderRootResolver,
    folderLinkId: string,
    relPath: string,
    newName: string,
    deps: FolderViewDeps,
    sender: FolderViewSender
): Promise<boolean> {
    const root = fileManager.resolveFolderRoot(folderLinkId);
    if (!root) {
        deps.showErrorMessage(deps.t('folderLinkBroken') || 'Linked folder not found. Re-link it first.');
        return false;
    }
    const absSrc = safeResolveUnderFolderRoot(root, relPath);
    if (!absSrc || !fs.existsSync(absSrc)) { return false; }
    const next = newName;
    if (next === undefined || next === null || String(next).trim() === '') { return false; }
    if (String(next).trim() === path.basename(absSrc)) { return false; } // 不変 = no-op
    const parentRel = parentRelOf(relPath);
    const absDst = safeResolveUnderFolderRoot(root, joinRel(parentRel, String(next).trim()));
    if (!absDst) {
        deps.showErrorMessage(deps.t('folderViewInvalidName') || 'Invalid name.');
        return false;
    }
    // spec 20261208-1354 D1: 新しい名前の空きは lstat で見る（symlink はたどらない。壊れた symlink は上の clamp が先に断る）。
    // 'alias' = 大文字小文字（と NFC / NFD）だけ違う綴りで元の項目そのものに当たる（大文字小文字を区別しない APFS・NTFS など）→ 断らず、
    // 同じフォルダの空いている一時の名前を経由して 2 回 rename する（2 回目が失敗したら元の名前に戻す）。
    // 'taken' = 別の実体がある → 今までどおり断る。'free'（大文字小文字を区別する Linux などの Memo.md → memo.md も）→ 今までどおり 1 回
    const target = classifyRenameTarget(absSrc, absDst);
    if (target === 'taken') {
        deps.showErrorMessage(deps.t('folderViewNameConflict') || 'An entry with the same name already exists.');
        return false;
    }
    if (target === 'alias') {
        const moved = renameThroughFreeName(absSrc, absDst, (from, to) => deps.renameFs(from, to));
        if (!moved.ok) {
            if (moved.strandedAt) {
                // 元の名前にも戻せなかった（ほとんど起きない）: 中身は一時の名前で残っている。その名前を知らせ、一覧も今の名前に合わせる
                const stranded = path.basename(moved.strandedAt);
                deps.showErrorMessage((deps.t('folderViewRenameStranded') || 'Could not finish renaming. The item is now named "{name}". Rename it back by hand.')
                    .replace('{name}', () => stranded));
                sendFolderViewList(fileManager, folderLinkId, parentRel, sender);
            } else {
                notifyOperationFailed(deps, moved.error);   // 元の名前のまま
            }
            return false;
        }
    } else {
        try {
            deps.renameFs(absSrc, absDst);
        } catch (e) {
            notifyOperationFailed(deps, e);
            return false;
        }
    }
    // D2: 付け直しの後は 1 回の rename と同じ（一覧を送り直す。フォルダビューの rename が書き換えるものはこれだけ —
    // md の中のリンク・ツリーの台帳・開閉の状態は 1 回の rename でも書き換えていない）
    sendFolderViewList(fileManager, folderLinkId, parentRel, sender);
    return true;
}

/** FR-FLV-26 (#19): 開閉状態の保存。相対パス検証のみ（絶対 / `..` 開始は除外）— fs 実在チェックは
 * 復元側（folderViewList('') — 同梱前フィルタ + prune）の一元責務。書込失敗は sidecar util が silent skip。 */
export async function folderViewStateSave(
    fileManager: FolderRootResolver,
    folderLinkId: string,
    expanded: string[],
    _deps: FolderViewDeps,
    _sender: FolderViewSender
): Promise<boolean> {
    const root = fileManager.resolveFolderRoot(folderLinkId);
    if (!root) { return false; }
    const cleaned = (Array.isArray(expanded) ? expanded : [])
        .filter((v) => typeof v === 'string' && v.trim() !== '')
        .map((v) => String(v))
        .filter((v) => !path.isAbsolute(v) && !v.split(/[\\/]/).some((seg) => seg === '..'));
    saveFolderViewExpanded(root, cleaned);
    return true;
}

/** FR-FLV-15 (#11): delete = 常に trash（恒久削除 API 不使用 — TC-FLV-13 番人）。 */
export async function folderViewDelete(
    fileManager: FolderRootResolver,
    folderLinkId: string,
    relPath: string,
    deps: FolderViewDeps,
    sender: FolderViewSender
): Promise<boolean> {
    const root = fileManager.resolveFolderRoot(folderLinkId);
    if (!root) {
        deps.showErrorMessage(deps.t('folderLinkBroken') || 'Linked folder not found. Re-link it first.');
        return false;
    }
    const abs = safeResolveUnderFolderRoot(root, relPath);
    if (!abs || abs === path.resolve(root)) { return false; } // ルート自身は削除不可
    let isDir = false;
    try { isDir = fs.lstatSync(abs).isDirectory(); } catch { return false; }
    try {
        await deps.trashDelete(abs, isDir);
    } catch (e) {
        notifyOperationFailed(deps, e);
        return false;
    }
    const parentRel = parentRelOf(relPath);
    sendFolderViewList(fileManager, folderLinkId, parentRel, sender);
    return true;
}

/** FR-ACC-04: エントリの Duplicate（md = 資産随伴の同 dir 複製〔duplicateMdEntity・boundary = folderRoot〕
 *  / file = 単体複製 / dir = 非対応通知。clamp 経由・folderRoot 外は不発 — ADRL-ACC-3）。
 *  spec 20261119-1746 L9: HTML は参照先ごと複製（copyFileEntity — 隣に images/ files/、boundary = folderRoot）。 */
export async function folderViewDuplicate(
    fileManager: FolderRootResolver,
    folderLinkId: string,
    relPath: string,
    deps: FolderViewDeps,
    sender: FolderViewSender,
    outFlags?: { htmlResults?: HtmlAssetOutcome[] }
): Promise<boolean> {
    const root = fileManager.resolveFolderRoot(folderLinkId);
    if (!root) {
        deps.showErrorMessage(deps.t('folderLinkBroken') || 'Linked folder not found. Re-link it first.');
        return false;
    }
    const abs = safeResolveUnderFolderRoot(root, relPath);
    if (!abs || abs === path.resolve(root) || !fs.existsSync(abs)) { return false; }
    let isDir = false;
    try { isDir = fs.lstatSync(abs).isDirectory(); } catch { return false; }
    // FR-FLV-15 rev3（TASK-11 / ADRL-0132）: **フォルダも Duplicate 対象**。同じ階層に連番で複製する。
    // フォルダはドットを拡張子と見ない（FR-FNM-01: `assets.bak` → `assets.bak-1`）。
    if (isDir) {
        const destName = generateUniqueFileNamePreserving(path.dirname(abs), path.basename(abs), { treatAsDir: true });
        const outcome = await copyFolderRecursive(abs, path.dirname(abs), {
            destName,
            showHidden: readFolderViewShowHidden(root),
        });
        if (!outcome.ok || outcome.dstAbs === null) {
            deps.showErrorMessage(deps.t('folderViewOperationFailed') || 'Duplicate failed.');
            return false;
        }
        sendFolderViewList(fileManager, folderLinkId, parentRelOf(relPath), sender);
        return true;
    }
    const html = fvHtmlSink(outFlags?.htmlResults);   // spec 20261119-1746: Duplicate 1 回 = 1 回の操作（受け皿を渡されなければこの操作で知らせる）
    try {
        if (/\.md$/i.test(abs)) {
            duplicateMdEntity(abs, path.resolve(root), { htmlResults: html.items, htmlFollowLinks: 'embedded' }); // 同 dir 複製 + 隣接資産 + subpage 再帰（ADRL-0078 改訂版）。同じ linkedfd の中なので 📎 の HTML の <a href> の先は複製しない（spec 20261119-1746 D7）
        } else {
            // spec 20261119-1746 L9: HTML は参照先も複製（1:1 — 複製は自分の画像・CSS を持つ。HTML の隣に images/ files/、
            // containment = linkedfd root）。ほかは今までどおり同じ dir へ uniquify コピー。
            // 同じ linkedfd の中なので `<a href>` の先のページは複製せず元を指す（'embedded' — data-safety F2）
            const r = copyFvFileEntity(abs, htmlDestAdjacent(path.dirname(abs)), path.basename(abs), { sourceRoots: [root], followLinks: 'embedded' });
            if (!r) {
                deps.showErrorMessage(deps.t('folderViewOperationFailed') || 'Duplicate failed.');
                return false;
            }
            if (r.html) { html.items.push({ name: path.basename(abs), result: r.html }); }
        }
    } catch (e) {
        notifyOperationFailed(deps, e);
        return false;
    }
    html.commit();
    sendFolderViewList(fileManager, folderLinkId, parentRelOf(relPath), sender);
    return true;
}

/** FR-FLV-15 (#17): エントリの Reveal in Finder（clamp 経由・folderRoot 外は不発）。 */
export function folderViewRevealEntry(
    fileManager: FolderRootResolver,
    folderLinkId: string,
    relPath: string,
    deps: FolderViewDeps
): boolean {
    const root = fileManager.resolveFolderRoot(folderLinkId);
    if (!root) { return false; }
    const abs = safeResolveUnderFolderRoot(root, relPath);
    if (!abs || !fs.existsSync(abs)) { return false; }
    deps.revealInOS(abs);
    return true;
}

/** FR-FLV-15 (#18): エントリの Copy Path（host→OS clipboard 直 — webview 応答なし = INV-4）。 */
export function folderViewCopyEntryPath(
    fileManager: FolderRootResolver,
    folderLinkId: string,
    relPath: string,
    deps: FolderViewDeps
): boolean {
    const root = fileManager.resolveFolderRoot(folderLinkId);
    if (!root) { return false; }
    const abs = safeResolveUnderFolderRoot(root, relPath);
    if (!abs) { return false; }
    deps.clipboardWriteText(abs);
    return true;
}

/**
 * linkedfd のエントリ 1 件（md 以外のファイル / フォルダ）を dst dir へ複製する正典。元は触らない。
 * - フォルダ = folder-copy-engine で再帰（FR-FNM-01: フォルダはドットを拡張子と見ない uniquify）
 * - ファイル = uniquify コピー（`folderViewDuplicate` と同じ関数）
 * - md = 随伴資産ごと（`transferMdWithAssets`。srcRoot を追加 root として許容 = NFR-ACC-02b rev2）
 * - HTML = 参照先ごと（spec 20261119-1746 L8 / L11: HTML の隣に images/ files/、containment = srcRoot）
 * folderViewMove の copy（同じ linkedfd の中）と W12 の folderViewCopyAcrossLinks（別の linkedfd へ）が共有する。
 * spec 20261119-1746（data-safety F2）: 先が srcRoot の中（同じ linkedfd）なら HTML・md の 📎 の HTML の `<a href>` の先は
 * 複製せず元を指す（'embedded'）。別の linkedfd へは 'all'（D7: リンク先も運ぶ）
 * @param htmlResults 運んだ HTML の結果の受け皿（md の 📎 の HTML も。知らせるのは呼ぶ側）
 * @returns 複製先の絶対パス / 失敗なら null
 */
export async function copyFvEntryInto(srcRoot: string, absSrc: string, absDstDir: string, htmlResults?: HtmlAssetOutcome[]): Promise<string | null> {
    try {
        if (fs.lstatSync(absSrc).isDirectory()) {
            const destName = generateUniqueFileNamePreserving(absDstDir, path.basename(absSrc), { treatAsDir: true });
            const outcome = await copyFolderRecursive(absSrc, absDstDir, {
                destName,
                showHidden: readFolderViewShowHidden(srcRoot),
            });
            return (outcome.ok && outcome.dstAbs !== null) ? outcome.dstAbs : null;
        }
        const followLinks = fvFollowLinks(srcRoot, [absSrc, absDstDir]);
        if (/\.md$/i.test(path.basename(absSrc))) {
            const r = transferMdWithAssets(absSrc, makeTransferCoords(mdCoords(absSrc), adjacentCoords(absDstDir)), undefined, {
                extraSourceRoots: [srcRoot], htmlResults, htmlFollowLinks: followLinks,
            });
            return r.destMdPath;
        }
        const r = copyFvFileEntity(absSrc, htmlDestAdjacent(absDstDir), path.basename(absSrc), { sourceRoots: [srcRoot], followLinks });
        if (r && r.html) { htmlResults?.push({ name: path.basename(absSrc), result: r.html }); }
        return r ? r.destAbs : null;
    } catch (e) {
        console.error('[Notes] copyFvEntryInto failed:', absSrc, e);
        return null;
    }
}

/**
 * FR-FLV-16 (#12, v1.3.12 改訂 = ADRL-0102): ビュー内移動。
 * - md は随伴転送（transferMdWithAssets + cleanupFvMoveSource — fv 起点 MoveToTree/MoveIntoMd と
 *   同型の第 3 適用先。copy→全成功検証→残留参照温存 trash・同名は uniquify 共存）
 * - 非 md（ファイル/フォルダ）は従来どおり fs.rename（同名/自己子孫/EXDEV は中断・copy+delete 禁止 — 不変）
 * - spec 20261119-1746-html-asset-import D8（paths.md L7）: HTML の移動は md と同じ形（transferHtmlWithAssets +
 *   cleanupFvMoveSource。rename だと隣の images/ files/ が置いていかれる）。HTML の複製（copy）は copyFvEntryInto
 * moveDeps は必須（md 分岐の trash/通知に使う）。唯一の呼び出し元 notesEditorProvider.ts が常に
 * folderMoveDeps を渡す（FR-FLV-34 の deleteFile フォールバック込み）。
 */
export async function folderViewMove(
    fileManager: FolderRootResolver,
    folderLinkId: string,
    srcRelPath: string,
    dstDirRelPath: string,
    deps: FolderViewDeps,
    sender: FolderViewSender,
    moveDeps: FolderMoveDeps,  // md 分岐（ADRL-0102）の随伴転送で必須。呼び出し元は常に渡す
    /**
     * `'copy'` = 複製（source を残す。FR-CBD-07 = linkedfd 内 clipboard 複製 / ADRL-0120）。
     *
     * 🔴 **既定は `'move'`** なので既存の呼び出し元は引数を足さなくてよい（byte 不変）。
     *    `'copy'` を渡すのは **clipboard 経路（H）だけ** — **D&D の fv 内移動は `'move'` のまま**
     *    （ADRL-0106 の「fv 内移動には触れない」条項を維持。ADRL-0117 が明記した
     *    「同一面でも D&D = 移動 / clipboard = 複製」の非対称がここで実装として現れる）。
     * 🔴 新関数 `folderViewCopy` を作らないのは、root 解決 / `safeResolveUnderFolderRoot` /
     *    自己子孫ガード / md 判定 / `sendFolderViewList` の src・dst 両側送信 を丸ごと複製することになり、
     *    **path safety のガードが 2 実装に分かれる**ため（ADRL-0120 の Considered Options 2 を却下）。
     */
    mode: 'move' | 'copy' = 'move',
    /**
     * TASK-18 (QUAL-6): md 分岐の随伴資産が部分失敗したことを呼び出し元へ surface する out-param。
     * 単一経路（既存 2 呼び出し元）は渡さない = 戻り値の意味論は byte 不変。
     * batch 経路だけがこれを見て `runBatchTransfer` の集計に載せる。
     * spec 20261119-1746: htmlResults = batch が渡す HTML の結果の受け皿（無ければこの 1 回の操作で知らせる）
     */
    outFlags?: { partialFail?: boolean; htmlResults?: HtmlAssetOutcome[] }
): Promise<boolean> {
    const html = fvHtmlSink(outFlags?.htmlResults);
    const root = fileManager.resolveFolderRoot(folderLinkId);
    if (!root) {
        deps.showErrorMessage(deps.t('folderLinkBroken') || 'Linked folder not found. Re-link it first.');
        return false;
    }
    const absSrc = safeResolveUnderFolderRoot(root, srcRelPath);
    const absDstDir = safeResolveUnderFolderRoot(root, dstDirRelPath);
    if (!absSrc || !absDstDir || !fs.existsSync(absSrc)) { return false; }
    let dstIsDir = false;
    try { dstIsDir = fs.statSync(absDstDir).isDirectory(); } catch { return false; }
    if (!dstIsDir) { return false; }
    // フォルダを自分自身/自分の子孫へ → no-op エラー
    if (absDstDir === absSrc || absDstDir.startsWith(absSrc + path.sep)) {
        deps.showErrorMessage(deps.t('folderViewMoveIntoSelf') || 'Cannot move a folder into itself.');
        return false;
    }
    let absDst = path.join(absDstDir, path.basename(absSrc));
    // 同一位置 no-op は **move だけ**（ADRL-0133 / INV-FNM-2）。copy は同一位置でも
    // 下の md 分岐 / copy 分岐の uniquify で連番複製に進む（Cmd+C → そのまま Cmd+V = その場複製）。
    if (mode === 'move' && absDst === absSrc) { return false; }

    if (/\.md$/i.test(path.basename(absSrc)) && fs.statSync(absSrc).isFile()) {
        // ── md 分岐（ADRL-0102）: 同名は engine の uniquify に委ねるため衝突チェックしない ──
        // spec 20261119-1746（data-safety F2 / regressions F4）: 同じ linkedfd の中なので 📎 の HTML は埋め込まれるものだけ運び、
        // `<a href>` の先のページ（HTML・md）は運ばず元を指す（'embedded'）= 後始末でリンク先のページを消さない
        const report: MdPasteAssetReport = { copied: [], copyFailed: [], skipped: [] };
        // CRS-AC-7: 移動先の写し（ゴミ箱が使えないとき、元を完全に消す前に確かめる — 書き換えて写すので「読んだ元」「書いた写し」も）
        const mdDigest: BodyDigest = {};
        let mdCopy: MovedCopy;
        try {
            const r = transferMdWithAssets(absSrc, makeTransferCoords(mdCoords(absSrc), adjacentCoords(absDstDir)), undefined, {
                extraSourceRoots: [root], report, htmlResults: html.items, htmlFollowLinks: 'embedded', // NFR-ACC-02b rev2: linkedfd root 境界
                bodyDigest: mdDigest,
            });
            mdCopy = { absPath: r.destMdPath, digest: mdDigest };
        } catch (e) {
            notifyOperationFailed(deps, e);
            return false; // 複製失敗 → 元不変（INV-5）
        }
        // ADRL-0120: `transferMdWithAssets` は元から copy。**削除フェーズを呼ばなければ複製**になる
        //（ADRL-0106 が面間複製で採った「source 側処理だけ止める」形と同型）。
        if (mode === 'move') {
            const cleanup = await cleanupFvMoveSource(moveDeps, root, absSrc, mdCopy, report, html.items); // 全成功時のみ削除・残留参照温存
            if (cleanup.partialFail && outFlags) { outFlags.partialFail = true; } // TASK-18: batch の集計へ
        }
        html.commit();
        const srcParentRelMd = parentRelOf(srcRelPath);
        sendFolderViewList(fileManager, folderLinkId, srcParentRelMd, sender);
        if (dstDirRelPath !== srcParentRelMd) {
            sendFolderViewList(fileManager, folderLinkId, dstDirRelPath, sender);
        }
        return true;
    }

    if (mode === 'move' && isHtmlFileName(path.basename(absSrc)) && fs.statSync(absSrc).isFile()) {
        // ── HTML 分岐（spec 20261119-1746 D8 / paths.md L7）: md 分岐と同じ形。参照先ごと移動先へコピー（HTML の隣に
        // images/ files/・containment = linkedfd root・同名は engine の uniquify）→ 全部運べたときだけ元の HTML と、
        // ほかの md・HTML が使わない参照先を trash（cleanupFvMoveSource）。複製（copy）は下の copyFvEntryInto。
        // 同じ linkedfd の中なので埋め込まれるもの（画像・CSS・script・フォント・iframe）だけ運び、`<a href>` の先のページは
        // 運ばず元を指す（'embedded' — data-safety F2: リンクでつながったページとその資産を後始末で消さない） ──
        const report: MdPasteAssetReport = { copied: [], copyFailed: [], skipped: [] };
        const htmlDigest: BodyDigest = {};   // CRS-AC-7: URL を書き換えて写したときだけ埋まる（書き換えなければバイトのコピー）
        let moved: HtmlTransferResult;
        try {
            moved = transferHtmlWithAssets(absSrc, htmlDestAdjacent(absDstDir), {
                sourceRoots: [root], report, preferredName: path.basename(absSrc), followLinks: 'embedded', bodyDigest: htmlDigest,
            });
        } catch (e) {
            notifyOperationFailed(deps, e);
            return false; // 複製失敗 → 元不変（INV-5）
        }
        html.items.push({ name: path.basename(absSrc), result: moved });
        const htmlCopy: MovedCopy = { absPath: moved.destHtmlPath, digest: htmlDigest };
        const cleanup = await cleanupFvMoveSource(moveDeps, root, absSrc, htmlCopy, report, html.items); // 全成功時のみ削除・残留参照温存
        if (cleanup.partialFail && outFlags) { outFlags.partialFail = true; } // TASK-18: batch の集計へ
        html.commit();
        const srcParentRelHtml = parentRelOf(srcRelPath);
        sendFolderViewList(fileManager, folderLinkId, srcParentRelHtml, sender);
        if (dstDirRelPath !== srcParentRelHtml) {
            sendFolderViewList(fileManager, folderLinkId, dstDirRelPath, sender);
        }
        return true;
    }

    // ADRL-0120（非 md 分岐の copy）: rename の代わりに **既存の uniquify コピー**を使う。
    // `folderViewDuplicate` が既に使っている関数なので新規のコピー経路を書かない。
    // 同名衝突は uniquify する（move も ADRL-0132 で連番に統一）。
    if (mode === 'copy') {
        // FR-FDP-06 / ADRL-0124（TASK-11）: **フォルダも複製する**。
        // 旧実装はここで拒否通知を出して return していたが、webview 側が先に dir を捨てていたため
        // **到達不能な dead branch** だった（CHANGELOG の記載と実挙動が矛盾していた）。
        // 新エンジンに委譲し、同名は uniquify。複製の本体は copyFvEntryInto（W12 の別 linkedfd への複製と共有）
        const copied = await copyFvEntryInto(root, absSrc, absDstDir, html.items);
        if (!copied) {
            deps.showErrorMessage(deps.t('folderViewOperationFailed') || 'Copy failed.');
            return false;
        }
        html.commit();
        const srcParentRelCopy = parentRelOf(srcRelPath);
        sendFolderViewList(fileManager, folderLinkId, srcParentRelCopy, sender);
        if (dstDirRelPath !== srcParentRelCopy) {
            sendFolderViewList(fileManager, folderLinkId, dstDirRelPath, sender);
        }
        return true;
    }
    if (fs.existsSync(absDst)) {
        // FR-FLV-16 rev4 / FR-FNM-01 / ADRL-0132: 同名衝突は**常に連番の別名**で移動する
        // （3 択・拒否・上書きは廃止。種別・件数で分岐しない。改名は通知しない = ユーザー裁定 2026-09-30）。
        // 既存エントリは置き換えない（NFR-FNM-01）。フォルダはドットを拡張子と見ない。
        let isDirSrc = false;
        try { isDirSrc = fs.lstatSync(absSrc).isDirectory(); } catch { isDirSrc = false; }
        const alt = generateUniqueFileNamePreserving(absDstDir, path.basename(absSrc), { treatAsDir: isDirSrc });
        absDst = path.join(absDstDir, alt);
    }
    try {
        deps.renameFs(absSrc, absDst);
    } catch (e: any) {
        // EXDEV 含めエラー中断（copy+delete フォールバック禁止 — 受容事項 5）
        if (e && e.code === 'EXDEV') {
            deps.showErrorMessage(deps.t('folderViewMoveExdev') || 'Cannot move across devices.');
        } else {
            notifyOperationFailed(deps, e);
        }
        return false;
    }
    const srcParentRel = parentRelOf(srcRelPath);
    sendFolderViewList(fileManager, folderLinkId, srcParentRel, sender);
    if (dstDirRelPath !== srcParentRel) {
        sendFolderViewList(fileManager, folderLinkId, dstDirRelPath, sender);
    }
    return true;
}
