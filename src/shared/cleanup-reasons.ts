/**
 * cleanup-reasons — 「数えきれなかった理由」と、移動・削除の後始末で残したもの・ゴミ箱へ移せなかったものを、利用者に知らせる文に
 * する（spec 20261207-1323-cleanup-reference-safety D4 / D6）。
 *
 * Clean Unused Files（notesCleanupCommand — 候補を出さなかった note の理由）と、Move to Other Note・canvas / .out の削除・
 * linkedfd の移動（notes-asset-mover.cleanupSources の結果）が同じ言い方で知らせる。文言は i18n（host の messages）。vscode に依存しない。
 */
import * as path from 'path';
import { t } from '../i18n/messages';
import type { CensusProblem } from './note-references';
import type { SourceCleanupReport } from './notes-asset-mover';

/** {name} などを埋める */
export function fillMessage(template: string, vars: Record<string, string | number>): string {
    let s = template;
    for (const [k, v] of Object.entries(vars)) { s = s.split(`{${k}}`).join(String(v)); }
    return s;
}

/** 候補を出さなかった・数えきれなかった理由を 1 文で（note の中のパスは note からの相対で） */
export function describeSkipReason(noteDir: string, p: CensusProblem): string {
    const name = path.relative(noteDir, p.path) || path.basename(p.path);
    switch (p.kind) {
        case 'note-missing': return t('cleanupReasonNoteMissing');
        case 'ledger-missing': return t('cleanupReasonLedgerMissing');
        case 'ledger-unreadable':
            if (p.detail === 'kept-unreadable-ledger') { return fillMessage(t('cleanupReasonLedgerKept'), { name }); }
            if (p.detail === 'rebuilt-ledger') { return fillMessage(t('cleanupReasonLedgerRebuilt'), { name }); }
            return t('cleanupReasonLedgerUnreadable');
        case 'unknown-tree-kind': return fillMessage(t('cleanupReasonUnknownKind'), { kinds: p.detail ?? '' });
        case 'legacy-layout': return t('cleanupReasonLegacyLayout');
        case 'migration-check-failed': return t('cleanupReasonMigrationCheckFailed');
        case 'out-unreadable': return fillMessage(t('cleanupReasonOutUnreadable'), { name });
        case 'canvas-unreadable': return fillMessage(t('cleanupReasonCanvasUnreadable'), { name });
        case 'md-unreadable': return fillMessage(t('cleanupReasonMdUnreadable'), { name });
        case 'html-unreadable': return fillMessage(t('cleanupReasonHtmlUnreadable'), { name });
        case 'folder-unreadable': return fillMessage(t('cleanupReasonFolderUnreadable'), { name });
        case 'folder-too-large': return fillMessage(t('cleanupReasonFolderTooLarge'), { name });
        case 'other-notes-unreadable': return t('cleanupReasonOtherNotesUnreadable');
        default: return String(p.kind);
    }
}

/** 理由を重ねずに 1 行へ（多すぎるときは先頭だけ） */
export function describeSkipReasons(root: string, problems: CensusProblem[], max = 3): string {
    const out: string[] = [];
    for (const p of problems) {
        const r = describeSkipReason(root, p);
        if (!out.includes(r)) { out.push(r); }
    }
    return out.length > max ? `${out.slice(0, max).join(' / ')} …` : out.join(' / ');
}

function namesOf(root: string, paths: string[], max = 5): string {
    const names = Array.from(new Set(paths.map((p) => path.relative(root, p) || path.basename(p))));
    return names.length > max ? `${names.slice(0, max).join(', ')} …` : names.join(', ');
}

/**
 * 後始末の結果から、知らせる文（無ければ空）。
 * - subjectKept: 項目そのものをゴミ箱へ移せなかった（移動は複製になった / 削除はしていない）
 * - problems: 数えきれなかったので、項目が使っていた画像・添付などは残した（D4）
 * - failed: ゴミ箱へ移せなかったので残した（完全に消す API は使わない — D6）
 * まだ使われているので残したもの（kept の referenced）は知らせない（今までどおり — 使っているものを残すのは普通のこと）
 * @param kind 'move' = Move to Other Note / 'delete' = ツリーの削除 / 'folder-move' = linkedfd の中の移動
 */
export function sourceCleanupWarnings(kind: 'move' | 'delete' | 'folder-move', root: string, report: SourceCleanupReport, subjectName: string): string[] {
    const out: string[] = [];
    if (report.subjectKept) {
        out.push(fillMessage(t(kind === 'delete' ? 'deleteSubjectKept' : 'moveSubjectKept'), { name: subjectName }));
        return out;
    }
    // spec 20261208-1235-canvas-as-attachment（レビュー F11）: md・ノードも持っていたキャンバスは本体を残してツリーからだけ外した
    if (kind !== 'folder-move' && report.kept.some((k) => k.reason === 'owned')) {
        out.push(fillMessage(t(kind === 'delete' ? 'deleteKeptOwnedCanvas' : 'moveKeptOwnedCanvas'), { name: subjectName }));
    }
    if (report.problems.length > 0) {
        const key = kind === 'delete' ? 'deleteKeptUnchecked' : kind === 'folder-move' ? 'folderViewMoveKeptUnchecked' : 'moveKeptUnchecked';
        out.push(fillMessage(t(key), { reasons: describeSkipReasons(root, report.problems) }));
    }
    if (report.failed.length > 0) {
        out.push(fillMessage(t('sourceTrashFailed'), { names: namesOf(root, report.failed.map((f) => f.absPath)) }));
    }
    return out;
}
