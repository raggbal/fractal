/**
 * Sprint: 20260802-212934-aws-sdk-migration / TASK-03 (DOM-BundleBuild, FR-SDK-04, NFR-SDK-03)
 *
 * esbuild バンドル後の out/extension.js を検証する番人 spec。beforeAll で
 * `node esbuild.js` を child_process 実行して実バンドルを生成し、その成果物を検証する。
 *
 * TC-SDK-30: バンドルを vscode stub つきで require → activate/deactivate が export され throw しない
 * TC-SDK-31: R2 番人 — バンドル環境で initLocale('ja') → messages と webviewMessages の両方が ja 実値
 *            （英語 fallback でない。variable require のままだとバンドルで locale 解決失敗 = RED）
 * TC-SDK-32: バンドルサイズ ≤ 4.0MB（NFR-SDK-03。spec 20261119-1746 で 3MB → 3.25MB、2026-12-09 に 3.75MB、2026-12-14 に 3.85MB、2026-12-16 に 4.0MB・4.25MB へ上げた）
 * TC-SDK-33: バンドルに external の `require("vscode")` が残存する
 *            （@aws-sdk 同梱 assert は呼び出し側置換〔TASK-04/05〕後に効くため、
 *             本 TASK 時点では extension.ts が SDK を import しておらず存在しない。
 *             よって @aws-sdk 存在は「あれば確認・無くても pending にしない」弱い扱いとし、
 *             ここでは vscode external の残存のみを確定 assert する。判断は generator-log 参照）
 */
import { test, expect } from '@playwright/test';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

const REPO_ROOT = path.resolve(__dirname, '../..');
const BUNDLE_PATH = path.join(REPO_ROOT, 'out', 'extension.js');
const MESSAGES_SRC = path.join(REPO_ROOT, 'src', 'i18n', 'messages.ts');

// esbuild は速い（<1s）が、child_process spawn + 型なし bundle のため余裕を持たせる。
test.setTimeout(60000);

test.beforeAll(() => {
    // 実バンドルを生成（out/extension.js を上書き）。失敗すれば例外で全 TC が落ちる。
    execFileSync('node', ['esbuild.js'], { cwd: REPO_ROOT, stdio: 'pipe' });
});

test.describe('D. bundle-smoke (esbuild 実行後の out/extension.js)', () => {
    test('TC-SDK-30: バンドルを vscode stub つきで require → activate/deactivate export・throw なし', () => {
        expect(fs.existsSync(BUNDLE_PATH), 'out/extension.js が生成されていない').toBe(true);

        // extension.ts のグラフには module-load 時に `class X extends vscode.TreeItem`
        // など vscode を触るものがある（notesFolderProvider 等）。空 stub では extends が壊れる。
        //
        // 重要: esbuild(cjs/node) は `import * as vscode` を `__toESM(require("vscode"))` に変換する。
        //   __toESM は namespace object を `Object.create(Object.getPrototypeOf(mod))` で作り、
        //   mod の **own property 名だけ**を getter でコピーする。よって単純な catch-all Proxy を
        //   返しても own-name が無く `vscode.TreeItem` は undefined になり `class extends undefined` で throw。
        //   → stub の **prototype** を catch-all Proxy にして返す。namespace object がその prototype を
        //   継承するため、未知メンバー（TreeItem 等）アクセスが prototype の get trap に落ち、
        //   construct 可能な proxy が返る（メンバーを列挙せず全 vscode 参照を吸収）。
        const Module = require('module');
        const origLoad = Module._load;

        // construct / call / property いずれも受ける再帰 Proxy。
        const makeCallableProxy = (): any => {
            const fn: any = function () {
                return makeCallableProxy();
            };
            return new Proxy(fn, {
                get(_t, prop) {
                    if (prop === Symbol.toPrimitive) {
                        return () => '';
                    }
                    if (prop === 'then') {
                        return undefined;
                    }
                    return makeCallableProxy();
                },
                // `new vscode.TreeItem(...)` / `new vscode.EventEmitter()` を受ける
                construct() {
                    return {};
                },
                apply() {
                    return makeCallableProxy();
                },
            });
        };

        // 任意メンバーを吸収する catch-all（namespace object の prototype になる）。
        const catchAllProto: any = new Proxy(function () {}, {
            get(_t, prop) {
                if (prop === Symbol.toPrimitive || prop === 'then' || prop === '__esModule') {
                    return undefined;
                }
                return makeCallableProxy();
            },
        });
        // __toESM が Object.getPrototypeOf(stub) を namespace の prototype にする → catchAllProto。
        const vscodeStub: any = Object.create(catchAllProto);

        Module._load = function (request: string) {
            if (request === 'vscode') {
                return vscodeStub;
            }
            // eslint-disable-next-line prefer-rest-params
            return origLoad.apply(this, arguments as any);
        };

        // require キャッシュから前回ロードを外して確実に再評価。
        try {
            delete require.cache[require.resolve(BUNDLE_PATH)];
        } catch {
            /* not cached */
        }

        let mod: any;
        let threw: Error | null = null;
        try {
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            mod = require(BUNDLE_PATH);
        } catch (e) {
            threw = e as Error;
        } finally {
            Module._load = origLoad;
        }

        expect(threw, threw ? `require が throw: ${threw.message}` : undefined).toBeNull();
        expect(typeof mod.activate, 'activate が export されていない').toBe('function');
        expect(typeof mod.deactivate, 'deactivate が export されていない').toBe('function');
    });

    test("TC-SDK-31: R2 番人 — バンドル環境で initLocale('ja') が messages/webviewMessages 両方 ja 実値を返す", () => {
        // extension.ts バンドルは i18n の t()/getWebviewMessages() を re-export しないため、
        // messages.ts を単体でバンドルして駆動する（judgement: notes 参照）。
        // 静的 require マップに畳み込まれていれば ja が解決される。variable require のままなら
        // `Cannot find module '.../locales/ja.js'` で英語 fallback = RED（counterfactual）。
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const esbuild = require('esbuild');
        const outFile = path.join(REPO_ROOT, 'out', '__bundle-smoke-messages.js');
        esbuild.buildSync({
            entryPoints: [MESSAGES_SRC],
            outfile: outFile,
            bundle: true,
            platform: 'node',
            format: 'cjs',
            target: 'node20',
        });

        try {
            delete require.cache[require.resolve(outFile)];
        } catch {
            /* not cached */
        }
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const m = require(outFile);

        // en / ja の実値を直接 import して基準にする（値の食い違い = ロケール解決成功の証拠）。
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const enMod = require(path.join(REPO_ROOT, 'src', 'i18n', 'locales', 'en'));
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const jaMod = require(path.join(REPO_ROOT, 'src', 'i18n', 'locales', 'ja'));

        // 前提: en と ja で値が異なるキーを使う（同値だと fallback を検出できない）。
        expect(jaMod.messages.reload).not.toBe(enMod.messages.reload);
        expect(jaMod.webviewMessages.bold).not.toBe(enMod.webviewMessages.bold);

        m.initLocale('ja', 'ja');
        expect(m.getLocale()).toBe('ja');

        // messages 側: ja 実値であること（en fallback でない）。
        expect(m.t('reload'), 'messages.reload が ja 実値でない（英語 fallback = locale 解決失敗）').toBe(
            jaMod.messages.reload
        );
        // webviewMessages 側: 2 フィールド契約の保存（HIGH-3 番人。messages のみだと縮約 regression を見逃す）。
        const wm = m.getWebviewMessages();
        expect(wm.bold, 'webviewMessages.bold が ja 実値でない（2 フィールド契約が縮約された）').toBe(
            jaMod.webviewMessages.bold
        );
    });

    test('TC-SDK-32: バンドルサイズ ≤ 4.25MB (NFR-SDK-03)', () => {
        const stat = fs.statSync(BUNDLE_PATH);
        // 上限の目的は大きな依存（AWS SDK のクライアント等、数百 KB〜MB）の紛れ込みを止めること。
        // spec 20261119-1746-html-asset-import で HTML の参照先を運ぶ正典（約 17KB）が入り 3MB を超えたため 3.25MB に上げた。
        // 2026-12-09: キャンバス（host 側の canvas-model・notes-canvas-host・アイコン集）・参照の正典 note-references・S3 の 3-way 同期で
        // 自前のコード（src/shared 約 500KB）が増えて 3.56MB になったため 3.75MB に上げた（esbuild の metafile で確かめた — 新しい大きな依存は無い。
        // 大きいのは前からの pdfjs-dist 約 1.7MB と AWS SDK 約 0.5MB）
        // 2026-12-14: spec 20261214-1335-sync-global-defaults（すべて同期・起動したときの同期・ノートごとの自動同期の上書き — 自前のコード約 10KB と
        // 7 つの言語の文約 14KB）で 3.73MB → 3.76MB になったため 3.85MB に上げた（esbuild の metafile で確かめた — 新しい依存は無い。残りは約 95KB:
        // 数百 KB の依存の紛れ込みは今までどおり止まる）
        // 2026-12-16: 画面と plugin が同じ正典を使う作り（ADR-0022 — キャンバスの手順・外の変更の 3-way・図形と線の形の計算を
        // canvas-model へ切り出した・md の往復の直し）で 3.86MB になったため 4.0MB に上げた（自前のコードの増加 — 新しい依存は無い。
        // 2 回目・3 回目でも正典が増える分の余裕。数百 KB の依存の紛れ込みは今までどおり止まる — ユーザー確認 2026-12-16）
        // 2026-12-16（同じ日の 2 回目）: 3 回目の正典・アイコン集の画面と取り込み（zip を開く部品・利用規約の同意）・初めて送る同期先の確かめ
        // （7 つの言語の文）で 4.0MB の残りが 3KB になったため 4.25MB に上げた（新しい大きな依存は無い — zip の伸張は D4 で足した小さい fflate の Inflate だけ。
        // いちばん大きいのは前からの pdfjs-dist 約 1.7MB — 本体の外へ出す案は採らなかった。残りは約 250KB — ユーザー確認 2026-12-16）
        const LIMIT = 4.25 * 1024 * 1024;
        expect(stat.size, `out/extension.js が ${(stat.size / 1024 / 1024).toFixed(2)}MB で 4.25MB 超`).toBeLessThanOrEqual(
            LIMIT
        );
    });

    test('TC-SDK-33: バンドルに external の require("vscode") が残存する', () => {
        const bundle = fs.readFileSync(BUNDLE_PATH, 'utf8');
        // esbuild は external モジュールを `require("vscode")`（minify 後も文字列は保持）として残す。
        expect(bundle.includes('require("vscode")'), 'vscode が external として残っていない').toBe(true);

        // @aws-sdk は本 TASK 時点で extension.ts の import グラフに無い（aws-translate は spawn のまま）。
        // TASK-04/05 が呼び出し側を SDK に差し替えた後にバンドルへ入る。存在すれば同梱の裏取りになるが、
        // 無くても本 TASK では FAIL にしない（pending/skip にもしない = 単に情報ログ）。判断: generator-log 参照。
        const hasSdk = bundle.includes('@aws-sdk');
        console.log(`[TC-SDK-33] @aws-sdk present in bundle: ${hasSdk} (TASK-03 時点では false が想定・TASK-04/05 で true 化)`);
    });
});
