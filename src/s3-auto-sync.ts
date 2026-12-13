/**
 * s3-auto-sync.ts — S3 の自動同期の数え方（入口）。spec 20261211-1506-s3-auto-sync / ADR-0019
 *
 * 数え方（最後の変更から N 秒・同時に 1 つ・知らせ・状態）は同期先（S3・Google Drive）に共通の sync-auto.ts（spec 20261214-0000-gdrive-sync
 * D5 / ADR-0020 — 前はここにあった）。今までの import（unit）が前の名前（S3AutoSyncScheduler・S3_AUTO_SYNC_*）で同じものを使えるように
 * 出す。S3AutoSyncScheduler は共通の AutoSyncScheduler に、host が文の鍵（texts）を渡さなければ S3 の文（S3_SYNC_TEXTS）を渡すだけのもの
 * （S3 の文は S3 の決まり — 共通の仕組みは持たない）。
 */
import { AutoSyncScheduler, clampAutoSyncDelay, type AutoSyncHost, type AutoSyncSettings } from './sync-auto';
import { S3_SYNC_TEXTS } from './notes-s3-sync';

/** 設定 fractal.s3AutoSync / fractal.s3AutoSyncDelay（get は 'fractal.' の下のキーで読む — S3 の設定。前は共通の数え方の中） */
export function readAutoSyncSettings(get: (key: string) => unknown): AutoSyncSettings {
    return { enabled: get('s3AutoSync') === true, delaySeconds: clampAutoSyncDelay(get('s3AutoSyncDelay')) };
}

/** S3 の自動同期の host（文の鍵 texts は無ければ S3 の文） */
export type S3AutoSyncHost = Omit<AutoSyncHost, 'texts'> & Partial<Pick<AutoSyncHost, 'texts'>>;

/** host の texts が無ければ S3 の文を足す（host はそのまま使う — 中のものは prototype でたどる） */
function withS3Texts(host: S3AutoSyncHost): AutoSyncHost {
    if (host.texts) { return host as AutoSyncHost; }
    const h = Object.create(host) as AutoSyncHost;
    h.texts = () => S3_SYNC_TEXTS;
    return h;
}

/** S3 の自動同期の数え方（共通の AutoSyncScheduler — 文の鍵の既定が S3 の文） */
export class S3AutoSyncScheduler extends AutoSyncScheduler {
    constructor(host: S3AutoSyncHost) {
        super(withS3Texts(host));
    }
}

export {
    AUTO_SYNC_DEFAULT_DELAY_SECONDS as S3_AUTO_SYNC_DEFAULT_DELAY_SECONDS,
    AUTO_SYNC_MIN_DELAY_SECONDS as S3_AUTO_SYNC_MIN_DELAY_SECONDS,
    AUTO_SYNC_MAX_DELAY_SECONDS as S3_AUTO_SYNC_MAX_DELAY_SECONDS,
    type AutoSyncSettings,
    clampAutoSyncDelay,
    type AutoSyncClock,
    type AutoSyncWatchHandle,
    type AutoSyncWatch,
    type AutoSyncRunKind,
    type AutoSyncRunContext,
    type HeldDeletes,
    type AutoSyncOutcome,
    type AutoSyncStatus,
    type AutoSyncNotice,
    type AutoSyncHost,
    isAutoSyncIgnoredPath,
    autoSyncPathKey,
    dirtyDocumentRelPaths,
    fileSignature,
    createFsWatch,
} from './sync-auto';
