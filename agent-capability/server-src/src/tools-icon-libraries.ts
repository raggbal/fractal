/**
 * tools-icon-libraries.ts — AI（MCP）からアイコン集を見る・足す・名前・外す・並べ替え・取り込む（spec 20261216-0347-icon-library-manager D7 / ADR-0022）
 *
 * 画面（アイコン集の画面 — src/iconLibraryManager.ts）と同じ正典だけを通る（ADR-0012 — 写しを持たない）:
 * - 置き場 ~/.fractal/icon-libraries.json の読み書きは src/shared/icon-library-store（無ければ前の設定 fractal.canvas.iconLibraries から 1 回だけ
 *   移す — D2。移す元の settings.json の読み方 — VS Code の仲間・profile・Remote の Machine・デスクトップ版・誤りのある JSONC — は、前に
 *   fractal_diagram が設定を読んでいた icon-settings.ts から正典 src/shared/icon-library-legacy-settings に移した。拡張機能・デスクトップ版も同じ読み方）
 * - 集の様子（見つからない・アイコンの数）はキャンバスのアイコンの一覧と同じ listCanvasIconLibraries
 * - 各社から取り込む・zip から取り込むは src/shared/icon-import（決まったホストだけ・リダイレクトも・100MB まで・SVG / PNG だけ・2MB まで）。
 *   前の版のフォルダは OS のゴミ箱へ（trash.ts — 使えなければ残す）
 *
 * op: libraries（見る）/ add-library（path・name?）/ rename-library（library・name）/ remove-library（library — 一覧から外すだけ・フォルダは残す）/
 *   reorder-libraries（order）/ import-library（vendor: aws | azure | google-cloud か zip: zip の絶対パス）。library は id・名前・フォルダのパスのどれか。
 * fractal_diagram（キャンバスに図を描く）の icons・place-icon・node.icon も同じ置き場を読む（正典 loadCanvasIconLibraries — 置き場の様子・集が無い
 * わけ・移す元の様子の返し方も、ここの iconStoreOut / iconLibrariesReason / legacySettingsOut を使う）。
 */
import * as path from 'node:path';
import { listCanvasIconLibraries, loadCanvasIconLibraries } from '../../../src/shared/canvas-icon-libraries';
import {
    addIconLibrary, removeIconLibrary, renameIconLibrary, reorderIconLibraries, sourceOf, iconLibraryDisplayName, expandHome, iconVendorTermsAcceptance,
    ICON_LIBRARY_STORE_MAX_LIBRARIES, type IconLibraryEntry, type IconLibraryStoreFailure, type IconLibraryStoreOptions, type IconLibraryStoreRead,
} from '../../../src/shared/icon-library-store';
import { importIconZipFile, importVendorIcons, type IconImportResult } from '../../../src/shared/icon-import';
import { ICON_VENDORS, ICON_VENDOR_IDS, iconVendorPageUrl, iconVendorTermsUrl, isIconVendorId } from '../../../src/shared/icon-vendors';
import { ToolError, assertNotSecretPath, serialized } from './guard';
import type { ErrorCode } from './guard';
import { moveToOsTrash, trashBackend } from './trash';

type Json = Record<string, unknown>;

export type IconLibraryOp = 'libraries' | 'add-library' | 'rename-library' | 'remove-library' | 'reorder-libraries' | 'import-library';
export const ICON_LIBRARY_OPS: IconLibraryOp[] = ['libraries', 'add-library', 'rename-library', 'remove-library', 'reorder-libraries', 'import-library'];

export interface IconLibraryArgs {
    op: IconLibraryOp;
    /** add-library: フォルダ（絶対パスか ~/…） */
    path?: string;
    name?: string;
    /** rename / remove: 集（id・名前・フォルダのパス） */
    library?: string;
    /** reorder: 集の並び（id・名前・パス — 渡した集をその順で先頭に） */
    order?: string[];
    /** import: 各社 */
    vendor?: string;
    /** import: 手元の zip（絶対パス） */
    zip?: string;
    /** ページの URL の言語（en / ja / es / fr / ko / zh-cn / zh-tw — 既定 en） */
    lang?: string;
}

/** MCP の置き場の口（ホームは今の HOME・移す元は VS Code の仲間・デスクトップ版の settings.json — 試験は HOME を一時のフォルダに） */
function storeOpts(): IconLibraryStoreOptions {
    return {};
}

const STATUS_REASON: Record<string, string> = {
    missing: 'フォルダがありません', 'not-folder': 'フォルダではありません', unreadable: '読めません（権限・応答しない）', invalid: '絶対パスではありません',
};

/** 置き場の様子（返す JSON の store — fractal_icon_libraries・fractal_diagram の icons が同じ形で返す） */
export function iconStoreOut(store: IconLibraryStoreRead): Json {
    return {
        file: store.file, status: store.status, readOnly: store.readOnly,
        ...(store.problem ? { problem: store.problem } : {}), ...(store.detail ? { detail: store.detail } : {}),
        ...(store.migrated ? { migrated: store.migrated } : {}), ...(store.migrateError ? { migrateError: store.migrateError } : {}),
    };
}

/**
 * D2: 置き場が無くて前の設定から移そうとしたときの、settings.json ごとの様子（見つかったものだけ — 読めない・誤りのある JSONC の行と列。中身は
 * 入れない — 設定には鍵・パスワードがある）。移そうとしなかったとき（置き場がある）は何も足さない
 */
export function legacySettingsOut(store: IconLibraryStoreRead): Json {
    return store.legacySources ? { settings: store.legacySources.filter((s) => s.status !== 'missing') } : {};
}

/** 使えるアイコン集が 1 つも無いわけ（AI がユーザーに伝える文 — fractal_diagram の icons・place-icon・node.icon も） */
export function iconLibrariesReason(store: IconLibraryStoreRead): string {
    if (store.status === 'invalid') {
        return `アイコン集の置き場 ${store.file} が壊れているので読みません（${store.problem || 'invalid'}）。直すか消すまでアイコン集は使えません — ユーザーにアイコン集の画面（キャンバスの 図形 › アイコン の「管理…」）で確かめてもらう`;
    }
    if (store.status === 'unreadable') { return `アイコン集の置き場 ${store.file} を読めません（${store.detail || store.problem || 'unreadable'}）`; }
    const add = 'fractal_icon_libraries の add-library（SVG / PNG のアイコンのフォルダ）か import-library（vendor: aws | azure | google-cloud）で足すか、ユーザーにキャンバスの 図形 › アイコン の「アイコン集を足す…」で足してもらってください';
    if (store.status === 'ok') { return `アイコン集がありません（置き場 ${store.file} は空です）。${add}`; }
    const found = (store.legacySources || []).filter((s) => s.status !== 'missing');
    const bad = found.filter((s) => s.status === 'invalid' || s.status === 'unreadable' || s.status === 'wrong-type');
    const legacy = bad.length && !found.some((s) => s.status === 'ok')
        ? `前の設定 fractal.canvas.iconLibraries の settings.json が読めません: ${bad.map((s) => `${s.path}（${s.status}${s.error ? ' — ' + s.error : ''}）`).join(' / ')}`
        : '前の設定 fractal.canvas.iconLibraries にも（VS Code・Cursor・Kiro などの settings.json・profile ごとの設定・Remote の Machine の設定・デスクトップ版の settings.json）アイコン集のフォルダはありません';
    return `アイコン集がまだありません（${legacy}）。${add}`;
}

/** 置き場の様子と集の一覧（画面と同じ並び・同じ名前・キャンバスのアイコンの一覧と同じ集の様子） */
async function listOut(lang: string): Promise<Json> {
    const { libraries, store } = loadCanvasIconLibraries(storeOpts());
    const listed = (await listCanvasIconLibraries(libraries)).libraries;
    const libs = libraries.map((e) => {
        const l = listed.find((x) => x.id === e.id);
        const s = sourceOf(e);
        const status = l ? l.status : 'invalid';
        return {
            id: e.id, name: iconLibraryDisplayName(e), path: e.path, status, count: l ? l.count : 0,
            ...(status !== 'ok' ? { reason: STATUS_REASON[status] || status } : {}),
            ...(l && l.truncated ? { truncated: true } : {}), ...(l && l.capped ? { capped: true } : {}),
            ...(s ? { source: { vendor: s.vendor, version: s.version, url: s.url, importedAt: s.importedAt } } : {}),
            // 置いたアイコンの icon.library（フォルダの名前 — 名前を変えても前に置いたアイコンとの対応は崩れない: D7）
            iconLibrary: path.basename(e.path),
        };
    });
    const vendors = ICON_VENDOR_IDS.map((id) => {
        const lib = libraries.find((e) => { const s = sourceOf(e); return !!s && s.vendor === id; });
        const s = lib ? sourceOf(lib) : null;
        // D8: ユーザーが画面でその会社の利用規約に同意したか（していなければ import-library の vendor は断る — AI は同意を書かない）
        const accepted = iconVendorTermsAcceptance(store, id);
        return {
            vendor: id, name: ICON_VENDORS[id].name, page: iconVendorPageUrl(id, lang), terms: iconVendorTermsUrl(id, lang),
            termsAccepted: !!accepted, ...(accepted ? { termsAcceptedAt: accepted.acceptedAt } : {}),
            ...(lib && s ? { imported: { library: lib.id, version: s.version, importedAt: s.importedAt } } : {}),
        };
    });
    return {
        store: iconStoreOut(store),
        ...legacySettingsOut(store),
        libraries: libs,
        max: ICON_LIBRARY_STORE_MAX_LIBRARIES,
        vendors,
    };
}

/** 置き場を変えられなかったわけ → ToolError */
function storeError(f: IconLibraryStoreFailure, what: string): ToolError {
    const ex = f.existing ? { existing: { id: f.existing.id, name: iconLibraryDisplayName(f.existing), path: f.existing.path } } : {};
    const map: Record<string, [ErrorCode, string]> = {
        'not-found': ['NOT_FOUND', `${what}: その集はありません（libraries の id・name・path を渡す）`],
        ambiguous: ['AMBIGUOUS', `${what}: 当たる集が 2 つ以上あります（id を渡す）`],
        'not-absolute': ['INVALID', `${what}: フォルダは絶対パスか ~/ で始まるパスで渡してください`],
        missing: ['NOT_FOUND', `${what}: フォルダがありません`],
        'not-folder': ['INVALID', `${what}: フォルダではありません`],
        duplicate: ['INVALID', `${what}: そのフォルダ（同じ集）はもう入っています`],
        'duplicate-name': ['INVALID', `${what}: その名前の集がもうあります（名前は重ねない）`],
        'too-many': ['INVALID', `${what}: 集は ${ICON_LIBRARY_STORE_MAX_LIBRARIES} 個までです`],
        'store-invalid': ['INVALID', `${what}: 置き場（~/.fractal/icon-libraries.json）が壊れているので変えません（直すか消すまで）`],
        'store-unreadable': ['FAILED', `${what}: 置き場（~/.fractal/icon-libraries.json）を読めないので変えません`],
        'store-read-only': ['READ_ONLY', `${what}: 置き場が読み取り専用か、新しい版の Fractal のものなので変えません`],
        'write-failed': ['FAILED', `${what}: 置き場を書けません`],
    };
    const [code, message] = map[f.error] || ['FAILED', `${what}: ${f.error}`];
    return new ToolError(code, f.detail ? `${message}（${f.detail}）` : message, {
        reason: f.error, ...ex,
        ...(f.candidates ? { candidates: f.candidates.map((e) => ({ id: e.id, name: iconLibraryDisplayName(e), path: e.path })) } : {}),
    });
}

function entryOut(e: IconLibraryEntry): Json {
    const s = sourceOf(e);
    return { id: e.id, name: iconLibraryDisplayName(e), path: e.path, iconLibrary: path.basename(e.path), ...(s ? { source: { vendor: s.vendor, version: s.version, url: s.url, importedAt: s.importedAt } } : {}) };
}

/** 取り込みの結果 → 返す JSON / ToolError（見つからない・落とせないときはページの URL — AI がユーザーに伝える） */
function importOut(r: IconImportResult): Json {
    if (r.ok) {
        return {
            status: r.status, vendor: r.vendor, version: r.version, library: entryOut(r.library),
            ...(r.files !== undefined ? { files: r.files } : {}), ...(r.skipped && Object.keys(r.skipped).length ? { skipped: r.skipped } : {}),
            ...(r.previousVersion ? { previousVersion: r.previousVersion } : {}),
        };
    }
    const why: Record<string, [ErrorCode, string]> = {
        'not-found': ['NOT_FOUND', 'ページにアイコンの zip が見つかりません（ページの形が変わったかもしれません）'],
        'fetch-failed': ['FAILED', 'ダウンロードできません'], 'http-error': ['FAILED', 'サーバーがエラーを返しました'],
        timeout: ['FAILED', '時間がかかりすぎました'], cancelled: ['FAILED', '止めました'],
        'not-https': ['INVALID', 'https でない行き先へ送られたので止めました'], 'redirect-outside': ['INVALID', '決まったホストの外へ送られたので止めました'],
        'too-large': ['INVALID', 'zip が 100MB を超えるので取り込みません'], 'not-zip': ['INVALID', 'zip ではありません'],
        corrupt: ['INVALID', 'zip が壊れています'], unsupported: ['INVALID', '開けない形の zip です'],
        'too-many': ['INVALID', 'zip のファイルが多すぎます'], 'too-big-total': ['INVALID', 'zip のアイコンの合計が大きすぎます'],
        'no-icons': ['INVALID', 'zip に SVG・PNG のアイコンがありません'], 'write-failed': ['FAILED', 'アイコンを保存できません'],
        'too-many-libraries': ['INVALID', `集は ${ICON_LIBRARY_STORE_MAX_LIBRARIES} 個までです`],
        'store-invalid': ['INVALID', '置き場が壊れているので変えません'], 'store-unreadable': ['FAILED', '置き場を読めません'],
        'store-read-only': ['READ_ONLY', '置き場が読み取り専用か、新しい版の Fractal のものです'], busy: ['FAILED', 'いま同じ取り込みをしています'],
        'zip-missing': ['NOT_FOUND', 'zip のファイルが見つかりません'], 'zip-not-file': ['INVALID', 'zip はファイルではありません'],
        // D8: 利用規約に同意していない会社からは取り込まない（AI は同意を書かない — ユーザーに画面で同意してもらう）
        'terms-not-accepted': ['INVALID', 'その会社の利用規約にユーザーがまだ同意していないので、取り込みません（何も落としていません）'],
    };
    const [code, message] = why[r.reason] || ['FAILED', r.reason];
    if (r.reason === 'terms-not-accepted') {
        const name = r.vendor && isIconVendorId(r.vendor) ? ICON_VENDORS[r.vendor].name : String(r.vendor || '');
        throw new ToolError(code,
            `${name} の${message}。ユーザーに Fractal のアイコン集の画面（キャンバスの 図形 › アイコン の「管理…」か、コマンド「アイコン集を管理…」）で ${name} の「ダウンロードして取り込む」を押し、`
            + `「利用規約に同意して取り込む」で同意してもらってください（同意は画面だけ — AI からはできません）。利用規約: ${r.terms || ''}。ユーザーが自分で落とした zip なら import-library の zip で取り込めます。`,
            { reason: r.reason, ...(r.vendor ? { vendor: r.vendor } : {}), ...(r.terms ? { terms: r.terms } : {}), ...(r.page ? { page: r.page } : {}) });
    }
    const page = r.page ? ` ユーザーに ${r.page} を開いて zip をダウンロードしてもらい、import-library の zip で取り込めます。` : '';
    throw new ToolError(code, `${message}${r.detail ? `: ${r.detail}` : ''}。${page}`, {
        reason: r.reason, ...(r.vendor ? { vendor: r.vendor } : {}), ...(r.page ? { page: r.page } : {}), ...(r.url ? { url: r.url } : {}), ...(r.detail ? { detail: r.detail } : {}),
    });
}

export async function toolIconLibraries(a: IconLibraryArgs): Promise<Json> {
    const lang = typeof a.lang === 'string' && a.lang ? a.lang : 'en';
    switch (a.op) {
        case 'libraries':
            return { ok: true, op: a.op, ...(await listOut(lang)) };
        case 'add-library':
            return serialized(async () => {
                if (typeof a.path !== 'string' || !a.path) { throw new ToolError('INVALID', 'add-library には path（アイコンのフォルダの絶対パス）が要ります'); }
                const abs = path.resolve(expandHome(a.path));
                if (!path.isAbsolute(expandHome(a.path))) { throw new ToolError('INVALID', 'path は絶対パスか ~/ で始まるパスで渡してください'); }
                // 秘密の置き場（~/.ssh など）はアイコン集にしない（AI への頼みに紛れた指示で、置く・見本でそこを読ませない）
                assertNotSecretPath(abs, 'アイコン集のフォルダ');
                const r = addIconLibrary(abs, { ...storeOpts(), name: a.name });
                if (!r.ok) { throw storeError(r, 'add-library'); }
                return { ok: true, op: a.op, library: entryOut(r.entry), ...(await listOut(lang)) };
            });
        case 'rename-library':
            return serialized(async () => {
                if (typeof a.name !== 'string') { throw new ToolError('INVALID', 'rename-library には name（空なら今の決め方の名前に戻す）が要ります'); }
                const r = renameIconLibrary(a.library, a.name, storeOpts());
                if (!r.ok) { throw storeError(r, 'rename-library'); }
                return { ok: true, op: a.op, library: entryOut(r.entry), ...(await listOut(lang)) };
            });
        case 'remove-library':
            return serialized(async () => {
                const r = removeIconLibrary(a.library, storeOpts());
                if (!r.ok) { throw storeError(r, 'remove-library'); }
                return { ok: true, op: a.op, removed: entryOut(r.entry), note: 'フォルダとアイコンは消していません（一覧から外しただけ）', ...(await listOut(lang)) };
            });
        case 'reorder-libraries':
            return serialized(async () => {
                if (!Array.isArray(a.order) || !a.order.length) { throw new ToolError('INVALID', 'reorder-libraries には order（集の id・名前・パスの並び）が要ります'); }
                const r = reorderIconLibraries(a.order, storeOpts());
                if (!r.ok) { throw storeError(r, 'reorder-libraries'); }
                return { ok: true, op: a.op, ...(await listOut(lang)) };
            });
        case 'import-library':
            return serialized(async () => {
                const backend = trashBackend();
                const deps = { ...storeOpts(), lang, trash: backend ? (p: string) => moveToOsTrash(p) : undefined };
                let r: IconImportResult;
                if (a.zip !== undefined) {
                    if (a.vendor !== undefined) { throw new ToolError('INVALID', 'import-library は vendor か zip のどちらか 1 つです'); }
                    if (typeof a.zip !== 'string' || !path.isAbsolute(a.zip)) { throw new ToolError('INVALID', 'zip は zip ファイルの絶対パスで渡してください'); }
                    assertNotSecretPath(a.zip, '取り込む zip');
                    r = await importIconZipFile(path.resolve(a.zip), deps);
                } else {
                    if (!isIconVendorId(a.vendor)) { throw new ToolError('INVALID', `import-library の vendor は ${ICON_VENDOR_IDS.join(' / ')} のどれか（手元の zip なら zip）`); }
                    r = await importVendorIcons(a.vendor, deps);
                }
                return { ok: true, op: a.op, ...importOut(r), ...(await listOut(lang)) };
            });
        default:
            throw new ToolError('INVALID', `op は ${ICON_LIBRARY_OPS.join(' / ')} のどれかです`);
    }
}

/** server.mjs の説明文（fractal_icon_libraries） */
export const ICON_LIBRARIES_TOOL_DESCRIPTION = [
    'キャンバスのアイコン集（AWS・Azure・Google Cloud などの SVG / PNG のアイコンのフォルダ）を見る・足す・名前を変える・外す・並べ替える・各社から取り込む。',
    'PC に 1 つの置き場 ~/.fractal/icon-libraries.json（VS Code・デスクトップ版のアイコン集の画面と同じもの — 画面のキャンバスのアイコンの一覧と同じ並び・名前）。',
    'op: libraries（見る: store・libraries[{ id, name, path, status, count, source?, iconLibrary }]・vendors[{ vendor, name, page, terms, termsAccepted, termsAcceptedAt?, imported? }]）',
    '/ add-library（path = フォルダの絶対パスか ~/…・name? — 省くと今の決め方の名前: AWS・Azure の公式の配布物はその名前、ほかはフォルダの名前）',
    '/ rename-library（library = id・名前・パス、name — 空なら今の決め方の名前に戻す。ほかの集と同じ名前は断る）/ remove-library（library — 一覧から外すだけ。フォルダは消さない）',
    '/ reorder-libraries（order = 集の並び — 渡した集をその順で先頭に）/ import-library（vendor: aws | azure | google-cloud — 各社のページを https で取り、決まった形の zip を落として',
    '~/.fractal/icons/<vendor>-<版>/ に SVG・PNG だけ取り出す。版が同じか古ければ up-to-date（落とさない）。落とすのはその会社のホストだけ（リダイレクトも）・100MB まで。',
    'あるいは zip = 手元の zip の絶対パス）。見つからない・落とせないときは error.page（そのページ — ユーザーに開いてもらい、落とした zip を zip で渡す）。',
    'vendor の取り込みは、ユーザーが Fractal のアイコン集の画面でその会社の利用規約に同意していること（vendors[].termsAccepted）— まだなら何も落とさずに断る',
    '（error.reason: terms-not-accepted・error.terms = 規約のページ。ユーザーに画面の「ダウンロードして取り込む」→「利用規約に同意して取り込む」で同意してもらう。AI は同意できない）。',
    '手元の zip（ユーザーが落としたもの）は同意を聞かない。置いたアイコンの icon.library はフォルダの名前（iconLibrary — 名前を変えても前のアイコンとの対応は崩れない）。lang でページの言語（既定 en）。',
].join('\n');
