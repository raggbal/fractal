/**
 * database-schema.ts — fractal_database の ops の引数の型（zod。spec 20261215-2351-mcp-database-gantt D2）。
 * op ごとに欄を決め（知らない欄は受けない — 綴りの違う欄を黙って捨てない）、値の一覧（列の種類・選択肢の色・目盛り）は正典の一覧から作る（写さない）。
 * 中身の検査（列・ノード・選択肢の有無・日付の形・上限）は tools-database.ts。欄の意味は tool の説明（server.mjs）と references/database.md に書く
 */
import { z } from 'zod';
// @ts-ignore — CJS の素の JS（webview と共用）。列の種類・選択肢の色の一覧の正典
import OutlinerModelCjs from '../../../src/webview/outliner-model.js';
// @ts-ignore — CJS の素の JS（webview と共用）。目盛りの一覧の正典
import OutlinerGanttCjs from '../../../src/webview/outliner-gantt.js';
import { MAX_DATABASE_OPS, MAX_LINK_TARGETS } from './tools-database';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const DB: any = (OutlinerModelCjs as any).DatabaseCore;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const G: any = OutlinerGanttCjs;
const list = (xs: string[]) => xs as [string, ...string[]];

const STR = z.string().optional();
const REF = STR;
const NODE = z.string().min(1);
const COLUMN = z.string().min(1);
const OPTION = z.string().min(1);
const TARGETS = z.array(z.string().min(1)).min(1).max(MAX_LINK_TARGETS);

const addColumn = z.strictObject({ op: z.literal('add-column'), type: z.enum(list(DB.ADDABLE_TYPES)), name: z.string(), before: STR, after: STR, ref: REF });
const updateColumn = z.strictObject({
    op: z.literal('update-column'), column: COLUMN, name: STR, width: z.number().optional(), hidden: z.boolean().optional(), before: STR, after: STR,
});
const removeColumn = z.strictObject({ op: z.literal('remove-column'), column: COLUMN });
const setCell = z.strictObject({
    op: z.literal('set-cell'), node: NODE, column: COLUMN, value: z.union([z.string(), z.array(z.string()).max(MAX_LINK_TARGETS)]), create: z.boolean().optional(),
});
const clearCell = z.strictObject({ op: z.literal('clear-cell'), node: NODE, column: COLUMN });
const addOption = z.strictObject({ op: z.literal('add-option'), column: COLUMN, label: z.string(), ref: REF });
const updateOption = z.strictObject({ op: z.literal('update-option'), column: COLUMN, option: OPTION, label: STR, color: z.enum(list(DB.OPTION_PALETTE)).optional() });
const removeOption = z.strictObject({ op: z.literal('remove-option'), column: COLUMN, option: OPTION });
const gantt = z.strictObject({
    op: z.literal('gantt'), show: z.boolean().optional(), scale: z.enum(list(G.SCALES)).optional(),
    start: STR, end: STR, assignee: z.union([z.string().min(1), z.null()]).optional(),
    columnNames: z.strictObject({ start: STR, end: STR, assignee: STR }).optional(),
});
const setDates = z.strictObject({ op: z.literal('set-dates'), node: NODE, start: STR, end: STR, days: z.number().int().optional() });
const clearDates = z.strictObject({ op: z.literal('clear-dates'), node: NODE });
const parentMode = z.strictObject({ op: z.literal('parent-mode'), node: NODE, mode: z.enum(['auto', 'independent', 'widen', 'align-start', 'align-end']) });
const addDep = z.strictObject({ op: z.literal('add-dep'), from: NODE, to: NODE });
const removeDep = z.strictObject({ op: z.literal('remove-dep'), from: NODE, to: NODE });
const assign = z.strictObject({ op: z.literal('assign'), node: NODE, assignees: z.union([z.string(), z.array(z.string()).max(1000)]), create: z.boolean().optional() });
const linkColumn = z.strictObject({ op: z.literal('link-column'), name: z.string(), target: z.string().min(1), before: STR, after: STR, ref: REF });
const link = z.strictObject({ op: z.literal('link'), column: COLUMN, node: NODE, targets: TARGETS });
const unlink = z.strictObject({ op: z.literal('unlink'), column: COLUMN, node: NODE, targets: TARGETS });
const removeLinkColumn = z.strictObject({ op: z.literal('remove-link-column'), column: COLUMN });

export const databaseOpsSchema = z.array(z.discriminatedUnion('op', [
    addColumn, updateColumn, removeColumn, setCell, clearCell, addOption, updateOption, removeOption,
    gantt, setDates, clearDates, parentMode, addDep, removeDep, assign, linkColumn, link, unlink, removeLinkColumn,
])).max(MAX_DATABASE_OPS);
