/**
 * fileViewerProvider.ts — fractal.fileViewer（standalone 面 / FR-FV-02）
 *
 * sprint 20260815-075428-file-viewer-3panes / ADRL-0066 決定 1。
 * 本リポ初の CustomReadonlyEditorProvider（既存 2 provider = CustomTextEditorProvider は
 * .pdf バイナリを TextDocument にできない）。undo/save なしの read-only viewer。
 *
 * viewType は 5 つ（priority が per-editor のため — FR-FV-16 で 3 追加）:
 *   fractal.fileViewer       — *.pdf（priority: default — VS Code 標準では開けない形式）
 *   fractal.fileViewerHtml   — *.html/*.htm（priority: option — 標準のテキスト編集を奪わない）
 *   fractal.fileViewerOffice — *.docx/*.xlsx/*.pptx（priority: default — 標準では開けない形式）
 *   fractal.fileViewerText   — text 群（priority: option — 標準テキストエディタを奪わない）
 *   fractal.fileViewerImage  — image 群（priority: option — 組込 Media Preview を奪わない）
 *   fractal.fileViewerDrawio — drawio 系 6 拡張子（priority: option — hediet.vscode-drawio 等の編集エディタを奪わない）
 * すべて本 provider の同一インスタンスを登録する。
 */
import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { isViewerTarget, VIEWER_SIZE_LIMIT } from './shared/viewer-target';
import { getFileViewerHtml, htmlEmbedAllowUris } from './fileViewerContent';
import { buildInAppFileLinkFromFolders } from './shared/viewer-inapp-link';
import { getWebviewMessages, t } from './i18n/messages';
import { migrateLegacyTheme } from './shared/settings-provider';
import { isHtmlFileName, htmlAssetRootsOf, exportHtmlWithAssets } from './shared/html-asset-transfer';
import { notifyHtmlAssetResults } from './shared/html-asset-notify';

function realOrSelf(p: string): string {
    try { return fs.realpathSync.native(p); } catch { return path.resolve(p); }
}

/**
 * viewer の Export（3 面 — standalone viewer・Notes・standalone outliner が同じこれを呼ぶ）。保存ダイアログで選んだ所へ書き出す。
 * spec 20261119-1746 F5: HTML は参照先ごと書き出す（保存先の隣に images/ と files/。参照先は衝突したら -N）。
 * 保存先が既にあれば（ダイアログで上書きを選んだ）先にゴミ箱へ移す。ゴミ箱が使えなければ消さずに残し、HTML は -N の名前になる。
 * 保存先が元の HTML そのものなら何もしない（ゴミ箱へ移すと元を失う）。結果の通知（外の参照・失敗・上限）は 1 回。
 * ほかの kind と file: でない保存先は今までどおり 1 ファイルのコピー
 */
export async function exportViewerFile(srcAbs: string): Promise<void> {
    const target = await vscode.window.showSaveDialog({
        defaultUri: vscode.Uri.file(path.basename(srcAbs))
    });
    if (!target) { return; }
    try {
        if (isHtmlFileName(srcAbs) && target.scheme === 'file') {
            const dst = target.fsPath;
            fs.accessSync(srcAbs, fs.constants.R_OK);   // 元が読めないなら保存先に触らない（ゴミ箱へ移してから失敗しない）
            if (fs.existsSync(dst)) {
                if (realOrSelf(dst) === realOrSelf(srcAbs)) { return; }
                try {
                    await vscode.workspace.fs.delete(target, { useTrash: true });
                } catch { /* ゴミ箱が使えない: 既存は残す（exportHtmlWithAssets が -N の名前で書く） */ }
            }
            const r = exportHtmlWithAssets(srcAbs, dst);
            notifyHtmlAssetResults([{ name: path.basename(srcAbs), result: r }]);
            return;
        }
        await vscode.workspace.fs.writeFile(target, fs.readFileSync(srcAbs));
    } catch (e) {
        vscode.window.showWarningMessage(String((e as Error).message || e));
    }
}

class FileViewerDocument implements vscode.CustomDocument {
    constructor(public readonly uri: vscode.Uri) {}
    dispose(): void { /* 保持リソースなし */ }
}

export class FileViewerProvider implements vscode.CustomReadonlyEditorProvider<FileViewerDocument> {
    /**
     * @param getFolders note フォルダ一覧の resolver（FR-FV-08 の In-App リンク逆引き用）。
     *   standalone 面は document.uri しか持たないため、所属 note を候補 folder 群から逆引きする。
     */
    constructor(
        private readonly context: vscode.ExtensionContext,
        private readonly getFolders?: () => string[]
    ) {}

    openCustomDocument(uri: vscode.Uri): FileViewerDocument {
        return new FileViewerDocument(uri);
    }

    async resolveCustomEditor(document: FileViewerDocument, webviewPanel: vscode.WebviewPanel): Promise<void> {
        const kind = isViewerTarget(path.basename(document.uri.fsPath));
        // localResourceRoots は生成時に一括設定（対象ファイルは resolve 時点で確定 — 動的書き換え不要）
        const fileDir = path.dirname(document.uri.fsPath);
        const localResourceRoots = [
            vscode.Uri.joinPath(this.context.extensionUri, 'media'),
            vscode.Uri.joinPath(this.context.extensionUri, 'out'),
            vscode.Uri.file(fileDir),
        ];
        // spec 20261119-1746-html-asset-import D6（paths.md V2）/ F4: note・standalone outliner の files/ の HTML は
        // 画像を ../images/（.out の imageDir のヒントなら ../media/ 等）で参照する（viewer が親で読んで埋め込む）
        // → 埋め込みの範囲（htmlAssetRootsOf = files/ の HTML なら note・outliner のフォルダ）を読めるようにする
        if (kind === 'html') {
            for (const r of htmlAssetRootsOf(document.uri.fsPath)) {
                if (r !== fileDir) { localResourceRoots.push(vscode.Uri.file(r)); }
            }
        }
        webviewPanel.webview.options = { enableScripts: true, localResourceRoots };

        // viewer 対象外 kind（あり得ないが防御）は openExternal のみ — 旧 `kind || 'html'` 既定は廃止
        // （FR-FV-16 / ADRL-0093: 未知 kind を html 面に落とさない）
        if (!kind) {
            await vscode.env.openExternal(document.uri);
            webviewPanel.webview.html = '<html><body>OS 既定アプリで開きました。</body></html>';
            return;
        }
        // 50MB 超はフォールバック（FR-FV-07）
        try {
            const stat = await vscode.workspace.fs.stat(document.uri);
            if (stat.size > VIEWER_SIZE_LIMIT) {
                await vscode.env.openExternal(document.uri);
                webviewPanel.webview.html = '<html><body>OS 既定アプリで開きました。</body></html>';
                return;
            }
        } catch { /* stat 失敗は viewer 側の読み込み失敗 UI に委ねる */ }

        // spec 20261119-1746 SEC-1: html は host が実体で確かめた埋め込みの一覧を渡す（viewer はこれに載るものだけ埋め込む）
        webviewPanel.webview.html = getFileViewerHtml(
            webviewPanel.webview, this.context.extensionUri, document.uri, kind,
            kind === 'html' ? { embedAllow: htmlEmbedAllowUris(webviewPanel.webview, document.uri.fsPath) } : undefined);

        // modern-2026（docs/design/modern-2026.md §7.14）: 開いたまま fractal.theme を変えたら viewer のタブも追従する。
        // notes / outliner の面は HTML を作り直すが、viewer は表示の状態（拡大率・位置・ページ）を失わないよう
        // data-fr-theme だけを差し替える（fileViewerContent.ts の inline script が受ける）
        const themeListener = vscode.workspace.onDidChangeConfiguration((e) => {
            if (!e.affectsConfiguration('fractal.theme')) { return; }
            const theme = migrateLegacyTheme(vscode.workspace.getConfiguration('fractal').get<string>('theme', 'auto'));
            void webviewPanel.webview.postMessage({ type: 'fractalTheme', theme });
        });
        webviewPanel.onDidDispose(() => themeListener.dispose());

        webviewPanel.webview.onDidReceiveMessage(async (message) => {
            if (!message) { return; }
            const fsPath = document.uri.fsPath;
            switch (message.type) {
                case 'openExternalFallback':
                    await vscode.env.openExternal(document.uri);
                    break;

                // FR-FV-08 / TASK-15: ツールバー 3 アクション。
                // `viewerOpenInNewTab` は **受けない**（standalone 面はボタン非表示 = webview から
                // そもそも送られない。design §10 の受け口マトリクスどおり）。
                case 'viewerCopyPath':
                    await vscode.env.clipboard.writeText(fsPath);
                    break;

                // Reveal in Finder（viewer toolbar）。notes / outliner 面と同じ message（revealLinkTarget）を受けるが、
                // standalone 面は payload の path を使わず自分の document（fsPath）だけを選択表示する
                case 'revealLinkTarget':
                    if (!fs.existsSync(fsPath)) {
                        vscode.window.showWarningMessage(t('fileNotFoundOrUnsafe'));
                        break;
                    }
                    await vscode.commands.executeCommand('revealFileInOS', document.uri);
                    break;

                case 'viewerCopyInAppLink': {
                    const link = buildInAppFileLinkFromFolders(this.getFolders ? this.getFolders() : [], fsPath);
                    if (!link) {
                        vscode.window.showWarningMessage(getWebviewMessages().viewerCopyInAppLinkFailed);
                        break;
                    }
                    await vscode.env.clipboard.writeText(link);
                    break;
                }

                case 'viewerExportFile':
                    // spec 20261119-1746 F5: HTML は参照先ごと（3 面とも exportViewerFile）
                    await exportViewerFile(fsPath);
                    break;
            }
        });
    }
}

export function registerFileViewer(context: vscode.ExtensionContext, getFolders?: () => string[]): void {
    const provider = new FileViewerProvider(context, getFolders);
    const options = {
        webviewOptions: { retainContextWhenHidden: true },   // 既存 2 provider と同一
        supportsMultipleEditorsPerDocument: false,
    };
    context.subscriptions.push(
        vscode.window.registerCustomEditorProvider('fractal.fileViewer', provider, options),
        vscode.window.registerCustomEditorProvider('fractal.fileViewerHtml', provider, options),
        // FR-FV-16: office=default / text,image=option（priority は per-viewType のため分離）
        vscode.window.registerCustomEditorProvider('fractal.fileViewerOffice', provider, options),
        vscode.window.registerCustomEditorProvider('fractal.fileViewerText', provider, options),
        vscode.window.registerCustomEditorProvider('fractal.fileViewerImage', provider, options),
        vscode.window.registerCustomEditorProvider('fractal.fileViewerDrawio', provider, options),
    );
}
