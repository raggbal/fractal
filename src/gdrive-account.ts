/**
 * gdrive-account.ts — Google Drive のログインの状態（host の 1 か所 — spec 20261214-0000-gdrive-sync D1・D2 / ADR-0020）
 *
 * VS Code の Notes とデスクトップ版は同じこのコードを動かす（ログインの情報は context.secrets — VS Code = SecretStorage、デスクトップ版 = shim の
 * secrets が Electron の safeStorage で暗号化してアプリのデータの場所に書く）。ログイン（ブラウザ + 127.0.0.1 の受け口 — gdrive-oauth）・ログアウト
 * （Google に取り消しを送って消す）・Drive の口（gdrive-api — 同期の相手が使う）・画面に出す状態（使えるか・ログインしているか・アカウント）。
 * token・コードはログ・設定・ファイルに出さない。
 */
import * as vscode from 'vscode';
import { t } from './i18n/messages';
import {
    resolveGoogleClient,
    signInWithBrowser,
    revokeGoogleToken,
    readStoredSignIn,
    readAnyStoredSignIn,
    storeSignIn,
    clearStoredSignIn,
    GoogleTokenSource,
    GoogleAuthExpiredError,
    GoogleSignInTimeoutError,
    GoogleSignInCancelledError,
    GoogleSignInScopeError,
    GoogleSignInDeniedError,
    GoogleSignInBrowserError,
    GoogleSignInRemoteWindowError,
    GDRIVE_SECRET_KEY,
    type GoogleClientConfig,
    type StoredGoogleSignIn,
    type OAuthClientOptions,
} from './gdrive-oauth';
import { DriveApi, type AccessTokenSource, type FetchLike } from './gdrive-api';
import { GDriveNotSignedInError, GDriveUnavailableError } from './notes-gdrive-sync';

/** 差し替え口（unit は偽の token の端点・偽の Drive を渡す — 本物の Google には出ない） */
export interface GoogleDriveAccountOptions {
    oauth?: OAuthClientOptions;
    driveFetch?: FetchLike;
}

/** 画面に出す状態（Notes のパネルの同期の所 — 画面の段で使う） */
export interface GoogleDriveStatus {
    /** この版で使える（Fractal のクライアントが入っている・自分のクライアントを設定に入れた） */
    available: boolean;
    clientSource: 'fractal' | 'settings' | null;
    signedIn: boolean;
    account: { email?: string; name?: string } | null;
    /** ブラウザでのログインを待っている（どのパネルから始めたものでも — 画面は「ブラウザでログインを済ませてください」のまま） */
    signingIn: boolean;
}

/**
 * 前のログインを Google で取り消すか（ログインし直したとき）: 同じクライアント・同じアカウントのものは取り消さない — Google の取り消しは
 * そのアカウントのそのクライアントへの許可ごとで、いま受け取ったばかりの token も使えなくなる（2026-12-14 のレビュー）。アカウントが分からない
 * ときも取り消さない（新しいログインを守る側 — 手元からは消える）。ほかのクライアント・ほかのアカウントのものは取り消す
 */
export function shouldRevokePreviousSignIn(prev: StoredGoogleSignIn, next: StoredGoogleSignIn): boolean {
    if (prev.refreshToken === next.refreshToken) { return false; }
    if (prev.clientId !== next.clientId) { return true; }
    const a = (prev.account?.email || '').trim().toLowerCase();
    const b = (next.account?.email || '').trim().toLowerCase();
    return !!a && !!b && a !== b;
}

function fill(template: string, vars: Record<string, string>): string {
    let s = template;
    for (const [k, v] of Object.entries(vars)) { s = s.split(`{${k}}`).join(v); }
    return s;
}

export class GoogleDriveAccount implements vscode.Disposable {
    private readonly changed = new vscode.EventEmitter<void>();
    /** ログイン・ログアウト・ログインの情報が使えなくなった（画面の状態を出し直す） */
    readonly onDidChange = this.changed.event;
    private signingIn: Promise<GoogleDriveStatus> | null = null;
    /** 同じ refresh token の間は同じ口（access token を使い回す） */
    private source: { refreshToken: string; tokens: GoogleTokenSource } | null = null;
    private readonly subs: vscode.Disposable[] = [];

    constructor(private readonly context: vscode.ExtensionContext, private readonly o: GoogleDriveAccountOptions = {}) {
        // ほかのウィンドウ（同じ SecretStorage）がログイン・ログアウトした — 開いているパネルに状態を出し直す（2026-12-14 のレビュー: 前は
        // 2 つ目のウィンドウが「ログインしていません」のまま押せた）
        try {
            const onSecret = context.secrets && (context.secrets as { onDidChange?: vscode.Event<vscode.SecretStorageChangeEvent> }).onDidChange;
            if (typeof onSecret === 'function') {
                this.subs.push(onSecret((e) => { if (e && e.key === GDRIVE_SECRET_KEY) { this.changed.fire(); } }));
            }
        } catch (e) {
            console.warn('[Notes] Google Drive: could not watch the stored sign-in:', e instanceof Error ? e.message : e);
        }
    }

    private driveApi(auth: AccessTokenSource): DriveApi {
        return new DriveApi({ auth, fetch: this.o.driveFetch });
    }

    dispose(): void {
        for (const d of this.subs.splice(0)) { try { d.dispose(); } catch { /* 片付けだけ */ } }
        this.changed.dispose();
    }

    /** 使うクライアント（設定の自分のクライアント・この版の Fractal のクライアント。無ければ null） */
    client(): GoogleClientConfig | null {
        const cfg = vscode.workspace.getConfiguration('fractal');
        return resolveGoogleClient({ clientId: cfg.get('googleDrive.clientId'), clientSecret: cfg.get('googleDrive.clientSecret') });
    }

    /** 使えないわけ（画面の文）。使えるなら null */
    problem(): string | null {
        return this.client() ? null : t('gdriveNotAvailable');
    }

    async status(): Promise<GoogleDriveStatus> {
        const signingIn = this.signingIn !== null;
        const client = this.client();
        if (!client) { return { available: false, clientSource: null, signedIn: false, account: null, signingIn }; }
        const stored = await readStoredSignIn(this.context.secrets, client.clientId);
        return { available: true, clientSource: client.source, signedIn: !!stored, account: stored?.account || null, signingIn };
    }

    /** ログインした Drive の口（同期の相手が使う）。使えない版・ログインしていなければ投げる */
    async api(): Promise<DriveApi> {
        const client = this.client();
        if (!client) { throw new GDriveUnavailableError(); }
        const stored = await readStoredSignIn(this.context.secrets, client.clientId);
        if (!stored) { throw new GDriveNotSignedInError(); }
        return this.driveApi(this.tokenSource(client, stored));
    }

    private tokenSource(client: GoogleClientConfig, stored: StoredGoogleSignIn): AccessTokenSource {
        if (!this.source || this.source.refreshToken !== stored.refreshToken) {
            this.source = { refreshToken: stored.refreshToken, tokens: new GoogleTokenSource(client, stored.refreshToken, this.o.oauth) };
        }
        const tokens = this.source.tokens;
        return {
            token: async () => {
                try {
                    return await tokens.token();
                } catch (e) {
                    // 取り消された・期限が切れた — 手元の情報を消して「ログインし直す」状態に（画面に出す）
                    if (e instanceof GoogleAuthExpiredError) { void this.forget(stored.refreshToken); }
                    throw e;
                }
            },
            invalidate: () => tokens.invalidate(),
        };
    }

    /** 使えなくなった token を手元から消す（ほかで新しくログインしていたらそのまま） */
    private async forget(refreshToken: string): Promise<void> {
        try {
            const cur = await readAnyStoredSignIn(this.context.secrets);
            if (cur && cur.refreshToken === refreshToken) {
                await clearStoredSignIn(this.context.secrets);
                this.source = null;
                this.changed.fire();
            }
        } catch (e) {
            console.warn('[Notes] Google Drive: could not forget the expired sign-in:', e instanceof Error ? e.message : e);
        }
    }

    /**
     * ログイン（ブラウザで Google の画面を開き、127.0.0.1 の受け口で 3 分まで待つ — 進捗の通知で取り消せる）。知らせも出す。終わったあとの状態
     * （同時に 2 回押したら、走っているほうを待つ）
     */
    signIn(): Promise<GoogleDriveStatus> {
        if (!this.signingIn) {
            // 始めた・終わったことを開いているパネルへ（ほかのパネルも「ブラウザでログインを済ませてください」— GoogleDriveStatus.signingIn）。
            // 返すのは終わったあとの状態（signingIn = false）
            this.signingIn = this.doSignIn()
                .catch(() => undefined)
                .finally(() => {
                    this.signingIn = null;
                    this.changed.fire();
                })
                .then(() => this.status());
            this.changed.fire();
        }
        return this.signingIn;
    }

    /**
     * リモートの窓（VS Code・Kiro の SSH・WSL・Dev Container — D1 の 2026-12-14 の改め）: 受け口（リモートの機械の 127.0.0.1）を手元の PC へ
     * 転送した URI（vscode.env.asExternalUri — VS Code の接続の中の転送）。手元の窓・デスクトップ版（remoteName が無い）は使わない（今のまま）
     */
    private externalRedirect(): ((localRedirectUri: string) => Promise<string>) | undefined {
        const env = vscode.env as { remoteName?: string; asExternalUri?: (u: vscode.Uri) => Thenable<vscode.Uri> };
        if (!env.remoteName || typeof env.asExternalUri !== 'function') { return undefined; }
        const asExternalUri = env.asExternalUri.bind(env);
        return async (localRedirectUri) => (await asExternalUri(vscode.Uri.parse(localRedirectUri))).toString(true);
    }

    private async doSignIn(): Promise<GoogleDriveStatus> {
        const client = this.client();
        if (!client) {
            void vscode.window.showErrorMessage(t('gdriveNotAvailable'));
            return this.status();
        }
        try {
            const externalRedirect = this.externalRedirect();
            const result = await vscode.window.withProgress(
                { location: vscode.ProgressLocation.Notification, title: t('gdriveSigningIn'), cancellable: true },
                async (_progress, token) => {
                    const ac = new AbortController();
                    const sub = token.onCancellationRequested(() => ac.abort());
                    try {
                        return await signInWithBrowser({
                            ...this.o.oauth,
                            client,
                            openBrowser: async (url) => vscode.env.openExternal(vscode.Uri.parse(url)),
                            signal: ac.signal,
                            pages: { done: t('gdriveBrowserDone'), failed: t('gdriveBrowserFailed') },
                            ...(externalRedirect ? { externalRedirect } : {}),
                        });
                    } finally {
                        sub.dispose();
                    }
                },
            );
            const stored: StoredGoogleSignIn = { v: 1, clientId: client.clientId, refreshToken: result.refreshToken, scope: result.scope };
            // ログインしたアカウント（画面に出す）— 取れなくてもログインはできている
            try {
                const tokens = new GoogleTokenSource(client, result.refreshToken, this.o.oauth);
                const about = await this.driveApi(tokens).about();
                if (about.user) { stored.account = { email: about.user.emailAddress, name: about.user.displayName }; }
                this.source = { refreshToken: result.refreshToken, tokens };
            } catch (e) {
                console.warn('[Notes] Google Drive: could not read the account:', e instanceof Error ? e.message : e);
            }
            // 前のログインを置き換える。ほかのクライアント・ほかのアカウントのものは Google で取り消す（同じクライアント・同じアカウントの
            // ものは取り消さない — shouldRevokePreviousSignIn）
            const prev = await readAnyStoredSignIn(this.context.secrets);
            await storeSignIn(this.context.secrets, stored);
            if (prev && shouldRevokePreviousSignIn(prev, stored)) {
                const prevClient = prev.clientId === client.clientId ? client : { clientId: prev.clientId, source: client.source };
                void revokeGoogleToken(prevClient, prev.refreshToken, this.o.oauth).catch(() => undefined);
            }
            const who = stored.account?.email || stored.account?.name || '—';
            void vscode.window.showInformationMessage(fill(t('gdriveSignedIn'), { account: who }));
        } catch (e) {
            // 取り消した（進捗の取り消し・Google の同意の画面で「キャンセル」— access_denied）: 何も出さない
            if (e instanceof GoogleSignInCancelledError || (e instanceof GoogleSignInDeniedError && e.error === 'access_denied')) { return this.status(); }
            const text = e instanceof GoogleSignInTimeoutError ? t('gdriveSignInTimeout')
                : e instanceof GoogleSignInScopeError ? t('gdriveSignInNoDriveAccess')
                    : e instanceof GoogleSignInRemoteWindowError ? t('gdriveSignInRemoteWindow')
                        : e instanceof GoogleSignInBrowserError ? t('gdriveSignInBrowserFailed')
                            : e instanceof GoogleSignInDeniedError ? fill(t('gdriveSignInDenied'), { reason: e.error })
                                : fill(t('gdriveSignInFailed'), { reason: e instanceof Error ? e.message : String(e) });
            void vscode.window.showErrorMessage(text);
        }
        return this.status();
    }

    /** ログアウト（Google に取り消しを送ってから手元の情報を消す。送れなくても手元は消す — 知らせる） */
    async signOut(): Promise<GoogleDriveStatus> {
        const stored = await readAnyStoredSignIn(this.context.secrets);
        if (!stored) { return this.status(); }
        const client = this.client();
        const revokeClient: GoogleClientConfig = client && client.clientId === stored.clientId ? client : { clientId: stored.clientId, source: 'fractal' };
        let failure: string | null = null;
        try {
            await revokeGoogleToken(revokeClient, stored.refreshToken, this.o.oauth);
        } catch (e) {
            failure = e instanceof Error ? e.message : String(e);
        }
        await clearStoredSignIn(this.context.secrets);
        this.source = null;
        this.changed.fire();
        if (failure) {
            void vscode.window.showWarningMessage(fill(t('gdriveRevokeFailed'), { reason: failure }));
        } else {
            void vscode.window.showInformationMessage(t('gdriveSignedOut'));
        }
        return this.status();
    }
}
