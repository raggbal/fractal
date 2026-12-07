/**
 * file-import.ts — File attachment import logic
 *
 * Copies files to fileDir preserving original filenames with collision suffix (-1, -2, etc.)
 * Returns relative paths from outDir for storage in node.filePath.
 *
 * spec 20261119-1746-html-asset-import: 場所の分かる HTML（importFiles）は参照先ごと運ぶ
 * （画像 → imageDir・ほか → fileDir・URL 書き換え・containment = html-asset-transfer）。中身だけの importFilesCore は今のまま。
 */

import * as fs from 'fs';
import * as path from 'path';
import { isHtmlFileName, htmlDestForNote, transferHtmlWithAssets, HtmlTransferResult } from './html-asset-transfer';

// ────────────────────────────────────────────
// Types
// ────────────────────────────────────────────

export interface ImportedFile {
    title: string;       // Original filename (used as node text)
    filePath: string;    // Relative path from outDir to copied file
    /** spec 20261119-1746: HTML を参照先ごと運んだ結果（HTML のときだけ。呼ぶ側が notifyHtmlAssetResults で知らせる） */
    html?: HtmlTransferResult;
}

export interface ImportFileItem {
    name: string;        // Original filename
    buffer: Buffer;      // File content as Buffer
}

/** spec 20261119-1746: importFiles の HTML の置き場と containment */
export interface ImportFilesOpts {
    /** HTML が参照する画像の置き場（既定 = fileDir の隣の images/） */
    imageDir?: string;
    /** HTML のフォルダのほかにコピーを許すフォルダ（D2。フォルダ取り込みならそのフォルダ） */
    sourceRoots?: string[];
}

// ────────────────────────────────────────────
// Public API
// ────────────────────────────────────────────

/**
 * Import files by copying them to fileDir with unique names.
 * Thin wrapper over importFilesCore for file path based input.
 *
 * spec 20261119-1746 D1/D2: HTML は transferHtmlWithAssets で参照先ごと運ぶ（本体は fileDir、画像は imageDir、
 * ほかは fileDir。HTML のフォルダ + sourceRoots の外を指す参照は運ばない）。運べなかった HTML は読めないファイルと同じく飛ばす。
 *
 * @param filePaths  Array of absolute paths to source files
 * @param fileDir    Target directory for copied files
 * @param outDir     Base directory (for calculating relative paths)
 * @param opts       HTML の画像の置き場・containment（HTML が無ければ使わない）
 * @returns Array of ImportedFile results
 */
export function importFiles(
    filePaths: string[],
    fileDir: string,
    outDir: string,
    opts?: ImportFilesOpts
): ImportedFile[] {
    // HTML が無ければ従来どおり 1 回の importFilesCore（byte 不変）
    if (!filePaths.some((p) => isHtmlFileName(path.basename(p)))) {
        return importFilesCore(readImportItems(filePaths), fileDir, outDir);
    }
    if (!fs.existsSync(fileDir)) {
        fs.mkdirSync(fileDir, { recursive: true });
    }
    const dest = htmlDestForNote(opts?.imageDir ?? path.join(path.dirname(fileDir), 'images'), fileDir);
    // 入力順を保つため 1 件ずつ（HTML 以外の 1 件は importFilesCore と同じ規則）
    const results: ImportedFile[] = [];
    for (const sourcePath of filePaths) {
        if (!isHtmlFileName(path.basename(sourcePath))) {
            results.push(...importFilesCore(readImportItems([sourcePath]), fileDir, outDir));
            continue;
        }
        if (!fs.existsSync(sourcePath)) {
            continue;
        }
        try {
            const r = transferHtmlWithAssets(sourcePath, dest, { sourceRoots: opts?.sourceRoots });
            results.push({
                title: path.basename(sourcePath),
                filePath: path.relative(outDir, r.destHtmlPath).replace(/\\/g, '/'),
                html: r,
            });
        } catch {
            // 本体を読めない・書けない HTML は読めないファイルと同じく飛ばす
            continue;
        }
    }
    return results;
}

/** パス → 中身（無い・読めないものは飛ばす） */
function readImportItems(filePaths: string[]): ImportFileItem[] {
    // Build items from file paths, skipping non-existent files
    const items: ImportFileItem[] = [];
    for (const sourcePath of filePaths) {
        if (!fs.existsSync(sourcePath)) {
            continue;
        }
        try {
            items.push({
                name: path.basename(sourcePath),
                buffer: fs.readFileSync(sourcePath)
            });
        } catch {
            // Skip on read failure
            continue;
        }
    }
    return items;
}

/**
 * Import files from buffer arrays (D&D support).
 * Core implementation shared by both path-based and buffer-based imports.
 *
 * @param items    Array of {name, buffer} items
 * @param fileDir  Target directory for copied files
 * @param outDir   Base directory (for calculating relative paths)
 * @returns Array of ImportedFile results
 * @throws Error if filename contains path traversal attempt
 */
export function importFilesCore(
    items: ImportFileItem[],
    fileDir: string,
    outDir: string
): ImportedFile[] {
    const results: ImportedFile[] = [];

    // Ensure fileDir exists
    if (!fs.existsSync(fileDir)) {
        fs.mkdirSync(fileDir, { recursive: true });
    }

    for (const item of items) {
        // Path traversal prevention: basename must equal original name
        const safeName = path.basename(item.name);
        if (safeName !== item.name || item.name.includes('..')) {
            throw new Error(`Invalid file name: ${item.name}`);
        }

        // 同じ名前（壊れた symlink も）は空いた名前にして 'wx' で書く（symlink の先・前からあるファイルに書かない —
        // L-20261124-same-name-copy-overwrites-dest。canvas の writeNewAssetFile と同じ書き方）
        const uniqueName = writeUniqueFile(fileDir, safeName, item.buffer);
        const destPath = path.join(fileDir, uniqueName);

        // Calculate relative path from outDir
        const relativePath = path.relative(outDir, destPath).replace(/\\/g, '/');

        results.push({
            title: safeName,
            filePath: relativePath
        });
    }

    return results;
}

// ────────────────────────────────────────────
// Internal helpers
// ────────────────────────────────────────────

/**
 * Write buffer under a unique filename preserving the original name with collision suffix.
 * Examples: report.pdf, report-1.pdf, report-2.pdf
 * A name is taken when anything is there (lstat — a broken symlink too); the write uses 'wx',
 * so it never follows a symlink or overwrites a file created in between (EEXIST → next name).
 *
 * @param targetDir  Directory to write into
 * @param originalName  Original filename
 * @param buffer  File content
 * @returns The filename written
 */
function writeUniqueFile(targetDir: string, originalName: string, buffer: Buffer): string {
    const ext = path.extname(originalName);
    const baseName = path.basename(originalName, ext);

    for (let suffix = 0; suffix < MAX_UNIQUE_NAME_TRIES; suffix++) {
        const candidate = suffix === 0 ? originalName : `${baseName}-${suffix}${ext}`;
        const dest = path.join(targetDir, candidate);
        // 使われている名前か（lstat — 壊れた symlink も使われている。existsSync は先をたどるので「無い」と見てしまう）
        try { fs.lstatSync(dest); continue; } catch { /* 空いている */ }
        try {
            fs.writeFileSync(dest, buffer, { flag: 'wx' });
        } catch (e) {
            // 同時に同じ名前を取られた → 次の名前
            if ((e as NodeJS.ErrnoException).code === 'EEXIST') { continue; }
            throw e;
        }
        return candidate;
    }
    throw new Error(`No free file name for ${originalName}`);
}

/** 空いた名前を探す回数の上限（同じ名前がこれだけあれば諦める） */
const MAX_UNIQUE_NAME_TRIES = 100000;
