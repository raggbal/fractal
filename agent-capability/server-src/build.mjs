#!/usr/bin/env node
/**
 * server-src/build.mjs — fractal MCP サーバーを 1 ファイルの bundle（agent-capability/plugin/server/server.mjs）にする（spec 20261027-1700-mcp-full-ops D1 / ADR-0012）。
 *
 * 出力先は plugin/server/（入る物。gitignore の生成物）。中間の dist/ は作らない。plugin/ は入れるときに丸ごと写されるので、
 * ソース・node_modules・build の道具（このフォルダ）は plugin/ の外に置く。
 *
 * - 入口: server-src/src/server.mjs（ソース）。SDK（@modelcontextprotocol/sdk）・zod・src/shared の正典・
 *   src/webview/outliner-model.js・outliner-gantt.js・plugin/skills/fractal/references/structure.md と database.md（text として埋め込む。原本はこの 1 か所）を全部含める
 * - ESM / platform node / target node18。CJS の正典（markdown-link-parser 等）が require を使うので、
 *   banner で createRequire の require を用意する
 * - 外す（bundle に入れない）もの:
 *     vscode … NotesFileManager が遅延 require する（MCP ではゴミ箱を注入するので呼ばれない）
 *     pdfjs-dist … 拡張機能の添付抽出（doc-text-extract）が遅延 require する。MCP の PDF 検索は
 *                  fractal-search.mjs が vendor/pdfjs-bundle.cjs を読む → build がそれを plugin/server/vendor/ へ複製する
 * - 前に `tsc -p server-src/tsconfig.json`（server-src/src の型チェック）と、fractal-search.mjs が読む
 *   out/shared/md-h1-utils.js（`tsc -p tsconfig.shared-emit.json`）が要る。npm run compile がその順で呼ぶ。
 *   md-h1-utils.js が require する out/shared の CJS の正典（markdown-link-parser.js 等）は、この build が
 *   scripts/copy-webview.js で写してから bundle する
 * - server-src/node_modules が無い（SDK・resvg の wasm が無い）なら server-src で npm ci する（lockfile どおり）
 * - esbuild の設定は bundle-options.mjs（試験も同じ形で bundle する）。resvg の wasm（AI 用の絵 — spec 20261215-2337-canvas-diagram D2・
 *   @resvg/resvg-wasm は MPL-2.0: ライセンスの写しは plugin/licenses/resvg-MPL-2.0.txt）を plugin/server/vendor/resvg.wasm へ写す
 * - 図を並べる部品 ELK（elkjs — EPL-2.0: plugin/licenses/elkjs-EPL-2.0.txt）は別のスレッドで動かす: server-src/src/elk-worker.ts を
 *   plugin/server/elk-worker.mjs に bundle する（server.mjs の tools-diagram.ts が worker_threads で読む）
 *
 * 使い方: node agent-capability/server-src/build.mjs（npm run build:mcp）
 */
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { mcpBundleOptions, RESVG_WASM, ELK_WORKER_FILE } from './bundle-options.mjs';

const MCP_DIR = path.dirname(fileURLToPath(import.meta.url));   // agent-capability/server-src
const ROOT = path.resolve(MCP_DIR, '..', '..');
const PLUGIN_DIR = path.resolve(MCP_DIR, '..', 'plugin');
const OUT_DIR = path.join(PLUGIN_DIR, 'server');                  // 生成物（gitignore）
const OUT = path.join(OUT_DIR, 'server.mjs');
const require = createRequire(import.meta.url);

function log(msg) { console.log(`[mcp-build] ${msg}`); }

// 1. MCP の依存（SDK / zod / resvg の wasm）
if (!fs.existsSync(path.join(MCP_DIR, 'node_modules', '@modelcontextprotocol', 'sdk')) || !fs.existsSync(RESVG_WASM.src)) {
    log('server-src/node_modules が無い・足りない（lockfile の依存）ので npm ci します');
    execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['ci', '--no-audit', '--no-fund'], { cwd: MCP_DIR, stdio: 'inherit' });
}

// 2. 型チェック（server-src/src）
execFileSync(process.execPath, [require.resolve('typescript/bin/tsc', { paths: [ROOT] }), '-p', path.join(MCP_DIR, 'tsconfig.json')], { stdio: 'inherit' });

// 3. fractal-search.mjs が読む正典の emit（npm run compile では先に作られている。単独実行のときだけ足りなければ作る）
if (!fs.existsSync(path.join(ROOT, 'out', 'shared', 'md-h1-utils.js'))) {
    log('out/shared が無いので tsc -p tsconfig.shared-emit.json を実行します');
    execFileSync(process.execPath, [require.resolve('typescript/bin/tsc', { paths: [ROOT] }), '-p', path.join(ROOT, 'tsconfig.shared-emit.json')], { stdio: 'inherit', cwd: ROOT });
}
// out/shared/md-h1-utils.js は手書きの CJS の正典（markdown-link-parser.js → inline-color.js — 見出しの文字）を require する。
// tsc は .js を出さず、npm run compile の copy-webview.js はこの build より後に走るので、ここでも写す
// （新しい clone で bundle が解けない・前の compile の古い写しを畳み込むのを防ぐ）
execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'copy-webview.js')], { stdio: 'inherit', cwd: ROOT });

// 4. bundle
const esbuild = require(require.resolve('esbuild', { paths: [ROOT] }));
fs.rmSync(OUT_DIR, { recursive: true, force: true });   // 前の build の残り（消した vendor など）を持ち越さない
fs.mkdirSync(OUT_DIR, { recursive: true });
await esbuild.build(mcpBundleOptions(path.join(MCP_DIR, 'src', 'server.mjs'), OUT));
// 並べる部品 ELK は別のスレッドで動かす（src/elk-worker.ts → bundle の隣の elk-worker.mjs — tools-diagram.ts の LayoutWorker が読む。
// spec 20261215-2337-canvas-diagram D1 / D7: ELK はこのファイルにだけ入る）
await esbuild.build(mcpBundleOptions(path.join(MCP_DIR, 'src', 'elk-worker.ts'), path.join(OUT_DIR, ELK_WORKER_FILE)));

// 5. pdfjs の vendor（PDF の中身検索）を plugin/server/vendor へ
const vendorSrc = path.join(MCP_DIR, 'vendor', 'pdfjs-bundle.cjs');
if (fs.existsSync(vendorSrc)) {
    fs.mkdirSync(path.join(OUT_DIR, 'vendor'), { recursive: true });
    fs.copyFileSync(vendorSrc, path.join(OUT_DIR, 'vendor', 'pdfjs-bundle.cjs'));
} else {
    log('warning: server-src/vendor/pdfjs-bundle.cjs が無いので PDF の中身検索は pdf_unavailable になります（npm run build:pdfjs-vendor）');
}

// 6. resvg の wasm（AI 用の絵の PNG — src/canvas-png.ts が bundle の隣の vendor/resvg.wasm を読む）
fs.mkdirSync(path.join(OUT_DIR, 'vendor'), { recursive: true });
fs.copyFileSync(RESVG_WASM.src, path.join(OUT_DIR, 'vendor', RESVG_WASM.vendorName));
fs.chmodSync(OUT, 0o755);
const kb = (fs.statSync(OUT).size / 1024).toFixed(0);
log(`plugin/server/server.mjs: ${kb} KB`);
