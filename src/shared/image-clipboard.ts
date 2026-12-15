/**
 * Image fullscreen overlay の「Copy Image」「Open in New Tab」ハンドラ。
 *
 * Copy Image: 画像をピクセル化された PNG として OS clipboard へコピーする。
 *   - macOS: osascript で `set the clipboard to (read POSIX file ... as «class PNGf»)`
 *   - それ以外: PowerShell / xclip で fallback
 *   - 失敗時はパスを clipboard.writeText に fallback して情報メッセージで通知
 *
 * Open in New Tab: VS Code 標準の `vscode.open` で画像を新規タブとして開く
 *   (内蔵 image preview)
 */
// spec 20261216-0102-mcp-remaining-parity D1: vscode は読み込みの時に引く（vscode の無い MCP の bundle でも読み込める — この口は MCP からは呼ばない）
import { loadVscodeOptional, VscodeApi } from './vscode-optional';
import * as path from 'path';
import * as fs from 'fs';
import { spawn } from 'child_process';

const vscode = loadVscodeOptional() as VscodeApi;

/** OS の道具（osascript / PowerShell / xclip）を待つ時間の上限。超えたら止めて（kill）reject — 呼ぶ側は「写せない」と知らせる（止まった道具を待ち続けない） */
export const CLIPBOARD_TOOL_TIMEOUT_MS = 15000;
let toolTimeoutMs = CLIPBOARD_TOOL_TIMEOUT_MS;

/** unit テスト用: OS の道具を待つ時間の上限を変える（null で元に戻す） */
export function _setClipboardToolTimeoutForTest(ms: number | null): void {
    toolTimeoutMs = typeof ms === 'number' ? ms : CLIPBOARD_TOOL_TIMEOUT_MS;
}

/**
 * OS の道具を動かして、終わるのを待つ（終了コード 0 で resolve・ほかは stderr を付けて reject）。toolTimeoutMs を超えたら止めて reject。
 * waitFor 'exit' = 親のプロセスが終わったら（xclip は既定の -silent で fork して裏に残り、selection を持ち続ける。子が stdio を持ったままなので
 * 'close' — stdio が全部閉じるのを待つ — はほかのアプリがクリップボードを取るまで来ない）。そのときは stdin / stdout を渡さず、stderr は
 * 終わるまでに出た分だけ使い、終わったら閉じる（裏に残った子とのパイプを持ち続けない）
 */
function runClipboardTool(cmd: string, args: string[], waitFor: 'close' | 'exit'): Promise<void> {
    return new Promise((resolve, reject) => {
        const proc = waitFor === 'exit' ? spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] }) : spawn(cmd, args);
        let stderr = '';
        let settled = false;
        const finish = (err: Error | null) => {
            if (settled) { return; }
            settled = true;
            clearTimeout(timer);
            if (waitFor === 'exit' && proc.stderr && typeof proc.stderr.destroy === 'function') { proc.stderr.destroy(); }
            if (err) { reject(err); } else { resolve(); }
        };
        const timer = setTimeout(() => {
            try { proc.kill(); } catch { /* もう終わった */ }
            finish(new Error(`${cmd} did not finish within ${toolTimeoutMs} ms`));
        }, toolTimeoutMs);
        if (proc.stderr) { proc.stderr.on('data', (chunk) => { stderr += String(chunk); }); }
        proc.on('error', (e) => finish(e));
        proc.on(waitFor, (code: number | null) => {
            finish(code === 0 ? null : new Error(`${cmd} exited ${code}: ${stderr.trim()}`));
        });
    });
}

function copyImageMacOS(absPath: string): Promise<void> {
    const escaped = absPath.replace(/"/g, '\\"');
    const script = `set the clipboard to (read (POSIX file "${escaped}") as «class PNGf»)`;
    return runClipboardTool('osascript', ['-e', script], 'close');
}

function copyImageWindows(absPath: string): Promise<void> {
    const escaped = absPath.replace(/'/g, "''");
    const script = `Add-Type -AssemblyName System.Windows.Forms; ` +
        `$img = [System.Drawing.Image]::FromFile('${escaped}'); ` +
        `[System.Windows.Forms.Clipboard]::SetImage($img); ` +
        `$img.Dispose()`;
    return runClipboardTool('powershell.exe', ['-NoProfile', '-Command', script], 'close');
}

function copyImageLinux(absPath: string): Promise<void> {
    const ext = path.extname(absPath).toLowerCase();
    const mime =
        ext === '.png' ? 'image/png'
        : ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg'
        : ext === '.gif' ? 'image/gif'
        : ext === '.bmp' ? 'image/bmp'
        : ext === '.webp' ? 'image/webp'
        : 'image/png';
    // xclip はファイルを読み切ってから fork する（親が終わった時点で一時ファイルを消してよい）
    return runClipboardTool('xclip', ['-selection', 'clipboard', '-t', mime, '-i', absPath], 'exit');
}

/**
 * 画像のファイルを OS の clipboard へ（画素のまま — macOS は osascript・Windows は PowerShell・ほかは xclip）。写せなければ reject
 * （パスの文字への fallback はしない — 呼ぶ側が知らせる。spec 20261208-1211-canvas-selection-image D4 のキャンバスの「画像としてコピー」も使う）
 */
export async function writeImageFileToClipboard(absPath: string): Promise<void> {
    if (process.platform === 'darwin') {
        await copyImageMacOS(absPath);
    } else if (process.platform === 'win32') {
        await copyImageWindows(absPath);
    } else {
        await copyImageLinux(absPath);
    }
}

export async function copyImageToClipboard(absPath: string): Promise<void> {
    if (!absPath) {
        vscode.window.showWarningMessage('Fractal: image path missing');
        return;
    }
    if (!fs.existsSync(absPath)) {
        vscode.window.showWarningMessage(`Fractal: image not found — ${absPath}`);
        return;
    }
    try {
        await writeImageFileToClipboard(absPath);
    } catch (err) {
        // fallback: copy path as text and inform
        await vscode.env.clipboard.writeText(absPath);
        vscode.window.showInformationMessage(
            `Fractal: copied image path (binary copy failed: ${(err as Error).message})`
        );
    }
}

export async function openImageInNewTab(absPath: string): Promise<void> {
    if (!absPath) {
        vscode.window.showWarningMessage('Fractal: image path missing');
        return;
    }
    if (!fs.existsSync(absPath)) {
        vscode.window.showWarningMessage(`Fractal: image not found — ${absPath}`);
        return;
    }
    await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(absPath));
}
