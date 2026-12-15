/**
 * elk-worker.ts — 並べる部品 ELK を別のスレッドで動かす（spec 20261215-2337-canvas-diagram D1 / D7・2026-12-16 の見直し 3）。
 *
 * ELK（elkjs の bundle）は呼んだスレッドの中で同期に動く。同じスレッドで動かすと、線の多い図では並べ終わるまで MCP 全体（ほかの tool の
 * 返事も）が止まる（200 ノード・線 600 本で 33 秒）。worker_threads で動かし、呼ぶ側（tools-diagram.ts の LayoutWorker）が時間の上限で
 * worker ごと止める（ELK は途中で止められない）。build.mjs がこれを plugin/server/elk-worker.mjs に bundle する（ELK はこのファイルにだけ入る —
 * 拡張機能・画面の bundle にも server.mjs にも入らない: ADR-0023 D1）。
 *
 * やり取り: { id, graph } を受けて elk.layout(graph) の答えを { id, ok: true, result }・失敗は { id, ok: false, error } で返す（1 つずつ順に）。
 */
import { parentPort } from 'node:worker_threads';
// @ts-ignore — elkjs の bundle（Web Worker を使わない形 — このスレッドの中で並べる）
import ELK from 'elkjs/lib/elk.bundled.js';

interface LayoutRequest { id: number; graph: unknown }

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const elk = new (ELK as any)();
const port = parentPort;
if (port) {
    port.on('message', (m: LayoutRequest) => {
        Promise.resolve()
            .then(() => elk.layout(m.graph))
            .then(
                (result: unknown) => port.postMessage({ id: m.id, ok: true, result }),
                (e: unknown) => port.postMessage({ id: m.id, ok: false, error: String((e as Error)?.message || e) }),
            );
    });
}
