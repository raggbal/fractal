/**
 * tools-folder.ts — fractal_folder（リンクしたフォルダ = ツリーに登録した folderLink の先の中の操作 — spec 20261216-0102-mcp-remaining-parity D2 /
 * D3 / D6 / ADR-0022）
 *
 * - D1: 書く道は画面のフォルダビューと同じ正典だけ（src/shared/folder-view-ops — 前は notes-message-handler の中。画面も同じ関数を呼ぶ）:
 *   作る folderViewCreate（New Folder / New Markdown）・改名 folderViewRename（大文字小文字だけの付け直しも）・移動 folderViewMove（md・HTML は
 *   資産ごと運び、後始末は正典 census — ほかが使う資産は残す）・複製 folderViewDuplicate / folderViewMove(copy)・削除 folderViewDelete（OS の
 *   ゴミ箱）・取り込み copyLinkedEntryIntoTree（linkedfd → note のツリーへ複製 — 画面のドラッグ / Send to tree と同じ中身。元は残る）。
 *   ここに残すのは引数を確かめ、正典の関数を呼び、結果を読む所だけ
 * - D3: 書ける所はリンクしたフォルダの中だけ（guard の requireLinkedFolderRoot・resolveInLinkedFolder — 画面のフォルダビューに出るものだけ:
 *   外・`..`・symlink（途中も）・隠し（「隠しファイルを表示」でないとき）は断る）。リンク先がリンクしてよい所でなければ（ホーム・秘密の置き場・
 *   ~/Library・システムのフォルダ・ほかのノートなど — fractal_tree の link-folder と同じ関数 folderPlaceProblem。2026-12-16 見直し 3 / C）、
 *   画面でリンクしてあっても書かない。取り込みは note の中（今までどおり）に書き、秘密の置き場（~/.ssh・.env など — 一緒に運ぶ md の資産・
 *   HTML の参照先・キャンバスのファイルのカード・フォルダの中身も）のファイルは写さない（書く共通の口 withAtomicWrites が写す前に断る —
 *   fractal_tree の import と同じ。見直し 5 / B）
 * - D6: ops は順に全部通すか何も書かない（runWrite — 失敗したら記録から戻す。ゴミ箱へは全部通ってから移す — 途中の失敗では元の所に戻る）・
 *   expectedHash（note の outline.note — リンクの登録が読んだときのままか）→ CONFLICT・op の expectedHash（ファイルの中身）・一番上の引数も
 *   strict・上限・dryRun（リンクしたフォルダ・note の写しの上で同じ関数）
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { z } from 'zod';
import { NotesFileManager } from '../../../src/shared/notes-file-manager';
import {
    copyLinkedEntryIntoTree, folderViewCreate, folderViewDelete, folderViewDuplicate, folderViewMove, folderViewRename, readFolderEntriesAt,
} from '../../../src/shared/folder-view-ops';
import type { FolderMoveDeps, FolderViewDeps, FolderRootResolver } from '../../../src/shared/folder-view-ops';
import { readFolderViewShowHidden } from '../../../src/shared/folderview-state';
import { walkFolderCount } from '../../../src/shared/folder-copy-engine';
import { FOLDER_IMPORT_MAX_DEPTH, FOLDER_IMPORT_MAX_FILES } from '../../../src/shared/folder-import';
import type { HtmlAssetOutcome } from '../../../src/shared/paste-asset-handler';
import {
    ToolError, assertEntryName, assertNotSecretPath, checkExpectedHash, hashOfFile, lockNote, requireAbs, requireLinkedFolderRoot,
    resolveInLinkedFolder,
} from './guard';
import { MatchMode } from './outdoc';
import { readStructure, resolveTreeItem } from './notes';
import { WriteCtx, registeredNotesProvider, runWrite } from './runtime';
import { requireTrash } from './trash';
import { finish, noteRootOfNotesDir, treePlacement } from './tools-write';

type Json = Record<string, unknown>;

/** 1 回に受ける op の数（1 つずつ並べても足りる数 — 誤った大量の op で止まらないため） */
export const MAX_FOLDER_OPS = 100;

// ═══════════════════════════════════════════════════════════════════════════
// 引数（zod — 一番上も ops の中も strict）
// ═══════════════════════════════════════════════════════════════════════════

const REL = z.string().max(4096);
const NAME = z.string().min(1).max(255);
const HASH_OP = z.string().optional();

const opCreate = z.strictObject({ op: z.literal('create'), kind: z.enum(['folder', 'md']).optional(), parent: REL.optional(), name: NAME });
const opRename = z.strictObject({ op: z.literal('rename'), path: REL, name: NAME, expectedHash: HASH_OP });
const opMove = z.strictObject({ op: z.literal('move'), path: REL, to: REL, expectedHash: HASH_OP });
const opCopy = z.strictObject({ op: z.literal('copy'), path: REL, to: REL.optional(), expectedHash: HASH_OP });
const opDelete = z.strictObject({ op: z.literal('delete'), path: REL, expectedHash: HASH_OP });
const opImport = z.strictObject({
    op: z.literal('import'), path: REL, parentFolder: z.string().optional(), after: z.string().optional(), position: z.enum(['first', 'last']).optional(),
});

export const folderOpsSchema = z.array(z.discriminatedUnion('op', [opCreate, opRename, opMove, opCopy, opDelete, opImport])).max(MAX_FOLDER_OPS);
export type FolderOp = z.infer<typeof folderOpsSchema>[number];
export interface FolderArgs { noteDir: string; link: string; match?: MatchMode; expectedHash?: string; dryRun?: boolean; ops?: FolderOp[] }

const ABS = z.string().min(1).max(4096).refine((v) => !v.startsWith('-'), { message: 'パスは "-" で始められません' });

/** server.mjs の登録の行が使う定義（説明・引数） */
export const folderToolDef = {
    description: [
        'リンクしたフォルダ（note のツリーに登録した folderLink の先の実フォルダ）の中を変える: フォルダ / md を作る・改名・移動・複製・削除（OS のゴミ箱）・note のツリーへ取り込む（複製）。画面のフォルダビューと同じ正典の関数を通る（md・HTML は画像・添付・参照先ごと運び、移動の後始末はほかが使う資産を残す）。詳しくは skill の references/notes.md。',
        '対象: noteDir（note のフォルダ）+ link（folderLink の項目の id / タイトル / リンク先の絶対パス — fractal_get の note のツリーの type: "folderLink"）。path・to・parent はリンクしたフォルダからの相対パス（"a/b.md"。"" = フォルダそのもの）か、その中の絶対パス。',
        '書くのはリンクしたフォルダの中だけ: 外・`..`・symlink（途中も — たどらない）・隠しファイル（画面で「隠しファイルを表示」にしていないとき）は断る（OUTSIDE_NOTES / INVALID — 画面のフォルダビューに出るものだけ）。リンク先がリンクしてよい所でなければ（note 自身・その中・それを含むフォルダ・ホームとそれを含むフォルダ・秘密の置き場・~/.fractal・~/Library・ホームの直下の隠しフォルダ・システムのフォルダ・ほかのノートの中・登録したノートを含むフォルダ — fractal_tree の link-folder と同じ確かめ）、画面でリンクしてあっても書かない（OUTSIDE_NOTES）。',
        'ops（順に全部当てるか何も書かない — 失敗したら書いたものを戻す。消す・移動の元は全部通ってから OS のゴミ箱へ移す — 途中で失敗したら元の所に戻る）: create（name・kind: folder（既定）| md（# 名前 の md — .md を足す）・parent）/ rename（path・name — 同じ階層で。同じ名前があれば断る。大文字小文字だけの付け直しも可）/ move（path・to = 移す先のフォルダ — 同じ名前があれば -1 などの空いた名前。md・HTML は資産ごと、元の資産はほかが使っていなければゴミ箱へ）/',
        'copy（path・to = 写す先のフォルダ。to を省くと同じ所に複製 — 画面の Duplicate。フォルダも中身ごと）/ delete（path — OS のゴミ箱へ。フォルダは中身ごと）/ import（path を note のツリーへ複製 — md は画像・📎・subpage ごと、フォルダは中身ごと、canvas は画像ごと、HTML は参照先ごと。parentFolder（ツリーの仮想フォルダの id かタイトル・"root"）/ after / position: first|last（既定 = ルートの先頭 — 画面のドロップ先）。リンクしたフォルダの元は残る。秘密の置き場 — ~/.ssh・.env など — のファイルは写さない）。',
        `expectedHash = noteDir の outline.note の contentHash（リンクの登録が読んだときのままか — 違えば CONFLICT）。op の expectedHash = path のファイルの中身の contentHash（fractal_get の md・自分で読んだファイルの sha256 の先頭 16 桁 — 違えば CONFLICT）。dryRun で書かずに結果だけ（写しの上 — 画像・添付は空のファイル）。上限: ops ${MAX_FOLDER_OPS}・名前 255 字・フォルダの複製 / 取り込みは画面と同じ件数・深さまで。`,
        '返り値: results（op ごと — 作った・動いた先の path / absPath、取り込んだ itemIds）・changed / created / removed / trashed・html / htmlWarning（運べなかった参照）・warnings（後始末で残したもの）。',
        '例: {noteDir, link:"docs", expectedHash, ops:[{op:"create", name:"2026"}, {op:"move", path:"draft.md", to:"2026"}, {op:"import", path:"2026/draft.md"}]}',
    ].join('\n'),
    inputSchema: z.strictObject({
        noteDir: ABS.describe('note のフォルダ（outline.note のあるフォルダ）の絶対パス'),
        link: z.string().min(1).describe('リンクしたフォルダ（folderLink の項目の id / タイトル / リンク先の絶対パス）'),
        match: z.enum(['exact', 'prefix', 'contains']).describe('link をタイトルで指定したときの一致のしかた（既定 exact）').optional(),
        expectedHash: z.string().describe('noteDir の outline.note の contentHash（違えば CONFLICT）。省略すると「ロック無し」').optional(),
        dryRun: z.boolean().describe('true なら書かずに、写しの上で同じ処理をした結果（changed / created / removed / trashed）だけ').optional(),
        ops: folderOpsSchema.describe('順に当てる操作（全部通るか何も書かないか）'),
    }),
    annotations: { destructiveHint: true },
};

// ═══════════════════════════════════════════════════════════════════════════
// 入口
// ═══════════════════════════════════════════════════════════════════════════

function opError(i: number, op: { op?: string } | undefined, e: unknown): ToolError {
    const label = `ops[${i}]（${String(op && op.op)}）`;
    if (e instanceof ToolError) {
        if (e.details && e.details.opIndex !== undefined) { return e; }
        return new ToolError(e.code, `${label}: ${e.message}`, { ...e.details, opIndex: i, op: op && op.op });
    }
    return new ToolError('FAILED', `${label}: ${String((e as Error)?.message || e)}`, { opIndex: i, op: op && op.op });
}

/** 取り込みの note（resolveFolderRoot だけ、確かめたリンクの 1 つを返す — 写しの上ではその写し。ほかの台帳の動きは正典のまま） */
class LinkedFolderNote extends NotesFileManager {
    constructor(noteDir: string, private readonly linkId: string, private readonly linkRoot: string) { super(noteDir); }
    resolveFolderRoot(itemId: string): string | null { return itemId === this.linkId ? this.linkRoot : null; }
}

export async function toolFolder(a: FolderArgs): Promise<Json> {
    const ops = Array.isArray(a.ops) ? a.ops : [];
    if (!ops.length) { throw new ToolError('INVALID', 'ops が空です（何をするかを ops に並べてください）'); }
    if (ops.length > MAX_FOLDER_OPS) { throw new ToolError('INVALID', `ops は 1 回に ${MAX_FOLDER_OPS} 個までです（${ops.length} 個）`, { max: MAX_FOLDER_OPS }); }
    const noteDir = noteRootOfNotesDir(requireAbs(a.noteDir, 'noteDir'), 'noteDir');
    const st = readStructure(noteDir);
    const item = resolveTreeItem(st, String(a.link), { match: a.match, what: 'link', types: ['folderLink'] });
    const linkRoot = await requireLinkedFolderRoot(noteDir, item.absPath, `link（${item.title}）`, registeredNotesProvider());
    const hasImport = ops.some((o) => o.op === 'import');
    // 消す・動かす（移動は動かした元をゴミ箱へ）にはゴミ箱が要る（無ければ書き始める前に断る — 完全には消さない）
    if (!a.dryRun && ops.some((o) => o.op === 'delete' || o.op === 'move')) { requireTrash(); }

    const roots = hasImport ? [linkRoot, noteDir] : [linkRoot];
    const out = await runWrite({ roots, dryRun: a.dryRun }, { linkRoot, noteDir, outlineNote: st.outlineNotePath }, async (x, ctx) => {
        const lock = checkExpectedHash(x.outlineNote, a.expectedHash, 'expectedHash（outline.note）');
        const env = new FolderEnv(item.id, x.linkRoot, linkRoot, x.noteDir, ctx);
        const results: Json[] = [];
        for (let i = 0; i < ops.length; i++) {
            try {
                results.push(await env.apply(ops[i]));
            } catch (e) {
                throw opError(i, ops[i], e);
            }
        }
        return {
            op: 'folder', noteDir, linkId: item.id, linkTitle: item.title, linkRoot, results,
            ...(env.html.length ? { html: env.html.map((h) => ({ name: h.name, copied: h.result.copied.length, outside: h.result.outside, missing: h.result.missing, failed: h.result.failed, truncated: h.result.truncated })) } : {}),
            ...(env.htmlWarnings().length ? { htmlWarning: env.htmlWarnings().join('\n') } : {}),
            ...(env.warnings.length ? { warnings: env.warnings } : {}),
            ...lockNote(lock),
            hint: ctx.dryRun
                ? 'dryRun — 書いていません。書くときは dryRun を外して同じ ops を送り、expectedHash には今の outline.note の contentHash を付ける。'
                : 'リンクしたフォルダの中身は自分の Read で読める（画面のフォルダビューにも出る）。取り込んだ項目は fractal_get（noteDir）のツリーに出る。',
        };
    });
    return finish(out, ops.some((o) => o.op === 'delete' || o.op === 'move'));
}

/** 1 回の呼び出しの間の道具（root = 操作するリンクしたフォルダ — dryRun では写し・realRoot = 本物） */
class FolderEnv {
    readonly html: HtmlAssetOutcome[] = [];
    readonly warnings: string[] = [];
    private readonly resolver: FolderRootResolver;
    private messages: string[] = [];

    constructor(private readonly linkId: string, private readonly root: string, private readonly realRoot: string, private readonly noteDir: string,
        private readonly ctx: WriteCtx) {
        this.resolver = { resolveFolderRoot: (id: string) => (id === linkId ? root : null) };
    }

    private get showHidden(): boolean { return readFolderViewShowHidden(this.root); }

    /** 画面の deps（ダイアログ・開く・表示は無い。知らせは受けて返す。ゴミ箱は runWrite の ctx — dryRun は写しの上で消す） */
    private viewDeps(name?: string): FolderViewDeps {
        return {
            showInputBox: async () => name,
            showErrorMessage: (m: string) => { this.messages.push(m); },
            t: () => undefined,
            trashDelete: async (abs: string) => { await this.ctx.trash(abs); },
            openMdInSidePanel: () => undefined,
            openViewerPanel: () => undefined,
            openExternal: () => undefined,
            ensureResourceRoot: () => undefined,
            renameFs: (from: string, to: string) => { fs.renameSync(from, to); },
            revealInOS: () => undefined,
            clipboardWriteText: () => undefined,
        };
    }

    /** 移動の deps（完全に消す口 deleteFile は渡さない — ゴミ箱が使えなければ元を残す。件数の確かめの画面は無い） */
    private moveDeps(): FolderMoveDeps {
        return {
            showErrorMessage: (m: string) => { this.messages.push(m); },
            t: () => undefined,
            trashDelete: async (abs: string) => { await this.ctx.trash(abs); },
            toDisplayUri: (p: string) => p,
            showInformationMessage: () => undefined,
            notifyLimitExceeded: (e) => { this.messages.push(e === 'too_deep' ? 'フォルダが深すぎます（画面と同じ上限）' : 'ファイルが多すぎます（画面と同じ上限）'); },
        };
    }

    /** 正典が false を返した — 受けた知らせをわけにして断る（書きかけは runWrite が戻す） */
    private refused(what: string): ToolError {
        const why = this.messages.splice(0).join(' ');
        return new ToolError('INVALID', `${what}できませんでした${why ? `: ${why}` : ''}`, { messages: why || undefined });
    }

    private entry(ref: unknown, what: string, opts: { allowRoot?: boolean; leafMayBeMissing?: boolean } = {}) {
        return resolveInLinkedFolder(this.root, ref, { what, showHidden: this.showHidden, ...opts });
    }

    private dir(ref: unknown, what: string) {
        const r = this.entry(ref === undefined ? '' : ref, what, { allowRoot: true });
        if (r.kind !== 'dir') { throw new ToolError('INVALID', `${what}（${r.rel || '(リンクしたフォルダ)'}）はフォルダではありません`); }
        return r;
    }

    /** op の expectedHash（path のファイルの中身 — 写しの上では画像・添付は空なので、本物のファイルで見る） */
    private checkEntryHash(rel: string, kind: 'dir' | 'file' | null, expected: string | undefined): void {
        if (expected === undefined) { return; }
        if (kind !== 'file') { throw new ToolError('INVALID', `expectedHash はファイルにだけ付けられます（${rel} はフォルダ）`); }
        checkExpectedHash(path.join(this.realRoot, ...rel.split('/')), expected, `expectedHash（${rel}）`);
    }

    /** dir の中の項目の名前（画面の一覧 — 正典 readFolderEntriesAt） */
    private names(dirAbs: string, dirRel: string): Set<string> {
        try { return new Set(readFolderEntriesAt(dirAbs, dirRel, true).map((e) => e.name)); } catch { return new Set(); }
    }

    /** 操作の後に dir に増えた項目（作った・動かした・写した先 — 名前は正典が決める: 同じ名前があれば空いた名前） */
    private added(dirAbs: string, dirRel: string, before: Set<string>): Json[] {
        return [...this.names(dirAbs, dirRel)].filter((n) => !before.has(n)).sort().map((n) => {
            const rel = dirRel ? `${dirRel}/${n}` : n;
            return { path: rel, absPath: path.join(dirAbs, n) };
        });
    }

    /**
     * フォルダの複製・取り込みの上限（画面と同じ — 正典の複製・取り込みが数える数え方 walkFolderCount: FOLDER_IMPORT_MAX_FILES ファイル・深さ
     * FOLDER_IMPORT_MAX_DEPTH。node_modules も数える・隠しは「隠しファイルを表示」のときだけ）を本物のフォルダで数え、超えれば書く前に断る
     * （dryRun の写しは node_modules を写さないので、写しの上では通っていた — 見直し 12。本番は「Copy failed.」だけだった）
     */
    private async checkFolderLimit(rel: string, kind: 'dir' | 'file' | null, what: string): Promise<void> {
        if (kind !== 'dir') { return; }
        const plan = await walkFolderCount(path.join(this.realRoot, ...rel.split('/')), { showHidden: this.showHidden });
        if (plan.ok || (plan.abort !== 'too_many_files' && plan.abort !== 'too_deep')) { return; }
        throw new ToolError('INVALID',
            `${rel} は${what}できる上限を超えています（${plan.abort === 'too_deep' ? `深さ ${FOLDER_IMPORT_MAX_DEPTH} まで` : `${FOLDER_IMPORT_MAX_FILES} ファイルまで`} — 画面のフォルダビューと同じ上限。node_modules も数えます${this.showHidden ? '・隠しファイルも' : ''}）。何も書いていません`,
            { path: rel, reason: plan.abort, maxFiles: FOLDER_IMPORT_MAX_FILES, maxDepth: FOLDER_IMPORT_MAX_DEPTH, counted: plan.totalFiles });
    }

    private takeWarnings(): void {
        const m = this.messages.splice(0);
        if (m.length) { this.warnings.push(...m); }
    }

    async apply(op: FolderOp): Promise<Json> {
        this.messages = [];
        switch (op.op) {
            case 'create': {
                const kind = op.kind ?? 'folder';
                const parent = this.dir(op.parent, 'parent');
                const name = assertEntryName(op.name, 'name', { showHidden: this.showHidden });
                const before = this.names(parent.abs, parent.rel);
                // 画面のフォルダビューの New Folder / New Markdown（正典 folderViewCreate — 名前は入力の欄の代わりに name）
                if (!(await folderViewCreate(this.resolver, this.linkId, parent.rel, kind, this.viewDeps(name), noSender))) { throw this.refused('作成'); }
                return { op: 'create', kind, created: this.added(parent.abs, parent.rel, before) };
            }
            case 'rename': {
                const src = this.entry(op.path, 'path');
                const name = assertEntryName(op.name, 'name', { showHidden: this.showHidden });
                if (name === path.basename(src.abs)) { return { op: 'rename', path: src.rel, unchanged: true, message: '同じ名前です（何も変えていません）' }; }
                this.checkEntryHash(src.rel, src.kind, op.expectedHash);
                const parentRel = src.rel.includes('/') ? src.rel.slice(0, src.rel.lastIndexOf('/')) : '';
                // 画面のフォルダビューの改名（正典 folderViewRename — 同じ名前の別の項目があれば断る・大文字小文字だけの付け直しは 2 回の rename）
                if (!(await folderViewRename(this.resolver, this.linkId, src.rel, name, this.viewDeps(), noSender))) { throw this.refused('改名'); }
                const to = parentRel ? `${parentRel}/${name}` : name;
                return { op: 'rename', from: src.rel, path: to, absPath: path.join(path.dirname(src.abs), name) };
            }
            case 'move': {
                const src = this.entry(op.path, 'path');
                const dst = this.dir(op.to, 'to');
                this.checkEntryHash(src.rel, src.kind, op.expectedHash);
                if (path.dirname(src.abs) === dst.abs) { return { op: 'move', path: src.rel, unchanged: true, message: 'もうそのフォルダの中です（何も変えていません）' }; }
                const before = this.names(dst.abs, dst.rel);
                const flags: { partialFail?: boolean; htmlResults?: HtmlAssetOutcome[] } = { htmlResults: this.html };
                // 画面のフォルダビューの中のドラッグ（正典 folderViewMove — md・HTML は資産ごと写してから元をゴミ箱へ・ほかが使う資産は残す。
                // フォルダ・ほかのファイルは rename）
                if (!(await folderViewMove(this.resolver, this.linkId, src.rel, dst.rel, this.viewDeps(), noSender, this.moveDeps(), 'move', flags))) { throw this.refused('移動'); }
                // 写したのに元が残った（資産の一部を写せなかった・元をゴミ箱へ移せなかった）— 移動になっていないので断る（写しは runWrite が戻す）
                if (flags.partialFail || fs.existsSync(src.abs)) { throw this.refused('移動（写したが元を動かせなかった）'); }
                this.takeWarnings();
                return { op: 'move', from: src.rel, moved: this.added(dst.abs, dst.rel, before) };
            }
            case 'copy': {
                const src = this.entry(op.path, 'path');
                this.checkEntryHash(src.rel, src.kind, op.expectedHash);
                await this.checkFolderLimit(src.rel, src.kind, '複製');
                if (op.to === undefined) {
                    const parentRel = src.rel.includes('/') ? src.rel.slice(0, src.rel.lastIndexOf('/')) : '';
                    const before = this.names(path.dirname(src.abs), parentRel);
                    // 画面のフォルダビューの Duplicate（正典 folderViewDuplicate — 同じ所に空いた名前で。md は資産ごと・HTML は参照先ごと・フォルダは中身ごと）
                    if (!(await folderViewDuplicate(this.resolver, this.linkId, src.rel, this.viewDeps(), noSender, { htmlResults: this.html }))) { throw this.refused('複製'); }
                    this.takeWarnings();
                    return { op: 'copy', from: src.rel, copied: this.added(path.dirname(src.abs), parentRel, before) };
                }
                const dst = this.dir(op.to, 'to');
                const before = this.names(dst.abs, dst.rel);
                // 画面のフォルダビューの Cmd+C → Cmd+V（正典 folderViewMove の copy — 元は残す）
                if (!(await folderViewMove(this.resolver, this.linkId, src.rel, dst.rel, this.viewDeps(), noSender, this.moveDeps(), 'copy', { htmlResults: this.html }))) { throw this.refused('複製'); }
                this.takeWarnings();
                return { op: 'copy', from: src.rel, copied: this.added(dst.abs, dst.rel, before) };
            }
            case 'delete': {
                const src = this.entry(op.path, 'path');
                this.checkEntryHash(src.rel, src.kind, op.expectedHash);
                // 画面のフォルダビューの Delete（正典 folderViewDelete — いつも OS のゴミ箱。フォルダは中身ごと）
                if (!(await folderViewDelete(this.resolver, this.linkId, src.rel, this.viewDeps(), noSender))) { throw this.refused('削除'); }
                return { op: 'delete', path: src.rel, absPath: src.abs, kind: src.kind, trashed: true };
            }
            case 'import': {
                const src = this.entry(op.path, 'path');
                // 秘密の置き場のファイルは note に写さない: 取り込むもの自身はここで（書く前に断る）。一緒に写すもの（md の資産・HTML の参照先・
                // キャンバスのファイルのカード・フォルダの中身）は、書く共通の口（withAtomicWrites）が写す前に断る — fractal_tree の import と同じ
                assertNotSecretPath(path.join(this.realRoot, ...src.rel.split('/')), src.kind === 'dir' ? '取り込むフォルダ' : '取り込むファイル');
                await this.checkFolderLimit(src.rel, src.kind, '取り込み');
                const st = readStructure(this.noteDir);
                const beforeIds = new Set(Object.keys(st.items));
                const pl = treePlacement(st, { parentFolder: op.parentFolder, after: op.after, position: op.position ?? 'first' });
                const fm = new LinkedFolderNote(this.noteDir, this.linkId, this.root);
                fm.getStructure();
                const html: HtmlAssetOutcome[] = [];
                // 画面のフォルダビュー → ツリーのドラッグ（正典 copyLinkedEntryIntoTree — 複製。md は資産ごと・フォルダは中身ごと・canvas は画像ごと。
                // 画面と同じ引数 — 前は写した元を集める受け皿を渡し、md の画像を写せなかったときのリンクの書き換えが画面と違った。見直し 13）
                const r = await copyLinkedEntryIntoTree(fm, this.linkId, src.rel, pl.parentId, pl.index, this.moveDeps(), html);
                if (!r.ok) { throw this.refused('取り込み'); }
                this.html.push(...html);
                this.takeWarnings();
                const after = readStructure(this.noteDir);
                const itemIds = Object.keys(after.items).filter((id) => !beforeIds.has(id));
                return { op: 'import', path: src.rel, kind: src.kind, itemIds, parentFolderId: pl.parentId, outlineNotePath: after.outlineNotePath, contentHash: hashOfFile(after.outlineNotePath) };
            }
            default:
                throw new ToolError('INVALID', `知らない op です: ${String((op as { op?: unknown }).op)}`);
        }
    }

    /** 運べなかった参照の知らせ（attach と同じ言い方 — 操作ぶんをまとめて） */
    htmlWarnings(): string[] {
        const out: string[] = [];
        for (const { name, result: r } of this.html) {
            if (r.outside.length) { out.push(`${name} が参照している ${r.outside.length} 件はリンクしたフォルダの外にあるため運んでいません（URL はそのまま）。`); }
            if (r.missing.length) { out.push(`${name} が参照している ${r.missing.length} 件はファイルが見つからないため運んでいません（URL はそのまま）。`); }
            if (r.failed.length) { out.push(`${name} が参照している ${r.failed.length} 件をコピーできませんでした（URL はそのまま）。`); }
            if (r.truncated) { out.push(`${name} が参照しているファイルが多すぎるため、一部を運んでいません。`); }
        }
        return out;
    }
}

const noSender = { postMessage: () => undefined };

