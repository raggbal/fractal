/**
 * pdf-export-host.spec.ts — runExportMdToPdf(deps) の編成順序・掃除の unit テスト
 *
 * TASK-04 / FR-PDF-01/05/07 / NFR-PDF-03/04。
 * deps 全 mock・spawn 抜き（execFile / mkdtemp / rmSync / findChromiumExecutable
 * を注入で差し替え）。drop-stream-host.ts の deps 注入パターンと同型
 * （export-bundle-host は vscode 直呼びのため precedent ではない）。
 *
 * 番人方針:
 *  - TC-PDF-24: showSaveDialog=undefined（キャンセル）→ mkdtemp / execFile が未呼出
 *    （FR-PDF-05 副作用ゼロ）。
 *  - TC-PDF-25: core 以降で例外 → finally の rmSync が呼ばれる（NFR-PDF-03 全経路掃除。
 *    counterfactual = tmp を作った後に例外を投げ、rmSync が呼ばれなければ RED）。
 *  - TC-PDF-26: 正常系で dialog < mkdtemp < execFile の呼び出し順を配列で記録。
 *  - TC-PDF-27: findChromiumExecutable=undefined → execFile 未呼出・notify.error 呼出・
 *    （tmp を作っていれば）掃除。
 *  - CEW-AC-3（spec 20261213-2155-canvas-export-whole D10）: 時間切れはやり直さず pdfExportTimedOut・nodeExecFile の timedOut・
 *    コマンドパレットの fractal.exportToPdf も buildPdfExportDeps（正典の nodeExecFile）を使う。
 */
import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { runExportMdToPdf, PdfExportDeps, nodeExecFile } from '../../src/shared/pdf-export-host';

/** 呼び出し順を記録するトレース配列。 */
type Trace = string[];

interface MockState {
    trace: Trace;
    notifyInfo: string[];
    notifyWarn: string[];
    notifyError: string[];
    mkdtempCalls: number;
    execFileCalls: number;
    rmSyncCalls: number;
    writeFileCalls: number;
}

/**
 * 正常系寄りの deps を組み立てるファクトリ。overrides で個別に差し替える。
 * 既定は「active な target 1 つ・HTML 回収成功・dialog で保存先を返す・
 * chromium 発見・execFile 成功・dest 生成済み」。
 */
function makeDeps(overrides: Partial<PdfExportDeps>, state: MockState): PdfExportDeps {
    const tmpDir = '/tmp/fractal-pdf-mock';
    const base: PdfExportDeps = {
        getTargets: () => [
            {
                panel: {
                    active: true,
                    webview: {
                        postMessage: () => {},
                        onDidReceiveMessage: () => ({ dispose: () => {} }),
                    },
                },
                filePath: '/notes/doc.md',
            },
        ],
        // HTML 回収を deps で差し替え可能に（既定 = 即 resolve）
        requestHtml: async () => ({ html: '<h1>x</h1>', filePath: '/notes/doc.md' }),
        showSaveDialog: async () => {
            state.trace.push('dialog');
            return { fsPath: '/out/doc.pdf' };
        },
        withProgress: async (_opts, task) => {
            const token = {
                isCancellationRequested: false,
                onCancellationRequested: () => ({ dispose: () => {} }),
            };
            return task({ report: () => {} }, token);
        },
        getConfig: (key: string) => {
            if (key === 'pdfStyles') return [];
            if (key === 'pdfIncludeDefaultStyles') return true;
            if (key === 'pdfBrowserPath') return '';
            return undefined;
        },
        notify: {
            info: (m: string) => state.notifyInfo.push(m),
            warn: (m: string) => state.notifyWarn.push(m),
            error: (m: string) => state.notifyError.push(m),
        },
        t: (key: string) => key,
        fs: {
            mkdtemp: (_prefix: string) => {
                state.trace.push('mkdtemp');
                state.mkdtempCalls++;
                return tmpDir;
            },
            writeFile: (_p: string, _data: string) => {
                state.writeFileCalls++;
            },
            existsSync: (_p: string) => true, // dest 生成済み扱い
            rmSync: (_p: string) => {
                state.rmSyncCalls++;
            },
        },
        findChromium: () => '/usr/bin/chromium',
        execFile: async () => {
            state.trace.push('execFile');
            state.execFileCalls++;
            return { code: 0, stderr: '' };
        },
        workspaceRoot: '/ws',
    };
    return { ...base, ...overrides };
}

function freshState(): MockState {
    return {
        trace: [],
        notifyInfo: [],
        notifyWarn: [],
        notifyError: [],
        mkdtempCalls: 0,
        execFileCalls: 0,
        rmSyncCalls: 0,
        writeFileCalls: 0,
    };
}

test.describe('runExportMdToPdf 編成順序・掃除（TC-PDF-24〜27）', () => {
    test('TC-PDF-24: showSaveDialog=undefined（キャンセル）→ mkdtemp / execFile 未到達（副作用ゼロ）', async () => {
        const state = freshState();
        const deps = makeDeps(
            {
                showSaveDialog: async () => {
                    state.trace.push('dialog');
                    return undefined; // キャンセル
                },
            },
            state
        );
        await runExportMdToPdf(deps);
        expect(state.mkdtempCalls).toBe(0);
        expect(state.execFileCalls).toBe(0);
        expect(state.writeFileCalls).toBe(0);
        // dialog は呼ばれている（キャンセルはその後の副作用のみゼロ）
        expect(state.trace).toEqual(['dialog']);
    });

    test('TC-PDF-25: core 以降で例外 → finally で rmSync が呼ばれる（全経路掃除・counterfactual）', async () => {
        const state = freshState();
        const deps = makeDeps(
            {
                // mkdtemp は成功（tmp を作る）。その後 execFile で例外。
                execFile: async () => {
                    state.trace.push('execFile');
                    state.execFileCalls++;
                    throw new Error('spawn boom');
                },
            },
            state
        );
        await runExportMdToPdf(deps); // 例外は内部で握って通知に落とす（reject させない）
        expect(state.mkdtempCalls).toBe(1);
        // tmp を作った経路で例外 → finally の rmSync が必ず呼ばれる
        expect(state.rmSyncCalls).toBeGreaterThanOrEqual(1);
    });

    test('TC-PDF-26: 正常系で dialog < mkdtemp < execFile の順', async () => {
        const state = freshState();
        const deps = makeDeps({}, state);
        await runExportMdToPdf(deps);
        const di = state.trace.indexOf('dialog');
        const mi = state.trace.indexOf('mkdtemp');
        const ei = state.trace.indexOf('execFile');
        expect(di).toBeGreaterThanOrEqual(0);
        expect(mi).toBeGreaterThan(di);
        expect(ei).toBeGreaterThan(mi);
        // 正常系は完了トースト（pdfExportDone）
        expect(state.notifyInfo.some(m => m.includes('pdfExportDone'))).toBe(true);
    });

    test('TC-PDF-27: findChromium=undefined → execFile 未到達・pdfExportBrowserNotFound 通知・掃除', async () => {
        const state = freshState();
        const deps = makeDeps(
            {
                findChromium: () => undefined,
            },
            state
        );
        await runExportMdToPdf(deps);
        expect(state.execFileCalls).toBe(0);
        expect(state.notifyError.some(m => m.includes('pdfExportBrowserNotFound'))).toBe(true);
        // tmp を作った後に chromium 不在で抜けても finally 掃除は走る
        expect(state.rmSyncCalls).toBeGreaterThanOrEqual(1);
    });

    test('TC-PDF-51: pdfExportComingSoon が src/ 全体から 0 ヒット（削除完了 gate・コメント含め除去）', () => {
        const srcRoot = path.resolve(__dirname, '../../src');
        const hits: string[] = [];
        const walk = (dir: string) => {
            for (const name of fs.readdirSync(dir)) {
                const p = path.join(dir, name);
                const st = fs.statSync(p);
                if (st.isDirectory()) {
                    walk(p);
                } else if (/\.(ts|js)$/.test(name)) {
                    if (fs.readFileSync(p, 'utf8').includes('pdfExportComingSoon')) hits.push(p);
                }
            }
        };
        walk(srcRoot);
        expect(hits).toEqual([]);
    });

    test('TC-PDF-28: 第 1 execFile 実行中に cancel → legacyHeadless リトライ（第 2 execFile）が呼ばれない（FR-PDF-05 / counterfactual）', async () => {
        // onCancellationRequested は one-shot（第 1 プロセス kill で消費済み）なので、
        // リトライ経路では token.isCancellationRequested の明示確認が唯一の防御。
        // 第 1 execFile 内で cancel をセット + code!==0（失敗）を返し、
        // ガードが無いと第 2 execFile（legacyHeadless リトライ）が呼ばれる。
        //
        // counterfactual 実測（開発時）: pdf-export-host.ts の
        //   `if (token.isCancellationRequested) { return; }`（リトライ前ガード）を
        // コメントアウトすると execFileCalls===2 になり本 TC は RED。ガードを戻すと 1 で green。
        const state = freshState();
        // withProgress / execFile 間で共有する可変トークン。
        const token = {
            isCancellationRequested: false,
            onCancellationRequested: () => ({ dispose: () => {} }),
        };
        const deps = makeDeps(
            {
                withProgress: async (_opts, task) => {
                    return task({ report: () => {} }, token);
                },
                // dest 未生成扱い（code!==0 かつ existsSync=false でリトライ経路へ）。
                fs: {
                    mkdtemp: (_prefix: string) => {
                        state.trace.push('mkdtemp');
                        state.mkdtempCalls++;
                        return '/tmp/fractal-pdf-mock';
                    },
                    writeFile: (_p: string, _data: string) => {
                        state.writeFileCalls++;
                    },
                    existsSync: (_p: string) => false, // dest 未生成 → 本来ならリトライ判定に入る
                    rmSync: (_p: string) => {
                        state.rmSyncCalls++;
                    },
                },
                execFile: async () => {
                    state.trace.push('execFile');
                    state.execFileCalls++;
                    // 第 1 execFile 実行中に cancel（onCancellationRequested は消費済みの想定）。
                    token.isCancellationRequested = true;
                    return { code: 1, stderr: 'cancelled' }; // code!==0 = 失敗
                },
            },
            state
        );
        await runExportMdToPdf(deps);
        // ガードにより第 2 execFile（リトライ）は呼ばれない。
        expect(state.execFileCalls).toBe(1);
        // tmp を作っているので finally 掃除は走る（全経路掃除・NFR-PDF-03）。
        expect(state.rmSyncCalls).toBeGreaterThanOrEqual(1);
    });

    test('TC-PDF-64: notes-message-handler case exportPdf は platform.exportPdf を targetHint 付きで 1 回呼ぶ / 未実装でも throw しない（FR-PDF-08・TASK-11 委譲契約）', async () => {
        // TASK-11(C): Notes provider 経路の PDF export は notes-message-handler の
        //   case 'exportPdf' → platform.exportPdf?.(targetHint) 委譲に載る。
        // 実 handler を behavioral に検証する（mirror ではなく実コード実行）。
        //   notes-message-handler.ts は mindmap-export-host / notes-file-manager 経由で
        //   `vscode` を transitive import するが、いずれも module-load 時ではなく関数内で
        //   vscode を触るため、`require('vscode')` を stub すれば実 handler を require して
        //   直接呼べる（top-level vscode 呼び出しは無い）。
        const Module = require('module');
        const origLoad = Module._load;
        Module._load = function (request: string) {
            if (request === 'vscode') {
                // handler の case 'exportPdf' 経路は vscode を一切触らないため空 stub で足りる。
                return {
                    workspace: { getConfiguration: () => ({ get: () => undefined }) },
                    Uri: { file: (p: string) => ({ fsPath: p }) },
                    commands: { executeCommand: () => {} },
                    window: {},
                    env: {},
                    ViewColumn: {},
                };
            }
            // eslint-disable-next-line prefer-rest-params
            return origLoad.apply(this, arguments as any);
        };
        try {
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const { handleNotesMessage } = require('../../src/shared/notes-message-handler');
            const noopSender = { postMessage: () => {} };

            // (1) platform.exportPdf 実装あり: targetHint を 1 回だけそのまま受け取る。
            const calls: Array<string | undefined> = [];
            const platform: any = { exportPdf: (hint?: string) => { calls.push(hint); } };
            await handleNotesMessage(
                { type: 'exportPdf', targetHint: 'main-md' },
                {} as any,
                noopSender as any,
                platform
            );
            expect(calls.length).toBe(1);
            expect(calls[0]).toBe('main-md'); // targetHint がそのまま委譲される

            // targetHint 省略時は undefined が渡る（webview 側が付与する前提・handler は素通し）。
            const calls2: Array<string | undefined> = [];
            const platform2: any = { exportPdf: (hint?: string) => { calls2.push(hint); } };
            await handleNotesMessage(
                { type: 'exportPdf' },
                {} as any,
                noopSender as any,
                platform2
            );
            expect(calls2.length).toBe(1);
            expect(calls2[0]).toBeUndefined();

            // (2) platform.exportPdf 未定義（optional）: no-op = throw しない（exportBundle と同型）。
            let threw = false;
            try {
                await handleNotesMessage(
                    { type: 'exportPdf', targetHint: 'sidepanel-md' },
                    {} as any,
                    noopSender as any,
                    {} as any // exportPdf 未実装 platform
                );
            } catch {
                threw = true;
            }
            expect(threw).toBe(false);
        } finally {
            Module._load = origLoad;
        }
    });

    test('TC-PDF-24b: target 無し（getTargets が空）→ pdfExportNoTarget 通知・副作用ゼロ', async () => {
        const state = freshState();
        const deps = makeDeps(
            {
                getTargets: () => [undefined],
            },
            state
        );
        await runExportMdToPdf(deps);
        expect(state.trace).toEqual([]); // dialog すら呼ばれない
        expect(state.mkdtempCalls).toBe(0);
        expect(state.notifyInfo.some(m => m.includes('pdfExportNoTarget'))).toBe(true);
    });

    test('TC-PDF-62: runExportMdToPdf(deps, {panel, targetHint:sidepanel-md}) → getTargets skip・渡した panel 使用・target=sidepanel-md 送信', async () => {
        // FR-PDF-08 / design §8.3。opts.panel があれば getTargets 走査をスキップし、
        // requestPdfHtml の target には opts.targetHint を送る。opts なしは従来 'auto'（回帰）。
        const state = freshState();
        let getTargetsCalled = 0;
        // requestHtml を差し替えて「渡された panel」と「target 引数」を記録する。
        const requestedTargets: string[] = [];
        const usedPanels: unknown[] = [];
        // sidepanel 専用の panel（getTargets の panel とは別物と識別できるようにする）。
        const sidepanelPanel = {
            active: true,
            webview: {
                postMessage: () => {},
                onDidReceiveMessage: () => ({ dispose: () => {} }),
            },
        };
        const deps = makeDeps(
            {
                getTargets: () => {
                    getTargetsCalled++;
                    return [
                        {
                            panel: {
                                active: true,
                                webview: {
                                    postMessage: () => {},
                                    onDidReceiveMessage: () => ({ dispose: () => {} }),
                                },
                            },
                            filePath: '/notes/main.md',
                        },
                    ];
                },
                requestHtml: async (panel: any, target?: string) => {
                    usedPanels.push(panel);
                    requestedTargets.push(target === undefined ? '<undefined>' : target);
                    return { html: '<h1>sp</h1>', filePath: '/notes/side.md' };
                },
            },
            state
        );

        // (1) opts.panel + targetHint 指定: getTargets はスキップ・渡した panel を使う・target=sidepanel-md
        await runExportMdToPdf(deps, { panel: sidepanelPanel as any, targetHint: 'sidepanel-md' });
        expect(getTargetsCalled).toBe(0); // 対象解決スキップ
        expect(usedPanels[0]).toBe(sidepanelPanel); // 渡した panel をそのまま使用
        expect(requestedTargets[0]).toBe('sidepanel-md'); // targetHint が requestHtml に流れる

        // (2) opts なし: 従来経路（getTargets 走査 + target='auto' 相当）で回帰
        const state2 = freshState();
        let getTargetsCalled2 = 0;
        const requestedTargets2: string[] = [];
        const deps2 = makeDeps(
            {
                getTargets: () => {
                    getTargetsCalled2++;
                    return [
                        {
                            panel: {
                                active: true,
                                webview: {
                                    postMessage: () => {},
                                    onDidReceiveMessage: () => ({ dispose: () => {} }),
                                },
                            },
                            filePath: '/notes/main.md',
                        },
                    ];
                },
                requestHtml: async (_panel: any, target?: string) => {
                    requestedTargets2.push(target === undefined ? 'auto' : target);
                    return { html: '<h1>m</h1>', filePath: '/notes/main.md' };
                },
            },
            state2
        );
        await runExportMdToPdf(deps2);
        expect(getTargetsCalled2).toBe(1); // 対象解決を実行
        expect(requestedTargets2[0]).toBe('auto'); // opts なしは 'auto'
    });
});

// spec 20261213-2155-canvas-export-whole D10（レビューの直し）: 印刷の時間切れはやり直さない（md の PDF とキャンバスの PDF の共通のエンジン
// printHtmlToPdf）。時間切れは正典の execFile のラッパ nodeExecFile が返す（コマンドパレットの fractal.exportToPdf も同じラッパ — 写しを持たない）
test.describe('CEW: PDF のエンジンの時間切れ（spec 20261213-2155-canvas-export-whole D10）', () => {
    // 直しの前（時間切れも失敗として legacy headless でやり直し・pdfExportFailed）は execFileCalls が 2 で落ちる
    test('CEW-AC-3: md の PDF — 1 回目の印刷が時間切れ（timedOut）なら legacy headless でやり直さず、pdfExportTimedOut を知らせる（一時のフォルダは消す）', async () => {
        const state = freshState();
        const timeouts: number[] = [];
        const deps = makeDeps(
            {
                fs: {
                    mkdtemp: () => { state.mkdtempCalls++; return '/tmp/fractal-pdf-mock'; },
                    writeFile: () => { state.writeFileCalls++; },
                    existsSync: () => false, // 時間切れ = dest はできていない
                    rmSync: () => { state.rmSyncCalls++; },
                },
                execFile: async (_file, _args, o) => {
                    state.execFileCalls++;
                    timeouts.push(o.timeout);
                    return { code: 1, stderr: '', timedOut: true };
                },
            },
            state
        );
        await runExportMdToPdf(deps);
        expect(state.execFileCalls, 'やり直さない').toBe(1);
        expect(timeouts, 'md の PDF は 120 秒').toEqual([120000]);
        expect(state.notifyError).toEqual(['pdfExportTimedOut']);
        expect(state.rmSyncCalls).toBeGreaterThanOrEqual(1);
        // 時間切れでない失敗は今までどおり 1 回やり直してから pdfExportFailed
        const state2 = freshState();
        const deps2 = makeDeps(
            {
                fs: { mkdtemp: () => '/tmp/fractal-pdf-mock', writeFile: () => undefined, existsSync: () => false, rmSync: () => undefined },
                execFile: async () => { state2.execFileCalls++; return { code: 1, stderr: 'crashed', timedOut: false }; },
            },
            state2
        );
        await runExportMdToPdf(deps2);
        expect(state2.execFileCalls).toBe(2);
        expect(state2.notifyError.length).toBe(1);
        expect(state2.notifyError[0]).toMatch(/^pdfExportFailed/);
    });

    // 直しの前（nodeExecFile が timedOut を返さない）は r1.timedOut が undefined で落ちる
    test('CEW-AC-3: nodeExecFile — 待つ時間を過ぎて止めた子は timedOut。やめた（onChild の kill）子・自分で終わった子は timedOut にしない', async () => {
        const node = process.execPath;
        const slow = ['-e', 'setTimeout(() => {}, 20000)'];
        const t0 = Date.now();
        const r1 = await nodeExecFile(node, slow, { timeout: 300 });
        expect(r1.timedOut).toBe(true);
        expect(r1.code).not.toBe(0);
        expect(Date.now() - t0, '待つ時間で止める').toBeLessThan(10000);
        let kill: (() => void) | undefined;
        const p2 = nodeExecFile(node, slow, { timeout: 20000 }, (k) => { kill = k; });
        await new Promise((r) => setTimeout(r, 300));
        kill!();
        const r2 = await p2;
        expect([r2.timedOut, r2.code === 0]).toEqual([false, false]);
        const r3 = await nodeExecFile(node, ['-e', 'process.exit(3)'], { timeout: 20000 });
        expect([r3.code, r3.timedOut]).toEqual([3, false]);
        const r4 = await nodeExecFile(node, ['-e', ''], { timeout: 20000 });
        expect([r4.code, r4.timedOut]).toEqual([0, false]);
    });

    // 番人: 直しの前の extension.ts は child_process.execFile のラッパを自分で持っていた（時間切れの直しがコマンドパレットの PDF に効かない）ので落ちる
    test('CEW-AC-3: コマンドパレットの fractal.exportToPdf も 3 面のボタンと同じ deps（buildPdfExportDeps — 正典の nodeExecFile）を使う（execFile のラッパの写しを持たない）', () => {
        const src = fs.readFileSync(path.resolve(__dirname, '../../src/extension.ts'), 'utf8');
        expect(src).not.toMatch(/from 'child_process'/);
        expect(src).not.toMatch(/\bcpExecFile\b/);
        const reg = src.slice(src.indexOf("registerCommand('fractal.exportToPdf'"));
        expect(reg.indexOf('buildPdfExportDeps(')).toBeGreaterThan(-1);
        expect(reg.indexOf('buildPdfExportDeps(')).toBeLessThan(reg.indexOf('runExportMdToPdf('));
        const builder = fs.readFileSync(path.resolve(__dirname, '../../src/outlinerProvider.ts'), 'utf8');
        expect(builder).toMatch(/execFile: nodeExecFile,/);
    });
});
