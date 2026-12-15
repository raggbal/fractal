/**
 * task-archive.ts — 完了タスクを Daily Notes（dailynotes.out の今日の 年 → 月 → 日 のノード）へ運ぶ（spec 20261216-0102-mcp-remaining-parity D1）。
 *
 * 画面の「完了を Daily Notes へアーカイブ」（outliner.js archiveCompletedTasks → host の notesArchiveTasks）と MCP の fractal_outliner の
 * archive-completed が同じ関数を呼ぶ（notes-message-handler の case の中にだけあった手順を切り出した — L-20261027-mcp-mirror-drift）。
 * 運ぶノード（OutlinerModel.collectArchiveTargets）と写し（serializeSubtree）は webview の正典、元の .out から外すのは呼ぶ側
 * （画面は model.removeNode・MCP も同じ）。
 *
 * - 資産（page md・画像・添付）は dailynotes.out の pageDir / fileDir へ（切り取りの決まり — 名前も pageId も変えない・同じ置き場なら
 *   写さない）。個々の資産の失敗は全体を止めない（元のノードの参照のまま）
 * - 運んだノードの根には #TASK #DONE を足し（もうあれば足さない）、今日の日のノードの子の末尾へ
 * - dailynotes.out は書く直前に読み直す（ほかの画面・AI が書いたものを消さない）
 */
import * as fs from 'fs';
import * as path from 'path';
import { resolveFilesDir, resolvePagesDir } from './flat-layout';
import { handleFileAsset, handleImageAssets, handlePageAssets } from './paste-asset-handler';

/** dailynotes.out と日のノードを用意する口（NotesFileManager — ensureDailyNotesFile / ensureDailyNode） */
export interface DailyNotesHost {
    ensureDailyNode(data: any, year: string, month: string, day: string): { dayNodeId: string; modified: boolean };
}

export interface ArchiveSubtree { rootId: string; nodes: Record<string, any> }

export interface ArchiveTasksArgs {
    /** dailynotes.out（NotesFileManager.ensureDailyNotesFile で作って台帳に載せたもの） */
    archiveFilePath: string;
    /** 運ぶノードがある .out と、その page md・添付の置き場 */
    sourceFilePath: string;
    srcPagesDir: string;
    srcFileDir: string;
    /** 運ぶノード（OutlinerModel.serializeSubtree の形） */
    subtrees: ArchiveSubtree[];
    /** 今日（既定 = 今。日のノードの 年 → 月 → 日 を決める） */
    today?: Date;
}

export interface ArchiveTasksResult {
    archiveFilePath: string;
    dayNodeId: string;
    archivedCount: number;
    /** dailynotes.out に入った運んだノードの根（順に） */
    archivedRootIds: string[];
}

/**
 * subtrees を dailynotes.out の今日の日のノードへ運ぶ（dailynotes.out を書く）。日のノードを作れなければ何も書かずに null
 * （画面の case の `if (!dayNode) break;` と同じ）
 */
export function archiveTasksToDailyNotes(host: DailyNotesHost, a: ArchiveTasksArgs): ArchiveTasksResult | null {
    const archiveFilePath = a.archiveFilePath;
    const srcOutDir = path.dirname(a.sourceFilePath);
    const srcPagesDir = a.srcPagesDir;
    const srcFileDir = a.srcFileDir;

    // Read dailynotes.out
    const archiveContent = fs.readFileSync(archiveFilePath, 'utf8');
    const archiveData = JSON.parse(archiveContent);
    if (!archiveData.nodes) { archiveData.nodes = {}; }
    if (!archiveData.rootIds) { archiveData.rootIds = []; }

    // Dest dirs (dailynotes.out) — 読み取り正典 flat-layout で解決する
    // (hint 最優先 → legacy 実在 → flat)。旧 `./${basename}` フォールバックは
    // hint 無し .out に対して旧 per-outliner レイアウトを新規に作ってしまい
    // 移行ゲートが再発する (sprint 20260812-171126)。本体が読む場所に書く。
    const destOutDir = path.dirname(archiveFilePath);
    const archiveHints = {
        pageDir: archiveData.pageDir as string | undefined,
        imageDir: archiveData.imageDir as string | undefined,
        fileDir: archiveData.fileDir as string | undefined,
    };
    const destPagesDir = resolvePagesDir(archiveFilePath, destOutDir, archiveHints);
    const destFileDir = resolveFilesDir(archiveFilePath, destOutDir, archiveHints);

    const today = a.today || new Date();
    const archYear = String(today.getFullYear());
    const archMonth = String(today.getMonth() + 1).padStart(2, '0');
    const archDay = String(today.getDate()).padStart(2, '0');
    const { dayNodeId } = host.ensureDailyNode(archiveData, archYear, archMonth, archDay);

    const dayNode = archiveData.nodes[dayNodeId];
    if (!dayNode) { return null; }
    if (!dayNode.children) { dayNode.children = []; }

    const subtrees: ArchiveSubtree[] = a.subtrees || [];
    let archivedCount = 0;
    const archivedRootIds: string[] = [];
    for (const st of subtrees) {
        if (!st || !st.nodes || !st.rootId) { continue; }
        // 各 node のアセットをコピー + パス rewrite
        for (const nid in st.nodes) {
            if (!Object.prototype.hasOwnProperty.call(st.nodes, nid)) { continue; }
            const node = st.nodes[nid];
            try {
                // page MD (isPage + pageId)
                if (node.isPage && node.pageId) {
                    const result = handlePageAssets({
                        srcOutDir, srcPagesDir,
                        destOutDir, destPagesDir,
                        pageId: node.pageId,
                        newPageId: null, // cut セマンティクス: pageId 維持
                        nodeImages: Array.isArray(node.images) ? node.images : [],
                        sameDirSkip: true
                    });
                    node.images = result.newNodeImages;
                }
                // 非 page node の images[]
                else if (Array.isArray(node.images) && node.images.length > 0) {
                    const result = handleImageAssets({
                        srcOutDir, srcPagesDir,
                        destOutDir, destPagesDir,
                        renamePrefix: null, // cut: 名前維持
                        nodeImages: node.images,
                        sameDirSkip: true
                    });
                    node.images = result.newNodeImages;
                }
                // file 添付 (filePath)
                if (node.filePath) {
                    const result = handleFileAsset({
                        srcOutDir, srcFileDir,
                        destOutDir, destFileDir,
                        filePath: node.filePath,
                        useCollisionSuffix: false, // cut: 名前維持
                        sameDirSkip: true
                    });
                    if (result.newFilePath) { node.filePath = result.newFilePath; }
                }
            } catch (assetErr) {
                // 個別アセット失敗は archive 全体を止めない (元ノード参照のまま継続)
                console.error('[archive] asset copy failed for node', nid, assetErr);
            }
            // dailynotes.out にノード追加
            if (!archiveData.nodes[nid]) {
                archiveData.nodes[nid] = node;
            }
        }
        const rootCopy = archiveData.nodes[st.rootId];
        if (!rootCopy) { continue; }
        // #TASK / #DONE タグを末尾追加 (重複しない場合のみ)
        const existingTags: string[] = Array.isArray(rootCopy.tags) ? rootCopy.tags : [];
        const tagsToAdd: string[] = [];
        if (existingTags.indexOf('#TASK') === -1) { tagsToAdd.push('#TASK'); }
        if (existingTags.indexOf('#DONE') === -1) { tagsToAdd.push('#DONE'); }
        if (tagsToAdd.length > 0) {
            rootCopy.text = (rootCopy.text || '') + ' ' + tagsToAdd.join(' ');
            rootCopy.tags = existingTags.concat(tagsToAdd);
        }
        // parent を dayNode に変更 + dayNode の children に追加
        rootCopy.parentId = dayNodeId;
        dayNode.children.push(st.rootId);
        archivedCount++;
        archivedRootIds.push(st.rootId);
    }

    fs.writeFileSync(archiveFilePath, JSON.stringify(archiveData, null, 2), 'utf8');
    return { archiveFilePath, dayNodeId, archivedCount, archivedRootIds };
}
