/**
 * server-src/bundle-options.mjs — fractal MCP の bundle（esbuild）の形と、bundle の隣に置く物（build.mjs と試験が同じものを使う）。
 *
 * - mcpBundleOptions(entry, outfile): build.mjs が plugin/server/server.mjs を作る esbuild の設定（試験が同じ形で一部の入口を bundle して、
 *   bundle の中から動くこと — wasm の置き場など — を確かめる。形を変えるときはここ 1 か所）
 * - RESVG_WASM: AI 用の絵（src/canvas-png.ts — spec 20261215-2337-canvas-diagram D2）が読む resvg の wasm。bundle の隣の vendor/resvg.wasm に写す
 *   （canvas-png.ts の wasmCandidates が import.meta.url の隣の vendor/ から読む）
 */
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MCP_DIR = path.dirname(fileURLToPath(import.meta.url));   // agent-capability/server-src

/** resvg の wasm（@resvg/resvg-wasm — MPL-2.0。ライセンスの写しは plugin/licenses/resvg-MPL-2.0.txt）と、bundle の隣の置き場（vendor/ の中の名前） */
export const RESVG_WASM = {
    src: path.join(MCP_DIR, 'node_modules', '@resvg', 'resvg-wasm', 'index_bg.wasm'),
    vendorName: 'resvg.wasm',
};

/**
 * 並べる部品 ELK を動かす worker の bundle（src/elk-worker.ts — build.mjs が server.mjs の隣に作る。tools-diagram.ts が import.meta.url の
 * 隣から読む — spec 20261215-2337-canvas-diagram D1 / D7）
 */
export const ELK_WORKER_FILE = 'elk-worker.mjs';

export function mcpBundleOptions(entry, outfile) {
    return {
        entryPoints: [entry],
        outfile,
        bundle: true,
        platform: 'node',
        format: 'esm',
        target: 'node18',
        external: ['vscode', 'pdfjs-dist', 'pdfjs-dist/*'],
        loader: { '.md': 'text' },
        nodePaths: [path.join(MCP_DIR, 'node_modules')],
        banner: {
            js: [
                '// 生成物: node agent-capability/server-src/build.mjs（npm run compile）。直接編集しない。ソースは agent-capability/server-src と src/shared。',
                'import { createRequire as __fractalCreateRequire } from "node:module";',
                'const require = __fractalCreateRequire(import.meta.url);',
                'globalThis.__FRACTAL_MCP_BUNDLE__ = true;',
            ].join('\n'),
        },
        legalComments: 'none',
        logLevel: 'warning',
        charset: 'utf8',
    };
}
