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
import {
    scanNoteCleanup,
    collectCrossNoteReferencesAsync,
    NoteCleanupScan,
} from './shared/cleanup-core';
import type { CensusOptions, CrossNoteReferences } from './shared/cleanup-core';
import { OutlinerClipboardStore } from './shared/outliner-clipboard-store';
import { describeSkipReason } from './shared/cleanup-reasons';
import { findDanglingPairs, removeDanglingPairs, DanglingRelation, DanglingPick } from './shared/outline-relations';
import { emitRelationsChanged } from './shared/outline-relations-host';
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
}

export interface CleanupCandidate {
    absPath: string;
    relPath: string;
    type: 'orphan-md' | 'orphan-image' | 'orphan-file' | 'orphan-canvas';
    sizeBytes: number;
}

/** 1 note の結果（VS Code の側の判定 — 保存していないエディタ — を足したもの） */
interface NoteScanForUi extends NoteCleanupScan {
    unsaved: string[];
    /** DB リンクの見つからない組（つながりごと — spec 20261211-1033 D5） */
    dangling: DanglingRelation[];
    /** 中間のファイル（outline.relations）が読めない（組は出さない） */
    relationsBroken?: boolean;
}

/** 一覧の 1 行の選んだもの（ファイル / DB リンクのつながりの見つからない組） */
/** 選んだもの。DB リンクの見つからない組は、一覧に出した組（dangling — 消すのはその中で、消す直前にも見つからない組だけ — GEN-3） */
interface CleanupPick { noteDir: string; candidate?: CleanupCandidate; dangling?: DanglingPick }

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

/** 切り取り / コピー中の node（OutlinerClipboardStore）が持つ page md・画像・添付（貼るまで disk の .out には無い — CU-14） */
function clipboardRefs(): Array<{ absPath: string; from: string }> {
    const d = OutlinerClipboardStore.peek();
    if (!d || !Array.isArray(d.nodes)) { return []; }
    const out: Array<{ absPath: string; from: string }> = [];
    const from = d.isCut ? 'outliner clipboard (cut)' : 'outliner clipboard';
    const abs = (base: string, rel: string) => (path.isAbsolute(rel) ? rel : path.resolve(base, rel));
    for (const n of d.nodes) {
        if (!n) { continue; }
        if (n.pageId && d.sourcePagesDirPath) { out.push({ absPath: path.join(d.sourcePagesDirPath, `${n.pageId}.md`), from }); }
        if (n.pageId && d.sourceOutDir) { out.push({ absPath: path.join(d.sourceOutDir, `${n.pageId}.md`), from }); }
        for (const img of Array.isArray(n.images) ? n.images : []) {
            if (typeof img === 'string' && img && d.sourceOutDir) { out.push({ absPath: abs(d.sourceOutDir, img), from }); }
        }
        if (typeof n.filePath === 'string' && n.filePath && d.sourceOutDir) { out.push({ absPath: abs(d.sourceOutDir, n.filePath), from }); }
        // spec 20261208-1235-canvas-as-attachment D9: ノードのキャンバス（欄 canvasId — note の直下の <id>.canvas = 元の .out の dir）
        const canvasId = (n as { canvasId?: unknown }).canvasId;
        if (typeof canvasId === 'string' && canvasId && !/[/\\]/.test(canvasId) && d.sourceOutDir) {
            out.push({ absPath: path.join(d.sourceOutDir, `${canvasId}.canvas`), from });
        }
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

async function scanForUi(noteDir: string, opts: CensusOptions): Promise<NoteScanForUi> {
    let scan: NoteCleanupScan;
    try {
        scan = await scanNoteCleanup(noteDir, opts);
    } catch (e) {
        console.warn(`[Fractal] Failed to scan ${noteDir}:`, e);
        scan = { noteDir, candidates: [], skipped: [{ kind: 'folder-unreadable', path: noteDir, detail: String((e as Error)?.message || e) }], excluded: [] };
    }
    // spec 20261211-1033 D5: DB リンクの見つからない組（.out を disk で数える — 保存待ちは flush 済み）
    let dangling: DanglingRelation[] = [];
    let relationsBroken = false;
    try {
        const d = findDanglingPairs(noteDir);
        relationsBroken = d.status === 'broken';
        dangling = d.relations;
    } catch (e) {
        console.warn(`[Fractal] Failed to check DB links in ${noteDir}:`, e);
    }
    const unsaved = unsavedDocsUnder(noteDir);
    // 保存していない変更がある note は数えない（D6 — 消す前に書き出せない変更。保存していない .out のノードは disk に無い）
    return unsaved.length > 0
        ? { ...scan, candidates: [], unsaved, dangling: [], relationsBroken }
        : { ...scan, unsaved, dangling, relationsBroken };
}

/** つながりの 1 行の名前（「アウトライン.列」⇄「アウトライン.列」） */
function danglingSideLabel(s: DanglingRelation['a']): string {
    return s.columnName ? `${s.title}.${s.columnName}` : s.title;
}

async function flush(ctx: NotesCleanupContext): Promise<void> {
    if (!ctx.flushPendingSaves) { return; }
    try { await ctx.flushPendingSaves(); } catch (e) { console.warn('[Fractal] flushing pending saves failed:', e); }
}

/**
 * ほかの登録した note からの参照（In-App リンク・md の中の ../ や絶対パス — RN-4 / CU-12）と切り取り中の node の参照。
 * 集めるのは targets（掃除する note）を指すものだけ（Current Note なら、その note 自身は読まない）。変わっていないファイルは読み直さず、
 * 変わったファイルは非同期で読む（拡張機能のホストを止めない — collectCrossNoteReferencesAsync）。集められなければ null
 * （数えきれない — 何も候補にしない。D4）
 */
async function censusOptionsFor(ctx: NotesCleanupContext, targets: string[]): Promise<CensusOptions | null> {
    const all = ctx.allNoteFolders && ctx.allNoteFolders.length > 0 ? ctx.allNoteFolders : ctx.mainFolderPaths;
    let cross: CrossNoteReferences;
    try {
        cross = await collectCrossNoteReferencesAsync(all, { targets });
    } catch (e) {
        console.warn('[Fractal] collecting references from other notes failed:', e);
        return null;
    }
    return {
        externalInAppLinks: cross.inAppLinks,
        extraRefs: [...clipboardRefs(), ...cross.paths.map((p) => ({ absPath: p.absPath, from: `${path.basename(p.fromNote)} (other note)` }))],
    };
}

/** ほかの note からの参照を集められなかったときの 1 note の結果（候補を出さない — D4） */
function crossNoteFailedScan(noteDir: string): NoteScanForUi {
    return { noteDir, candidates: [], skipped: [{ kind: 'other-notes-unreadable', path: noteDir }], excluded: [], unsaved: [], dangling: [] };
}

export async function runNotesCleanup(ctx: NotesCleanupContext): Promise<void> {
    if (!ctx.mainFolderPaths || ctx.mainFolderPaths.length === 0) {
        vscode.window.showInformationMessage(t('cleanupNoNotes'));
        return;
    }

    const result = await vscode.window.withProgress(
        {
            location: vscode.ProgressLocation.Notification,
            title: t('cleanupProgressTitle'),
            cancellable: true
        },
        async (progress, token) => {
            const scans: NoteScanForUi[] = [];
            // D6: 開いている画面の保存待ちの編集を書き出してから数える
            await flush(ctx);
            const opts = await censusOptionsFor(ctx, ctx.mainFolderPaths);
            const total = ctx.mainFolderPaths.length;
            for (let i = 0; i < total; i++) {
                if (token.isCancellationRequested) { return { scans, cancelled: true }; }
                const mainFolderPath = ctx.mainFolderPaths[i];
                progress.report({
                    message: fill(t('cleanupProgressNote'), { name: path.basename(mainFolderPath), index: i + 1, total }),
                    increment: 100 / total
                });
                scans.push(opts ? await scanForUi(mainFolderPath, opts) : crossNoteFailedScan(mainFolderPath));
            }
            return { scans, cancelled: false };
        }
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

    await applyCleanup(selected, result.scans, ctx);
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
 * 選んだ候補をゴミ箱へ（D6 / GEN-3）: 保存待ちの編集を書き出し、note ごとに数え直してから、その時点でも候補のものだけを移す。
 * ほかの note からの参照・切り取り中の node の参照も集め直す（一覧を出している間に、ほかの note で足された In-App リンク・パス —
 * MCP の agent・同期が書いた md — も数える。変わったファイルだけ読み直す）。
 * 選ばなかった候補は残るので、それが使う画像・添付も使用中として数え直す（残る md が指す画像を消さない）
 */
async function applyCleanup(
    selected: CleanupPick[],
    firstScans: NoteScanForUi[],
    ctx: NotesCleanupContext,
): Promise<void> {
    let successCount = 0;
    let failCount = 0;
    let keptCount = 0;
    let totalBytes = 0;
    let pairsRemoved = 0;

    const byNote = new Map<string, CleanupCandidate[]>();
    const danglingByNote = new Map<string, DanglingPick[]>();
    for (const s of selected) {
        if (s.candidate) {
            const arr = byNote.get(s.noteDir) ?? [];
            arr.push(s.candidate);
            byNote.set(s.noteDir, arr);
        } else if (s.dangling) {
            const arr = danglingByNote.get(s.noteDir) ?? [];
            arr.push(s.dangling);
            danglingByNote.set(s.noteDir, arr);
        }
    }

    await flush(ctx);
    // spec 20261211-1033 D5: DB リンクの見つからない組（一覧に出した組のうち、消す直前に数え直しても見つからない組だけ — removeDanglingPairs）。
    // 保存していない変更がある note は消さない（そのノードは disk に無い）
    for (const [noteDir, picks] of danglingByNote) {
        if (unsavedDocsUnder(noteDir).length > 0) { keptCount += picks.length; continue; }
        try {
            const r = removeDanglingPairs(noteDir, picks);
            if (!r.ok) { failCount += picks.length; continue; }
            pairsRemoved += r.removed;
            if (r.removed > 0) { emitRelationsChanged(noteDir); }
        } catch (e) {
            failCount += picks.length;
            console.error('[Fractal] Failed to remove DB links to missing rows:', noteDir, e);
        }
    }
    const freshOpts = byNote.size > 0 ? await censusOptionsFor(ctx, Array.from(byNote.keys())) : null;

    for (const [noteDir, picked] of byNote) {
        if (!freshOpts) {
            keptCount += picked.length;
            continue;
        }
        const pickedSet = new Set(picked.map((c) => path.resolve(c.absPath)));
        const first = firstScans.find((s) => s.noteDir === noteDir);
        const staying = (first?.candidates ?? [])
            .filter((c) => !pickedSet.has(path.resolve(c.absPath)))
            .map((c) => ({ absPath: c.absPath, from: 'kept by you' }));
        const fresh = await scanForUi(noteDir, { ...freshOpts, extraRefs: [...(freshOpts.extraRefs ?? []), ...staying] });
        if (fresh.skipped.length > 0 || fresh.unsaved.length > 0) {
            keptCount += picked.length;
            continue;
        }
        const stillUnused = new Set(fresh.candidates.map((c) => path.resolve(c.absPath)));
        for (const candidate of picked) {
            if (!stillUnused.has(path.resolve(candidate.absPath))) {
                keptCount++;
                continue;
            }
            try {
                await vscode.workspace.fs.delete(
                    vscode.Uri.file(candidate.absPath),
                    { useTrash: true, recursive: false }
                );
                successCount++;
                totalBytes += candidate.sizeBytes;
            } catch (e) {
                failCount++;
                console.error('[Fractal] Failed to move to trash:', candidate.absPath, e);
            }
        }
    }

    const parts = (byNote.size > 0 || danglingByNote.size === 0) ? [fill(t('cleanupDone'), { count: successCount, size: formatBytes(totalBytes) })] : [];
    if (danglingByNote.size > 0) { parts.push(fill(t('cleanupDanglingPairsDone'), { count: pairsRemoved })); }
    if (keptCount > 0) { parts.push(fill(t('cleanupKept'), { count: keptCount })); }
    if (failCount > 0) { parts.push(fill(t('cleanupFailed'), { count: failCount })); }
    const message = parts.join(' ');
    if (keptCount > 0 || failCount > 0) {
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
