/**
 * folder-view-entries.ts — 画面のフォルダビュー（リンクしたフォルダ）に出るもの（1 階層の一覧の決まり）の正典
 * （spec 20261216-0102-mcp-remaining-parity D3 — 前は notes-message-handler の中。folder-view-ops と MCP の guard（書ける所の確かめ — 画面に出る
 * ものだけを扱う）が同じ関数を使う。fs / path だけ — MCP の guard が軽いまま読める）
 */
import * as fs from 'fs';

export interface FolderViewEntry { name: string; relPath: string; isDir: boolean; }

/** relPath は webview 向けに常に '/' 区切り。 */
export function joinRel(parentRel: string, name: string): string {
    return parentRel ? `${parentRel}/${name}` : name;
}

/**
 * FR-FLV-11: 1 階層の readdir（lstat 意味論 = withFileTypes の dirent flags。symlink 非追従・隠し除外・
 * フォルダ先行名前昇順）。folderRoot 配下 clamp 済みの絶対 dir を受ける内部ヘルパ。
 */
export function readFolderEntriesAt(absDir: string, parentRel: string, showHidden?: boolean): FolderViewEntry[] {
    const entries: FolderViewEntry[] = [];
    const dirents = fs.readdirSync(absDir, { withFileTypes: true });
    for (const d of dirents) {
        const name = String(d.name);
        if (!showHidden && name.startsWith('.')) { continue; } // 隠しエントリ非表示（FR-FLV-11 既定 / FR-FLV-31 トグルで opt-in）
        if (d.isSymbolicLink()) { continue; }                  // symlink 非追従（NFR-FLV-01）
        if (!d.isDirectory() && !d.isFile()) { continue; }     // socket/fifo 等は対象外
        entries.push({ name, relPath: joinRel(parentRel, name), isDir: d.isDirectory() });
    }
    entries.sort((a, b) => {
        if (a.isDir !== b.isDir) { return a.isDir ? -1 : 1; }  // フォルダ先行
        return a.name.toLowerCase() < b.name.toLowerCase() ? -1 : (a.name.toLowerCase() > b.name.toLowerCase() ? 1 : 0);
    });
    return entries;
}
