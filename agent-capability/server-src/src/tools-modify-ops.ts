/**
 * tools-modify-ops.ts — fractal_modify のノードの細かい操作（spec 20261216-0102-mcp-remaining-parity D1 / D2 / D6 / ADR-0022）
 *
 * op: set-subtext・collapse / expand・indent / outdent・remove-image / move-image・remove-file・duplicate・split / merge・remove-canvas・paste。
 * 書く道は画面と同じ正典だけ（src/webview/outliner-model.js — 画面の outliner.js から切り出して画面も呼ぶ: setCollapsed・splitNode・
 * mergeWithPrevious・subtreePasteNodes → pasteNodes（Duplicate = 右クリックの Duplicate と同じ Cmd+C → Cmd+V の道）・takePasteTarget・
 * parsePasteText・insertPasteNodes・removeFile。前からの正典 updateSubtext・indentNode・outdentNode・removeImage・moveImage・removeCanvas）。
 * 実体を写すのは画面の host と同じ正典（paste-asset-handler の handlePageAssets・copyImageAssets・handleFileAsset・runMdIntoOutlinerPaste、
 * canvas-attachment の resolvePastedNodeCanvas、DB リンクは outline-relations-core の remapPastedOps → host の editRelationsReply）。
 * ここに残すのは引数を確かめ、正典の関数を画面と同じ並びで呼ぶ所だけ（L-20261027-mcp-mirror-drift — 手順を写さない）。
 *
 * 書き込みの決まりは fractal_canvas と同じ（D6）: expectedHash → CONFLICT・書く直前に読む（runWrite の中で loadOut）・tmp に書いて rename・
 * 失敗したら WriteJournal で戻す（写した page md・画像・添付・キャンバスも残さない）・一番上の引数も strict（server.mjs）・上限・dryRun。
 * 外す操作（remove-image・remove-file・remove-canvas・merge・空のノードへの paste）は、ほかの MCP の削除と同じく、外した実体のうち新しく
 * 孤児になったものだけを OS のゴミ箱へ（画面は Clean Unused Files に任せる — 中身の .out は画面と同じ）。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
// @ts-ignore — CJS の素の JS（webview と共用）。行の URL → [URL](URL)（画面の外の文字の貼り付けと同じ — OutlinerCell.convertUrlsToMarkdownLinks）
import outlinerCellCjs from '../../../src/webview/outliner-cell.js';
// @ts-ignore — CJS の素の JS（webview と共用）。貼ったノードの Gantt の依存関係の付け替え（remapGantt / renameDepsIn）
import outlinerGanttCjs from '../../../src/webview/outliner-gantt.js';
// @ts-ignore — CJS（webview と host と共用）。DB リンクの組の付け替え（remapPastedOps）
import relationsCoreCjs from '../../../src/shared/outline-relations-core.js';
import { copyImageAssets, handleFileAsset, handlePageAssets, runMdIntoOutlinerPaste } from '../../../src/shared/paste-asset-handler';
import type { HtmlAssetOutcome, MdPasteAssetReport } from '../../../src/shared/paste-asset-handler';
import { resolvePastedNodeCanvas } from '../../../src/shared/canvas-attachment';
import { resolveFilesDirForMd, resolveImagesDirForMd } from '../../../src/shared/flat-layout';
import { readRelations } from '../../../src/shared/outline-relations';
import { editRelationsReply, selfOutIdOf } from '../../../src/shared/outline-relations-host';
import { ToolError, assertInside, assertNotSecretPath, checkExpectedHash, lockNote, requireAbs, requireFile, requireNoteRoot } from './guard';
import { LoadedOut, MatchMode, Model, filesDirOf, imagesDirOf, loadOut, pagesDirOf, resolveNodeRef, saveOut } from './outdoc';
import { WriteCtx, runWrite } from './runtime';
import { HtmlDone, finish, htmlList, inNoteNames, withHtmlWarning } from './tools-write';
import { readStructure } from './notes';

type Json = Record<string, unknown>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const Cell: any = outlinerCellCjs;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const Gantt: any = outlinerGanttCjs;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const RelCore: any = relationsCoreCjs;

/** fractal_modify のノードの細かい操作（tools-write.ts の toolModify がここへ渡す） */
export const NODE_OPS = [
    'set-subtext', 'collapse', 'expand', 'indent', 'outdent', 'remove-image', 'move-image', 'remove-file',
    'duplicate', 'split', 'merge', 'remove-canvas', 'paste',
] as const;
export type NodeOp = typeof NODE_OPS[number];
export function isNodeOp(op: unknown): op is NodeOp { return (NODE_OPS as readonly string[]).includes(String(op)); }

/** サブテキストの上限（1 つの欄 10 万字 — fractal_canvas の文字の欄と同じ） */
export const MAX_SUBTEXT = 100_000;
/** paste の上限（文字 100 万字・ノード 2 万 — 画面で貼れる大きさ。超えたら INVALID で何も書かない） */
export const MAX_PASTE_TEXT = 1_000_000;
export const MAX_PASTE_NODES = 20_000;

export interface NodeOpArgs {
    note: string; target?: string; op: NodeOp; text?: string; index?: number; to?: number; offset?: number; mdSource?: string;
    dryRun?: boolean; expectedHash?: string; match?: MatchMode;
    [k: string]: unknown;
}

/** op ごとに使う欄（ほかの op の欄を渡したら INVALID — 綴り違い・取り違えを黙って捨てない） */
const COMMON = ['note', 'target', 'op', 'dryRun', 'expectedHash', 'match'];
const OP_FIELDS: Record<NodeOp, string[]> = {
    'set-subtext': ['text'], collapse: [], expand: [], indent: [], outdent: [],
    'remove-image': ['index'], 'move-image': ['index', 'to'], 'remove-file': [], duplicate: [],
    split: ['offset'], merge: [], 'remove-canvas': [], paste: ['text', 'mdSource'],
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyNode = any;

/** ノードが持つ実体（page md・画像・添付・キャンバス）の種類 — 無ければ空 */
function ownedAssets(n: AnyNode): string[] {
    if (!n) { return []; }
    const kinds: string[] = [];
    if (n.isPage && n.pageId) { kinds.push('ページ（page md）'); }
    if (Array.isArray(n.images) && n.images.length) { kinds.push('画像'); }
    if (n.filePath) { kinds.push('添付'); }
    if (typeof n.canvasId === 'string' && n.canvasId) { kinds.push('キャンバス'); }
    return kinds;
}

/**
 * 見直し 3: merge と、文字が空で子の無いノードを置き換える paste は、そのノードが実体（page md・画像・添付・キャンバス）を持つときは断る。
 * 画面は同じ操作で外れたファイルを残して Clean Unused Files に任せるが、MCP は外れた実体をゴミ箱へ移していた（page md の本文ごと — 文字が
 * 空のページのノードへの paste で消えた）。消すのは delete（dryRun で何がゴミ箱へ行くか見られる）とはっきり指定したときだけ
 */
function refuseIfOwnsAssets(n: AnyNode, nodeId: string, what: string, hint: string): void {
    const kinds = ownedAssets(n);
    if (!kinds.length) { return; }
    throw new ToolError('INVALID',
        `${what}、このノードは${kinds.join('・')}を持っているので断ります（外れた実体を黙って消さない — 画面は残して Clean Unused Files に任せる）。${hint}` +
        'ノードごと消すなら op: "delete"（実体はゴミ箱へ — dryRun で確かめられる）', { nodeId, owns: kinds });
}

function int(v: unknown, what: string, min: number, max: number): number {
    if (typeof v !== 'number' || !Number.isInteger(v)) { throw new ToolError('INVALID', `${what} は整数です（${JSON.stringify(v)}）`); }
    if (v < min || v > max) { throw new ToolError('INVALID', `${what} は ${min}〜${max} の整数です（${v}）`, { min, max }); }
    return v;
}

export async function toolModifyNodeOp(a: NodeOpArgs): Promise<Json> {
    const outPath = requireAbs(a.note, 'note');
    requireFile(outPath, 'note', '.out');
    const root = requireNoteRoot(outPath, 'note');
    if (a.target === undefined || a.target === '') { throw new ToolError('INVALID', `${a.op} には target（対象ノードの id か本文）が必要です`); }
    const allowed = new Set([...COMMON, ...OP_FIELDS[a.op]]);
    for (const k of Object.keys(a)) {
        if (a[k] !== undefined && !allowed.has(k)) { throw new ToolError('INVALID', `${k} は ${a.op} では使いません（${a.op} の欄: ${OP_FIELDS[a.op].join(' / ') || 'なし'}）`); }
    }
    if (a.op === 'set-subtext') {
        if (typeof a.text !== 'string') { throw new ToolError('INVALID', 'set-subtext には text（新しいサブテキスト。空 "" で消す）が必要です'); }
        if (a.text.length > MAX_SUBTEXT) { throw new ToolError('INVALID', `text は ${MAX_SUBTEXT} 字までです（${a.text.length} 字）`, { max: MAX_SUBTEXT }); }
    }
    let mdSource: string | undefined;
    if (a.op === 'paste') {
        if (typeof a.text !== 'string' || !a.text) { throw new ToolError('INVALID', 'paste には text（貼る md / 文字 — 行ごとにノードになる）が必要です'); }
        if (a.text.length > MAX_PASTE_TEXT) { throw new ToolError('INVALID', `text は ${MAX_PASTE_TEXT} 字までです（${a.text.length} 字）`, { max: MAX_PASTE_TEXT }); }
        if (a.mdSource !== undefined) {
            mdSource = requireAbs(a.mdSource, 'mdSource');
            requireFile(mdSource, 'mdSource');
            if (!/\.(md|markdown)$/i.test(mdSource)) { throw new ToolError('INVALID', `mdSource は .md ファイルです（${mdSource}）`); }
            // 秘密の置き場の md の参照は写さない（fractal_attach・fractal_add の md の取り込みと同じ関数 — 2026-12-15 レビュー 11）
            assertNotSecretPath(mdSource, 'mdSource');
        }
    }

    // 外す操作は、外した実体のうち新しく孤児になったものをゴミ箱へ（書く前に手段を確かめる — runWrite）。merge・paste は実体を持つノードを
    // 外さない（refuseIfOwnsAssets — 見直し 3）
    const destructive = a.op === 'remove-image' || a.op === 'remove-file' || a.op === 'remove-canvas';

    const out = await runWrite({ roots: [root], dryRun: a.dryRun, destructive }, { outPath, root, mdSource }, async (x, ctx) => {
        const lock = checkExpectedHash(x.outPath, a.expectedHash);
        const doc = loadOut(x.outPath);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const model = doc.model as any;
        const tid = resolveNodeRef(model, String(a.target), { match: a.match, what: 'target' });
        const run = new NodeOps(doc, x.root, ctx, tid, a, x.mdSource);
        const r = await run.apply();
        if (run.changed) { saveOut(doc); }
        return {
            op: a.op, absPath: x.outPath, nodeId: tid, ...r,
            ...(run.changed ? {} : { unchanged: true }),
            ...lockNote(lock),
        };
    });
    return finish(out, destructive);
}

class NodeOps {
    changed = false;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    private readonly model: any;
    constructor(private readonly doc: LoadedOut, private readonly root: string, private readonly ctx: WriteCtx, private readonly tid: string,
        private readonly a: NodeOpArgs, private readonly mdSource: string | undefined) {
        this.model = doc.model;
    }

    private get node(): AnyNode { return this.model.nodes[this.tid]; }

    private place(id: string): Json {
        const n = this.model.nodes[id];
        const sibs: string[] = n && n.parentId ? this.model.nodes[n.parentId].children : this.model.rootIds;
        return { parentId: n ? n.parentId ?? null : null, index: sibs.indexOf(id) };
    }

    async apply(): Promise<Json> {
        switch (this.a.op) {
            case 'set-subtext': return this.setSubtext();
            case 'collapse': case 'expand': return this.collapse(this.a.op === 'collapse');
            case 'indent': return this.indent();
            case 'outdent': return this.outdent();
            case 'remove-image': return this.removeImage();
            case 'move-image': return this.moveImage();
            case 'remove-file': return this.removeFile();
            case 'duplicate': return this.duplicate();
            case 'split': return this.split();
            case 'merge': return this.merge();
            case 'remove-canvas': return this.removeCanvas();
            case 'paste': return this.paste();
        }
        throw new ToolError('INVALID', `知らない op です: ${String(this.a.op)}`);
    }

    /** set-subtext — 画面のサブテキストの欄（OutlinerCell.closeSubtext → 正典 updateSubtext） */
    private setSubtext(): Json {
        const before = this.node.subtext || '';
        const text = String(this.a.text);
        if (before !== text) { this.model.updateSubtext(this.tid, text); this.changed = true; }
        return { before, after: this.node.subtext || '' };
    }

    /** collapse / expand — 画面の ▶ / ▼（正典 setCollapsed — 子の無いノードは折りたたまない） */
    private collapse(on: boolean): Json {
        if (!this.node.children || this.node.children.length === 0) {
            throw new ToolError('INVALID', '子の無いノードは折りたためません（画面にも ▶ が出ない）', { nodeId: this.tid });
        }
        this.changed = this.model.setCollapsed(this.tid, on);
        return { collapsed: !!this.node.collapsed, ...(this.changed ? {} : { note: on ? 'もう折りたたんでいます' : 'もう開いています' }) };
    }

    /** indent — 画面の Tab（正典 indentNode: 前の兄弟の子の末尾へ・前の兄弟を開く） */
    private indent(): Json {
        if (!this.model.indentNode(this.tid)) {
            throw new ToolError('INVALID', '前の兄弟が無いのでインデントできません（画面の Tab と同じ）', { nodeId: this.tid });
        }
        this.changed = true;
        return this.place(this.tid);
    }

    /** outdent — 画面の Shift+Tab（正典 outdentNode: 親の直後へ・後ろの兄弟を自分の子にする） */
    private outdent(): Json {
        const n = this.node;
        const parent = n.parentId ? this.model.nodes[n.parentId] : null;
        const following: string[] = parent ? parent.children.slice(parent.children.indexOf(this.tid) + 1) : [];
        if (!this.model.outdentNode(this.tid)) {
            throw new ToolError('INVALID', 'ルートのノードはアウトデントできません（画面の Shift+Tab と同じ）', { nodeId: this.tid });
        }
        this.changed = true;
        return { ...this.place(this.tid), ...(following.length ? { adoptedChildren: following } : {}) };
    }

    private images(): string[] { return Array.isArray(this.node.images) ? this.node.images : []; }

    /** remove-image — 画面の画像を選んで Delete（正典 removeImage）。外した画像は孤児になればゴミ箱へ */
    private removeImage(): Json {
        const imgs = this.images();
        if (!imgs.length) { throw new ToolError('INVALID', 'このノードに画像はありません', { nodeId: this.tid }); }
        const idx = int(this.a.index, 'index', 0, imgs.length - 1);
        const removed = imgs[idx];
        if (typeof removed === 'string' && removed && !/^[a-z][a-z0-9+.-]*:/i.test(removed)) {
            this.ctx.release(this.root, { refs: [path.resolve(this.doc.noteDir, removed)] });
        }
        this.model.removeImage(this.tid, idx);
        this.changed = true;
        return { removed, images: this.images().slice() };
    }

    /** move-image — 画面の画像の D&D（正典 moveImage）。to = 動かした後の位置（0 = 先頭） */
    private moveImage(): Json {
        const imgs = this.images();
        if (imgs.length < 2) { throw new ToolError('INVALID', '画像が 2 つ以上あるノードだけ並べ替えられます', { nodeId: this.tid }); }
        const from = int(this.a.index, 'index', 0, imgs.length - 1);
        const to = int(this.a.to, 'to', 0, imgs.length - 1);
        if (from !== to) {
            // 正典は「落とした所」（その画像の前 — 後ろへ動かすときは動かした後の位置 + 1）
            this.model.moveImage(this.tid, from, to > from ? to + 1 : to);
            this.changed = true;
        }
        return { images: this.images().slice(), ...(from === to ? { note: 'もうその位置です' } : {}) };
    }

    /** remove-file — 画面の右クリックの Remove File（正典 removeFile — 文字は残す）。外した添付は孤児になればゴミ箱へ */
    private removeFile(): Json {
        const fp = this.node.filePath;
        if (!fp) { throw new ToolError('INVALID', 'このノードに添付はありません', { nodeId: this.tid }); }
        this.ctx.release(this.root, { refs: [path.resolve(this.doc.noteDir, String(fp))] });
        this.model.removeFile(this.tid);
        this.changed = true;
        return { removedFilePath: fp };
    }

    /**
     * duplicate — 画面の右クリックの Duplicate（1 つのノード = そのノードと子孫 → 直後に。正典 subtreePasteNodes → pasteNodes: Cmd+C → Cmd+V
     * と同じ道 — page md は新しい pageId で中身ごと・画像・添付は新しい名前で・キャンバスは新しい id で写す。折りたたみ・checkbox・サブテキスト・
     * mindmap の色は運ばない — 画面と同じ）。実体を写すのは画面の Notes の host と同じ正典。同じ .out の DB リンクの組も新しいノードへ
     */
    private async duplicate(): Promise<Json> {
        const doc = this.doc;
        const clip = this.model.subtreePasteNodes(this.tid);
        if (!clip.length) { throw new ToolError('FAILED', '複製するノードを読めませんでした', { nodeId: this.tid }); }
        const outDir = doc.noteDir;
        const pagesDir = pagesDirOf(doc), imagesDir = imagesDirOf(doc), filesDir = filesDirOf(doc);
        for (const d of [pagesDir, imagesDir, filesDir]) { assertInside(this.root, d, 'page / 画像 / 添付の置き場（.out の pageDir / imageDir / fileDir）'); }
        const html: HtmlAssetOutcome[] = [];
        const fileHtml: HtmlDone[] = [];
        // 台帳の項目（キャンバスの id が台帳の id とぶつからないように — host は fileManager.getStructure().items。ここは読むだけ — 台帳を書かない）
        let items: Record<string, unknown> | null = null;
        const structureItems = (): Record<string, unknown> | null => {
            if (items === null) { try { items = readStructure(this.root).items as Record<string, unknown>; } catch { items = {}; } }
            return items;
        };
        const node = (id: string): AnyNode => this.model.nodes[id];
        const r = this.model.pasteNodes('', node(this.tid).parentId ?? null, this.tid, clip, {
            isCut: false, crossFile: false, insertAtStart: false, canCarryCanvas: true, gantt: Gantt,
            // host の handlePageAssetsCross（copy）: 新しい pageId で page md と画像を写す → updateNodeImages
            onPage: (pageId: string, newPageId: string, newNodeId: string, images: string[], cut: boolean) => {
                const res = handlePageAssets({
                    srcOutDir: outDir, srcPagesDir: pagesDir, destOutDir: outDir, destPagesDir: pagesDir,
                    pageId, newPageId: cut ? null : newPageId, nodeImages: images || [], sameDirSkip: cut, htmlResults: html,
                });
                node(newNodeId).images = Array.isArray(res.newNodeImages) ? res.newNodeImages.slice() : [];
            },
            // host の copyImagesCross（copy）: 新しい名前で画像を写す → updateNodeImages
            onImages: (images: string[], newNodeId: string) => {
                const res = copyImageAssets({ srcOutDir: outDir, srcPagesDir: pagesDir, destOutDir: outDir, destPagesDir: pagesDir, newNodeId, nodeImages: images });
                node(newNodeId).images = Array.isArray(res.newNodeImages) ? res.newNodeImages.slice() : [];
            },
            // host の handleCanvasAssetCross（正典 resolvePastedNodeCanvas）: 新しい id で写す → 違う id なら updateNodeCanvasId（null = 外す）
            onCanvas: (canvasId: string, newCanvasId: string, newNodeId: string, cut: boolean) => {
                const res = resolvePastedNodeCanvas({ srcOutDir: outDir, dstOutDir: outDir, canvasId, newCanvasId, isCut: cut, items: structureItems() });
                if (!res.changed) { return; }
                if (res.canvasId) { node(newNodeId).canvasId = res.canvasId; } else { this.model.removeCanvas(newNodeId); }
            },
            // host の handleFileAssetCross（copy）: 衝突は -1 -2 の名前で写す（HTML は参照先も）→ updateNodeFilePath
            onFile: (filePath: string, newNodeId: string, cut: boolean) => {
                const res = handleFileAsset({
                    srcOutDir: outDir, srcFileDir: filesDir, destOutDir: outDir, destFileDir: filesDir, filePath,
                    useCollisionSuffix: !cut, sameDirSkip: cut, destImageDir: imagesDir,
                });
                if (res.html) { fileHtml.push({ name: path.basename(String(filePath)), result: res.html }); }
                node(newNodeId).filePath = res.newFilePath || null;
            },
        });
        if (!r) { throw new ToolError('FAILED', '複製できませんでした', { nodeId: this.tid }); }
        this.changed = true;
        // 同じファイルへの貼り付けの DB リンクの組（画面の dbRelRemapPasted — 正典 remapPastedOps → host の正典 editRelationsReply。つながりを
        // 読めないとき・この .out がつながりの片側でないときは何もしない — 画面と同じ）
        const relCtx = { noteFolder: this.root, selfPath: doc.absPath, folders: [this.root] };
        let dbLinks: Json | null = null;
        const outId = selfOutIdOf(relCtx);
        if (outId) {
            const snap = readRelations(this.root);
            if (snap.status === 'ok') {
                const ops = RelCore.remapPastedOps(snap.data.relations, outId, r.idMap, false);
                if (ops.length) {
                    const rep = editRelationsReply(relCtx, ops);
                    if (!rep.ok) { throw new ToolError('FAILED', `DB リンクの組を複製できませんでした（outline.relations: ${String(rep.error || 'io')}）。何も変えていません`); }
                    dbLinks = { added: ops.length };
                }
            }
        }
        const htmlDone = inNoteNames([...html.map((h) => ({ name: h.name, result: h.result })), ...fileHtml]);
        return withHtmlWarning({
            nodeId: r.ids[0], sourceNodeId: this.tid, nodeIds: r.ids, idMap: { ...r.idMap },
            ...(dbLinks ? { dbLinks } : {}), ...htmlList(htmlDone),
        }, htmlDone, 'duplicate');
    }

    /** split — 画面の文中の Enter（正典 splitNode）。offset = text の何文字目で分けるか（0〜text の長さ） */
    private split(): Json {
        const text = String(this.node.text || '');
        const offset = int(this.a.offset, 'offset', 0, text.length);
        // サロゲートペア（絵文字など）の間では分けない（画面のカーソルもそこには置けない）
        if (offset > 0 && offset < text.length && /[\uD800-\uDBFF]/.test(text[offset - 1]) && /[\uDC00-\uDFFF]/.test(text[offset])) {
            throw new ToolError('INVALID', `offset ${offset} は 1 つの文字（絵文字など）の途中です`, { offset });
        }
        const r = this.model.splitNode(this.tid, offset);
        if (!r) { throw new ToolError('FAILED', '分けられませんでした', { nodeId: this.tid }); }
        this.changed = true;
        const res: Json = { kind: r.kind, nodeId: r.nodeId, sourceNodeId: this.tid, text: this.model.nodes[this.tid].text };
        if (r.kind === 'task') { res.note = '「- [ ] 」「- [x] 」で始まる行は Enter で分けずにタスクにします（画面と同じ）。印を外して checkbox を付けました'; }
        else { res.newText = this.model.nodes[r.nodeId].text; }
        return res;
    }

    /**
     * merge — 画面の行頭の Backspace（正典 mergeWithPrevious — 前 = 表示の順で 1 つ前のノード。文字を前のノードの後ろへ・子は前のノードへ・
     * 自分を消す。文字が空なら消す / 子を上げる）。前のノードが無い（先頭）は断る（画面の Backspace はそこでは「空なら消す」— 消すのは delete）。
     * 自分が実体（page md・画像・添付・キャンバス）を持つときも断る（結合すると外れる — refuseIfOwnsAssets）
     */
    private merge(): Json {
        const prev = this.model.getPreviousVisibleId(this.tid);
        if (!prev) { throw new ToolError('INVALID', '前のノードが無いので結合できません（先頭のノード。消すときは op: "delete"）', { nodeId: this.tid }); }
        refuseIfOwnsAssets(this.node, this.tid, '結合するとこのノードを消すので',
            '結合するなら先に外す（unpage・remove-image・remove-file・remove-canvas）。');
        const r = this.model.mergeWithPrevious(this.tid);
        if (!r) { throw new ToolError('FAILED', '結合できませんでした', { nodeId: this.tid }); }
        this.changed = true;
        return {
            kind: r.kind, intoNodeId: r.prevId, removedNodeId: this.tid,
            ...(r.kind === 'merged' ? { text: this.model.nodes[r.prevId].text, cursor: r.cursor } : {}),
            ...(r.kind === 'promoted' ? { promoted: r.promoted } : {}),
        };
    }

    /** remove-canvas — 画面の「キャンバスを外す」（正典 removeCanvas — ノードから外すだけ）。外したキャンバスは孤児になればゴミ箱へ（画像ごと） */
    private removeCanvas(): Json {
        const cid = this.model.getCanvasId(this.tid);
        if (!cid) { throw new ToolError('INVALID', 'このノードにキャンバスはありません', { nodeId: this.tid }); }
        const canvasPath = path.join(this.doc.noteDir, `${cid}.canvas`);
        if (fs.existsSync(canvasPath)) { this.ctx.release(this.root, { refs: [canvasPath] }); }
        this.model.removeCanvas(this.tid);
        this.changed = true;
        return { canvasId: cid, canvasPath };
    }

    /**
     * paste — 画面の貼り付けで md を行ごとにノードへ（入れる所は画面と同じ — 文字が空で子の無い target は置き換え・ほかは target の直後の
     * 兄弟。正典 takePasteTarget）。
     * - mdSource 無し: 外のアプリの文字の貼り付け（正典 parsePasteText → pasteNodes: タブ / 行頭の空白 2〜4 つ = 1 段・`- ` `* ` `1.` を外す・
     *   空の行は飛ばす・URL は [URL](URL)）。1 行でもノードにする
     * - mdSource あり: その md から範囲を写して貼るのと同じ（host の正典 runMdIntoOutlinerPaste — 画像・📎・サブページ・キャンバスの行は画像 /
     *   添付 / ページ / キャンバスのノードに、参照先はこの .out の置き場へ写す。写すのは mdSource のフォルダ・その images / files の中だけ）→
     *   正典 insertPasteNodes
     */
    private paste(): Json {
        const text = String(this.a.text);
        const before = new Set(Object.keys(this.model.nodes));
        const target = JSON.parse(JSON.stringify(this.node));
        const emptyLeaf = !String(target.text || '').trim() && !(target.children && target.children.length);
        // 置き換える空のノードが実体を持つなら断る（置き換えると外れる — 見直し 3。md の参照の写しより前に）
        if (emptyLeaf) {
            refuseIfOwnsAssets(target, this.tid, 'target は文字が空で子の無いノードなので貼ると置き換えますが',
                '置き換えずに直後へ貼るなら先に set-text で文字を付けるか、ほかのノードを target に。');
        }
        let replaced = false;
        let htmlDone: HtmlDone[] = [];
        if (this.mdSource === undefined) {
            const lines = (Model as unknown as { parsePasteText(t: string): unknown[] }).parsePasteText(text);
            if (!lines.length) { throw new ToolError('INVALID', '貼る行がありません（空の行だけ）'); }
            if (lines.length > MAX_PASTE_NODES) { throw new ToolError('INVALID', `ノードは 1 回に ${MAX_PASTE_NODES} 個までです（${lines.length} 行）`, { max: MAX_PASTE_NODES }); }
            const pt = this.model.takePasteTarget(this.tid);
            replaced = !!pt.replaced;
            const r = this.model.pasteNodes(text, pt.parentId ?? null, pt.afterId, null, {
                insertAtStart: pt.insertAtStart, convertText: (s: string) => Cell.convertUrlsToMarkdownLinks(s),
            });
            if (!r) { throw new ToolError('INVALID', '貼る行がありません'); }
        } else {
            const doc = this.doc;
            const pagesDir = pagesDirOf(doc), imagesDir = imagesDirOf(doc), filesDir = filesDirOf(doc);
            for (const d of [pagesDir, imagesDir, filesDir]) { assertInside(this.root, d, 'page / 画像 / 添付の置き場（.out の pageDir / imageDir / fileDir）'); }
            const md = this.mdSource;
            const sourceContext = { imageDir: resolveImagesDirForMd(md), fileDir: resolveFilesDirForMd(md), mdDir: path.dirname(md) };
            const report: MdPasteAssetReport = { copied: [], copyFailed: [], skipped: [] };
            const html: HtmlAssetOutcome[] = [];
            const r = runMdIntoOutlinerPaste({
                mdText: text, sourceContext, isCut: false,
                destOutDir: doc.noteDir, destPagesDir: pagesDir, destImagesDir: imagesDir, destFilesDir: filesDir,
                htmlResults: html, restrictSourceRoots: [sourceContext.mdDir, sourceContext.imageDir, sourceContext.fileDir], report,
            });
            // 写したもの（md・HTML から指したファイル）に秘密の置き場のものがあれば断る（写したものは runWrite が記録から消す）
            for (const p of report.copied) { assertNotSecretPath(p, `${path.basename(md)} の中から参照したファイル`); }
            for (const h of html) { for (const p of h.result.copied || []) { assertNotSecretPath(p, `${path.basename(md)} の中から参照したファイル`); } }
            if (!r.nodes.length) { throw new ToolError('INVALID', '貼る行がありません（空の行だけ）'); }
            if (r.nodes.length > MAX_PASTE_NODES) { throw new ToolError('INVALID', `ノードは 1 回に ${MAX_PASTE_NODES} 個までです（${r.nodes.length} 行）`, { max: MAX_PASTE_NODES }); }
            replaced = emptyLeaf;
            if (!this.model.insertPasteNodes(this.tid, r.nodes)) { throw new ToolError('INVALID', '貼る行がありません'); }
            htmlDone = inNoteNames(html.map((h) => ({ name: h.name, result: h.result })));
        }
        this.changed = true;
        const created = Object.keys(this.model.nodes).filter((id) => !before.has(id));
        const res: Json = {
            nodeIds: created, ...(replaced ? { replacedNodeId: this.tid } : {}),
            ...(this.mdSource ? { mdSource: this.mdSource } : {}), ...htmlList(htmlDone),
        };
        return withHtmlWarning(res, htmlDone, 'attach');   // 📎 の HTML の参照先（md の貼り付けと同じく md のフォルダの中だけ）
    }
}
