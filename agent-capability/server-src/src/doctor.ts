/**
 * doctor.ts — note フォルダの整合性検査（読むだけ。fractal_doctor の実体）
 *
 * 監査 B-10: 旧 fractal-doctor.mjs は独自の orphan 判定・独自の link regex（空白で切れる）を持っていて、
 * tree の file item / folder link を「.out が無い」と誤検出し、tree 添付や md からリンクされた subpage を
 * 孤児と誤判定していた。ここでは
 *   - 孤児の判定は UI の Cleanup と同じ cleanup-core.scanNoteCleanup（正典 note-references）をそのまま使う（判定が必ず一致する。
 *     候補を出さない note はその理由を INFO で出す — spec 20261207-1323-cleanup-reference-safety）
 *   - md のリンクは正典 markdown-link-parser で読む（空白・括弧入りのパス）
 *   - item の種類（ext: out / md / canvas / file / folder）ごとに実体を確かめる
 * に置き換え、足りなかった検査（親子の整合・宙ぶらりんの rootIds・.out をまたぐ pageId の重複・
 * outline.note の rootIds・subpage の再帰）を足した。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { scanNoteCleanup } from '../../../src/shared/cleanup-core';
import { crossNoteCensusOptions } from '../../../src/shared/note-references';
import { isKnownTreeFileExt } from '../../../src/shared/tree-item-kinds';
import { resolvePagesDir, resolveMdFilePath, resolveMdFilesDir } from '../../../src/shared/flat-layout';
import { safeResolveUnderDir } from '../../../src/shared/path-safety';
import { classifyCanvasFileSrc } from '../../../src/shared/notes-canvas-host';
// @ts-ignore — CJS の素の JS（webview・host と共用）。canvas の読み方の正典（spec 20261201-1713-canvas）
import canvasModelCjs from '../../../src/shared/canvas-model.js';
import { collectMdLinks } from './md';
import { canvasPathOf } from './notes';
// spec 20261211-1033-db-relations-two-way: DB リンクのつながり（outline.relations）を Fractal と同じ正典で読む（L-20261027-mcp-mirror-drift）
import { readRelations, relationsPathOf, findDanglingPairs, outPathOf, readOutSummary, ledgerItems } from '../../../src/shared/outline-relations';

const canvasModel = canvasModelCjs as {
    parseCanvas(text: string): { ok: boolean; canvas: { version?: unknown } | null; readOnly: boolean; error?: string };
    isAttachmentCanvas(canvas: unknown): boolean;
    listImageSrcs(canvas: unknown): string[];
    listFileSrcs(canvas: unknown): string[];
    isSafeFileSrc(src: unknown): boolean;
};

export type Level = 'ERROR' | 'WARN' | 'INFO';
export interface Finding { level: Level; check: string; message: string; file?: string }

const FLAT_PAGE_DIR = '.';

function isFile(p: string): boolean { try { return fs.statSync(p).isFile(); } catch { return false; } }
function isDir(p: string): boolean { try { return fs.statSync(p).isDirectory(); } catch { return false; } }

export interface DanglingSummary { relId: string; a: string; b: string; count: number; oldestMissingSince?: string }

export async function runDoctor(noteDirIn: string): Promise<{ noteDir: string; findings: Finding[]; orphans: { absPath: string; relPath: string; type: string }[]; danglingPairs?: DanglingSummary[] }> {
    const noteDir = path.resolve(noteDirIn);
    const findings: Finding[] = [];
    const add = (level: Level, check: string, message: string, file?: string) => findings.push({ level, check, message, ...(file ? { file } : {}) });
    if (!isDir(noteDir)) {
        add('ERROR', 'structure', `note directory not found: ${noteDir}`);
        return { noteDir, findings, orphans: [] };
    }

    // ── outline.note ──
    const notePath = path.join(noteDir, 'outline.note');
    let structure: any = null;
    if (isFile(notePath)) {
        try { structure = JSON.parse(fs.readFileSync(notePath, 'utf8')); } catch { add('ERROR', 'structure', 'outline.note is not valid JSON', notePath); }
    } else {
        add('WARN', 'structure', 'outline.note not found');
    }
    const items: Record<string, any> = (structure && structure.items) || {};
    const rootIds: string[] = (structure && Array.isArray(structure.rootIds)) ? structure.rootIds : [];
    const liveMd: string[] = []; // 検査対象の md（page md / md item）
    if (structure) {
        const placed = new Map<string, number>();
        const place = (id: string) => placed.set(id, (placed.get(id) || 0) + 1);
        for (const id of rootIds) {
            if (!items[id]) { add('ERROR', 'structure', `outline.note rootIds references missing item: ${id}`); } else { place(id); }
        }
        for (const [id, item] of Object.entries<any>(items)) {
            if (!item) { continue; }
            if (item.id !== undefined && item.id !== id) { add('WARN', 'structure', `item key ${id} and item.id ${item.id} differ`); }
            if (item.type === 'folder') {
                for (const cid of (item.childIds || [])) {
                    if (!items[cid]) { add('ERROR', 'structure', `folder "${item.title}" (${id}) references missing child: ${cid}`); } else { place(cid); }
                }
                continue;
            }
            if (item.type !== 'file') { add('WARN', 'structure', `unknown item type "${item.type}" (${id})`); continue; }
            if (!isKnownTreeFileExt(item.ext)) {
                // spec 20261201-1713-canvas AC-5（前方互換）: 新しい版の Fractal が足した種類。実体の場所が分からないので .out とみなさない
                //（Fractal はこの項目を台帳から消さず、ツリーに出さない）
                add('INFO', 'structure', `item "${item.title}" (${id}) has a kind this Fractal does not know (ext: ${JSON.stringify(item.ext)}) — made by a newer Fractal; kept as is (not shown in the tree)`);
                continue;
            }
            const ext = item.ext ?? 'out';
            if (ext === 'md') {
                const p = resolveMdFilePath(noteDir, id);
                if (!isFile(p)) { add('ERROR', 'structure', `md item "${item.title}" (${id}) has no ${id}.md on disk`); } else { liveMd.push(p); }
            } else if (ext === 'file') {
                const p = item.filename ? safeResolveUnderDir(resolveMdFilesDir(noteDir), item.filename) : null;
                if (!p || !isFile(p)) { add('ERROR', 'structure', `file item "${item.title}" (${id}) has no files/${item.filename ?? '(filename 無し)'} on disk`); }
            } else if (ext === 'folder') {
                if (!item.folderPath || !isDir(item.folderPath)) { add('WARN', 'structure', `folder link "${item.title}" (${id}) points to a missing folder: ${item.folderPath ?? '(未設定)'}`); }
            } else if (ext === 'canvas') {
                // spec 20261201-1713-canvas: 実体は <note>/<id>.canvas（正典 NotesFileManager.getCanvasFilePath）。.out の枝に流さない
                const p = canvasPathOf(noteDir, id);
                if (!p || !isFile(p)) { add('ERROR', 'structure', `canvas item "${item.title}" (${id}) has no ${id}.canvas on disk`); }
            } else if (!isFile(path.join(noteDir, `${id}.out`))) {
                add('ERROR', 'structure', `outliner item "${item.title}" (${id}) has no ${id}.out on disk`);
            }
        }
        for (const id of Object.keys(items)) {
            const n = placed.get(id) || 0;
            if (n === 0) { add('WARN', 'structure', `item "${items[id]?.title}" (${id}) is not reachable from rootIds or any folder (ツリーに表示されない)`); }
            if (n > 1) { add('WARN', 'structure', `item "${items[id]?.title}" (${id}) is placed ${n} times in the tree`); }
        }
    }

    // ── .out ごと ──
    let entries: string[] = [];
    try { entries = fs.readdirSync(noteDir); } catch { /* 無し */ }
    const outFiles = entries.filter((f) => f.endsWith('.out') && isFile(path.join(noteDir, f)));
    if (structure) {
        for (const f of outFiles) {
            const id = f.replace(/\.out$/, '');
            if (!items[id]) { add('WARN', 'structure', `${f} exists on disk but is not registered in outline.note`); }
        }
    }
    const pageOwners = new Map<string, string[]>(); // pageId → [out:node]
    const assetOwners = new Map<string, string[]>();
    for (const outFile of outFiles) {
        const outAbs = path.join(noteDir, outFile);
        const stem = outFile.replace(/\.out$/, '');
        let data: any;
        try { data = JSON.parse(fs.readFileSync(outAbs, 'utf8')); } catch { add('ERROR', 'refs', `${outFile} is not valid JSON`, outAbs); continue; }
        const nodes: Record<string, any> = data.nodes || {};
        const roots: string[] = Array.isArray(data.rootIds) ? data.rootIds : [];

        // layout
        if (data.pageDir !== FLAT_PAGE_DIR) {
            const legacyDirs = [stem, 'pages', '_notes_md'].filter((d) => isDir(path.join(noteDir, d)));
            if (legacyDirs.length > 0) {
                add('WARN', 'layout', `${outFile}: no flat pageDir hint ("." expected, got ${JSON.stringify(data.pageDir)}) and legacy dir exists (${legacyDirs.join(', ')}) — 未移行の可能性。本体の移行ゲートで先にフラット化してください`);
            } else if (data.pageDir === undefined) {
                add('INFO', 'layout', `${outFile}: pageDir hint 未設定（フラット規約では "." を推奨）`);
            }
        }
        const pagesDir = resolvePagesDir(outAbs, noteDir, { pageDir: data.pageDir, imageDir: data.imageDir, fileDir: data.fileDir });

        // tree（親子の整合・到達性）
        const reached = new Set<string>();
        const seenRoot = new Set<string>();
        for (const r of roots) {
            if (!nodes[r]) { add('ERROR', 'tree', `${outFile}: rootIds references missing node ${r}`); continue; }
            if (seenRoot.has(r)) { add('ERROR', 'tree', `${outFile}: node ${r} appears twice in rootIds`); }
            seenRoot.add(r);
            if (nodes[r].parentId) { add('ERROR', 'tree', `${outFile}: root node ${r} has parentId ${nodes[r].parentId}`); }
        }
        const stack = roots.filter((r) => nodes[r]).map((r) => r);
        while (stack.length) {
            const id = stack.pop()!;
            if (reached.has(id)) { add('ERROR', 'tree', `${outFile}: node ${id} is reachable twice (cycle or shared child)`); continue; }
            reached.add(id);
            const n = nodes[id];
            // NotesFileManager.createFile の最初のノードは children の代わりに childIds（旧形式）を持つ。
            // OutlinerModel は開くときに children: [] を補う（_ensureChildren）ので、ここでも同じに読む
            const kids: string[] = Array.isArray(n.children) ? n.children : (Array.isArray(n.childIds) ? n.childIds : []);
            for (const c of kids) {
                if (!nodes[c]) { add('ERROR', 'tree', `${outFile}: node ${id} references missing child ${c}`); continue; }
                if ((nodes[c].parentId ?? null) !== id) { add('ERROR', 'tree', `${outFile}: node ${c} is a child of ${id} but its parentId is ${JSON.stringify(nodes[c].parentId)}`); }
                stack.push(c);
            }
        }
        for (const id of Object.keys(nodes)) {
            if (!reached.has(id)) { add('WARN', 'tree', `${outFile}: node ${id} ("${String(nodes[id]?.text || '').slice(0, 40)}") is not reachable from rootIds (画面に出ない)`); }
        }

        // refs / ownership
        for (const [nodeId, n] of Object.entries<any>(nodes)) {
            if (!n) { continue; }
            if (n.isPage && n.filePath) { add('WARN', 'refs', `${outFile} node ${nodeId} is both a page and a file attachment (page と file は排他)`); }
            if (n.isPage && !n.pageId) { add('ERROR', 'refs', `${outFile} node ${nodeId} has isPage but no pageId`); }
            for (const img of (n.images || [])) {
                const abs = path.resolve(noteDir, img);
                if (!isFile(abs)) { add('ERROR', 'refs', `${outFile} node ${nodeId} references missing image: ${img}`); }
                if (!assetOwners.has(abs)) { assetOwners.set(abs, []); }
                assetOwners.get(abs)!.push(`${outFile}:${nodeId}`);
            }
            if (n.filePath) {
                const abs = path.resolve(noteDir, n.filePath);
                if (!isFile(abs)) { add('ERROR', 'refs', `${outFile} node ${nodeId} references missing file: ${n.filePath}`); }
                if (!assetOwners.has(abs)) { assetOwners.set(abs, []); }
                assetOwners.get(abs)!.push(`${outFile}:${nodeId}`);
            }
            if (n.pageId) {
                if (!pageOwners.has(n.pageId)) { pageOwners.set(n.pageId, []); }
                pageOwners.get(n.pageId)!.push(`${outFile}:${nodeId}`);
                const mdAbs = path.join(pagesDir, `${n.pageId}.md`);
                if (!isFile(mdAbs)) { add('ERROR', 'refs', `${outFile} node ${nodeId} references missing page md: ${n.pageId}.md`); } else { liveMd.push(mdAbs); }
            }
        }
    }
    for (const [pageId, owners] of pageOwners) {
        if (owners.length > 1) { add('ERROR', 'ownership', `pageId ${pageId} is used by ${owners.length} nodes (1:1 所有違反): ${owners.join(', ')}`); }
        if (items[pageId] && items[pageId].ext === 'md') { add('ERROR', 'ownership', `${pageId}.md is both a page (${owners.join(', ')}) and an md item in outline.note`); }
    }
    for (const [abs, owners] of assetOwners) {
        if (owners.length > 1) { add('WARN', 'ownership', `asset shared by ${owners.length} nodes (1:1 所有違反): ${path.relative(noteDir, abs)} ← ${owners.join(', ')}`); }
    }

    // ── .canvas ごと（spec 20261201-1713-canvas）: 登録・読めるか（正典 canvas-model）・画像の参照 ──
    const canvasFiles = entries.filter((f) => f.endsWith('.canvas') && isFile(path.join(noteDir, f)));
    for (const f of canvasFiles) {
        const canvasAbs = path.join(noteDir, f);
        const id = f.replace(/\.canvas$/, '');
        let parsed: ReturnType<typeof canvasModel.parseCanvas> | null = null;
        try { parsed = canvasModel.parseCanvas(fs.readFileSync(canvasAbs, 'utf8')); } catch { parsed = null; }
        // spec 20261208-1235-canvas-as-attachment（2026-12-13 の改め）: 持ち物の印（top-level の attachment: true）のあるキャンバスは md・ノードのもの —
        // 台帳に無いのが正しい（Fractal はツリーへ自動で足さない。どこからも指されていなければ Clean Unused Files の候補）
        if (structure && !(items[id] && items[id].type === 'file' && items[id].ext === 'canvas') && !(parsed && canvasModel.isAttachmentCanvas(parsed.canvas))) {
            add('WARN', 'structure', `${f} exists on disk but is not registered in outline.note`);
        }
        if (!parsed) { continue; }
        if (!parsed.ok || !parsed.canvas) {
            add('ERROR', 'refs', `${f} cannot be opened as a canvas (${parsed.error ?? 'invalid'}) — Fractal shows "cannot open" and never overwrites it`, canvasAbs);
            continue;
        }
        if (parsed.readOnly) {
            add('INFO', 'refs', `${f} has an unknown version (${JSON.stringify(parsed.canvas.version)}) — Fractal opens it read-only`, canvasAbs);
        }
        for (const src of canvasModel.listImageSrcs(parsed.canvas)) {
            if (/^[a-z][a-z0-9+.-]*:/i.test(src)) { continue; }
            if (!isFile(path.resolve(noteDir, src))) { add('ERROR', 'refs', `${f} references missing image: ${src}`, canvasAbs); }
        }
        // spec 20261207-0011-canvas-round2 D1 / D3: ファイルのカード（実体は note の files/）。`..`・絶対パス・スキームの src は Fractal が開かない
        // 開くかどうかは Fractal と同じ正典 classifyCanvasFileSrc（L-20261027-mcp-mirror-drift）
        const filesDir = resolveMdFilesDir(noteDir);
        for (const src of canvasModel.listFileSrcs(parsed.canvas)) {
            const r = classifyCanvasFileSrc(canvasAbs, [filesDir], src);
            if (r.status === 'unsafe') {
                add('WARN', 'refs', `${f} has a file card whose src is outside the note (${src}) — Fractal does not open, carry or count it`, canvasAbs);
            } else if (r.status === 'outside') {
                add('WARN', 'refs', `${f} has a file card outside the note's files/ (${src}) — Fractal does not open it`, canvasAbs);
            } else if (r.status === 'missing') {
                add('ERROR', 'refs', `${f} references missing file: ${src}`, canvasAbs);
            }
        }
    }

    // ── DB リンクのつながり（outline.relations — spec 20261211-1033）: 読めるか・両側の .out と列・見つからない組（Fractal の
    // Clean Unused Files で消せる。消さなければ 30 日で消える — D5）。判定は Fractal と同じ正典（findDanglingPairs）──
    const danglingPairs: DanglingSummary[] = [];
    try {
        const rel = readRelations(noteDir);
        if (rel.status === 'broken') {
            add('ERROR', 'relations', `outline.relations cannot be read (${rel.error ?? 'invalid'}) — Fractal shows "cannot read" in DB link columns and never overwrites it`, relationsPathOf(noteDir));
        } else if (rel.status === 'ok') {
            const ledger = ledgerItems(noteDir);
            for (const [relId, r] of Object.entries(rel.data.relations)) {
                for (const side of ['a', 'b'] as const) {
                    const sd = r[side];
                    const p = outPathOf(noteDir, sd.outId);
                    const sum = p ? readOutSummary(p) : undefined;
                    if (sum === null && (!ledger || Object.prototype.hasOwnProperty.call(ledger, sd.outId))) {
                        // 台帳にはある（同期の途中・iCloud が置き換えた等）・台帳が読めない: Fractal も組を数えない（見つからない組にしない — D5）
                        add('WARN', 'relations', `DB link ${relId}: ${sd.outId}.out (side ${side}) is not on disk but ${ledger ? 'is in outline.note' : 'outline.note cannot be read'} — its pairs are not checked`, relationsPathOf(noteDir));
                    } else if (sum === null) {
                        add('WARN', 'relations', `DB link ${relId}: ${sd.outId}.out (side ${side}) does not exist — all its pairs point to missing nodes`, relationsPathOf(noteDir));
                    } else if (sum === undefined) {
                        add('WARN', 'relations', `DB link ${relId}: ${sd.outId}.out (side ${side}) cannot be read — its pairs are not checked`, p || undefined);
                    } else if (!sum.columns.some((c) => c && c.id === sd.columnId && c.type === 'dblink' && c.relation === relId && c.side === side)) {
                        add('INFO', 'relations', `DB link ${relId}: ${sd.outId}.out has no column ${sd.columnId} (side ${side}) — Fractal adds it again when the outline is opened`, p || undefined);
                    }
                }
            }
            const d = findDanglingPairs(noteDir);
            for (const x of d.relations) {
                const since = x.pairs.map((p) => p.missingSince).filter((v): v is string => typeof v === 'string').sort()[0];
                const label = (s: { title: string; columnName: string }) => (s.columnName ? `${s.title}.${s.columnName}` : s.title);
                danglingPairs.push({ relId: x.relId, a: label(x.a), b: label(x.b), count: x.pairs.length, ...(since ? { oldestMissingSince: since } : {}) });
                add('INFO', 'relations', `DB link ${x.relId} (${label(x.a)} ⇄ ${label(x.b)}): ${x.pairs.length} pair(s) point to missing nodes — removed after 30 days, or now with Fractal's Clean Unused Files`, relationsPathOf(noteDir));
            }
        }
    } catch (e: any) {
        add('WARN', 'relations', `checking outline.relations failed: ${e?.message || e}`);
    }

    // ── md の参照（page md / md item から subpage を再帰でたどる） ──
    const visited = new Set<string>();
    const queue = [...new Set(liveMd.map((p) => path.resolve(p)))];
    while (queue.length) {
        const mdAbs = queue.shift()!;
        if (visited.has(mdAbs)) { continue; }
        visited.add(mdAbs);
        let body = '';
        try { body = fs.readFileSync(mdAbs, 'utf8'); } catch { continue; }
        const rel = path.relative(noteDir, mdAbs);
        const links = collectMdLinks(mdAbs, body);
        for (const x of links.images) { if (!x.exists) { add('WARN', 'refs', `${rel} links to missing image: ${x.href}`); } }
        for (const x of links.files) { if (!x.exists) { add('WARN', 'refs', `${rel} links to missing file: ${x.href}`); } }
        for (const x of links.subpages) {
            if (!x.exists) { add('WARN', 'refs', `${rel} links to missing md: ${x.href}`); continue; }
            const inside = !path.relative(noteDir, x.absPath).startsWith('..');
            if (inside && !visited.has(x.absPath)) { queue.push(x.absPath); }
        }
    }

    // ── orphans: UI の Cleanup と同じ判定（cleanup-core の scanNoteCleanup = 正典 note-references — spec 20261207-1323 D1） ──
    // 数えきれない note（知らない種類の項目 = AC-5・読めない台帳 / .out / canvas / md / HTML・古い置き方 — D4 / D5）は
    // Cleanup が候補を出さない。その理由を出す
    let orphans: { absPath: string; relPath: string; type: string }[] = [];
    try {
        // ほかの登録した note からの In-App リンク・パスも、UI の Clean Unused Files と同じに数える（集められなければ走査の失敗 — WARN）
        const scan = await scanNoteCleanup(noteDir, await crossNoteCensusOptions(noteDir));
        for (const p of scan.skipped) {
            const where = path.relative(noteDir, p.path) || '.';
            const what = p.kind === 'unknown-tree-kind'
                ? `the note has items of kinds this Fractal does not know (${p.detail ?? ''})`
                : `${p.kind}: ${where}${p.detail ? ` (${p.detail})` : ''}`;
            add('INFO', 'orphans', `orphan scan skipped: ${what} — Clean Unused Files does not offer to delete anything in this note`, p.path);
        }
        orphans = scan.candidates.map((c) => ({ absPath: c.absPath, relPath: c.relPath, type: c.type }));
    } catch (e: any) {
        add('WARN', 'orphans', `cleanup-core scan failed: ${e?.message || e}`);
    }
    for (const o of orphans) {
        // md からリンクされているのに Cleanup が孤児と見るもの（doctor のたどり方と Cleanup の数え方が食い違った — 起きないはずの番人）は
        // Clean Unused Files で消されてしまうので WARN で知らせる
        if (o.type === 'orphan-md' && visited.has(path.resolve(o.absPath))) {
            add('WARN', 'orphans', `${o.relPath} is linked from a page / md but Fractal's Cleanup treats it as unreferenced — Clean Unused Files would delete it. 不具合として報告してください`, o.absPath);
            continue;
        }
        add('INFO', 'orphans', `unreferenced (${o.type}): ${o.relPath}`, o.absPath);
    }
    return { noteDir, findings, orphans, ...(danglingPairs.length ? { danglingPairs } : {}) };
}

export function statusOf(findings: Finding[]): 'errors' | 'warnings' | 'clean' | 'info' {
    if (findings.some((f) => f.level === 'ERROR')) { return 'errors'; }
    if (findings.some((f) => f.level === 'WARN')) { return 'warnings'; }
    if (findings.length) { return 'info'; }
    return 'clean';
}
