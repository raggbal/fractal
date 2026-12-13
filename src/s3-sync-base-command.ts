/**
 * s3-sync-base-command.ts — コマンド「同期の基準を掃除」（fractal.cleanSyncBase — spec 20261207-1238-s3-sync-merge D1 / AC-4）と
 * 「S3 の同期のゴミ箱を空にする」（fractal.emptyS3SyncTrash — D4: たまった分はコマンドで空にできる。自動では消さない）
 *
 * 先に使われなくなったとはっきり分かる基準（登録から外した note — すべての一覧を読めたとき・S3 の設定をはっきり空にした note）を
 * 消し、残りを大きさ・最後の同期・note のフォルダが見つからないこと（外付けのディスクを外しているだけかもしれない — 自動では消さない）
 * と一緒に並べて、選んだものを確かめてから消す。同期中の基準は消さない。消しても note のファイルと S3 は変わらない（その note の
 * 次の同期は newer-wins で写し、消さない）。
 * 画面の口（QuickPick・modal・通知）は呼ぶ側が渡す（vscode 非依存 — unit で確かめる。extension.ts が VS Code の window をつなぐ）。
 */
import * as fs from 'fs';
import * as path from 'path';
import type { Messages } from './i18n/messages';
import { defaultSyncBaseRoot, deleteSyncBase, listSyncBases, pruneSyncBases, type SyncBaseInfo } from './s3-sync-base';
import { s3EmptySyncTrash, s3SyncTrashInfo, type S3SyncConfig, type S3SyncDeps } from './notes-s3-sync';
import { readNoteSyncLocationForPrune } from './note-sync-location';
import { GDRIVE_LOCATION_PREFIX } from './gdrive-sync-remote';

type Translate = (key: keyof Messages) => string;

export interface SyncBasePickItem {
    label: string;
    description: string;
    detail: string;
    base: SyncBaseInfo;
}

export interface SyncBaseCleanupDeps {
    /** 基準の置き場（既定 ~/.fractal/sync-base） */
    root?: string;
    /** 登録した全 note（すべての一覧）— これに無い note の基準は使われなくなったものとして先に消す（registryComplete のときだけ） */
    registeredNotes: string[];
    /** すべての一覧ファイルを error なく読めた（読めなかった一覧の note は registeredNotes に無い — そのときは「登録から外した」で消さない） */
    registryComplete?: boolean;
    t: Translate;
    /** 複数選べる一覧。選ばなければ undefined / [] */
    showQuickPick: (items: SyncBasePickItem[], opts: { title: string; placeHolder: string }) => Promise<SyncBasePickItem[] | undefined>;
    /** 消す前の確かめ（modal）。消すなら true */
    confirm: (message: string, detail: string, button: string) => Promise<boolean>;
    showInformationMessage: (message: string) => void;
}

function fill(template: string, vars: Record<string, string | number>): string {
    let s = template;
    for (const [k, v] of Object.entries(vars)) { s = s.split(`{${k}}`).join(String(v)); }
    return s;
}

export function formatBytes(bytes: number): string {
    if (bytes < 1024) { return `${bytes} B`; }
    if (bytes < 1024 * 1024) { return `${(bytes / 1024).toFixed(1)} KB`; }
    return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

function formatDate(iso: string): string {
    const d = new Date(iso);
    if (!iso || isNaN(d.getTime())) { return '-'; }
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 一覧に出す note の名前（outline.note の noteTitle、無ければフォルダの名前） */
function noteLabel(note: string | null): string {
    if (!note) { return '?'; }
    try {
        const s = JSON.parse(fs.readFileSync(path.join(note, 'outline.note'), 'utf8'));
        if (s && typeof s.noteTitle === 'string' && s.noteTitle.trim()) { return s.noteTitle.trim(); }
    } catch { /* フォルダの名前 */ }
    return path.basename(note);
}

export async function runSyncBaseCleanup(deps: SyncBaseCleanupDeps): Promise<{ pruned: number; deleted: number }> {
    const { t } = deps;
    const root = deps.root || defaultSyncBaseRoot();
    // その note の同期先（spec 20261214-0000-gdrive-sync D4 — Drive のフォルダがあれば S3 の s3BucketPath が空でも消さない）
    const pruned = pruneSyncBases(root, { registeredNotes: deps.registeredNotes, registryComplete: deps.registryComplete === true, readBucketPath: readNoteSyncLocationForPrune });
    if (pruned.length > 0) {
        const bytes = pruned.reduce((n, p) => n + p.sizeBytes, 0);
        deps.showInformationMessage(fill(t('syncBaseCleanPruned'), { count: pruned.length, size: formatBytes(bytes) }));
    }
    const bases = listSyncBases(root).filter((b) => !b.newer);
    if (bases.length === 0) {
        if (pruned.length === 0) { deps.showInformationMessage(t('syncBaseCleanNone')); }
        return { pruned: pruned.length, deleted: 0 };
    }
    const items: SyncBasePickItem[] = bases.map((b) => ({
        label: noteLabel(b.note),
        description: `${formatBytes(b.sizeBytes)} · ${b.bucket.startsWith(GDRIVE_LOCATION_PREFIX) ? 'Google Drive' : `s3://${b.bucket}/${b.prefix}`}${b.locked ? ' — ' + t('syncBaseCleanBusy') : ''}`
            + (b.note && !b.noteExists ? ' — ' + t('syncBaseCleanNoteMissing') : ''),
        detail: fill(t('syncBaseCleanItemDetail'), { files: b.fileCount, date: formatDate(b.updatedAt) }) + (b.note ? ` — ${b.note}` : ''),
        base: b,
    }));
    const picked = await deps.showQuickPick(items, { title: t('syncBaseCleanTitle'), placeHolder: t('syncBaseCleanPlaceholder') });
    const targets = (picked || []).filter((i) => !i.base.locked);
    if (targets.length === 0) { return { pruned: pruned.length, deleted: 0 }; }
    const total = targets.reduce((n, i) => n + i.base.sizeBytes, 0);
    const ok = await deps.confirm(
        fill(t('syncBaseCleanConfirm'), { count: targets.length, size: formatBytes(total) }),
        t('syncBaseCleanConfirmDetail'),
        t('syncBaseCleanDelete'),
    );
    if (!ok) { return { pruned: pruned.length, deleted: 0 }; }
    let deleted = 0;
    let bytes = 0;
    for (const i of targets) {
        if (deleteSyncBase(root, i.base.key)) {
            deleted++;
            bytes += i.base.sizeBytes;
        }
    }
    deps.showInformationMessage(fill(t('syncBaseCleanDone'), { count: deleted, size: formatBytes(bytes) }));
    return { pruned: pruned.length, deleted };
}

/**
 * 「S3 の同期のゴミ箱を空にする」の場所: outline.note に保存したパス。保存していなければ（Tools タブの Sync は入力欄のパスで動き、
 * 保存は別のボタン）、その note の基準のうち最後に同期した場所。どちらも無ければ null
 */
export function resolveSyncTrashBucketPath(notePath: string, savedPath: string | null, root: string = defaultSyncBaseRoot()): string | null {
    if (savedPath) { return savedPath; }
    const note = path.resolve(notePath);
    const last = listSyncBases(root).find((b) => b.note === note && b.bucket);
    if (!last) { return null; }
    return last.prefix ? `${last.bucket}/${last.prefix.replace(/\/+$/, '')}` : last.bucket;
}

export interface EmptySyncTrashDeps {
    /** 開いている note（無ければ知らせて止める） */
    notePath: string | null;
    /** note の S3 の設定と AWS の認証（outline.note の s3BucketPath が空なら null — 知らせて止める） */
    config: S3SyncConfig | null;
    /** 偽の S3（unit）。無ければ設定から作る */
    s3?: S3SyncDeps['s3'];
    t: Translate;
    /** 消す前の確かめ（modal）。消すなら true */
    confirm: (message: string, detail: string, button: string) => Promise<boolean>;
    showInformationMessage: (message: string) => void;
}

/**
 * 開いている note の S3 の同期のゴミ箱（`<prefix>.fractal-trash/`）を、数と大きさを見せて確かめてから空にする。
 * 消すのはゴミ箱の中だけ（note の S3 のファイル・ほかの note のゴミ箱は触らない）
 */
export async function runEmptySyncTrash(deps: EmptySyncTrashDeps): Promise<number> {
    const { t } = deps;
    if (!deps.notePath) { deps.showInformationMessage(t('s3TrashNoNote')); return 0; }
    if (!deps.config) { deps.showInformationMessage(t('s3TrashNoBucket')); return 0; }
    const info = await s3SyncTrashInfo(deps.config, { s3: deps.s3 });
    if (info.count === 0) { deps.showInformationMessage(fill(t('s3TrashEmpty'), { uri: info.uri })); return 0; }
    const ok = await deps.confirm(
        fill(t('s3TrashConfirm'), { count: info.count, size: formatBytes(info.bytes), uri: info.uri }),
        t('s3TrashConfirmDetail'),
        t('s3TrashDelete'),
    );
    if (!ok) { return 0; }
    const deleted = await s3EmptySyncTrash(deps.config, { s3: deps.s3 });
    deps.showInformationMessage(fill(t('s3TrashDone'), { count: deleted, size: formatBytes(info.bytes) }));
    return deleted;
}
