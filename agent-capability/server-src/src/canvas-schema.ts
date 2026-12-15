/**
 * canvas-schema.ts — fractal_canvas の ops の引数の型（zod。spec 20261215-1541-mcp-canvas-write D2）。
 * op ごとに欄を決め（知らない欄は受けない — 綴りの違う欄を黙って捨てない）、値の一覧（図形の形・矢じり・線の種類など）は正典
 * canvas-model の一覧から作る（写さない）。中身の検査（id の有無・色の名前・リンク）は tools-canvas.ts。
 * 欄の意味は tool の説明（server.mjs）と structure.md §6b に 1 回だけ書く（tools/list を毎回読むので、ここで説明を繰り返さない）
 */
import { z } from 'zod';
// @ts-ignore — CJS の素の JS（webview・host と共用）
import canvasModelCjs from '../../../src/shared/canvas-model.js';
import { MAX_CANVAS_OPS } from './tools-canvas';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const CM: any = canvasModelCjs;
const list = (xs: string[]) => xs as [string, ...string[]];

const ID = z.string().min(1);
const IDS = z.array(z.string().min(1)).max(20000).optional();
const IDS1 = z.array(z.string().min(1)).min(1).max(20000);
const NUM = z.number().optional();
const SIZE = z.number().positive().optional();
const STR = z.string().optional();
const POINT = z.strictObject({ x: z.number(), y: z.number() });
const ANCHOR = z.strictObject({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) });
const ON = z.strictObject({ edge: z.string().min(1), t: z.number().min(0).max(1), end: z.boolean().optional() });
const LAYER = STR;
const REF = STR;
const MATCH = z.enum(['exact', 'prefix', 'contains']).optional();
// 図形の形は文字（tools-canvas が正典 SHAPES で確かめる — 一覧は tool の説明に 1 回だけ）
const SHAPE = z.string();
const END = z.enum(list(CM.EDGE_ENDS));
const STYLE = z.enum(list(CM.EDGE_STYLES));
const WIDTH = z.enum(list(CM.EDGE_WIDTHS));
const ROUTE = z.enum(list(CM.EDGE_ROUTES));
const CORNER = z.enum(['round', 'square']);
const LINE_STYLE = z.enum(['dashed', 'solid']);
const orNull = <T extends z.ZodTypeAny>(t: T) => z.union([t, z.null()]).optional();

const add = z.strictObject({
    op: z.literal('add'), type: z.enum(['sticky', 'text', 'shape', 'frame', 'link']), x: z.number(), y: z.number(), w: SIZE, h: SIZE,
    text: STR, color: STR, shape: SHAPE.optional(), attributes: STR, operations: STR, link: STR, target: STR, match: MATCH,
    corner: CORNER.optional(), stroke: STR, fill: STR, lineStyle: LINE_STYLE.optional(), layer: LAYER, ref: REF,
});
const place = z.strictObject({ op: z.literal('place'), path: ID, x: z.number(), y: z.number(), w: SIZE, h: SIZE, layer: LAYER, ref: REF });
const update = z.strictObject({
    op: z.literal('update'), id: ID, text: STR, color: orNull(z.string()), shape: SHAPE.optional(), attributes: STR, operations: STR, label: STR,
    link: STR, target: STR, match: MATCH, corner: orNull(CORNER), stroke: orNull(z.string()), fill: orNull(z.string()), lineStyle: orNull(LINE_STYLE),
    icon: z.null().optional(),
});
const move = z.strictObject({ op: z.literal('move'), ids: IDS, edges: IDS, dx: NUM, dy: NUM, x: NUM, y: NUM });
const resize = z.strictObject({ op: z.literal('resize'), id: ID, x: NUM, y: NUM, w: SIZE, h: SIZE });
const remove = z.strictObject({ op: z.literal('remove'), ids: IDS, edges: IDS });
const order = z.strictObject({ op: z.literal('order'), ids: IDS1, to: z.enum(['front', 'back', 'forward', 'backward']) });
const copy = z.strictObject({ op: z.literal('copy'), ids: IDS, edges: IDS, dx: NUM, dy: NUM, layer: LAYER, refs: z.record(z.string(), z.string()).optional() });
const connect = z.strictObject({
    op: z.literal('connect'), from: STR, fromPoint: POINT.optional(), fromOn: ON.optional(), fromAnchor: ANCHOR.optional(),
    to: STR, toPoint: POINT.optional(), toOn: ON.optional(), toAnchor: ANCHOR.optional(), label: STR, color: STR,
    fromEnd: END.optional(), toEnd: END.optional(), style: STYLE.optional(), width: WIDTH.optional(), route: ROUTE.optional(), layer: LAYER, ref: REF,
});
const updateEdge = z.strictObject({
    op: z.literal('update-edge'), id: ID, label: orNull(z.string()), color: orNull(z.string()), fromEnd: orNull(END), toEnd: orNull(END),
    style: orNull(STYLE), width: orNull(WIDTH), route: orNull(ROUTE),
});
const setEnd = z.strictObject({
    op: z.literal('set-end'), id: ID, which: z.enum(['from', 'to']), item: STR, anchor: ANCHOR.optional(), point: POINT.optional(), on: ON.optional(),
});
const bend = z.strictObject({ op: z.literal('bend'), id: ID, manual: z.boolean().optional(), points: z.array(POINT).max(2000).optional() });
const reverse = z.strictObject({ op: z.literal('reverse'), edges: IDS1 });
const addLayer = z.strictObject({ op: z.literal('add-layer'), name: STR, above: STR, ref: REF });
const updateLayer = z.strictObject({
    op: z.literal('update-layer'), id: z.string(), name: STR, visible: z.boolean().optional(), locked: z.boolean().optional(), index: z.number().int().min(0).optional(),
});
const removeLayer = z.strictObject({ op: z.literal('remove-layer'), id: z.string() });
const toLayer = z.strictObject({ op: z.literal('to-layer'), layer: z.string(), ids: IDS, edges: IDS });
const iconToFrame = z.strictObject({ op: z.literal('icon-to-frame'), ids: IDS1, color: STR });
// 揃える・等間隔（2026-12-15）: 辺・向きの一覧は正典 ALIGN_EDGES / DISTRIBUTE_AXES。ids の数（2 つから / 3 つから）は tools-canvas.ts が確かめる
const align = z.strictObject({ op: z.literal('align'), ids: IDS1, edge: z.enum(list(CM.ALIGN_EDGES)) });
const distribute = z.strictObject({ op: z.literal('distribute'), ids: IDS1, axis: z.enum(list(CM.DISTRIBUTE_AXES)) });

export const canvasOpsSchema = z.array(z.discriminatedUnion('op', [
    add, place, update, move, resize, remove, order, copy, connect, updateEdge, setEnd, bend, reverse, addLayer, updateLayer, removeLayer, toLayer, iconToFrame,
    align, distribute,
])).max(MAX_CANVAS_OPS);
