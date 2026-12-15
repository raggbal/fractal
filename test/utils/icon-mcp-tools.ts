/**
 * icon-mcp-tools — MCP の fractal_icon_libraries の op の関数（agent-capability/server-src/src/tools-icon-libraries.ts）を、MCP の bundle と同じ形
 * （server-src/bundle-options.mjs）で 1 つにして読む（spec 20261216-0347-icon-library-manager ICL-AC-2 / ICL-AC-5 — server-src は ESM なので直に
 * require できない）。偽のページと zip（_setIconFetchForTest）を同じ module に入れられる。HOME は呼ぶ側が一時のフォルダにする。
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { IconFetch } from '../../src/shared/icon-import';

const ROOT = path.resolve(__dirname, '../..');

export interface IconMcpTools {
    toolIconLibraries(a: Record<string, unknown>): Promise<any>;
    setFetch(f: IconFetch | null): void;
    dir: string;
}

let cached: Promise<IconMcpTools> | null = null;

export function loadIconMcpTools(): Promise<IconMcpTools> {
    if (cached) { return cached; }
    cached = (async () => {
        const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'icl-mcp-bundle-')));
        const entry = path.join(dir, 'entry.mjs');
        const out = path.join(dir, 'tools.mjs');
        fs.writeFileSync(entry, [
            `export { toolIconLibraries } from ${JSON.stringify(path.join(ROOT, 'agent-capability/server-src/src/tools-icon-libraries.ts'))};`,
            `export { _setIconFetchForTest } from ${JSON.stringify(path.join(ROOT, 'src/shared/icon-import.ts'))};`,
        ].join('\n'));
        const { mcpBundleOptions } = await import(/* webpackIgnore: true */ path.join(ROOT, 'agent-capability/server-src/bundle-options.mjs'));
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        await require('esbuild').build(mcpBundleOptions(entry, out));
        const mod = await import(/* webpackIgnore: true */ out);
        return { toolIconLibraries: mod.toolIconLibraries, setFetch: mod._setIconFetchForTest, dir };
    })();
    return cached;
}
