/**
 * icon-vendors — 各社のアイコンの配布元（spec 20261216-0347-icon-library-manager D3 / D5）の正典
 *
 * - ページ・使い方の決まり（利用規約）のリンクは画面の言語に合わせる（D5 の表 — 2026-12-16 に全部開けることを確かめた）。開く口は host が
 *   このファイルの URL だけを開く（webview から URL を受け取らない — L-20261202-content-links-open-external）
 *   - AWS: https://aws.amazon.com/{jp|cn|tw|ko|es|fr/}architecture/icons/（英語は前に何も付けない）・決まりは AWS の商標ガイドラインとライセンス条項
 *     （アイコンは AWS の商標の見た目 — 同じ言語の /trademark-guidelines/。アイコンのページの許しは「アーキテクチャ図を作るのに使ってよい」だけ）
 *   - Azure: https://learn.microsoft.com/{ja-jp|zh-cn|zh-tw|ko-kr|es-es|fr-fr|en-us}/azure/architecture/icons/・決まりは同じページの Icon terms（#icon-terms）
 *   - Google Cloud: https://cloud.google.com/icons?hl={ja|zh-cn|zh-tw|ko|es|fr}（英語は hl なし）・決まりはそのページが示すサイトの利用規約
 *     （https://policies.google.com/terms — 同じ hl）
 * - D3: zip のリンクを探す形（英語のページ — 2026-12-16 の形）:
 *   - AWS = https://d1.awsstatic.com/…/architecture-icon-release/Icon-package_<版 MMDDYYYY>.<…>.zip（同じ所の Microsoft-PPTx-toolkits_… は形が違うので入らない）
 *   - Azure = https://arch-center.azureedge.net/icons/Azure_Public_Service_Icons_V<番号>.zip のいちばん大きい番号
 *   - Google Cloud = https://services.google.com/fh/files/misc/<…>-icons.zip（legacy のものは除く — いまは core-products と category の 2 つ。版の印がリンクに
 *     無いので、版は落とした中身の sha256 の頭 — icon-import.ts）
 *   ページの中の JSON の \/・HTML の &amp; も読む。行き先のホストは各社のものだけ（D3 の 6 つのうち — リダイレクトも icon-import.ts が確かめる）
 */

export type IconVendorId = 'aws' | 'azure' | 'google-cloud';

export const ICON_VENDOR_IDS: IconVendorId[] = ['aws', 'azure', 'google-cloud'];

export interface IconVendor {
    id: IconVendorId;
    /** 置き場の名前（D3: AWS・Azure・Google Cloud） */
    name: string;
    /** 取り込んだフォルダの名前の頭（~/.fractal/icons/<folder>-<版>/） */
    folder: string;
    /** 取りに行ってよいホスト（ページ・zip・リダイレクトの先 — D3 の 6 つのうちその会社のもの） */
    hosts: string[];
    /** zip のリンクを探すページ（英語のページ） */
    discoveryUrl: string;
}

export const ICON_VENDORS: Record<IconVendorId, IconVendor> = {
    aws: { id: 'aws', name: 'AWS', folder: 'aws', hosts: ['aws.amazon.com', 'd1.awsstatic.com'], discoveryUrl: 'https://aws.amazon.com/architecture/icons/' },
    azure: { id: 'azure', name: 'Azure', folder: 'azure', hosts: ['learn.microsoft.com', 'arch-center.azureedge.net'], discoveryUrl: 'https://learn.microsoft.com/en-us/azure/architecture/icons/' },
    'google-cloud': { id: 'google-cloud', name: 'Google Cloud', folder: 'google-cloud', hosts: ['cloud.google.com', 'services.google.com'], discoveryUrl: 'https://cloud.google.com/icons' },
};

export function isIconVendorId(v: unknown): v is IconVendorId {
    return v === 'aws' || v === 'azure' || v === 'google-cloud';
}

/** 画面の言語（Fractal の locale — en / ja / es / fr / ko / zh-cn / zh-tw）を 7 つのどれかに */
function lang7(lang: string): 'en' | 'ja' | 'es' | 'fr' | 'ko' | 'zh-cn' | 'zh-tw' {
    const l = String(lang || '').toLowerCase();
    if (l.startsWith('zh')) { return /tw|hk|hant/.test(l) ? 'zh-tw' : 'zh-cn'; }
    for (const s of ['ja', 'es', 'fr', 'ko'] as const) { if (l === s || l.startsWith(s + '-') || l.startsWith(s + '_')) { return s; } }
    return 'en';
}

const AWS_SEG: Record<string, string> = { en: '', ja: 'jp/', 'zh-cn': 'cn/', 'zh-tw': 'tw/', ko: 'ko/', es: 'es/', fr: 'fr/' };
const AZURE_LOCALE: Record<string, string> = { en: 'en-us', ja: 'ja-jp', 'zh-cn': 'zh-cn', 'zh-tw': 'zh-tw', ko: 'ko-kr', es: 'es-es', fr: 'fr-fr' };
const GOOGLE_HL: Record<string, string> = { en: '', ja: 'ja', 'zh-cn': 'zh-cn', 'zh-tw': 'zh-tw', ko: 'ko', es: 'es', fr: 'fr' };

/** D5: 各社のアイコンのページ（画面の言語） */
export function iconVendorPageUrl(id: IconVendorId, lang: string): string {
    const l = lang7(lang);
    if (id === 'aws') { return `https://aws.amazon.com/${AWS_SEG[l]}architecture/icons/`; }
    if (id === 'azure') { return `https://learn.microsoft.com/${AZURE_LOCALE[l]}/azure/architecture/icons/`; }
    return 'https://cloud.google.com/icons' + (GOOGLE_HL[l] ? `?hl=${GOOGLE_HL[l]}` : '');
}

/** D5: 各社のアイコンの使い方の決まり（利用規約）のページ（画面の言語） */
export function iconVendorTermsUrl(id: IconVendorId, lang: string): string {
    const l = lang7(lang);
    if (id === 'aws') { return `https://aws.amazon.com/${AWS_SEG[l]}trademark-guidelines/`; }
    if (id === 'azure') { return `https://learn.microsoft.com/${AZURE_LOCALE[l]}/azure/architecture/icons/#icon-terms`; }
    return 'https://policies.google.com/terms' + (GOOGLE_HL[l] ? `?hl=${GOOGLE_HL[l]}` : '');
}

/** host が開いてよい URL（D5 の 7 言語 × 3 社 × ページ・決まり）か — 開く口の許しの一覧 */
export function isIconVendorLink(url: string): boolean {
    for (const id of ICON_VENDOR_IDS) {
        for (const l of ['en', 'ja', 'es', 'fr', 'ko', 'zh-cn', 'zh-tw']) {
            if (url === iconVendorPageUrl(id, l) || url === iconVendorTermsUrl(id, l)) { return true; }
        }
    }
    return false;
}

/** ページの文字の中の URL を読める形に（JSON の \/・/、HTML の &amp; / &#x2F; / &#47;） */
function normalizePageText(html: string): string {
    return String(html || '')
        .replace(/\\u002[fF]/g, '/')
        .replace(/\\\//g, '/')
        .replace(/&#x2[fF];|&#47;/g, '/')
        .replace(/&amp;/g, '&');
}

const AWS_ZIP_RE = /https:\/\/d1\.awsstatic\.com\/(?:[A-Za-z0-9._~-]+\/)*architecture-icon-release\/Icon-package_(\d{8})(?:\.[0-9A-Za-z]+)?\.zip/g;
const AZURE_ZIP_RE = /https:\/\/arch-center\.azureedge\.net\/icons\/Azure_Public_Service_Icons_V(\d{1,4})\.zip/g;
const GOOGLE_ZIP_RE = /https:\/\/services\.google\.com\/fh\/files\/misc\/([A-Za-z0-9][A-Za-z0-9_-]*)-icons\.zip/g;
/** Google Cloud の zip の数の上限（いまは 2 つ — 形の違うページで多くを落とさない） */
const GOOGLE_MAX_ZIPS = 6;

/** AWS の版（MMDDYYYY）を比べられる数（YYYYMMDD）に */
function awsVersionKey(v: string): number {
    const m = /^(\d{2})(\d{2})(\d{4})$/.exec(v);
    return m ? Number(m[3] + m[1] + m[2]) : NaN;
}

/**
 * D3: ページの中から zip のリンクを探す。見つかれば { version, urls }（Google Cloud は version ''— 中身から決める・urls は名前の順）。無ければ null
 */
export function findIconVendorZips(id: IconVendorId, html: string): { version: string; urls: string[] } | null {
    const text = normalizePageText(html);
    if (id === 'aws') {
        let best: { version: string; url: string } | null = null;
        for (const m of text.matchAll(AWS_ZIP_RE)) {
            const key = awsVersionKey(m[1]);
            if (!Number.isFinite(key)) { continue; }
            if (!best || key > awsVersionKey(best.version)) { best = { version: m[1], url: m[0] }; }
        }
        return best ? { version: best.version, urls: [best.url] } : null;
    }
    if (id === 'azure') {
        let best: { n: number; url: string } | null = null;
        for (const m of text.matchAll(AZURE_ZIP_RE)) {
            const n = Number(m[1]);
            if (!best || n > best.n) { best = { n, url: m[0] }; }
        }
        return best ? { version: `V${best.n}`, urls: [best.url] } : null;
    }
    const urls = new Map<string, string>();
    for (const m of text.matchAll(GOOGLE_ZIP_RE)) {
        if (/legacy/i.test(m[1])) { continue; }
        urls.set(m[1].toLowerCase(), m[0]);
    }
    if (!urls.size) { return null; }
    const sorted = Array.from(urls.entries()).sort((a, b) => (a[0] < b[0] ? -1 : 1)).slice(0, GOOGLE_MAX_ZIPS).map((x) => x[1]);
    return { version: '', urls: sorted };
}

/**
 * 版を比べる（a が b より新しい = 正・同じ = 0・古い = 負）。AWS = 日付・Azure = 番号・ほか（Google Cloud・zip — 中身の sha256）は同じかどうかだけ
 * （違えば新しい）
 */
export function compareIconVendorVersions(id: string, a: string, b: string): number {
    if (a === b) { return 0; }
    if (id === 'aws') {
        const ka = awsVersionKey(a), kb = awsVersionKey(b);
        if (Number.isFinite(ka) && Number.isFinite(kb)) { return ka - kb; }
    }
    if (id === 'azure') {
        const na = Number(/^V(\d+)$/i.exec(a)?.[1]), nb = Number(/^V(\d+)$/i.exec(b)?.[1]);
        if (Number.isFinite(na) && Number.isFinite(nb)) { return na - nb; }
    }
    return 1;
}

/** zip のファイルの名前から配布元と版（「zip から取り込む…」で各社の zip を選んだとき — ページのリンクと同じ形）。違えば null */
export function iconVendorOfZipName(fileName: string): { vendor: 'aws' | 'azure'; version: string } | null {
    const base = String(fileName || '').split(/[\\/]/).pop() || '';
    const aws = /^Icon-package_(\d{8})(?:\.[0-9A-Za-z]+)?\.zip$/i.exec(base);
    if (aws && Number.isFinite(awsVersionKey(aws[1]))) { return { vendor: 'aws', version: aws[1] }; }
    const az = /^Azure_Public_Service_Icons_V(\d{1,4})\.zip$/i.exec(base);
    if (az) { return { vendor: 'azure', version: `V${Number(az[1])}` }; }
    return null;
}
