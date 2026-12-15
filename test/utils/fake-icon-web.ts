/**
 * fake-icon-web — 偽の各社のページと zip（spec 20261216-0347-icon-library-manager ICL-AC-3 / ICL-AC-5 — 本物の通信を試験に入れない）。
 *
 * routes の URL だけに答える fetch（src/shared/icon-import.ts の IconFetch の形 — 本物の Response を返す）。頼まれた URL を calls に残す（決まった
 * ホストの外へ行っていないか・zip を落としていないかを試験が見る）。route ごとに status・headers・body・chunks（少しずつ — 読んだ量の上限）・
 * stallMs（何も届かない — 時間切れ）を決められる。無い URL は 404。
 */
import type { IconFetch, IconFetchResponse } from '../../src/shared/icon-import';

export interface FakeRoute {
    status?: number;
    headers?: Record<string, string>;
    body?: Buffer | string;
    /** body を少しずつ（読んだ量の上限を試す） */
    chunks?: Buffer[];
    /** 返事を返す前に止まる（ms — 時間切れを試す。signal で止められる） */
    stallMs?: number;
}

export function fakeIconWeb(routes: Record<string, FakeRoute>) {
    const calls: string[] = [];
    const fetch: IconFetch = async (url, init) => {
        calls.push(url);
        if (init.redirect !== 'manual') { throw new Error('the importer must handle redirects itself'); }
        const r = routes[url];
        if (r && r.stallMs) {
            await new Promise<void>((resolve, reject) => {
                const t = setTimeout(resolve, r.stallMs);
                init.signal.addEventListener('abort', () => { clearTimeout(t); reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); }, { once: true });
            });
        }
        if (!r) { return new Response('not found', { status: 404 }) as unknown as IconFetchResponse; }
        const headers = new Headers(r.headers || {});
        if (r.chunks) {
            const chunks = r.chunks.slice();
            const stream = new ReadableStream<Uint8Array>({
                pull(ctrl) {
                    const c = chunks.shift();
                    if (c) { ctrl.enqueue(c); } else { ctrl.close(); }   // 同じ Buffer を何度も（写さない — 大きな zip でも試験が軽い）
                },
            });
            return new Response(stream, { status: r.status ?? 200, headers }) as unknown as IconFetchResponse;
        }
        const body = r.body === undefined ? null : (typeof r.body === 'string' ? r.body : new Uint8Array(r.body));
        return new Response(body, { status: r.status ?? 200, headers }) as unknown as IconFetchResponse;
    };
    return { fetch, calls };
}

/** 2026-12-16 に確かめた形の偽のページ（各社のページの中の zip のリンク — 本物と同じ形の URL） */
export const AWS_PAGE_URL = 'https://aws.amazon.com/architecture/icons/';
export const AZURE_PAGE_URL = 'https://learn.microsoft.com/en-us/azure/architecture/icons/';
export const GOOGLE_PAGE_URL = 'https://cloud.google.com/icons';
export const AWS_ZIP = (ver: string, hash = '5846e92413caa21490223536cc97f1269e44fa92') =>
    `https://d1.awsstatic.com/onedam/marketing-channels/website/public/shared/architecture-icon-release/Icon-package_${ver}.${hash}.zip`;
export const AWS_PPTX = (ver: string) =>
    `https://d1.awsstatic.com/onedam/marketing-channels/website/public/shared/architecture-icon-release/Microsoft-PPTx-toolkits_${ver}.1c286c4a809a3cf2902c88ff63bf7dd1fa3cd55d.zip`;
export const AZURE_ZIP = (n: number) => `https://arch-center.azureedge.net/icons/Azure_Public_Service_Icons_V${n}.zip`;
export const GOOGLE_ZIP = (name: string) => `https://services.google.com/fh/files/misc/${name}.zip`;

export function awsPage(links: string[]): string {
    return `<!doctype html><html><head><title>AWS Architecture Icons</title></head><body><main>${links.map((u) => `<a class="lb-btn" href="${u}">Download</a>`).join('\n')}</main></body></html>`;
}
export function azurePage(links: string[]): string {
    return `<!DOCTYPE html><html><body><h2 id="icon-terms">Icon terms</h2><p>Microsoft permits the use of these icons…</p>${links.map((u) => `<a href="${u}" data-linktype="external">Download SVG icons</a>`).join('')}</body></html>`;
}
/** Google のページ（リンクを JSON の中の \/ でも書く — 読み手が直すか） */
export function googlePage(links: string[]): string {
    const json = JSON.stringify({ downloads: links }).replace(/\//g, '\\/');
    return `<html><body><script type="application/json">${json}</script>${links.map((u) => `<a href="${u.replace(/&/g, '&amp;')}">Download</a>`).join('')}</body></html>`;
}
