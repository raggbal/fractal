/**
 * icon-library-names — アイコン集の名前の決め方の正典（spec 20261207-1143-canvas-icon-libraries の「今の決め方」— spec 20261216-0347-icon-library-manager
 * D1 / D2 / D6 が置き場の名前にも使う）。
 *
 * - iconLibraryNameOf: フォルダの名前から画面の名前（末尾の日付・版の印は外す。よく知られた配布物は AWS・Azure）
 * - uniqueIconLibraryName: ほかの集と同じ名前なら (2)・(3) …（大文字小文字・全角半角を区別しない）
 * - cleanIconLibraryName: 人・AI が入れた名前（前後の空白・改行・制御文字を除く・長さの上限）
 *
 * canvas-icon-libraries（集を拾う・一覧）と icon-library-store（置き場）の両方が使う（どちらも相手を import しない — 循環を作らない）。
 */
import * as path from 'path';

/** 名前の長さの上限（画面の見出し・AI の一覧に出す。フォルダの名前は 255 まで — それより長い名前は要らない） */
export const ICON_LIBRARY_NAME_MAX = 100;

/** フォルダの名前の末尾の日付（Asset-Package_07312025） */
const DATE_SUFFIX_RE = /[_\-\s]\d{6,8}$/;
/** フォルダの名前の末尾の版の印（今の AWS の配布物 Icon-package_01302026.31b40d126ed27079… — 日付の後ろの .<16 進>） */
const HASH_SUFFIX_RE = /\.[0-9a-f]{12,}$/i;

/** _・- を空白に（続く空白は 1 つ・前後の空白は除く） */
export function humanizeIconText(s: string): string {
    return s.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * よく知られた配布物のフォルダの名前（末尾の日付を外した後）→ 画面の名前（集の見出しと検索の語に AWS・Azure が入る — 「aws ec2」で探せる）。
 * 自分で付けた名前のフォルダ（~/Icons/AWS）はその名前
 */
const WELL_KNOWN_LIBRARY_NAMES: Array<[RegExp, string]> = [
    [/^asset[-_ ]?package$/i, 'AWS'],                                            // AWS Architecture Icons の asset package（Asset-Package_07312025）
    [/^icon[-_ ]?package$/i, 'AWS'],                                             // 今の AWS Architecture Icons の配布物（Icon-package_01302026.31b40d…）
    [/^aws[-_ ]?architecture[-_ ]?icons?$/i, 'AWS'],
    [/^azure[-_ ]?public[-_ ]?service[-_ ]?icons?(?:[-_ ]?v\d+)?$/i, 'Azure'],    // Azure Architecture Icons（Azure_Public_Service_Icons）
];

/** 集の画面の名前（フォルダの名前 — 末尾の日付は外す。よく知られた配布物は WELL_KNOWN_LIBRARY_NAMES）。folder = 集のフォルダのパスか名前 */
export function iconLibraryNameOf(folder: string): string {
    const base = path.basename(folder) || folder;
    const undated = base.replace(HASH_SUFFIX_RE, '').replace(DATE_SUFFIX_RE, '');
    for (const [re, name] of WELL_KNOWN_LIBRARY_NAMES) {
        if (re.test(undated)) { return name; }
    }
    return humanizeIconText(undated) || base;
}

/** 名前の比べ方（大文字小文字・全角半角を区別しない — 画面の検索と同じ NFKC） */
export function iconLibraryNameKey(name: string): string {
    return String(name || '').normalize('NFKC').toLowerCase().trim();
}

/** base がほかの名前（taken）と重なれば base (2)・base (3) …（重ならなければ base） */
export function uniqueIconLibraryName(base: string, taken: Iterable<string>): string {
    const used = new Set<string>();
    for (const t of taken) { used.add(iconLibraryNameKey(t)); }
    const b = cleanIconLibraryName(base) || 'Icons';
    if (!used.has(iconLibraryNameKey(b))) { return b; }
    for (let n = 2; n < 10000; n++) {
        const cand = `${b} (${n})`;
        if (!used.has(iconLibraryNameKey(cand))) { return cand; }
    }
    return `${b} (${Date.now()})`;
}

/** 入れた名前を使える形に（改行・タブ・制御文字は空白に・続く空白は 1 つ・前後の空白を除く・ICON_LIBRARY_NAME_MAX 字まで）。'' = 自動で決める */
export function cleanIconLibraryName(raw: unknown): string {
    if (typeof raw !== 'string') { return ''; }
    const s = raw.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();
    return Array.from(s).slice(0, ICON_LIBRARY_NAME_MAX).join('').trim();
}
