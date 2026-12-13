// pdf-export-host — md → PDF export の VS Code 依存 host（対象解決→HTML 回収→
// dialog→core→spawn→progress→掃除の編成）。
//
// design/system.md §5 / TASK-04。deps 注入型（drop-stream-host.ts の deps 注入パターンと
// 同型 = test 容易化。export-bundle-host は vscode 直呼びのため precedent ではない）。
// vscode API・node fs / child_process はすべて deps 経由で差し替え可能に
// して、unit テストは spawn 抜き・全 mock で編成順序と全経路掃除を検証する。
//
// 対応 FR/NFR: FR-PDF-01（対象解決）・FR-PDF-05（キャンセル副作用ゼロ）・
//              FR-PDF-07（進捗/完了通知）・NFR-PDF-03（全経路 tmp 掃除）・
//              NFR-PDF-04（webview DOM 非破壊 = webview 側 clone で担保）。
//
// spec 20261213-2155-canvas-export-whole D4: PDF を作る所（mkdtemp → input.html → Chromium を探す → print-to-pdf →
// legacy headless で 1 回やり直す → 掃除）は printHtmlToPdf の 1 か所。md の PDF（runExportMdToPdf）とキャンバスの「PDF として保存…」
// （canvas-image-export-host）が同じものを呼ぶ（VS Code・デスクトップ版 — vscode の shim — で同じ）。child_process.execFile のラッパも
// nodeExecFile の 1 つ（md の deps — outlinerProvider の buildPdfExportDeps。コマンドパレットの fractal.exportToPdf・3 面のボタンの
// どれもこれを使う — とキャンバスで同じ）。時間切れ（D10）: 1 回の印刷は timeoutMs まで（既定 PDF_PRINT_TIMEOUT_MS）。時間切れは
// やり直さずに error 'timeout'（やり直しても同じだけ待たせて、また時間切れになる）。

import * as nodeFs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { execFile as cpExecFile } from 'child_process';
import {
    composePdfCss,
    injectNoBreakClasses,
    rewriteImgSrcToFileUri,
    buildSelfContainedHtml,
    buildPrintArgs,
    findChromiumExecutable,
} from './pdf-export-core';

/** webview panel の最小契約（deps 注入で mock 化できる形）。 */
export interface PdfPanelLike {
    active: boolean;
    webview: {
        postMessage(m: unknown): void;
        onDidReceiveMessage(cb: (m: any) => void): { dispose(): void };
    };
}

/** 対象解決の返り値（provider getter が返す形）。 */
export interface PdfTarget {
    panel: PdfPanelLike;
    filePath?: string;
}

/** webview から回収した清書結果。 */
export interface PdfHtmlResult {
    html: string;
    filePath?: string;
    /** baseDir 等の追加情報（現状未使用だが将来拡張用）。 */
    baseDir?: string;
    error?: string;
}

/** execFile 相当の返り値（成功/失敗を code と stderr で表す）。 */
export interface ExecResult {
    code: number;
    stderr: string;
    /** 時間切れで止めた（opts.timeout — やめたとき onChild の kill で止めたのは含まない。spec 20261213-2155-canvas-export-whole D10） */
    timedOut?: boolean;
}

/** cancellation トークン（vscode.CancellationToken 相当の最小契約）。 */
export interface PdfCancelToken {
    isCancellationRequested: boolean;
    onCancellationRequested(cb: () => void): { dispose(): void } | any;
}

/** fs の注入点（既定 = node fs）。 */
export interface PdfFsDeps {
    mkdtemp: (prefix: string) => string;
    writeFile: (p: string, data: string) => void;
    existsSync: (p: string) => boolean;
    rmSync: (p: string) => void;
    /** 一時フォルダに書いた PDF を読む（printHtmlToPdf の dest なし — キャンバスの PDF。無ければ node fs） */
    readFile?: (p: string) => Buffer;
}

export interface PdfExportDeps {
    /** 3 provider getter の返り値配列。最初の truthy（active panel）を採用する。 */
    getTargets: () => Array<PdfTarget | undefined>;
    /** HTML 回収（既定 = 実 postMessage 往復・10s timeout。テストは即 resolve）。
     *  target は requestPdfHtml に流す surface ヒント（'auto'/'main-md'/'sidepanel-md'）。 */
    requestHtml?: (panel: PdfPanelLike, target?: string) => Promise<PdfHtmlResult>;
    /** 保存ダイアログ。undefined = キャンセル。 */
    showSaveDialog: (opts: {
        defaultPath?: string;
        filters?: Record<string, string[]>;
    }) => Thenable<{ fsPath: string } | undefined> | Promise<{ fsPath: string } | undefined>;
    /** progress 表示。task を実行してその返り値を返す。 */
    withProgress: <T>(
        opts: { title: string; cancellable?: boolean },
        task: (progress: { report: (v: unknown) => void }, token: PdfCancelToken) => Promise<T>
    ) => Thenable<T> | Promise<T>;
    /** 設定読み（都度）。 */
    getConfig: (key: string) => unknown;
    /** トースト通知。 */
    notify: {
        info(msg: string): void;
        warn(msg: string): void;
        error(msg: string): void;
    };
    /** i18n。 */
    t: (key: string) => string;
    /** fs 注入（既定 = node fs）。 */
    fs?: PdfFsDeps;
    /** execFile 注入（既定 = child_process.execFile ラッパ）。kill 用の子プロセスを返しうる。 */
    execFile?: (
        file: string,
        args: string[],
        opts: { timeout: number },
        onChild?: (kill: () => void) => void
    ) => Promise<ExecResult>;
    /** findChromiumExecutable 注入（既定 = core 実装）。 */
    findChromium?: (explicit?: string) => string | undefined;
    /** workspace root（CSS 相対パス解決用）。 */
    workspaceRoot?: string;
    /** stderr フル等のデバッグログ出力。 */
    debugLog?: (s: string) => void;
}

/**
 * PDF を作るエンジン（printHtmlToPdf）が使う deps — md の PdfExportDeps の一部（getConfig の pdfBrowserPath・fs・execFile・findChromium・
 * debugLog）。キャンバスの PDF（canvas-image-export-host）はこれだけを渡す
 */
export type PdfEngineDeps = Pick<PdfExportDeps, 'getConfig' | 'fs' | 'execFile' | 'findChromium' | 'debugLog'>;

/**
 * printHtmlToPdf の結果。ok の bytes は dest を渡さなかったとき（一時フォルダの中に書いた PDF の中身）。
 * error: browser-not-found = Chromium / Chrome / Edge が無い・cancelled = やり直す前にやめた・timeout = 時間切れで止めた（やり直さない —
 * spec 20261213-2155-canvas-export-whole D10）・failed = PDF ができなかった（stderr つき）
 */
export type PdfPrintResult =
    | { ok: true; bytes?: Buffer }
    | { ok: false; error: 'browser-not-found' | 'cancelled' | 'timeout' | 'failed'; stderr?: string };

const HTML_TIMEOUT_MS = 10_000;
/** 1 回の印刷（Chromium の print-to-pdf）を待つ時間の既定（md の PDF。キャンバスは絵の大きさで延ばす — canvasPdfTimeoutMs） */
export const PDF_PRINT_TIMEOUT_MS = 120_000;

/**
 * child_process.execFile のラッパ（PDF のエンジンの execFile — md の deps と キャンバスの PDF が同じものを使う）。終わりの code（失敗で数が
 * 無ければ 1）と stderr を返す（reject しない）。onChild に子を止める関数を渡す（やめたとき）。opts.timeout を過ぎて止めた（Node が kill —
 * err.killed）ときは timedOut（onChild の kill で止めたとき — やめた — は含めない）
 */
export function nodeExecFile(
    file: string,
    args: string[],
    opts: { timeout: number },
    onChild?: (kill: () => void) => void
): Promise<ExecResult> {
    return new Promise<ExecResult>((resolve) => {
        let stopped = false;
        const child = cpExecFile(
            file,
            args,
            { timeout: opts.timeout },
            (err, _stdout, stderr) => {
                const e = err as (Error & { code?: unknown; killed?: boolean }) | null;
                resolve({
                    code: e && typeof e.code === 'number' ? e.code : e ? 1 : 0,
                    stderr: stderr ? String(stderr) : (e ? String(e.message || e) : ''),
                    timedOut: !!(e && e.killed && !stopped),
                });
            }
        );
        if (onChild) onChild(() => { stopped = true; child.kill(); });
    });
}

/** 既定 fs 実装（node fs）。 */
function defaultFs(): PdfFsDeps {
    return {
        mkdtemp: (prefix: string) => nodeFs.mkdtempSync(prefix),
        writeFile: (p: string, data: string) => nodeFs.writeFileSync(p, data, 'utf8'),
        existsSync: (p: string) => nodeFs.existsSync(p),
        rmSync: (p: string) => nodeFs.rmSync(p, { recursive: true, force: true }),
    };
}

/**
 * panel に requestPdfHtml を投げて pdfHtmlResult を待つ。requestId 相関・10s timeout。
 * 一時購読は必ず dispose する（既存 handler と重複受信しても requestId 不一致は無視）。
 */
export function requestPdfHtmlFromPanel(panel: PdfPanelLike, target: string = 'auto'): Promise<PdfHtmlResult> {
    return new Promise<PdfHtmlResult>((resolve, reject) => {
        const requestId = 'pdf-' + Math.random().toString(36).slice(2) + Date.now().toString(36);
        let settled = false;
        let sub: { dispose(): void } | undefined;
        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            if (sub) sub.dispose();
            reject(new Error('requestPdfHtml timed out'));
        }, HTML_TIMEOUT_MS);

        sub = panel.webview.onDidReceiveMessage((m: any) => {
            if (settled) return;
            if (!m || m.type !== 'pdfHtmlResult' || m.requestId !== requestId) return;
            settled = true;
            clearTimeout(timer);
            if (sub) sub.dispose();
            resolve({ html: m.html, filePath: m.filePath, baseDir: m.baseDir, error: m.error });
        });

        panel.webview.postMessage({ type: 'requestPdfHtml', requestId, target });
    });
}

/** stderr の末尾数行だけ抜き出す（トースト向け要約）。 */
function summarizeStderr(stderr: string, lines = 4): string {
    if (!stderr) return '';
    const arr = stderr.split(/\r?\n/).filter(l => l.trim().length > 0);
    return arr.slice(-lines).join('\n');
}

/**
 * PDF を作る（md の PDF の書き出しとキャンバスの「PDF として保存…」の共通のエンジン — 1 か所）。自己完結 HTML（fullHtml）を一時フォルダの
 * input.html に書き、Chromium（設定 pdfBrowserPath → OS ごとの候補 — findChromiumExecutable）の headless の print-to-pdf（ネットワーク全遮断・
 * JS 無効 — buildPrintArgs）で PDF にする。失敗したら legacy headless で 1 回だけやり直す（やめていればやり直さない — FR-PDF-05。時間切れも
 * やり直さない — error 'timeout': spec 20261213-2155-canvas-export-whole D10）。やめたら子を止める（token）。
 *   - opts.dest あり（md）: そこへ Chromium が書く。dest があれば ok
 *   - opts.dest なし（キャンバス）: 一時フォルダの中に書いて、その中身を bytes で返す（呼ぶ側が保存の画面の URI に書く — scheme・
 *     足した拡張子の決まりは呼ぶ側）
 *   - opts.timeoutMs: 1 回の印刷を待つ時間（無ければ PDF_PRINT_TIMEOUT_MS。キャンバスは絵の大きさで延ばす）
 * 一時フォルダはどの道（失敗・例外・やめた）でも消す（NFR-PDF-03）。例外は消してから投げ直す（呼ぶ側が知らせる）
 */
export async function printHtmlToPdf(
    deps: PdfEngineDeps,
    fullHtml: string,
    opts: { dest?: string; token: PdfCancelToken; timeoutMs?: number }
): Promise<PdfPrintResult> {
    const fs = deps.fs || defaultFs();
    const findChromium = deps.findChromium || ((explicit?: string) => findChromiumExecutable(explicit));
    const token = opts.token;
    const timeout = typeof opts.timeoutMs === 'number' && opts.timeoutMs > 0 ? opts.timeoutMs : PDF_PRINT_TIMEOUT_MS;
    let tmp: string | undefined;
    try {
        const browserPath = (deps.getConfig('pdfBrowserPath') as string) || '';

        // c. mkdtemp → input.html 書き出し
        tmp = fs.mkdtemp(path.join(os.tmpdir(), 'fractal-pdf-'));
        const inputHtml = path.join(tmp, 'input.html');
        fs.writeFile(inputHtml, fullHtml);
        const dest = opts.dest || path.join(tmp, 'output.pdf');

        // d. findChromium
        const browser = findChromium(browserPath);
        if (!browser) {
            return { ok: false, error: 'browser-not-found' }; // finally で掃除
        }

        // e. execFile（失敗 → legacyHeadless リトライ 1 回）
        const inputUrl = pathToFileURL(inputHtml).href;
        const execFile =
            deps.execFile ||
            (async () => {
                throw new Error('execFile not injected');
            });

        let result: ExecResult;
        let killChild: (() => void) | undefined;
        const onChild = (kill: () => void) => {
            killChild = kill;
        };
        // cancel トークンで child kill
        const cancelSub = token.onCancellationRequested(() => {
            if (killChild) killChild();
        });

        try {
            result = await execFile(
                browser,
                buildPrintArgs(dest, inputUrl),
                { timeout },
                onChild
            );
            if (result.code !== 0 || !fs.existsSync(dest)) {
                // cancel 再チェック（FR-PDF-05 副作用ゼロ）。
                // onCancellationRequested は one-shot で第 1 プロセスの kill に
                // 既に消費済みのため、リトライ経路では isCancellationRequested の明示確認が
                // 唯一の防御。cancel 済みなら第 2 Chromium を起動せず静かに return
                // （save-dialog キャンセルと同じく通知なし。finally で tmp 掃除される）。
                if (token.isCancellationRequested) {
                    return { ok: false, error: 'cancelled' }; // finally で掃除
                }
                // 時間切れ: やり直さない（legacy headless でも同じだけ待たせて、また時間切れになる — D10）
                if (result.timedOut) {
                    if (deps.debugLog) { deps.debugLog(`print-to-pdf timed out after ${timeout} ms`); }
                    return { ok: false, error: 'timeout' }; // finally で掃除
                }
                // legacyHeadless で 1 回だけリトライ
                result = await execFile(
                    browser,
                    buildPrintArgs(dest, inputUrl, { legacyHeadless: true }),
                    { timeout },
                    onChild
                );
            }
        } finally {
            if (cancelSub && typeof cancelSub.dispose === 'function') cancelSub.dispose();
        }

        // f. dest 存在確認（無ければ stderr を添えて failed。やり直しが時間切れなら timeout）
        if (!fs.existsSync(dest)) {
            if (deps.debugLog && result.stderr) deps.debugLog(result.stderr);
            if (result.timedOut && !token.isCancellationRequested) {
                return { ok: false, error: 'timeout' };
            }
            return { ok: false, error: 'failed', stderr: result.stderr };
        }
        if (opts.dest) {
            return { ok: true };
        }
        const readFile = fs.readFile || ((p: string) => nodeFs.readFileSync(p));
        return { ok: true, bytes: readFile(dest) };
    } finally {
        // 5. tmp を作った場合のみ掃除（全経路 = NFR-PDF-03）
        if (tmp) {
            try {
                fs.rmSync(tmp);
            } catch {
                /* 掃除失敗は握りつぶす */
            }
        }
    }
}

/**
 * md → PDF export の編成本体。編成順序が仕様（design/system.md §5）:
 *   1. 対象解決 → 無ければ pdfExportNoTarget して return（副作用ゼロ）
 *   2. HTML 回収（requestPdfHtml 往復・no-target 応答も no-target 扱い）
 *   3. showSaveDialog（キャンセル → return・disk 副作用ゼロ = mkdtemp 未実行）
 *   4. withProgress 内: config 読み → core 合成 → printHtmlToPdf（mkdtemp → findChromium → execFile — キャンバスの PDF と共通）→ 通知
 *   5. finally: tmp を作った場合のみ rmSync（全経路掃除 — printHtmlToPdf の中）
 */
export async function runExportMdToPdf(
    deps: PdfExportDeps,
    opts?: { panel?: PdfPanelLike; targetHint?: string }
): Promise<void> {
    const t = deps.t;
    const requestHtml = deps.requestHtml || requestPdfHtmlFromPanel;

    // 1. 対象解決 —
    //  (a) opts.panel 既知（ボタン経路 = メッセージを受けた自 panel）: getTargets 走査をスキップし
    //      その panel を使う。requestPdfHtml の target には opts.targetHint（'main-md'/'sidepanel-md'）。
    //  (b) opts なし（コマンドパレット経路）: 従来どおり getTargets の最初の truthy を採用・target='auto'。
    let target: PdfTarget;
    let requestTarget: string;
    if (opts && opts.panel) {
        target = { panel: opts.panel, filePath: '' };
        requestTarget = opts.targetHint || 'auto';
    } else {
        const targets = deps.getTargets() || [];
        const resolved = targets.find((x): x is PdfTarget => !!x);
        if (!resolved) {
            deps.notify.info(t('pdfExportNoTarget'));
            return; // 副作用ゼロ
        }
        target = resolved;
        requestTarget = 'auto';
    }

    // 2. HTML 回収
    let collected: PdfHtmlResult;
    try {
        collected = await requestHtml(target.panel, requestTarget);
    } catch (err: any) {
        deps.notify.error(t('pdfExportFailed') + (err?.message || String(err)));
        return;
    }
    if (!collected || collected.error === 'no-target') {
        deps.notify.info(t('pdfExportNoTarget'));
        return; // 副作用ゼロ
    }

    // filePath は webview 返信優先 → provider getter → untitled
    const filePath = collected.filePath || target.filePath || '';
    const defaultPath = deriveDefaultPdfPath(filePath);

    // 3. showSaveDialog（キャンセル = 副作用ゼロ = mkdtemp より前）
    const saved = await deps.showSaveDialog({
        defaultPath,
        filters: { PDF: ['pdf'] },
    });
    if (!saved) {
        return; // キャンセル。HTML 回収済みでも disk 副作用ゼロ
    }
    const dest = saved.fsPath;

    // 4. withProgress 内で core → printHtmlToPdf（mkdtemp → findChromium → execFile → 掃除 — キャンバスの PDF と同じエンジン）
    await deps.withProgress(
        { title: t('pdfExportProgress'), cancellable: true },
        async (_progress, token) => {
            try {
                // a. config 読み（都度）
                const stylePaths = (deps.getConfig('pdfStyles') as string[]) || [];
                // 既定の印刷用 CSS はいつも入れる（pdfIncludeDefaultStyles は外した。上書きは pdfStyles。ADRL-0141）
                const includeDefault = true;

                // b. core 合成
                const { css, skipped } = composePdfCss({
                    includeDefault,
                    stylePaths,
                    workspaceRoot: deps.workspaceRoot,
                });
                if (skipped.length > 0) {
                    deps.notify.warn(t('pdfExportCssSkipped') + skipped.join(', '));
                }
                let bodyHtml = injectNoBreakClasses(collected.html || '');
                bodyHtml = rewriteImgSrcToFileUri(bodyHtml);
                const title = filePath ? path.basename(filePath) : '';
                const fullHtml = buildSelfContainedHtml({ bodyHtml, css, title });

                // c〜f. PDF を作る（dest へ）→ 成功 / 失敗の通知
                const printed = await printHtmlToPdf(deps, fullHtml, { dest, token });
                if (printed.ok) {
                    deps.notify.info(t('pdfExportDone') + dest);
                } else if (printed.error === 'browser-not-found') {
                    deps.notify.error(t('pdfExportBrowserNotFound'));
                } else if (printed.error === 'timeout') {
                    // 時間切れ（やり直さずに止めた — spec 20261213-2155-canvas-export-whole D10）
                    deps.notify.error(t('pdfExportTimedOut'));
                } else if (printed.error === 'failed') {
                    deps.notify.error(t('pdfExportFailed') + summarizeStderr(printed.stderr || ''));
                }
                // cancelled: やり直す前にやめた — 通知なし（FR-PDF-05）
            } catch (err: any) {
                const msg = err?.message || String(err);
                if (deps.debugLog) deps.debugLog(msg);
                deps.notify.error(t('pdfExportFailed') + msg);
            }
        }
    );
}

/**
 * 保存ダイアログの初期パスを導出する。
 * filePath があれば dirname/<basename>.pdf、無ければ untitled.pdf。
 */
export function deriveDefaultPdfPath(filePath: string): string {
    if (!filePath) return 'untitled.pdf';
    const dir = path.dirname(filePath);
    const base = path.basename(filePath).replace(/\.[^.]+$/, '');
    return path.join(dir, base + '.pdf');
}
