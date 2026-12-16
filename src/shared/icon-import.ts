/**
 * icon-import — 各社のアイコンを落として取り込む・zip から取り込む正典（spec 20261216-0347-icon-library-manager D3 / D4 / D7 — 拡張機能・デスクトップ版・
 * MCP が同じ関数を通る。vscode 非依存）
 *
 * D3（ボタンを押したとき・AI が頼んだときだけ — 裏で勝手に確かめに行かない）:
 * 0. D8: その会社の利用規約に同意していなければ断る（terms-not-accepted — 何も取りに行かない。同意は会社ごとに置き場の termsAccepted に、画面で
 *    「利用規約に同意して取り込む」を押したときだけ書く — icon-library-store の acceptIconVendorTerms。AI は同意を書かない）
 * 1. 各社のページ（英語 — icon-vendors の discoveryUrl）を https で取り、決まった形で zip のリンクを探す（無ければ not-found とページ）
 * 2. 版（AWS 07312026・Azure V25）が置き場の版と同じか古く、フォルダもあれば「最新です」（zip を落とさない）。Google Cloud はリンクに版が無いので、
 *    落とした中身の sha256 の頭を版にして比べる
 * 3. zip を落とす（その会社のホストだけ — リダイレクトの先も・https だけ・既定のポートだけ。100MB まで — Content-Length も読んだ量も）
 * 4. ~/.fractal/icons/.import-* に取り出し（正典 icon-zip — SVG・PNG だけ・D4 の上限）、~/.fractal/icons/<vendor>-<版>/ へ名前を変え（同じ名前の
 *    フォルダがあれば -2 …）、置き場に書く（同じ会社の集があればそのフォルダと版を新しいものに — 名前・並びはそのまま。無ければ AWS・Azure・Google Cloud
 *    の名前で足す）。前の版のフォルダは、~/.fractal/icons の中で Fractal が取り込んだもので、ほかの集が使っていなければ OS のゴミ箱へ（trash を
 *    渡されたときだけ — 無ければ残す）
 * 失敗したら（見つからない・落とせない・時間切れ・決まったホストの外へのリダイレクト・大きすぎる・壊れた zip）わけを返す（画面はわけを出してページを開く・
 * AI はページの URL を伝える）。一時のフォルダは消す。自動のやり直しは、つながらなかったとき（TCP・TLS・名前の引き — CONNECT_FAILURE_CODES）に 1 回だけ
 * （2026-12-16: services.google.com への接続が 10 秒で切れた — 一時的なことが多い）。ほかの失敗（HTTP のエラー・時間切れ・中身）はやり直さない（押し直せばよい）。
 * 待ち時間: ページ 30 秒・zip 10 分（どちらも 60 秒何も届かなければ止める）。同じ取り込みは同時に 1 本（busy）。
 *
 * zip から取り込む（D6・D7）: ファイルの名前が各社の zip の形（Icon-package_<版>…zip・Azure_Public_Service_Icons_V<番号>.zip）ならその会社の集として
 * （版を比べる）、ほかは zip の名前の集（vendor 'zip'・版 = 中身の sha256 の頭 — 同じ名前の zip を取り込み直すと同じ集を新しくする）。
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { ICON_VENDORS, compareIconVendorVersions, findIconVendorZips, iconVendorOfZipName, iconVendorPageUrl, iconVendorTermsUrl, type IconVendorId } from './icon-vendors';
import { extractIconZip, ICON_ZIP_MAX_BYTES, type IconZipError, type IconZipSkipReason } from './icon-zip';
import {
    findImportedIconLibrary, iconVendorTermsAcceptance, importedIconsRoot, loadIconLibraries, sourceOf, upsertImportedIconLibrary,
    type IconLibraryEntry, type IconLibrarySource, type IconLibraryStoreOptions,
} from './icon-library-store';
import { iconLibraryNameOf } from './icon-library-names';

/** ページの大きさの上限（AWS のページは約 370KB・Google Cloud は約 540KB — その 10 倍） */
export const ICON_PAGE_MAX_BYTES = 5 * 1024 * 1024;
export const ICON_PAGE_TIMEOUT_MS = 30_000;
/** zip の待ち時間（100MB を 2Mbps でも落とせる長さ） */
export const ICON_ZIP_TIMEOUT_MS = 10 * 60_000;
/** 何も届かない間の上限 */
export const ICON_FETCH_IDLE_MS = 60_000;
export const ICON_MAX_REDIRECTS = 5;
const USER_AGENT = 'Mozilla/5.0 (compatible; Fractal icon library import)';

/** fetch の形（Node / Electron の global fetch — 試験は偽のページと zip を返すものを渡す） */
export interface IconFetchResponse {
    status: number;
    ok: boolean;
    headers: { get(name: string): string | null };
    body?: { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel?(): Promise<void> } } | null;
    arrayBuffer(): Promise<ArrayBuffer>;
}
export type IconFetch = (url: string, init: { redirect: 'manual'; signal: AbortSignal; headers: Record<string, string> }) => Promise<IconFetchResponse>;

export type IconImportProgress =
    | { phase: 'page'; url: string }
    | { phase: 'download'; url: string; received: number; total?: number }
    | { phase: 'extract'; done: number; total: number };

export interface IconImportDeps extends IconLibraryStoreOptions {
    /** 画面の言語（わけと一緒に返すページの URL — D5） */
    lang?: string;
    fetch?: IconFetch;
    now?: () => Date;
    /** 前の版のフォルダを OS のゴミ箱へ（無ければ残す） */
    trash?: (absPath: string) => Promise<void>;
    onProgress?: (p: IconImportProgress) => void;
    /** 止める（画面の閉じる・取り消し） */
    signal?: AbortSignal;
    /** 試験用の待ち時間 */
    timeouts?: { pageMs?: number; zipMs?: number; idleMs?: number; retryMs?: number };
}

export type IconImportReason =
    | 'terms-not-accepted'
    | 'busy' | 'store-invalid' | 'store-unreadable' | 'store-read-only' | 'write-failed' | 'too-many-libraries'
    | 'not-found' | 'fetch-failed' | 'http-error' | 'timeout' | 'cancelled' | 'not-https' | 'redirect-outside'
    | 'too-large' | 'not-zip' | 'corrupt' | 'unsupported' | 'too-many' | 'too-big-total' | 'no-icons'
    | 'zip-missing' | 'zip-not-file';

export interface IconImportOk {
    ok: true;
    /** imported = 新しく足した・updated = 同じ会社の集を新しい版にした・up-to-date = 最新です（何もしていない） */
    status: 'imported' | 'updated' | 'up-to-date';
    vendor: string;
    version: string;
    library: IconLibraryEntry;
    previousVersion?: string;
    files?: number;
    skipped?: Partial<Record<IconZipSkipReason, number>>;
}
export interface IconImportFail {
    ok: false;
    reason: IconImportReason;
    detail?: string;
    vendor?: string;
    /** そのときに開く（伝える）各社のページ（画面の言語） */
    page?: string;
    /** D8: terms-not-accepted のとき、その会社の利用規約のページ（画面の言語） */
    terms?: string;
    /** 落とせなかった URL */
    url?: string;
}
export type IconImportResult = IconImportOk | IconImportFail;

const running = new Set<string>();

/** 試験用: deps.fetch を渡せない呼び手（MCP の op）の fetch を偽のページと zip に差し替える（null で戻す — 本物の通信を試験に入れない） */
let testFetch: IconFetch | null = null;
export function _setIconFetchForTest(f: IconFetch | null): void {
    testFetch = f;
}

// ── 取りに行く（決まったホストだけ — D3）──

type FetchFail = { ok: false; reason: IconImportReason; detail?: string; url: string };

/** URL が https・既定のポート・名前とパスワード無し・決まったホストか */
function checkUrl(raw: string, hosts: string[]): { ok: true; url: string } | { ok: false; reason: 'not-https' | 'redirect-outside'; detail: string } {
    let u: URL;
    try { u = new URL(raw); } catch { return { ok: false, reason: 'not-https', detail: 'not a URL' }; }
    if (u.protocol !== 'https:') { return { ok: false, reason: 'not-https', detail: u.protocol }; }
    if (u.username || u.password || u.port) { return { ok: false, reason: 'redirect-outside', detail: u.host }; }
    if (!hosts.includes(u.hostname.toLowerCase())) { return { ok: false, reason: 'redirect-outside', detail: u.hostname }; }
    return { ok: true, url: u.toString() };
}

/** つながらなかった（TCP・TLS・名前の引き — undici の fetch の cause.code）。1 回だけやり直す */
const CONNECT_FAILURE_CODES = new Set(['UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET', 'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'EPIPE']);
const CONNECT_RETRY_MS = 1000;
function isConnectFailure(e: unknown): boolean {
    const cause = e && typeof e === 'object' ? (e as { cause?: unknown }).cause : undefined;
    const code = cause && typeof cause === 'object' ? (cause as { code?: unknown }).code : undefined;
    return typeof code === 'string' && CONNECT_FAILURE_CODES.has(code);
}

/** ms 待つ（signal で止まったら false） */
function waitUnlessAborted(ms: number, signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) { return Promise.resolve(false); }
    return new Promise((resolve) => {
        const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(true); }, ms);
        const onAbort = () => { clearTimeout(timer); resolve(false); };
        signal.addEventListener('abort', onAbort, { once: true });
    });
}

function abortReason(signal: AbortSignal | undefined, timedOut: { v: boolean }): IconImportReason {
    if (timedOut.v) { return 'timeout'; }
    if (signal && signal.aborted) { return 'cancelled'; }
    return 'fetch-failed';
}

/**
 * start を取りに行く（リダイレクトは ICON_MAX_REDIRECTS まで・先も checkUrl）。maxBytes を超えたら止める（Content-Length も読んだ量も）。
 * timeoutMs で止め、idleMs 何も届かなくても止める。deps.signal で止める
 */
async function fetchAllowed(start: string, o: { hosts: string[]; maxBytes: number; timeoutMs: number; idleMs: number; accept: string; onReceive?: (n: number, total?: number) => void }, deps: IconImportDeps): Promise<{ ok: true; body: Buffer; url: string } | FetchFail> {
    const doFetch: IconFetch | undefined = deps.fetch || testFetch || (typeof fetch === 'function' ? (fetch as unknown as IconFetch) : undefined);
    if (!doFetch) { return { ok: false, reason: 'fetch-failed', detail: 'fetch is not available', url: start }; }
    let url = start;
    for (let hop = 0; hop <= ICON_MAX_REDIRECTS; hop++) {
        const chk = checkUrl(url, o.hosts);
        if (!chk.ok) { return { ok: false, reason: hop === 0 && chk.reason === 'redirect-outside' ? 'redirect-outside' : chk.reason, detail: chk.detail, url }; }
        url = chk.url;
        const ac = new AbortController();
        const timedOut = { v: false };
        const onAbort = () => ac.abort();
        if (deps.signal) {
            if (deps.signal.aborted) { return { ok: false, reason: 'cancelled', url }; }
            deps.signal.addEventListener('abort', onAbort, { once: true });
        }
        const timer = setTimeout(() => { timedOut.v = true; ac.abort(); }, o.timeoutMs);
        let idle: NodeJS.Timeout | null = null;
        const bumpIdle = () => {
            if (idle) { clearTimeout(idle); }
            idle = setTimeout(() => { timedOut.v = true; ac.abort(); }, o.idleMs);
        };
        try {
            bumpIdle();
            const call = () => doFetch(url, { redirect: 'manual', signal: ac.signal, headers: { 'user-agent': USER_AGENT, accept: o.accept } });
            let res: IconFetchResponse;
            try {
                res = await call();
            } catch (e) {
                // つながらなかった（一時的なことが多い）: 少し待って 1 回だけやり直す。止めた・時間切れ・ほかの失敗はやり直さない
                const retry = abortReason(deps.signal, timedOut) === 'fetch-failed' && isConnectFailure(e)
                    && await waitUnlessAborted(deps.timeouts?.retryMs ?? CONNECT_RETRY_MS, ac.signal);
                if (!retry) { return { ok: false, reason: abortReason(deps.signal, timedOut), detail: errText(e), url }; }
                bumpIdle();
                try {
                    res = await call();
                } catch (e2) {
                    return { ok: false, reason: abortReason(deps.signal, timedOut), detail: errText(e2), url };
                }
            }
            if ([301, 302, 303, 307, 308].includes(res.status)) {
                const loc = res.headers.get('location');
                try { await res.body?.getReader().cancel?.(); } catch { /* 片付けだけ */ }
                if (!loc) { return { ok: false, reason: 'http-error', detail: `${res.status} without location`, url }; }
                try { url = new URL(loc, url).toString(); } catch { return { ok: false, reason: 'redirect-outside', detail: 'bad location', url }; }
                continue;
            }
            if (!res.ok) {
                try { await res.body?.getReader().cancel?.(); } catch { /* 片付けだけ */ }
                return { ok: false, reason: 'http-error', detail: `HTTP ${res.status}`, url };
            }
            const declared = Number(res.headers.get('content-length'));
            if (Number.isFinite(declared) && declared > o.maxBytes) {
                try { await res.body?.getReader().cancel?.(); } catch { /* 片付けだけ */ }
                return { ok: false, reason: 'too-large', detail: `${declared} bytes`, url };
            }
            const total = Number.isFinite(declared) && declared > 0 ? declared : undefined;
            try {
                if (!res.body) {
                    const ab = Buffer.from(await res.arrayBuffer());
                    if (ab.length > o.maxBytes) { return { ok: false, reason: 'too-large', detail: `${ab.length} bytes`, url }; }
                    return { ok: true, body: ab, url };
                }
                const reader = res.body.getReader();
                const parts: Uint8Array[] = [];
                let n = 0;
                for (;;) {
                    const { done, value } = await reader.read();
                    if (done) { break; }
                    if (!value) { continue; }
                    n += value.length;
                    if (n > o.maxBytes) {
                        try { await reader.cancel?.(); } catch { /* 片付けだけ */ }
                        return { ok: false, reason: 'too-large', detail: `more than ${o.maxBytes} bytes`, url };
                    }
                    parts.push(value);
                    bumpIdle();
                    if (o.onReceive) { o.onReceive(n, total); }
                }
                return { ok: true, body: Buffer.concat(parts, n), url };
            } catch (e) {
                return { ok: false, reason: abortReason(deps.signal, timedOut), detail: errText(e), url };
            }
        } finally {
            clearTimeout(timer);
            if (idle) { clearTimeout(idle); }
            if (deps.signal) { deps.signal.removeEventListener('abort', onAbort); }
        }
    }
    return { ok: false, reason: 'http-error', detail: 'too many redirects', url };
}

function errText(e: unknown): string {
    if (e instanceof Error) {
        const cause = (e as Error & { cause?: unknown }).cause;
        return cause instanceof Error ? `${e.message}: ${cause.message}` : e.message;
    }
    return String(e);
}

// ── 取り込む ──

function isDir(p: string): boolean {
    try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

function sha12(bufs: Buffer[]): string {
    const h = crypto.createHash('sha256');
    for (const b of bufs) { h.update(b); }
    return h.digest('hex').slice(0, 12);
}

/** フォルダの名前に使える形（英数字・. _ - だけ・60 字まで） */
function slug(s: string): string {
    const t = String(s || '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/-+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 60);
    return t || 'icons';
}

/** root の中の空いた名前（base・base-2 …） */
function freeFolder(root: string, base: string): string {
    let p = path.join(root, base);
    for (let n = 2; fs.existsSync(p); n++) { p = path.join(root, `${base}-${n}`); }
    return p;
}

function rmrf(p: string): void {
    try { fs.rmSync(p, { recursive: true, force: true }); } catch { /* 片付けだけ */ }
}

/** 置き場が書ける形か（壊れている・読めない・新しい version なら取りに行かずに断る） */
function storeProblem(deps: IconImportDeps): IconImportFail | null {
    const r = loadIconLibraries(deps);
    if (r.status === 'invalid') { return { ok: false, reason: 'store-invalid', detail: r.detail || r.problem }; }
    if (r.status === 'unreadable') { return { ok: false, reason: 'store-unreadable', detail: r.detail || r.problem }; }
    if (r.readOnly) { return { ok: false, reason: 'store-read-only' }; }
    return null;
}

const ZIP_REASON: Record<IconZipError, IconImportReason> = {
    'not-zip': 'not-zip', corrupt: 'corrupt', unsupported: 'unsupported', 'too-large': 'too-large', 'too-many': 'too-many',
    'too-big-total': 'too-big-total', 'no-icons': 'no-icons', 'write-failed': 'write-failed',
};

/** 前の版のフォルダを OS のゴミ箱へ（~/.fractal/icons の中の普通のフォルダで、ほかの集が使っていないものだけ — trash が無ければ残す） */
async function retireFolder(old: string, libs: IconLibraryEntry[], root: string, deps: IconImportDeps): Promise<void> {
    if (!deps.trash) { return; }
    let st: fs.Stats;
    try { st = fs.lstatSync(old); } catch { return; }   // もう無い（手で消した）
    try {
        if (!st.isDirectory()) { return; }
        const parent = fs.realpathSync(path.dirname(old));
        if (parent !== fs.realpathSync(root)) { return; }
        const real = fs.realpathSync(old);
        if (libs.some((e) => { try { return fs.realpathSync(e.path) === real; } catch { return false; } })) { return; }
        await deps.trash(old);
    } catch (e) {
        console.warn('[Fractal] could not move the old icon folder to the trash:', errText(e));
    }
}

interface InstallSpec {
    vendor: string;
    version: string;
    name: string;
    folder: string;
    url: string;
    extra?: Record<string, unknown>;
    match?: (s: IconLibrarySource) => boolean;
    previousVersion?: string;
}

/** 落とした zip（1 つ以上 — Google Cloud は 2 つを 1 つの集に）を取り出して置き場に書く */
async function install(zips: Buffer[], spec: InstallSpec, deps: IconImportDeps, page?: string): Promise<IconImportResult> {
    const home = deps.home;
    const root = importedIconsRoot(home);
    let tmp: string;
    try {
        fs.mkdirSync(root, { recursive: true });
        tmp = fs.mkdtempSync(path.join(root, '.import-'));
    } catch (e) {
        return { ok: false, reason: 'write-failed', detail: errText(e), vendor: spec.vendor, page };
    }
    let moved = false;
    try {
        let files = 0;
        const skipped: Partial<Record<IconZipSkipReason, number>> = {};
        for (const z of zips) {
            const r = await extractIconZip(z, tmp, {
                onProgress: (done, total) => { if (deps.onProgress) { deps.onProgress({ phase: 'extract', done, total }); } },
                signal: deps.signal,
            });
            if (!r.ok) {
                if (r.error === 'no-icons' && zips.length > 1) { continue; }
                return { ok: false, reason: deps.signal && deps.signal.aborted ? 'cancelled' : ZIP_REASON[r.error], detail: r.detail, vendor: spec.vendor, page };
            }
            files += r.files;
            for (const [k, n] of Object.entries(r.skipped)) { skipped[k as IconZipSkipReason] = (skipped[k as IconZipSkipReason] || 0) + (n || 0); }
        }
        if (!files) { return { ok: false, reason: 'no-icons', vendor: spec.vendor, page }; }
        const final = freeFolder(root, spec.folder);
        try { fs.renameSync(tmp, final); } catch (e) { return { ok: false, reason: 'write-failed', detail: errText(e), vendor: spec.vendor, page }; }
        moved = true;
        const up = upsertImportedIconLibrary({
            vendor: spec.vendor, version: spec.version, url: spec.url, path: final, name: spec.name,
            importedAt: (deps.now ? deps.now() : new Date()).toISOString(), extra: spec.extra, match: spec.match,
        }, deps);
        if (!up.ok) {
            rmrf(final);
            return { ok: false, reason: up.error === 'too-many' ? 'too-many-libraries' : (up.error === 'store-invalid' || up.error === 'store-unreadable' || up.error === 'store-read-only' ? up.error : 'write-failed'), detail: up.detail, vendor: spec.vendor, page };
        }
        if (up.previousPath && up.previousPath !== final) { await retireFolder(up.previousPath, up.store.libraries, root, deps); }
        return {
            ok: true, status: up.created ? 'imported' : 'updated', vendor: spec.vendor, version: spec.version, library: up.entry, files, skipped,
            ...(spec.previousVersion && !up.created ? { previousVersion: spec.previousVersion } : {}),
        };
    } finally {
        if (!moved) { rmrf(tmp); }
    }
}

/**
 * D3 / D7: 各社（aws / azure / google-cloud）のアイコンを落として取り込む。返す: 取り込んだ（imported / updated）・最新です（up-to-date）・
 * わけ（ok: false — page = 開く・伝えるページ）
 */
export async function importVendorIcons(vendorId: IconVendorId, deps: IconImportDeps = {}): Promise<IconImportResult> {
    const v = ICON_VENDORS[vendorId];
    if (!v) { return { ok: false, reason: 'not-found', detail: String(vendorId) }; }
    const page = iconVendorPageUrl(vendorId, deps.lang || 'en');
    const key = 'vendor:' + vendorId;
    if (running.has(key)) { return { ok: false, reason: 'busy', vendor: vendorId, page }; }
    running.add(key);
    try {
        const bad = storeProblem(deps);
        if (bad) { return { ...bad, vendor: vendorId, page }; }
        // D8: その会社の利用規約にまだ同意していなければ、何も取りに行かない（同意は画面の「利用規約に同意して取り込む」だけが書く —
        // AI（MCP）の取り込みも同じこの関数を通るので、同意の無い会社は断る）。手元の zip（importIconZipFile）は同意を聞かない
        if (!iconVendorTermsAcceptance(loadIconLibraries(deps), vendorId)) {
            return { ok: false, reason: 'terms-not-accepted', vendor: vendorId, page, terms: iconVendorTermsUrl(vendorId, deps.lang || 'en') };
        }
        const t = deps.timeouts || {};
        const pageMs = t.pageMs ?? ICON_PAGE_TIMEOUT_MS, zipMs = t.zipMs ?? ICON_ZIP_TIMEOUT_MS, idleMs = t.idleMs ?? ICON_FETCH_IDLE_MS;
        if (deps.onProgress) { deps.onProgress({ phase: 'page', url: v.discoveryUrl }); }
        const pr = await fetchAllowed(v.discoveryUrl, { hosts: v.hosts, maxBytes: ICON_PAGE_MAX_BYTES, timeoutMs: pageMs, idleMs, accept: 'text/html,application/xhtml+xml,*/*;q=0.8' }, deps);
        if (!pr.ok) { return { ok: false, reason: pr.reason, detail: pr.detail, url: pr.url, vendor: vendorId, page }; }
        const found = findIconVendorZips(vendorId, pr.body.toString('utf8'));
        if (!found) { return { ok: false, reason: 'not-found', vendor: vendorId, page }; }
        const current = findImportedIconLibrary(loadIconLibraries(deps).libraries, vendorId);
        const curSrc = current ? sourceOf(current) : null;
        const curVer = curSrc ? String(curSrc.version || '') : '';
        const usable = !!current && isDir(current.path);
        if (found.version && current && usable && curVer && compareIconVendorVersions(vendorId, found.version, curVer) <= 0) {
            return { ok: true, status: 'up-to-date', vendor: vendorId, version: curVer, library: current };
        }
        const zips: Buffer[] = [];
        for (const url of found.urls) {
            const zr = await fetchAllowed(url, {
                hosts: v.hosts, maxBytes: ICON_ZIP_MAX_BYTES, timeoutMs: zipMs, idleMs, accept: 'application/zip,application/octet-stream,*/*;q=0.8',
                onReceive: (received, total) => { if (deps.onProgress) { deps.onProgress({ phase: 'download', url, received, total }); } },
            }, deps);
            if (!zr.ok) { return { ok: false, reason: zr.reason, detail: zr.detail, url: zr.url, vendor: vendorId, page }; }
            zips.push(zr.body);
        }
        const version = found.version || sha12(zips);
        if (current && usable && curVer === version) {
            return { ok: true, status: 'up-to-date', vendor: vendorId, version: curVer, library: current };
        }
        return await install(zips, {
            vendor: vendorId, version, name: v.name, folder: `${v.folder}-${slug(version)}`, url: found.urls[0],
            extra: found.urls.length > 1 ? { urls: found.urls.slice() } : undefined, previousVersion: curVer || undefined,
        }, deps, page);
    } finally {
        running.delete(key);
    }
}

/**
 * D6 / D7: 手元の zip（絶対パス — 100MB まで）から取り込む。各社の zip の名前ならその会社の集として（版を比べる — 同じか古ければ最新です）、
 * ほかは zip の名前の集（同じ名前の zip で中身も同じなら最新です・違えば同じ集を新しくする）
 */
export async function importIconZipFile(file: unknown, deps: IconImportDeps = {}): Promise<IconImportResult> {
    if (typeof file !== 'string' || !path.isAbsolute(file)) { return { ok: false, reason: 'zip-missing' }; }
    let st: fs.Stats;
    try { st = fs.statSync(file); } catch { return { ok: false, reason: 'zip-missing' }; }
    if (!st.isFile()) { return { ok: false, reason: 'zip-not-file' }; }
    if (st.size > ICON_ZIP_MAX_BYTES) { return { ok: false, reason: 'too-large', detail: `${st.size} bytes` }; }
    const key = 'zip:' + path.resolve(file);
    if (running.has(key)) { return { ok: false, reason: 'busy' }; }
    running.add(key);
    try {
        const bad = storeProblem(deps);
        if (bad) { return bad; }
        let buf: Buffer;
        try { buf = fs.readFileSync(file); } catch (e) { return { ok: false, reason: 'zip-missing', detail: errText(e) }; }
        if (buf.length > ICON_ZIP_MAX_BYTES) { return { ok: false, reason: 'too-large' }; }
        const base = path.basename(file);
        const libs = loadIconLibraries(deps).libraries;
        const known = iconVendorOfZipName(base);
        if (known) {
            const v = ICON_VENDORS[known.vendor];
            const current = findImportedIconLibrary(libs, known.vendor);
            const curVer = current ? String(sourceOf(current)?.version || '') : '';
            if (current && isDir(current.path) && curVer && compareIconVendorVersions(known.vendor, known.version, curVer) <= 0) {
                return { ok: true, status: 'up-to-date', vendor: known.vendor, version: curVer, library: current };
            }
            return await install([buf], {
                vendor: known.vendor, version: known.version, name: v.name, folder: `${v.folder}-${slug(known.version)}`, url: '',
                extra: { file: base }, previousVersion: curVer || undefined,
            }, deps);
        }
        const version = sha12([buf]);
        const fileKey = base.toLowerCase();
        const match = (s: IconLibrarySource) => typeof s.file === 'string' && s.file.toLowerCase() === fileKey;
        const current = findImportedIconLibrary(libs, 'zip', match);
        const curVer = current ? String(sourceOf(current)?.version || '') : '';
        if (current && isDir(current.path) && curVer === version) {
            return { ok: true, status: 'up-to-date', vendor: 'zip', version, library: current };
        }
        const stem = base.replace(/\.zip$/i, '');
        return await install([buf], {
            vendor: 'zip', version, name: iconLibraryNameOf(stem), folder: `${slug(stem)}-${version.slice(0, 8)}`, url: '',
            extra: { file: base }, match, previousVersion: curVer || undefined,
        }, deps);
    } finally {
        running.delete(key);
    }
}
