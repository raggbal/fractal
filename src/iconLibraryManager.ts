/**
 * iconLibraryManager.ts — アイコン集の画面の中身（host 側 — spec 20261216-0347-icon-library-manager D6 / D3 / D5）。vscode に触らない
 * （VS Code・デスクトップ版の画面の口は iconLibraryPanel.ts。試験は偽の口でこの class を動かし、本物の HTML（iconLibraryManagerHtml.ts）とつなぐ）。
 *
 * 画面 → host: iconLibrariesReady / iconLibrariesClose（閉じる — host が画面を閉じる）/ iconLibrariesAddFolder / iconLibrariesRename { id, name } / iconLibrariesRemove { id } /
 *   iconLibrariesMove { id, delta } / iconLibrariesImportZip / iconLibrariesVendor { vendor, action: page | terms | import | accept | decline }
 * host → 画面: iconLibrariesState（IconLibraryManagerState）・iconLibrariesProgress（取り込みの進み具合）
 *
 * D8（利用規約）: 「ダウンロードして取り込む」で、その会社の利用規約にまだ同意していなければ落とさずに state.confirmTerms でその会社を聞く（画面は
 * 規約のページを開くボタン・「利用規約に同意して取り込む」・「やめる」を出す）。同意（accept — host が聞いた会社だけ受ける）を置き場に会社ごとに覚えて
 * から取り込む（acceptIconVendorTerms → importVendorIcons）。やめたら（decline）何も落とさない。次からは聞かない。zip から取り込むは聞かない
 *
 * - 置き場を読む・書くのは正典 icon-library-store だけ（足す・名前・外す・並べ替え）。集の様子（見つからない・アイコンの数）は画面のアイコンの一覧と
 *   同じ正典 listCanvasIconLibraries。取り込みは正典 icon-import（各社・zip）
 * - 各社のページ・利用規約は host がこのファイルの外から URL を受け取らずに開く（vendor の id → icon-vendors の URL・画面の言語 — D5。
 *   L-20261202-content-links-open-external）。取り込めなかった（見つからない・落とせない）ときはわけを出してページを開く（D3）
 * - 画面から来た値は形を確かめる（文字の長さ・id の形）。名前・パスは textContent で出す（HTML は iconLibraryManagerHtml.ts）
 */
import * as os from 'os';
import * as path from 'path';
import { t, getLocale, type Messages } from './i18n/messages';
import { listCanvasIconLibraries, type CanvasIconLibrary } from './shared/canvas-icon-libraries';
import {
    acceptIconVendorTerms, addIconLibrary, iconVendorTermsAcceptance, loadIconLibraries, moveIconLibrary, readIconLibraryStore, removeIconLibrary, renameIconLibrary,
    sourceOf, iconLibraryDisplayName, ICON_LIBRARY_STORE_MAX_LIBRARIES, type IconLibraryStoreFailure, type IconLibraryStoreOptions, type IconLibraryStoreRead,
} from './shared/icon-library-store';
import { importIconZipFile, importVendorIcons, type IconFetch, type IconImportProgress, type IconImportResult } from './shared/icon-import';
import { ICON_VENDORS, ICON_VENDOR_IDS, iconVendorPageUrl, iconVendorTermsUrl, isIconVendorId, type IconVendorId } from './shared/icon-vendors';

export const ICON_LIBRARIES_VIEW_TYPE = 'fractal.iconLibraries';

/** 画面の口（VS Code・デスクトップ版は iconLibraryPanel.ts — vscode の window / env。試験は偽のもの） */
export interface IconLibraryManagerHost {
    /** 置き場の口（legacy = 今の設定 fractal.canvas.iconLibraries の値 — 置き場が無いときに 1 回だけ移す。試験は home を一時のフォルダに） */
    storeOptions(): IconLibraryStoreOptions;
    pickFolder(title: string, button: string): Promise<string | undefined>;
    pickZip(title: string): Promise<string | undefined>;
    /** 各社のページ・利用規約を開く（url は icon-vendors が作ったものだけ — 呼ぶ側でも確かめる） */
    openExternal(url: string): Promise<void>;
    post(msg: unknown): void;
    /** 前の版のフォルダを OS のゴミ箱へ（無ければ残す） */
    trash?(absPath: string): Promise<void>;
    /** 取り込みの進み具合と取り消し（VS Code の通知 — 無ければ画面だけ） */
    withProgress?<T>(title: string, task: (report: (text: string) => void, signal: AbortSignal) => Promise<T>): Promise<T>;
    /** 試験: 偽のページと zip */
    fetch?: IconFetch;
    /** 画面を閉じた後に終わった取り込みの結果（VS Code の通知 — 無ければ出さない） */
    notify?(kind: 'ok' | 'info' | 'error', text: string): void;
    /** 画面の言語（既定 getLocale()） */
    lang?(): string;
    /** 画面の「閉じる」— 画面を閉じて、開く前の画面（キャンバス・Notes など）に戻す（VS Code はタブ・デスクトップ版は窓の中の画面を閉じる） */
    close?(): void;
}

/** 画面の文（host が t() で決めて渡す — {…} は画面が埋める） */
export type IconLibraryManagerTexts = Record<
    'title' | 'close' | 'intro' | 'mine' | 'empty' | 'nameAria' | 'moveUp' | 'moveDown' | 'remove' | 'addFolder' | 'importZip'
    | 'count' | 'statusMissing' | 'statusNotFolder' | 'statusUnreadable' | 'statusInvalid' | 'statusEmpty' | 'statusTruncated'
    | 'vendors' | 'vendorsHint' | 'openPage' | 'download' | 'terms' | 'importedAt' | 'notImported'
    | 'termsConfirm' | 'termsRead' | 'termsAccept' | 'termsDecline' | 'termsAcceptedAt'
    | 'busyPage' | 'busyDownload' | 'busyDownloadNoTotal' | 'busyExtract' | 'max',
    string>;

export interface IconLibraryManagerLibrary {
    id: string;
    name: string;
    path: string;
    /** ホームを ~ にしたパス（画面に出す） */
    displayPath: string;
    status: CanvasIconLibrary['status'];
    count: number;
    truncated: boolean;
    capped: boolean;
    source?: { vendor: string; version: string; importedAt: string };
}

export interface IconLibraryManagerVendor {
    id: IconVendorId;
    name: string;
    /** D5: 画面の言語のページ・利用規約（画面は host に開いてもらう — この URL は見せるだけ） */
    page: string;
    terms: string;
    imported?: { libraryId: string; version: string; importedAt: string };
    /** D8: 利用規約に同意した日（同意していなければ無い — 次の取り込みで聞く） */
    termsAcceptedAt?: string;
}

export interface IconLibraryManagerState {
    type: 'iconLibrariesState';
    lang: string;
    store: { file: string; displayFile: string; status: IconLibraryStoreRead['status']; readOnly: boolean; message: string };
    libraries: IconLibraryManagerLibrary[];
    vendors: IconLibraryManagerVendor[];
    /** 取り込んでいる会社（vendor の id）・zip */
    busy: { vendor?: IconVendorId; zip?: boolean };
    /** D8: 利用規約に同意して取り込むかを聞いている会社（画面はその行に規約のリンク・「利用規約に同意して取り込む」・「やめる」を出す） */
    confirmTerms?: IconVendorId;
    /** 最後にしたことの知らせ（textContent で出す） */
    notice?: { kind: 'ok' | 'info' | 'error'; text: string };
    max: number;
}

/** 文の {k} を埋める */
function fill(s: string, vars: Record<string, string | number>): string {
    return s.replace(/\{([a-z]+)\}/gi, (m, k: string) => (Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : m));
}

function tx(key: keyof Messages, vars: Record<string, string | number> = {}): string {
    return fill(t(key), vars);
}

export function iconLibraryManagerTexts(): IconLibraryManagerTexts {
    return {
        title: t('iconLibrariesTitle'), close: t('iconLibrariesClose'), intro: t('iconLibrariesIntro'), mine: t('iconLibrariesMine'), empty: t('iconLibrariesEmpty'),
        nameAria: t('iconLibrariesNameAria'),
        moveUp: t('iconLibrariesMoveUp'), moveDown: t('iconLibrariesMoveDown'), remove: t('iconLibrariesRemove'),
        addFolder: t('iconLibrariesAddFolder'), importZip: t('iconLibrariesImportZip'), count: t('iconLibrariesCount'),
        statusMissing: t('iconLibrariesStatusMissing'), statusNotFolder: t('iconLibrariesStatusNotFolder'), statusUnreadable: t('iconLibrariesStatusUnreadable'),
        statusInvalid: t('iconLibrariesStatusInvalid'), statusEmpty: t('iconLibrariesStatusEmpty'), statusTruncated: t('iconLibrariesStatusTruncated'),
        vendors: t('iconLibrariesVendors'), vendorsHint: t('iconLibrariesVendorsHint'), openPage: t('iconLibrariesOpenPage'),
        download: t('iconLibrariesDownload'), terms: t('iconLibrariesTerms'), importedAt: t('iconLibrariesImportedAt'), notImported: t('iconLibrariesNotImported'),
        termsConfirm: t('iconLibrariesTermsConfirm'), termsRead: t('iconLibrariesTermsRead'), termsAccept: t('iconLibrariesTermsAccept'),
        termsDecline: t('iconLibrariesTermsDecline'), termsAcceptedAt: t('iconLibrariesTermsAcceptedAt'),
        busyPage: t('iconLibrariesBusyPage'), busyDownload: t('iconLibrariesBusyDownload'), busyDownloadNoTotal: t('iconLibrariesBusyDownloadNoTotal'),
        busyExtract: t('iconLibrariesBusyExtract'), max: t('iconLibrariesMax'),
    };
}

/** ホームの下のパスを ~ で（画面に出すだけ） */
export function tildePath(p: string, home: string = os.homedir()): string {
    const rel = path.relative(home, p);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) { return '~' + path.sep + rel; }
    return p;
}

function dateOf(iso: string): string {
    const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(iso || ''));
    return m ? m[1] : '';
}

/** 置き場が壊れている・読めない・書けないときの文（画面の上に出す） */
function storeMessage(r: IconLibraryStoreRead, home: string): string {
    const file = tildePath(r.file, home);
    if (r.status === 'invalid' || r.status === 'unreadable') {
        const why = r.problem === 'not-json' ? t('iconLibrariesStoreWhyJson')
            : r.problem === 'too-large' ? t('iconLibrariesStoreWhyLarge')
                : r.problem === 'read-failed' || r.problem === 'not-a-file' ? t('iconLibrariesStoreWhyRead') : t('iconLibrariesStoreWhyShape');
        return tx('iconLibrariesStoreBroken', { why, file });
    }
    if (r.readOnly) { return tx('iconLibrariesStoreReadOnly', { file }); }
    if (r.migrateError) { return tx('iconLibrariesFailWrite', { detail: r.migrateError }); }
    if (r.migrated) { return tx('iconLibrariesMigrated', { count: r.migrated }); }
    return '';
}

/** 置き場を変えられなかったわけの文 */
function storeFailureText(f: IconLibraryStoreFailure, home: string): string {
    switch (f.error) {
        case 'duplicate': return tx('iconLibrariesDuplicate', { name: f.existing ? iconLibraryDisplayName(f.existing) : '' });
        case 'duplicate-name': return tx('iconLibrariesDuplicateName', { name: f.existing ? iconLibraryDisplayName(f.existing) : '' });
        case 'too-many': return tx('iconLibrariesTooMany', { max: ICON_LIBRARY_STORE_MAX_LIBRARIES });
        case 'missing': return tx('iconLibrariesBadFolder', { why: t('iconLibrariesStatusMissing') });
        case 'not-folder': return tx('iconLibrariesBadFolder', { why: t('iconLibrariesStatusNotFolder') });
        case 'not-absolute': return tx('iconLibrariesBadFolder', { why: t('iconLibrariesStatusInvalid') });
        case 'store-invalid': case 'store-unreadable': return storeMessage(readIconLibraryStore(home), home) || tx('iconLibrariesFailStore', { detail: f.detail || f.error });
        case 'store-read-only': return tx('iconLibrariesStoreReadOnly', { file: tildePath(readIconLibraryStore(home).file, home) });
        case 'write-failed': return tx('iconLibrariesFailWrite', { detail: f.detail || '' });
        default: return tx('iconLibrariesFailStore', { detail: f.detail || f.error });
    }
}

/** 取り込みの結果の文（D3 — わけ・最新です） */
export function importResultText(r: IconImportResult): string {
    const vendorName = (id?: string) => (id && isIconVendorId(id) ? ICON_VENDORS[id].name : '');
    if (r.ok) {
        const name = iconLibraryDisplayName(r.library);
        const version = r.vendor === 'zip' ? r.version.slice(0, 8) : r.version;
        if (r.status === 'up-to-date') { return tx('iconLibrariesUpToDate', { name, version }); }
        const main = tx(r.status === 'updated' ? 'iconLibrariesUpdatedOk' : 'iconLibrariesImportedOk', { name, version, count: r.files || 0 });
        const skipped = r.skipped ? (r.skipped['unsafe-name'] || 0) + (r.skipped.link || 0) + (r.skipped['too-large'] || 0) : 0;
        return skipped ? `${main} ${tx('iconLibrariesSkipped', { count: skipped })}` : main;
    }
    const vendor = vendorName(r.vendor);
    const detail = r.detail || '';
    switch (r.reason) {
        case 'terms-not-accepted': return tx('iconLibrariesFailTermsNotAccepted', { vendor });
        case 'not-found': return tx('iconLibrariesFailNotFound', { vendor });
        case 'fetch-failed': return tx('iconLibrariesFailFetch', { vendor, detail });
        case 'http-error': return tx('iconLibrariesFailHttp', { vendor, detail });
        case 'timeout': return tx('iconLibrariesFailTimeout', { vendor });
        case 'not-https': case 'redirect-outside': return tx('iconLibrariesFailRedirect', { detail });
        case 'too-large': return t('iconLibrariesFailTooLarge');
        case 'not-zip': case 'corrupt': case 'unsupported': return tx('iconLibrariesFailBadZip', { detail });
        case 'too-many': return t('iconLibrariesFailTooManyFiles');
        case 'too-big-total': return t('iconLibrariesFailTooBig');
        case 'no-icons': return t('iconLibrariesFailNoIcons');
        case 'write-failed': return tx('iconLibrariesFailWrite', { detail });
        case 'too-many-libraries': return tx('iconLibrariesTooMany', { max: ICON_LIBRARY_STORE_MAX_LIBRARIES });
        case 'busy': return t('iconLibrariesFailBusy');
        case 'cancelled': return t('iconLibrariesFailCancelled');
        case 'zip-missing': case 'zip-not-file': return t('iconLibrariesFailZipMissing');
        default: return tx('iconLibrariesFailStore', { detail: detail || r.reason });
    }
}

/** 落とせなかった・見つからなかったとき（D3 — わけを出してページを開く）。置き場・zip の中身のわけ・取り消し・同時の 2 本目では開かない */
function opensPageOnFailure(r: IconImportResult): boolean {
    return !r.ok && ['not-found', 'fetch-failed', 'http-error', 'timeout', 'not-https', 'redirect-outside', 'too-large', 'not-zip', 'corrupt', 'unsupported'].includes(r.reason);
}

const MAX_ID = 64;
const MAX_NAME_INPUT = 1000;

export class IconLibraryManager {
    private busy: { vendor?: IconVendorId; zip?: boolean } = {};
    private notice: IconLibraryManagerState['notice'];
    private disposed = false;
    /** D8: 利用規約に同意して取り込むかを聞いている会社（同意 — accept — はこの会社のときだけ受ける） */
    private confirmTerms?: IconVendorId;

    constructor(private readonly host: IconLibraryManagerHost) {}

    private lang(): string {
        return this.host.lang ? this.host.lang() : getLocale();
    }

    private opts(): IconLibraryStoreOptions {
        return this.host.storeOptions();
    }

    private home(): string {
        return this.opts().home || os.homedir();
    }

    dispose(): void {
        this.disposed = true;
    }

    /** 画面に出す今の様子（置き場・集の様子 — 画面のアイコンの一覧と同じ正典・各社の行） */
    async state(): Promise<IconLibraryManagerState> {
        const home = this.home();
        const store = loadIconLibraries(this.opts());
        let listed: CanvasIconLibrary[] = [];
        try { listed = (await listCanvasIconLibraries(store.libraries, { homeDir: home })).libraries; } catch { listed = []; }
        const libraries: IconLibraryManagerLibrary[] = store.libraries.map((e) => {
            const l = listed.find((x) => x.id === e.id);
            const s = sourceOf(e);
            return {
                id: e.id, name: iconLibraryDisplayName(e), path: e.path, displayPath: tildePath(e.path, home),
                status: l ? l.status : 'invalid', count: l ? l.count : 0, truncated: !!(l && l.truncated), capped: !!(l && l.capped),
                ...(s ? { source: { vendor: s.vendor, version: String(s.version || ''), importedAt: dateOf(String(s.importedAt || '')) } } : {}),
            };
        });
        const lang = this.lang();
        const vendors: IconLibraryManagerVendor[] = ICON_VENDOR_IDS.map((id) => {
            const lib = store.libraries.find((e) => { const s = sourceOf(e); return !!s && s.vendor === id; });
            const s = lib ? sourceOf(lib) : null;
            const accepted = iconVendorTermsAcceptance(store, id);
            return {
                id, name: ICON_VENDORS[id].name, page: iconVendorPageUrl(id, lang), terms: iconVendorTermsUrl(id, lang),
                ...(lib && s ? { imported: { libraryId: lib.id, version: String(s.version || ''), importedAt: dateOf(String(s.importedAt || '')) } } : {}),
                ...(accepted ? { termsAcceptedAt: dateOf(accepted.acceptedAt) } : {}),
            };
        });
        return {
            type: 'iconLibrariesState', lang,
            store: { file: store.file, displayFile: tildePath(store.file, home), status: store.status, readOnly: store.readOnly, message: storeMessage(store, home) },
            libraries, vendors, busy: { ...this.busy }, ...(this.confirmTerms ? { confirmTerms: this.confirmTerms } : {}),
            ...(this.notice ? { notice: this.notice } : {}), max: ICON_LIBRARY_STORE_MAX_LIBRARIES,
        };
    }

    /** 今の様子を画面へ（閉じた後は送らない） */
    async post(): Promise<void> {
        if (this.disposed) { return; }
        let s: IconLibraryManagerState;
        try { s = await this.state(); } catch (e) { console.warn('[Fractal] could not read the icon libraries:', e); return; }
        if (!this.disposed) { this.host.post(s); }
    }

    private say(kind: 'ok' | 'info' | 'error', text: string): void {
        this.notice = text ? { kind, text } : undefined;
    }

    /** 取り込みの結果（画面を閉じていれば host の通知へ） */
    private sayResult(kind: 'ok' | 'info' | 'error', text: string): void {
        this.say(kind, text);
        if (this.disposed && this.host.notify) { this.host.notify(kind, text); }
    }

    private failed(f: IconLibraryStoreFailure): void {
        this.say('error', storeFailureText(f, this.home()));
    }

    /** 画面からの message（形を確かめてから） */
    async receive(raw: unknown): Promise<void> {
        const m = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
        const id = typeof m.id === 'string' && m.id.length <= MAX_ID ? m.id : '';
        switch (m.type) {
            case 'iconLibrariesReady':
                break;
            case 'iconLibrariesClose':
                // 閉じる（取り込みの途中なら、結果は host の通知へ — sayResult）
                if (this.host.close) { this.host.close(); }
                return;
            case 'iconLibrariesAddFolder': {
                const picked = await this.host.pickFolder(t('iconLibrariesPickFolderTitle'), t('iconLibrariesPickFolder'));
                if (!picked) { return; }
                const r = addIconLibrary(picked, this.opts());
                if (r.ok) { this.say('ok', tx('iconLibrariesAdded', { name: iconLibraryDisplayName(r.entry) })); } else { this.failed(r); }
                break;
            }
            case 'iconLibrariesRename': {
                if (!id || typeof m.name !== 'string' || m.name.length > MAX_NAME_INPUT) { return; }
                const r = renameIconLibrary(id, m.name, this.opts());
                if (r.ok) { this.say('ok', ''); } else { this.failed(r); }
                break;
            }
            case 'iconLibrariesRemove': {
                if (!id) { return; }
                const r = removeIconLibrary(id, this.opts());
                if (r.ok) { this.say('ok', tx('iconLibrariesRemoved', { name: iconLibraryDisplayName(r.entry) })); } else { this.failed(r); }
                break;
            }
            case 'iconLibrariesMove': {
                if (!id || (m.delta !== -1 && m.delta !== 1)) { return; }
                const r = moveIconLibrary(id, m.delta, this.opts());
                if (r.ok) { this.say('ok', ''); } else { this.failed(r); }
                break;
            }
            case 'iconLibrariesImportZip': {
                if (this.busy.zip) { return; }
                const file = await this.host.pickZip(t('iconLibrariesPickZipTitle'));
                if (!file) { return; }
                this.busy.zip = true;
                await this.post();
                try {
                    const r = await this.runImport(path.basename(file), (deps) => importIconZipFile(file, deps));
                    this.sayResult(r.ok ? (r.status === 'up-to-date' ? 'info' : 'ok') : 'error', importResultText(r));
                } finally {
                    this.busy.zip = false;
                }
                break;
            }
            case 'iconLibrariesVendor': {
                const vendor = m.vendor;
                if (!isIconVendorId(vendor)) { return; }
                if (m.action === 'page' || m.action === 'terms') {
                    await this.openVendor(vendor, m.action);
                    return;
                }
                if (m.action === 'decline') {
                    // D8: 同意しない — 何も落とさない
                    if (this.confirmTerms !== vendor) { return; }
                    this.confirmTerms = undefined;
                    this.say('info', tx('iconLibrariesTermsDeclined', { vendor: ICON_VENDORS[vendor].name }));
                    break;
                }
                if ((m.action !== 'import' && m.action !== 'accept') || this.busy.vendor) { return; }
                if (m.action === 'accept') {
                    // D8: 同意は、画面で聞いた会社のときだけ受けて置き場に覚える（聞いていない会社の accept は受けない）
                    if (this.confirmTerms !== vendor) { return; }
                    this.confirmTerms = undefined;
                    const a = acceptIconVendorTerms(vendor, iconVendorTermsUrl(vendor, this.lang()), this.opts());
                    if (!a.ok) { this.failed(a); break; }
                } else if (!iconVendorTermsAcceptance(loadIconLibraries(this.opts()), vendor)) {
                    // D8: まだ同意していない — 落とさずに、この会社の利用規約に同意して取り込むかを聞く
                    this.confirmTerms = vendor;
                    this.say('info', '');
                    break;
                }
                if (this.confirmTerms === vendor) { this.confirmTerms = undefined; }
                this.busy.vendor = vendor;
                await this.post();
                try {
                    const r = await this.runImport(ICON_VENDORS[vendor].name, (deps) => importVendorIcons(vendor, deps));
                    let text = importResultText(r);
                    if (opensPageOnFailure(r)) {
                        await this.openVendor(vendor, 'page');
                        text = `${text} ${tx('iconLibrariesPageOpened', { vendor: ICON_VENDORS[vendor].name })}`;
                    }
                    this.sayResult(r.ok ? (r.status === 'up-to-date' ? 'info' : 'ok') : 'error', text);
                } finally {
                    this.busy.vendor = undefined;
                }
                break;
            }
            default:
                return;
        }
        await this.post();
    }

    /** D5: 各社のページ・利用規約（画面の言語）を開く — URL は icon-vendors が作ったものだけ */
    private async openVendor(vendor: IconVendorId, what: 'page' | 'terms'): Promise<void> {
        const url = what === 'terms' ? iconVendorTermsUrl(vendor, this.lang()) : iconVendorPageUrl(vendor, this.lang());
        try { await this.host.openExternal(url); } catch (e) { console.warn('[Fractal] could not open the page:', e); }
    }

    /** 取り込みを 1 本（進み具合は画面と、あれば host の通知へ・取り消しは通知から） */
    private async runImport(label: string, run: (deps: Parameters<typeof importVendorIcons>[1]) => Promise<IconImportResult>): Promise<IconImportResult> {
        const base = { ...this.opts(), lang: this.lang(), trash: this.host.trash, fetch: this.host.fetch };
        const progressText = (p: IconImportProgress): string => {
            if (p.phase === 'page') { return t('iconLibrariesBusyPage'); }
            if (p.phase === 'download') {
                const mb = (n: number) => (n / 1024 / 1024).toFixed(1);
                return p.total ? tx('iconLibrariesBusyDownload', { received: mb(p.received), total: mb(p.total) }) : tx('iconLibrariesBusyDownloadNoTotal', { received: mb(p.received) });
            }
            return tx('iconLibrariesBusyExtract', { done: p.done, total: p.total });
        };
        let last = 0;
        const send = (p: IconImportProgress, report?: (text: string) => void) => {
            const now = Date.now();
            if (now - last < 150 && p.phase !== 'page') { return; }
            last = now;
            const text = progressText(p);
            if (report) { report(text); }
            if (!this.disposed) { this.host.post({ type: 'iconLibrariesProgress', text }); }
        };
        if (this.host.withProgress) {
            return this.host.withProgress(tx('iconLibrariesProgressTitle', { vendor: label }), (report, signal) =>
                run({ ...base, signal, onProgress: (p) => send(p, report) }));
        }
        return run({ ...base, onProgress: (p) => send(p) });
    }
}
