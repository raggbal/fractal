/**
 * workspace.findFiles(include, exclude?, maxResults?, token?) without a workspace (spec 20261217-1248-desktop-standalone-files) — the desktop app has no
 * workspace folder, so only a RelativePattern / absolute glob (a base folder) finds anything; a workspace-relative
 * string glob gives [] like before. The md editor's link search (editorProvider 'searchFiles') is the caller: it asks
 * for '**' + '/*.md' under the md's folder, which may be a big one (~/Downloads, ~), so the walk is bounded: hidden folders
 * are skipped (VS Code's files.exclude has .git), at most MAX_ENTRIES directory entries and MAX_DEPTH levels are read,
 * and it stops at maxResults or when the token is cancelled.
 */
import * as fs from 'fs';
import * as path from 'path';
import { globToRegExp, resolveWatchPattern } from './file-watcher';
import { Uri } from './uri';

const MAX_ENTRIES = 20000;
const MAX_DEPTH = 12;

export async function findFiles(include: unknown, exclude?: unknown, maxResults?: number, token?: { isCancellationRequested?: boolean }): Promise<Uri[]> {
    const pattern = resolveWatchPattern(include);
    if (!pattern) {
        return [];
    }
    const excludeGlob = typeof exclude === 'string' && exclude ? globToRegExp(exclude.replace(/\\/g, '/')) : undefined;
    const limit = typeof maxResults === 'number' && maxResults > 0 ? maxResults : Number.POSITIVE_INFINITY;
    const out: Uri[] = [];
    let entries = 0;
    const walk = async (dir: string, rel: string, depth: number): Promise<void> => {
        if (out.length >= limit || entries >= MAX_ENTRIES || depth > MAX_DEPTH || token?.isCancellationRequested) {
            return;
        }
        let list: fs.Dirent[];
        try {
            list = await fs.promises.readdir(dir, { withFileTypes: true });
        } catch {
            return;
        }
        for (const d of list) {
            if (out.length >= limit || entries++ >= MAX_ENTRIES) {
                return;
            }
            const childRel = rel ? `${rel}/${d.name}` : d.name;
            if (excludeGlob && (excludeGlob.test(childRel) || excludeGlob.test(`${childRel}/`))) {
                continue;
            }
            if (d.isDirectory()) {
                if (!d.name.startsWith('.') && pattern.recursive) {
                    await walk(path.join(dir, d.name), childRel, depth + 1);
                }
            } else if (d.isFile() && pattern.matches(childRel)) {
                out.push(Uri.file(path.join(dir, d.name)));
            }
        }
    };
    await walk(pattern.base, '', 0);
    return out;
}
