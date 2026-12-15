/**
 * notes-cleanup-run.ts — Clean Unused Files の数え方と消し方の正典（vscode に依存しない）。
 *
 * spec 20261216-0102-mcp-remaining-parity D1 / D5: src/notesCleanupCommand.ts の runNotesCleanup の中身（数える前に保存待ちを書き出す・
 * ほかの登録した note と切り取り中の node の参照も数える・note ごとの候補と DB リンクの見つからない組・消す直前に数え直してまだ使われていない
 * ものだけゴミ箱へ）をここへ切り出した。画面（notesCleanupCommand — QuickPick・進み具合・知らせ）と MCP の fractal_cleanup が同じ関数を通る
 * （L-20261027-mcp-mirror-drift — 写さない）。画面にしか無いもの（VS Code のエディタの保存していない文書・ゴミ箱・DB リンクの変更の知らせ）は
 * deps で受ける。
 *
 * 決まり（spec 20261207-1323-cleanup-reference-safety / L-20261207-cleanup-reference-census — 変えない）:
 * - 数え方は正典 note-references（cleanup-core.scanNoteCleanup）。読めない・数えきれない note は候補を出さない（理由 = skipped）
 * - ほかの登録した note からの参照（In-App リンク・パス）を集められなければ、どの note も候補を出さない
 * - 保存していない文書がある note は数えない（unsaved — disk に無い参照があるかもしれない）
 * - 消すのは選んだもののうち、消す直前の数え直し（選ばなかった候補が使うものは使用中に数える）でもまだ候補のものだけ。消すのはいつも
 *   ゴミ箱（deps.trash — 完全に消す API は使わない — DOD-24）
 * - DB リンクの見つからない組は、選んだ組のうち消す直前にも見つからない組だけ（正典 removeDanglingPairs）
 */
import * as path from 'path';
import { scanNoteCleanup, collectCrossNoteReferencesAsync } from './cleanup-core';
import type { NoteCleanupScan, CleanupCandidateCore, CensusOptions, CrossNoteReferences } from './cleanup-core';
import { OutlinerClipboardStore } from './outliner-clipboard-store';
import { findDanglingPairs, removeDanglingPairs } from './outline-relations';
import type { DanglingRelation, DanglingPick } from './outline-relations';

/** 画面・MCP で違うもの（画面 = VS Code の API / MCP = OS のゴミ箱） */
export interface CleanupRunDeps {
    /** 登録したすべての note（ほかの note からの In-App リンク・パスを数える — RN-4 / CU-12）。空・省略 = 掃除する note だけ */
    allNoteFolders?: string[];
    /** 開いている Fractal の画面の保存待ちの編集を disk へ書き出す（D6。数える前と消す前に呼ぶ） */
    flushPendingSaves?: () => Promise<void>;
    /** note の中の、エディタで保存していない文書（その note は数えない — D6）。省略 = 無い */
    unsavedDocsUnder?: (noteDir: string) => string[];
    /** 切り取り / コピー中の node が持つ参照（貼るまで disk の .out には無い — CU-14）。省略 = 無い */
    clipboardRefs?: () => Array<{ absPath: string; from: string }>;
    /** 1 件をゴミ箱へ（完全には消さない）。投げたら失敗として数える */
    trash: (absPath: string) => Promise<void>;
    /** DB リンクの見つからない組を消した note（画面 = emitRelationsChanged） */
    onRelationsChanged?: (noteDir: string) => void;
    /**
     * 消さずに数え直すだけ（MCP の fractal_cleanup の dryRun）: applyCleanupPicks は trash も removeDanglingPairs も呼ばず、消すはずのもの（trashed）と
     * 消すはずの組の数（pairsRemoved — 消す直前の数え直しでも見つからない組）だけを返す
     */
    preview?: boolean;
}

/** 1 note の結果（正典 scanNoteCleanup + 保存していない文書・DB リンクの見つからない組） */
export interface NoteCleanupScanResult extends NoteCleanupScan {
    unsaved: string[];
    /** DB リンクの見つからない組（つながりごと — spec 20261211-1033 D5） */
    dangling: DanglingRelation[];
    /** 中間のファイル（outline.relations）が読めない（組は出さない） */
    relationsBroken?: boolean;
}

/** 選んだもの（ファイル / DB リンクのつながりの見つからない組 — 一覧に出した組） */
export interface CleanupPick { noteDir: string; candidate?: CleanupCandidateCore; dangling?: DanglingPick }

/** 消した結果（画面の知らせ・MCP の返り値） */
export interface CleanupApplyResult {
    successCount: number;
    failCount: number;
    keptCount: number;
    totalBytes: number;
    pairsRemoved: number;
    /** ファイルを選んだ note の数・DB リンクの組を選んだ note の数（画面の知らせの文の選び方） */
    fileNotes: number;
    pairNotes: number;
    trashed: Array<{ noteDir: string; absPath: string; relPath: string; type: CleanupCandidateCore['type']; sizeBytes: number }>;
    /** 消さなかった（数え直したら使われていた・数えきれなかった・保存していない文書がある） */
    kept: Array<{ noteDir: string; absPath?: string; relId?: string; reason: 'in-use' | 'unchecked' | 'unsaved' }>;
    failed: Array<{ noteDir: string; absPath?: string; relId?: string; error: string }>;
}

/** 切り取り / コピー中の node（OutlinerClipboardStore）が持つ page md・画像・添付・キャンバス（貼るまで disk の .out には無い — CU-14） */
export function outlinerClipboardRefs(): Array<{ absPath: string; from: string }> {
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

/** 開いている画面の保存待ちを書き出す（失敗しても数える — 前と同じ） */
export async function flushCleanupPendingSaves(deps: CleanupRunDeps): Promise<void> {
    if (!deps.flushPendingSaves) { return; }
    try { await deps.flushPendingSaves(); } catch (e) { console.warn('[Fractal] flushing pending saves failed:', e); }
}

/**
 * ほかの登録した note からの参照（In-App リンク・md の中の ../ や絶対パス — RN-4 / CU-12）と切り取り中の node の参照。
 * 集めるのは targets（掃除する note）を指すものだけ。変わったファイルは非同期で読む（拡張機能のホストを止めない — collectCrossNoteReferencesAsync）。
 * 集められなければ null（数えきれない — 何も候補にしない。D4）
 */
export async function cleanupCensusOptions(deps: CleanupRunDeps, targets: string[]): Promise<CensusOptions | null> {
    const all = deps.allNoteFolders && deps.allNoteFolders.length > 0 ? deps.allNoteFolders : targets;
    let cross: CrossNoteReferences;
    try {
        cross = await collectCrossNoteReferencesAsync(all, { targets });
    } catch (e) {
        console.warn('[Fractal] collecting references from other notes failed:', e);
        return null;
    }
    return {
        externalInAppLinks: cross.inAppLinks,
        extraRefs: [...(deps.clipboardRefs ? deps.clipboardRefs() : []), ...cross.paths.map((p) => ({ absPath: p.absPath, from: `${path.basename(p.fromNote)} (other note)` }))],
    };
}

/** 1 note を数える（候補・理由・DB リンクの見つからない組・保存していない文書） */
export async function scanNoteForCleanup(noteDir: string, opts: CensusOptions, deps: CleanupRunDeps): Promise<NoteCleanupScanResult> {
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
    const unsaved = deps.unsavedDocsUnder ? deps.unsavedDocsUnder(noteDir) : [];
    // 保存していない変更がある note は数えない（D6 — 消す前に書き出せない変更。保存していない .out のノードは disk に無い）
    return unsaved.length > 0
        ? { ...scan, candidates: [], unsaved, dangling: [], relationsBroken }
        : { ...scan, unsaved, dangling, relationsBroken };
}

/** ほかの note からの参照を集められなかったときの 1 note の結果（候補を出さない — D4） */
export function cleanupCrossNoteFailedScan(noteDir: string): NoteCleanupScanResult {
    return { noteDir, candidates: [], skipped: [{ kind: 'other-notes-unreadable', path: noteDir }], excluded: [], unsaved: [], dangling: [] };
}

/**
 * note を順に数える（画面の Clean Unused Files の一覧 = MCP の fractal_cleanup の候補）。数える前に保存待ちを書き出す（D6）。
 * hooks.onNote = 1 note を数える前（進み具合）・hooks.isCancelled = やめる（それまでの分を返す）
 */
export async function scanNotesForCleanup(
    targets: string[],
    deps: CleanupRunDeps,
    hooks?: { onNote?: (index: number, total: number, noteDir: string) => void; isCancelled?: () => boolean },
): Promise<{ scans: NoteCleanupScanResult[]; cancelled: boolean }> {
    const scans: NoteCleanupScanResult[] = [];
    await flushCleanupPendingSaves(deps);
    const opts = await cleanupCensusOptions(deps, targets);
    const total = targets.length;
    for (let i = 0; i < total; i++) {
        if (hooks?.isCancelled && hooks.isCancelled()) { return { scans, cancelled: true }; }
        const noteDir = targets[i];
        hooks?.onNote?.(i, total, noteDir);
        scans.push(opts ? await scanNoteForCleanup(noteDir, opts, deps) : cleanupCrossNoteFailedScan(noteDir));
    }
    return { scans, cancelled: false };
}

/**
 * 選んだ候補をゴミ箱へ（D6 / GEN-3）: 保存待ちの編集を書き出し、note ごとに数え直してから、その時点でも候補のものだけを移す。
 * ほかの note からの参照・切り取り中の node の参照も集め直す（一覧を出している間に、ほかの note で足された In-App リンク・パス —
 * MCP の agent・同期が書いた md — も数える。変わったファイルだけ読み直す）。
 * 選ばなかった候補は残るので、それが使う画像・添付も使用中として数え直す（残る md が指す画像を消さない）。
 * firstScans = 選んだ一覧を出したときの数え方（選ばなかった候補を知る）
 */
export async function applyCleanupPicks(selected: CleanupPick[], firstScans: NoteCleanupScanResult[], deps: CleanupRunDeps): Promise<CleanupApplyResult> {
    const res: CleanupApplyResult = {
        successCount: 0, failCount: 0, keptCount: 0, totalBytes: 0, pairsRemoved: 0, fileNotes: 0, pairNotes: 0, trashed: [], kept: [], failed: [],
    };
    const byNote = new Map<string, CleanupCandidateCore[]>();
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
    res.fileNotes = byNote.size;
    res.pairNotes = danglingByNote.size;

    await flushCleanupPendingSaves(deps);
    // spec 20261211-1033 D5: DB リンクの見つからない組（一覧に出した組のうち、消す直前に数え直しても見つからない組だけ — removeDanglingPairs）。
    // 保存していない変更がある note は消さない（そのノードは disk に無い）
    for (const [noteDir, picks] of danglingByNote) {
        if (deps.unsavedDocsUnder && deps.unsavedDocsUnder(noteDir).length > 0) {
            res.keptCount += picks.length;
            for (const p of picks) { res.kept.push({ noteDir, relId: p.relId, reason: 'unsaved' }); }
            continue;
        }
        if (deps.preview) {
            // 消すのは選んだ組のうち、今も見つからない組（正典 removeDanglingPairs と同じ見方 — 数え直した findDanglingPairs の組）
            try {
                const d = findDanglingPairs(noteDir);
                if (d.status === 'broken') {
                    res.failCount += picks.length;
                    for (const p of picks) { res.failed.push({ noteDir, relId: p.relId, error: 'relations-unreadable' }); }
                    continue;
                }
                const now = new Map(d.relations.map((r) => [r.relId, new Set(r.pairs.map((x) => `${x.a}\u0000${x.b}`))]));
                for (const p of picks) {
                    const cur = now.get(p.relId);
                    res.pairsRemoved += cur ? p.pairs.filter((x) => cur.has(`${x.a}\u0000${x.b}`)).length : 0;
                }
            } catch (e) {
                res.failCount += picks.length;
                for (const p of picks) { res.failed.push({ noteDir, relId: p.relId, error: String((e as Error)?.message || e) }); }
            }
            continue;
        }
        try {
            const r = removeDanglingPairs(noteDir, picks);
            if (!r.ok) {
                res.failCount += picks.length;
                for (const p of picks) { res.failed.push({ noteDir, relId: p.relId, error: r.reason || 'not-removed' }); }
                continue;
            }
            res.pairsRemoved += r.removed;
            if (r.removed > 0) { deps.onRelationsChanged?.(noteDir); }
        } catch (e) {
            res.failCount += picks.length;
            for (const p of picks) { res.failed.push({ noteDir, relId: p.relId, error: String((e as Error)?.message || e) }); }
            console.error('[Fractal] Failed to remove DB links to missing rows:', noteDir, e);
        }
    }
    const freshOpts = byNote.size > 0 ? await cleanupCensusOptions(deps, Array.from(byNote.keys())) : null;

    for (const [noteDir, picked] of byNote) {
        if (!freshOpts) {
            res.keptCount += picked.length;
            for (const c of picked) { res.kept.push({ noteDir, absPath: c.absPath, reason: 'unchecked' }); }
            continue;
        }
        const pickedSet = new Set(picked.map((c) => path.resolve(c.absPath)));
        const first = firstScans.find((s) => s.noteDir === noteDir);
        const staying = (first?.candidates ?? [])
            .filter((c) => !pickedSet.has(path.resolve(c.absPath)))
            .map((c) => ({ absPath: c.absPath, from: 'kept by you' }));
        const fresh = await scanNoteForCleanup(noteDir, { ...freshOpts, extraRefs: [...(freshOpts.extraRefs ?? []), ...staying] }, deps);
        if (fresh.skipped.length > 0 || fresh.unsaved.length > 0) {
            res.keptCount += picked.length;
            for (const c of picked) { res.kept.push({ noteDir, absPath: c.absPath, reason: fresh.unsaved.length > 0 ? 'unsaved' : 'unchecked' }); }
            continue;
        }
        const stillUnused = new Set(fresh.candidates.map((c) => path.resolve(c.absPath)));
        for (const candidate of picked) {
            if (!stillUnused.has(path.resolve(candidate.absPath))) {
                res.keptCount++;
                res.kept.push({ noteDir, absPath: candidate.absPath, reason: 'in-use' });
                continue;
            }
            try {
                if (!deps.preview) { await deps.trash(candidate.absPath); }
                res.successCount++;
                res.totalBytes += candidate.sizeBytes;
                res.trashed.push({ noteDir, absPath: candidate.absPath, relPath: candidate.relPath, type: candidate.type, sizeBytes: candidate.sizeBytes });
            } catch (e) {
                res.failCount++;
                res.failed.push({ noteDir, absPath: candidate.absPath, error: String((e as Error)?.message || e) });
                console.error('[Fractal] Failed to move to trash:', candidate.absPath, e);
            }
        }
    }
    return res;
}
