/**
 * tools-database.ts — fractal_database（Outliner の .out の Database の列・セル・選択肢・ガントチャート・DB リンクを書く —
 * spec 20261215-2351-mcp-database-gantt / ADR-0022）
 *
 * - D1: 書く道は画面と同じ正典の関数だけ: 列・セル・選択肢 = OutlinerModel.DatabaseCore（src/webview/outliner-model.js — 画面の outliner.js の
 *   表も同じ関数を呼ぶ）、ガントチャート = OutlinerGantt.ops（src/webview/outliner-gantt.js — 欄のドラッグ・右クリック・「使う列」・目盛りも同じ関数）と
 *   日付のセルの後ろの押し方 OutlinerGantt.pushAfterDateEdit、DB リンク = host の正典 outline-relations-host（画面の頼みに答える関数 —
 *   createRelationReply / editRelationsReply / deleteRelationReply）と OutlineRelationsCore（セルの付け外し cellEditOps・作った列の形
 *   columnsForNewRelation・id の作り方 newId）。ここに残すのは引数を読んで確かめ、正典の関数を呼ぶ所だけ（呼び出しの並びを写さない —
 *   L-20261027-mcp-mirror-drift）
 * - D2: ops は順に全部通すか何も書かない（この .out・相手の .out・outline.relations — どれかが失敗したら runWrite の WriteJournal が書いたものを
 *   戻す）。新しい列・選択肢に ref を付けると、後の op から "$名前" で指せる。dryRun は Notes フォルダの写しの上で同じ処理
 * - D3: expectedHash → CONFLICT・tmp に書いて rename（runWrite の withAtomicWrites / atomicWriteFile）・note の中だけ（requireNoteRoot）。
 *   outline.relations は正典 commitRelations（書く直前に読み直して 3-way）だけが書く
 * - D5: 日付を変えたときの後ろのタスクの押し方・自動の親の日付は画面と同じ正典（previewDates / previewFrame / previewGroup → commitPreview・
 *   保存のたびの GanttCore.applyAutoParents）。依存の輪・親子は断る（checkLink — 画面と同じ）
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
// @ts-ignore — CJS の素の JS（webview と共用。module.exports = Model — DatabaseCore・GanttCore を持つ）
import OutlinerModelCjs from '../../../src/webview/outliner-model.js';
// @ts-ignore — CJS の素の JS（webview と共用。module.exports = OutlinerGantt — ops・pushAfterDateEdit・prepareColumns を持つ）
import OutlinerGanttCjs from '../../../src/webview/outliner-gantt.js';
// @ts-ignore — CJS の素の JS（webview・host と共用）。DB リンクのつながりの正典
import relCoreCjs from '../../../src/shared/outline-relations-core.js';
// @ts-ignore — CJS の素の JS（webview と共用）。In-App リンク（fractal://）の作り方
import inAppLinkCjs from '../../../src/shared/inapp-link-utils.js';
import { readRelations, outPathOf, readOutSummary } from '../../../src/shared/outline-relations';
import { createRelationReply, deleteRelationReply, editRelationsReply, RELATION_COLUMN_WIDTH } from '../../../src/shared/outline-relations-host';
import type { RelationsHostCtx } from '../../../src/shared/outline-relations-host';
import { ToolError, assertInside, atomicWriteFile, checkExpectedHash, hashOfBuffer, lockNote, requireAbs, requireFile, requireNoteRoot } from './guard';
import { LoadedOut, MatchMode, loadOut, resolveNodeRef, serializeOut } from './outdoc';
import { readStructure, resolveTreeItem } from './notes';
import { WriteCtx, runWrite } from './runtime';
import { finish } from './tools-write';

type Json = Record<string, unknown>;
// 正典（素の JS）。使う関数の形は outliner-model.js（DatabaseCore・GanttCore）・outliner-gantt.js（ops）・outline-relations-core.js の JSDoc のとおり
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const Model: any = OutlinerModelCjs;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const DB: any = Model.DatabaseCore;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const GC: any = Model.GanttCore;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const G: any = OutlinerGanttCjs;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const Rel: any = relCoreCjs;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const InAppLink: any = inAppLinkCjs;

/** 1 回に受ける op の数の上限（誤った大量の op で止まらないため — fractal_canvas と同じ） */
export const MAX_DATABASE_OPS = 1000;
/**
 * 1 回の呼び出しの値の上限（超えたら INVALID とわけを返して何も書かない）: 列の名前 200 字（DB リンク列の名前の上限 — outline-relations-host と
 * 同じ）・文字のセル 10 万字・選択肢の名前 200 字・列の幅 1 万 px・呼び出しの後の列の数 500・1 つの列の選択肢 1000（前からそれより多い .out は、
 * 増やさなければ書ける）・1 回につなぐ・外すノード 1 万（画面の貼り付けの上限と同じ）・ずらす日数 ±36600（100 年）
 */
export const MAX_COLUMN_NAME = 200;
export const MAX_CELL_TEXT = 100_000;
export const MAX_OPTION_LABEL = 200;
export const MAX_COLUMN_WIDTH_PX = 10_000;
export const MAX_COLUMNS = 500;
export const MAX_OPTIONS = 1000;
export const MAX_LINK_TARGETS = 10_000;
export const MAX_SHIFT_DAYS = 36_600;
/** ref の名前（"$名前" で指す — fractal_canvas と同じ） */
const REF_RE = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * fractal_database の tool の説明（server.mjs が登録に使う — D7。tools/list を毎回読むので、欄の意味はここと references/database.md に 1 回だけ）
 */
export const DATABASE_TOOL_DESCRIPTION = [
    'Outliner（.out）の Database（列・セル・選択肢）・ガントチャート（日付・依存関係・親の状態・担当者・欄の設定）・DB リンク（つながりの列・相手のノードの付け外し）を書く。画面と同じ正典の関数を通るので、画面で同じ操作をしたのと同じ中身になる（列の id・幅・選択肢の色の順・後ろのタスクの押し方・自動の親の日付・相手の .out の逆向きの列）。詳しくは skill の references/database.md（fractal_structure の §4 も）。',
    'ガントの列（開始日・終了日・担当者）がまだ無い .out に日付・依存関係・担当者を書くとき・欄を出すときは、先に {op:"gantt",columnNames:{start:"開始日",end:"終了日",assignee:"担当者"}}（ユーザーの言語の名前）を置く — 画面は表示の言語の名前で列を足すが、MCP は言語が分からないので、渡さなければ英語（Start date / End date / Assignee）になる。',
    '対象: path = .out の絶対パス（fractal_get / fractal_resolve の absPath）。ops は順に全部当てるか何も書かない（1 つでも失敗したら .out・相手の .out・outline.relations のどれも変えず、error.opIndex にその番号）。一番上の欄も綴りの違うもの（dryrun など）は断る。expectedHash に .out の contentHash。dryRun で書かずに結果だけ（contentHash は返さない）。返り値: contentHash（次の expectedHash）・refs（ref → 付いた id）・columns（added / changed / removed）・results（op ごと — changed・moved（後ろへ押したノード）・clamped）・changed / created（書いた・作ったファイルと contentHash — 相手の .out・outline.relations も。初めて作った outline.relations は created）。',
    'ノード（node・from・to・DB リンクの targets）はノードの id か本文（既定は完全一致・match で prefix / contains — DB リンクの相手のノードと相手の .out（target）にも効く。曖昧なら AMBIGUOUS）。列（column・before・after）は列の id・名前・"$ref"。選択肢（option）は id・名前（#タグの形にそろえて比べる）・"$ref"。名前・id が "$" で始まる列・選択肢は "$$" で書く（"$$price" = 名前 "$price" の列 — "$price" は ref）。日付は YYYY-MM-DD（Date & Time の列は YYYY-MM-DDTHH:MM — set-cell は時刻を省くと 00:00）。',
    'op（欄）: add-column（type: text|multiselect|date|datetime・name・before / after（その列の左 / 右 — 省くと末尾）・ref。幅は 200）/ update-column（column・name・width（最小 120）・hidden（DB リンク列だけ）・before / after（並べ替え — outline の列はいつも先頭））/ remove-column（column — 値も消える。outline の列・ガントの欄を出している間の開始日・終了日の列は消せない。DB リンク列は remove-link-column）',
    '/ set-cell（node・column・value（文字・日付・選択肢は名前か id の並び — 1 つずつが選択肢の名前。文字 1 つなら画面の貼り付けと同じく空白・「,」「、」で区切る・DB リンク列は相手のノードの並び）・create（無い選択肢を作る — 画面の一覧の「+ Create」）。ガントの開始日・終了日の列に書くと後ろのタスクを押し、親なら独立になる — 表に打つのと同じ。空の value は clear-cell と同じ）/ clear-cell（node・column）/ add-option（column・label・ref — 色は作った順に red orange yellow green blue purple pink zinc）/ update-option（column・option・label・color）/ remove-option（column・option — どのセルからも外れる）',
    '/ gantt（show（データベースモードの表の右に欄を出す — 開始日・終了日・担当者の列が無ければ足す。同じ名前の列があればそれ）・scale（day|week|month）・start / end（Date / Date & Time の列）・assignee（選択肢の列か null = なし）・columnNames { start, end, assignee }（新しく足す列の名前 — 既定は英語 Start date / End date / Assignee。画面は表示の言語なので、ユーザーの言語に合わせるなら渡す））',
    '/ set-dates（node・start / end（省いた方は今のまま。親は枠 — 独立になる。Date & Time の列は時刻も YYYY-MM-DDTHH:MM — 省くと今の時刻のまま）か days（ずらす日数 — 親は子と一緒に。前のタスクの終わりより前へは行かない: clamped）— どちらも後ろのタスクを重ならないように押す）/ clear-dates（node — 葉は日付を消す（依存関係は残る）・独立の親は自動に戻す）/ parent-mode（node・mode: auto（子に合わせる）| independent（この日付で独立）| widen（枠を子に合わせて広げる）| align-start | align-end（子の端を親に合わせる））',
    '/ add-dep（from・to — from が終わったら to を始める。輪・親と子は断る）/ remove-dep（from・to）/ assign（node・assignees（担当者の名前の並び — [] で外す。文字 1 つなら set-cell と同じく区切る）・create）',
    '/ link-column（name・target（同じ note の .out — ツリーの項目の id / 題 / 絶対パス。自分自身もよい）・before / after・ref — 相手の .out に逆向きの列（同じ名前）ができ、自分自身なら同じ .out に 2 列）/ link・unlink（column・node・targets（相手の .out のノードの id か本文の並び））/ remove-link-column（column — つながりごと消す: 相手の逆向きの列と組も。つながりの切れた列・古い形の列はこの列だけ）。DB リンクの組は note の outline.relations（正典の関数だけが書く — 直接書かない）。古い形（1.4.3-rc.14〜17）の DB リンク列は Fractal で開くと新しい形に移る（移すまでは読むだけ）。',
    'ガントの列がまだ無い .out で日付・依存・担当を書くと、欄を出したとき・画面でバーをつないだときと同じ列（開始日・終了日・担当者 — 名前は columnNames、無ければ英語）ができる。上限（超えたら INVALID）: ops 1000・列の名前 200 字・文字のセル 10 万字・選択肢の名前 200 字・幅 1 万 px・列 500 本・1 列の選択肢 1000・つなぐノード 1 万・days ±36600。',
    '例 — 状態の列と選択肢: ops [{op:"add-column",ref:"st",type:"multiselect",name:"状態"},{op:"add-option",column:"$st",label:"未着手"},{op:"add-option",column:"$st",label:"進行中"},{op:"add-option",column:"$st",label:"完了"},{op:"set-cell",node:"設計",column:"$st",value:["進行中"]}]。日付と依存: [{op:"gantt",show:true,columnNames:{start:"開始日",end:"終了日",assignee:"担当者"}},{op:"set-dates",node:"設計",start:"2026-12-20",end:"2026-12-27"},{op:"add-dep",from:"設計",to:"実装"}]。DB リンク: [{op:"link-column",ref:"cu",name:"顧客",target:"顧客"},{op:"link",column:"$cu",node:"案件 A",targets:["A 社"]}]。',
    'エラーの code: CONFLICT（読んだ後に変わった — fractal_get で読み直す）/ NOT_FOUND / AMBIGUOUS / INVALID（引数・画面でもできない操作 — 輪になる依存・消せない列・古い形の DB リンク列への書き込みなど）/ OUTSIDE_NOTES / FAILED（書けなかった — 書いたものは記録から戻す。書いた後にほかで変わったなどで戻せなかったファイルは error.rollbackFailed にパスとわけ）。',
].join('\n');

// ═══════════════════════════════════════════════════════════════════════════
// 引数
// ═══════════════════════════════════════════════════════════════════════════

export interface DatabaseArgs {
    path?: string;
    match?: MatchMode;
    expectedHash?: string;
    dryRun?: boolean;
    ops?: DatabaseOp[];
}
// op の欄は server.mjs の zod（database-schema.ts）が検査した形
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type DatabaseOp = { op: string; [k: string]: any };

// ═══════════════════════════════════════════════════════════════════════════
// 入口
// ═══════════════════════════════════════════════════════════════════════════

export async function toolDatabase(a: DatabaseArgs): Promise<Json> {
    const ops = Array.isArray(a.ops) ? a.ops : [];
    const outPath = requireAbs(a.path, 'path');
    requireFile(outPath, 'path', '.out');
    if (!ops.length) { throw new ToolError('INVALID', 'ops が空です（何を変えるかを ops に並べてください）'); }
    if (ops.length > MAX_DATABASE_OPS) { throw new ToolError('INVALID', `ops は 1 回に ${MAX_DATABASE_OPS} 個までです（${ops.length} 個）`); }
    const refNames = new Set<string>();
    ops.forEach((op, i) => {
        if (op.ref === undefined) { return; }
        const n = op.ref;
        if (typeof n !== 'string' || !REF_RE.test(n)) { throw opError(i, op, new ToolError('INVALID', `ref は英数字・_・- の 1〜64 文字にしてください（${JSON.stringify(n)}）`)); }
        if (refNames.has(n)) { throw opError(i, op, new ToolError('INVALID', `ref "${n}" が 2 回あります（ref は 1 回の呼び出しの中で 1 つずつ）`)); }
        refNames.add(n);
    });
    const root = requireNoteRoot(outPath, 'path');

    const out = await runWrite({ roots: [root], dryRun: a.dryRun }, { outPath, root }, async (x, ctx) => {
        const lock = checkExpectedHash(x.outPath, a.expectedHash);
        assertInside(x.root, x.outPath, '.out');
        const raw = fs.readFileSync(x.outPath, 'utf8');
        const doc = loadOut(x.outPath);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const model: any = doc.model;
        const beforeCols = columnsSnapshot(model);
        const capColumns = Math.max(MAX_COLUMNS, Array.isArray(model.columns) ? model.columns.length : 0);
        const capOptions = new Map<string, number>();
        for (const c of (Array.isArray(model.columns) ? model.columns : [])) {
            if (c && Array.isArray(c.options)) { capOptions.set(String(c.id), Math.max(MAX_OPTIONS, c.options.length)); }
        }
        const run = new DatabaseOps(doc, { outPath: x.outPath, root: x.root, ctx, match: a.match });
        for (let i = 0; i < ops.length; i++) {
            try {
                // 画面は操作のたびに、その前の undo の snapshot（serialize）で自動の親の日付を子から書き直す（GanttCore.applyAutoParents）。
                // 1 回の呼び出しに並べた op も 1 つずつの操作と同じ中身にする（ガントの列を替える前の列に、その時の自動の親の日付が残る — 画面と同じ）
                GC.applyAutoParents(model);
                await run.apply(ops[i], i);
                const cols = Array.isArray(model.columns) ? model.columns : [];
                if (cols.length > capColumns) {
                    throw new ToolError('INVALID', `列は ${capColumns} 本までです（この op の後で ${cols.length} 本）`, { columns: cols.length, max: capColumns });
                }
                for (const c of cols) {
                    const cap = capOptions.get(String(c && c.id)) ?? MAX_OPTIONS;
                    if (c && Array.isArray(c.options) && c.options.length > cap) {
                        throw new ToolError('INVALID', `1 つの列の選択肢は ${cap} 個までです（「${c.name || c.id}」に ${c.options.length} 個）`, { column: c.id, options: c.options.length, max: cap });
                    }
                }
            } catch (e) {
                throw opError(i, ops[i], e);
            }
        }
        // この .out は変えたときだけ書く（DB リンクの組の付け外しだけなら outline.relations だけ — 画面と同じく .out は書かない）
        let text = raw;
        if (run.outChanged) {
            text = serializeOut(doc.model, doc.original);
            if (text !== raw) { atomicWriteFile(x.outPath, text); }
        }
        return {
            op: 'database', absPath: x.outPath, noteDir: x.root,
            // dryRun は写しの上の中身 — その hash は本物の expectedHash に使えない（使うと必ず CONFLICT）ので返さない
            ...(ctx.dryRun ? {} : { contentHash: hashOfBuffer(text) }),
            refs: run.refs,
            columns: changedColumns(beforeCols, columnsSnapshot(model)),
            results: run.results,
            ...(run.relationsChanged ? { relationsChanged: true } : {}),
            ...lockNote(lock),
            hint: ctx.dryRun
                ? 'dryRun — 書いていません（contentHash は返しません。新しい列・選択肢の id も本番では別の値）。書くときは dryRun を外して同じ ops を送り、expectedHash には今の contentHash（fractal_get）を付ける。'
                : '続けて書くときは contentHash を expectedHash に（相手の .out・outline.relations は changed の contentHash）。中身は fractal_get（absPath）で読める。',
        };
    });
    return finish(out);
}

/** op の失敗を「どの op か」付きにする（ToolError は code のまま。ほかは FAILED） */
function opError(i: number, op: DatabaseOp, e: unknown): ToolError {
    const label = `ops[${i}]（${String(op && op.op)}）`;
    if (e instanceof ToolError) {
        if (e.details && e.details.opIndex !== undefined) { return e; }
        return new ToolError(e.code, `${label}: ${e.message}`, { ...e.details, opIndex: i, op: op && op.op });
    }
    return new ToolError('FAILED', `${label}: ${String((e as Error)?.message || e)}`, { opIndex: i, op: op && op.op });
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function columnsSnapshot(model: any): Map<string, string> {
    const m = new Map<string, string>();
    for (const c of (Array.isArray(model.columns) ? model.columns : [])) { if (c && c.id !== undefined) { m.set(String(c.id), JSON.stringify(c)); } }
    return m;
}
/** 前と後の列の id（added / changed / removed）と、列の並びが変わったか */
function changedColumns(before: Map<string, string>, after: Map<string, string>): Json {
    const added = [...after.keys()].filter((k) => !before.has(k));
    const removed = [...before.keys()].filter((k) => !after.has(k));
    const changed = [...after.keys()].filter((k) => before.has(k) && before.get(k) !== after.get(k));
    const bOrder = [...before.keys()].filter((k) => after.has(k)).join('\u0000');
    const aOrder = [...after.keys()].filter((k) => before.has(k)).join('\u0000');
    return { added, changed, removed, ...(bOrder !== aOrder ? { reordered: true } : {}) };
}

// ═══════════════════════════════════════════════════════════════════════════
// op を当てる
// ═══════════════════════════════════════════════════════════════════════════

/** ref の形（"$名前"）か。"$$" で始まる値は ref でない（頭の "$" 1 つを外した名前・id — 名前が "$" で始まる列・選択肢） */
function isRefLike(v: string): boolean {
    return v.length > 1 && v.startsWith('$') && !v.startsWith('$$');
}
/** "$$名前" → "$名前"（それ以外はそのまま） */
function unescapeDollar(v: string): string {
    return v.startsWith('$$') ? v.slice(1) : v;
}

/** ガントの列の役（OutlinerGantt の ROLE_KEYS）の名前 */
const ROLE_NAMES: Record<string, string> = { start: '開始日', end: '終了日', assignee: '担当者' };

class DatabaseOps {
    // ref の名前 → id（prototype の無い表 — "__proto__" などの名前も黙って消さない）
    readonly refs: Record<string, string> = Object.create(null);
    private readonly refKinds: Record<string, 'column' | 'option'> = Object.create(null);
    /** 選択肢の ref → その列の id */
    private readonly refOptionColumn: Record<string, string> = Object.create(null);
    readonly results: Json[] = [];
    /** この .out の model を変えた（終わりに書く） */
    outChanged = false;
    /** outline.relations か相手の .out を書いた */
    relationsChanged = false;
    /** ガントが新しく足す列の名前（gantt の columnNames — この呼び出しの間。既定は英語 — 画面は表示の言語） */
    private labels: { start?: string; end?: string; assignee?: string } = {};
    /** 相手の .out（読むだけ — DB リンクの相手のノードを引く） */
    private readonly others = new Map<string, LoadedOut>();

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    constructor(private readonly doc: LoadedOut, private readonly env: { outPath: string; root: string; ctx: WriteCtx; match?: MatchMode }) {}

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    private get model(): any { return this.doc.model; }
    private get selfOutId(): string { return path.basename(this.env.outPath).replace(/\.out$/i, ''); }

    async apply(op: DatabaseOp, i: number): Promise<void> {
        switch (op.op) {
            case 'add-column': return this.addColumn(op, i);
            case 'update-column': return this.updateColumn(op, i);
            case 'remove-column': return this.removeColumn(op, i);
            case 'set-cell': return this.setCell(op, i);
            case 'clear-cell': return this.clearCell(op, i);
            case 'add-option': return this.addOption(op, i);
            case 'update-option': return this.updateOption(op, i);
            case 'remove-option': return this.removeOption(op, i);
            case 'gantt': return this.gantt(op, i);
            case 'set-dates': return this.setDates(op, i);
            case 'clear-dates': return this.clearDates(op, i);
            case 'parent-mode': return this.parentMode(op, i);
            case 'add-dep': return this.addDep(op, i);
            case 'remove-dep': return this.removeDep(op, i);
            case 'assign': return this.assign(op, i);
            case 'link-column': return this.linkColumn(op, i);
            case 'link': return this.link(op, i, true);
            case 'unlink': return this.link(op, i, false);
            case 'remove-link-column': return this.removeLinkColumn(op, i);
        }
        throw new ToolError('INVALID', `知らない op です: ${String(op.op)}`);
    }

    // ── 引く（列・選択肢・ノード・ref） ──

    private setRef(name: unknown, kind: 'column' | 'option', id: string, columnId?: string): void {
        if (typeof name !== 'string' || !name) { return; }
        this.refs[name] = id;
        this.refKinds[name] = kind;
        if (kind === 'option' && columnId) { this.refOptionColumn[name] = columnId; }
    }
    /** "$名前" の ref（その種類の — 違う種類なら INVALID）。ref でなければ null。"$$" で始まる値は ref でなく、頭の "$" 1 つを外した名前・id */
    private refOf(v: string, kind: 'column' | 'option', what: string): string | null {
        if (!isRefLike(v)) { return null; }
        const name = v.slice(1);
        if (!Object.prototype.hasOwnProperty.call(this.refs, name)) { return null; }
        if (this.refKinds[name] !== kind) { throw new ToolError('INVALID', `${what}「${v}」は ${this.refKinds[name] === 'column' ? '列' : '選択肢'}の ref です`); }
        return this.refs[name];
    }

    /**
     * 列（id・"$ref"・名前 — 名前は完全一致で 1 つだけ。2 つ以上は AMBIGUOUS）。名前・id が "$" で始まる列は "$$" で書く（"$$price" = 名前
     * "$price" の列 — "$price" は ref）
     */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    private column(v: unknown, what = 'column'): any {
        const s = String(v ?? '');
        const ref = this.refOf(s, 'column', what);
        const cols: Json[] = Array.isArray(this.model.columns) ? this.model.columns : [];
        if (ref !== null) {
            const c = DB.columnById(this.model, ref);
            if (!c) { throw new ToolError('NOT_FOUND', `${what}「${s}」の列はもうありません（前の op で消した）`, { ref: s }); }
            return c;
        }
        if (isRefLike(s) && !DB.columnById(this.model, s)) {
            throw new ToolError('NOT_FOUND', `${what}「${s}」: その ref はまだありません（ref はその op より前の op で付けたものだけ指せる。名前が "$" で始まる列は "$${s}" と書く）`, { ref: s });
        }
        const lit = unescapeDollar(s);
        const byId = DB.columnById(this.model, s) || DB.columnById(this.model, lit);
        if (byId) { return byId; }
        const byName = cols.filter((c) => c && typeof c.name === 'string' && c.name.trim() === lit.trim());
        if (byName.length === 1) { return byName[0]; }
        const view = (c: Json) => ({ id: c.id, name: c.name, type: c.type });
        if (byName.length > 1) {
            throw new ToolError('AMBIGUOUS', `${what}「${s}」という名前の列が ${byName.length} 本あります。candidates の id で指定してください`, { ref: s, candidates: byName.map(view) });
        }
        throw new ToolError('NOT_FOUND', `${what}「${s}」の列がこの .out にありません（fractal_get の columns の id か名前）`, { ref: s, columns: cols.filter(Boolean).map(view) });
    }

    /** 選択肢の列（multiselect） */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    private multiselectColumn(v: unknown, what = 'column'): any {
        const c = this.column(v, what);
        if (c.type !== 'multiselect') { throw new ToolError('INVALID', `${what}「${c.name || c.id}」は選択肢（multiselect）の列ではありません（${String(c.type)}）`); }
        return c;
    }

    /**
     * 選択肢（id・"$ref"・名前 — 名前はタグの形にそろえて大文字小文字を区別せずに — 画面の貼り付けと同じ正典 findOptionByLabel）。"$$" で始まる値は
     * 頭の "$" 1 つを外した名前・id（列と同じ）
     */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    private option(col: any, v: unknown, what = 'option'): any {
        const s = String(v ?? '');
        const ref = this.refOf(s, 'option', what);
        if (ref !== null) {
            const o = DB.findOptionById(col, ref);
            if (!o) { throw new ToolError('NOT_FOUND', `${what}「${s}」はこの列（${col.name || col.id}）の選択肢ではありません（もう消した・別の列の ref）`, { ref: s }); }
            return o;
        }
        const lit = unescapeDollar(s);
        const o = DB.findOptionById(col, s) || DB.findOptionById(col, lit) || (isRefLike(s) ? null : DB.findOptionByLabel(col, lit));
        if (!o) {
            if (isRefLike(s)) {
                throw new ToolError('NOT_FOUND', `${what}「${s}」: その ref はまだありません（ref はその op より前の op で付けたものだけ指せる。名前が "$" で始まる選択肢は "$${s}" と書く）`, { ref: s });
            }
            throw new ToolError('NOT_FOUND', `${what}「${s}」は列「${col.name || col.id}」の選択肢にありません`, {
                ref: s, options: (Array.isArray(col.options) ? col.options : []).map((x: Json) => ({ id: x.id, label: x.label })),
            });
        }
        return o;
    }

    private node(v: unknown, what = 'node'): string {
        return resolveNodeRef(this.model, String(v ?? ''), { match: this.env.match, what });
    }

    /** 新しい列の置き場（before = その列の左・after = その列の右 — 画面の列のメニューの「左に・右に挿入」。無ければ末尾 = -1） */
    private insertIndex(op: DatabaseOp): number {
        if (op.before !== undefined && op.after !== undefined) { throw new ToolError('INVALID', 'before と after はどちらか 1 つ'); }
        if (op.after !== undefined) { return DB.columnIndexOf(this.model, this.column(op.after, 'after').id) + 1; }
        if (op.before !== undefined) {
            const c = this.column(op.before, 'before');
            if (c.type === 'outliner') { throw new ToolError('INVALID', 'outline の列の左には置けません（outline の列はいつも先頭 — 画面と同じ）'); }
            return DB.columnIndexOf(this.model, c.id);
        }
        return -1;
    }

    private text(v: unknown, what: string, max: number): string {
        const s = String(v ?? '');
        if (s.length > max) { throw new ToolError('INVALID', `${what} は ${max} 字までです（${s.length} 字）`, { max, length: s.length }); }
        return s;
    }

    private name(v: unknown, what = 'name'): string {
        const s = this.text(v, what, MAX_COLUMN_NAME).trim();
        if (!s) { throw new ToolError('INVALID', `${what} が空です`); }
        return s;
    }

    /** ガントの操作の hooks（列を足したら outline の列も先頭に — 画面の ensureOutlineColumn = Database Mode の ensureColumnsForTable） */
    private hooks(): Json {
        return { ensureOutlineColumn: () => DB.ensureColumnsForTable(this.model) };
    }
    private ganttState(): Json {
        return G.ops.stateOf(this.model, { labels: this.labels });
    }
    /**
     * set-dates の日付: YYYY-MM-DD か、時刻付き（YYYY-MM-DDTHH:MM / YYYY-MM-DD HH:MM — Date & Time の列に書く。Date の列は日付だけ — 画面の
     * 貼り付けと同じ）。{ day（日の番号）, time（'HH:MM' か null）}
     */
    private dateTimeOf(v: unknown, what: string): { day: number; time: string | null } {
        const str = typeof v === 'string' ? v.trim() : '';
        const m = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}):(\d{2}))?$/.exec(str);
        const day = m ? GC.parseDay(m[1]) : null;
        if (!m || day === null || (m[2] !== undefined && (+m[2] > 23 || +m[3] > 59))) {
            throw new ToolError('INVALID', `${what} は YYYY-MM-DD の日付（Date & Time の列なら時刻も — YYYY-MM-DDTHH:MM）にしてください（${JSON.stringify(v)}）`);
        }
        return { day, time: m[2] !== undefined ? `${m[2]}:${m[3]}` : null };
    }
    private day(d: number | null | undefined): string | null { return typeof d === 'number' ? GC.formatDay(d) : null; }

    // ── 列 ──

    /** add-column — 画面の「列を追加」（DB リンク以外 — 正典 DatabaseCore.addColumn: id・幅 200・選択肢の列は options: []） */
    private async addColumn(op: DatabaseOp, i: number): Promise<void> {
        const type = String(op.type);
        if (DB.ADDABLE_TYPES.indexOf(type) < 0) { throw new ToolError('INVALID', `type は ${DB.ADDABLE_TYPES.join(' / ')} です（DB リンク列は link-column）`); }
        const name = this.name(op.name);
        const at = this.insertIndex(op);
        const col = DB.addColumn(this.model, { type, name, insertAtIndex: at });
        this.outChanged = true;
        this.setRef(op.ref, 'column', col.id);
        this.results.push({ op: 'add-column', index: i, id: col.id, type, name, at: DB.columnIndexOf(this.model, col.id) });
    }

    /**
     * update-column — 画面の「Rename column」（renameColumn）・列の境目のドラッグ（setColumnWidth — 最小 120）・DB リンク列の「表示しない / 表示する」
     * （setColumnHidden）・見出しの D&D（moveColumn — before / after の列の所へ。outline の列は動かさない）
     */
    private async updateColumn(op: DatabaseOp, i: number): Promise<void> {
        const col = this.column(op.column);
        if (op.name === undefined && op.width === undefined && op.hidden === undefined && op.before === undefined && op.after === undefined) {
            throw new ToolError('INVALID', 'update-column に変える欄がありません（name・width・hidden・before / after）');
        }
        const res: Json = { op: 'update-column', index: i, id: col.id };
        if (op.name !== undefined) {
            if (DB.renameColumn(this.model, col.id, this.name(op.name))) { this.outChanged = true; }
            res.name = col.name;
        }
        if (op.width !== undefined) {
            const w = Number(op.width);
            if (!Number.isFinite(w) || w <= 0 || w > MAX_COLUMN_WIDTH_PX) {
                throw new ToolError('INVALID', `width は 1〜${MAX_COLUMN_WIDTH_PX} の数（px — ${DB.MIN_COLUMN_WIDTH} より小さければ ${DB.MIN_COLUMN_WIDTH}）にしてください（${JSON.stringify(op.width)}）`, { max: MAX_COLUMN_WIDTH_PX });
            }
            if (DB.setColumnWidth(this.model, col.id, Math.round(w))) { this.outChanged = true; }
            res.width = col.width;
        }
        if (op.hidden !== undefined) {
            if (col.type !== 'dblink') { throw new ToolError('INVALID', `隠せるのは DB リンク列だけです（「${col.name || col.id}」は ${String(col.type)} — 画面と同じ）`); }
            if (DB.setColumnHidden(this.model, col.id, !!op.hidden)) { this.outChanged = true; }
            res.hidden = !!col.hidden;
        }
        if (op.before !== undefined || op.after !== undefined) {
            if (op.before !== undefined && op.after !== undefined) { throw new ToolError('INVALID', 'before と after はどちらか 1 つ'); }
            if (col.type === 'outliner') { throw new ToolError('INVALID', 'outline の列は動かせません（いつも先頭 — 画面と同じ）'); }
            const ref = this.column(op.after !== undefined ? op.after : op.before, op.after !== undefined ? 'after' : 'before');
            if (ref.id === col.id) { throw new ToolError('INVALID', '自分の列を基準には動かせません'); }
            const dest = this.moveTarget(col.id, ref.id, op.after !== undefined ? 'after' : 'before');
            if (dest && DB.moveColumn(this.model, col.id, dest)) { this.outChanged = true; }
            res.at = DB.columnIndexOf(this.model, col.id);
        }
        this.results.push(res);
    }

    /**
     * 「列 ref の後ろ（after）・前（before）へ」を見出しの D&D の落とし先（正典 moveColumn — 落とした列の所へ: 左から右へは落とし先の後ろ・
     * 右から左へは前）に読み替える。もうその場所なら null。outline の列の前には置かない（after outline = 先頭の次）
     */
    private moveTarget(srcId: string, refId: string, where: 'before' | 'after'): string | null {
        const cols: Json[] = this.model.columns;
        const src = DB.columnIndexOf(this.model, srcId), ref = DB.columnIndexOf(this.model, refId);
        if (where === 'after') {
            if (src === ref + 1) { return null; }
            if (src < ref) { return refId; }
            const next = cols[ref + 1] as Json | undefined;
            return next ? String(next.id) : null;
        }
        if ((cols[ref] as Json).type === 'outliner') { throw new ToolError('INVALID', 'outline の列の前には置けません（outline の列はいつも先頭 — 画面と同じ）'); }
        if (src === ref - 1) { return null; }
        if (src > ref) { return refId; }
        return String((cols[ref - 1] as Json).id);
    }

    /**
     * remove-column — 画面の列のメニューの「Remove column」（正典 canRemoveColumn / removeColumn — 列の定義とどのノードの値も）。outline の列・
     * ガントの欄を出している間の開始日・終了日の列は消せない。DB リンク列は remove-link-column（つながりごと消す — 相手の列と組も）
     */
    private async removeColumn(op: DatabaseOp, i: number): Promise<void> {
        const col = this.column(op.column);
        if (col.type === 'outliner') { throw new ToolError('INVALID', 'outline の列は消せません（画面と同じ）'); }
        if (col.type === 'dblink') { throw new ToolError('INVALID', `DB リンク列「${col.name || col.id}」は remove-link-column で消します（つながりごと — 相手の .out の逆向きの列と組も消える）`); }
        const shown = !!(this.model.gantt && this.model.gantt.show === true);
        // 欄を出している .out をまだ画面で開いていない（開始日・終了日の割り当てが無い）ときは、開いたときに欄が使う列（正典 planColumns —
        // 画面は欄を描く前に割り当てる）も消せない
        const plan = shown ? G.planColumns(this.model, { labels: this.labels }) : null;
        const planned = !!(plan && ((plan.start && plan.start.id === col.id) || (plan.end && plan.end.id === col.id)));
        if (planned || !DB.canRemoveColumn(this.model, col.id, { ganttShown: shown })) {
            throw new ToolError('INVALID', `「${col.name || col.id}」はガントチャートの欄が使っている${planned || DB.isGanttProtectedColumn(this.model, col.id, shown) ? '開始日・終了日の' : ''}列なので消せません（画面と同じ。先に gantt の show: false で欄を隠すか、gantt の start / end で別の列を選ぶ）`);
        }
        DB.removeColumn(this.model, col.id);
        this.outChanged = true;
        this.results.push({ op: 'remove-column', index: i, id: col.id });
    }

    // ── セル ──

    /** 文字・日付・選択肢のセルに書く値（列の種類ごとに確かめる — 日付は画面の貼り付けと同じ正典 parseDatePaste） */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    private cellValue(col: any, value: unknown, create: boolean): unknown {
        if (col.type === 'text') {
            if (Array.isArray(value)) { throw new ToolError('INVALID', '文字の列の value は文字です'); }
            return this.text(value, 'value', MAX_CELL_TEXT).replace(/\r\n?/g, '\n');
        }
        if (col.type === 'date' || col.type === 'datetime') {
            if (Array.isArray(value)) { throw new ToolError('INVALID', '日付の列の value は文字（YYYY-MM-DD）です'); }
            const v = DB.parseDatePaste(String(value), col.type === 'datetime');
            if (v === null || v === undefined) {
                throw new ToolError('INVALID', `日付として読めません: ${JSON.stringify(value)}（${col.type === 'datetime' ? 'YYYY-MM-DDTHH:MM — 時刻を省くと 00:00' : 'YYYY-MM-DD'}）`);
            }
            return v;
        }
        if (col.type === 'multiselect') {
            // 文字の値は画面の貼り付けと同じく語に分ける（正典 splitOptionText — 空白・「,」「、」「，」）。並びの 1 つずつは選択肢の名前（一覧で
            // 選ぶ・「+ Create」と同じ — 空白は - になる）
            return this.optionIds(col, Array.isArray(value) ? value : DB.splitOptionText(String(value ?? '')), create);
        }
        throw new ToolError('INVALID', `この版が知らない種類の列（${String(col.type)}）には書きません`);
    }

    /** 選択肢の id の並び（id・"$ref"・名前。無い名前は create のときだけ作る — 画面の一覧の「+ Create」と同じ正典 createOption — 色は作った順） */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    private optionIds(col: any, values: unknown[], create: boolean): string[] {
        const ids: string[] = [];
        for (const raw of values) {
            const s = this.text(raw, 'value', MAX_OPTION_LABEL).trim();
            if (!s) { continue; }
            const lit = unescapeDollar(s);
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            let opt: any = null;
            if (this.refOf(s, 'option', 'value') !== null || DB.findOptionById(col, s) || DB.findOptionById(col, lit)
                || (!isRefLike(s) && DB.findOptionByLabel(col, lit))) {
                opt = this.option(col, s, 'value');
            } else if (isRefLike(s)) {
                throw new ToolError('NOT_FOUND', `value「${s}」: その ref はまだありません（ref はその op より前の op で付けたものだけ指せる。名前が "$" で始まる選択肢は "$${s}" と書く）`, { ref: s });
            }
            if (!opt) {
                if (!create) {
                    throw new ToolError('NOT_FOUND', `「${s}」は列「${col.name || col.id}」の選択肢にありません（先に add-option で作るか、create: true — 画面の一覧の「+ Create」と同じ）`, {
                        value: s, options: (Array.isArray(col.options) ? col.options : []).map((x: Json) => ({ id: x.id, label: x.label })),
                    });
                }
                opt = DB.createOption(col, lit);
                this.outChanged = true;
            }
            if (ids.indexOf(opt.id) < 0) { ids.push(opt.id); }
        }
        return ids;
    }

    /** 日付のセルを書いた後に後ろを押す正典（OutlinerGantt.pushAfterDateEdit — 画面の表の日付のセルと同じ） */
    private cellDeps(): Json {
        return { pushAfterDateEdit: G.pushAfterDateEdit };
    }

    /**
     * set-cell — 画面の表のセルに打つ・選ぶ・貼る（正典 DatabaseCore.writeCell: 出ている値と同じなら何もしない・ガントの開始日・終了日の列の親は
     * 独立にする・後ろのタスクを押す）。DB リンク列は相手のノードをちょうど value にする（画面の貼り付けと同じ cellEditOps — 見つからない組は
     * 外さない）。outline の列はノードの文字（fractal_modify の set-text）
     */
    private async setCell(op: DatabaseOp, i: number): Promise<void> {
        const nodeId = this.node(op.node);
        const col = this.column(op.column);
        if (col.type === 'outliner') { throw new ToolError('INVALID', 'outline の列はノードの文字です（fractal_modify の set-text で）'); }
        // 空の値は空にする（clear-cell と同じ）
        const empty = Array.isArray(op.value) ? op.value.length === 0 : String(op.value ?? '') === '';
        if (col.type === 'dblink') { return this.setLinkCell(op, i, nodeId, col, Array.isArray(op.value) ? op.value : [op.value], empty); }
        if (empty) { return this.clearCellOf(i, 'set-cell', nodeId, col); }
        const value = this.cellValue(col, op.value, !!op.create);
        const r = DB.writeCell(this.model, nodeId, col.id, value, this.cellDeps());
        if (r.changed) { this.outChanged = true; }
        this.results.push({
            op: 'set-cell', index: i, node: nodeId, column: col.id, value: DB.getCellValue(this.model, nodeId, col.id, col.type), changed: !!r.changed,
            ...(r.pushed && r.pushed.ids && r.pushed.ids.length ? { moved: r.pushed.ids } : {}),
        });
    }

    /** clear-cell — 画面の表のセルの Delete（正典 DatabaseCore.clearCell。DB リンク列はセルの組を全部外す — 見つからない組も） */
    private async clearCell(op: DatabaseOp, i: number): Promise<void> {
        const nodeId = this.node(op.node);
        const col = this.column(op.column);
        if (col.type === 'outliner') { throw new ToolError('INVALID', 'outline の列はノードの文字です（fractal_modify の set-text で）'); }
        if (col.type === 'dblink') { return this.setLinkCell(op, i, nodeId, col, [], true); }
        return this.clearCellOf(i, 'clear-cell', nodeId, col);
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    private clearCellOf(i: number, opName: string, nodeId: string, col: any): void {
        const r = DB.clearCell(this.model, nodeId, col.id, this.cellDeps());
        if (r.changed) { this.outChanged = true; }
        this.results.push({
            op: opName, index: i, node: nodeId, column: col.id, changed: !!r.changed,
            ...(r.viaParent ? { parent: 'auto' } : {}),
            ...(r.pushed && r.pushed.ids && r.pushed.ids.length ? { moved: r.pushed.ids } : {}),
        });
    }

    // ── 選択肢 ──

    /** add-option — 画面の一覧の「+ Create」（正典 createOption — タグの形にそろえる・色は作った順。同じ名前があればそれ） */
    private async addOption(op: DatabaseOp, i: number): Promise<void> {
        const col = this.multiselectColumn(op.column);
        const label = this.text(op.label, 'label', MAX_OPTION_LABEL).trim();
        if (!DB.normalizeTagLabel(label)) { throw new ToolError('INVALID', 'label が空です'); }
        const existed = DB.findOptionByLabel(col, label);
        const opt = existed || DB.createOption(col, label);
        if (!existed) { this.outChanged = true; }
        this.setRef(op.ref, 'option', opt.id, col.id);
        this.results.push({ op: 'add-option', index: i, column: col.id, id: opt.id, label: opt.label, color: opt.color, ...(existed ? { existed: true } : {}) });
    }

    /**
     * update-option — 選択肢の名前（タグの形にそろえる）・色（red orange yellow green blue purple pink zinc）を変える（正典 updateOption。画面には
     * 名前・色を変える口が無い — 形は作るときと同じ決まり）。同じ名前の選択肢が別にあれば断る
     */
    private async updateOption(op: DatabaseOp, i: number): Promise<void> {
        const col = this.multiselectColumn(op.column);
        const opt = this.option(col, op.option);
        if (op.label === undefined && op.color === undefined) { throw new ToolError('INVALID', 'update-option に変える欄がありません（label・color）'); }
        const patch: Json = {};
        if (op.label !== undefined) { patch.label = this.text(op.label, 'label', MAX_OPTION_LABEL); }
        if (op.color !== undefined) { patch.color = op.color; }
        const r = DB.updateOption(col, opt.id, patch);
        if (!r.ok) {
            const why = r.error === 'duplicate' ? `同じ名前の選択肢がもうあります（${DB.normalizeTagLabel(String(op.label))}）`
                : r.error === 'empty' ? 'label が空です' : r.error === 'color' ? `color は ${DB.OPTION_PALETTE.join(' / ')} のどれかです` : '選択肢がありません';
            throw new ToolError('INVALID', why);
        }
        if (r.changed) { this.outChanged = true; }
        this.results.push({ op: 'update-option', index: i, column: col.id, id: opt.id, label: opt.label, color: opt.color, changed: !!r.changed });
    }

    /** remove-option — 画面の一覧の 🗑（正典 deleteOption — どのセルの値からもその選択肢を外す） */
    private async removeOption(op: DatabaseOp, i: number): Promise<void> {
        const col = this.multiselectColumn(op.column);
        const opt = this.option(col, op.option);
        DB.deleteOption(this.model, col, opt.id);
        this.outChanged = true;
        this.results.push({ op: 'remove-option', index: i, column: col.id, id: opt.id });
    }

    // ── ガントチャート ──

    /**
     * gantt — 画面の「ガントチャートを表示」（setShown — 出すと開始日・終了日・担当者の列を足す: 正典 prepareColumns。同じ名前の列があればそれ）・
     * 目盛り（setScale）・「使う列」（setColumn — 開始と終了に同じ列を選んだら入れ替える。担当者は null = なし）。columnNames = 新しく足す列の
     * 名前（既定は英語 — 画面は表示の言語）。使う列 → 出す → 目盛りの順に当てる
     */
    private async gantt(op: DatabaseOp, i: number): Promise<void> {
        if (op.show === undefined && op.scale === undefined && op.start === undefined && op.end === undefined && op.assignee === undefined && op.columnNames === undefined) {
            throw new ToolError('INVALID', 'gantt に変える欄がありません（show・scale・start・end・assignee・columnNames）');
        }
        if (op.columnNames) {
            for (const k of ['start', 'end', 'assignee'] as const) {
                if (op.columnNames[k] !== undefined) { this.labels[k] = this.name(op.columnNames[k], `columnNames.${k}`); }
            }
        }
        const res: Json = { op: 'gantt', index: i };
        for (const role of ['start', 'end', 'assignee'] as const) {
            if (op[role] === undefined) { continue; }
            const want = op[role] === null ? null : this.column(op[role], role);
            if (want === null && role !== 'assignee') { throw new ToolError('INVALID', `${role} は列です（「なし」にできるのは担当者 assignee だけ）`); }
            const st = this.ganttState();
            if (G.ops.setColumn(this.model, st, role, want ? want.id : null, null)) { this.outChanged = true; }
            else {
                const cur = ((st as Json).cols as Json)[role] as Json | null;
                const same = want ? !!(cur && cur.id === want.id) : !cur || (this.model.gantt && this.model.gantt.assignee === null);
                if (!same) {
                    throw new ToolError('INVALID', `「${want ? (want.name || want.id) : 'なし'}」は${ROLE_NAMES[role]}に使えません（${role === 'assignee' ? '担当者は選択肢（multiselect）の列' : '開始日・終了日は Date / Date & Time の列'}）`);
                }
            }
        }
        if (op.show !== undefined) {
            if (G.ops.setShown(this.model, !!op.show, null)) { this.outChanged = true; }
            if (op.show) {
                // 欄を描く前に列を足す（画面の renderTableMode の ensureGanttColumns と同じ正典 prepareColumns — 足したら outline の列も先頭に）
                const pr = G.prepareColumns(this.model, { labels: this.labels });
                if (pr.changed) { DB.ensureColumnsForTable(this.model); this.outChanged = true; }
                if (pr.reused && pr.reused.length) { res.usingExistingColumns = pr.reused; }
            }
        }
        if (op.scale !== undefined) {
            if (G.ops.setScale(this.model, String(op.scale))) { this.outChanged = true; }
        }
        const st = this.ganttState() as Json;
        const cols = st.cols as Json;
        const idOf = (c: unknown) => (c && DB.columnById(this.model, (c as Json).id) ? String((c as Json).id) : null);
        Object.assign(res, {
            show: !!(this.model.gantt && this.model.gantt.show === true), scale: G.ops.scaleOf(this.model),
            start: idOf(cols.start), end: idOf(cols.end), assignee: idOf(cols.assignee),
        });
        this.results.push(res);
    }

    /** ノードのバー・状態（今の model から — 結果に返す。Date & Time の列は表に出ている値 — 時刻も） */
    private barOf(id: string): Json {
        const st = this.ganttState() as Json;
        const sp = (st.spans as Json)[id] as Json | undefined;
        const mode = Object.prototype.hasOwnProperty.call(st.modes as Json, id) ? (st.modes as Json)[id] : null;
        const cols = st.cols as Json;
        const view = GC.viewOf(this.model);
        const val = (col: Json | null, day: unknown): string | null => {
            if (typeof day !== 'number') { return null; }
            if (col && col.type === 'datetime' && DB.columnById(this.model, col.id)) {
                const v = DB.shownCellValue(this.model, view, id, col);
                if (typeof v === 'string' && v && GC.parseDay(v) === day) { return v; }
                return GC.valueForColumn(col, day, '');
            }
            return this.day(day);
        };
        return { start: sp ? val(cols.start as Json | null, sp.start) : null, end: sp ? val(cols.end as Json | null, sp.end) : null, ...(mode ? { parent: mode } : {}) };
    }

    /** 下見（preview）で日付が変わったノード（id 以外 — 後ろへ押した・一緒に動いた） */
    private movedIn(st: Json, preview: Json, except: string): string[] {
        const dates = st.dates as Json;
        return Object.keys(preview).filter((k) => {
            if (k === except) { return false; }
            const a = dates[k] as Json | undefined, b = preview[k] as Json;
            return !a || a.start !== b.start || a.end !== b.end;
        });
    }

    /**
     * set-dates — 画面のバーを引く・動かす・伸ばす（正典 previewDates / previewFrame / previewGroup → commitPreview — 後ろのタスクを押す）。
     * start / end（YYYY-MM-DD — 省いた方は今の日付のまま）: 葉はその日付・親は枠（独立になる — 端のドラッグと同じ。今のバーと同じなら変えない）。
     * Date & Time の列は時刻も書く（YYYY-MM-DDTHH:MM — 省くと今の時刻のまま、無ければ 00:00。予定の計算は日の単位 — 画面と同じ）。
     * days（ずらす日数）: 葉は長さを保って動かす・親は子孫と一緒に動かす（真ん中のドラッグと同じ — 前のタスクの終わりより前へは行かない: clamped。
     * 時刻はそのまま）
     */
    private async setDates(op: DatabaseOp, i: number): Promise<void> {
        const id = this.node(op.node);
        const hasRange = op.start !== undefined || op.end !== undefined;
        if (hasRange === (op.days !== undefined)) { throw new ToolError('INVALID', 'set-dates は start / end（日付）か days（ずらす日数）のどちらかです'); }
        const st = this.ganttState() as Json;
        const spans = st.spans as Json;
        const sp = spans[id] as Json | undefined;
        const isParent = Object.prototype.hasOwnProperty.call(st.modes as Json, id);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        let r: any;
        let clamped = false;
        const commitOpts: Json | null = isParent && hasRange ? { independent: id, orig: sp ? { start: sp.start, end: sp.end } : null } : null;
        // Date & Time の列に書く時刻（[列, 日, 'HH:MM']）— 日付を決めたあと、その日の値に時刻を付ける
        const times: Array<[Json, number, string]> = [];
        if (hasRange) {
            const cur = sp ? { start: sp.start as number, end: sp.end as number } : null;
            const sIn = op.start !== undefined ? this.dateTimeOf(op.start, 'start') : null;
            const eIn = op.end !== undefined ? this.dateTimeOf(op.end, 'end') : null;
            const s = sIn ? sIn.day : cur ? cur.start : null;
            const e = eIn ? eIn.day : cur ? cur.end : null;
            if (s === null || e === null) { throw new ToolError('INVALID', 'このノードにはまだ日付が無いので、start と end の両方を指定してください'); }
            if (s > e) { throw new ToolError('INVALID', `start（${this.day(s)}）が end（${this.day(e)}）より後です`); }
            const cols = st.cols as Json;
            const dtCol = (c: unknown) => (c && (c as Json).type === 'datetime' ? c as Json : null);
            if (sIn && sIn.time && dtCol(cols.start)) { times.push([dtCol(cols.start)!, s, sIn.time]); }
            if (eIn && eIn.time && dtCol(cols.end)) { times.push([dtCol(cols.end)!, e, eIn.time]); }
            if (s === e && dtCol(cols.start) && dtCol(cols.end)) {
                // 同じ日の Date & Time の開始と終了: 開始の時刻が終了より後は断る（省いた方は今の時刻 — 無ければ 00:00）
                const timeOf = (c: Json, given: string | null) => given || ((/T(\d{2}:\d{2})/.exec(String(DB.getCellValue(this.model, id, c.id, c.type) || '')) || [])[1]) || '00:00';
                const ts = timeOf(dtCol(cols.start)!, sIn ? sIn.time : null), te = timeOf(dtCol(cols.end)!, eIn ? eIn.time : null);
                if (ts > te) { throw new ToolError('INVALID', `start（${this.day(s)}T${ts}）が end（${this.day(e)}T${te}）より後です`); }
            }
            r = isParent ? G.ops.previewFrame(this.model, st, id, { start: s, end: e }) : G.ops.previewDates(this.model, st, id, { start: s, end: e });
        } else {
            const days = Number(op.days);
            if (!Number.isInteger(days) || Math.abs(days) > MAX_SHIFT_DAYS) { throw new ToolError('INVALID', `days は ±${MAX_SHIFT_DAYS} までの整数です（${JSON.stringify(op.days)}）`); }
            if (!sp) { throw new ToolError('INVALID', 'このノードにはバー（日付）が無いのでずらせません（start と end で日付を付ける）'); }
            if (isParent) {
                r = G.ops.previewGroup(this.model, st, id, days);
                clamped = r.delta !== days;
            } else {
                const range = G.ops.shiftRange({ start: sp.start, end: sp.end }, days, G.earliestStart(this.model, spans, id, st.linkInfo));
                clamped = range.start - (sp.start as number) !== days;
                r = G.ops.previewDates(this.model, st, id, range);
            }
        }
        const moved = this.movedIn(st, r.preview, id);
        let changed = !!G.ops.commitPreview(this.model, st, r.preview, commitOpts, this.hooks());
        // Date & Time の列の時刻（日は commitPreview が書いた — 正典 valueForColumn の形に時刻を付けて正典 setCellValue で書く）
        if (times.length) {
            // 列の割り当てがまだなら日付と同じく書く（commitPreview が書いていれば何もしない）
            const plan = st.plan as Json;
            if ((plan.adds as unknown[]).length || Object.keys(plan.pending as Json).length) { G.ops.materialize(this.model, st, this.hooks()); changed = true; }
        }
        for (const [col, day, time] of times) {
            const v = GC.valueForColumn(col, day, 'T' + time);
            if (DB.getCellValue(this.model, id, col.id, col.type) !== v) { DB.setCellValue(this.model, id, col.id, v); changed = true; }
        }
        if (changed) { this.outChanged = true; }
        this.results.push({ op: 'set-dates', index: i, node: id, ...this.barOf(id), changed, ...(changed && moved.length ? { moved } : {}), ...(clamped ? { clamped: true } : {}) });
    }

    /**
     * clear-dates — 画面のバーの「日付を消す」（葉 — 正典 clearDates。依存関係は残す）。独立の親は自動に戻す（子に合わせる — 画面の独立の親の
     * 「日付を消す」・表の Delete と同じ fitToChildren）。自動の親の日付は子から決まる（消すものが無い）
     */
    private async clearDates(op: DatabaseOp, i: number): Promise<void> {
        const id = this.node(op.node);
        const st = this.ganttState() as Json;
        const mode = Object.prototype.hasOwnProperty.call(st.modes as Json, id) ? (st.modes as Json)[id] : null;
        if (mode === 'auto') { throw new ToolError('INVALID', 'このノードは自動の親（日付は子の最初〜最後）なので消す日付がありません（子の日付を消すか、独立にするなら parent-mode independent）'); }
        let changed = false;
        if (mode === 'independent') {
            changed = !!G.ops.fitToChildren(this.model, st, id, this.hooks());
        } else {
            const cols = st.cols as Json;
            const has = !!(cols.start && cols.end) && (GC.hasCellValue(this.model.nodes[id], cols.start) || GC.hasCellValue(this.model.nodes[id], cols.end));
            if (has) { changed = !!G.ops.clearDates(this.model, st, id, this.hooks()); }
        }
        if (changed) { this.outChanged = true; }
        this.results.push({ op: 'clear-dates', index: i, node: id, changed, ...(mode === 'independent' ? { parent: 'auto' } : {}) });
    }

    /**
     * parent-mode — 画面の親のバーの右クリック・⚠: auto（子に合わせる — fitToChildren）・independent（この日付で独立させる — makeIndependent）・
     * widen（枠を子に合わせて広げる — widenFrame。前のタスクの終わりより前へは広げない: clamped）。子の右クリック: align-start / align-end
     * （開始日を親の開始日に・終了日を親の終了日に合わせる — alignToParent。前のタスクの終わりより前へは行かない: clamped）
     */
    private async parentMode(op: DatabaseOp, i: number): Promise<void> {
        const id = this.node(op.node);
        const st = this.ganttState() as Json;
        const modes = st.modes as Json;
        const mode = Object.prototype.hasOwnProperty.call(modes, id) ? modes[id] : null;
        const m = String(op.mode);
        let changed = false;
        let clamped = false;
        if (m === 'auto' || m === 'independent' || m === 'widen') {
            if (!mode) { throw new ToolError('INVALID', `${m} は子を持つノード（親）の操作です（子がいないノード）`); }
            if (m === 'auto') {
                changed = mode === 'auto' ? false : !!G.ops.fitToChildren(this.model, st, id, this.hooks());
            } else if (m === 'independent') {
                if (mode === 'auto') {
                    if (!(st.spans as Json)[id]) { throw new ToolError('INVALID', '子に日付が無いので枠が決まりません（set-dates で親の日付を付けると独立になる）'); }
                    changed = !!G.ops.makeIndependent(this.model, st, id, this.hooks());
                }
            } else {
                const r = G.ops.widenFrame(this.model, st, id, this.hooks());
                if (!r.applicable) { throw new ToolError('INVALID', 'widen は子が枠からはみ出している独立の親の操作です'); }
                changed = !!r.changed;
                clamped = !!r.clamped;
            }
        } else {
            const r = G.ops.alignToParent(this.model, st, id, m === 'align-start' ? 'start' : 'end', this.hooks());
            if (!r.applicable) { throw new ToolError('INVALID', `${m} は自分の日付を持つバー（葉・独立の親の枠）で、親にバーがあるときの操作です`); }
            changed = !!r.changed;
            clamped = !!r.clamped;
        }
        if (changed) { this.outChanged = true; }
        this.results.push({ op: 'parent-mode', index: i, node: id, mode: m, ...this.barOf(id), changed, ...(clamped ? { clamped: true } : {}) });
    }

    /** add-dep — 画面の依存関係をつなぐ（from が終わったら to を始める — 正典 addLink。輪・親と子は断る。つないだ時点で重なる後ろは押す） */
    private async addDep(op: DatabaseOp, i: number): Promise<void> {
        const from = this.node(op.from, 'from');
        const to = this.node(op.to, 'to');
        const st = this.ganttState();
        const r = G.ops.addLink(this.model, st, from, to, this.hooks());
        if (!r.ok && r.why !== 'exists') {
            const why = r.why === 'cycle' ? 'つなぐと依存関係が輪になります（画面と同じく断ります）'
                : r.why === 'family' ? '親と子（祖先と子孫）はつなげません（親のバーは子を含むので必ず重なる — 画面と同じ）'
                    : r.why === 'self' ? '自分とはつなげません' : 'ノードがありません';
            throw new ToolError('INVALID', why, { reason: r.why });
        }
        if (r.ok) { this.outChanged = true; }
        this.results.push({ op: 'add-dep', index: i, from, to, changed: !!r.ok, ...(r.ok && r.moved.length ? { moved: r.moved } : {}) });
    }

    /** remove-dep — 画面の依存関係を外す（正典 removeLink — 使っていないもの — 親と子のあいだ・輪の上 — も同じ） */
    private async removeDep(op: DatabaseOp, i: number): Promise<void> {
        const from = this.node(op.from, 'from');
        const to = this.node(op.to, 'to');
        const changed = !!G.ops.removeLink(this.model, from, to, null);
        if (changed) { this.outChanged = true; }
        this.results.push({ op: 'remove-dep', index: i, from, to, changed });
    }

    /**
     * assign — 担当者（ガントの担当者の列 — 選択肢の列）のセルをちょうど assignees に（名前・id。無い名前は create のときだけ作る）。担当者の列が
     * まだ無ければ、欄を出したときと同じ列を足す（materialize）。「なし」（gantt の assignee: null）なら断る
     */
    private async assign(op: DatabaseOp, i: number): Promise<void> {
        const id = this.node(op.node);
        const st = this.ganttState() as Json;
        const ac = (st.cols as Json).assignee as Json | null;
        if (!ac) { throw new ToolError('INVALID', '担当者の列が「なし」です（gantt の assignee で選択肢の列を選ぶ）'); }
        if (!DB.columnById(this.model, ac.id)) { G.ops.materialize(this.model, st, this.hooks()); this.outChanged = true; }
        const col = DB.columnById(this.model, ac.id);
        // 文字の値は画面の貼り付けと同じく語に分ける（set-cell と同じ — 正典 splitOptionText）
        const list = Array.isArray(op.assignees) ? op.assignees : DB.splitOptionText(String(op.assignees ?? ''));
        let changed: boolean;
        if (!list.length) {
            changed = !!DB.clearCell(this.model, id, col.id, this.cellDeps()).changed;
        } else {
            changed = !!DB.writeCell(this.model, id, col.id, this.optionIds(col, list, !!op.create), this.cellDeps()).changed;
        }
        if (changed) { this.outChanged = true; }
        const opts: Json[] = Array.isArray(col.options) ? col.options : [];
        const labels = (DB.getCellValue(this.model, id, col.id, 'multiselect') as string[]).map((oid) => { const o = opts.find((x) => x.id === oid); return o ? o.label : oid; });
        this.results.push({ op: 'assign', index: i, node: id, column: col.id, assignees: labels, changed });
    }

    // ── DB リンク ──

    private relCtx(): RelationsHostCtx {
        return { noteFolder: this.env.root, selfPath: this.env.outPath, folders: [this.env.root] };
    }

    /** DB リンク列の状態（正典 columnState — 中間のファイルを今読んで）。壊れて読めない中間のファイルは書かない（画面と同じ） */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    private linkInfo(col: any): Json {
        if (col.type !== 'dblink') { throw new ToolError('INVALID', `「${col.name || col.id}」は DB リンク列ではありません（${String(col.type)}）`); }
        if (Rel.isLegacyColumn(col)) { return { state: 'legacy' }; }
        const snap = readRelations(this.env.root);
        if (snap.status === 'broken') {
            throw new ToolError('INVALID', `DB リンクのつながりのファイル（outline.relations）が壊れて読めないので、DB リンクは書きません（画面も「読めません」— ${snap.error || 'broken'}）`, { relationsStatus: 'broken' });
        }
        const state = Rel.columnState(col, this.selfOutId, snap.data);
        if (state !== 'connected') { return { state }; }
        const rel = snap.data.relations[col.relation];
        const side = col.side as 'a' | 'b';
        const other = rel[Rel.otherSide(side) as 'a' | 'b'] as { outId: string; columnId: string };
        const otherPath = outPathOf(this.env.root, other.outId);
        const sum = otherPath ? readOutSummary(otherPath) : undefined;
        return { state: sum ? 'connected' : 'target-missing', rel, relId: col.relation, side, other, otherPath, summary: sum };
    }

    /** 書ける DB リンク列（つながりのある列だけ — 古い形・切れた・相手の無い列は読むだけ: 画面と同じ） */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    private editableLink(col: any): Json {
        const info = this.linkInfo(col);
        if (info.state === 'connected') { return info; }
        const why = info.state === 'legacy'
            ? '古い形（1.4.3-rc.14〜17）の DB リンク列は、Fractal で .out を開くと新しい形に移ります。移すまでは読むだけです（画面と同じ）'
            : info.state === 'target-missing' ? '相手の .out がこの note にありません（別の note へ移した・ゴミ箱 — 読むだけ。remove-link-column でつながりごと消せる）'
                : 'つながりの切れた列です（写した・移した .out の列 — 読むだけ。remove-link-column で消せる）';
        throw new ToolError('INVALID', `「${col.name || col.id}」: ${why}`, { state: info.state });
    }

    /** つながりの相手の .out の model（自分自身なら今の model — 読むだけ） */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    private otherModel(info: Json): any {
        const other = info.other as Json;
        if (other.outId === this.selfOutId) { return this.model; }
        const p = String(info.otherPath);
        let d = this.others.get(p);
        if (!d) { d = loadOut(p); this.others.set(p, d); }
        return d.model;
    }

    /** 相手のノード（相手の .out の id か本文 — 既定は完全一致・曖昧なら AMBIGUOUS） */
    private targetIds(info: Json, list: unknown[]): string[] {
        const m = this.otherModel(info);
        const out: string[] = [];
        for (const v of list) {
            const id = resolveNodeRef(m, String(v ?? ''), { match: this.env.match, what: 'targets' });
            if (out.indexOf(id) < 0) { out.push(id); }
        }
        return out;
    }

    /** 組の付け外しを outline.relations へ（正典 editRelationsReply — この .out が片側のつながりだけ・書く直前に読み直して 3-way） */
    private editRelations(ops: Json[]): void {
        if (!ops.length) { return; }
        const r = editRelationsReply(this.relCtx(), ops);
        if (!r.ok) { throw new ToolError(r.error === 'broken' ? 'INVALID' : 'FAILED', `DB リンクを書けませんでした（${String(r.error || 'io')}）`, { error: r.error }); }
        if (r.rejected) { throw new ToolError('FAILED', `DB リンクの付け外しの ${r.rejected} 件が断られました（つながりが消えた — 読み直してやり直す）`, { rejected: r.rejected }); }
        this.relationsChanged = true;
    }

    /** セルの相手（つながりの組から — 正典 valuesForSide） */
    private cellLinks(info: Json, nodeId: string): string[] {
        const vals = Rel.valuesForSide(info.rel, info.side) as Record<string, string[]>;
        return vals[nodeId] ? vals[nodeId].slice() : [];
    }

    /**
     * DB リンクのセルをちょうど ids にする（set-cell = 画面の貼り付け — 見つからない組は外さない / clear-cell = 画面の Delete — 全部外す。
     * 正典 cellEditOps）
     */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    private setLinkCell(op: DatabaseOp, i: number, nodeId: string, col: any, list: unknown[], clearAll = false): void {
        const info = this.editableLink(col);
        const want = clearAll ? [] : this.targetIds(info, list);
        if (want.length > MAX_LINK_TARGETS) { throw new ToolError('INVALID', `相手は ${MAX_LINK_TARGETS} 個までです`); }
        const all = this.cellLinks(info, nodeId);
        const hidden: Record<string, true> = Object.create(null);
        if (!clearAll) {
            const sum = info.summary as { nodeIds: Set<string> } | undefined;
            const otherIsSelf = (info.other as Json).outId === this.selfOutId;
            for (const id of all) { if (otherIsSelf ? !Object.prototype.hasOwnProperty.call(this.model.nodes, id) : !(sum && sum.nodeIds.has(id))) { hidden[id] = true; } }
        }
        const ops = Rel.cellEditOps(info.relId, info.side, nodeId, all, want, hidden);
        this.editRelations(ops);
        this.results.push({ op: op.op, index: i, node: nodeId, column: col.id, targets: want, changed: ops.length > 0 });
    }

    /**
     * link-column — 画面の「列を追加」の DB リンク（host の正典 createRelationReply: 相手の .out に逆向きの列 — 名前 = この列の名前 — を足して
     * つながりを書く。この .out には正典 columnsForNewRelation の列 — 自分自身とつないだら行きと帰りの 2 列）。target = 同じ note の .out
     * （ツリーの項目の id / 題 / 絶対パス）
     */
    private async linkColumn(op: DatabaseOp, i: number): Promise<void> {
        const name = this.name(op.name);
        const target = this.targetOut(op.target);
        const at = this.insertIndex(op);
        const ids = { relId: Rel.newId('rel_'), columnId: Rel.newId('col_'), reverseColumnId: Rel.newId('col_') };
        if (ids.columnId === ids.reverseColumnId) { ids.reverseColumnId = Rel.newId('col_'); }
        const url = InAppLink.buildOutLink(path.basename(this.env.root), target.outId);
        const r = createRelationReply(this.relCtx(), { ...ids, targetUrl: url, name });
        if (!r.ok) {
            const why = r.error === 'target-not-in-note' ? 'つなげるのは同じ note の .out だけです'
                : r.error === 'target-not-found' ? '相手の .out が見つかりません' : r.error === 'target-unreadable' ? '相手の .out が読めません（壊れた・大きすぎる）'
                    : r.error === 'target-unwritable' ? '相手の .out に逆向きの列を書けませんでした'
                        : r.error === 'broken' ? 'DB リンクのつながりのファイル（outline.relations）が壊れて読めないので書きません（画面と同じ）'
                            : r.error === 'not-in-note' ? 'この .out は note の直下にないので DB リンクを作れません' : `DB リンク列を作れませんでした（${String(r.error)}）`;
            throw new ToolError(r.error === 'io' || r.error === 'target-unwritable' ? 'FAILED' : 'INVALID', why, { error: r.error });
        }
        const cols = Rel.columnsForNewRelation({ ...ids, name, self: !!r.self, width: RELATION_COLUMN_WIDTH });
        DB.insertColumns(this.model, cols, at);
        this.outChanged = true;
        this.relationsChanged = true;
        this.setRef(op.ref, 'column', ids.columnId);
        this.results.push({
            op: 'link-column', index: i, id: ids.columnId, relation: ids.relId, name, target: { outId: target.outId, absPath: target.absPath },
            ...(r.self ? { self: true, reverseColumn: ids.reverseColumnId } : { reverseColumn: { outPath: target.absPath, id: ids.reverseColumnId } }),
        });
    }

    /** つなぐ相手の .out（同じ note の直下の .out — 絶対パス・ツリーの項目の id / 題） */
    private targetOut(v: unknown): { outId: string; absPath: string } {
        const s = String(v ?? '');
        let abs: string | null = null;
        if (path.isAbsolute(s)) {
            abs = this.env.ctx.p(s);
            if (!/\.out$/i.test(abs)) { throw new ToolError('INVALID', `target は .out です（${s}）`); }
        } else {
            const it = resolveTreeItem(readStructure(this.env.root), s, { match: this.env.match, what: 'target', types: ['out'] });
            abs = it.absPath ? path.resolve(it.absPath) : null;
            if (!abs) { throw new ToolError('NOT_FOUND', `target「${s}」の .out が見つかりません`); }
        }
        if (path.resolve(path.dirname(abs)) !== path.resolve(this.env.root)) {
            throw new ToolError('INVALID', `つなげるのは同じ note の直下の .out だけです（${abs}）`);
        }
        if (!fs.existsSync(abs)) { throw new ToolError('NOT_FOUND', `相手の .out が見つかりません: ${abs}`, { absPath: abs }); }
        return { outId: path.basename(abs).replace(/\.out$/i, ''), absPath: abs };
    }

    /** link / unlink — 画面のセルの一覧で相手のノードを選ぶ（付ける）・chip の ×（外す）。書くのは outline.relations だけ（.out は変えない — D1） */
    private async link(op: DatabaseOp, i: number, on: boolean): Promise<void> {
        const nodeId = this.node(op.node);
        const col = this.column(op.column);
        const info = this.editableLink(col);
        const want = this.targetIds(info, Array.isArray(op.targets) ? op.targets : []);
        const cur = this.cellLinks(info, nodeId);
        const ops: Json[] = [];
        const done: string[] = [];
        const skipped: string[] = [];
        for (const t of want) {
            const has = cur.indexOf(t) >= 0;
            if (on === has) { skipped.push(t); continue; }
            const pr = Rel.pairFromCell(info.side, nodeId, t);
            ops.push({ op: on ? 'add' : 'remove', rel: info.relId, a: pr.a, b: pr.b });
            done.push(t);
        }
        this.editRelations(ops);
        this.results.push({ op: op.op, index: i, node: nodeId, column: col.id, [on ? 'linked' : 'unlinked']: done, ...(skipped.length ? { [on ? 'already' : 'notLinked']: skipped } : {}), changed: ops.length > 0 });
    }

    /**
     * remove-link-column — 画面の DB リンク列の「Remove column」（つながりのある列・相手の無い列はつながりごと — host の正典 deleteRelationReply:
     * 組の全部と相手の .out の逆向きの列も消す。この .out の列は正典 removeRelationColumns）。つながりの切れた列・古い形の列はこの .out の列だけ
     * （removeColumn — ほかの列と同じ）。中間のファイルが読めない間は消さない（画面と同じ）
     */
    private async removeLinkColumn(op: DatabaseOp, i: number): Promise<void> {
        const col = this.column(op.column);
        const info = this.linkInfo(col);
        if (info.state !== 'connected' && info.state !== 'target-missing') {
            DB.removeColumn(this.model, col.id);
            this.outChanged = true;
            this.results.push({ op: 'remove-link-column', index: i, id: col.id, removed: [col.id], relationDeleted: false });
            return;
        }
        const r = deleteRelationReply(this.relCtx(), info.relId);
        if (!r.ok) { throw new ToolError(r.error === 'broken' ? 'INVALID' : 'FAILED', `DB リンク列を消せませんでした（${String(r.error || 'io')}）`, { error: r.error }); }
        const ids = Array.isArray(r.removedColumnIds) ? r.removedColumnIds : [];
        const rm = DB.removeRelationColumns(this.model, ids.map((id: string) => ({ id, relation: info.relId })));
        this.outChanged = true;
        this.relationsChanged = true;
        this.results.push({
            op: 'remove-link-column', index: i, id: col.id, relation: info.relId, removed: Object.keys(rm), relationDeleted: true,
            ...(info.state === 'connected' && (info.other as Json).outId !== this.selfOutId ? { otherOut: info.otherPath } : {}),
        });
    }
}
