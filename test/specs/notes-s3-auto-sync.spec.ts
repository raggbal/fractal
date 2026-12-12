/**
 * notes-s3-auto-sync — Notes のパネルの同期ボタンのそばの自動同期の状態（spec 20261211-1506-s3-auto-sync D6 / ADR-0019）
 *
 * standalone-notes.html（本物の notes-body-html.js・notes-file-panel.js）に host の notesS3AutoSyncStatus を送り、Tools タブの同期ボタンの
 * すぐ下の文字を確かめる（host 側の状態の移り変わりは test/unit/s3-auto-sync.spec.ts の S3A-AC-3）。
 *
 * S3A-AC-3: あと N 秒（この画面で数える）・同期中・HH:MM に同期・失敗（title に理由）。オフ・まだ何も無いときは何も出さない。
 *           文字を書き換えるだけで focus は取らない（L-20261202-key-routing-across-panes）
 */
import { test, expect } from '@playwright/test';

test.describe('S3A-AC-3 Notes のパネルの同期ボタンのそばの状態', () => {
    test.beforeEach(async ({ page }) => {
        await page.goto('/standalone-notes.html');
        await page.waitForFunction(() => (window as any).__testApi?.ready);
    });

    test('S3A-AC-3 あと N 秒（数える）・同期中・HH:MM に同期・失敗（title に理由）を同期ボタンのすぐ下に出し、オフにしたら消える。focus は取らない', async ({ page }) => {
        const send = (msg: Record<string, unknown>) => page.evaluate((m) => (window as any).__testApi.emitHostMessage(m), msg);
        await page.click('.file-panel-tab[data-tab="tools"]');
        const el = page.locator('#s3AutoSyncStatus');
        // 同期ボタンのすぐ下（同じ並びの次）
        expect(await page.evaluate(() => document.getElementById('s3BtnSync')!.nextElementSibling!.id)).toBe('s3AutoSyncStatus');
        await expect(el).toBeHidden();   // まだ何も無い

        // focus を持っている欄（S3 のパスの入力欄）から focus を取らない
        await page.click('#s3BucketPathInput');
        const focusedBefore = await page.evaluate(() => document.activeElement && document.activeElement.id);
        expect(focusedBefore).toBe('s3BucketPathInput');

        await send({ type: 'notesS3AutoSyncStatus', state: 'pending', remainingMs: 3000 });
        await expect(el).toBeVisible();
        await expect(el).toHaveText('Auto sync in 3 s');
        await expect(el).toHaveText('Auto sync in 2 s', { timeout: 2500 });   // この画面で 1 秒ごとに数える
        await expect(el).toHaveAttribute('data-state', 'pending');

        await send({ type: 'notesS3AutoSyncStatus', state: 'syncing' });
        await expect(el).toHaveText('Syncing…');
        await page.waitForTimeout(1200);
        await expect(el).toHaveText('Syncing…');   // 数えるのは止めた

        const at = await page.evaluate(() => new Date(2026, 11, 11, 9, 5, 0).getTime());
        await send({ type: 'notesS3AutoSyncStatus', state: 'synced', at });
        await expect(el).toHaveText('Synced at 09:05');
        expect(await el.getAttribute('title')).toBeNull();

        await send({ type: 'notesS3AutoSyncStatus', state: 'failed', at, reason: 'The bucket does not exist (NoSuchBucket).' });
        await expect(el).toHaveText('Sync failed');
        await expect(el).toHaveAttribute('title', 'The bucket does not exist (NoSuchBucket).');
        await expect(el).toHaveClass(/failed/);

        // オフにした（・S3 の場所が無い）— 消える
        await send({ type: 'notesS3AutoSyncStatus', state: 'off' });
        await expect(el).toBeHidden();
        await expect(el).toHaveText('');
        expect(await el.getAttribute('title')).toBeNull();
        await send({ type: 'notesS3AutoSyncStatus', state: 'synced', at });
        await expect(el).toBeVisible();
        await send({ type: 'notesS3AutoSyncStatus', state: 'idle' });
        await expect(el).toBeHidden();

        // 状態がどれだけ変わっても focus はそのまま（文字を書き換えるだけ）
        expect(await page.evaluate(() => document.activeElement && document.activeElement.id)).toBe('s3BucketPathInput');
    });

    test('S3A-AC-3 消すかどうかの確かめが要る（D5 で消さずに止めている）・最初の同期はボタンで（同期の基準がまだ無い）を出し、中身は title に（2026-12-11 のレビュー）', async ({ page }) => {
        const send = (msg: Record<string, unknown>) => page.evaluate((m) => (window as any).__testApi.emitHostMessage(m), msg);
        await page.click('.file-panel-tab[data-tab="tools"]');
        const el = page.locator('#s3AutoSyncStatus');
        const held = '0 file(s) on this computer and 3 on S3 disappeared since the last sync.';
        await send({ type: 'notesS3AutoSyncStatus', state: 'held', at: Date.now(), reason: held });
        await expect(el).toBeVisible();
        await expect(el).toHaveText('Deletes held — press S3 Sync to decide');
        await expect(el).toHaveAttribute('title', held);
        await expect(el).toHaveClass(/attention/);
        await expect(el).toHaveAttribute('data-state', 'held');
        const first = 'S3 auto sync (shop) waits for the first sync on this computer.';
        await send({ type: 'notesS3AutoSyncStatus', state: 'needs-manual', reason: first });
        await expect(el).toHaveText('Press S3 Sync once to start auto sync');
        await expect(el).toHaveAttribute('title', first);
        await expect(el).toHaveClass(/attention/);
        // ほかの状態に変われば印も title も外す
        await send({ type: 'notesS3AutoSyncStatus', state: 'syncing' });
        await expect(el).toHaveText('Syncing…');
        await expect(el).not.toHaveClass(/attention/);
        expect(await el.getAttribute('title')).toBeNull();
    });

    test('S3A-AC-3 Tools タブを開く前に来た状態も、開いたときに出ている（隠れたタブの中でも書き換える）', async ({ page }) => {
        await page.evaluate(() => (window as any).__testApi.emitHostMessage({ type: 'notesS3AutoSyncStatus', state: 'syncing' }));
        await page.click('.file-panel-tab[data-tab="tools"]');
        await expect(page.locator('#s3AutoSyncStatus')).toHaveText('Syncing…');
    });
});
