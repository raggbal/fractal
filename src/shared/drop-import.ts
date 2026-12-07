/**
 * drop-import.ts — D&D file import processing
 *
 * Processes dropped files by kind (md/image/file), delegating to
 * importMdFilesCore and importFilesCore for shared logic.
 * Images are processed inline (base64 decode + fs.writeFileSync).
 *
 * v12 拡張: processDropVscodeUrisImport() for VSCode Explorer D&D
 * (application/vnd.code.uri-list type) — uses importFiles/importMdFiles
 * directly with file paths for full relative image resolution support.
 *
 * spec 20261119-1746-html-asset-import: 場所の分かる D&D（Explorer）は HTML を参照先ごと・md を画像 / 📎 / subpage ごと
 * 運ぶ（containment = そのファイルのフォルダ）。中身だけの D&D（Finder）はローカル参照の件数を結果に載せる（D4 の案内）。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as url from 'url';
import { importFiles, importFilesCore } from './file-import';
import { importMdFiles, importMdFilesCore } from './markdown-import';
import { FOLDER_IMPORT_MAX_FILES, FOLDER_IMPORT_MAX_DEPTH } from './folder-import';
import { isHtmlFileName, countLocalRefsInContent, HtmlTransferResult } from './html-asset-transfer';

// ────────────────────────────────────────────
// Types
// ────────────────────────────────────────────

export type DropImportItem =
    | { kind: 'md'; name: string; content: string }
    | { kind: 'image'; name: string; dataUrl: string }
    | { kind: 'file'; name: string; bytes: Uint8Array };

/**
 * spec 20261207-0013-outliner-image-drop: アウトライナーのノードに画像を D&D したときの付き方（webview が落とした位置で決めて送る）。
 * - 'attach'（ノードの上 = 中央 — D1）: 画像は今までどおり images/ に保存して kind 'image' で返す。webview がそのノードの images に足す
 * - 'file'（ノードの上下 = あいだ — D2）: 画像も 📎 と同じく files/ に元の名前（あれば空いた名前）で保存して kind 'file' で返す。
 *   webview が兄弟の 📎 ノード（text = ファイル名・filePath = files/…）を 1 枚ごとに作る
 * 無い（mindmap・root の末尾・ほかの経路）ときは今までどおり。画像以外（md・ファイル）はどちらでも今までどおり。
 */
export type DropImageMode = 'attach' | 'file';

export interface DropImportOpts {
    imageMode?: DropImageMode;
}

/** webview から届いた値を clamp する（知らない値は undefined = 今までどおり） */
export function normalizeDropImageMode(v: unknown): DropImageMode | undefined {
    return v === 'attach' || v === 'file' ? v : undefined;
}

/** FileReader.readAsDataURL の中身 → bytes（files/ に元のまま書く用。MIME は見ない）。data: でなければ null */
function bytesOfDataUrl(dataUrl: string): Buffer | null {
    if (typeof dataUrl !== 'string' || !/^data:/i.test(dataUrl)) { return null; }
    const comma = dataUrl.indexOf(',');
    if (comma < 0) { return null; }
    const body = dataUrl.slice(comma + 1);
    if (/;base64$/i.test(dataUrl.slice(0, comma))) { return Buffer.from(body, 'base64'); }
    try { return Buffer.from(decodeURIComponent(body), 'utf8'); } catch { return Buffer.from(body, 'utf8'); }
}

/**
 * spec 20261119-1746: HTML を参照先ごと運んだ結果のうち、知らせる分（name = 取り込んだ HTML の名前）。
 * provider は notifyHtmlAssetResults([{ name, result: html }]) に渡す（createDropImportHandler の onHtmlAssets）。
 */
export interface DropHtmlOutcome {
    name: string;
    outside: string[];
    failed: string[];
    truncated: boolean;
}

export type DropImportResult =
    // unresolvedRefs（spec 20261119-1746 D4）: 中身だけ届いた md が参照するローカルの画像・📎・subpage の数（運べなかった分）
    // attachedHtml: 場所の分かる md の 📎 の HTML を参照先ごと運んだ結果（C2）と、md 自身が外を指して運ばなかった参照
    //   （name = md のファイル名。D2 / D3 の件数の通知 — mdOutsideOutcome）
    | { kind: 'md'; ok: true; title: string; pageId: string; unresolvedRefs?: number; unresolvedName?: string; attachedHtml?: DropHtmlOutcome[] }
    | { kind: 'image'; ok: true; imagePath: string; displayUri: string }
    // html: 場所の分かる HTML を参照先ごと運んだ結果 / unresolvedRefs: 中身だけ届いた HTML・md のローカル参照の数
    | { kind: 'file'; ok: true; title: string; filePath: string; html?: DropHtmlOutcome; unresolvedRefs?: number }
    | { kind: 'md' | 'image' | 'file'; ok: false; name: string; error: string };

export interface DropImportContext {
    fileDir: string;    // Target directory for file attachments
    pageDir: string;    // Target directory for page files
    imageDir: string;   // Target directory for images
    outDir: string;     // Base directory for relative paths
    getDisplayUri?: (filePath: string) => string;  // Optional: convert file path to webview URI
}

/**
 * Explorer uri-list D&D の URI → extension host ローカル fs パス変換の正典（FR-RMT-01, sprint 20260820-034017）。
 * - `file:` → url.fileURLToPath（従来経路と同一関数 — byte 不変）
 * - `vscode-remote:` → URI の path 成分を percent-decode（authority は無視 — 前提: extension host と
 *   Explorer 対象は同一マシン = vscode server / Remote-SSH の標準構成）。Windows ドライブレターの
 *   先頭スラッシュ（`/C:/...`）は剥がす（editor.js の既存 Windows ガードと同規則）。
 * - その他 scheme / parse 失敗 → null（呼び出し側が面別の拒否形 — tree = silent skip /
 *   outliner = 明示の失敗通知 — を維持する）。
 */
export function droppedUriToFsPath(uri: string): string | null {
    try {
        const parsed = new URL(uri);
        if (parsed.protocol === 'file:') {
            return url.fileURLToPath(uri);
        }
        if (parsed.protocol === 'vscode-remote:') {
            // encoded path separator（%2F/%5C）は拒否 — file: 側の url.fileURLToPath が
            // 「File URL path must not include encoded / characters」で throw するのと対称（SEC-1）。
            if (/%2F|%5C/i.test(parsed.pathname)) { return null; }
            let p = decodeURIComponent(parsed.pathname);
            if (/^\/[A-Za-z]:[\\/]/.test(p)) { p = p.substring(1); } // Windows drive letter
            return p;
        }
        return null;
    } catch {
        return null;
    }
}

/** Image file extensions for classification */
const IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp'];

// ────────────────────────────────────────────
// Classification
// ────────────────────────────────────────────

/**
 * Classify a dropped file by extension.
 * Returns 'md' for .md files, 'image' for image files, 'file' for everything else.
 */
export function classifyDroppedFile(file: { name: string }): 'md' | 'image' | 'file' {
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    if (ext === 'md') return 'md';
    if (IMAGE_EXTS.includes(ext)) return 'image';
    return 'file';
}

// ────────────────────────────────────────────
// Shared image-save helper (used by both Finder and Explorer paths)
// ────────────────────────────────────────────

/**
 * Save an image buffer to imageDir with a unique filename, returning
 * the relative path (from outDir) and optional display URI.
 */
export function saveImageBuffer(
    buffer: Buffer,
    extHint: string,  // e.g. 'png' (without dot). 'jpeg' is normalized to 'jpg'.
    ctx: { imageDir: string; outDir: string; getDisplayUri?: (p: string) => string }
): { imagePath: string; displayUri: string } {
    const ext = (extHint || 'png').replace('jpeg', 'jpg');
    if (!fs.existsSync(ctx.imageDir)) {
        fs.mkdirSync(ctx.imageDir, { recursive: true });
    }
    // 同じ名前のファイル（壊れた symlink も — lstat）があれば別の名前にする。書くのは 'wx'（symlink の先・間に作られたファイルに
    // 書かない — EEXIST なら次の名前。L-20261124-same-name-copy-overwrites-dest）
    let destPath = '';
    for (;;) {
        destPath = path.join(ctx.imageDir, `image_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.${ext}`);
        try { fs.lstatSync(destPath); continue; } catch { /* 空いている */ }
        try {
            fs.writeFileSync(destPath, buffer, { flag: 'wx' });
            break;
        } catch (e) {
            if ((e as NodeJS.ErrnoException).code === 'EEXIST') { continue; }
            throw e;
        }
    }
    const imagePath = path.relative(ctx.outDir, destPath).replace(/\\/g, '/');
    const displayUri = ctx.getDisplayUri ? ctx.getDisplayUri(destPath) : destPath;
    return { imagePath, displayUri };
}

/**
 * Parse a data URL (e.g. "data:image/png;base64,..." or "data:image/svg+xml,<...>") and save to imageDir.
 * Throws on invalid format. Supports png/jpeg/gif/webp/avif/apng/svg+xml.
 */
export function saveImageFromDataUrl(
    dataUrl: string,
    ctx: { imageDir: string; outDir: string; getDisplayUri?: (p: string) => string }
): { imagePath: string; displayUri: string } {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { parseDataUrl } = require('./data-url-image-extractor');
    const parsed = parseDataUrl(dataUrl);
    if (!parsed) {
        throw new Error('Invalid dataUrl format');
    }
    return saveImageBuffer(parsed.buffer, parsed.ext, ctx);
}

// ────────────────────────────────────────────
// spec 20261119-1746-html-asset-import: 参照先の結果・件数（provider の通知用）
// ────────────────────────────────────────────

/** md として参照を数える名前か（Finder の file 項目の .markdown も数える — countLocalRefsInContent と同じ判定） */
function isMdLikeName(name: string): boolean {
    return /\.(md|markdown)$/i.test(String(name || ''));
}

/**
 * D4: 中身だけ届いた HTML・md のローカル参照の数（HTML・md 以外は undefined = 結果に載せない）。
 * 場所が分からないので運べない — provider が notifyDropWithoutPath で 1 回知らせる。
 */
function unresolvedRefsOf(name: string, content: Buffer | string): number | undefined {
    if (!isHtmlFileName(name) && !isMdLikeName(name)) { return undefined; }
    try { return countLocalRefsInContent(name, content); } catch { return 0; }
}

/** HTML を運んだ結果 → 結果に載せる分（D2 外・失敗・D7 上限） */
function toDropHtmlOutcome(name: string, r: HtmlTransferResult): DropHtmlOutcome {
    return { name, outside: r.outside, failed: r.failed, truncated: r.truncated };
}

/**
 * 結果のうち、HTML を参照先ごと運んだもの（HTML 本体と md の 📎 の HTML）と、md が外を指して運ばなかった参照
 * （md の attachedHtml に md の名前で入る — spec 20261119-1746 D3）。notifyHtmlAssetResults の入力形
 */
export function dropHtmlOutcomesOf(results: DropImportResult[]): Array<{ name: string; result: DropHtmlOutcome }> {
    const out: Array<{ name: string; result: DropHtmlOutcome }> = [];
    for (const r of results || []) {
        if (r && r.ok && r.kind === 'file' && r.html) { out.push({ name: r.html.name, result: r.html }); }
        if (r && r.ok && r.kind === 'md' && r.attachedHtml) {
            for (const h of r.attachedHtml) { out.push({ name: h.name, result: h }); }
        }
    }
    return out;
}

/** 結果のうち、中身だけ届いてローカル参照を運べなかったもの（notifyDropWithoutPath の入力形。0 件は入れない） */
export function dropUnresolvedRefsOf(results: DropImportResult[]): Array<{ name: string; count: number }> {
    const out: Array<{ name: string; count: number }> = [];
    for (const r of results || []) {
        if (r && r.ok && (r.kind === 'md' || r.kind === 'file') && (r.unresolvedRefs || 0) > 0) {
            out.push({ name: (r.kind === 'md' && r.unresolvedName) || r.title, count: r.unresolvedRefs as number });
        }
    }
    return out;
}

// ────────────────────────────────────────────
// Main processing function
// ────────────────────────────────────────────

/**
 * Process dropped files import.
 * Groups items by kind, processes each group, and returns results in original order.
 *
 * spec 20261119-1746 D4: 中身だけ届く（元の場所が分からない）ので参照先は運べない。本体だけ入れ、
 * HTML・md の結果に unresolvedRefs（ローカル参照の数）を載せる。ほかは今のまま。
 * spec 20261207-0013 D2: opts.imageMode === 'file'（ノードの上下）なら画像もファイルの組に入れる（files/・元の名前・kind 'file'）。
 *
 * @param items Array of drop import items with kind, name, and content/dataUrl/bytes
 * @param ctx   Context with directories for file placement
 * @param opts  imageMode（DropImageMode）
 * @returns Array of results maintaining original order
 */
export async function processDropFilesImport(
    items: DropImportItem[],
    ctx: DropImportContext,
    opts?: DropImportOpts
): Promise<DropImportResult[]> {
    // Group items by kind while preserving original indices
    interface IndexedItem { item: DropImportItem; idx: number }
    const groups: { md: IndexedItem[]; image: IndexedItem[]; file: IndexedItem[] } = {
        md: [],
        image: [],
        file: []
    };

    // Initialize results array
    const results: DropImportResult[] = new Array(items.length);

    items.forEach((item, idx) => {
        if (item.kind === 'image' && opts?.imageMode === 'file') {
            const bytes = bytesOfDataUrl(item.dataUrl);
            if (!bytes) {
                results[idx] = { kind: 'image', ok: false, name: item.name, error: 'Invalid dataUrl format' };
                return;
            }
            groups.file.push({ item: { kind: 'file', name: item.name, bytes }, idx });
            return;
        }
        groups[item.kind].push({ item, idx });
    });

    // Process md group
    if (groups.md.length > 0) {
        try {
            const mdItems = groups.md.map(g => ({
                name: (g.item as { kind: 'md'; name: string; content: string }).name,
                content: (g.item as { kind: 'md'; name: string; content: string }).content,
                sourceDir: ''  // D&D has no sourceDir, skip relative image resolution
            }));
            const mdResults = importMdFilesCore(mdItems, ctx.pageDir, ctx.imageDir, { skipRelativeImages: true });
            mdResults.forEach((mr, i) => {
                results[groups.md[i].idx] = {
                    kind: 'md',
                    ok: true,
                    title: mr.title,
                    pageId: mr.pageId,
                    unresolvedRefs: unresolvedRefsOf(mdItems[i].name, mdItems[i].content),
                    unresolvedName: mdItems[i].name // 案内にはファイル名を出す（title は H1）
                };
            });
        } catch (err) {
            groups.md.forEach(g => {
                results[g.idx] = {
                    kind: 'md',
                    ok: false,
                    name: g.item.name,
                    error: String(err)
                };
            });
        }
    }

    // Process image group (per-item try/catch for partial success)
    for (const g of groups.image) {
        try {
            const imageItem = g.item as { kind: 'image'; name: string; dataUrl: string };
            const { imagePath, displayUri } = saveImageFromDataUrl(imageItem.dataUrl, ctx);
            results[g.idx] = { kind: 'image', ok: true, imagePath, displayUri };
        } catch (err) {
            results[g.idx] = { kind: 'image', ok: false, name: g.item.name, error: String(err) };
        }
    }

    // Process file group
    if (groups.file.length > 0) {
        try {
            const fileItems = groups.file.map(g => {
                const fileItem = g.item as { kind: 'file'; name: string; bytes: Uint8Array };
                return {
                    name: fileItem.name,
                    buffer: Buffer.from(fileItem.bytes)
                };
            });
            const fileResults = importFilesCore(fileItems, ctx.fileDir, ctx.outDir);
            fileResults.forEach((fr, i) => {
                const refs = unresolvedRefsOf(fileItems[i].name, fileItems[i].buffer);
                results[groups.file[i].idx] = {
                    kind: 'file',
                    ok: true,
                    title: fr.title,
                    filePath: fr.filePath,
                    // HTML・md 以外は今のまま（キーを足さない）
                    ...(refs === undefined ? {} : { unresolvedRefs: refs })
                };
            });
        } catch (err) {
            groups.file.forEach(g => {
                results[g.idx] = {
                    kind: 'file',
                    ok: false,
                    name: g.item.name,
                    error: String(err)
                };
            });
        }
    }

    return results;
}

// ────────────────────────────────────────────
// VSCode Explorer D&D (application/vnd.code.uri-list)
// ────────────────────────────────────────────

/**
 * Process dropped VSCode URIs (from VSCode Explorer).
 * Unlike processDropFilesImport, this uses existing importFiles/importMdFiles
 * directly with file paths, enabling full relative image resolution for .md files.
 *
 * Key differences from Finder path:
 * - No 50MB limit (no webview memory involved)
 * - .md files get full relative image resolution (sourceDir from fsPath)
 *  - Non-local schemes (not file:/vscode-remote:) are rejected with error (FR-RMT-01)
 * - spec 20261119-1746 D3: .md は画像・📎・subpage を正典 copyMdPasteAssets で運ぶ（containment = md のフォルダ）
 * - spec 20261119-1746 A3: HTML は参照先ごと（画像 → ctx.imageDir・ほか → ctx.fileDir。containment = HTML のフォルダ）。
 *   結果の html に運べなかった分（外・失敗・上限）を載せる（provider が 1 回知らせる）
 * - spec 20261207-0013 D2: opts.imageMode === 'file'（ノードの上下）なら画像もファイルの組（importFiles → files/・元の名前）
 *
 * @param uris Array of file:// / vscode-remote:// URIs from dataTransfer.getData(...)
 * @param ctx    Context with directories for file placement
 * @param opts   imageMode（DropImageMode）
 * @returns Array of results maintaining original order
 */
export async function processDropVscodeUrisImport(
    uris: string[],
    ctx: DropImportContext,
    opts?: DropImportOpts
): Promise<DropImportResult[]> {
    // Parse URIs and classify by kind, preserving original indices
    interface ParsedUri {
        uri: string;
        fsPath: string;
        kind: 'md' | 'image' | 'file';
        idx: number;
    }

    const parsed: ParsedUri[] = [];
    const results: DropImportResult[] = new Array(uris.length);

    for (let i = 0; i < uris.length; i++) {
        const uri = uris[i];
        try {
            // URI → fs パス変換は正典 droppedUriToFsPath（file: / vscode-remote: 受理 — FR-RMT-01）。
            // null = その他 scheme → 従来と同じ明示の失敗通知（文言維持）
            const fsPath = droppedUriToFsPath(uri);
            if (fsPath === null) {
                let scheme = '';
                try { scheme = new URL(uri).protocol; } catch { scheme = '(unparsable)'; }
                results[i] = {
                    kind: 'file',
                    ok: false,
                    name: uri,
                    error: `Unsupported URI scheme: ${scheme} (only file:// / vscode-remote:// are supported)`
                };
                continue;
            }
            const name = path.basename(fsPath);
            const ext = path.extname(name).toLowerCase().slice(1);

            // Classify by extension
            let kind: 'md' | 'image' | 'file';
            if (ext === 'md') {
                kind = 'md';
            } else if (IMAGE_EXTS.includes(ext)) {
                kind = 'image';
            } else {
                kind = 'file';
            }

            parsed.push({ uri, fsPath, kind, idx: i });
        } catch (err) {
            results[i] = {
                kind: 'file',
                ok: false,
                name: uri,
                error: `Failed to parse URI: ${String(err)}`
            };
        }
    }

    // Group by kind
    const mdPaths: { fsPath: string; idx: number }[] = [];
    const imagePaths: { fsPath: string; name: string; idx: number }[] = [];
    const filePaths: { fsPath: string; idx: number }[] = [];
    const htmlPaths: { fsPath: string; idx: number }[] = [];   // spec 20261119-1746 A3

    for (const p of parsed) {
        if (p.kind === 'md') {
            mdPaths.push({ fsPath: p.fsPath, idx: p.idx });
        } else if (p.kind === 'image' && opts?.imageMode !== 'file') {
            imagePaths.push({ fsPath: p.fsPath, name: path.basename(p.fsPath), idx: p.idx });
        } else if (isHtmlFileName(path.basename(p.fsPath))) {
            htmlPaths.push({ fsPath: p.fsPath, idx: p.idx });
        } else {
            filePaths.push({ fsPath: p.fsPath, idx: p.idx });
        }
    }

    // Process .md files using existing importMdFiles (with full relative image resolution)
    // spec 20261119-1746 D3: fileDir を渡して正典（画像・📎・subpage + リンク書き換え・containment = md のフォルダ）へ。
    // 1 件ずつ（📎 の HTML を運んだ結果と md の外の参照の件数をその md の結果に載せる・読めない md で結果の並びがずれない）
    for (const p of mdPaths) {
        try {
            const htmlResults: Array<{ name: string; result: HtmlTransferResult }> = [];
            const [mr] = importMdFiles([p.fsPath], ctx.pageDir, ctx.imageDir, { fileDir: ctx.fileDir, htmlResults });
            if (!mr) {
                throw new Error(`File not found or unreadable: ${p.fsPath}`);
            }
            results[p.idx] = {
                kind: 'md',
                ok: true,
                title: mr.title,
                pageId: mr.pageId,
                ...(htmlResults.length > 0 ? { attachedHtml: htmlResults.map((h) => toDropHtmlOutcome(h.name, h.result)) } : {})
            };
        } catch (err) {
            results[p.idx] = {
                kind: 'md',
                ok: false,
                name: path.basename(p.fsPath),
                error: String(err)
            };
        }
    }

    // Process image files (read from disk, save to imageDir)
    for (const img of imagePaths) {
        try {
            if (!fs.existsSync(img.fsPath)) {
                throw new Error(`File not found: ${img.fsPath}`);
            }
            const buffer = fs.readFileSync(img.fsPath);
            const extHint = path.extname(img.name).toLowerCase().slice(1);
            const { imagePath, displayUri } = saveImageBuffer(buffer, extHint, ctx);
            results[img.idx] = { kind: 'image', ok: true, imagePath, displayUri };
        } catch (err) {
            results[img.idx] = { kind: 'image', ok: false, name: img.name, error: String(err) };
        }
    }

    // Process other files using existing importFiles
    if (filePaths.length > 0) {
        try {
            const paths = filePaths.map(p => p.fsPath);
            const fileResults = importFiles(paths, ctx.fileDir, ctx.outDir);

            fileResults.forEach((fr, i) => {
                results[filePaths[i].idx] = {
                    kind: 'file',
                    ok: true,
                    title: fr.title,
                    filePath: fr.filePath
                };
            });
        } catch (err) {
            filePaths.forEach(p => {
                results[p.idx] = {
                    kind: 'file',
                    ok: false,
                    name: path.basename(p.fsPath),
                    error: String(err)
                };
            });
        }
    }

    // spec 20261119-1746 A3: HTML は 1 件ずつ参照先ごと（本体 → fileDir・画像 → imageDir・ほか → fileDir）。
    // containment は HTML のフォルダだけ（D2。外を指す参照は運ばず URL も元のまま = html.outside）
    for (const h of htmlPaths) {
        try {
            const [fr] = importFiles([h.fsPath], ctx.fileDir, ctx.outDir, { imageDir: ctx.imageDir });
            if (!fr) {
                throw new Error(`File not found or unreadable: ${h.fsPath}`);
            }
            results[h.idx] = {
                kind: 'file',
                ok: true,
                title: fr.title,
                filePath: fr.filePath,
                ...(fr.html ? { html: toDropHtmlOutcome(fr.title, fr.html) } : {})
            };
        } catch (err) {
            results[h.idx] = { kind: 'file', ok: false, name: path.basename(h.fsPath), error: String(err) };
        }
    }

    return results;
}

// ────────────────────────────────────────────
// Handler factory (reduces duplication in outlinerProvider / notesEditorProvider)
// ────────────────────────────────────────────

export interface DropImportHandlerDeps {
    resolveDirs: () => Omit<DropImportContext, 'getDisplayUri'>;
    postMessage: (msg: Record<string, unknown>) => void;
    getDisplayUri?: (filePath: string) => string;
    onFailed?: (names: string[]) => void;
    /**
     * spec 20261119-1746 D2 / D7: HTML を参照先ごと運んだ結果（1 回の drop ぶんをまとめて 1 回だけ呼ぶ。HTML が無ければ呼ばない）。
     * provider は notifyHtmlAssetResults（html-asset-notify）を渡す。
     */
    onHtmlAssets?: (items: Array<{ name: string; result: DropHtmlOutcome }>) => void;
    /**
     * spec 20261119-1746 D4: 中身だけ届いた HTML・md のローカル参照（1 件以上あるものだけ・1 回の drop で 1 回）。
     * provider は notifyDropWithoutPath（html-asset-notify）を渡す。
     */
    onDropWithoutPath?: (items: Array<{ name: string; count: number }>) => void;
}

/**
 * Create a drop-import handler that resolves directories, invokes the processor,
 * reports failures, and posts `dropFilesResult` back to the webview.
 *
 * Removes duplication across outlinerProvider.ts (standalone) and
 * notesEditorProvider.ts (Notes mode), and across Finder vs Explorer paths.
 *
 * spec 20261207-0013: imageDrop（webview が落とした位置で決めた DropImageMode）を processor に渡し、
 * dropFilesResult にも載せて返す（webview は 'attach' のときだけ画像をそのノードの images に足す）。
 */
export function createDropImportHandler<P>(
    processor: (payload: P, ctx: DropImportContext, opts?: DropImportOpts) => Promise<DropImportResult[]>,
    deps: DropImportHandlerDeps
): (payload: P, targetNodeId: string | null, position: string, imageDrop?: unknown) => Promise<void> {
    return async (payload, targetNodeId, position, imageDrop) => {
        const ctx: DropImportContext = {
            ...deps.resolveDirs(),
            getDisplayUri: deps.getDisplayUri
        };
        const imageMode = normalizeDropImageMode(imageDrop);
        const results = await processor(payload, ctx, imageMode ? { imageMode } : undefined);
        const failed = results.filter(r => !r.ok) as Array<Extract<DropImportResult, { ok: false }>>;
        if (failed.length > 0 && deps.onFailed) {
            deps.onFailed(failed.map(f => f.name));
        }
        // spec 20261119-1746: 1 回の drop ぶんを集めてから 1 回だけ知らせる
        const html = dropHtmlOutcomesOf(results);
        if (html.length > 0 && deps.onHtmlAssets) {
            deps.onHtmlAssets(html);
        }
        const noPath = dropUnresolvedRefsOf(results);
        if (noPath.length > 0 && deps.onDropWithoutPath) {
            deps.onDropWithoutPath(noPath);
        }
        // webview には運んだ結果（元の絶対パスの並び）を渡さない — 使わないうえ、パスを画面に出さない
        const forWebview = results.map((r) => {
            if (!r || !r.ok) { return r; }
            // eslint-disable-next-line @typescript-eslint/no-unused-vars
            const { html: _h, attachedHtml: _a, ...rest } = r as DropImportResult & { html?: unknown; attachedHtml?: unknown };
            return rest as DropImportResult;
        });
        deps.postMessage({ type: 'dropFilesResult', results: forWebview, targetNodeId, position, ...(imageMode ? { imageDrop: imageMode } : {}) });
    };
}

// ────────────────────────────────────────────
// 2026-09-05（ユーザー依頼）: フォルダの D&D → Import folder 経路（FR-DFI-01）
// ────────────────────────────────────────────

/**
 * Explorer（uri-list）drop の URI を **ディレクトリ / それ以外**に分ける。
 * ディレクトリは Import folder と同じ経路（`runSendToOutliner` = closure 抑止・件数ゲート・随伴転送）へ、
 * それ以外は従来の `processDropVscodeUrisImport` へ渡す。解決できない URI は others に残す（従来どおりエラー報告）。
 */
export function partitionDroppedUris(uris: string[]): { dirs: string[]; others: string[] } {
    const dirs: string[] = [];
    const others: string[] = [];
    for (const u of uris) {
        const p = droppedUriToFsPath(u);
        if (p) {
            try { if (fs.statSync(p).isDirectory()) { dirs.push(p); continue; } } catch { /* fall through */ }
        }
        others.push(u);
    }
    return { dirs, others };
}

/** Finder からフォルダを drop したとき webview が FileSystem API で読み取った 1 ファイル（フォルダ相対） */
export interface DroppedFolderFile {
    relPath: string;                    // フォルダ root 相対（'/' 区切り。`..` / 絶対は拒否）
    kind: 'md' | 'image' | 'file';
    content?: string;                   // md（text）
    dataUrl?: string;                   // image（data:...;base64,）
    bytesBase64?: string;               // file（base64）
}
export interface DroppedFolderPayload { name: string; files: DroppedFolderFile[] }

/**
 * Finder フォルダ drop の中身を一時ディレクトリに実体化し、Import folder と同じ経路に渡せる root を返す。
 * webview からは実パスが取れない（sandbox）ため、中身を運んで host 側で「フォルダ」に戻す。呼び出し側は
 * 取り込み後に `tmpBase` を削除する（取り込みはコピーなので tmp は捨ててよい）。
 * 不正な relPath（`..` / 絶対）は捨てる（NFR: webview 由来の値は必ず clamp）。
 */
export function materializeDroppedFolder(payload: DroppedFolderPayload): { tmpBase: string; root: string; written: number } | null {
    if (!payload || !Array.isArray(payload.files)) { return null; }
    const safeName = String(payload.name || 'folder').replace(/[/\\:*?"<>|\x00-\x1f]/g, '_').replace(/^\.+$/, '_') || 'folder';
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'fractal-drop-'));
    const root = path.join(tmpBase, safeName);
    fs.mkdirSync(root, { recursive: true });
    let written = 0;
    for (const f of payload.files) {
        if (!f || typeof f.relPath !== 'string') { continue; }
        const segs = f.relPath.split(/[\\/]+/).filter((x) => x.length > 0);
        if (segs.length === 0 || segs.some((x) => x === '..' || x === '.')) { continue; }
        if (path.isAbsolute(f.relPath)) { continue; }
        const abs = path.join(root, ...segs);
        const rel = path.relative(root, abs);
        if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) { continue; }
        try {
            fs.mkdirSync(path.dirname(abs), { recursive: true });
            if (f.kind === 'md' && typeof f.content === 'string') {
                fs.writeFileSync(abs, f.content, 'utf8');
            } else if (f.kind === 'image' && typeof f.dataUrl === 'string') {
                const comma = f.dataUrl.indexOf(',');
                fs.writeFileSync(abs, Buffer.from(comma >= 0 ? f.dataUrl.slice(comma + 1) : f.dataUrl, 'base64'));
            } else if (typeof f.bytesBase64 === 'string') {
                fs.writeFileSync(abs, Buffer.from(f.bytesBase64, 'base64'));
            } else {
                continue;
            }
            written++;
        } catch (e) {
            console.warn('[Outliner] dropped folder: file skipped:', f.relPath, e);
        }
    }
    return { tmpBase, root, written };
}

/**
 * 2026-09-05（FR-DFI-02）: drop された fs パス群のうちディレクトリを**再帰展開**してファイルの絶対パス列にする
 *（順序 = 入力順・ディレクトリ内は名前順）。md 面へのフォルダ drop（Explorer 経由）で、webview は dir を列挙できないため
 * host がここで展開し、webview は従来の 1 ファイル経路（readAndInsert*）を順に呼ぶ。dotfile は除外。
 *
 * 2026-09-05 裁定 R37（reviewer iteration 8 / SEC-10）: **上限に当たったことを呼び出し側に返す**。
 * 旧実装は `limit` に達すると黙って打ち切り、2001 件目以降が本文に入らないまま「成功したように見える」
 * partial silent data loss だった。加えて `maxDepth` を持たなかったため、**祖先を指す symlink**（statSync は
 * symlink を追う）を含むフォルダで無限再帰 → スタックオーバーフローになり得た。
 * `out.truncated` / `out.tooDeep` に理由を立て、呼び出し側（provider / message handler）が通知 1 回を出す。
 * 定数は Import folder と共有（`FOLDER_IMPORT_MAX_FILES` / `FOLDER_IMPORT_MAX_DEPTH` — 第 3 の上限実装を書かない）。
 */
export function expandDroppedPathsToFiles(
    paths: string[],
    limit = FOLDER_IMPORT_MAX_FILES,
    maxDepth = FOLDER_IMPORT_MAX_DEPTH,
    out_?: { truncated?: boolean; tooDeep?: boolean }
): string[] {
    const out: string[] = [];
    const walk = (p: string, depth: number): void => {
        if (out.length >= limit) { if (out_) { out_.truncated = true; } return; }
        if (depth > maxDepth) { if (out_) { out_.tooDeep = true; } return; }
        let st: fs.Stats;
        try { st = fs.statSync(p); } catch { return; }
        if (st.isFile()) { out.push(p); return; }
        if (!st.isDirectory()) { return; }
        let names: string[] = [];
        try { names = fs.readdirSync(p).filter((n) => !n.startsWith('.')).sort(); } catch { return; }
        for (const n of names) {
            walk(path.join(p, n), depth + 1);
            if (out.length >= limit) { if (out_) { out_.truncated = true; } return; }
        }
    };
    for (const p of paths || []) { walk(p, 0); }
    return out;
}
