/**
 * fractalSettingsPanel.ts — 「Fractal の設定」の画面の host（spec 20261214-1335-sync-global-defaults の 2026-12-14 の改め — D5）
 *
 * Fractal List の行のボタン（⚙ — Reveal・× と並ぶ）と Notes の見出しのボタン（今 Notes に出している Fractal）から、コマンド
 * fractal.openFractalSettings で開く（VS Code・デスクトップ版で同じ — デスクトップ版の左の一覧も package.json から同じボタンを出す）。
 * 1 つの .fractal に 1 つの画面。同期の設定は .fractal の sync の欄（NotesFolderProvider.setRegistrySync — notes-registry の正典）に書き、
 * 自動同期の数え方と開いているノートの Tools タブを出し直す（NotesEditorProvider.onGlobalSyncChanged）。すべて同期はその Fractal のノート、
 * 「S3 / Google Drive にあるノートを開く…」は受け取ったノートをその Fractal に足す。画面の HTML は fractalSettingsHtml.ts。
 * 2026-12-15 の改め（ユーザー確認）: S3 の置き場所の入力欄（その .fractal の sync.s3Location — `バケット` か `バケット/フォルダ`・fractal.s3Bucket と
 * 同じ確かめ: note-sync-layout の normalizeS3BucketSetting。空 = 共通の設定 fractal.s3Bucket）。入れた値の例（s3://…/Fractal/<ノート>/）は host が
 * 決めて返す（fractalSettingsS3Preview — 画面に確かめの写しを持たない）。
 */
import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { t, getLocale } from './i18n/messages';
import { getNonce } from './webviewContent';
import { buildFractalSettingsHtml, type FractalSettingsState, type FractalSettingsTexts } from './fractalSettingsHtml';
import { registryDisplayName, type RegistrySync } from './shared/notes-registry';
import { fractalS3Root, normalizeS3BucketSetting } from './note-sync-layout';
import { clampAutoSyncDelay } from './sync-auto';
import { globalS3Setting } from './sync-settings';
import type { GoogleDriveAccount } from './gdrive-account';

export const FRACTAL_SETTINGS_VIEW_TYPE = 'fractal.fractalSettings';

/** 画面から開ける設定（それ以外のキーは開かない） */
const OPEN_SETTING_KEYS = new Set(['s3Bucket', 's3AutoSyncDelay', 'googleDrive.clientId']);

/** 画面を開いたときに focus する欄（S3 にあるノートを開く — 置き場所が無いときの案内から） */
export type FractalSettingsFocus = 's3Location';

/**
 * 入力欄の S3 の置き場所（2026-12-15 の改め — fractal.s3Bucket と同じ形・同じ確かめ: normalizeS3BucketSetting）。空 = 共通の設定に戻す（valid）。
 * location = .fractal に書く形（s3:// と前後の / を外したもの）・root = その Fractal/ の場所（s3://…/Fractal/ — 例に出す）
 */
export function s3LocationInput(raw: unknown): { empty: boolean; valid: boolean; location: string; root: string } {
    const text = typeof raw === 'string' ? raw : '';
    if (text.trim() === '') { return { empty: true, valid: true, location: '', root: '' }; }
    const location = normalizeS3BucketSetting(text);
    const root = location ? fractalS3Root(location) : null;
    return { empty: false, valid: !!location, location, root: root ? root.uri : '' };
}

export interface FractalSettingsDeps {
    folders: {
        getRegistries(): string[];
        getActiveRegistry(): string | undefined;
        getRegistryStates(): Array<{ file: string; error?: string }>;
        getRegistrySync(file: string): RegistrySync | null;
        setRegistrySync(file: string, patch: Partial<RegistrySync>): Promise<boolean>;
        getNotesOf(file: string): string[];
        lists: { onDidChangeTreeData: vscode.Event<unknown> };
    };
    notes: {
        syncAllNotes(targets: readonly string[], opts?: { fractal?: string }): Promise<unknown>;
        openNoteFromRemote(o: { registry?: string }): Promise<void>;
        isSyncAllRunning(): boolean;
        onGlobalSyncChanged(): void;
        /** すべて同期を始めた・終えた（どの入口でも — 開いている画面のボタンを出し直す） */
        onDidChangeSyncAll?: vscode.Event<boolean>;
    };
    googleDrive: () => GoogleDriveAccount;
}

/** 画面の見出し（その Fractal の名前） */
function titleOf(name: string): string {
    return t('fractalSettingsTitle').split('{name}').join(name);
}

function texts(name: string): FractalSettingsTexts {
    return {
        title: titleOf(name),
        syncSection: t('fractalSettingsSync'),
        enabled: t('fractalSettingsEnabled'),
        on: t('fractalSettingsOn'),
        off: t('fractalSettingsOff'),
        target: t('fractalSettingsTarget'),
        offNote: t('fractalSettingsOffNote'),
        s3Location: t('fractalSettingsS3Location'),
        s3Placeholder: t('fractalSettingsS3Placeholder'),
        s3Save: t('fractalSettingsS3Save'),
        s3Where: t('fractalSettingsS3Where'),
        s3Empty: t('fractalSettingsS3Empty'),
        s3Invalid: t('fractalSettingsS3Invalid'),
        s3NoBucket: t('fractalSettingsS3NoBucket'),
        driveWhere: t('fractalSettingsDriveWhere'),
        driveSignedIn: t('fractalSettingsDriveSignedIn'),
        driveSignedOut: t('fractalSettingsDriveSignedOut'),
        driveSigningIn: t('fractalSettingsDriveSigningIn'),
        driveNotAvailable: t('fractalSettingsDriveNotAvailable'),
        driveSettings: t('fractalSettingsDriveSettings'),
        signIn: t('fractalSettingsSignIn'),
        signOut: t('fractalSettingsSignOut'),
        auto: t('fractalSettingsAuto'),
        delay: t('fractalSettingsDelay'),
        delayChange: t('fractalSettingsDelayChange'),
        hint: t('fractalSettingsHint'),
        notesSection: t('fractalSettingsNotes'),
        notesCount: t('fractalSettingsNotesCount'),
        syncAll: t('fractalSettingsSyncAll'),
        syncAllRunning: t('fractalSettingsSyncAllRunning'),
        openRemote: t('fractalSettingsOpenRemote'),
        unreadable: t('fractalSettingsUnreadable'),
    };
}

export class FractalSettingsPanels implements vscode.Disposable {
    private readonly panels = new Map<string, vscode.WebviewPanel>();
    private readonly subs: vscode.Disposable[] = [];
    /** 画面ができたら（fractalSettingsReady）focus する欄 */
    private readonly pendingFocus = new Map<string, FractalSettingsFocus>();

    constructor(private readonly context: vscode.ExtensionContext, private readonly d: FractalSettingsDeps) {
        const refresh = () => this.refreshAll();
        try { this.subs.push(d.folders.lists.onDidChangeTreeData(refresh)); } catch { /* 一覧の変更は次に開いたときに出る */ }
        // すべて同期の始まり・終わり（ほかの入口で始めたものも — 2 回目のレビュー 8a）
        try { if (d.notes.onDidChangeSyncAll) { this.subs.push(d.notes.onDidChangeSyncAll(refresh)); } } catch { /* 次に開いたときに出る */ }
        try {
            this.subs.push(vscode.workspace.onDidChangeConfiguration((e) => {
                if (['fractal.s3Bucket', 'fractal.s3AutoSyncDelay', 'fractal.googleDrive'].some((k) => e.affectsConfiguration(k))) { refresh(); }
            }));
        } catch { /* 設定の変更は次に開いたときに出る */ }
    }

    /** ログイン・ログアウトしたら出し直す（extension が Google Drive のアカウントを作ったあとに呼ぶ） */
    watchGoogleDrive(account: GoogleDriveAccount): void {
        try { this.subs.push(account.onDidChange(() => this.refreshAll())); } catch { /* 次に開いたときに出る */ }
    }

    /**
     * 開く（file = その .fractal — 無ければ今 Notes に出している Fractal）。もう開いていれば前に出す。opts.focus = その欄へ（S3 の場所 — S3 に
     * あるノートを開く・置き場所が無いときの案内から。押せない（同期がオフ）ときは画面がオンの切り替えへ）
     */
    open(file?: string, opts: { focus?: FractalSettingsFocus } = {}): void {
        const target = file && this.d.folders.getRegistries().includes(file) ? file : this.d.folders.getActiveRegistry();
        if (!target) {
            void vscode.window.showInformationMessage(t('fractalSettingsNoFractal'));
            return;
        }
        const existing = this.panels.get(target);
        if (existing) {
            existing.reveal();
            void this.post(target, opts.focus);
            return;
        }
        if (opts.focus) { this.pendingFocus.set(target, opts.focus); }
        const name = registryDisplayName(target);
        const panel = vscode.window.createWebviewPanel(FRACTAL_SETTINGS_VIEW_TYPE, titleOf(name), vscode.ViewColumn.Active, {
            enableScripts: true,
            retainContextWhenHidden: false,
            localResourceRoots: [],
        });
        this.panels.set(target, panel);
        panel.webview.html = buildFractalSettingsHtml({
            nonce: getNonce(),
            lang: getLocale(),
            theme: String(vscode.workspace.getConfiguration('fractal').get('theme') || 'auto'),
            designCss: this.designCss(),
            texts: texts(name),
        });
        panel.webview.onDidReceiveMessage((m) => this.receive(target, m));
        panel.onDidDispose(() => { if (this.panels.get(target) === panel) { this.panels.delete(target); this.pendingFocus.delete(target); } });
    }

    /** 開いている画面のファイル（試験・デスクトップ版の確かめ） */
    openFiles(): string[] {
        return Array.from(this.panels.keys());
    }

    dispose(): void {
        for (const s of this.subs.splice(0)) { try { s.dispose(); } catch { /* 片付けだけ */ } }
        for (const p of Array.from(this.panels.values())) { try { p.dispose(); } catch { /* もう無い */ } }
        this.panels.clear();
    }

    /** 拡張機能の tokens.css + fr-base.css（out/webview — ノートの画面と同じ。読めなければ空） */
    private designCss(): string {
        let css = '';
        for (const f of ['tokens.css', 'fr-base.css']) {
            try { css += fs.readFileSync(path.join(this.context.extensionUri.fsPath, 'out', 'webview', f), 'utf8') + '\n'; } catch { /* 規則の既定の色 */ }
        }
        return css;
    }

    private refreshAll(): void {
        const registered = new Set(this.d.folders.getRegistries());
        for (const [file, panel] of Array.from(this.panels.entries())) {
            // Fractal List から外した — 画面も閉じる（もう書けない）
            if (!registered.has(file)) { try { panel.dispose(); } catch { /* もう無い */ } continue; }
            void this.post(file);
        }
    }

    private async state(file: string): Promise<FractalSettingsState> {
        const cfg = vscode.workspace.getConfiguration('fractal');
        const st = this.d.folders.getRegistryStates().find((s) => s.file === file);
        const sync = this.d.folders.getRegistrySync(file) || { enabled: false, target: 's3', autoSync: false };
        let g: { available: boolean; signedIn: boolean; signingIn: boolean; account: string } = { available: false, signedIn: false, signingIn: false, account: '' };
        try {
            const s = await this.d.googleDrive().status();
            g = { available: s.available, signedIn: s.signedIn, signingIn: s.signingIn, account: (s.account && (s.account.email || s.account.name)) || '' };
        } catch { /* 使えない */ }
        // S3 の置き場所（2026-12-15 の改め）: その Fractal の s3Location → 空なら共通の設定 fractal.s3Bucket（sync-settings の globalS3Setting — ノートの
        // 同期先と同じ 1 か所）
        const own = sync.s3Location || '';
        const root = fractalS3Root(globalS3Setting({ s3Location: own }, (k) => cfg.get(k)));
        const common = fractalS3Root(cfg.get('s3Bucket'));
        return {
            type: 'fractalSettingsState',
            name: registryDisplayName(file),
            file,
            error: (st && st.error) || '',
            sync: { enabled: sync.enabled, target: sync.target, autoSync: sync.autoSync },
            delaySeconds: clampAutoSyncDelay(cfg.get('s3AutoSyncDelay')),
            s3Root: root ? root.uri : '',
            s3: { location: own, valid: s3LocationInput(own).valid, commonRoot: common ? common.uri : '' },
            gdrive: g,
            notes: this.d.folders.getNotesOf(file).length,
            syncAllRunning: this.d.notes.isSyncAllRunning(),
        };
    }

    private async post(file: string, focus?: FractalSettingsFocus): Promise<void> {
        const panel = this.panels.get(file);
        if (!panel) { return; }
        let msg: FractalSettingsState;
        try { msg = await this.state(file); } catch (e) { console.warn('[Fractal] could not read the Fractal settings:', e); return; }
        if (focus) { msg.focus = focus; }
        try { await panel.webview.postMessage(msg); } catch { /* 閉じた画面 */ }
    }

    private async receive(file: string, raw: unknown): Promise<void> {
        const m = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
        switch (m.type) {
            case 'fractalSettingsReady': {
                const focus = this.pendingFocus.get(file);
                this.pendingFocus.delete(file);
                await this.post(file, focus);
                return;
            }
            case 'fractalSettingsS3Preview': {
                // 入れている値の例と確かめ（画面は答えの value が今の欄と同じときだけ使う）
                const panel = this.panels.get(file);
                const value = typeof m.value === 'string' ? m.value : '';
                const r = s3LocationInput(value);
                try { if (panel) { await panel.webview.postMessage({ type: 'fractalSettingsS3Preview', value, valid: r.valid, location: r.location, root: r.root }); } } catch { /* 閉じた画面 */ }
                return;
            }
            case 'fractalSettingsSet': {
                const p = m.patch && typeof m.patch === 'object' ? m.patch as Record<string, unknown> : {};
                const patch: Partial<RegistrySync> = {};
                if (typeof p.enabled === 'boolean') { patch.enabled = p.enabled; }
                if (typeof p.autoSync === 'boolean') { patch.autoSync = p.autoSync; }
                if (p.target === 's3' || p.target === 'gdrive') { patch.target = p.target; }
                // S3 の置き場所（同じ確かめ — 使えない形は書かない。空 = 共通の設定に戻す）
                if (typeof p.s3Location === 'string') {
                    const r = s3LocationInput(p.s3Location);
                    if (r.valid) { patch.s3Location = r.location; }
                }
                if (Object.keys(patch).length > 0 && await this.d.folders.setRegistrySync(file, patch)) {
                    // 自動同期の数え方・開いているノートの Tools タブ（実効の値）を出し直す
                    try { this.d.notes.onGlobalSyncChanged(); } catch (e) { console.warn('[Fractal] could not refresh the sync of the notes:', e); }
                }
                await this.post(file);
                return;
            }
            case 'fractalSettingsSyncAll': {
                // その Fractal のノートを、その Fractal の設定で（Notes に出している Fractal にも入っているノートも — 2 回目のレビュー 7）
                const run = this.d.notes.syncAllNotes(this.d.folders.getNotesOf(file), { fractal: file });
                await this.post(file);
                try { await run; } finally { await this.post(file); }
                return;
            }
            case 'fractalSettingsOpenRemote':
                await this.d.notes.openNoteFromRemote({ registry: file });
                await this.post(file);
                return;
            case 'fractalSettingsOpenSetting':
                if (typeof m.key === 'string' && OPEN_SETTING_KEYS.has(m.key)) {
                    void vscode.commands.executeCommand('workbench.action.openSettings', `fractal.${m.key}`);
                }
                return;
            case 'fractalSettingsSignIn': {
                const run = this.d.googleDrive().signIn();
                await this.post(file);
                try { await run; } catch { /* 画面はログインの状態で出す */ }
                await this.post(file);
                return;
            }
            case 'fractalSettingsSignOut':
                try { await this.d.googleDrive().signOut(); } catch { /* 画面はログインの状態で出す */ }
                await this.post(file);
                return;
            default:
                return;
        }
    }
}
