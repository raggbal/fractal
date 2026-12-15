import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { getCanvasWebviewContent, getBrokenCanvasHtml, classifyCanvasContent } from './canvasWebviewContent';
import { t, getWebviewMessages, initLocale } from './i18n/messages';
import { recordSelfWrite, isRecentSelfWrite, clearSelfWrites } from './shared/self-write-registry';
import { getCurrentTheme } from './shared/vscode-settings-provider';
import * as flatLayout from './shared/flat-layout';
import { isViewerTarget, VIEWER_SIZE_LIMIT, viewerViewType } from './shared/viewer-target';
// 正典（Notes の message handler と同じ関数 — L-20261027-mcp-mirror-drift。写しを持たない）
import {
    resolveCanvasLinks, resolveCanvasPastePaths, saveCanvasImageFile, saveCanvasFileData, resolveCanvasFileSrc, resolveCanvasFiles,
    listCanvasLinkCandidates, CANVAS_MAX_RESOLVE, CanvasLinkInfo, CanvasPathLink, CanvasPasteImageTarget, CanvasLinkCandidate,
    readCanvasExportImages,
} from './shared/notes-canvas-host';
// spec 20261208-1211-canvas-selection-image: 選んだもの・全体の画像のコピー / 保存・PDF として保存（spec 20261213-2155-canvas-export-whole —
// Notes の message handler と同じ関数）
import { handleCanvasImageExport } from './shared/canvas-image-export-host';
// spec 20261207-1143-canvas-icon-libraries: アイコン集の正典（Notes の message handler と同じ関数）。spec 20261216-0347-icon-library-manager D1:
// 集の並びは置き場 ~/.fractal/icon-libraries.json（loadCanvasIconLibraries — 無ければ今の設定から 1 回だけ移す）・変わったら onIconLibrariesChanged
import { listCanvasIconLibraries, readCanvasIconThumbs, placeCanvasIcon } from './shared/canvas-icon-libraries';
import { onIconLibrariesChanged } from './shared/icon-library-store';
import { hostIconLibraries } from './iconLibraryPanel';
import { canonicalPath } from './shared/linkedfd-boundary';

// 正典（src/shared の手書き JS）。extension.ts の parseFractalLink と同じく require で読む
// eslint-disable-next-line @typescript-eslint/no-var-requires
const CanvasModel = require('./shared/canvas-model');
// spec 20261215-1541-mcp-canvas-write D4: 保存の衝突（外が先に書いた）を混ぜる 3-way の正典（S3 / Google Drive の同期・Notes の host・画面と同じ関数）
// eslint-disable-next-line @typescript-eslint/no-var-requires
const CanvasMerge = require('./shared/canvas-merge');

/** 保存の衝突の基準を引くために覚える、この画面とやり取りした最近の中身の数（送った・受けた中身 — 正典 CanvasMerge.createRecentTexts） */
const CANVAS_RECENT_TEXTS = 8;

type CanvasMergeFn = (baseText: string | null, oursText: string, theirsText: string, opts?: { id: string }) => { text: string; conflicts: number } | null;

export type { CanvasLinkInfo, CanvasPathLink, CanvasPasteImageTarget };

export interface CanvasProviderDeps {
    /** 登録済みの Notes フォルダ（D10: In-App リンクは全一覧の和集合で解決） */
    getNoteFolders: () => string[];
    /** 差し替え（テスト等）。無ければ正典 notes-canvas-host の resolveCanvasLinks / resolveCanvasPastePaths */
    resolveLinks?: (urls: string[]) => CanvasLinkInfo[] | Promise<CanvasLinkInfo[]>;
    /** images = 画像のファイルのパスを写す先（この canvas の images/） */
    resolvePastePaths?: (paths: string[], images: CanvasPasteImageTarget) => CanvasPathLink[] | Promise<CanvasPathLink[]>;
    /** 差し替え（テスト — 混ぜる途中の失敗）。無ければ正典 canvas-merge の mergeCanvasText */
    mergeCanvasText?: CanvasMergeFn;
}

/** i18n の文言（webview の表のキー。足りなければ英語の既定） */
function msgOr(key: string, fallback: string): string {
    const v = (getWebviewMessages() as unknown as Record<string, string | undefined>)[key];
    return typeof v === 'string' && v ? v : fallback;
}

/**
 * CanvasProvider — .canvas 用 Custom Text Editor Provider（spec 20261201-1713-canvas D3 / D6）
 *
 * 中身の正典は src/shared/canvas-model.js。リンク・パスの解決と画像の保存は src/shared/notes-canvas-host.ts（Notes と同じ関数）。
 * 保存は .out と同じ applyEdit + self-write ledger。壊れた JSON は webview を起こさずエラーの画面にする（上書きしない）。
 * spec 20261215-1541-mcp-canvas-write D4: 画面の保存が元にした中身（baseHash）が今の文書と違う（外 — AI の plugin・別の画面・同期 — が先に書いた）
 * ときは、正典 CanvasMerge.mergeCanvasText(基準, 画面の中身, 今の文書) で混ぜて書き、画面にも混ぜた中身を送る（updateData の baseHash = 画面が
 * 送った中身 — 画面はまだ送っていない編集とそれで混ぜる）。基準はこの画面とやり取りした最近の中身から hash で引く（無ければ両方が同じ所だけを
 * 基準 — 正典の null）。混ぜられない（今の文書が読めない・この版より新しい version・混ぜる途中の失敗）ときだけ、書かずに今の文書で読み直させて
 * 知らせる（今までの扱い）。外の変更を画面へ送るときも baseHash（この host がその前に画面と揃えていた中身）を付ける。
 *
 * undo / redo: canvas の履歴は webview が持つ（canvas.js は処理したキーを VS Code に転送しない）。VS Code 側の 'undo'
 * （Edit メニュー・webview の外の focus からの Cmd+Z）は custom editor の TextDocument を戻すので、戻った文書は
 * 元（最後に同期した中身）に書き直して保存し、webview に canvasUndo / canvasRedo を送って canvas の履歴で 1 歩動かす
 * （D6: 保存は自動のまま。D9: 未知の version・壊れた JSON の前の中身を蘇らせて上書きしない）。
 */
export class CanvasProvider implements vscode.CustomTextEditorProvider {
    constructor(
        private readonly context: vscode.ExtensionContext,
        private readonly deps: CanvasProviderDeps
    ) {}

    public async resolveCustomTextEditor(
        document: vscode.TextDocument,
        webviewPanel: vscode.WebviewPanel,
        _token: vscode.CancellationToken
    ): Promise<void> {
        webviewPanel.webview.html = '';

        const documentDir = vscode.Uri.joinPath(document.uri, '..');
        webviewPanel.webview.options = {
            enableScripts: true,
            localResourceRoots: [
                vscode.Uri.joinPath(this.context.extensionUri, 'media'),
                documentDir,
                vscode.Uri.file(this.getImageDirPath(document)),
            ],
        };

        // 壊れた JSON の画面を出しているか（外で直されたら作り直す）
        let showingBroken = false;
        let isApplyingOwnEdit = false;
        // 最後に webview と揃えた文書の中身（VS Code の undo で戻されたら、これに書き直す）
        let syncedText = document.getText();
        const stem = path.basename(document.uri.fsPath).replace(/\.canvas$/i, '');
        // spec 20261215-1541 D4: この画面に送った / から受けた最近の中身（保存の衝突の基準を baseHash で引く）
        const recent = CanvasMerge.createRecentTexts(CANVAS_RECENT_TEXTS);
        const mergeCanvasText: CanvasMergeFn = this.deps.mergeCanvasText || CanvasMerge.mergeCanvasText;

        const updateWebview = () => {
            try {
                const content = document.getText();
                const msgs = getWebviewMessages() as unknown as Record<string, string>;
                const verdict = classifyCanvasContent(content);
                if (verdict.kind === 'broken') {
                    const base = path.basename(document.uri.fsPath);
                    vscode.window.showErrorMessage(`${t('noteOpenFailed')}: ${base} — ${verdict.error}`);
                    webviewPanel.webview.html = getBrokenCanvasHtml(base, verdict.error || '', msgs);
                    showingBroken = true;
                    return;
                }
                showingBroken = false;
                recent.remember(content);
                webviewPanel.webview.html = getCanvasWebviewContent(webviewPanel.webview, content, {
                    theme: getCurrentTheme(this.context),
                    webviewMessages: msgs,
                    imageBaseUri: webviewPanel.webview.asWebviewUri(documentDir).toString(),
                    // 空のファイルの id はファイル名（In-App リンクの canvasId と揃える — D4）
                    newCanvasDefaults: { id: stem, title: stem },
                });
            } catch (error) {
                console.error('[Canvas] Error updating webview:', error);
                const esc = String(error).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
                webviewPanel.webview.html = `<!DOCTYPE html>
<html><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';"><title>Error</title></head>
<body style="padding:20px;font-family:sans-serif;">
<h2>Failed to load canvas</h2>
<p>Please try closing and reopening this file.</p>
<details><summary>Error details</summary><pre>${esc}</pre></details>
</body></html>`;
            }
        };

        updateWebview();

        const post = (msg: Record<string, unknown>) => webviewPanel.webview.postMessage(msg);

        // spec 20261208-1235-canvas-as-attachment（2026-12-13 レビュー）: 持ち物の印（top-level の attachment — Notes の host がツリー ⇄ md・ノードで
        // 書く・外す）だけが変わった中身は外の変更に数えない — 画面は読み直さず（見えるものは同じ・undo を消さない）、文書だけ進める。画面が元にして
        // いる中身（印の前）の指紋を覚え（markBase — 次の保存を古い編集に数えない）、書く中身の印は今の文書の印に合わせる（正典 canvas-model の
        // sameExceptAttachment / matchAttachmentText — Notes の NotesFileManager と同じ関数）
        let markBase: { doc: string; hash: string } | null = null;
        /** 文書が text へ印だけ変わった（画面は syncedText を元にしている）: 画面は読み直さず、画面の元の指紋を覚える */
        const acceptMarkOnly = () => {
            const prev = syncedText;
            const doc = document.getText();
            markBase = { doc, hash: markBase && markBase.doc === prev ? markBase.hash : CanvasModel.hashText(prev) };
            syncedText = doc;
        };
        /** 今の文書が、画面の中身（syncedText）と印のほかは同じか（壊れた画面のときは数えない — 作り直す） */
        const isMarkOnlyChange = (text: string) => !showingBroken && text !== syncedText && !!CanvasModel.sameExceptAttachment(text, syncedText);

        /**
         * 外の変更を webview へ（壊れた画面のときは作り直す — 直っていれば編集できる画面になる）。baseHash = その前に画面と揃えていた中身の指紋
         * （印だけ進めた文書なら画面が元にしている印の前の中身 — markBase）— 画面はそれを基準に、まだ送っていない編集と混ぜる（D4）
         */
        const pushExternal = () => {
            const prev = syncedText;
            const baseHash: string = markBase && markBase.doc === prev ? markBase.hash : CanvasModel.hashText(prev);
            syncedText = document.getText();
            markBase = null;
            if (showingBroken) { updateWebview(); return; }
            recent.remember(syncedText);
            post({ type: 'updateData', content: syncedText, baseHash });
        };
        /** 混ぜられない保存の衝突（D4 の例外 — 今までの扱い）: 書かずに今の文書で読み直させ、最後の編集を保存しなかったことを知らせる */
        const reloadStale = (why: string) => {
            console.warn(`[Canvas] saveCanvas: stale base and cannot merge (${why}) — reloading the webview with the current document`);
            pushExternal();
            vscode.window.showInformationMessage(msgOr('canvasReloadedExternal', 'The canvas was changed outside this editor, so it was reloaded. Your last change was not saved.'));
        };
        const setApplying = (b: boolean) => { isApplyingOwnEdit = b; };

        // 文書を書き換える処理（画面の保存・ディスクの取り込み・VS Code の undo / redo の書き戻し）は 1 つずつ（2026-12-15 レビュー: 続けて届いた 2 つの
        // 保存を同時に進めると、2 つ目は 1 つ目を書く前の文書を見て外の変更と取り違え、1 つ目で足した item を黙って消した。isApplyingOwnEdit も共有）
        let docQueue: Promise<unknown> = Promise.resolve();
        const exclusive = <T>(fn: () => Promise<T>): Promise<T> => {
            const run = docQueue.then(fn, fn);
            docQueue = run.catch(() => undefined);
            return run;
        };

        /** webview の保存（saveCanvas）を文書に書く（exclusive の中で — 1 つずつ） */
        const saveFromWebview = async (message: { content?: unknown; baseHash?: unknown }): Promise<void> => {
            if (typeof message.content !== 'string') { return; }
            const current = document.getText();
            const baseHash: string | null = typeof message.baseHash === 'string' ? message.baseHash : null;
            // 楽観ロック: webview が元にした中身（baseHash）が今の文書と違う = 外の変更を取り込む前の編集（外が先に書いた）。
            // 印だけの違い（markBase — 画面を読み直さずに文書を進めた）は古い編集に数えない（2026-12-13 レビュー）
            const aliasBase = !!markBase && markBase.doc === current && markBase.hash === baseHash;
            const stale = baseHash !== null && baseHash !== CanvasModel.hashText(current) && !aliasBase;
            // D6 / D9: 壊れた JSON・未知の version のファイルは上書きしない（webview が送ってきても拒む）。外がそうした後に届いた編集は
            // 混ぜられない — 今の文書で読み直させて知らせる（spec 20261215-1541 D4 の例外）
            let curCanvas: object | null = null;
            if (current.trim()) {
                const cur = CanvasModel.parseCanvas(current);
                if (!cur.ok || cur.readOnly) {
                    if (stale) { reloadStale(cur.ok ? 'newer version' : 'unreadable'); }
                    return;
                }
                curCanvas = cur.canvas;
            } else if (stale) {
                // 今の文書が空（ほかの書き手が書いている途中・消した — 画面の基準は空でない）: 「全部消した」として混ぜない。今までどおり書かずに
                // 読み直させる（画面の mergeableText と同じ決まり — 2026-12-15 レビュー）
                reloadStale('empty');
                return;
            }
            const next = CanvasModel.parseCanvas(message.content);
            if (!next.ok || next.readOnly || next.isNew) { return; }
            recent.remember(message.content);
            if (message.content === current) { return; }
            let content: string = message.content;
            let contentCanvas: object = next.canvas;
            let merged: { text: string; conflicts: number } | null = null;
            if (stale) {
                // spec 20261215-1541 D4: 読み直して最後の編集を捨てるのでなく、正典で混ぜて書く（基準 = 画面が元にした中身 — この画面と
                // やり取りした中身から hash で引く。無ければ null = 両方が同じ所だけ）。画面にも混ぜた中身を送る
                const baseText: string | null = recent.recall(baseHash);
                try {
                    merged = mergeCanvasText(baseText, message.content, current, { id: stem });
                } catch (e) {
                    console.error('[Canvas] saveCanvas: merging the external change failed:', e);
                    merged = null;
                }
                const mp = merged ? CanvasModel.parseCanvas(merged.text) : null;
                if (!merged || !mp || !mp.ok || mp.readOnly) { reloadStale(merged ? 'merged content is not writable' : 'merge failed'); return; }
                content = merged.text;
                contentCanvas = mp.canvas;
                console.log(`[Canvas] saveCanvas: the canvas was changed outside this editor — merged the edit into it (conflicts=${merged.conflicts}, base=${baseText !== null ? 'known' : 'agreement'})`);
            }
            // 書く中身の持ち物の印は今の文書の印に合わせる（印は Notes の host の持ち主が変わる操作だけが書く — この保存で消さない・戻さない）
            const text: string = CanvasModel.matchAttachmentText(content, contentCanvas, curCanvas);
            if (text === current) {
                if (merged) {
                    // 混ぜても今の文書と同じ（画面の編集は外の変更にもう入っている）: 書かずに、画面をこの中身に揃える（画面の基準 = 送った中身）
                    syncedText = current;
                    markBase = null;
                    recent.remember(current);
                    post({ type: 'updateData', content: current, baseHash: CanvasModel.hashText(message.content) });
                    return;
                }
                // 印のほかは今の文書と同じ: 書かない（画面の次の保存はこの中身を元にする — その指紋も古い編集に数えない）
                markBase = { doc: current, hash: CanvasModel.hashText(message.content) };
                return;
            }
            try {
                isApplyingOwnEdit = true;
                await this.applyEdit(document, text);
            } finally {
                isApplyingOwnEdit = false;
            }
            syncedText = document.getText();
            if (merged) {
                // 画面へ混ぜた中身（画面は、まだ送っていない編集と、送った中身を基準に混ぜる）
                markBase = null;
                recent.remember(syncedText);
                post({ type: 'updateData', content: syncedText, baseHash: CanvasModel.hashText(message.content) });
            } else {
                markBase = text !== message.content ? { doc: syncedText, hash: CanvasModel.hashText(message.content) } : null;
            }
            // D6: 編集のたびに自動で保存する
            await document.save();
        };

        const disposables: vscode.Disposable[] = [];

        disposables.push(
            webviewPanel.webview.onDidReceiveMessage(async (message) => {
                if (!message || typeof message.type !== 'string') { return; }
                switch (message.type) {
                    case 'saveCanvas': {
                        await exclusive(() => saveFromWebview(message));
                        break;
                    }

                    case 'resolveCanvasLinks': {
                        const urls: string[] = Array.isArray(message.urls)
                            ? message.urls.filter((u: unknown) => typeof u === 'string').slice(0, CANVAS_MAX_RESOLVE)
                            : [];
                        if (!urls.length) { break; }
                        let results: CanvasLinkInfo[];
                        try {
                            results = this.deps.resolveLinks
                                ? await this.deps.resolveLinks(urls)
                                : resolveCanvasLinks(this.deps.getNoteFolders(), urls);
                        } catch (e) {
                            console.error('[Canvas] resolveCanvasLinks failed:', e);
                            results = urls.map(url => ({ url, title: '', excerpt: '', kind: '', missing: true }));
                        }
                        post({ type: 'canvasLinksResolved', results });
                        break;
                    }

                    case 'resolveCanvasPastePaths': {
                        const paths: string[] = Array.isArray(message.paths)
                            ? message.paths.filter((p: unknown) => typeof p === 'string').slice(0, CANVAS_MAX_RESOLVE)
                            : [];
                        // D8（2026-12-03 追加）: 画像のファイルのパスは .out 単体と同じ規則の images/ へ写す（D5 — saveCanvasImage と同じ先）。
                        // round2 D1: 画像でないファイルは .out 単体の添付と同じ規則の files/ へ写してファイルのカード
                        const images: CanvasPasteImageTarget = { canvasPath: document.uri.fsPath, imageDir: this.getImageDirPath(document), fileDir: this.getFileDirPath(document) };
                        let results: CanvasPathLink[];
                        try {
                            results = this.deps.resolvePastePaths
                                ? await this.deps.resolvePastePaths(paths, images)
                                : resolveCanvasPastePaths(this.deps.getNoteFolders(), paths, images);
                        } catch (e) {
                            console.error('[Canvas] resolveCanvasPastePaths failed:', e);
                            results = paths.map(p => ({ path: p, link: null }));
                        }
                        // 写せなかった画像は webview が置かずに知らせる。理由は host も出す（saveCanvasImage と同じ）
                        if (results.some(r => r.imageError === 'too-large')) {
                            vscode.window.showWarningMessage(msgOr('canvasImageTooLarge', 'The image is too large.'));
                        }
                        if (results.some(r => r.imageError === 'read-failed' || r.imageError === 'write-failed')) {
                            vscode.window.showErrorMessage(msgOr('canvasImageSaveFailed', 'Could not save the image.'));
                        }
                        // round2 D9: 写せなかったファイル（ツリーの添付の取り込みと同じ上限を超えた・読めない・書けない）は置かずに知らせる
                        if (results.some(r => r.fileError === 'too-large')) {
                            vscode.window.showWarningMessage(msgOr('canvasFileTooLarge', 'The file is too large (max 50 MB).'));
                        }
                        if (results.some(r => r.fileError === 'read-failed' || r.fileError === 'write-failed')) {
                            vscode.window.showErrorMessage(msgOr('canvasFileSaveFailed', 'Could not save the file.'));
                        }
                        post({ type: 'canvasPastePathsResolved', requestId: message.requestId, results });
                        break;
                    }

                    case 'openLink':
                    case 'openCanvasLinkInNewTab': {
                        // D2: リンクカードは In-App リンクだけ（ほかの scheme は開かない — 中身はファイル・貼った clip から来る）。
                        // 単体の画面にはタブが無いので、新しいタブで開く操作も同じ経路（navigateInAppLink）に渡す
                        const href = typeof message.href === 'string' ? message.href : '';
                        if (href.startsWith('fractal://')) {
                            await vscode.commands.executeCommand('fractal.navigateInAppLink', href);
                        }
                        break;
                    }

                    case 'saveCanvasImage': {
                        const requestId = message.requestId;
                        if (message.asFile === true) {
                            // round2 D1 / D9: 画像でないファイルは .out 単体の添付と同じ規則の files/ へ（正典 saveCanvasFileData — Notes と同じ）
                            const fr = saveCanvasFileData(document.uri.fsPath, this.getFileDirPath(document), message.dataUrl, message.fileName);
                            if ('src' in fr) {
                                post({ type: 'canvasImageSaved', requestId, asFile: true, src: fr.src, name: fr.name, size: fr.size });
                            } else {
                                if (fr.error === 'too-large') {
                                    vscode.window.showWarningMessage(msgOr('canvasFileTooLarge', 'The file is too large (max 50 MB).'));
                                } else {
                                    vscode.window.showErrorMessage(`${msgOr('canvasFileSaveFailed', 'Could not save the file.')} ${fr.detail || ''}`.trim());
                                }
                                console.warn('[Canvas] saveCanvasImage (file) failed:', fr.error);
                                post({ type: 'canvasImageSaved', requestId, asFile: true, error: fr.error });
                            }
                            break;
                        }
                        // D5: 画像は .out 単体と同じ規則の images/ に置く（正典 saveCanvasImageFile — Notes と同じ）
                        const result = saveCanvasImageFile(document.uri.fsPath, this.getImageDirPath(document), message.dataUrl, message.fileName);
                        if ('src' in result) {
                            post({ type: 'canvasImageSaved', requestId, src: result.src });
                        } else {
                            if (result.error === 'too-large') {
                                vscode.window.showWarningMessage(msgOr('canvasImageTooLarge', 'The image is too large.'));
                            } else if (result.error === 'write-failed') {
                                vscode.window.showErrorMessage(`${msgOr('canvasImageSaveFailed', 'Could not save the image.')} ${result.detail || ''}`.trim());
                            }
                            console.warn('[Canvas] saveCanvasImage failed:', result.error);
                            post({ type: 'canvasImageSaved', requestId, error: result.error });
                        }
                        break;
                    }

                    case 'openCanvasFile':
                    // spec 20261211-0047-canvas-sidepanel-open D1: ファイルのカードの「新しいタブで開く」も同じ（単体の画面の「開く」はもともと
                    // VS Code の新しいタブ — canvas のタブは残る）
                    case 'openCanvasFileInNewTab': {
                        // round2 D3: ファイルのカードのダブルクリック。src は中身から来る値（L-20261202-content-links-open-external）—
                        // この canvas の files/ の中の普通のファイルだけを、.out 単体の 📎 と同じ開き方（Fractal のビューア / それ以外は OS の既定）で開く
                        const abs = resolveCanvasFileSrc(document.uri.fsPath, [this.getFileDirPath(document)], message.src);
                        if (!abs) {
                            vscode.window.showErrorMessage(t('fileNotFoundOrUnsafe'));
                            break;
                        }
                        const vk = isViewerTarget(path.basename(abs));
                        let tooLarge = false;
                        try { tooLarge = fs.statSync(abs).size > VIEWER_SIZE_LIMIT; } catch { tooLarge = false; }
                        if (vk && !tooLarge) {
                            // 新しいタブで開く: 仮のタブ（preview）にしない — canvas が仮のタブでも置き換えずに、canvas のタブを残す
                            const newTab: unknown[] = message.type === 'openCanvasFileInNewTab' ? [{ preview: false }] : [];
                            await vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(abs), viewerViewType(vk), ...newTab);
                            break;
                        }
                        await vscode.env.openExternal(vscode.Uri.file(abs));
                        break;
                    }

                    case 'resolveCanvasFiles': {
                        // round2 D1: ファイルのカードの実体があるか（無い・開けない src は missing — 「見つかりません」）
                        const srcs: unknown[] = Array.isArray(message.srcs) ? message.srcs : [];
                        post({ type: 'canvasFilesResolved', results: resolveCanvasFiles(document.uri.fsPath, [this.getFileDirPath(document)], srcs) });
                        break;
                    }

                    case 'requestCanvasLinkCandidates': {
                        // round2 D5:「リンクを置く」のポップアップの候補。この canvas が直下にある登録済みの note（リンクの解決と同じ
                        // notes の一覧）のツリーから — 正典 listCanvasLinkCandidates（Notes と同じ関数）。note の外の canvas は候補なし
                        const requestId = typeof message.requestId === 'string' ? message.requestId : null;
                        let candidates: CanvasLinkCandidate[] = [];
                        try {
                            const folder = this.findNoteFolderOf(document.uri.fsPath);
                            candidates = folder ? listCanvasLinkCandidates(folder, { excludePath: document.uri.fsPath }) : [];
                        } catch (e) {
                            console.error('[Canvas] requestCanvasLinkCandidates failed:', e);
                        }
                        post({ type: 'canvasLinkCandidates', requestId, candidates });
                        break;
                    }

                    case 'requestCanvasIcons': {
                        // spec 20261207-1143-canvas-icon-libraries D1 / D4: パレットの「アイコン」の一覧（正典 listCanvasIconLibraries — Notes と同じ）
                        const requestId = typeof message.requestId === 'string' ? message.requestId : null;
                        let reply: { libraries: unknown[]; icons: unknown[] } = { libraries: [], icons: [] };
                        try {
                            reply = await listCanvasIconLibraries(hostIconLibraries());
                        } catch (e) {
                            console.error('[Canvas] requestCanvasIcons failed:', e);
                        }
                        post({ type: 'canvasIcons', requestId, ...reply });
                        break;
                    }

                    case 'requestCanvasIconThumbs': {
                        // D4 / D5: 一覧の見本の画像（data URL — 集のフォルダを localResourceRoots に足さない: options を変えると VS Code は
                        // webview を読み込み直し、埋め込んだ古い中身で開き直す）。読むのは今の設定の集の一覧にあるものだけ（正典 readCanvasIconThumbs）
                        const requestId = typeof message.requestId === 'string' ? message.requestId : null;
                        let thumbs: unknown[] = [];
                        try {
                            thumbs = await readCanvasIconThumbs(hostIconLibraries(), message.items);
                        } catch (e) {
                            console.error('[Canvas] requestCanvasIconThumbs failed:', e);
                        }
                        post({ type: 'canvasIconThumbs', requestId, thumbs });
                        break;
                    }

                    case 'placeCanvasIcon': {
                        // D2 / D5: 選んだアイコンを .out 単体と同じ規則の images/ へ写す（正典 placeCanvasIcon — 画像の貼り付けと同じ書き方。
                        // D8: 同じ名前で中身が同じ写しがその images/ にあれば使い回す — Notes と同じ）
                        const requestId = typeof message.requestId === 'string' ? message.requestId : null;
                        let r: Awaited<ReturnType<typeof placeCanvasIcon>>;
                        try {
                            r = await placeCanvasIcon(hostIconLibraries(),
                                { library: message.library, path: message.path },
                                { canvasPath: document.uri.fsPath, imageDir: this.getImageDirPath(document) });
                        } catch (e) {
                            console.error('[Canvas] placeCanvasIcon failed:', e);
                            r = { error: 'write-failed', detail: e instanceof Error ? e.message : String(e) };
                        }
                        if ('error' in r) {
                            console.warn('[Canvas] placeCanvasIcon refused:', r.error, r.detail || '');
                            // 読めない・書けない（権限・空き容量・空いた名前が無い・集が応答しない）: 画像の保存と同じ文で理由を知らせる
                            if (r.error === 'write-failed' || r.error === 'read-failed') {
                                vscode.window.showErrorMessage(`${msgOr('canvasImageSaveFailed', 'Could not save the image.')} ${r.detail || ''}`.trim());
                            }
                        }
                        post({ type: 'canvasIconPlaced', requestId, ...r });
                        break;
                    }

                    case 'openCanvasIconManager':
                        // spec 20261216-0347-icon-library-manager D6: アイコンの一覧の「アイコン集を足す…」「管理…」→ アイコン集の画面
                        await vscode.commands.executeCommand('fractal.manageIconLibraries');
                        break;

                    case 'requestCanvasExportImages': {
                        // spec 20261208-1211-canvas-selection-image D6: 書き出しに埋め込む画像。読むのは webview が見られる範囲（この .canvas の
                        // フォルダ・画像のフォルダ — localResourceRoots と同じ）の実体で、中身が画像の形のものだけ（正典 readCanvasExportImages）
                        const requestId = typeof message.requestId === 'string' ? message.requestId : null;
                        let images: unknown[] = [];
                        try {
                            images = await readCanvasExportImages(document.uri.fsPath, [path.dirname(document.uri.fsPath), this.getImageDirPath(document)],
                                Array.isArray(message.srcs) ? message.srcs : []);
                        } catch (e) {
                            console.error('[Canvas] requestCanvasExportImages failed:', e);
                        }
                        post({ type: 'canvasExportImages', requestId, images });
                        break;
                    }

                    case 'exportCanvasImage': {
                        // D2 / D4 / D8: mode 'copy' = コピー（OS の clipboard — 写せなければ webview が保存を勧める）・'save' = 保存（保存の画面 — 既定は
                        // .canvas のフォルダ）・'pdf' = PDF として保存（spec 20261213-2155-canvas-export-whole D4 — md の PDF と同じエンジン。error 'browser' /
                        // 'pdf-failed' / 'pdf-timeout'・この文書の PDF を作っている間の 2 つ目は 'busy' — key は文書の URI）
                        const requestId = typeof message.requestId === 'string' ? message.requestId : null;
                        const result = await handleCanvasImageExport(message, { defaultDir: path.dirname(document.uri.fsPath), fallbackName: stem, key: document.uri.toString() });
                        post({ type: 'canvasImageExported', requestId, ...result });
                        break;
                    }
                }
            })
        );

        // --- 文書の変更（エディタの外の編集・ほかの拡張・VS Code の undo / redo） ---
        disposables.push(
            vscode.workspace.onDidChangeTextDocument((e) => {
                if (e.document.uri.toString() !== document.uri.toString()) { return; }
                if (e.contentChanges.length === 0) { return; }
                if (isApplyingOwnEdit) { return; }
                const Reason = (vscode as unknown as { TextDocumentChangeReason?: { Undo: number; Redo: number } }).TextDocumentChangeReason;
                const isUndo = !!Reason && e.reason === Reason.Undo;
                const isRedo = !!Reason && e.reason === Reason.Redo;
                if ((isUndo || isRedo) && webviewPanel.active) {
                    // この canvas の画面からの undo / redo（Edit メニュー等）: 文書は元に書き直して保存し、canvas の履歴で動かす
                    void exclusive(() => this.restoreDocument(document, syncedText, setApplying)).then(() => {
                        if (!showingBroken) { post({ type: isUndo ? 'canvasUndo' : 'canvasRedo' }); }
                    });
                    return;
                }
                // 持ち物の印だけの変化（VS Code がディスクから読み直した — Notes がツリー ⇄ md・ノードで印を書いた・外した）: 画面は読み直さない
                if (isMarkOnlyChange(document.getText())) { acceptMarkOnly(); return; }
                pushExternal();
            })
        );

        // --- ディスクの変更（ほかのプロセス）。自分の保存の残響は台帳で捨てる（.out と同じ） ---
        const fileWatcher = vscode.workspace.createFileSystemWatcher(
            new vscode.RelativePattern(documentDir, path.basename(document.uri.fsPath))
        );
        disposables.push(fileWatcher);
        disposables.push(fileWatcher.onDidChange((uri) => {
            if (uri.toString() !== document.uri.toString()) { return; }
            setTimeout(() => { void exclusive(() => this.reconcileExternal(document, pushExternal, setApplying, { test: isMarkOnlyChange, accept: acceptMarkOnly })); }, 100);
        }));

        // タブに戻ったら、リンク先のタイトル・冒頭を引き直させる（D2: ファイルには持たない）
        disposables.push(webviewPanel.onDidChangeViewState(() => {
            if (webviewPanel.visible && !showingBroken) { post({ type: 'canvasRefreshLinks' }); }
        }));

        disposables.push(
            vscode.workspace.onDidChangeConfiguration((e) => {
                if (e.affectsConfiguration('fractal.language')) {
                    const langConfig = vscode.workspace.getConfiguration('fractal');
                    initLocale(langConfig.get<string>('language', 'default'), vscode.env.language);
                }
                if (e.affectsConfiguration('fractal.theme') || e.affectsConfiguration('fractal.language')) {
                    updateWebview();
                } else if (e.affectsConfiguration('fractal.canvas.iconLibraries') && !showingBroken) {
                    // spec 20261207-1143-canvas-icon-libraries: アイコン集の設定が変わった — webview はアイコンの一覧を出していれば頼み直す
                    // （spec 20261216-0347-icon-library-manager D2: 置き場がまだ無ければ、頼み直しで移る）
                    post({ type: 'canvasIconsChanged' });
                }
            })
        );
        // spec 20261216-0347-icon-library-manager D6: 置き場が変わった（アイコン集の画面・AI・ほかの窓）— アイコンの一覧を出していれば頼み直す
        disposables.push(onIconLibrariesChanged(() => { if (!showingBroken) { post({ type: 'canvasIconsChanged' }); } }));

        webviewPanel.onDidDispose(() => {
            clearSelfWrites(document.uri.fsPath);
            disposables.forEach(d => d.dispose());
        });
    }

    private async applyEdit(document: vscode.TextDocument, text: string): Promise<void> {
        // FR-LV-06: 自分が書く内容を台帳に記録（save 後の残響イベントを reconcileExternal が捨てる）
        recordSelfWrite(document.uri.fsPath, text);
        const edit = new vscode.WorkspaceEdit();
        edit.replace(document.uri, new vscode.Range(0, 0, document.lineCount, 0), text);
        await vscode.workspace.applyEdit(edit);
    }

    /**
     * VS Code の undo / redo で戻された文書を text（最後に webview と揃えた中身 = disk と同じ）に書き直して保存する。
     * 保存は disk を変えない（dirty を消すだけ — D6 の自動保存を保つ。D9: 古い中身で未知の version を上書きしない）
     */
    private async restoreDocument(document: vscode.TextDocument, text: string, setApplying: (b: boolean) => void): Promise<void> {
        try {
            const current = document.getText();
            if (current !== text) {
                setApplying(true);
                try {
                    recordSelfWrite(document.uri.fsPath, text);
                    const edit = new vscode.WorkspaceEdit();
                    edit.replace(document.uri, new vscode.Range(document.positionAt(0), document.positionAt(current.length)), text);
                    await vscode.workspace.applyEdit(edit);
                } finally {
                    setApplying(false);
                }
            }
            if (document.isDirty) { await document.save(); }
        } catch (error) {
            setApplying(false);
            console.error('[Canvas] Error restoring the document after undo / redo:', error);
        }
    }

    /**
     * ディスクの中身が document と違えば取り込む（outlinerProvider.reconcileOutExternal と同じ流れ）。markOnly: 持ち物の印だけの違い（test）なら
     * 文書だけ進めて画面は読み直さない（accept — 2026-12-13 レビュー）
     */
    private async reconcileExternal(
        document: vscode.TextDocument,
        pushExternal: () => void,
        setApplying: (b: boolean) => void,
        markOnly?: { test: (text: string) => boolean; accept: () => void },
    ): Promise<void> {
        try {
            const bytes = await vscode.workspace.fs.readFile(document.uri);
            const newContent = new TextDecoder().decode(bytes);
            if (isRecentSelfWrite(document.uri.fsPath, newContent)) { return; }
            const currentContent = document.getText();
            if (newContent === currentContent) { return; }
            const onlyMark = !!markOnly && markOnly.test(newContent);
            setApplying(true);
            try {
                const edit = new vscode.WorkspaceEdit();
                edit.replace(document.uri, new vscode.Range(document.positionAt(0), document.positionAt(currentContent.length)), newContent);
                await vscode.workspace.applyEdit(edit);
                recordSelfWrite(document.uri.fsPath, newContent);
            } finally {
                setApplying(false);
            }
            // ディスクと同じ内容なので save はディスクを変えない（dirty を消すだけ）
            await document.save();
            if (onlyMark && markOnly) { markOnly.accept(); return; }
            pushExternal();
        } catch (error) {
            setApplying(false);
            console.error('[Canvas] Error reading file after external change:', error);
        }
    }

    /**
     * round2 D5: canvas が直下にある登録済みの note のフォルダ（notes の一覧 — deps.getNoteFolders）。無ければ null（note の外の canvas）。
     * 文字が違っても同じフォルダなら当てる（symlink の先・macOS の /tmp → /private/tmp）
     */
    private findNoteFolderOf(canvasPath: string): string | null {
        const dir = path.resolve(path.dirname(canvasPath));
        const folders = this.deps.getNoteFolders();
        const hit = folders.find((f) => path.resolve(f) === dir);
        if (hit) { return hit; }
        const real = canonicalPath(dir);
        return folders.find((f) => canonicalPath(f) === real) || null;
    }

    /** D5: 画像は .out 単体と同じ規則の images/ に置く（.canvas のフォルダ基準の相対パスを返す） */
    private getImageDirPath(document: vscode.TextDocument): string {
        return flatLayout.resolveImagesDir(document.uri.fsPath);
    }

    /** round2 D1: ファイルのカードの実体は .out 単体の添付と同じ規則の files/ に置く */
    private getFileDirPath(document: vscode.TextDocument): string {
        return flatLayout.resolveFilesDir(document.uri.fsPath);
    }
}
