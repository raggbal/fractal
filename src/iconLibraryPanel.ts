/**
 * iconLibraryPanel.ts — アイコン集の画面の host（VS Code・デスクトップ版 — spec 20261216-0347-icon-library-manager D6）
 *
 * コマンド fractal.manageIconLibraries（VS Code のコマンドパレット・キャンバスのアイコンの一覧の「アイコン集を足す…」「管理…」— VS Code のキャンバスの
 * エディタと Notes・デスクトップ版の設定の画面の行）で開く。1 つの窓に 1 つの画面（もう開いていれば前に出す）。中身の決まりは iconLibraryManager.ts、
 * HTML は iconLibraryManagerHtml.ts。
 * - 置き場（~/.fractal/icon-libraries.json）が変わったら（このプロセスが書いた・ほかの窓や MCP・デスクトップ版が書いた — ファイルを見張る）、開いている
 *   画面と、開いているキャンバスのアイコンの一覧（canvasProvider・notesEditorProvider が同じ onIconLibrariesChanged を聞く）を出し直す
 * - 各社のページ・利用規約を開く口は、正典 icon-vendors の URL だけを開く（isIconVendorLink — L-20261202-content-links-open-external）
 */
import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { t, getLocale } from './i18n/messages';
import { getNonce } from './webviewContent';
import { IconLibraryManager, ICON_LIBRARIES_VIEW_TYPE, iconLibraryManagerTexts } from './iconLibraryManager';
import { buildIconLibraryManagerHtml } from './iconLibraryManagerHtml';
import { isIconVendorLink } from './shared/icon-vendors';
import { iconLibraryStoreFile, notifyIconLibrariesChanged, onIconLibrariesChanged, type IconLibraryEntry, type IconLibraryStoreOptions } from './shared/icon-library-store';
import { loadCanvasIconLibraries } from './shared/canvas-icon-libraries';

/** 今の設定 fractal.canvas.iconLibraries の値（D2: 置き場がまだ無いときに 1 回だけ移す元 — 以後は使わない） */
export function legacyIconLibrarySetting(): unknown {
    try {
        return vscode.workspace.getConfiguration('fractal').get<unknown>('canvas.iconLibraries', []);
    } catch {
        return [];
    }
}

/** 拡張機能（VS Code・デスクトップ版）の置き場の口（ホームは今の HOME・移す元は今の設定と settings.json） */
export function iconLibraryStoreOptions(): IconLibraryStoreOptions {
    return { legacy: legacyIconLibrarySetting };
}

/**
 * spec 20261216-0347-icon-library-manager D1 / D2: キャンバスのアイコンの一覧・見本・置くが使う集の並び（VS Code のキャンバスのエディタ・Notes・
 * デスクトップ版 — どれもこの 1 つ）。置き場 ~/.fractal/icon-libraries.json の行（無ければ今の設定から 1 回だけ移す — 正典 loadCanvasIconLibraries）
 */
export function hostIconLibraries(): IconLibraryEntry[] {
    return loadCanvasIconLibraries(iconLibraryStoreOptions()).libraries;
}

export class IconLibraryPanel implements vscode.Disposable {
    private panel: vscode.WebviewPanel | undefined;
    private core: IconLibraryManager | undefined;
    private readonly subs: Array<{ dispose(): unknown }> = [];

    constructor(private readonly context: vscode.ExtensionContext) {
        this.subs.push(onIconLibrariesChanged(() => { void this.core?.post(); }));
        // ほかのプロセス（MCP・ほかの窓・デスクトップ版）が置き場を書いた: 同じ知らせ（開いているキャンバスのアイコンの一覧・この画面）
        try {
            const file = iconLibraryStoreFile();
            if (typeof vscode.workspace.createFileSystemWatcher === 'function') {
                const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(path.dirname(file)), path.basename(file)));
                const fire = () => notifyIconLibrariesChanged('file');
                w.onDidChange(fire);
                w.onDidCreate(fire);
                w.onDidDelete(fire);
                this.subs.push(w);
            }
        } catch { /* 見張れない — このプロセスが書いたときと、次に一覧を開いたときに出る */ }
    }

    /** 開く（もう開いていれば前に出す） */
    open(): void {
        if (this.panel) {
            this.panel.reveal();
            void this.core?.post();
            return;
        }
        const panel = vscode.window.createWebviewPanel(ICON_LIBRARIES_VIEW_TYPE, t('iconLibrariesTitle'), vscode.ViewColumn.Active, {
            enableScripts: true,
            retainContextWhenHidden: false,
            localResourceRoots: [],
        });
        const core = new IconLibraryManager({
            storeOptions: iconLibraryStoreOptions,
            pickFolder: async (title, button) => {
                const r = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: false, title, openLabel: button });
                return r && r[0] ? r[0].fsPath : undefined;
            },
            pickZip: async (title) => {
                const r = await vscode.window.showOpenDialog({ canSelectFiles: true, canSelectFolders: false, canSelectMany: false, title, filters: { Zip: ['zip'] } });
                return r && r[0] ? r[0].fsPath : undefined;
            },
            openExternal: async (url) => {
                if (!isIconVendorLink(url)) { return; }
                await vscode.env.openExternal(vscode.Uri.parse(url));
            },
            post: (m) => { void Promise.resolve(panel.webview.postMessage(m)).catch(() => undefined); },
            trash: async (abs) => { await vscode.workspace.fs.delete(vscode.Uri.file(abs), { recursive: true, useTrash: true }); },
            withProgress: (title, task) => Promise.resolve(vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title, cancellable: true }, (progress, token) => {
                const ac = new AbortController();
                token.onCancellationRequested(() => ac.abort());
                return task((text) => progress.report({ message: text }), ac.signal);
            })),
            close: () => { try { panel.dispose(); } catch { /* もう無い */ } },
            notify: (kind, text) => {
                if (kind === 'error') { void vscode.window.showErrorMessage(text); } else { void vscode.window.showInformationMessage(text); }
            },
        });
        panel.webview.html = buildIconLibraryManagerHtml({
            nonce: getNonce(),
            lang: getLocale(),
            theme: String(vscode.workspace.getConfiguration('fractal').get('theme') || 'auto'),
            designCss: this.designCss(),
            texts: iconLibraryManagerTexts(),
        });
        panel.webview.onDidReceiveMessage((m) => { void core.receive(m); });
        panel.onDidDispose(() => {
            core.dispose();
            if (this.panel === panel) { this.panel = undefined; this.core = undefined; }
        });
        this.panel = panel;
        this.core = core;
    }

    /** 開いているか（試験・デスクトップ版の確かめ） */
    isOpen(): boolean {
        return !!this.panel;
    }

    dispose(): void {
        for (const s of this.subs.splice(0)) { try { s.dispose(); } catch { /* 片付けだけ */ } }
        try { this.panel?.dispose(); } catch { /* もう無い */ }
        this.panel = undefined;
        this.core = undefined;
    }

    /** 拡張機能の tokens.css + fr-base.css（out/webview — ノートの画面と同じ。読めなければ空） */
    private designCss(): string {
        let css = '';
        for (const f of ['tokens.css', 'fr-base.css']) {
            try { css += fs.readFileSync(path.join(this.context.extensionUri.fsPath, 'out', 'webview', f), 'utf8') + '\n'; } catch { /* 規則の既定の色 */ }
        }
        return css;
    }
}
