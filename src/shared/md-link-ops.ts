/**
 * md-link-ops.ts — Notes の md の中のリンクの操作の正典（vscode に依存しない）。
 *
 * spec 20261216-0102-mcp-remaining-parity D1: notesEditorProvider の閉じた所（platform の duplicateLinkEntity・requestCreateDrawio）にしか
 * 無かった fs の処理をここへ切り出した。画面（provider — 返事を webview の md の editor へ送る）と MCP（fractal_attach — md のファイルへ
 * 直接書く）が同じ関数を通る（L-20261027-mcp-mirror-drift — 写さない）。
 *
 * - duplicateMdLinkEntity: md のリンク（subpage / md・📎 の添付・キャンバス）の Duplicate — 実体ごと写す（cmd+c → cmd+v と同じ — FR-MDM-02）
 * - createPlaceholderDrawio: Cmd+/ の draw.io（MD-47 — files/ に diagram.drawio.svg を空いた名前で作る）
 * - createMdLinkFileSender: md の editor へ送る「リンクを入れる」の message（insertFileLink・insertSubpageLink）を、その md のファイルへ
 *   直接書く形に変える sender（MCP — editor の無い所で、editor に message を送って完成する正典 — attachOutNodeFileToMd・importOutPageNodeToMd・
 *   importOutCanvasNodeToMd など — を同じまま通す）。書く md の書式は editor が直列化するのと同じ（📎 = [📎 名前](相対パス)・subpage /
 *   キャンバス = [[題]](相対パス)）
 */
import * as fs from 'fs';
import * as path from 'path';
import { resolveLinkTargetUnder } from './path-safety';
import { resolveFilesDirForMd } from './flat-layout';
import { duplicateMdEntity, duplicateFileEntity, sanitizeSubpageLabel } from './paste-asset-handler';
import type { HtmlAssetOutcome } from './paste-asset-handler';
import { duplicateCanvasLinkTarget, buildCanvasSubpageLink, isCanvasLinkUrl } from './canvas-attachment';
import { buildPlaceholderDrawioSvg, buildUniqueDrawioName } from './drawioTemplate';
import { buildFileLinkMarkdown } from './notes-ops-core';

/** Duplicate の結果（画面は duplicateLinkEntityResult に載せて送る — editor が元のリンクの段落の直後に新しい行を入れる） */
export interface DuplicatedMdLink {
    /** 複製の md からの相対パス */
    newHref: string;
    /** 📎 の添付の複製の名前（kind 'file'） */
    newFileName?: string;
    /** subpage / md の複製の名前（拡張子なし — kind 'md'） */
    newStem?: string;
    /** 複製の実体の絶対パス */
    abs: string;
}

/**
 * md のリンクの Duplicate（FR-MDM-02 — 実体ごと写す。clamp は Copy Path と同じ: md = note の中 / 📎 = その md の files/ の中 / キャンバス =
 * md の note の直下 — 新しい id で写す。画像・ファイルのカードも）。kind: 'canvas' | 'file' | ほか（md・subpage）。
 * HTML（📎 の HTML・subpage の 📎 の HTML）の参照先も複製し、その結果を opts.htmlResults に積む（知らせるのは呼ぶ側）
 * @returns 無い・note の外は null（何も写さない）
 */
export function duplicateMdLinkEntity(
    mainFolderPath: string,
    mdFilePath: string,
    href: string,
    kind: string,
    opts?: { htmlResults?: HtmlAssetOutcome[] },
): DuplicatedMdLink | null {
    const mdDir = path.dirname(mdFilePath);
    // spec 20261208-1235-canvas-as-attachment（レビュー F7）: md の中のキャンバスは新しい id で写す（画像・ファイルも — md のサブページの Duplicate と
    // 同じく Cmd+C → Cmd+V と同じ実体の写し）
    if (kind === 'canvas') {
        const cd = duplicateCanvasLinkTarget(mdFilePath, href, mainFolderPath);
        return cd ? { newHref: cd.newHref, abs: cd.abs } : null;
    }
    if (kind === 'file') {
        const abs = resolveLinkTargetUnder(resolveFilesDirForMd(mdFilePath), mdFilePath, href);
        if (!abs || !fs.existsSync(abs)) { return null; }
        const newName = duplicateFileEntity(path.dirname(abs), path.basename(abs), { htmlResults: opts?.htmlResults });
        const newAbs = path.join(path.dirname(abs), newName);
        return { newHref: path.relative(mdDir, newAbs).replace(/\\/g, '/'), newFileName: newName, abs: newAbs };
    }
    const abs = resolveLinkTargetUnder(mainFolderPath, mdFilePath, href);
    if (!abs || !fs.existsSync(abs)) { return null; }
    const r = duplicateMdEntity(abs, mainFolderPath, { htmlResults: opts?.htmlResults });
    return { newHref: path.relative(mdDir, r.newMdPath).replace(/\\/g, '/'), newStem: r.newStem, abs: r.newMdPath };
}

/**
 * Cmd+/ の draw.io（MD-47）: filesDir に diagram.drawio.svg（あれば diagram-1.drawio.svg …）を中身の入ったひな形で作る（A3 横・placeholder —
 * draw.io で開いてすぐ描ける）。
 * @returns 作ったファイルの絶対パス（書けなければ throw）
 */
export function createPlaceholderDrawio(filesDir: string): string {
    if (!fs.existsSync(filesDir)) { fs.mkdirSync(filesDir, { recursive: true }); }
    const destFileName = buildUniqueDrawioName('diagram.drawio.svg', (n) => fs.existsSync(path.join(filesDir, n)));
    const destPath = path.join(filesDir, destFileName);
    fs.writeFileSync(destPath, buildPlaceholderDrawioSvg(), 'utf8');
    return destPath;
}

/** md の editor が draw.io の画像（insertImageHtml — img の alt も markdownPath）を直列化したのと同じ md */
export function drawioImageMarkdown(markdownPath: string): string {
    return `![${markdownPath}](${markdownPath})`;
}

/** 「リンクを入れる」の message（md の editor の受け口 — notes-message-handler が送る形） */
interface InsertLinkMessage {
    type?: string;
    markdownPath?: unknown;
    fileName?: unknown;
    title?: unknown;
    canvas?: unknown;
    sidePanelFilePath?: unknown;
}

/**
 * editor が「リンクを入れる」の message を直列化したのと同じ md（📎 = [📎 名前](path)・キャンバス = [[題]](x.canvas)・subpage = [[題]](x.md)）。
 * 対象の message でなければ null
 */
export function insertLinkMessageMarkdown(m: unknown): string | null {
    const msg = (m && typeof m === 'object' ? m : {}) as InsertLinkMessage;
    const href = typeof msg.markdownPath === 'string' ? msg.markdownPath : '';
    if (!href) { return null; }
    if (msg.type === 'insertFileLink') { return buildFileLinkMarkdown(String(msg.fileName ?? ''), href); }
    if (msg.type === 'insertSubpageLink') {
        if (msg.canvas || isCanvasLinkUrl(href)) { return buildCanvasSubpageLink(msg.title, href); }
        return `[[${sanitizeSubpageLabel(String(msg.title ?? ''))}]](${href})`;
    }
    return null;
}

/**
 * md の editor の無い所（MCP）で、editor へ「リンクを入れる」を送って完成する正典を通すための sender: targetMd 宛ての insertFileLink・
 * insertSubpageLink は md の書式にして write へ渡す（呼ぶ側が md のファイルへ直接書く — 入れる位置も呼ぶ側）。ほかの message
 * （ツリーの送り直し・元の md のリンクを外したエコー・updateData）は base へ（無ければ捨てる）。届いたリンクは delivered に積む
 */
export function createMdLinkFileSender(
    targetMd: string,
    write: (markdown: string) => void,
    base?: { postMessage(m: unknown): void },
): { postMessage(m: unknown): void; delivered: string[] } {
    const delivered: string[] = [];
    const target = path.resolve(targetMd);
    return {
        delivered,
        postMessage: (m: unknown) => {
            const msg = (m && typeof m === 'object' ? m : {}) as InsertLinkMessage;
            if (msg.type === 'insertFileLink' || msg.type === 'insertSubpageLink') {
                const sp = typeof msg.sidePanelFilePath === 'string' && msg.sidePanelFilePath ? path.resolve(msg.sidePanelFilePath) : target;
                const md = sp === target ? insertLinkMessageMarkdown(m) : null;
                if (md !== null) {
                    write(md);
                    delivered.push(md);
                    return;
                }
            }
            base?.postMessage(m);
        },
    };
}
