/**
 * notesCleanupCommand.ts
 *
 * FR-5: Manual cleanup command for orphan files in Notes（Clean Unused Files）。
 *
 * spec 20261207-1323-cleanup-reference-safety:
 *   - 数え方は正典 note-references（cleanup-core.scanNoteCleanup — D1〜D5）。ほかの登録した note からの In-App リンク・パス（RN-4 /
 *     CU-12 — 掃除する note を指すものだけ。変わったファイルだけ非同期で読み直す）と、切り取り / コピー中の node が持つ page・画像・
 *     添付（CU-14）も使用中に数える
 *   - 数える前に、開いている画面の保存待ちの編集を書き出す（D6 — ctx.flushPendingSaves）。VS Code のエディタに保存していない変更がある
 *     note は数えない（disk に無い参照があるかもしれない）
 *   - 候補を出さなかった note と理由は一覧の先頭に出す（黙って省かない）。md（ページ）は既定で選ばない（CEN-11 — ユーザーの md かもしれない）。
 *     ツリーに無いキャンバス（md・ノードから外したもの — spec 20261208-1235 D9）も同じく既定で選ばない
 *   - 消す直前に note ごとに数え直し（ほかの note からの参照も集め直す）、その時点でも候補のものだけを OS のゴミ箱へ移す（GEN-3）。
 *     選ばなかった候補は残るので、それが使う画像・添付も使用中として数え直す
 *
 * spec 20261211-1033-db-relations-two-way D5: DB リンクの「見つからない組」（どちらかのノードが無いつながり — 見つからなくなってからの
 * 長さに関わらず）も一覧に出し、その場で消せる（つながりごとに 1 行。消す直前に数え直し、そのときも見つからない組だけ —
 * 正典 outline-relations の findDanglingPairs / removeDanglingPairs）。中間のファイルが読めない note は組を出さない（理由を出す）
 */

import * as vscode from 'vscode';
import * as path from 'path';
import { describeSkipReason } from './shared/cleanup-reasons';
import type { DanglingRelation, DanglingPick } from './shared/outline-relations';
import { emitRelationsChanged } from './shared/outline-relations-host';
// spec 20261216-0102-mcp-remaining-parity D1 / D5: 数え方・消し方は正典 notes-cleanup-run（MCP の fractal_cleanup も同じ関数）。ここは VS Code の
// 画面（進み具合・QuickPick・知らせ）と、画面にしか無いもの（保存していないエディタ・ゴミ箱・DB リンクの変更の知らせ）だけ
import {
    scanNotesForCleanup, applyCleanupPicks, outlinerClipboardRefs,
} from './shared/notes-cleanup-run';
import type { CleanupRunDeps, NoteCleanupScanResult, CleanupPick } from './shared/notes-cleanup-run';
import { inUseCleanupDeps } from './shared/in-use-refs';
import type { InUseRead } from './shared/in-use-refs';
import { t } from './i18n/messages';

// Re-export for backward compatibility
export {
    listOutFiles,
    listAllMd,
    listAllImages,
    buildLiveSetPass1,
    walkRecursive
} from './shared/cleanup-core';

export interface NotesCleanupContext {
    mainFolderPaths: string[];  // .note のあるフォルダの絶対パス配列
    /** 登録したすべての note（ほかの note からの In-App リンク・パスを数える — RN-4 / CU-12）。省略 = mainFolderPaths */
    allNoteFolders?: string[];
    /** 開いている Fractal の画面の保存待ちの編集を disk へ書き出す（D6。数える前と消す前に呼ぶ） */
    flushPendingSaves?: () => Promise<void>;
    /**
     * ほかの Fractal の process（別のウィンドウ・デスクトップ版）が書いた使用中の印（~/.fractal/in-use — 切り取り中のノードの参照・保存していない文書）。
     * 自分の分は直に数える。省略 = 数えない（spec 20261216-0102-mcp-remaining-parity 見直し 3 回目 b の 1 — MCP の fractal_cleanup と同じ正典 in-use-refs）
     */
    otherInUse?: () => InUseRead;
}

export interface CleanupCandidate {
    absPath: string;
    relPath: string;
    type: 'orphan-md' | 'orphan-image' | 'orphan-file' | 'orphan-canvas';
    sizeBytes: number;
}

/** 1 note の結果（正典 notes-cleanup-run — VS Code の側の判定 — 保存していないエディタ — を足したもの） */
type NoteScanForUi = NoteCleanupScanResult;

function fill(template: string, vars: Record<string, string | number>): string {
    let s = template;
    for (const [k, v] of Object.entries(vars)) { s = s.split(`{${k}}`).join(String(v)); }
    return s;
}

// 候補を出さなかった理由を 1 文で（Move to Other Note・削除の後始末の知らせと同じ言い方 — shared/cleanup-reasons）
export { describeSkipReason };

function skipReasonsOf(s: NoteScanForUi): string[] {
    const out: string[] = [];
    if (s.relationsBroken) { out.push(t('cleanupReasonRelationsUnreadable')); }
    if (s.unsaved.length > 0) {
        out.push(fill(t('cleanupReasonUnsavedEditor'), { name: s.unsaved.map((p) => path.relative(s.noteDir, p) || path.basename(p)).join(', ') }));
    }
    for (const p of s.skipped) {
        const r = describeSkipReason(s.noteDir, p);
        if (!out.includes(r)) { out.push(r); }
    }
    return out;
}

/** note の中の、VS Code のエディタで保存していない文書（その変更は disk に無い — 数えられない） */
function unsavedDocsUnder(noteDir: string): string[] {
    const prefix = noteDir.endsWith(path.sep) ? noteDir : noteDir + path.sep;
    const out: string[] = [];
    for (const doc of vscode.workspace.textDocuments) {
        if (!doc.isDirty || doc.uri.scheme !== 'file') { continue; }
        const fp = doc.uri.fsPath;
        if (fp === noteDir || fp.startsWith(prefix)) { out.push(fp); }
    }
    return out;
}

/** つながりの 1 行の名前（「アウトライン.列」⇄「アウトライン.列」） */
function danglingSideLabel(s: DanglingRelation['a']): string {
    return s.columnName ? `${s.title}.${s.columnName}` : s.title;
}

/**
 * 正典 notes-cleanup-run に渡す VS Code の側（spec 20261216-0102-mcp-remaining-parity D1）: ほかの登録した note（RN-4 / CU-12 — 無ければ掃除する
 * note）・保存待ちの書き出し（D6）・保存していないエディタ・切り取り中の node の参照（CU-14）・ゴミ箱（useTrash）・DB リンクの変更の知らせ
 */
function cleanupDepsOf(ctx: NotesCleanupContext): CleanupRunDeps {
    const others = ctx.otherInUse ? inUseCleanupDeps(ctx.otherInUse) : null;
    return {
        allNoteFolders: ctx.allNoteFolders && ctx.allNoteFolders.length > 0 ? ctx.allNoteFolders : ctx.mainFolderPaths,
        flushPendingSaves: ctx.flushPendingSaves,
        unsavedDocsUnder: (noteDir: string) => [...unsavedDocsUnder(noteDir), ...(others ? others.unsavedDocsUnder(noteDir) : [])],
        clipboardRefs: () => [...outlinerClipboardRefs(), ...(others ? others.clipboardRefs() : [])],
        trash: async (absPath: string) => {
            await vscode.workspace.fs.delete(vscode.Uri.file(absPath), { useTrash: true, recursive: false });
        },
        onRelationsChanged: emitRelationsChanged,
    };
}

export async function runNotesCleanup(ctx: NotesCleanupContext): Promise<void> {
    if (!ctx.mainFolderPaths || ctx.mainFolderPaths.length === 0) {
        vscode.window.showInformationMessage(t('cleanupNoNotes'));
        return;
    }

    const deps = cleanupDepsOf(ctx);
    const result = await vscode.window.withProgress(
        {
            location: vscode.ProgressLocation.Notification,
            title: t('cleanupProgressTitle'),
            cancellable: true
        },
        // D6: 開いている画面の保存待ちの編集を書き出してから数える（正典 scanNotesForCleanup の中）
        async (progress, token) => scanNotesForCleanup(ctx.mainFolderPaths, deps, {
            isCancelled: () => token.isCancellationRequested,
            onNote: (i, total, mainFolderPath) => {
                progress.report({
                    message: fill(t('cleanupProgressNote'), { name: path.basename(mainFolderPath), index: i + 1, total }),
                    increment: 100 / total
                });
            },
        })
    );
    if (result.cancelled) { return; }

    const skippedNotes = result.scans.filter((s) => s.skipped.length > 0 || s.unsaved.length > 0 || s.relationsBroken);
    const withCandidates = result.scans.filter((s) => s.candidates.length > 0 || s.dangling.length > 0);

    if (skippedNotes.length > 0) {
        // 候補を出さなかった note は黙って省かない（一覧の先頭にも出す）
        const lines = skippedNotes.map((s) => `${path.basename(s.noteDir)}: ${skipReasonsOf(s).join(' / ')}`);
        vscode.window.showWarningMessage(fill(t('cleanupSkippedSummary'), { count: skippedNotes.length, notes: lines.join('; ') }));
    }

    if (withCandidates.length === 0) {
        vscode.window.showInformationMessage(skippedNotes.length > 0 ? t('cleanupNothingFoundSomeSkipped') : t('cleanupNothingFound'));
        return;
    }

    const selected = await showCleanupQuickPickGrouped(withCandidates, skippedNotes);
    if (!selected || selected.length === 0) { return; }

    await applyCleanup(selected, result.scans, deps);
}

/**
 * 全 note の orphan ファイルを note ごとにグルーピングして QuickPick に表示（候補を出さなかった note は先頭に理由つきで — 選べない）
 */
async function showCleanupQuickPickGrouped(
    scans: NoteScanForUi[],
    skippedNotes: NoteScanForUi[]
): Promise<CleanupPick[] | null> {
    interface CleanupQuickPickItem extends vscode.QuickPickItem {
        candidate?: CleanupCandidate;
        /** DB リンクのつながり（一覧に出したその見つからない組を消す — spec 20261211-1033 D5） */
        danglingRelId?: string;
        danglingPairs?: Array<{ a: string; b: string }>;
        noteDir?: string;
        info?: boolean;
    }

    const items: CleanupQuickPickItem[] = [];
    let totalBytes = 0;

    if (skippedNotes.length > 0) {
        items.push({ label: fill(t('cleanupSkippedHeader'), { count: skippedNotes.length }), kind: vscode.QuickPickItemKind.Separator });
        for (const s of skippedNotes) {
            items.push({
                label: `$(circle-slash) ${path.basename(s.noteDir)}`,
                description: t('cleanupSkippedItem'),
                detail: skipReasonsOf(s).join(' / '),
                alwaysShow: true,
                picked: false,
                info: true,
            });
        }
    }

    for (const scan of scans) {
        items.push({ label: path.basename(scan.noteDir), kind: vscode.QuickPickItemKind.Separator });
        for (const c of scan.candidates) {
            const icon = c.type === 'orphan-md' ? '$(file-text)' :
                         c.type === 'orphan-canvas' ? '$(layout)' :
                         c.type === 'orphan-file' ? '$(file)' : '$(file-media)';
            items.push({
                label: `${icon} ${c.relPath}`,
                description: formatBytes(c.sizeBytes),
                // CEN-11: md（ページ）は既定で選ばない（台帳に無いユーザーの md かもしれない）。画像・添付は選んだ状態で出す。
                // spec 20261208-1235 D9: ツリーに無いキャンバス（md・ノードから外したもの）も md と同じく既定で選ばない
                picked: c.type !== 'orphan-md' && c.type !== 'orphan-canvas',
                candidate: c,
                noteDir: scan.noteDir,
            });
            totalBytes += c.sizeBytes;
        }
        // spec 20261211-1033 D5: DB リンクの見つからない組（つながりごとに 1 行）。画像・添付と同じく選んだ状態で出す（ユーザー確認 2026-12-11。
        // さっき消したばかりの行・ゴミ箱へ移しただけの .out の組も入るので、残したいものはここで外す — 消すのは一覧に出した組だけ）
        for (const d of scan.dangling) {
            items.push({
                label: `$(link) ${fill(t('cleanupDanglingPairsItem'), { a: danglingSideLabel(d.a), b: danglingSideLabel(d.b), count: d.pairs.length })}`,
                detail: t('cleanupDanglingPairsDetail'),
                picked: true,
                danglingRelId: d.relId,
                danglingPairs: d.pairs.map((p) => ({ a: p.a, b: p.b })),
                noteDir: scan.noteDir,
            });
        }
    }

    const candidateItems = items.filter((i) => i.candidate || i.danglingRelId);
    const quickPick = vscode.window.createQuickPick<CleanupQuickPickItem>();
    quickPick.title = fill(t('cleanupQuickPickTitle'), { count: candidateItems.length, notes: scans.length, size: formatBytes(totalBytes) });
    quickPick.placeholder = t('cleanupQuickPickPlaceholder');
    quickPick.canSelectMany = true;
    quickPick.items = items;
    quickPick.selectedItems = candidateItems.filter((i) => i.picked);

    const selectAllBtn: vscode.QuickInputButton = {
        iconPath: new vscode.ThemeIcon('check-all'),
        tooltip: t('cleanupSelectAll')
    };
    const deselectAllBtn: vscode.QuickInputButton = {
        iconPath: new vscode.ThemeIcon('clear-all'),
        tooltip: t('cleanupDeselectAll')
    };
    quickPick.buttons = [selectAllBtn, deselectAllBtn];

    return new Promise((resolve) => {
        let done = false;
        const finish = (v: CleanupPick[] | null) => {
            if (done) { return; }
            done = true;
            resolve(v);
        };
        quickPick.onDidTriggerButton(btn => {
            if (btn === selectAllBtn) {
                quickPick.selectedItems = candidateItems;
            } else if (btn === deselectAllBtn) {
                quickPick.selectedItems = [];
            }
        });
        // 候補を出さなかった note の行は選べない（選んでも外す）
        quickPick.onDidChangeSelection((sel) => {
            if (sel.some((i) => i.info)) { quickPick.selectedItems = sel.filter((i) => !i.info); }
        });

        quickPick.onDidAccept(() => {
            const selected: CleanupPick[] = quickPick.selectedItems
                .filter((i) => (i.candidate || i.danglingRelId) && i.noteDir)
                .map((i) => (i.candidate
                    ? { noteDir: i.noteDir as string, candidate: i.candidate as CleanupCandidate }
                    : { noteDir: i.noteDir as string, dangling: { relId: i.danglingRelId as string, pairs: i.danglingPairs || [] } }));
            quickPick.hide();
            finish(selected.length > 0 ? selected : null);
        });

        quickPick.onDidHide(() => {
            finish(null);
            quickPick.dispose();
        });

        quickPick.show();
    });
}

/**
 * 選んだ候補をゴミ箱へ（D6 / GEN-3 — 正典 applyCleanupPicks: 保存待ちの編集を書き出し、note ごとに数え直してから、その時点でも候補のもの
 * だけを移す。ほかの note からの参照・切り取り中の node の参照も集め直す。選ばなかった候補が使う画像・添付も使用中として数え直す）。
 * ここは結果の知らせだけ
 */
async function applyCleanup(
    selected: CleanupPick[],
    firstScans: NoteScanForUi[],
    deps: CleanupRunDeps,
): Promise<void> {
    const r = await applyCleanupPicks(selected, firstScans, deps);
    const parts = (r.fileNotes > 0 || r.pairNotes === 0) ? [fill(t('cleanupDone'), { count: r.successCount, size: formatBytes(r.totalBytes) })] : [];
    if (r.pairNotes > 0) { parts.push(fill(t('cleanupDanglingPairsDone'), { count: r.pairsRemoved })); }
    if (r.keptCount > 0) { parts.push(fill(t('cleanupKept'), { count: r.keptCount })); }
    if (r.failCount > 0) { parts.push(fill(t('cleanupFailed'), { count: r.failCount })); }
    const message = parts.join(' ');
    if (r.keptCount > 0 || r.failCount > 0) {
        vscode.window.showWarningMessage(message);
    } else {
        vscode.window.showInformationMessage(message);
    }
}

function formatBytes(bytes: number): string {
    if (bytes < 1024) { return `${bytes} B`; }
    if (bytes < 1024 * 1024) { return `${(bytes / 1024).toFixed(1)} KB`; }
    return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}
