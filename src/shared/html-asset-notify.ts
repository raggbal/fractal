/**
 * html-asset-notify.ts — HTML・md の参照先を運べなかったときの host 通知（spec 20261119-1746-html-asset-import D2 / D4 / D7）
 *
 * 1 回の操作（D&D・貼り付け・移動）で 1 回だけ出す: 呼ぶ側は操作ぶんの結果を集めてから 1 回呼ぶ。
 * 文言は host の t()（7 言語）。共有の関数（html-asset-transfer）は vscode を知らないので、通知はここだけで出す。
 * vscode は読み込みの時に引く（spec 20261216-0102-mcp-remaining-parity D1: vscode の無い MCP の bundle でも読み込める。MCP では通知を
 * 出さない — 運んだ結果は呼ぶ側が htmlResults で受けて返す）
 */
import { loadVscodeOptional } from './vscode-optional';
import { t } from '../i18n/messages';
import type { HtmlTransferResult } from './html-asset-transfer';
import { countLocalRefsInContent } from './html-asset-transfer';

/** 拡張機能・デスクトップ版・試験の stub では vscode（今までの import と同じ時に引く）。vscode の無いプロセス（MCP）では null — 通知しない */
const vscode = loadVscodeOptional();

/** 名前の並び: 1 件ならその名前、2 件以上なら「先頭 (+N)」 */
function joinNames(names: string[]): string {
    const uniq = Array.from(new Set(names.filter(Boolean)));
    if (uniq.length <= 1) { return uniq[0] || ''; }
    return `${uniq[0]} (+${uniq.length - 1})`;
}

function fill(key: Parameters<typeof t>[0], name: string, count: number): string {
    return t(key).replace('{name}', () => name).replace('{count}', String(count));
}

/**
 * 運んだ結果のうち、外を指して運ばなかった・コピーに失敗した・上限に当たったものを知らせる（無ければ何も出さない）。
 * @param items 運んだ HTML の表示名と transferHtmlWithAssets の結果（null は無視）
 */
export function notifyHtmlAssetResults(items: Array<{ name: string; result: Pick<HtmlTransferResult, 'outside' | 'failed' | 'truncated'> } | null | undefined>): void {
    if (!vscode) { return; }
    const list = items.filter((x): x is { name: string; result: Pick<HtmlTransferResult, 'outside' | 'failed' | 'truncated'> } => !!x && !!x.result);
    const outside = list.filter((x) => x.result.outside.length > 0);
    const failed = list.filter((x) => x.result.failed.length > 0);
    const truncated = list.filter((x) => x.result.truncated);
    if (outside.length > 0) {
        const n = outside.reduce((s, x) => s + x.result.outside.length, 0);
        void vscode.window.showWarningMessage(fill('htmlAssetsOutsideSkipped', joinNames(outside.map((x) => x.name)), n));
    }
    if (failed.length > 0) {
        const n = failed.reduce((s, x) => s + x.result.failed.length, 0);
        void vscode.window.showWarningMessage(fill('htmlAssetsCopyFailed', joinNames(failed.map((x) => x.name)), n));
    }
    if (truncated.length > 0) {
        void vscode.window.showWarningMessage(t('htmlAssetsTruncated').replace('{name}', () => joinNames(truncated.map((x) => x.name))));
    }
}

/**
 * 中身だけ届いた（場所の分からない）D&D で、ローカル参照のある HTML・md があったら 1 回知らせる（D4）。
 * VS Code 版はエクスプローラーからの D&D を案内し、Electron 版（appName = Fractal）は Finder からやり直す案内にする。
 * @param items 届いたファイルの名前と countLocalRefsInContent の件数（0 件のものは無視）
 */
export function notifyDropWithoutPath(items: Array<{ name: string; count: number }>): void {
    if (!vscode) { return; }
    const hit = items.filter((x) => x && x.count > 0);
    if (hit.length === 0) { return; }
    const total = hit.reduce((s, x) => s + x.count, 0);
    const key = /fractal/i.test(String(vscode.env.appName || '')) ? 'htmlAssetsDropNoPath' : 'htmlAssetsFinderNoPath';
    void vscode.window.showWarningMessage(fill(key, joinNames(hit.map((x) => x.name)), total));
}

// 1 回の操作が host への message 何通かに分かれて届く経路（outliner の複数 node の貼り付けは node ごとに
// handleFileAssetCross が来る）向け: 少し待ってまとめ、notifyHtmlAssetResults を 1 回だけ呼ぶ。
const QUEUE_DELAY_MS = 400;
let queued: Array<{ name: string; result: Pick<HtmlTransferResult, 'outside' | 'failed' | 'truncated'> }> = [];
let queueTimer: ReturnType<typeof setTimeout> | null = null;

/** notifyHtmlAssetResults の「まとめて 1 回」版（最後に積まれてから 400ms 来なければ、それまでの分を 1 回で知らせる） */
export function queueHtmlAssetResults(items: Array<{ name: string; result: Pick<HtmlTransferResult, 'outside' | 'failed' | 'truncated'> } | null | undefined>): void {
    for (const x of items) { if (x && x.result) { queued.push(x); } }
    if (queued.length === 0) { return; }
    // 積むたびに待ち直す（同じ D&D のファイルの分とフォルダの分が少しずれて届いても 1 回にまとめる）
    if (queueTimer) { clearTimeout(queueTimer); }
    queueTimer = setTimeout(() => {
        const batch = queued;
        queued = [];
        queueTimer = null;
        notifyHtmlAssetResults(batch);
    }, QUEUE_DELAY_MS);
}

// spec 20261119-1746 D4: md エディタへの中身だけの D&D（VS Code 版の Finder）は 1 ファイル 1 message で届く。
// ローカル参照のある HTML・md を少し待ってまとめ、notifyDropWithoutPath を 1 回だけ呼ぶ（queueHtmlAssetResults と同じ 400ms）。
// 3 provider（standalone outliner の sidepanel・Notes・standalone md）が共有する
const DROP_NO_PATH_DELAY_MS = 400;
let dropNoPathQueue: Array<{ name: string; count: number }> = [];
let dropNoPathTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * 中身だけ届いた HTML・md のローカル参照を数え、1 件以上なら D4 の案内の待ち行列に積む（0 件・数えられないものは何もしない）。
 * @param name 落としたファイルの名前（案内に出す）
 * @param content 届いた中身（HTML はバイト列のまま・md は文字列でよい）
 */
export function queueDropWithoutPath(name: string, content: Buffer | string): void {
    let count = 0;
    try { count = countLocalRefsInContent(name, content); } catch { count = 0; }
    if (count <= 0) { return; }
    dropNoPathQueue.push({ name, count });
    if (dropNoPathTimer) { clearTimeout(dropNoPathTimer); } // 積むたびに待ち直す（queueHtmlAssetResults と同じ）
    dropNoPathTimer = setTimeout(() => {
        const batch = dropNoPathQueue;
        dropNoPathQueue = [];
        dropNoPathTimer = null;
        notifyDropWithoutPath(batch);
    }, DROP_NO_PATH_DELAY_MS);
}
