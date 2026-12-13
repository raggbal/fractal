/**
 * gdrive-oauth.ts — Google のログイン（spec 20261214-0000-gdrive-sync D1・D2 / ADR-0020）。vscode 非依存（host が口を渡す — gdrive-account.ts）
 *
 * - インストールしたアプリの OAuth（PKCE S256・自分の PC の中だけで受ける受け口 127.0.0.1 のその場で選んだポート）を、Google の公式の
 *   ライブラリ google-auth-library の OAuth2Client で行う（URL を作る・コードを token に換える・token を更新する・取り消す — 自作しない）
 * - 許可の範囲は drive.file だけ（Fractal が作ったファイルだけ — Google の審査が要らない軽い範囲。共有の設定も作らない）
 * - 受け口: 127.0.0.1 だけで待ち受け（0.0.0.0 にしない）、GET の決まったパス（/oauth2callback）と Host（127.0.0.1:<ポート>）だけを受け、
 *   state が違えば断って待ち続け（ほかのページ・古いタブからの呼び出しで止めない）、コードを受け取るか 3 分で閉じる
 * - リモートの窓（VS Code・Kiro の SSH・WSL・Dev Container — Fractal はリモートの機械で動く。D1 の 2026-12-14 の改め）: 受け口は同じく
 *   リモートの機械の 127.0.0.1 だけで待ち、呼ぶ側（gdrive-account — vscode.env.asExternalUri）が手元の PC へ転送した URI を redirect_uri に
 *   する（externalRedirect — VS Code の接続の中の転送。ネットワークに出さない）。受け口はその転送した先の Host（手元の localhost:<ポート>）も
 *   受ける。転送した先が手元の loopback（http の localhost / 127.0.0.1 — Google のデスクトップのアプリのクライアントは loopback しか受けない）
 *   でなければ、ブラウザを開かずに GoogleSignInRemoteWindowError（この窓ではログインできない — 手元の窓でログインする）
 * - クライアント: 設定 fractal.googleDrive.clientId / clientSecret（自分のクライアント）があればそれ、無ければ作るときに入れた Fractal の
 *   クライアント（esbuild.js が環境変数か git に入れないファイルから入れる — リポジトリに番号は書かない）。どちらも無ければ使えない（null）
 * - ログインの情報（refresh token）は SecretStorage だけに入れる（VS Code の SecretStorage・デスクトップ版は safeStorage で暗号化したファイル —
 *   設定・ノートのファイル・ログに出さない）。どのクライアントの token かを一緒に持つ（クライアントを変えたらログインし直す）
 *
 * Google のライブラリは OAuth2Client だけを読む（index は gcp-metadata などを連れてきて大きい — TC-SDK-32）。HTTP は Node の fetch
 * （fetchImplementation — esbuild.js は gaxios の node-fetch をバンドルに入れない）。
 */
import * as crypto from 'crypto';
import * as http from 'http';
import type { AddressInfo } from 'net';
import { OAuth2Client, CodeChallengeMethod } from 'google-auth-library/build/src/auth/oauth2client';

/** 許可の範囲（Fractal が作ったファイルだけ） */
export const GDRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
/** 受け口が待つ時間（コードを受け取るか、これで閉じる） */
export const SIGN_IN_TIMEOUT_MS = 3 * 60 * 1000;
/** 受け口のパス（これ以外は 404） */
export const REDIRECT_PATH = '/oauth2callback';
/** SecretStorage の鍵（値は StoredGoogleSignIn の JSON） */
export const GDRIVE_SECRET_KEY = 'fractal.googleDrive.signIn';
/** token の交換・更新・取り消しの時間の上限 */
const TOKEN_TIMEOUT_MS = 30_000;

// 作るときに esbuild.js が入れる（環境変数 FRACTAL_GOOGLE_CLIENT_ID / FRACTAL_GOOGLE_CLIENT_SECRET か git に入れない .fractal-google-client.json）。
// unit・tsc では無い（typeof で確かめる）
declare const __FRACTAL_GOOGLE_CLIENT_ID__: string | undefined;
declare const __FRACTAL_GOOGLE_CLIENT_SECRET__: string | undefined;

export interface GoogleClientConfig {
    clientId: string;
    /** デスクトップのアプリのクライアントの鍵（Google の決まりで秘密として扱わないもの — それでもリポジトリには書かない） */
    clientSecret?: string;
    /** settings = 設定に入れた自分のクライアント / fractal = この版に入れた Fractal のクライアント */
    source: 'settings' | 'fractal';
}

/** この版に入れた Fractal のクライアント（入っていなければ空） */
export function bundledGoogleClient(): { clientId: string; clientSecret: string } {
    const id = typeof __FRACTAL_GOOGLE_CLIENT_ID__ === 'string' ? __FRACTAL_GOOGLE_CLIENT_ID__ : '';
    const secret = typeof __FRACTAL_GOOGLE_CLIENT_SECRET__ === 'string' ? __FRACTAL_GOOGLE_CLIENT_SECRET__ : '';
    return { clientId: id.trim(), clientSecret: secret.trim() };
}

/**
 * 使うクライアント: 設定の clientId があれば自分のクライアント（clientSecret も設定から）、無ければこの版の Fractal のクライアント、
 * どちらも無ければ null（この版では Google Drive 同期は使えない — 自分のクライアントを設定に入れると使える）
 */
export function resolveGoogleClient(
    settings: { clientId?: unknown; clientSecret?: unknown },
    bundled: { clientId: string; clientSecret: string } = bundledGoogleClient(),
): GoogleClientConfig | null {
    const ownId = typeof settings.clientId === 'string' ? settings.clientId.trim() : '';
    if (ownId) {
        const ownSecret = typeof settings.clientSecret === 'string' ? settings.clientSecret.trim() : '';
        return { clientId: ownId, clientSecret: ownSecret || undefined, source: 'settings' };
    }
    if (bundled.clientId) { return { clientId: bundled.clientId, clientSecret: bundled.clientSecret || undefined, source: 'fractal' }; }
    return null;
}

/** OAuth の端点（unit は偽の token の端点を渡す — 本物の Google には出ない） */
export interface OAuthEndpoints {
    authUrl?: string;
    tokenUrl?: string;
    revokeUrl?: string;
}

export interface OAuthClientOptions {
    endpoints?: OAuthEndpoints;
    /** 既定は globalThis.fetch */
    fetch?: typeof fetch;
}

/** Google の公式の OAuth2Client（HTTP は Node の fetch。端点は unit が差し替える） */
export function createOAuthClient(client: GoogleClientConfig, o: OAuthClientOptions = {}): OAuth2Client {
    const endpoints: Record<string, string> = {};
    if (o.endpoints?.authUrl) { endpoints.oauth2AuthBaseUrl = o.endpoints.authUrl; }
    if (o.endpoints?.tokenUrl) { endpoints.oauth2TokenUrl = o.endpoints.tokenUrl; }
    if (o.endpoints?.revokeUrl) { endpoints.oauth2RevokeUrl = o.endpoints.revokeUrl; }
    const fetchImpl = o.fetch || ((url: string | URL | Request, init?: RequestInit) => fetch(url, init));
    return new OAuth2Client({
        clientId: client.clientId,
        clientSecret: client.clientSecret,
        endpoints,
        transporterOptions: { fetchImplementation: fetchImpl as never, timeout: TOKEN_TIMEOUT_MS },
    });
}

// ────────────────────────────────────────────────
// ログイン（ブラウザ + 127.0.0.1 の受け口）
// ────────────────────────────────────────────────

/** 3 分のうちにコードが来なかった（受け口は閉じた） */
export class GoogleSignInTimeoutError extends Error {
    constructor() {
        super('Google sign-in timed out');
        this.name = 'GoogleSignInTimeoutError';
    }
}

/** 取り消した（進捗の取り消しのボタン） */
export class GoogleSignInCancelledError extends Error {
    constructor() {
        super('Google sign-in was cancelled');
        this.name = 'GoogleSignInCancelledError';
    }
}

/** Google の画面で断った・失敗した（error = Google の error の値 — access_denied など） */
export class GoogleSignInDeniedError extends Error {
    constructor(readonly error: string) {
        super(`Google sign-in was not completed: ${error}`);
        this.name = 'GoogleSignInDeniedError';
    }
}

/** Drive の許可（drive.file）を外してログインした・refresh token が来なかった */
export class GoogleSignInScopeError extends Error {
    constructor(why: string) {
        super(why);
        this.name = 'GoogleSignInScopeError';
    }
}

/** ブラウザを開けなかった */
export class GoogleSignInBrowserError extends Error {
    constructor() {
        super('Could not open the browser for Google sign-in');
        this.name = 'GoogleSignInBrowserError';
    }
}

/**
 * リモートの窓で、受け口を手元の PC の loopback（http の localhost / 127.0.0.1）へ転送できなかった（ブラウザで開く VS Code・転送の URL が
 * https の公開の名前になる環境など — Google のデスクトップのアプリのクライアントは loopback の redirect しか受けない）。ブラウザは開いていない
 */
export class GoogleSignInRemoteWindowError extends Error {
    constructor() {
        super('Google sign-in is not possible in this window (the sign-in answer cannot be forwarded to this computer)');
        this.name = 'GoogleSignInRemoteWindowError';
    }
}

/**
 * 転送した redirect（externalRedirect が返した URI）を確かめる: http・loopback の名前（localhost / 127.0.0.1）・決まったパス・ポートあり・
 * query / fragment / 利用者名なし。使えれば redirect_uri の文字列と、受け口が受ける Host（host:port — 小文字）。使えなければ null
 */
export function checkForwardedRedirect(uri: string): { redirectUri: string; host: string } | null {
    let u: URL;
    try { u = new URL(uri); } catch { return null; }
    if (u.protocol !== 'http:' || (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost')) { return null; }
    if (!u.port || u.username || u.password || u.search || u.hash || u.pathname !== REDIRECT_PATH) { return null; }
    const host = `${u.hostname}:${u.port}`.toLowerCase();
    return { redirectUri: `http://${host}${REDIRECT_PATH}`, host };
}

/** ログインの情報が使えない（取り消された・期限が切れた — invalid_grant）。ログインし直す */
export class GoogleAuthExpiredError extends Error {
    constructor() {
        super('The Google sign-in has expired or was revoked');
        this.name = 'GoogleAuthExpiredError';
    }
}

export interface SignInOptions extends OAuthClientOptions {
    client: GoogleClientConfig;
    /** ブラウザで URL を開く（VS Code = env.openExternal・デスクトップ版 = OS のブラウザ）。開けなければ false */
    openBrowser(url: string): Promise<boolean>;
    /** 待つ時間（既定 3 分） */
    timeoutMs?: number;
    /** 取り消し */
    signal?: AbortSignal;
    /** 受け取ったあとにブラウザのタブに出す文（i18n — 呼ぶ側が渡す） */
    pages?: { done: string; failed: string };
    /** 受け口が開いた（unit — ポートを知る） */
    onListening?(port: number): void;
    /**
     * リモートの窓: 受け口の URI（`http://127.0.0.1:<ポート>/oauth2callback`）を手元の PC から届く URI にする（VS Code = env.asExternalUri）。
     * 無ければ受け口の URI のまま（手元の窓・デスクトップ版）。返した URI が手元の loopback でなければ GoogleSignInRemoteWindowError
     */
    externalRedirect?(localRedirectUri: string): Promise<string>;
}

export interface SignInResult {
    refreshToken: string;
    accessToken: string | null;
    expiryDate: number | null;
    scope: string;
}

/** 同じ長さの文字列を時間の差を出さずに比べる（state） */
function sameSecret(a: string, b: string): boolean {
    const x = Buffer.from(a, 'utf8'), y = Buffer.from(b, 'utf8');
    return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function escapeHtml(s: string): string {
    return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as Record<string, string>)[c]);
}

/** ブラウザに返すページ（外のものを読まない・script なし） */
function respond(res: http.ServerResponse, status: number, text: string): void {
    const body = `<!doctype html><html><head><meta charset="utf-8"><title>Fractal</title></head><body><p>${escapeHtml(text)}</p></body></html>`;
    res.writeHead(status, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': "default-src 'none'",
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
        Connection: 'close',
    });
    res.end(body);
}

/** 受け口を閉じる（新しくつなげなくする。返しているページは届けてから、残った接続は 1 秒で切る） */
function closeServer(server: http.Server): void {
    const s = server as http.Server & { closeIdleConnections?: () => void; closeAllConnections?: () => void };
    try { s.close(); } catch { /* もう閉じた */ }
    try { s.closeIdleConnections?.(); } catch { /* 古い Node */ }
    const t = setTimeout(() => { try { s.closeAllConnections?.(); } catch { /* 古い Node */ } }, 1000);
    t.unref?.();
}

/**
 * ブラウザで Google にログインして refresh token を受け取る（PKCE・state・127.0.0.1 の受け口・3 分 — 冒頭）。token は返すだけ（保存は呼ぶ側 —
 * SecretStorage）。URL・コード・token はログに出さない
 */
export async function signInWithBrowser(o: SignInOptions): Promise<SignInResult> {
    if (o.signal?.aborted) { throw new GoogleSignInCancelledError(); }
    const oauth = createOAuthClient(o.client, o);
    const { codeVerifier, codeChallenge } = await oauth.generateCodeVerifierAsync();
    const state = crypto.randomBytes(32).toString('hex');
    const pages = o.pages || { done: 'Signed in. You can close this tab.', failed: 'Sign-in failed. You can close this tab.' };

    const server = http.createServer();
    server.on('clientError', (_e, socket) => { try { socket.destroy(); } catch { /* もう無い */ } });
    await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        // 自分の PC の中だけ（127.0.0.1）・その場で選んだポート
        server.listen(0, '127.0.0.1', () => {
            server.off('error', reject);
            resolve();
        });
    });
    const port = (server.address() as AddressInfo).port;
    const localRedirect = `http://127.0.0.1:${port}${REDIRECT_PATH}`;
    let redirectUri = localRedirect;
    // 受ける Host（自分の受け口 — リモートの窓では手元の PC へ転送した先も）
    const acceptHosts = new Set<string>([`127.0.0.1:${port}`]);
    let code: string;
    try {
        o.onListening?.(port);
        if (o.externalRedirect) {
            // リモートの窓: 手元の PC へ転送した URI を redirect_uri に（転送した先が手元の loopback でなければブラウザを開かずに止める）
            let forwarded: { redirectUri: string; host: string } | null = null;
            try { forwarded = checkForwardedRedirect(await o.externalRedirect(localRedirect)); } catch { forwarded = null; }
            if (!forwarded) { throw new GoogleSignInRemoteWindowError(); }
            redirectUri = forwarded.redirectUri;
            acceptHosts.add(forwarded.host);
        }
        if (o.signal?.aborted) { throw new GoogleSignInCancelledError(); }
        code = await new Promise<string>((resolve, reject) => {
            const timer = setTimeout(() => reject(new GoogleSignInTimeoutError()), o.timeoutMs ?? SIGN_IN_TIMEOUT_MS);
            const onAbort = () => reject(new GoogleSignInCancelledError());
            o.signal?.addEventListener('abort', onAbort, { once: true });
            const done = (fn: () => void) => {
                clearTimeout(timer);
                o.signal?.removeEventListener('abort', onAbort);
                fn();
            };
            server.on('request', (req, res) => {
                // 決まったパス・GET・Host が自分の受け口（リモートの窓では転送した先も）のときだけ（DNS rebinding・ほかのページからの呼び出しを受けない）
                if (req.method !== 'GET' || !acceptHosts.has(String(req.headers.host || '').toLowerCase())) {
                    res.writeHead(400, { Connection: 'close' });
                    res.end();
                    return;
                }
                let url: URL;
                try { url = new URL(req.url || '/', `http://127.0.0.1:${port}`); } catch { url = new URL(`http://127.0.0.1:${port}/`); }
                if (url.pathname !== REDIRECT_PATH) {
                    res.writeHead(404, { Connection: 'close' });
                    res.end();
                    return;
                }
                const got = url.searchParams.get('state') || '';
                if (!sameSecret(got, state)) {
                    // state が違う（古いタブ・ほかから） — 断って、本物の返事を待ち続ける
                    respond(res, 400, pages.failed);
                    return;
                }
                const error = url.searchParams.get('error');
                if (error) {
                    respond(res, 200, pages.failed);
                    done(() => reject(new GoogleSignInDeniedError(error.slice(0, 100))));
                    return;
                }
                const c = url.searchParams.get('code') || '';
                if (!c || c.length > 4096) {
                    respond(res, 400, pages.failed);
                    done(() => reject(new GoogleSignInDeniedError('no_code')));
                    return;
                }
                respond(res, 200, pages.done);
                done(() => resolve(c));
            });
            o.openBrowser(oauth.generateAuthUrl({
                access_type: 'offline',
                prompt: 'consent',
                scope: [GDRIVE_SCOPE],
                state,
                code_challenge_method: CodeChallengeMethod.S256,
                code_challenge: codeChallenge,
                redirect_uri: redirectUri,
            })).then((ok) => { if (!ok) { done(() => reject(new GoogleSignInBrowserError())); } }, () => done(() => reject(new GoogleSignInBrowserError())));
        });
    } finally {
        closeServer(server);
    }
    // コードを token に換える（PKCE の検証子を送る）
    const { tokens } = await oauth.getToken({ code, codeVerifier, redirect_uri: redirectUri });
    const scope = typeof tokens.scope === 'string' ? tokens.scope : '';
    if (!tokens.refresh_token) { throw new GoogleSignInScopeError('Google did not return a refresh token'); }
    if (scope && !scope.split(/\s+/).includes(GDRIVE_SCOPE)) {
        // 同意の画面で Drive の許可を外した — この token では同期できない（取り消して止める）
        await oauth.revokeToken(tokens.refresh_token).catch(() => undefined);
        throw new GoogleSignInScopeError('Google Drive access was not granted');
    }
    return {
        refreshToken: tokens.refresh_token,
        accessToken: tokens.access_token || null,
        expiryDate: typeof tokens.expiry_date === 'number' ? tokens.expiry_date : null,
        scope: scope || GDRIVE_SCOPE,
    };
}

/** ログアウト: Google に取り消しを送る（失敗したら投げる — 呼ぶ側は手元の情報を消してから知らせる） */
export async function revokeGoogleToken(client: GoogleClientConfig, token: string, o: OAuthClientOptions = {}): Promise<void> {
    await createOAuthClient(client, o).revokeToken(token);
}

function isInvalidGrant(e: unknown): boolean {
    const data = (e as { response?: { data?: { error?: unknown } } } | null)?.response?.data;
    return (!!data && data.error === 'invalid_grant') || (e instanceof Error && /invalid_grant/.test(e.message));
}

/** access token の口（refresh token から OAuth2Client が取り、期限が来たら更新する — gdrive-api の AccessTokenSource） */
export class GoogleTokenSource {
    private readonly oauth: OAuth2Client;

    constructor(client: GoogleClientConfig, private readonly refreshToken: string, o: OAuthClientOptions = {}) {
        this.oauth = createOAuthClient(client, o);
        this.oauth.setCredentials({ refresh_token: refreshToken });
    }

    async token(): Promise<string> {
        let r;
        try {
            r = await this.oauth.getAccessToken();
        } catch (e) {
            if (isInvalidGrant(e)) { throw new GoogleAuthExpiredError(); }
            throw e;
        }
        if (!r.token) { throw new GoogleAuthExpiredError(); }
        return r.token;
    }

    /** 持っている access token を捨てる（Drive が 401 を返した — 次の token() で更新する） */
    invalidate(): void {
        this.oauth.setCredentials({ refresh_token: this.refreshToken });
    }
}

// ────────────────────────────────────────────────
// ログインの情報（SecretStorage だけ）
// ────────────────────────────────────────────────

/** SecretStorage（VS Code の context.secrets・デスクトップ版の shim の secrets）の使う所 */
export interface SecretStore {
    get(key: string): PromiseLike<string | undefined>;
    store(key: string, value: string): PromiseLike<void>;
    delete(key: string): PromiseLike<void>;
}

export interface StoredGoogleSignIn {
    v: 1;
    /** どのクライアントの token か（クライアントを変えたら使わない） */
    clientId: string;
    refreshToken: string;
    scope: string;
    /** ログインしたアカウント（画面に出す — Drive の about） */
    account?: { email?: string; name?: string };
}

/** 保存したログインの情報（無い・壊れている・ほかのクライアントのもの = null） */
export async function readStoredSignIn(secrets: SecretStore, clientId: string): Promise<StoredGoogleSignIn | null> {
    let raw: string | undefined;
    try { raw = await secrets.get(GDRIVE_SECRET_KEY); } catch { return null; }
    if (!raw) { return null; }
    try {
        const v = JSON.parse(raw) as StoredGoogleSignIn;
        if (!v || v.v !== 1 || typeof v.refreshToken !== 'string' || !v.refreshToken || v.clientId !== clientId) { return null; }
        return v;
    } catch {
        return null;
    }
}

export async function storeSignIn(secrets: SecretStore, v: StoredGoogleSignIn): Promise<void> {
    await secrets.store(GDRIVE_SECRET_KEY, JSON.stringify(v));
}

export async function clearStoredSignIn(secrets: SecretStore): Promise<void> {
    await secrets.delete(GDRIVE_SECRET_KEY);
}

/** 保存したログインの情報（クライアントを問わない — ログアウトで取り消す token を探す） */
export async function readAnyStoredSignIn(secrets: SecretStore): Promise<StoredGoogleSignIn | null> {
    let raw: string | undefined;
    try { raw = await secrets.get(GDRIVE_SECRET_KEY); } catch { return null; }
    if (!raw) { return null; }
    try {
        const v = JSON.parse(raw) as StoredGoogleSignIn;
        return v && v.v === 1 && typeof v.refreshToken === 'string' && v.refreshToken ? v : null;
    } catch {
        return null;
    }
}
