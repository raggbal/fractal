/**
 * vscode-optional.ts — vscode の API を、その module を読み込んだ時に引く（無いプロセスでは null）。
 *
 * spec 20261216-0102-mcp-remaining-parity D1 / ADR-0012（配布の制約は bundle で解く）: fractal の MCP は src/shared の正典（notes-message-handler の
 * ツリー・md の付け替えなど）を esbuild で 1 つの ESM の bundle に畳んで呼ぶ。`import * as vscode from 'vscode'` は bundle の先頭の
 * `import … from "vscode"` になり、vscode の無い MCP は起動の時に落ちる（遅らせて require しても esbuild は外の import を先頭へ上げる —
 * 2026-12-16 に確かめた）。通知・保存の画面など vscode を使う口だけの module は、これで vscode を引く。
 *
 * - 拡張機能・デスクトップ版（vscode の shim — ADR-0013）・試験の vscode の stub: 読み込みの時の `require('vscode')` は、今までの
 *   `import * as vscode` と同じ時に同じものを返す（画面の振る舞いは変えない）
 * - vscode の無いプロセス（MCP）: null。使う側は null なら何もしない（通知）か、呼ばれない口（保存の画面など）
 */
import type * as VSCode from 'vscode';

export type VscodeApi = typeof VSCode;

export function loadVscodeOptional(): VscodeApi | null {
    try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        return require('vscode') as VscodeApi;
    } catch {
        return null;
    }
}
