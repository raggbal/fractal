import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { AnyMarkdownEditorProvider } from './editorProvider';
import { OutlinerProvider, buildPdfExportDeps } from './outlinerProvider';
import { CanvasProvider } from './canvasProvider';
import { NotesFolderProvider } from './notesFolderProvider';
import { NotesEditorProvider } from './notesEditorProvider';
import { GoogleDriveAccount } from './gdrive-account';
import { registerFileViewer } from './fileViewerProvider';
import { initLocale, t } from './i18n/messages';
import { runNotesCleanup } from './notesCleanupCommand';
import { runSyncBaseCleanup, runEmptySyncTrash, resolveSyncTrashBucketPath } from './s3-sync-base-command';
import { readNoteS3BucketPath } from './s3-sync-base';
import { claimStartupSync, renewStartupSync, releaseStartupSync, fractalGlobalSync } from './sync-settings';
import { FractalSettingsPanels } from './fractalSettingsPanel';
import { IconLibraryPanel } from './iconLibraryPanel';
import { registryDisplayName } from './shared/notes-registry';
import { setRegisteredNotesProvider } from './shared/note-references';
import { createInUsePublisher, pathsUnder, readInUseRefs } from './shared/in-use-refs';
import { OutlinerClipboardStore } from './shared/outliner-clipboard-store';
import { outlinerClipboardRefs } from './shared/notes-cleanup-run';
import { importTerminology } from './shared/aws-translate';
import { readAwsSettings, awsErrorMessage, awsCredentialSource } from './shared/aws-settings';
import { parseTerminologySetting } from './shared/translate-terminology';
import { awsErrorTexts } from './shared/translate-host';
import { initTranslateLangs, setTranslateLangs, TRANSLATE_LANGS_KEY } from './shared/translate-langs';
import { applySettingsMigration, MigrationNotice, MigrationScope } from './shared/settings-migration';
import { runExportMdToPdf } from './shared/pdf-export-host';
import { newCanvasFileText, newOutlinerFileText } from './shared/standalone-new-file';

interface FractalLinkParams {
    noteFolderName: string;
    outFileId?: string;
    nodeId?: string;
    pageId?: string;
    mdFileId?: string;
    fileId?: string;
    canvasId?: string;
}

function parseFractalLink(url: string): FractalLinkParams | null {
    // FR-B11: 文法の単一真実 = src/shared/inapp-link-utils.js（生成側 webview と共有、
    // parse は最長一致順 page → md → node → out。2 実装非対称を防ぐため委譲する）
    const { parseFractalLink: parseShared } = require('./shared/inapp-link-utils');
    return parseShared(url);
}

/** spec 20261217-1248 D5: a note folder given with a link (a folder with outline.note, named as the link says) */
function isNoteFolderNamed(folder: unknown, name: string): folder is string {
    if (typeof folder !== 'string' || !folder || path.basename(folder) !== name) { return false; }
    try {
        return fs.statSync(folder).isDirectory() && fs.existsSync(path.join(folder, 'outline.note'));
    } catch {
        return false;
    }
}

/** spec 20261217-1248 D4: the file a caller (the desktop app's save panel) chose for a new file — a file: Uri with the extension */
function newFileTarget(target: unknown, ext: string): vscode.Uri | undefined {
    const u = target as vscode.Uri | undefined;
    if (!u || typeof u !== 'object' || u.scheme !== 'file' || typeof u.fsPath !== 'string') { return undefined; }
    return u.fsPath.toLowerCase().endsWith(ext) ? u : undefined;
}

/** 設定の整理（ADRL-0141）の移行の版。globalState（ユーザーの設定）と workspaceState（ワークスペースの設定）に 1 回ずつ */
const SETTINGS_MIGRATION_KEY = 'settingsMigration';
const SETTINGS_MIGRATION_VERSION = 1;

/** 名前が変わった・外れた設定を新しい設定へ 1 回だけ移し、移したことを知らせる */
async function migrateSettings(context: vscode.ExtensionContext): Promise<void> {
    const scopes: MigrationScope[] = [];
    if ((context.globalState.get<number>(SETTINGS_MIGRATION_KEY) ?? 0) < SETTINGS_MIGRATION_VERSION) {
        scopes.push('global');
    }
    if (vscode.workspace.workspaceFolders?.length && (context.workspaceState.get<number>(SETTINGS_MIGRATION_KEY) ?? 0) < SETTINGS_MIGRATION_VERSION) {
        scopes.push('workspace');
    }
    if (scopes.length === 0) {
        return;
    }
    try {
        const plan = await applySettingsMigration(vscode.workspace.getConfiguration('fractal'), scopes, {
            has: () => context.globalState.get(TRANSLATE_LANGS_KEY) !== undefined,
            set: (langs) => setTranslateLangs(langs),
        });
        if (scopes.includes('global')) {
            await context.globalState.update(SETTINGS_MIGRATION_KEY, SETTINGS_MIGRATION_VERSION);
        }
        if (scopes.includes('workspace')) {
            await context.workspaceState.update(SETTINGS_MIGRATION_KEY, SETTINGS_MIGRATION_VERSION);
        }
        // ふつうの移行（キーを aws* へ）は黙って済ませる（動きは変わらない）。知らせるのは動きが変わる・利用者がすることが
        // あるとき: S3 用と翻訳用のキーが違った（翻訳用のキーは使われなくなる）→ 見落とさないよう modal、用語集の名前が
        // 変わった（アップロードし直す）→ 通知。起動の直後はデスクトップ版にまだ note もウィンドウも無いことがあるので少し待つ
        const kept = plan.notices.find((n): n is Extract<MigrationNotice, { kind: 'awsTranslateKeysKept' }> => n.kind === 'awsTranslateKeysKept');
        const renamed = plan.notices.find((n): n is Extract<MigrationNotice, { kind: 'terminologyRenamed' }> => n.kind === 'terminologyRenamed');
        const renamedText = renamed ? t('settingsMigratedTerminologyRenamed').replace('{name}', () => renamed.name) : '';
        if (kept) {
            setTimeout(async () => {
                const open = t('settingsOpenAws');
                const detail = t('settingsMigratedAwsTranslateKeptDetail').replace('{s3Key}', () => kept.s3Key).replace('{translateKey}', () => kept.translateKey);
                const pick = await vscode.window.showWarningMessage(t('settingsMigratedAwsTranslateKept'), { modal: true, detail: renamedText ? `${detail}\n\n${renamedText}` : detail }, open);
                if (pick === open) {
                    await vscode.commands.executeCommand('workbench.action.openSettings', 'fractal.awsAccessKeyId');
                }
            }, 5000);
        } else if (renamed) {
            setTimeout(() => vscode.window.showInformationMessage(renamedText), 5000);
        }
    } catch (err: any) {
        // 書けなかった（settings.json が壊れているなど）: 次の起動でやり直す。古い設定は新しい設定を書き終えるまで消さない
        console.error('[Fractal] settings migration failed:', err);
        vscode.window.showWarningMessage(t('settingsMigrationFailed').replace('{error}', () => err?.message || String(err)));
    }
}

export function activate(context: vscode.ExtensionContext) {
    // Initialize localization
    const config = vscode.workspace.getConfiguration('fractal');
    initLocale(config.get<string>('language', 'default'), vscode.env.language);
    initTranslateLangs(context.globalState);
    const settingsMigrated = migrateSettings(context);
    
    console.log('Fractal is now active!');

    // Register the custom editor provider
    const provider = new AnyMarkdownEditorProvider(context);
    
    context.subscriptions.push(
        vscode.window.registerCustomEditorProvider(
            'fractal.editor',
            provider,
            {
                webviewOptions: {
                    // Note: retainContextWhenHidden can cause issues after extension updates
                    // because VSCode may try to restore old webview state with new extension code.
                    // We handle this by always clearing webview.html first in resolveCustomTextEditor.
                    retainContextWhenHidden: true,
                },
                supportsMultipleEditorsPerDocument: false,
            }
        )
    );

    // Register the outliner provider for .out files
    // spec 20261207-1302-outliner-db-link: DB リンク列の相手を解く note（thunk — canvas と同じく、メッセージを受けたときに評価する）
    const outlinerProvider = new OutlinerProvider(context, { getNoteFolders: () => notesFolderProvider.getAllFolders() });
    context.subscriptions.push(
        vscode.window.registerCustomEditorProvider(
            'fractal.outliner',
            outlinerProvider,
            {
                webviewOptions: {
                    retainContextWhenHidden: true,
                },
                supportsMultipleEditorsPerDocument: false,
            }
        )
    );

    // Register the canvas provider for .canvas files（spec 20261201-1713-canvas D3）
    // getNoteFolders は thunk（notesFolderProvider の宣言より後に、メッセージを受けたときに評価する）
    const canvasProvider = new CanvasProvider(context, {
        getNoteFolders: () => notesFolderProvider.getAllFolders(),
    });
    context.subscriptions.push(
        vscode.window.registerCustomEditorProvider(
            'fractal.canvas',
            canvasProvider,
            {
                webviewOptions: {
                    retainContextWhenHidden: true,
                },
                supportsMultipleEditorsPerDocument: false,
            }
        )
    );

    // Register the file viewer (read-only .pdf/.html — FR-FV-02, sprint 20260815-075428)
    // 第 2 引数 = note フォルダ resolver（FR-FV-08 の In-App リンク逆引き用）。standalone 面は
    // document.uri しか持たないため、候補 folder 群から所属 note を逆引きする。thunk なので
    // 評価は message 受信時（notesFolderProvider の宣言より後）— activate 時に触らない。
    registerFileViewer(context, () => notesFolderProvider.getAllFolders());

    // Register commands
    context.subscriptions.push(
        vscode.commands.registerCommand('fractal.openEditor', async () => {
            const activeEditor = vscode.window.activeTextEditor;
            if (activeEditor && activeEditor.document.languageId === 'markdown') {
                await vscode.commands.executeCommand(
                    'vscode.openWith',
                    activeEditor.document.uri,
                    'fractal.editor'
                );
            } else {
                vscode.window.showInformationMessage(t('openMarkdownFirst'));
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('fractal.insertTable', async () => {
            const rows = await vscode.window.showInputBox({
                prompt: t('numberOfRows'),
                value: '3',
                validateInput: (value) => {
                    const num = parseInt(value);
                    return isNaN(num) || num < 1 ? t('enterValidNumber') : null;
                }
            });
            if (!rows) return;

            const cols = await vscode.window.showInputBox({
                prompt: t('numberOfColumns'),
                value: '3',
                validateInput: (value) => {
                    const num = parseInt(value);
                    return isNaN(num) || num < 1 ? t('enterValidNumber') : null;
                }
            });
            if (!cols) return;

            const table = generateMarkdownTable(parseInt(rows), parseInt(cols));
            const editor = vscode.window.activeTextEditor;
            if (editor) {
                editor.edit(editBuilder => {
                    editBuilder.insert(editor.selection.active, table);
                });
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('fractal.insertToc', () => {
            const editor = vscode.window.activeTextEditor;
            if (editor) {
                editor.edit(editBuilder => {
                    editBuilder.insert(editor.selection.active, '[TOC]\n');
                });
            }
        })
    );

    // fractal.exportToPdf は notesEditorProvider / outlinerProvider が構築済みになる
    // 位置（Notes セクションの後）で登録する（3 provider の getActivePanelForPdf を deps 注入）。

    // Undo/Redo commands - forwarded to webview to bypass VSCode's native undo
    context.subscriptions.push(
        vscode.commands.registerCommand('fractal.undo', () => {
            provider.sendUndo();
        })
    );
    context.subscriptions.push(
        vscode.commands.registerCommand('fractal.redo', () => {
            if (!provider.sendRedo()) {
                // Fallback to built-in redo when our custom editor is not active
                vscode.commands.executeCommand('redo');
            }
        })
    );

    // Toggle source mode - forwarded to webview
    context.subscriptions.push(
        vscode.commands.registerCommand('fractal.toggleSourceMode', () => {
            provider.sendToggleSourceMode();
        })
    );

    // v10: Translate command - trigger translation from keyboard shortcut
    context.subscriptions.push(
        vscode.commands.registerCommand('fractal.translate', () => {
            provider.sendTranslate();
        })
    );

    // v0.207.25: Custom Terminology を Amazon Translate に upload (CSV/TMX)
    context.subscriptions.push(
        vscode.commands.registerCommand('fractal.updateTranslateTerminology', async () => {
            // 設定 fractal.translateTerminology のファイルを、ファイル名から作った名前でアップロードする（ADRL-0141）
            const config = vscode.workspace.getConfiguration('fractal');
            const wsRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
            const terminology = parseTerminologySetting(config.get<string>('translateTerminology', ''), wsRoot);
            if (!terminology.name) {
                vscode.window.showErrorMessage(t('terminologyFileNotSet'));
                return;
            }
            if (!terminology.filePath) {
                // 登録済みの用語集の名前: アップロードするものは無い（翻訳にはその名前を使う）
                const terminologyName = terminology.name;
                vscode.window.showInformationMessage(t('terminologyIsName').replace('{name}', () => terminologyName));
                return;
            }
            const { name, filePath } = terminology;
            const aws = readAwsSettings((k) => config.get(k));

            await vscode.window.withProgress(
                { location: vscode.ProgressLocation.Notification, title: t('terminologyUploading') },
                async () => {
                    try {
                        const result = await importTerminology({ ...aws, name, filePath });
                        const cnt = typeof result.termCount === 'number' ? ` (${result.termCount} terms)` : '';
                        vscode.window.showInformationMessage(t('terminologyUpdated') + `"${result.name}"${cnt}`);
                    } catch (err: any) {
                        vscode.window.showErrorMessage(t('terminologyUpdateFailed') + awsErrorMessage(err, awsErrorTexts()));
                    }
                }
            );
        })
    );

    // --- Notes (Activity Bar + WebviewPanel) ---
    const notesFolderProvider = new NotesFolderProvider(context);
    const notesEditorProvider = new NotesEditorProvider(context);
    // FR-NT-03 / FR-MV-01: editor provider が Notes Folder ツリーを更新・列挙できるよう配線
    notesEditorProvider.setFolderProvider(notesFolderProvider);
    // spec 20261214-0000-gdrive-sync D1・D2: Google Drive のログイン（1 つ — Notes のパネルとコマンドで同じもの。情報は context.secrets だけ）
    const googleDrive = new GoogleDriveAccount(context);
    context.subscriptions.push(googleDrive);
    notesEditorProvider.setGoogleDriveAccount(googleDrive);
    context.subscriptions.push(
        vscode.commands.registerCommand('fractal.googleDrive.signIn', () => googleDrive.signIn()),
        vscode.commands.registerCommand('fractal.googleDrive.signOut', () => googleDrive.signOut()),
        // spec 20261214-0000-gdrive-sync D7: S3 / Google Drive にあるノートを開く（今 Notes に出している Fractal の S3 の置き場所・マイドライブの Fractal/ の下から選んで受け取る）
        vscode.commands.registerCommand('fractal.openNoteFromRemote', () => notesEditorProvider.openNoteFromRemote()),
        // spec 20261214-1335-sync-global-defaults D6: すべて同期（Notes に出ている一覧 — アクティブの .fractal — のノートを順に、手動の同期と
        // 同じ道で。Notes の見出しのボタン・デスクトップ版の左の一覧の見出しと File のメニュー）
        vscode.commands.registerCommand('fractal.syncAllNotes', () => notesEditorProvider.syncAllNotes(notesFolderProvider.getFolders())),
    );
    // spec 20261214-1335-sync-global-defaults（2026-12-14 の改め）: 全体 = Fractal（.fractal の sync の欄）。ノートの全体の設定 = そのノートの
    // Fractal（今 Notes に出している Fractal に入っていればそれ・無ければ Fractal List の上から最初に入っている Fractal）の sync — 秒数は共通の
    // fractal.s3AutoSyncDelay。Fractal の同期の設定が変わったら（Fractal の設定の画面・.fractal を外で書き換えた・Notes に出す Fractal を変えた）
    // 自動同期と開いているノートの Tools タブを出し直す
    const fractalSyncOf = (file: string | undefined) => fractalGlobalSync(
        file ? { file, name: registryDisplayName(file), sync: notesFolderProvider.getRegistrySync(file) } : null,
        (k) => vscode.workspace.getConfiguration('fractal').get(k));
    notesEditorProvider.setGlobalSyncResolver((note, fractal) => {
        // fractal = その Fractal の設定で（Fractal の設定の画面のすべて同期 — そのノートが入っているときだけ: 2 回目のレビュー 7）
        const inFractal = !!fractal && notesFolderProvider.getNotesOf(fractal).some((p) => path.resolve(p) === path.resolve(note));
        return fractalSyncOf(inFractal ? fractal : notesFolderProvider.fractalOfNote(note));
    });
    // ノートでなく Fractal から（2026-12-15 の改め: S3 にあるノートを開く — その Fractal の S3 の置き場所。registry が無ければ今 Notes に出している Fractal）
    notesEditorProvider.setFractalSyncResolver((registry) => fractalSyncOf(
        registry && notesFolderProvider.getRegistries().includes(registry) ? registry : notesFolderProvider.getActiveRegistry()));
    context.subscriptions.push(notesFolderProvider.lists.onDidChangeTreeData(() => notesEditorProvider.onGlobalSyncChanged()));
    // 「Fractal の設定」の画面（Fractal List の行の ⚙・Notes の見出しの ⚙ — 同期の設定・すべて同期・S3 / Google Drive にあるノートを開く）
    const fractalSettings = new FractalSettingsPanels(context, { folders: notesFolderProvider, notes: notesEditorProvider, googleDrive: () => googleDrive });
    fractalSettings.watchGoogleDrive(googleDrive);
    context.subscriptions.push(
        fractalSettings,
        // item = Fractal List の行（file）。focus: 's3Location' = S3 の場所の欄へ（S3 にあるノートを開く — 置き場所が無いときの案内: 2026-12-15 の改め）
        vscode.commands.registerCommand('fractal.openFractalSettings', (item?: { file?: string; focus?: string }) => fractalSettings.open(
            item && typeof item.file === 'string' ? item.file : undefined, item && item.focus === 's3Location' ? { focus: 's3Location' } : {})),
    );
    // spec 20261216-0347-icon-library-manager D6: アイコン集の画面（キャンバスのアイコンの一覧の「アイコン集を足す…」「管理…」・コマンドパレット・
    // デスクトップ版の設定の画面の行から — 置き場 ~/.fractal/icon-libraries.json を見張り、変わったら開いているキャンバスの一覧も出し直す）
    const iconLibraryPanel = new IconLibraryPanel(context);
    context.subscriptions.push(
        iconLibraryPanel,
        vscode.commands.registerCommand('fractal.manageIconLibraries', () => iconLibraryPanel.open()),
    );
    // spec 20261207-1323-cleanup-reference-safety D1 / D3: 削除・移動の後始末（NotesFileManager → notes-asset-mover.cleanupSources）も、
    // ほかの登録した note からの In-App リンク・パスを Clean Unused Files と同じに数える（登録したすべての一覧の note — D10 の和集合）
    setRegisteredNotesProvider(() => notesFolderProvider.getAllFolders());

    // spec 20261216-0102-mcp-remaining-parity D5（見直し 3 回目 b の 1）: 切り取り / コピー中のノードの参照（貼るまで .out に無い）と、VS Code の
    // エディタで保存していない note の文書は、この process のメモリの中にしか無い。note の外の印（~/.fractal/in-use/<pid>.json — in-use-refs）に
    // 書き、MCP の fractal_cleanup と別のウィンドウの Clean Unused Files が数える（切り取り中のノードの画像をゴミ箱へ移さない）。終わるときに消す
    const inUse = createInUsePublisher(() => ({
        clipboard: outlinerClipboardRefs(),
        unsaved: (() => {
            const dirty = (vscode.workspace.textDocuments || []).filter((d) => d.isDirty && d.uri.scheme === 'file').map((d) => d.uri.fsPath);
            if (!dirty.length) { return []; }
            return notesFolderProvider.getAllFolders().flatMap((note) => pathsUnder(note, dirty));
        })(),
    }));
    context.subscriptions.push(
        OutlinerClipboardStore.onChange(() => inUse.publish()),
        { dispose: () => inUse.dispose() },
    );
    // 保存していない文書の組が変わる知らせ（打つたびにも来る — publish は debounce して、組が同じなら書かない）。デスクトップ版の shim に無ければ張らない
    for (const ev of [vscode.workspace.onDidChangeTextDocument, vscode.workspace.onDidSaveTextDocument, vscode.workspace.onDidCloseTextDocument]) {
        if (typeof ev !== 'function') { continue; }
        const d = ev(() => inUse.publish());
        if (d && typeof d.dispose === 'function') { context.subscriptions.push(d); }
    }

    // FR-PDF-01/05/07: md → PDF エクスポート（design/system.md §5）。
    // 3 provider の getActivePanelForPdf を thunk で deps 注入し、対象解決→HTML 回収
    // →dialog→core→spawn→掃除の編成は runExportMdToPdf に委譲。deps は 3 面のボタンと同じ buildPdfExportDeps
    // （execFile は正典の nodeExecFile — 時間切れを返す: spec 20261213-2155-canvas-export-whole D10。写しを持たない）。
    context.subscriptions.push(
        vscode.commands.registerCommand('fractal.exportToPdf', () => {
            const deps = buildPdfExportDeps(
                () => [
                    provider.getActivePanelForPdf(),
                    notesEditorProvider.getActivePanelForPdf(),
                    outlinerProvider.getActivePanelForPdf(),
                ],
                (key) => t(key as any)
            );
            void runExportMdToPdf(deps);
        })
    );

    const notesTreeView = vscode.window.createTreeView('notesExplorer', {
        treeDataProvider: notesFolderProvider,
        dragAndDropController: notesFolderProvider,
    });
    notesFolderProvider.setTreeView(notesTreeView);
    // spec 20261026-1845-fractal-file-views D4: 上の Fractal List ビュー（登録した .fractal）
    const notesListsView = vscode.window.createTreeView('notesLists', { treeDataProvider: notesFolderProvider.lists });
    context.subscriptions.push(notesTreeView, notesListsView, notesFolderProvider);
    // D3: 初回は ~/.fractal/default.fractal を作って今までの Note を入れる
    const notesRegistryReady = notesFolderProvider.initialize();

    // spec 20261214-1335-sync-global-defaults D7: 起動したとき — 設定の移行（AWS の設定 — ADRL-0141）と Notes の一覧を読み終えて少し待ってから
    // （開き直す note を先に開かせる）、実効の自動同期がオンの登録したノート（すべての一覧・開いていないもの）を背景で 1 回ずつ同期する
    // （自動同期と同じ — 画面を止めない・聞かない。基準の無いノートは飛ばして状態に出す）。
    // 2026-12-14 のレビュー: ウィンドウをまたいで 1 回（VS Code はウィンドウごとに拡張機能が動く — globalState は共通）。印（走らせている
    // ウィンドウ・時刻 — sync-settings の claimStartupSync）は起動してすぐに取り、ほかのウィンドウが走らせている間は走らせない。同じときに
    // 開いたウィンドウは後から書いたほうが走る（走らせる前にもう一度確かめる）。ノートごとに印の時刻を進め、終えたら（・ウィンドウを閉じて
    // やめたら）印を外す（次に開いた・Reload Window のウィンドウはまた同期する — 2 回目のレビュー）。終えずに落ちたウィンドウの印は時間で切れる
    const startupWindowId = `${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    const startupClaimed = claimStartupSync(context.globalState, startupWindowId, Date.now()).catch(() => false);
    const keepStartupLease = () => renewStartupSync(context.globalState, startupWindowId, Date.now()).catch(() => false);
    let startupSyncTimer: ReturnType<typeof setTimeout> | undefined;
    let startupSyncCancelled = false;
    void Promise.all([settingsMigrated, notesRegistryReady.catch(() => undefined)]).then(() => {
        if (startupSyncCancelled) { return; }
        startupSyncTimer = setTimeout(() => {
            startupSyncTimer = undefined;
            void (async () => {
                if (!(await startupClaimed) || !(await keepStartupLease())) { return; }
                try {
                    await notesEditorProvider.syncNotesOnStartup(notesFolderProvider.getAllFolders(), { keepGoing: keepStartupLease });
                } finally {
                    await releaseStartupSync(context.globalState, startupWindowId).catch(() => undefined);   // 終えた — 印を外す
                }
            })().catch((err) => console.warn('[Fractal] startup sync failed:', err));
        }, STARTUP_SYNC_DELAY_MS);
        // 待っている間だけのタイマーでプロセスを生かし続けない（終わるプロセスを 3 秒待たせない）
        startupSyncTimer.unref?.();
    });
    context.subscriptions.push({ dispose: () => {
        startupSyncCancelled = true;
        if (startupSyncTimer) { clearTimeout(startupSyncTimer); }
        // ウィンドウを閉じた — このウィンドウの印なら外す（走らせる前でも・途中でも）
        void releaseStartupSync(context.globalState, startupWindowId).catch(() => undefined);
    } });

    // 2026-12-14 のレビュー: 登録から外した・動かしたノートの自動同期の上書き（この PC の globalState）を片付ける — 一覧を読み終えてから・
    // 一覧が変わるたびに（読み終える前は登録が分からない — 消さない）
    let notesRegistryLoaded = false;
    const reconcileOverrides = () => { if (notesRegistryLoaded) { void notesEditorProvider.reconcileSyncOverrides(); } };
    void notesRegistryReady.catch(() => undefined).then(() => { notesRegistryLoaded = true; reconcileOverrides(); });
    context.subscriptions.push(notesFolderProvider.onDidChangeTreeData(reconcileOverrides), notesFolderProvider.lists.onDidChangeTreeData(reconcileOverrides));

    // Notes 一覧ファイル（.fractal）の切替・追加・作成・解除
    context.subscriptions.push(
        vscode.commands.registerCommand('fractal.activateNotesRegistry', (file: string) => notesFolderProvider.activateRegistry(file)),
        vscode.commands.registerCommand('fractal.switchNotesRegistry', () => notesFolderProvider.switchRegistry()),
        vscode.commands.registerCommand('fractal.openNotesRegistry', () => notesFolderProvider.openRegistry()),
        vscode.commands.registerCommand('fractal.createNotesRegistry', () => notesFolderProvider.createRegistry()),
        vscode.commands.registerCommand('fractal.removeNotesRegistry', (item) => notesFolderProvider.removeRegistry(item)),
        vscode.commands.registerCommand('fractal.revealNotesRegistry', (item?: { file?: string }) => {
            if (item?.file) vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(item.file));
        }),
        vscode.commands.registerCommand('fractal.revealNotesFolder', (item?: { folderPath?: string }) => {
            if (item?.folderPath) vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(item.folderPath));
        }),
        vscode.commands.registerCommand('fractal.newNote', async () => {
            const folderPath = await notesFolderProvider.newNote();
            if (folderPath) await notesEditorProvider.openNotesFolder(folderPath);
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('fractal.addNotesFolder', () => {
            notesFolderProvider.addFolder();
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('fractal.removeNotesFolder', (item) => {
            notesFolderProvider.removeFolder(item);
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('fractal.openNotesFolder', (folderPath: string) => {
            notesEditorProvider.openNotesFolder(folderPath);
        })
    );

    // notes-flat-storage (2026-07-07): 旧レイアウト（<outId>/ / _notes_md/）を
    // 共有フラット（md=Note 直下、images/files=共有）へ移行する手動コマンド。
    // dry-run 提示 → 承認 → validate → execute（アトミック / 失敗時ロールバック）。
    context.subscriptions.push(
        vscode.commands.registerCommand('fractal.migrateToFlatLayout', async (item?: { folderPath?: string }) => {
            const flatMigrate = await import('./shared/flat-migrate');
            // 対象 Note フォルダを決定（ツリー item.folderPath > 登録フォルダから選択）
            let target = item && item.folderPath;
            if (!target) {
                const folders = notesFolderProvider.getFolders();
                if (folders.length === 0) {
                    vscode.window.showInformationMessage('No notes folders registered.');
                    return;
                }
                const pick = await vscode.window.showQuickPick(
                    folders.map(f => ({ label: path.basename(f), description: f, folderPath: f })),
                    { title: 'Migrate to flat layout: select a notes folder' }
                );
                if (!pick) return;
                target = pick.folderPath;
            }
            try {
                const plan = flatMigrate.planMigration(target);
                const s = flatMigrate.summarizePlan(plan);
                if (s.total === 0) {
                    vscode.window.showInformationMessage('Already flat — nothing to migrate.');
                    return;
                }
                const proceed = await vscode.window.showWarningMessage(
                    `Migrate to flat layout?\n\nPages: ${s.pages}, Images: ${s.images}, Files: ${s.files} (total ${s.total})` +
                    (s.conflicts > 0 ? `\n⚠️ ${s.conflicts} name collision(s) — will abort validation.` : ''),
                    { modal: true },
                    'Migrate'
                );
                if (proceed !== 'Migrate') return;
                const v = flatMigrate.validatePlan(plan);
                if (!v.ok) {
                    vscode.window.showErrorMessage(`Migration aborted (no files moved):\n${v.reasons.slice(0, 5).join('\n')}`);
                    return;
                }
                const res = flatMigrate.executePlan(plan);
                if (res.rolledBack) {
                    vscode.window.showErrorMessage(`Migration failed and was rolled back (old layout restored): ${res.error ?? ''}`);
                } else {
                    vscode.window.showInformationMessage(`Migrated ${res.executedMoves} item(s) to flat layout. Reopen the note to see changes.`);
                }
            } catch (e) {
                vscode.window.showErrorMessage(`Migration error: ${String((e as Error).message || e)}`);
            }
        })
    );

    // In-app link navigation command
    context.subscriptions.push(
        vscode.commands.registerCommand('fractal.navigateInAppLink', async (linkUrl: string, noteFolder?: string) => {
            const parsed = parseFractalLink(linkUrl);
            if (!parsed) {
                vscode.window.showErrorMessage('Invalid in-app link format');
                return;
            }
            // spec 20261217-1248-desktop-standalone-files D5: a file of a note opened from Finder (the desktop app knows its note
            // folder — it need not be in any list, and another listed note may have the same name): that note, then the file
            const explicit = isNoteFolderNamed(noteFolder, parsed.noteFolderName) ? noteFolder : undefined;
            // D10: リンクは登録した全一覧の Note で解決する
            const folders = notesFolderProvider.getAllFolders();
            const folderPath = explicit ?? folders.find(f => path.basename(f) === parsed.noteFolderName);
            if (!folderPath) {
                vscode.window.showErrorMessage(`Notes folder "${parsed.noteFolderName}" not found. Register it in the Notes panel first.`);
                return;
            }
            if (parsed.pageId) {
                // Page link: open md in CURRENT note's sidepanel (no note/outliner switch)
                // Resolve file path from target note's folder, then open in current panel
                const pagePath = notesEditorProvider.resolvePagePath(folderPath, parsed.outFileId!, parsed.pageId!);
                if (pagePath && explicit) {
                    // D5: the page of that note — its note opens (or comes forward), then the page in its side panel
                    await notesEditorProvider.openNotesFolder(folderPath);
                    await notesEditorProvider.openPageInNote(folderPath, pagePath);
                } else if (pagePath) {
                    notesEditorProvider.openPageInCurrentPanel(pagePath);
                } else {
                    vscode.window.showWarningMessage('Page file not found');
                }
            } else {
                // Node / out / md link: navigate to note then delegate
                // (FR-B11: out link = nodeId なしで outliner を開くだけ / md link = mdFileId 経由で
                //  main pane に md を開く。分岐は navigateToLink 側)
                await notesEditorProvider.openNotesFolder(folderPath);
                setTimeout(() => {
                    notesEditorProvider.navigateToLink(folderPath, parsed);
                }, 500);
            }
        })
    );

    // Outliner scope commands - forwarded to webview
    context.subscriptions.push(
        vscode.commands.registerCommand('fractal.scopeIn', () => {
            outlinerProvider.sendScopeIn();
        })
    );
    context.subscriptions.push(
        vscode.commands.registerCommand('fractal.scopeOut', () => {
            outlinerProvider.sendScopeOut();
        })
    );

    // v0.207.34: Cmd+\ で右サイドパネル (notes 左 file panel / md outline panel) を toggle
    // 全 provider に dispatch — 各 provider は activeWebviewPanel に message を post する
    // (`when` 句で keybinding 側を 1 context に絞っているので、実際に発火するのは 1 つ)
    context.subscriptions.push(
        vscode.commands.registerCommand('fractal.toggleSidebar', () => {
            provider.sendToggleSidebar();
            outlinerProvider.sendToggleSidebar();
            notesEditorProvider.sendToggleSidebar();
        })
    );

    // New outliner file
    context.subscriptions.push(
        vscode.commands.registerCommand('fractal.newOutliner', async (target?: vscode.Uri) => {
            // spec 20261217-1248-desktop-standalone-files D4: the desktop app's File > New File > Outliner… asks where with the
            // save panel (its own check asks before replacing a file that is there) and passes that place — the same file,
            // opened the same way
            const placed = newFileTarget(target, '.out');
            if (placed) {
                const basename = path.basename(placed.fsPath).replace(/\.out$/i, '');
                await vscode.workspace.fs.writeFile(placed, Buffer.from(newOutlinerFileText(basename), 'utf8'));
                await vscode.commands.executeCommand('vscode.openWith', placed, 'fractal.outliner');
                return;
            }
            const name = await vscode.window.showInputBox({
                prompt: 'Enter outliner file name (without .out extension)',
                placeHolder: 'my-notes',
                validateInput: (value) => {
                    if (!value || !value.trim()) { return 'File name is required'; }
                    if (/[/\\:*?"<>|]/.test(value)) { return 'Invalid characters in file name'; }
                    return null;
                }
            });
            if (!name) { return; }

            const folders = vscode.workspace.workspaceFolders;
            let targetDir: vscode.Uri;
            if (folders && folders.length > 0) {
                targetDir = folders[0].uri;
            } else {
                const selected = await vscode.window.showOpenDialog({
                    canSelectFiles: false,
                    canSelectFolders: true,
                    canSelectMany: false,
                    title: 'Select folder for outliner file'
                });
                if (!selected || !selected[0]) { return; }
                targetDir = selected[0];
            }

            const fileName = name.trim().endsWith('.out') ? name.trim() : `${name.trim()}.out`;
            const fileUri = vscode.Uri.joinPath(targetDir, fileName);

            try {
                await vscode.workspace.fs.stat(fileUri);
                vscode.window.showWarningMessage(`File "${fileName}" already exists.`);
                return;
            } catch {
                // File doesn't exist — good
            }

            // Notes mode と同じ命名規則で初期化（standalone-new-file.ts — デスクトップ版の File > New File と同じ中身）
            const basename = name.trim().replace(/\.out$/, '');
            await vscode.workspace.fs.writeFile(fileUri, Buffer.from(newOutlinerFileText(basename), 'utf8'));
            await vscode.commands.executeCommand('vscode.openWith', fileUri, 'fractal.outliner');
        })
    );

    // New canvas file（spec 20261201-1713-canvas。fractal.newOutliner と同じ流れ）
    context.subscriptions.push(
        vscode.commands.registerCommand('fractal.newCanvas', async (target?: vscode.Uri) => {
            // spec 20261217-1248 D4: the place the desktop app's save panel chose (see fractal.newOutliner)
            const placed = newFileTarget(target, '.canvas');
            if (placed) {
                const title = path.basename(placed.fsPath).replace(/\.canvas$/i, '');
                await vscode.workspace.fs.writeFile(placed, Buffer.from(newCanvasFileText(title), 'utf8'));
                await vscode.commands.executeCommand('vscode.openWith', placed, 'fractal.canvas');
                return;
            }
            const name = await vscode.window.showInputBox({
                prompt: 'Enter canvas file name (without .canvas extension)',
                placeHolder: 'my-board',
                validateInput: (value) => {
                    if (!value || !value.trim()) { return 'File name is required'; }
                    if (/[/\\:*?"<>|]/.test(value)) { return 'Invalid characters in file name'; }
                    return null;
                }
            });
            if (!name) { return; }

            const folders = vscode.workspace.workspaceFolders;
            let targetDir: vscode.Uri;
            if (folders && folders.length > 0) {
                targetDir = folders[0].uri;
            } else {
                const selected = await vscode.window.showOpenDialog({
                    canSelectFiles: false,
                    canSelectFolders: true,
                    canSelectMany: false,
                    title: 'Select folder for canvas file'
                });
                if (!selected || !selected[0]) { return; }
                targetDir = selected[0];
            }

            const trimmed = name.trim();
            const fileName = trimmed.endsWith('.canvas') ? trimmed : `${trimmed}.canvas`;
            const fileUri = vscode.Uri.joinPath(targetDir, fileName);

            try {
                await vscode.workspace.fs.stat(fileUri);
                vscode.window.showWarningMessage(`File "${fileName}" already exists.`);
                return;
            } catch {
                // File doesn't exist — good
            }

            // 中身は正典（canvas-model）で作る（L-20261109-new-out-node-format — standalone-new-file.ts）
            const title = trimmed.replace(/\.canvas$/, '');
            // id = ファイル名（In-App リンクの canvasId = ファイル名と揃える — D4。Notes の createCanvasFile と同じ）
            await vscode.workspace.fs.writeFile(fileUri, Buffer.from(newCanvasFileText(title), 'utf8'));
            await vscode.commands.executeCommand('vscode.openWith', fileUri, 'fractal.canvas');
        })
    );

    // Open markdown file in standard text editor
    context.subscriptions.push(
        vscode.commands.registerCommand('fractal.openAsText', async (uri?: vscode.Uri) => {
            // Get URI from argument (context menu) or active editor
            let targetUri = uri;
            if (!targetUri) {
                const activeTab = vscode.window.tabGroups.activeTabGroup.activeTab;
                if (activeTab && activeTab.input && (activeTab.input as any).uri) {
                    targetUri = (activeTab.input as any).uri;
                }
            }
            
            if (targetUri) {
                // Open with default text editor
                await vscode.commands.executeCommand('vscode.openWith', targetUri, 'default');
            } else {
                vscode.window.showWarningMessage(t('openMarkdownFirst'));
            }
        })
    );

    // Compare markdown files as text
    context.subscriptions.push(
        vscode.commands.registerCommand('fractal.compareAsText', async (uri?: vscode.Uri, uris?: vscode.Uri[]) => {
            const fs = require('fs');
            const path = require('path');
            const os = require('os');
            
            let file1Uri: vscode.Uri | undefined;
            let file2Uri: vscode.Uri | undefined;
            
            // Check if multiple files are selected (2 files)
            if (uris && uris.length === 2) {
                // Two files selected - skip file dialog
                file1Uri = uris[0];
                file2Uri = uris[1];
            } else {
                // Single file or no selection - use original behavior
                file1Uri = uri;
                if (!file1Uri) {
                    const activeTab = vscode.window.tabGroups.activeTabGroup.activeTab;
                    if (activeTab && activeTab.input && (activeTab.input as any).uri) {
                        file1Uri = (activeTab.input as any).uri;
                    }
                }
                
                if (!file1Uri) {
                    vscode.window.showWarningMessage(t('openMarkdownFirst'));
                    return;
                }

                // Let user select file to compare with
                const compareFileUri = await vscode.window.showOpenDialog({
                    canSelectFiles: true,
                    canSelectFolders: false,
                    canSelectMany: false,
                    filters: {
                        'Markdown': ['md', 'markdown']
                    },
                    title: t('selectFileToCompare')
                });

                if (compareFileUri && compareFileUri[0]) {
                    file2Uri = compareFileUri[0];
                }
            }
            
            if (!file1Uri || !file2Uri) {
                return;
            }
            
            // Read both files
            const content1 = fs.readFileSync(file1Uri.fsPath, 'utf8');
            const content2 = fs.readFileSync(file2Uri.fsPath, 'utf8');
            
            const fileName1 = path.basename(file1Uri.fsPath);
            const fileName2 = path.basename(file2Uri.fsPath);
            
            // Create temp files with .txt extension (won't trigger custom editor)
            // Use timestamp to avoid conflicts
            const timestamp = Date.now();
            const tempDir = os.tmpdir();
            const tempFile1 = path.join(tempDir, `anymd-compare-${timestamp}-1-${fileName1}.txt`);
            const tempFile2 = path.join(tempDir, `anymd-compare-${timestamp}-2-${fileName2}.txt`);
            
            fs.writeFileSync(tempFile1, content1, 'utf8');
            fs.writeFileSync(tempFile2, content2, 'utf8');
            
            const tempUri1 = vscode.Uri.file(tempFile1);
            const tempUri2 = vscode.Uri.file(tempFile2);
            
            // Open diff view
            const title = `${fileName1} ↔ ${fileName2}`;
            await vscode.commands.executeCommand('vscode.diff', tempUri1, tempUri2, title);
            
            // Note: Temp files are left in temp directory and will be cleaned up by OS
            // Attempting to track and delete them caused issues with the diff view
        })
    );

    // Clean unused files in Note (全 note 一気モード)
    // spec 20261207-1323-cleanup-reference-safety: 登録した全 note（すべての一覧）の In-App リンク・パスを数え（RN-4 / CU-12）、
    // 数える前・消す前に開いている Notes パネルの保存待ちの編集を書き出す（D6）
    context.subscriptions.push(
        vscode.commands.registerCommand('fractal.cleanUnusedFilesInNote', async () => {
            await runNotesCleanup({
                mainFolderPaths: notesFolderProvider.getFolders(),
                allNoteFolders: notesFolderProvider.getAllFolders(),
                flushPendingSaves: () => notesEditorProvider.flushPendingSaves(),
                // ほかのウィンドウ・デスクトップ版で切り取り中のノード・保存していない文書（~/.fractal/in-use）も数える
                otherInUse: () => readInUseRefs({ excludePid: process.pid }),
            });
        })
    );

    // Clean unused files in Current Note (自ノート限定モード)
    context.subscriptions.push(
        vscode.commands.registerCommand('fractal.cleanUnusedFilesInCurrentNote', async () => {
            const activeMainFolderPath = notesEditorProvider.getActiveMainFolderPath();
            if (!activeMainFolderPath) {
                vscode.window.showWarningMessage('No active Notes editor found. Open a note first.');
                return;
            }
            await runNotesCleanup({
                mainFolderPaths: [activeMainFolderPath],
                allNoteFolders: notesFolderProvider.getAllFolders(),
                flushPendingSaves: () => notesEditorProvider.flushPendingSaves(),
                otherInUse: () => readInUseRefs({ excludePid: process.pid }),
            });
        })
    );

    // spec 20261207-1238-s3-sync-merge AC-4: 同期の基準を掃除（~/.fractal/sync-base — 大きさを見て選んで消す）
    context.subscriptions.push(
        vscode.commands.registerCommand('fractal.cleanSyncBase', () => runSyncBaseCleanup({
            registeredNotes: notesFolderProvider.getAllFolders(),
            registryComplete: notesFolderProvider.getRegistryStates().every((s) => !s.error),
            t,
            showQuickPick: async (items, o) => vscode.window.showQuickPick(items, { canPickMany: true, title: o.title, placeHolder: o.placeHolder }),
            confirm: async (message, detail, button) => (await vscode.window.showWarningMessage(message, { modal: true, detail }, button)) === button,
            showInformationMessage: (m) => { void vscode.window.showInformationMessage(m); },
        }))
    );
    // spec 20261207-1238-s3-sync-merge D4: 開いている note の S3 の同期のゴミ箱（<prefix>.fractal-trash/）を、確かめてから空にする
    context.subscriptions.push(
        vscode.commands.registerCommand('fractal.emptyS3SyncTrash', async () => {
            const aws = readAwsSettings((k) => vscode.workspace.getConfiguration('fractal').get(k));
            if (awsCredentialSource(aws) === 'invalid') { vscode.window.showErrorMessage(t('awsKeysIncomplete')); return; }
            const notePath = notesEditorProvider.getActiveMainFolderPath();
            // 保存したパスが無ければ（Sync は入力欄のパスで動く）、その note を最後に同期した場所
            const bucketPath = notePath ? resolveSyncTrashBucketPath(notePath, readNoteS3BucketPath(notePath)) : null;
            try {
                await runEmptySyncTrash({
                    notePath,
                    config: notePath && bucketPath ? { ...aws, bucketPath, localPath: notePath } : null,
                    t,
                    confirm: async (message, detail, button) => (await vscode.window.showWarningMessage(message, { modal: true, detail }, button)) === button,
                    showInformationMessage: (m) => { void vscode.window.showInformationMessage(m); },
                });
            } catch (err) {
                vscode.window.showErrorMessage(awsErrorMessage(err, awsErrorTexts()));
            }
        })
    );
}

/** 起動したときの背景の同期を始めるまで（spec 20261214-1335-sync-global-defaults D7 — 開き直す note・ウィンドウが先に出るように） */
const STARTUP_SYNC_DELAY_MS = 3000;

function generateMarkdownTable(rows: number, cols: number): string {
    let table = '|';
    for (let c = 0; c < cols; c++) {
        table += ` Header ${c + 1} |`;
    }
    table += '\n|';
    for (let c = 0; c < cols; c++) {
        table += ' --- |';
    }
    for (let r = 0; r < rows - 1; r++) {
        table += '\n|';
        for (let c = 0; c < cols; c++) {
            table += ` Cell |`;
        }
    }
    table += '\n';
    return table;
}

export function deactivate() {}
