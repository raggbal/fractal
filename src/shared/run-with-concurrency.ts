/**
 * run-with-concurrency.ts — items を最大 limit 並列で流す逐次プール（fail-fast）
 *
 * 同期のエンジン（sync-engine.ts）・note の同期の操作（sync-operations.ts）が使う（S3・Google Drive で共通 — spec 20261214-0000-gdrive-sync
 * D5）。前は s3-sdk-client.ts の中にあった（s3-sdk-client.ts は同じものを出す — TC-SDK-06）。vscode 非依存。
 */

/**
 * items を最大 limit 並列で fn に流す逐次プール。fail-fast:
 * 最初の reject 以降は新規 fn を開始せず、その例外を伝播する
 * (Promise.all 化すると全件開始してしまうため、逐次プールで縮退性を保つ)。
 */
export async function runWithConcurrency<T>(
    items: T[],
    limit: number,
    fn: (item: T) => Promise<void>,
): Promise<void> {
    let idx = 0;
    let failed = false;
    let firstError: unknown;
    const n = Math.max(1, Math.min(limit, items.length || 1));
    const worker = async (): Promise<void> => {
        // failed が立った後は新しい item を取り出さない (= 新規 fn を開始しない)
        while (idx < items.length && !failed) {
            const cur = items[idx++];
            try {
                await fn(cur);
            } catch (err) {
                if (!failed) {
                    failed = true;
                    firstError = err;
                }
                return;
            }
        }
    };
    const runners: Array<Promise<void>> = [];
    for (let i = 0; i < n; i++) runners.push(worker());
    await Promise.all(runners);
    if (failed) throw firstError;
}
