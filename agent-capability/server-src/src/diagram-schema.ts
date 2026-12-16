/**
 * diagram-schema.ts — fractal_diagram の引数の型（zod。spec 20261215-2337-canvas-diagram D3）。
 * 欄ごとの決まり（図の種類ごとの type・役割・色・形の名前）は正典 src/shared/canvas-diagram.js が確かめて INVALID とわけを返す（ここは形と上限）。
 * 知らない欄は受けない（strict — 綴りの違う欄を黙って捨てない）。説明は tool の説明（server.mjs）と skill の references/diagram.md に書く。
 */
import { z } from 'zod';
// @ts-ignore — CJS の素の JS（正典）
import diagramCjs from '../../../src/shared/canvas-diagram.js';
import { PREVIEW_MAX_SIDE, PREVIEW_MIN_SIDE } from './canvas-png';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const D: any = diagramCjs;
const list = (xs: string[]) => xs as [string, ...string[]];

const ID = z.string().min(1).max(64);
const LABEL = z.string().max(2000);
const LINES = z.union([z.array(z.string().max(2000)).max(200), z.string().max(20000)]);
const COORD = z.number().min(-10_000_000).max(10_000_000);

/** アイコンの指定（探す語か、icons が返した { library, path }） */
const ICON = z.union([z.string().min(1).max(200), z.strictObject({ library: z.string().min(1).max(4096), path: z.string().min(1).max(4096) })]);

const node = z.strictObject({
    id: ID, label: LABEL.optional(), type: z.string().max(32).optional(), role: z.enum(list(D.ROLES)).optional(),
    color: z.string().max(16).optional(), shape: z.string().max(32).optional(), group: ID.optional(), parent: ID.optional(),
    icon: ICON.optional(),
    attributes: LINES.optional(), operations: LINES.optional(), date: z.string().max(200).optional(),
});
// icon: 角のアイコン（アイコンフレーム — ユーザー依頼 2026-12-16）。false = 名前から自動で付けない
const group = z.strictObject({ id: ID, label: LABEL.optional(), parent: ID.optional(), role: z.enum(list(D.ROLES)).optional(), color: z.string().max(16).optional(), icon: z.union([ICON, z.literal(false)]).optional() });
const edge = z.strictObject({
    from: ID, to: ID, label: LABEL.optional(), type: z.string().max(32).optional(), style: z.enum(list(D.EDGE_STYLES)).optional(),
    arrow: z.enum(list(D.ARROWS)).optional(), color: z.string().max(16).optional(), role: z.enum(list(D.ROLES)).optional(),
});

export const diagramNodesSchema = z.array(node).max(D.MAX_NODES);
export const diagramGroupsSchema = z.array(group).max(D.MAX_GROUPS);
export const diagramEdgesSchema = z.array(edge).max(D.MAX_EDGES);
export const diagramCoordSchema = COORD;
export const diagramKinds = list(D.KINDS);
export const diagramTidyKinds = list(D.TIDY_KINDS);
export const diagramDirections = list(D.DIRECTIONS);
/** preview の範囲（world px — 正典 renderCanvasPng の rect。frame より先） */
export const diagramRectSchema = z.strictObject({ x: COORD, y: COORD, w: z.number().positive().max(1_000_000), h: z.number().positive().max(1_000_000) });
/** preview の PNG の長い辺（px — 正典 canvas-png の PREVIEW_MIN_SIDE〜PREVIEW_MAX_SIDE。既定は上限） */
export const diagramMaxSideSchema = z.number().int().min(PREVIEW_MIN_SIDE).max(PREVIEW_MAX_SIDE);
