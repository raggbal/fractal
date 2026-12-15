/**
 * tools-cleanup.ts — fractal_cleanup（Clean Unused Files — spec 20261216-0102-mcp-remaining-parity D5 / ADR-0022 の 4）
 *
 * - 既定（trash なし）は「何が消えるかを見せるだけ」: 画面の Clean Unused Files と同じ正典 notes-cleanup-run.scanNotesForCleanup（数え方は
 *   note-references / cleanup-core — 読めない・数えきれない note は候補を出さず理由を返す。ほかの登録した note からの In-App リンク・パスも数える）
 * - 消すのは、渡した候補の id だけ（trash）。消す直前に数え直し（正典 applyCleanupPicks — 選ばなかった候補が使うものは使用中に数える）、その時点でも
 *   候補のものだけを OS のゴミ箱へ（完全には消さない — ゴミ箱が使えなければ TRASH_UNAVAILABLE で何も消さない）。DB リンクの見つからない組は
 *   一覧の組のうち今も見つからない組だけ（正典 removeDanglingPairs）
 * - id は note と場所と中身の印から決まる（ファイル = note のフォルダ + note からの相対パス + 大きさ + 更新時刻 — 一覧の後に同じ名前の別のファイルが
 *   できても別の id / DB リンク = つながりの id + そのとき出した組）。数え直して無い id・組が変わった id は何も消さずに INVALID（もう一度見せてから選び直す）
 * - 開いている Fractal の画面のメモリの中にしか無い「使っているもの」（切り取り / コピー中のノードの page・画像・添付・キャンバス、VS Code の
 *   エディタで保存していない文書）は、画面が note の外の印（~/.fractal/in-use — 正典 in-use-refs）に書いたものを数える（見直し 3 回目 b の 1）。
 *   保存していない文書がある note は数えない（画面と同じ）。読めない印があれば、どの note も数えない（何が使われているか分からない — 消さない）。
 *   画面の保存待ち（打ってから数秒）は印に無い — 画面で保存・貼り付けが済んでから
 * - サーバーは状態を持たない（見せた一覧を覚えない — 消すときに数え直して id を引く）
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { scanNotesForCleanup, applyCleanupPicks } from '../../../src/shared/notes-cleanup-run';
import type { CleanupRunDeps, NoteCleanupScanResult, CleanupPick } from '../../../src/shared/notes-cleanup-run';
import type { DanglingRelation } from '../../../src/shared/outline-relations';
import { getRegisteredNotesProvider } from '../../../src/shared/note-references';
import { readInUseRefs, inUseCleanupDeps } from '../../../src/shared/in-use-refs';
import type { InUseRead } from '../../../src/shared/in-use-refs';
import { ToolError, requireAbs, serialized } from './guard';
import { moveToOsTrash, requireTrash } from './trash';
import { noteRootOfNotesDir } from './tools-write';
import { readStructure } from './notes';

type Json = Record<string, unknown>;

/** 1 回に消す id の上限（画面のまとめて運ぶ上限と同じ 2000） */
export const MAX_CLEANUP_IDS = 2000;

export interface CleanupArgs { notes?: string[]; trash?: string[]; dryRun?: boolean }

function hash16(s: string): string {
    return crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);
}

/**
 * ファイルの候補の id（note のフォルダ + note からの相対パス + 大きさ + 更新時刻 — 数え直しても同じファイルなら同じ。一覧を見せた後に同じ名前の
 * 別のファイルができた・書き換わったら別の id になり、消さずに INVALID）
 */
export function cleanupFileId(noteDir: string, relPath: string, stamp: string): string {
    return `file-${hash16(`${path.resolve(noteDir)}\u0000${relPath.split(path.sep).join('/')}\u0000${stamp}`)}`;
}

/** ファイルの中身の印（大きさ + 更新時刻 ms）。読めなければ null（候補にしない — 消えた） */
function fileStamp(absPath: string): string | null {
    try {
        const st = fs.statSync(absPath);
        return `${st.size}:${Math.floor(st.mtimeMs)}`;
    } catch { return null; }
}

/** 候補の id（中身の印も）。ファイルが読めなければ null */
function candidateId(noteDir: string, c: { relPath: string; absPath: string }): string | null {
    const stamp = fileStamp(c.absPath);
    return stamp === null ? null : cleanupFileId(noteDir, c.relPath, stamp);
}

/** DB リンクの見つからない組の id（つながり + そのとき出した組 — 組が変われば id も変わる） */
export function cleanupDanglingId(noteDir: string, d: Pick<DanglingRelation, 'relId' | 'pairs'>): string {
    const pairs = d.pairs.map((p) => `${p.a}\u0001${p.b}`).sort().join('\u0002');
    return `dblink-${hash16(`${path.resolve(noteDir)}\u0000${d.relId}\u0000${pairs}`)}`;
}

/** 登録した note（fractal_list_folders と同じ登録簿）。読めなければ throw（数えきれない — 候補を出さない） */
async function registeredNotes(): Promise<string[]> {
    const provider = getRegisteredNotesProvider();
    if (!provider) { return []; }
    return Array.from(await provider());
}

/** 掃除する note（渡したもの / 省略 = 登録した note の全部 — 画面の Clean Unused Files（All Notes）と同じ） */
async function targetsOf(a: CleanupArgs, registered: string[]): Promise<string[]> {
    if (a.notes && a.notes.length) {
        if (a.notes.length > 200) { throw new ToolError('INVALID', `notes は 1 回に 200 個までです（${a.notes.length} 個）`); }
        const out: string[] = [];
        for (const n of a.notes) {
            const dir = noteRootOfNotesDir(requireAbs(n, 'notes'), 'notes');
            if (!out.some((o) => path.resolve(o) === path.resolve(dir))) { out.push(dir); }
        }
        return out;
    }
    return registered.filter((d) => { try { return fs.statSync(path.join(d, 'outline.note')).isFile(); } catch { return false; } });
}

function noteTitleOf(noteDir: string): string {
    try { return readStructure(noteDir).noteTitle; } catch { return path.basename(noteDir); }
}

/** 1 note の一覧（候補・DB リンクの見つからない組・候補を出さなかったわけ） */
function scanView(s: NoteCleanupScanResult): Json {
    return {
        noteDir: s.noteDir,
        noteTitle: noteTitleOf(s.noteDir),
        candidates: s.candidates.flatMap((c) => {
            const id = candidateId(s.noteDir, c);
            return id === null ? [] : [{
            id, type: c.type, relPath: c.relPath, absPath: c.absPath, sizeBytes: c.sizeBytes,
            // 画面の一覧の既定の選び方（CEN-11 — md・ツリーに無いキャンバスはユーザーのものかもしれないので選ばない）
            selectedByDefault: c.type !== 'orphan-md' && c.type !== 'orphan-canvas',
            }];
        }),
        danglingPairs: s.dangling.map((d) => ({
            id: cleanupDanglingId(s.noteDir, d), relId: d.relId, count: d.pairs.length,
            a: { outId: d.a.outId, title: d.a.title, columnName: d.a.columnName, exists: d.a.exists },
            b: { outId: d.b.outId, title: d.b.title, columnName: d.b.columnName, exists: d.b.exists },
            selectedByDefault: true,
        })),
        ...(s.skipped.length ? { skipped: s.skipped.map((p) => ({ kind: p.kind, path: p.path, ...(p.detail ? { detail: p.detail } : {}) })) } : {}),
        // 開いている画面で保存していない文書（~/.fractal/in-use の印 — その note は数えない。画面の Clean Unused Files と同じ）
        ...(s.unsaved.length ? { unsaved: s.unsaved } : {}),
        ...(s.relationsBroken ? { relationsUnreadable: true } : {}),
        ...(s.excluded.length ? { excludedCount: s.excluded.length } : {}),
    };
}

export async function toolCleanup(a: CleanupArgs): Promise<Json> {
    if (a.trash !== undefined) {
        if (!Array.isArray(a.trash) || a.trash.length === 0) { throw new ToolError('INVALID', 'trash は消す候補の id の並びです（先に trash なしで呼んで一覧の id を見る）'); }
        if (a.trash.length > MAX_CLEANUP_IDS) { throw new ToolError('INVALID', `trash は 1 回に ${MAX_CLEANUP_IDS} 個までです（${a.trash.length} 個）`, { max: MAX_CLEANUP_IDS }); }
        if (a.trash.some((id) => typeof id !== 'string' || !/^(file|dblink)-[0-9a-f]{16}$/.test(id))) { throw new ToolError('INVALID', 'trash の id は一覧の id（file-… / dblink-…）です'); }
    } else if (a.dryRun !== undefined) {
        throw new ToolError('INVALID', 'dryRun は trash と使います（trash が無ければ、いつも見せるだけ）');
    }
    let registered: string[];
    try { registered = await registeredNotes(); } catch (e) {
        throw new ToolError('FAILED', `登録した note の一覧（fractal_list_folders）を読めないので数えられません（何も消していません）: ${String((e as Error)?.message || e)}`);
    }
    const targets = await targetsOf(a, registered);
    if (!targets.length) { throw new ToolError('NOT_FOUND', '掃除する note がありません（notes に Notes フォルダを渡すか、Fractal に note を登録してください — fractal_list_folders）'); }
    const all = [...registered];
    for (const t of targets) { if (!all.some((x) => path.resolve(x) === path.resolve(t))) { all.push(t); } }
    // 開いている Fractal の画面の印（~/.fractal/in-use — 切り取り / コピー中のノードの参照・保存していない文書）。数えるたびに読み直す（消す直前の
    // 数え直しも — 一覧を見せた後に画面で切り取ったものも数える）。最後に読んだものを返り値に出す
    let lastInUse: InUseRead = { clipboard: [], unsaved: [], unreadable: [], writers: 0 };
    const inUse = inUseCleanupDeps(() => { lastInUse = readInUseRefs(); return lastInUse; });
    const deps: CleanupRunDeps = {
        allNoteFolders: all,
        clipboardRefs: inUse.clipboardRefs,
        unsavedDocsUnder: inUse.unsavedDocsUnder,
        // 消すのはいつも OS のゴミ箱（完全には消さない）
        trash: async (absPath: string) => { await moveToOsTrash(absPath); },
        preview: !!a.dryRun,
    };
    const inUseView = (): Json => ({
        inUse: {
            windows: lastInUse.writers, clipboardRefs: lastInUse.clipboard.length, unsavedDocs: lastInUse.unsaved.length,
            ...(lastInUse.unreadable.length ? { unreadable: lastInUse.unreadable } : {}),
        },
    });

    // ── 見せるだけ（画面の一覧と同じ候補） ──
    if (!a.trash) {
        const { scans } = await scanNotesForCleanup(targets, deps);
        const views = scans.map(scanView);
        const files = scans.reduce((n, s) => n + s.candidates.length, 0);
        const pairs = scans.reduce((n, s) => n + s.dangling.length, 0);
        return {
            ok: true, mode: 'preview', count: { files, danglingPairs: pairs, notes: scans.length, skippedNotes: scans.filter((s) => s.skipped.length || s.relationsBroken || s.unsaved.length).length },
            totalBytes: scans.reduce((n, s) => n + s.candidates.reduce((m, c) => m + c.sizeBytes, 0), 0),
            notes: views,
            ...inUseView(),
            hint: '何も消していません。消すなら、ユーザーに一覧を見せて確かめてから trash に id を渡す（selectedByDefault は画面の一覧の既定の選び方 — md・ツリーに無いキャンバスはユーザーのものかもしれないので既定で選ばない）。'
                + '消す直前に数え直し、そのときも使われていないものだけを OS のゴミ箱へ移す。skipped・unsaved のある note（読めない・数えきれない・画面で保存していない文書がある）は候補を出していない。'
                + '開いている Fractal の画面で切り取り / コピー中のノード・保存していない文書は、画面が書いた印（~/.fractal/in-use — inUse）で数える。画面の保存待ち（打ってから数秒）は数えられないので、画面で保存・貼り付けが済んでから。',
        };
    }

    // ── 消す（渡した id だけ・数え直してから） ──
    if (!a.dryRun) { requireTrash(); }   // ゴミ箱が無ければ何も消さない
    return serialized(async () => {
        const { scans } = await scanNotesForCleanup(targets, deps);
        const byId = new Map<string, CleanupPick>();
        for (const s of scans) {
            for (const c of s.candidates) {
                const id = candidateId(s.noteDir, c);
                if (id !== null) { byId.set(id, { noteDir: s.noteDir, candidate: c }); }
            }
            for (const d of s.dangling) { byId.set(cleanupDanglingId(s.noteDir, d), { noteDir: s.noteDir, dangling: { relId: d.relId, pairs: d.pairs.map((p) => ({ a: p.a, b: p.b })) } }); }
        }
        const ids = [...new Set(a.trash!)];
        const unknown = ids.filter((id) => !byId.has(id));
        if (unknown.length) {
            throw new ToolError('INVALID', `今の候補に無い id があります（何も消していません — もう使われている・消えた・書き換わった・組が変わった・note が数えきれない・画面で切り取り中 / 保存していない）。trash なしで呼び直して一覧を見てください: ${unknown.join(', ')}`,
                { unknownIds: unknown, ...inUseView() });
        }
        const picks = ids.map((id) => byId.get(id)!);
        const r = await applyCleanupPicks(picks, scans, deps);
        const idOfFile = (noteDir: string, absPath?: string) => {
            for (const [id, p] of byId) { if (p.noteDir === noteDir && p.candidate && absPath && path.resolve(p.candidate.absPath) === path.resolve(absPath)) { return id; } }
            return undefined;
        };
        return {
            ok: true, mode: a.dryRun ? 'dryRun' : 'trash',
            ...(a.dryRun ? { dryRunNote: '何も消していません（数え直して、消すはずのものだけを返しました）。消すときは dryRun を外して同じ trash を送る。' } : {}),
            trashed: r.trashed.map((x) => ({ id: idOfFile(x.noteDir, x.absPath), noteDir: x.noteDir, absPath: x.absPath, relPath: x.relPath, type: x.type, sizeBytes: x.sizeBytes })),
            totalBytes: r.totalBytes,
            pairsRemoved: r.pairsRemoved,
            ...(r.kept.length ? { kept: r.kept.map((k) => ({ ...k, ...(k.absPath ? { id: idOfFile(k.noteDir, k.absPath) } : {}) })) } : {}),
            ...(r.failed.length ? { failed: r.failed } : {}),
            ...inUseView(),
            hint: r.kept.length ? 'kept は数え直したら使われていた・数えきれなかった・画面で保存していない文書があるので残したもの（消していません）。' : undefined,
        };
    });
}
