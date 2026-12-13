/**
 * gdrive-auth — Google のログイン（spec 20261214-0000-gdrive-sync D1・D2 / ADR-0020）
 *
 * 本物の Google には出ない: 偽の token の端点（この試験が 127.0.0.1 に立てる — token・revoke）を google-auth-library の OAuth2Client の
 * endpoints に渡し、ブラウザは偽物（認可の URL を読んで、受け口へコードを返す）。Drive の about は test/utils/fake-drive.ts。
 *
 * GDS-AC-2: 受け口は 127.0.0.1 だけ（その場で選んだポート）・決まったパスと Host・state が違えば断って待ち続ける・3 分で閉じる（試験は短く）・
 *           取り消しで閉じる・PKCE（S256 — token の端点が検証子を確かめる）・許可は drive.file だけ。ログインの情報は SecretStorage だけ
 *           （設定・globalState・ファイル・ログに出ない）・ログアウトで Google に取り消しを送って消す（送れなくても手元は消す）・取り消された
 *           token は「ログインし直す」。クライアントが無い版は使えない旨・自分のクライアント（設定）で使える。デスクトップ版の secrets は
 *           safeStorage の暗号で userData に残り、起動し直しても残る（平文で書かない・暗号が使えなければメモリだけ）
 */
import { test, expect } from '@playwright/test';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import {
    signInWithBrowser,
    revokeGoogleToken,
    resolveGoogleClient,
    bundledGoogleClient,
    GoogleTokenSource,
    GoogleSignInTimeoutError,
    GoogleSignInCancelledError,
    GoogleSignInDeniedError,
    GoogleSignInScopeError,
    GoogleSignInRemoteWindowError,
    GoogleAuthExpiredError,
    checkForwardedRedirect,
    readStoredSignIn,
    storeSignIn,
    GDRIVE_SCOPE,
    GDRIVE_SECRET_KEY,
    SIGN_IN_TIMEOUT_MS,
    REDIRECT_PATH,
    type GoogleClientConfig,
} from '../../src/gdrive-oauth';
import { gdriveErrorText, GDriveUnavailableError, GDriveNotSignedInError } from '../../src/notes-gdrive-sync';
import { FakeDrive } from '../utils/fake-drive';
import { initLocale, t } from '../../src/i18n/messages';
import { createVscodeShim, createHeadlessHost, type SecretCipherAdapter } from '../../electron/src/vscode-shim/index';

const ROOT = path.resolve(__dirname, '../..');
const SRC_PREFIX = path.join(ROOT, 'src') + path.sep;
initLocale('en', 'en');

const tmpRoots: string[] = [];
function mkTmp(tag: string): string {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), `gdauth-${tag}-`));
    tmpRoots.push(d);
    return d;
}
test.afterAll(() => {
    for (const d of tmpRoots) fs.rmSync(d, { recursive: true, force: true });
});

const b64url = (b: Buffer) => b.toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');

/** 偽の Google の token・revoke の端点（127.0.0.1 — PKCE の検証子・クライアント・redirect_uri を確かめる） */
class FakeGoogleOAuth {
    readonly clientId = 'test-client.apps.googleusercontent.com';
    readonly clientSecret = 'test-desktop-secret';
    base = '';
    private server: http.Server | null = null;
    private seq = 0;
    /** 認可の画面で発行したコード → その時の code_challenge・redirect_uri */
    readonly codes = new Map<string, { challenge: string; redirectUri: string }>();
    readonly refreshTokens = new Set<string>();
    readonly revoked: string[] = [];
    readonly tokenForms: URLSearchParams[] = [];
    /** 返す許可の範囲（同意の画面で Drive を外したら空） */
    grantScope = GDRIVE_SCOPE;
    failRevoke = false;

    get client(): GoogleClientConfig {
        return { clientId: this.clientId, clientSecret: this.clientSecret, source: 'settings' };
    }

    get endpoints() {
        return { tokenUrl: `${this.base}/token`, revokeUrl: `${this.base}/revoke`, authUrl: 'https://accounts.example.test/o/oauth2/v2/auth' };
    }

    async start(): Promise<void> {
        this.server = http.createServer((req, res) => {
            const chunks: Buffer[] = [];
            req.on('data', (c) => chunks.push(c));
            req.on('end', () => this.handle(req, Buffer.concat(chunks).toString('utf8'), res));
        });
        await new Promise<void>((r) => this.server!.listen(0, '127.0.0.1', () => r()));
        this.base = `http://127.0.0.1:${(this.server.address() as net.AddressInfo).port}`;
    }

    async stop(): Promise<void> {
        await new Promise<void>((r) => this.server ? this.server.close(() => r()) : r());
    }

    /** 認可の画面: URL の中身を確かめて、受け口へ返すコードを発行する */
    authorize(authUrl: string): { code: string; params: URLSearchParams } {
        const params = new URL(authUrl).searchParams;
        const code = `code-${++this.seq}`;
        this.codes.set(code, { challenge: params.get('code_challenge') || '', redirectUri: params.get('redirect_uri') || '' });
        return { code, params };
    }

    private json(res: http.ServerResponse, status: number, obj: unknown): void {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(obj));
    }

    private handle(req: http.IncomingMessage, body: string, res: http.ServerResponse): void {
        const u = new URL(req.url || '/', this.base);
        if (req.method === 'POST' && u.pathname === '/revoke') {
            if (this.failRevoke) { this.json(res, 503, { error: 'unavailable' }); return; }
            const tok = u.searchParams.get('token') || '';
            this.revoked.push(tok);
            this.refreshTokens.delete(tok);
            this.json(res, 200, {});
            return;
        }
        if (req.method !== 'POST' || u.pathname !== '/token') { this.json(res, 404, { error: 'not_found' }); return; }
        const f = new URLSearchParams(body);
        this.tokenForms.push(f);
        if (f.get('client_id') !== this.clientId || f.get('client_secret') !== this.clientSecret) { this.json(res, 401, { error: 'invalid_client' }); return; }
        if (f.get('grant_type') === 'authorization_code') {
            const c = this.codes.get(f.get('code') || '');
            const verifier = f.get('code_verifier') || '';
            if (!c || c.redirectUri !== f.get('redirect_uri') || b64url(crypto.createHash('sha256').update(verifier).digest()) !== c.challenge) {
                this.json(res, 400, { error: 'invalid_grant', error_description: 'bad code / verifier' });
                return;
            }
            this.codes.delete(f.get('code') || '');
            const rt = `refresh-${++this.seq}`;
            this.refreshTokens.add(rt);
            this.json(res, 200, { access_token: `access-${this.seq}`, refresh_token: rt, expires_in: 3599, scope: this.grantScope, token_type: 'Bearer' });
            return;
        }
        if (f.get('grant_type') === 'refresh_token') {
            const rt = f.get('refresh_token') || '';
            if (!this.refreshTokens.has(rt)) { this.json(res, 400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }); return; }
            this.json(res, 200, { access_token: `access-${++this.seq}`, expires_in: 3599, scope: GDRIVE_SCOPE, token_type: 'Bearer' });
            return;
        }
        this.json(res, 400, { error: 'unsupported_grant_type' });
    }
}

/** ブラウザの代わりに受け口へ GET する（Host は Node が 127.0.0.1:<port> にする） */
function browserGet(target: string, opts: { method?: string; host?: string } = {}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
    return new Promise((resolve, reject) => {
        const u = new URL(target);
        const req = http.request({ host: u.hostname, port: Number(u.port), path: u.pathname + u.search, method: opts.method || 'GET', headers: opts.host ? { host: opts.host } : undefined }, (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => resolve({ status: res.statusCode || 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
        });
        req.on('error', reject);
        req.end();
    });
}

/** host:port につながるか（つながれば true） */
function canConnect(host: string, port: number): Promise<boolean> {
    return new Promise((resolve) => {
        const s = net.connect({ host, port });
        s.once('connect', () => { s.destroy(); resolve(true); });
        s.once('error', () => resolve(false));
        s.setTimeout(1500, () => { s.destroy(); resolve(false); });
    });
}

function lanIPv4(): string | null {
    for (const list of Object.values(os.networkInterfaces())) {
        for (const a of list || []) { if (a.family === 'IPv4' && !a.internal) return a.address; }
    }
    return null;
}

test.describe('GDS-AC-2 ログイン（偽の token の端点・偽のブラウザ）', () => {
    let g: FakeGoogleOAuth;
    test.beforeEach(async () => {
        g = new FakeGoogleOAuth();
        await g.start();
    });
    test.afterEach(async () => {
        await g.stop();
    });

    test('GDS-AC-2 PKCE（S256 — token の端点が検証子を確かめる）・state・許可は drive.file だけ・受け口は 127.0.0.1 の決まったパス。受け取ったら CSP 付きのページを返して受け口を閉じる', async () => {
        let port = 0;
        let page: { status: number; headers: http.IncomingHttpHeaders; body: string } | null = null;
        let params: URLSearchParams | null = null;
        const result = await signInWithBrowser({
            client: g.client, endpoints: g.endpoints,
            pages: { done: 'DONE <page>', failed: 'FAILED' },
            onListening: (p) => { port = p; },
            openBrowser: async (authUrl) => {
                const a = g.authorize(authUrl);
                params = a.params;
                setImmediate(async () => { page = await browserGet(`${a.params.get('redirect_uri')}?state=${a.params.get('state')}&code=${a.code}&scope=${encodeURIComponent(GDRIVE_SCOPE)}`); });
                return true;
            },
        });
        expect(params!.get('scope')).toBe(GDRIVE_SCOPE);
        expect(params!.get('code_challenge_method')).toBe('S256');
        expect(params!.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(params!.get('state')).toMatch(/^[0-9a-f]{64}$/);
        expect(params!.get('access_type')).toBe('offline');
        expect(params!.get('client_id')).toBe(g.clientId);
        expect(params!.get('redirect_uri')).toBe(`http://127.0.0.1:${port}${REDIRECT_PATH}`);
        expect(new URL(params!.get('redirect_uri')!).hostname).toBe('127.0.0.1');
        // token の端点には PKCE の検証子（code_verifier）を送った
        const form = g.tokenForms.find((f) => f.get('grant_type') === 'authorization_code')!;
        expect(form.get('code_verifier')).toMatch(/^[A-Za-z0-9._~-]{43,128}$/);
        expect(result.refreshToken).toMatch(/^refresh-/);
        expect(result.scope).toBe(GDRIVE_SCOPE);
        await expect.poll(() => page !== null).toBe(true);
        expect(page!.status).toBe(200);
        expect(page!.headers['content-security-policy']).toBe("default-src 'none'");
        expect(page!.body).toContain('DONE &lt;page&gt;');
        // 受け取ったら閉じる
        await expect.poll(() => canConnect('127.0.0.1', port), { timeout: 5000 }).toBe(false);
        // 3 分（既定）
        expect(SIGN_IN_TIMEOUT_MS).toBe(180_000);
    });

    test('GDS-AC-2 受け口は 127.0.0.1 だけで待ち受ける（::1・ほかの口からはつながらない）。決まったパス・GET・自分の Host でなければ断り、state が違えば断って本物の返事を待ち続ける', async () => {
        let port = 0;
        const observed: Record<string, number> = {};
        const done = signInWithBrowser({
            client: g.client, endpoints: g.endpoints,
            pages: { done: 'DONE', failed: 'FAILED' },
            onListening: (p) => { port = p; },
            openBrowser: async (authUrl) => {
                const a = g.authorize(authUrl);
                setImmediate(async () => {
                    const redirect = a.params.get('redirect_uri')!;
                    const base = `http://127.0.0.1:${port}`;
                    observed.loopback = (await canConnect('127.0.0.1', port)) ? 1 : 0;
                    observed.ipv6 = (await canConnect('::1', port)) ? 1 : 0;
                    const lan = lanIPv4();
                    observed.lan = lan ? ((await canConnect(lan, port)) ? 1 : 0) : 0;
                    observed.otherPath = (await browserGet(`${base}/other?state=${a.params.get('state')}&code=${a.code}`)).status;
                    observed.post = (await browserGet(`${redirect}?state=${a.params.get('state')}&code=${a.code}`, { method: 'POST' })).status;
                    observed.badHost = (await browserGet(`${redirect}?state=${a.params.get('state')}&code=${a.code}`, { host: `evil.example:${port}` })).status;
                    observed.badState = (await browserGet(`${redirect}?state=${'0'.repeat(64)}&code=${a.code}`)).status;
                    observed.noState = (await browserGet(`${redirect}?code=${a.code}`)).status;
                    observed.tokenCallsBeforeReal = g.tokenForms.length;
                    observed.real = (await browserGet(`${redirect}?state=${a.params.get('state')}&code=${a.code}`)).status;
                });
                return true;
            },
        });
        const result = await done;
        expect(result.refreshToken).toMatch(/^refresh-/);
        expect(observed).toEqual({ loopback: 1, ipv6: 0, lan: 0, otherPath: 404, post: 400, badHost: 400, badState: 400, noState: 400, tokenCallsBeforeReal: 0, real: 200 });
        // コードの中で待ち受けるのは 127.0.0.1（0.0.0.0・:: にしない）
        const code = fs.readFileSync(path.join(ROOT, 'src', 'gdrive-oauth.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map((l) => l.replace(/\/\/.*$/, '')).join('\n');
        expect(code).toMatch(/server\.listen\(0, '127\.0\.0\.1'/);
        expect(code).not.toMatch(/0\.0\.0\.0|'::'|listen\(\s*0\s*\)/);
    });

    test('GDS-AC-2 コードが来なければ時間切れで閉じる（既定 3 分 — 試験は短く）・取り消しのボタンでも閉じる・Google の画面で断ったら止める', async () => {
        let port = 0;
        const e1 = await signInWithBrowser({
            client: g.client, endpoints: g.endpoints, timeoutMs: 200,
            onListening: (p) => { port = p; },
            openBrowser: async () => true,
        }).catch((e) => e);
        expect(e1).toBeInstanceOf(GoogleSignInTimeoutError);
        expect(await canConnect('127.0.0.1', port)).toBe(false);
        // 取り消し
        const ac = new AbortController();
        const p2 = signInWithBrowser({ client: g.client, endpoints: g.endpoints, signal: ac.signal, onListening: (p) => { port = p; }, openBrowser: async () => true });
        await new Promise((r) => setTimeout(r, 100));
        ac.abort();
        expect(await p2.catch((e) => e)).toBeInstanceOf(GoogleSignInCancelledError);
        expect(await canConnect('127.0.0.1', port)).toBe(false);
        // Google の画面で断った（error=access_denied）
        const e3 = await signInWithBrowser({
            client: g.client, endpoints: g.endpoints,
            openBrowser: async (authUrl) => {
                const a = g.authorize(authUrl);
                setImmediate(() => { void browserGet(`${a.params.get('redirect_uri')}?state=${a.params.get('state')}&error=access_denied`); });
                return true;
            },
        }).catch((e) => e);
        expect(e3).toBeInstanceOf(GoogleSignInDeniedError);
        expect((e3 as GoogleSignInDeniedError).error).toBe('access_denied');
        expect(g.tokenForms.length).toBe(0);
    });

    test('GDS-AC-2 同意の画面で Drive の許可を外した（scope に drive.file が無い）なら止めて、もらった token は取り消す', async () => {
        g.grantScope = 'openid';
        const e = await signInWithBrowser({
            client: g.client, endpoints: g.endpoints,
            openBrowser: async (authUrl) => {
                const a = g.authorize(authUrl);
                setImmediate(() => { void browserGet(`${a.params.get('redirect_uri')}?state=${a.params.get('state')}&code=${a.code}`); });
                return true;
            },
        }).catch((x) => x);
        expect(e).toBeInstanceOf(GoogleSignInScopeError);
        expect(g.revoked.length).toBe(1);
        expect(g.revoked[0]).toMatch(/^refresh-/);
    });

    test('GDS-AC-2 access token は refresh token から偽の端点で取り、ログアウト（取り消し）のあとは invalid_grant —「ログインし直す」（GoogleAuthExpiredError）', async () => {
        g.refreshTokens.add('refresh-known');
        const src = new GoogleTokenSource(g.client, 'refresh-known', { endpoints: g.endpoints });
        expect(await src.token()).toMatch(/^access-/);
        await revokeGoogleToken(g.client, 'refresh-known', { endpoints: g.endpoints });
        expect(g.revoked).toEqual(['refresh-known']);
        const after = new GoogleTokenSource(g.client, 'refresh-known', { endpoints: g.endpoints });
        const e = await after.token().catch((x) => x);
        expect(e).toBeInstanceOf(GoogleAuthExpiredError);
        expect(gdriveErrorText(e, t)).toBe(t('gdriveSignInExpired'));
    });

    test('GDS-AC-2 クライアント: 設定の自分のクライアントがあればそれ、無ければこの版に入れた Fractal のクライアント、どちらも無ければ使えない（使えない旨の文）。unit の版には入っていない', () => {
        expect(resolveGoogleClient({}, { clientId: '', clientSecret: '' })).toBeNull();
        expect(resolveGoogleClient({ clientId: '  ' }, { clientId: '', clientSecret: '' })).toBeNull();
        expect(resolveGoogleClient({}, { clientId: 'fractal-id', clientSecret: 'fractal-secret' })).toEqual({ clientId: 'fractal-id', clientSecret: 'fractal-secret', source: 'fractal' });
        expect(resolveGoogleClient({ clientId: ' own-id ', clientSecret: ' own-secret ' }, { clientId: 'fractal-id', clientSecret: 'fractal-secret' }))
            .toEqual({ clientId: 'own-id', clientSecret: 'own-secret', source: 'settings' });
        // 番号はリポジトリに書かない（esbuild.js が作るときに入れる — unit・tsc では空）
        expect(bundledGoogleClient()).toEqual({ clientId: '', clientSecret: '' });
        expect(gdriveErrorText(new GDriveUnavailableError(), t)).toBe(t('gdriveNotAvailable'));
        expect(t('gdriveNotAvailable')).toContain('fractal.googleDrive.clientId');
        expect(gdriveErrorText(new GDriveNotSignedInError(), t)).toBe(t('gdriveNeedsSignIn'));
        const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
        const cat = pkg.contributes.configuration.find((c: any) => c.id === 'fractal.googleDrive');
        expect(Object.keys(cat.properties)).toEqual(['fractal.googleDrive.clientId', 'fractal.googleDrive.clientSecret']);
        for (const k of Object.keys(cat.properties)) expect(cat.properties[k]).toMatchObject({ type: 'string', default: '', scope: 'application' });
        // リポジトリに Google のクライアントの番号を書いていない（*.apps.googleusercontent.com・GOCSPX- の鍵）
        for (const f of ['esbuild.js', 'package.json', 'src/gdrive-oauth.ts', 'src/gdrive-account.ts', 'electron/package.json', 'electron/electron-builder.config.js']) {
            const text = fs.readFileSync(path.join(ROOT, f), 'utf8');
            expect(text, f).not.toMatch(/[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com|GOCSPX-/);
        }
        expect(fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8')).toMatch(/^\.fractal-google-client\.json$/m);
        expect(fs.readFileSync(path.join(ROOT, '.vscodeignore'), 'utf8')).toMatch(/^\.fractal-google-client\.json$/m);
    });
});

// ────────────────────────────────────────────────
// host（GoogleDriveAccount — 偽の vscode・偽の SecretStorage）
// ────────────────────────────────────────────────

function purgeSrc(): void {
    for (const k of Object.keys(require.cache)) { if (k.startsWith(SRC_PREFIX)) { delete require.cache[k]; } }
}

function makeVscode(config: Record<string, unknown>) {
    const D = { dispose: () => undefined };
    const h: any = { messages: [] as Array<{ level: string; text: string }>, settingsWrites: [] as unknown[], stateWrites: [] as unknown[], opener: null as null | ((u: string) => void) };
    class Emitter<T> {
        private readonly ls: Array<(e: T) => void> = [];
        event = (l: (e: T) => void) => { this.ls.push(l); return D; };
        fire(e: T): void { for (const l of this.ls.slice()) l(e); }
        dispose(): void { this.ls.length = 0; }
    }
    const say = (level: string) => (m: unknown) => { h.messages.push({ level, text: String(m) }); return Promise.resolve(undefined); };
    h.vscode = {
        Uri: { parse: (s: string) => ({ toString: () => s }) },
        workspace: {
            getConfiguration: () => ({ get: (k: string, d?: unknown) => (Object.prototype.hasOwnProperty.call(config, k) ? config[k] : d), update: async (...a: unknown[]) => { h.settingsWrites.push(a); } }),
        },
        window: {
            showErrorMessage: say('error'), showInformationMessage: say('info'), showWarningMessage: say('warning'),
            withProgress: async (_o: unknown, task: (p: unknown, tk: unknown) => unknown) => task({ report: () => undefined }, { isCancellationRequested: false, onCancellationRequested: () => D }),
        },
        env: { openExternal: async (u: { toString(): string }) => { if (h.opener) h.opener(u.toString()); return true; } },
        ProgressLocation: { Notification: 15 },
        EventEmitter: Emitter,
    };
    const secretMap = new Map<string, string>();
    h.secretMap = secretMap;
    h.context = {
        secrets: { get: async (k: string) => secretMap.get(k), store: async (k: string, v: string) => { secretMap.set(k, v); }, delete: async (k: string) => { secretMap.delete(k); }, onDidChange: () => D },
        globalState: { get: () => undefined, update: async (...a: unknown[]) => { h.stateWrites.push(a); }, keys: () => [] },
        subscriptions: [] as Array<{ dispose(): void }>,
    };
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Module = require('module');
    const origLoad = Module._load;
    purgeSrc();
    Module._load = function (request: string, ...rest: unknown[]) {
        if (request === 'vscode') { return h.vscode; }
        return origLoad.call(this, request, ...rest);
    };
    h.load = (rel: string) => {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const m = require(rel);
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        require('../../src/i18n/messages').initLocale('en', 'en');
        return m;
    };
    h.dispose = () => { Module._load = origLoad; purgeSrc(); };
    return h;
}

/** console に出たもの（token・コードが出ないことを確かめる） */
function captureConsole(): { lines: string[]; restore(): void } {
    const lines: string[] = [];
    const orig = { log: console.log, warn: console.warn, error: console.error, info: console.info, debug: console.debug };
    for (const k of Object.keys(orig) as Array<keyof typeof orig>) {
        (console as any)[k] = (...a: unknown[]) => { lines.push(a.map((x) => (x instanceof Error ? `${x.message}\n${x.stack}` : typeof x === 'string' ? x : JSON.stringify(x))).join(' ')); };
    }
    return { lines, restore: () => { Object.assign(console, orig); } };
}

/** ディレクトリの下に text を含むファイルがあるか */
function filesContaining(dir: string, needle: string): string[] {
    const out: string[] = [];
    const walk = (d: string) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            const p = path.join(d, e.name);
            if (e.isDirectory()) walk(p);
            else if (e.isFile() && fs.readFileSync(p).includes(needle)) out.push(p);
        }
    };
    walk(dir);
    return out;
}

test.describe('GDS-AC-2 ログインの情報は SecretStorage だけ（host の GoogleDriveAccount）', () => {
    test('GDS-AC-2 ログインで refresh token を SecretStorage にだけ入れ（設定・globalState・ファイル・ログに出ない）、アカウントを出す。ログアウトで Google に取り消しを送って消す。送れなくても手元は消して知らせる。クライアントが無ければ使えない旨', async () => {
        const g = new FakeGoogleOAuth();
        await g.start();
        const drive = new FakeDrive();
        const home = mkTmp('home');
        const prevHome = process.env.HOME;
        process.env.HOME = home;
        const cap = captureConsole();
        const h = makeVscode({ 'googleDrive.clientId': g.clientId, 'googleDrive.clientSecret': g.clientSecret });
        try {
            const { GoogleDriveAccount } = h.load('../../src/gdrive-account');
            // Drive の about は偽の Drive（access token は偽の端点が出す — 偽の Drive は自分の token しか受けないので合わせる）
            const driveFetch = (u: string, init: RequestInit) => {
                const headers = { ...(init.headers as Record<string, string>), authorization: `Bearer ${drive.token}` };
                return drive.fetch(u, { ...init, headers });
            };
            const account = new GoogleDriveAccount(h.context, { oauth: { endpoints: g.endpoints }, driveFetch });
            let issued = '';
            h.opener = (authUrl: string) => {
                const a = g.authorize(authUrl);
                setImmediate(() => { void browserGet(`${a.params.get('redirect_uri')}?state=${a.params.get('state')}&code=${a.code}`); });
            };
            expect(await account.status()).toEqual({ available: true, clientSource: 'settings', signedIn: false, account: null, signingIn: false });
            const st = await account.signIn();
            expect(st).toEqual({ available: true, clientSource: 'settings', signedIn: true, account: { email: 'person@example.com', name: 'Person' }, signingIn: false });
            const stored = JSON.parse(h.secretMap.get(GDRIVE_SECRET_KEY)!);
            issued = stored.refreshToken;
            expect(stored).toEqual({ v: 1, clientId: g.clientId, refreshToken: issued, scope: GDRIVE_SCOPE, account: { email: 'person@example.com', name: 'Person' } });
            expect(await readStoredSignIn(h.context.secrets, g.clientId)).not.toBeNull();
            expect(await readStoredSignIn(h.context.secrets, 'another-client')).toBeNull();   // ほかのクライアントの token は使わない
            expect(h.messages).toEqual([{ level: 'info', text: t('gdriveSignedIn').replace('{account}', 'person@example.com') }]);
            // 設定・globalState・ファイル（HOME・一時フォルダの中）・ログに token は出ない
            expect(h.settingsWrites).toEqual([]);
            expect(h.stateWrites).toEqual([]);
            expect(filesContaining(home, issued)).toEqual([]);
            expect(cap.lines.filter((l) => l.includes(issued) || /access-\d|code-\d/.test(l))).toEqual([]);
            // Drive の口（ログインした token で — 偽の端点で access token に換える）
            const api = await account.api();
            expect((await api.about()).user?.emailAddress).toBe('person@example.com');
            // ログアウト: Google に取り消しを送ってから消す
            const out = await account.signOut();
            expect(out.signedIn).toBe(false);
            expect(g.revoked).toEqual([issued]);
            expect(h.secretMap.has(GDRIVE_SECRET_KEY)).toBe(false);
            expect(h.messages[h.messages.length - 1]).toEqual({ level: 'info', text: t('gdriveSignedOut') });
            expect(await account.api().catch((e: unknown) => (e as Error).name)).toBe('GDriveNotSignedInError');
            // 取り消しを送れなかった（Google が落ちている）— 手元は消して知らせる
            await storeSignIn(h.context.secrets, { v: 1, clientId: g.clientId, refreshToken: 'refresh-x', scope: GDRIVE_SCOPE });
            g.failRevoke = true;
            await account.signOut();
            expect(h.secretMap.has(GDRIVE_SECRET_KEY)).toBe(false);
            expect(h.messages[h.messages.length - 1].level).toBe('warning');
            expect(h.messages[h.messages.length - 1].text).toContain('myaccount.google.com/permissions');
            expect(cap.lines.filter((l) => l.includes('refresh-x'))).toEqual([]);
        } finally {
            cap.restore();
            h.dispose();
            await g.stop();
            if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
        }
        // クライアントが無い版: 使えない旨（ログインしない）
        const h2 = makeVscode({});
        try {
            const { GoogleDriveAccount } = h2.load('../../src/gdrive-account');
            const account = new GoogleDriveAccount(h2.context);
            expect(await account.status()).toEqual({ available: false, clientSource: null, signedIn: false, account: null, signingIn: false });
            expect(account.problem()).toBe(t('gdriveNotAvailable'));
            let opened = false;
            h2.opener = () => { opened = true; };
            await account.signIn();
            expect(opened).toBe(false);
            expect(h2.messages).toEqual([{ level: 'error', text: t('gdriveNotAvailable') }]);
            expect(await account.api().catch((e: unknown) => (e as Error).name)).toBe('GDriveUnavailableError');
        } finally {
            h2.dispose();
        }
    });
});

// ────────────────────────────────────────────────
// デスクトップ版の secrets（electron/src/vscode-shim — safeStorage の暗号で userData に残す）
// ────────────────────────────────────────────────

/** safeStorage の代わり（鍵で XOR して印を付ける — 平文がファイルに出ないことを確かめられる） */
function fakeCipher(opts: { available?: () => boolean } = {}): SecretCipherAdapter & { calls: string[] } {
    const key = crypto.randomBytes(32);
    const keyId = crypto.createHash('sha256').update(key).digest().slice(0, 8);
    const calls: string[] = [];
    const xor = (b: Buffer) => Buffer.from(b.map((x, i) => x ^ key[i % key.length]));
    return {
        calls,
        isAvailable: async () => (opts.available ? opts.available() : true),
        encrypt: async (plain) => { calls.push('encrypt'); return Buffer.concat([keyId, xor(Buffer.from(plain, 'utf8'))]); },
        decrypt: async (data) => {
            calls.push('decrypt');
            // 鍵の違う暗号は読めない（safeStorage と同じく投げる）
            if (!data.slice(0, 8).equals(keyId)) { throw new Error('Error while decrypting the ciphertext'); }
            return { value: xor(data.slice(8)).toString('utf8') };
        },
    };
}

test.describe('GDS-AC-2 デスクトップ版の secrets（起動し直しても残る・平文で書かない）', () => {
    test('GDS-AC-2 desktop: context.secrets は safeStorage の暗号で userData/secrets.json（0600）に残り、起動し直しても読める。ファイルに平文は無い。消せば次の起動でも無い。暗号が使えなければメモリだけ（書かない）。読めない暗号は無いものとして扱う', async () => {
        const ud = mkTmp('userdata');
        const cipher = fakeCipher();
        const SECRET = 'refresh-token-1//abc';
        const boot = (c?: SecretCipherAdapter) => createVscodeShim({ extensionRoot: ROOT, userDataDir: ud, host: createHeadlessHost({ secretCipher: c }) });
        const s1 = boot(cipher);
        const secrets1 = s1.context.secrets as any;
        const changed: string[] = [];
        secrets1.onDidChange((e: { key: string }) => changed.push(e.key));
        await secrets1.store(GDRIVE_SECRET_KEY, SECRET);
        expect(await secrets1.get(GDRIVE_SECRET_KEY)).toBe(SECRET);
        expect(changed).toEqual([GDRIVE_SECRET_KEY]);
        s1.controller.dispose();
        const file = path.join(ud, 'secrets.json');
        expect(fs.existsSync(file)).toBe(true);
        expect(fs.readFileSync(file, 'utf8')).not.toContain(SECRET);
        expect(fs.readFileSync(file, 'utf8')).toContain(GDRIVE_SECRET_KEY);
        if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o777).toBe(0o600);
        // 起動し直す（同じ userData・同じ鍵）
        const s2 = boot(cipher);
        expect(await (s2.context.secrets as any).get(GDRIVE_SECRET_KEY)).toBe(SECRET);
        expect(await (s2.context.secrets as any).keys()).toEqual([GDRIVE_SECRET_KEY]);
        await (s2.context.secrets as any).delete(GDRIVE_SECRET_KEY);
        s2.controller.dispose();
        const s3 = boot(cipher);
        expect(await (s3.context.secrets as any).get(GDRIVE_SECRET_KEY)).toBeUndefined();
        s3.controller.dispose();
        // 読めない暗号（鍵が変わった・ほかの機械）— 無いものとして扱う（落ちない）
        const s4 = boot(cipher);
        await (s4.context.secrets as any).store('k', 'v');
        s4.controller.dispose();
        const s5 = boot(fakeCipher());
        expect(await (s5.context.secrets as any).get('k')).toBeUndefined();
        s5.controller.dispose();
        // 暗号が使えない（Linux の basic_text など）— メモリだけ（ファイルに書かない）
        const ud2 = mkTmp('userdata-nocipher');
        const s6 = createVscodeShim({ extensionRoot: ROOT, userDataDir: ud2, host: createHeadlessHost({ secretCipher: fakeCipher({ available: () => false }) }) });
        await (s6.context.secrets as any).store(GDRIVE_SECRET_KEY, SECRET);
        expect(await (s6.context.secrets as any).get(GDRIVE_SECRET_KEY)).toBe(SECRET);
        s6.controller.dispose();
        expect(fs.existsSync(path.join(ud2, 'secrets.json'))).toBe(false);
        expect(filesContaining(ud2, SECRET)).toEqual([]);
        // 暗号を渡さない（今までの shim と同じ — メモリだけ）
        const ud3 = mkTmp('userdata-none');
        const s7 = createVscodeShim({ extensionRoot: ROOT, userDataDir: ud3, host: createHeadlessHost() });
        await (s7.context.secrets as any).store('a', 'b');
        expect(await (s7.context.secrets as any).get('a')).toBe('b');
        s7.controller.dispose();
        expect(fs.existsSync(path.join(ud3, 'secrets.json'))).toBe(false);
        // デスクトップ版は Electron の safeStorage を渡す（Linux の basic_text は使わない）
        const shell = fs.readFileSync(path.join(ROOT, 'electron', 'src', 'main', 'desktop-shell.ts'), 'utf8');
        expect(shell).toMatch(/secretCipher:\s*\{[\s\S]*safeStorage\.encryptStringAsync[\s\S]*safeStorage\.decryptStringAsync/);
        expect(shell).toMatch(/getSelectedStorageBackend\(\) === 'basic_text'/);
    });
});

// ────────────────────────────────────────────────
// 2026-12-14 のレビュー（D1 の改め — リモートの窓・ログインし直し・ほかのウィンドウ・待っている状態・取り消し）
// ────────────────────────────────────────────────

/** 受け口へ GET する（つなぐのは 127.0.0.1 — VS Code の転送が手元の localhost:<転送先> から渡すのと同じく、Host は転送先のまま） */
function tunnelGet(port: number, target: string): Promise<{ status: number; body: string }> {
    const u = new URL(target);
    return browserGet(`http://127.0.0.1:${port}${u.pathname}${u.search}`, { host: u.host });
}

test.describe('GDS-AC-2 レビュー: リモートの窓・ログインし直し・ほかのウィンドウ・待っている状態・取り消し', () => {
    let g: FakeGoogleOAuth;
    test.beforeEach(async () => {
        g = new FakeGoogleOAuth();
        await g.start();
    });
    test.afterEach(async () => {
        await g.stop();
    });

    test('GDS-AC-2 リモートの窓: 受け口は 127.0.0.1 だけのまま、手元へ転送した URI（externalRedirect — asExternalUri）を redirect_uri にし（認可の URL と token の交換で同じ）、受け口は転送した先の Host も受ける。転送した先が loopback でなければブラウザを開かずに止める', async () => {
        const FWD = 54321;
        let port = 0;
        let params: URLSearchParams | null = null;
        let localSeen = '';
        const observed: Record<string, number> = {};
        const result = await signInWithBrowser({
            client: g.client, endpoints: g.endpoints,
            onListening: (p) => { port = p; },
            externalRedirect: async (local) => { localSeen = local; return `http://localhost:${FWD}${REDIRECT_PATH}`; },
            openBrowser: async (authUrl) => {
                const a = g.authorize(authUrl);
                params = a.params;
                setImmediate(async () => {
                    const q = `?state=${a.params.get('state')}&code=${a.code}`;
                    observed.loopback = (await canConnect('127.0.0.1', port)) ? 1 : 0;
                    observed.lan = lanIPv4() ? ((await canConnect(lanIPv4()!, port)) ? 1 : 0) : 0;
                    observed.otherHost = (await browserGet(`http://127.0.0.1:${port}${REDIRECT_PATH}${q}`, { host: `evil.example:${FWD}` })).status;
                    observed.otherPort = (await browserGet(`http://127.0.0.1:${port}${REDIRECT_PATH}${q}`, { host: `localhost:${FWD + 1}` })).status;
                    observed.forwarded = (await tunnelGet(port, `${a.params.get('redirect_uri')}${q}`)).status;
                });
                return true;
            },
        });
        expect(localSeen).toBe(`http://127.0.0.1:${port}${REDIRECT_PATH}`);
        expect(params!.get('redirect_uri')).toBe(`http://localhost:${FWD}${REDIRECT_PATH}`);
        const form = g.tokenForms.find((f) => f.get('grant_type') === 'authorization_code')!;
        expect(form.get('redirect_uri')).toBe(`http://localhost:${FWD}${REDIRECT_PATH}`);
        expect(result.refreshToken).toMatch(/^refresh-/);
        expect(observed).toEqual({ loopback: 1, lan: 0, otherHost: 400, otherPort: 400, forwarded: 200 });
        // 転送した先が手元の loopback でない（ブラウザで開く VS Code の https の名前など）— ブラウザを開かずに止め、受け口を閉じる
        for (const bad of ['https://abc-54321.app.github.dev/oauth2callback', 'http://10.0.0.5:5000/oauth2callback', 'http://localhost/oauth2callback', 'http://localhost:5000/other']) {
            let opened = false;
            const e = await signInWithBrowser({
                client: g.client, endpoints: g.endpoints, onListening: (p) => { port = p; },
                externalRedirect: async () => bad,
                openBrowser: async () => { opened = true; return true; },
            }).catch((x) => x);
            expect(e, bad).toBeInstanceOf(GoogleSignInRemoteWindowError);
            expect(opened, bad).toBe(false);
            expect(await canConnect('127.0.0.1', port), bad).toBe(false);
        }
        expect(checkForwardedRedirect(`http://127.0.0.1:4567${REDIRECT_PATH}`)).toEqual({ redirectUri: `http://127.0.0.1:4567${REDIRECT_PATH}`, host: '127.0.0.1:4567' });
        expect(checkForwardedRedirect(`http://localhost:4567${REDIRECT_PATH}?x=1`)).toBeNull();
        // 受け口のコードは今も 127.0.0.1 で待ち受けるだけ
        const code = fs.readFileSync(path.join(ROOT, 'src', 'gdrive-oauth.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map((l) => l.replace(/\/\/.*$/, '')).join('\n');
        expect(code.match(/\.listen\(/g)?.length).toBe(1);
        expect(code).toMatch(/server\.listen\(0, '127\.0\.0\.1'/);
    });

    test('GDS-AC-2 host: リモートの窓（vscode.env.remoteName）では asExternalUri で転送した URI でログインする。転送した先が loopback でなければログインせず「この窓ではログインできません」。手元の窓は今のまま（asExternalUri を呼ばない）', async () => {
        const drive = new FakeDrive();
        const driveFetch = (u: string, init: RequestInit) => drive.fetch(u, { ...init, headers: { ...(init.headers as Record<string, string>), authorization: `Bearer ${drive.token}` } });
        const h = makeVscode({ 'googleDrive.clientId': g.clientId, 'googleDrive.clientSecret': g.clientSecret });
        try {
            const { GoogleDriveAccount } = h.load('../../src/gdrive-account');
            const asked: string[] = [];
            let forward = (s: string) => s.replace('http://127.0.0.1:', 'http://localhost:');
            h.vscode.env.remoteName = 'ssh-remote';
            h.vscode.env.asExternalUri = async (u: { toString(): string }) => { asked.push(u.toString()); const s = forward(u.toString()); return { toString: () => s }; };
            h.opener = (authUrl: string) => {
                const a = g.authorize(authUrl);
                const redirect = a.params.get('redirect_uri')!;
                const port = Number(new URL(redirect).port);
                setImmediate(() => { void tunnelGet(port, `${redirect}?state=${a.params.get('state')}&code=${a.code}`); });
            };
            const account = new GoogleDriveAccount(h.context, { oauth: { endpoints: g.endpoints }, driveFetch });
            const st = await account.signIn();
            expect(st.signedIn).toBe(true);
            expect(asked.length).toBe(1);
            expect(asked[0]).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/oauth2callback$/);
            expect(g.tokenForms.find((f) => f.get('grant_type') === 'authorization_code')!.get('redirect_uri')).toMatch(/^http:\/\/localhost:\d+\/oauth2callback$/);
            // 転送した先が loopback でない — ログインしない（ブラウザも開かない）
            await account.signOut();
            forward = () => 'https://abc-1234.app.github.dev/oauth2callback';
            let opened = 0;
            h.opener = () => { opened++; };
            const st2 = await account.signIn();
            expect(st2.signedIn).toBe(false);
            expect(opened).toBe(0);
            expect(h.messages[h.messages.length - 1]).toEqual({ level: 'error', text: t('gdriveSignInRemoteWindow') });
            // 手元の窓（remoteName が無い）— asExternalUri を呼ばない
            h.vscode.env.remoteName = undefined;
            asked.length = 0;
            h.opener = (authUrl: string) => {
                const a = g.authorize(authUrl);
                setImmediate(() => { void browserGet(`${a.params.get('redirect_uri')}?state=${a.params.get('state')}&code=${a.code}`); });
            };
            expect((await account.signIn()).signedIn).toBe(true);
            expect(asked).toEqual([]);
        } finally {
            h.dispose();
        }
    });

    test('GDS-AC-2 ログインし直し: 同じクライアント・同じアカウントの前のログインは Google で取り消さずに置き換える（取り消しは許可ごと — 新しい token も使えなくなる）。ほかのアカウントのものは取り消す', async () => {
        const drive = new FakeDrive();
        const driveFetch = (u: string, init: RequestInit) => drive.fetch(u, { ...init, headers: { ...(init.headers as Record<string, string>), authorization: `Bearer ${drive.token}` } });
        const h = makeVscode({ 'googleDrive.clientId': g.clientId, 'googleDrive.clientSecret': g.clientSecret });
        try {
            const { GoogleDriveAccount, shouldRevokePreviousSignIn } = h.load('../../src/gdrive-account');
            h.opener = (authUrl: string) => {
                const a = g.authorize(authUrl);
                setImmediate(() => { void browserGet(`${a.params.get('redirect_uri')}?state=${a.params.get('state')}&code=${a.code}`); });
            };
            const account = new GoogleDriveAccount(h.context, { oauth: { endpoints: g.endpoints }, driveFetch });
            await account.signIn();
            const first = JSON.parse(h.secretMap.get(GDRIVE_SECRET_KEY)!).refreshToken;
            await account.signIn();   // ログインしたまま「Google Drive にログイン」をもう一度
            const second = JSON.parse(h.secretMap.get(GDRIVE_SECRET_KEY)!).refreshToken;
            expect(second).not.toBe(first);
            expect(g.revoked).toEqual([]);
            // 新しい token はそのまま使える（Drive の口）
            expect((await (await account.api()).about()).user?.emailAddress).toBe('person@example.com');
            // ほかのアカウントでログインし直した — 前のアカウントのものは取り消す
            drive.user = { emailAddress: 'other@example.com', displayName: 'Other' };
            await account.signIn();
            await expect.poll(() => g.revoked).toEqual([second]);
            // 決まり（アカウントが分からないときは取り消さない・ほかのクライアントのものは取り消す）
            const base = { v: 1, clientId: 'c1', refreshToken: 'r1', scope: GDRIVE_SCOPE };
            expect(shouldRevokePreviousSignIn({ ...base, account: { email: 'A@example.com' } }, { ...base, refreshToken: 'r2', account: { email: 'a@example.com' } })).toBe(false);
            expect(shouldRevokePreviousSignIn({ ...base }, { ...base, refreshToken: 'r2', account: { email: 'a@example.com' } })).toBe(false);
            expect(shouldRevokePreviousSignIn({ ...base, account: { email: 'a@example.com' } }, { ...base, refreshToken: 'r2', account: { email: 'b@example.com' } })).toBe(true);
            expect(shouldRevokePreviousSignIn({ ...base }, { ...base, clientId: 'c2', refreshToken: 'r2' })).toBe(true);
            expect(shouldRevokePreviousSignIn({ ...base }, { ...base })).toBe(false);
        } finally {
            h.dispose();
        }
    });

    test('GDS-AC-2 ほかのウィンドウのログイン・ログアウト（同じ SecretStorage の変更）とログインを待っている間を、状態（onDidChange・status().signingIn）に出す', async () => {
        const h = makeVscode({ 'googleDrive.clientId': g.clientId, 'googleDrive.clientSecret': g.clientSecret });
        // SecretStorage の変更の知らせ（VS Code と同じく、どのウィンドウの store / delete でも）
        const listeners: Array<(e: { key: string }) => void> = [];
        h.context.secrets.onDidChange = (l: (e: { key: string }) => void) => { listeners.push(l); return { dispose: () => { listeners.splice(listeners.indexOf(l), 1); } }; };
        const fire = (key: string) => { for (const l of listeners.slice()) l({ key }); };
        const drive = new FakeDrive();
        const driveFetch = (u: string, init: RequestInit) => drive.fetch(u, { ...init, headers: { ...(init.headers as Record<string, string>), authorization: `Bearer ${drive.token}` } });
        try {
            const { GoogleDriveAccount } = h.load('../../src/gdrive-account');
            const account = new GoogleDriveAccount(h.context, { oauth: { endpoints: g.endpoints }, driveFetch });
            let changes = 0;
            account.onDidChange(() => { changes++; });
            // ほかのウィンドウがログインした
            await storeSignIn(h.context.secrets, { v: 1, clientId: g.clientId, refreshToken: 'refresh-other-window', scope: GDRIVE_SCOPE, account: { email: 'person@example.com' } });
            fire(GDRIVE_SECRET_KEY);
            expect(changes).toBe(1);
            expect((await account.status()).signedIn).toBe(true);
            fire('some.other.key');
            expect(changes).toBe(1);
            // ログインを待っている間（ブラウザでまだ済ませていない）は signingIn — 始めたとき・終わったときに知らせる
            await h.context.secrets.delete(GDRIVE_SECRET_KEY);
            let release: (() => void) | null = null;
            h.opener = (authUrl: string) => {
                const a = g.authorize(authUrl);
                release = () => { void browserGet(`${a.params.get('redirect_uri')}?state=${a.params.get('state')}&code=${a.code}`); };
            };
            const before = changes;
            const p = account.signIn();
            await expect.poll(() => release !== null).toBe(true);
            expect((await account.status()).signingIn).toBe(true);
            expect(changes).toBe(before + 1);
            release!();
            const st = await p;
            expect(st.signingIn).toBe(false);
            expect((await account.status()).signingIn).toBe(false);
            expect(changes).toBe(before + 2);
            account.dispose();
            expect(listeners.length).toBe(0);
        } finally {
            h.dispose();
        }
    });

    test('GDS-AC-2 Google の同意の画面で「キャンセル」（access_denied）は取り消しと同じく何も出さない。ブラウザを開けない・ほかの理由で断られたは i18n の文（英語の中の文を出さない）', async () => {
        const h = makeVscode({ 'googleDrive.clientId': g.clientId, 'googleDrive.clientSecret': g.clientSecret });
        const drive = new FakeDrive();
        const driveFetch = (u: string, init: RequestInit) => drive.fetch(u, { ...init, headers: { ...(init.headers as Record<string, string>), authorization: `Bearer ${drive.token}` } });
        try {
            const { GoogleDriveAccount } = h.load('../../src/gdrive-account');
            const account = new GoogleDriveAccount(h.context, { oauth: { endpoints: g.endpoints }, driveFetch });
            let error = 'access_denied';
            h.opener = (authUrl: string) => {
                const a = g.authorize(authUrl);
                setImmediate(() => { void browserGet(`${a.params.get('redirect_uri')}?state=${a.params.get('state')}&error=${error}`); });
            };
            expect((await account.signIn()).signedIn).toBe(false);
            expect(h.messages).toEqual([]);
            error = 'org_internal';
            await account.signIn();
            expect(h.messages).toEqual([{ level: 'error', text: t('gdriveSignInDenied').replace('{reason}', 'org_internal') }]);
            h.messages.length = 0;
            h.vscode.env.openExternal = async () => false;
            await account.signIn();
            expect(h.messages).toEqual([{ level: 'error', text: t('gdriveSignInBrowserFailed') }]);
            // 前は「Google にログインできませんでした: <英語の中の文>」だった
            expect(h.messages[0].text.startsWith(t('gdriveSignInFailed').split('{reason}')[0])).toBe(false);
        } finally {
            h.dispose();
        }
    });
});
