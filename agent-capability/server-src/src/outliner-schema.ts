/**
 * outliner-schema.ts — fractal_outliner の ops の引数の型（zod — spec 20261216-0102-mcp-remaining-parity D2 / D6）。
 * op ごとに欄を決め（知らない欄は受けない — 綴りの違う欄を黙って捨てない）、値の一覧（レイアウト・ノードの形）は正典 mindmap-model.js の一覧から
 * 作る（写さない）。中身の検査（ノード・グループの有無・色）は tools-outliner.ts。欄の意味は tool の説明（server.mjs）と references/outliner.md に
 */
import { z } from 'zod';
// @ts-ignore — CJS の素の JS（webview と共用）
import mindmapModelCjs from '../../../src/webview/mindmap-model.js';
import { MAX_OUTLINER_OPS } from './tools-outliner';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const MM: any = mindmapModelCjs;
const list = (xs: string[]) => xs as [string, ...string[]];

const STR = z.string().optional();
const REF = STR;
const NODES = z.array(z.string().min(1)).min(1).max(20000);
const IDX = z.number().int().min(0).optional();

const viewMode = z.strictObject({ op: z.literal('view-mode'), mode: z.enum(['outliner', 'database', 'mindmap']) });
const taskMode = z.strictObject({ op: z.literal('task-mode'), on: z.boolean(), scope: z.enum(['top', 'all']).optional() });
const hideCompleted = z.strictObject({ op: z.literal('hide-completed'), on: z.boolean() });
const archive = z.strictObject({ op: z.literal('archive-completed') });
const pinTag = z.strictObject({ op: z.literal('pin-tag'), tag: z.string().min(1) });
const editPinned = z.strictObject({ op: z.literal('edit-pinned-tag'), tag: STR, index: IDX, text: z.string() });
const unpin = z.strictObject({ op: z.literal('unpin-tag'), tag: STR, index: IDX });
const movePinned = z.strictObject({ op: z.literal('move-pinned-tag'), tag: STR, index: IDX, to: z.number().int().min(0) });
const searchFocus = z.strictObject({ op: z.literal('search-focus'), on: z.boolean() });
const layout = z.strictObject({ op: z.literal('mindmap-layout'), layout: z.enum(list(MM.LAYOUTS)) });
const nodeStyle = z.strictObject({ op: z.literal('node-style'), nodes: NODES, fill: z.union([z.string(), z.null()]).optional(), shape: z.enum(list(MM.NODE_SHAPES)).optional() });
const addGroup = z.strictObject({ op: z.literal('add-group'), nodes: NODES, label: STR, ref: REF });
const renameGroup = z.strictObject({ op: z.literal('rename-group'), id: z.string().min(1), label: z.string() });
const removeGroup = z.strictObject({ op: z.literal('remove-group'), id: z.string().min(1) });
const addRelation = z.strictObject({ op: z.literal('add-relation'), from: z.string().min(1), to: z.string().min(1), ref: REF });
const removeRelation = z.strictObject({ op: z.literal('remove-relation'), id: z.string().min(1) });

export const outlinerOpsSchema = z.array(z.discriminatedUnion('op', [
    viewMode, taskMode, hideCompleted, archive, pinTag, editPinned, unpin, movePinned, searchFocus,
    layout, nodeStyle, addGroup, renameGroup, removeGroup, addRelation, removeRelation,
])).max(MAX_OUTLINER_OPS);
