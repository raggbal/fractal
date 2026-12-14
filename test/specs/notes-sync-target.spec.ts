/**
 * notes-sync-target — Notes のパネルの Tools タブの同期（spec 20261214-0000-gdrive-sync D6・D7 / ADR-0020）
 *
 * standalone-notes.html（本物の notes-body-html.js・notes-file-panel.js）に host の message（notesS3Status・notesGDriveStatus・notesS3Progress・
 * notesS3AutoSyncStatus・notesS3UseBucketPath）を送り、画面を本物のクリックで操作して、host へ頼んだ message（__testApi.notesMessages —
 * 本番の notes-host-bridge.js と同じ type）を確かめる。host の側（同じ名前の確かめ・受け取る・ログイン）は test/unit/gdrive-sync-layout.spec.ts
 * （GDS-AC-3）と gdrive-sync.spec.ts・gdrive-auth.spec.ts。
 *
 * GDS-AC-4: ノートごとに S3 / Google Drive を選ぶ（ラジオ — 保存した同期先の欄を出す。Drive から S3 に戻すのは確かめてから）・Google でログイン /
 *           ログアウト（アカウントを出す — 文字として）・状態の表示（使えない版・ログイン・フォルダ・自動同期の状態は保存した同期先の文）・手動の同期の
 *           ボタンは同期先で（Drive のフォルダが無ければ Fractal/<ノート> をはじめる）・S3 の既定の同期先（未保存と出す）・S3 / Google Drive に
 *           あるノートを開く
 */
import { test, expect, type Page } from '@playwright/test';

type Msg = Record<string, unknown>;

async function boot(page: Page): Promise<void> {
    await page.goto('/standalone-notes.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    // note のフォルダの名前（Drive の Fractal/<ノート> に出る）
    await page.evaluate(() => (window as any).__testApi.initNotesPanel([], null, null, null, 'shop'));
    await page.click('.file-panel-tab[data-tab="tools"]');
}
const send = (page: Page, msg: Msg) => page.evaluate((m) => (window as any).__testApi.emitHostMessage(m), msg);
const sent = (page: Page, type: string) => page.evaluate((t) => (window as any).__testApi.notesMessages.filter((m: Msg) => m.type === t), type);
const clearSent = (page: Page) => page.evaluate(() => { (window as any).__testApi.notesMessages.length = 0; });

const S3_READY = { type: 'notesS3Status', bucketPath: '', defaultBucketPath: '', credentialSource: 'cli', hasCredentials: true, region: 'us-east-1' };
const driveStatus = (o: Msg) => ({ type: 'notesGDriveStatus', available: true, clientSource: 'fractal', signedIn: false, account: null, folder: null, ...o });

test.describe('GDS-AC-4 Notes のパネルの同期（S3 / Google Drive）', () => {
    // 2026-12-14: 同期の間にエディタを止める画面（sync-lock）の見出しが「Syncing with S3…」決め打ち（Google Drive の同期でも S3）だった
    test('GDS-AC-4 同期の間の画面は host の sync-lock の文（同期先の見出し・案内・最初の段）を出す。文が無い古い host なら HTML の文のまま', async ({ page }) => {
        await page.goto('/standalone-notes.html');
        await page.waitForFunction(() => (window as any).__testApi?.ready);
        await page.evaluate(() => {
            (window as any).__testApi.initOutliner({ version: 1, rootIds: [], nodes: {} });
            // 本番の Notes の HTML（src/notesWebviewContent.ts）と同じ overlay
            const o = document.createElement('div');
            o.className = 'outliner-s3-sync-overlay';
            o.innerHTML = '<div class="outliner-s3-sync-overlay-spinner"></div><p class="outliner-s3-sync-overlay-title">Syncing with S3…</p>'
                + '<p class="outliner-s3-sync-overlay-phase">Preparing…</p><p class="outliner-s3-sync-overlay-hint">Editor is locked during sync. Please wait.</p>';
            document.body.prepend(o);
        });
        const title = page.locator('.outliner-s3-sync-overlay-title');
        const hint = page.locator('.outliner-s3-sync-overlay-hint');
        const phase = page.locator('.outliner-s3-sync-overlay-phase');
        await send(page, { type: 'sync-lock', title: 'Google Drive と同期しています…', hint: '同期の間は編集できません。終わるまでお待ちください。', preparing: '準備しています…' });
        await expect(page.locator('body')).toHaveClass(/outliner-sync-locked/);
        await expect(title).toHaveText('Google Drive と同期しています…');
        await expect(hint).toHaveText('同期の間は編集できません。終わるまでお待ちください。');
        await expect(phase).toHaveText('準備しています…');
        // 段の文は sync-progress の文
        await send(page, { type: 'sync-progress', phase: 'downloading', message: '受け取っています…（3 件）' });
        await expect(phase).toHaveText('受け取っています…（3 件）');
        await send(page, { type: 'sync-applied', data: null });
        await expect(page.locator('body')).not.toHaveClass(/outliner-sync-locked/);
        // 文の無い sync-lock（古い host）— 見出しは前の文のまま（壊れない）・段は既定
        await send(page, { type: 'sync-lock' });
        await expect(title).toHaveText('Google Drive と同期しています…');
        await expect(phase).toHaveText('Preparing…');
    });

    test('GDS-AC-4 ノートごとに S3 / Google Drive を選ぶ: 最初は S3 の欄。S3 のパスが保存されていなければ既定の同期先（<既定のバケット>/Fractal/<ノート>）を入れて「未保存」と出し、保存したパスはそのまま。同期は入力欄のパスで・同じ名前で「別のノート」になったパスも入力欄へ', async ({ page }) => {
        await boot(page);
        await expect(page.locator('#syncTargetS3')).toHaveAttribute('aria-checked', 'true');
        await expect(page.locator('#syncTargetGDrive')).toHaveAttribute('aria-checked', 'false');
        await expect(page.locator('#syncPaneS3')).toBeVisible();
        await expect(page.locator('#syncPaneGDrive')).toBeHidden();
        await expect(page.locator('#notesSyncSection .file-panel-section-title')).toHaveText('Sync');
        const input = page.locator('#s3BucketPathInput');
        const hint = page.locator('#s3PathHint');

        // 保存したパスが無い — 既定の同期先を入れる（保存はしない）
        await send(page, { ...S3_READY, defaultBucketPath: 'my-bucket/Fractal/shop' });
        await expect(input).toHaveValue('my-bucket/Fractal/shop');
        await expect(hint).toBeVisible();
        await expect(hint).toHaveText(/^Not saved/);
        await expect(page.locator('#s3BtnSync')).toHaveText('Sync (Backup)');
        await expect(page.locator('#s3BtnSync')).toBeEnabled();
        expect(await sent(page, 'notesS3SaveBucketPath')).toEqual([]);
        await page.click('#s3SavePath');
        expect(await sent(page, 'notesS3SaveBucketPath')).toEqual([{ type: 'notesS3SaveBucketPath', bucketPath: 'my-bucket/Fractal/shop' }]);
        await expect(hint).toBeHidden();

        // 保存したパスがあれば、既定ではなくそのパス（動かさない）
        await send(page, { ...S3_READY, bucketPath: 'my-bucket/notes-backup', defaultBucketPath: 'my-bucket/Fractal/shop' });
        await expect(input).toHaveValue('my-bucket/notes-backup');
        await expect(hint).toBeHidden();

        // 同期は入力欄のパスで頼む。取り消された（同じ名前の確かめを閉じた）ら押せるように戻る
        await page.click('#s3BtnSync');
        expect(await sent(page, 'notesS3Sync')).toEqual([{ type: 'notesS3Sync', bucketPath: 'my-bucket/notes-backup' }]);
        await expect(page.locator('#s3BtnSync')).toBeDisabled();
        await send(page, { type: 'notesS3Progress', phase: 'cancelled', message: '' });
        await expect(page.locator('#s3BtnSync')).toBeEnabled();
        // host が「別のノート」で選んだパス（Fractal/<名前>-2）を入力欄へ — 保存はしないので「未保存」
        await send(page, { type: 'notesS3UseBucketPath', bucketPath: 'my-bucket/Fractal/shop-2' });
        await expect(input).toHaveValue('my-bucket/Fractal/shop-2');
        await expect(hint).toBeVisible();
    });

    test('GDS-AC-4 Google Drive の欄: ログインしていなければ「Google でログイン」（押すと host に頼み、待つ間は押せない）→ ログインしたアカウントと「ログアウト」。フォルダが無ければ同期で Fractal/<ノート> を作ると出し、同期のボタンはそれをはじめる（Remote / Local Delete は押せない）。アカウントは文字として出す', async ({ page }) => {
        await boot(page);
        await send(page, S3_READY);
        await clearSent(page);
        await page.click('#syncTargetGDrive');
        expect((await sent(page, 'notesGDriveGetStatus')).length).toBe(1);
        await expect(page.locator('#syncTargetGDrive')).toHaveAttribute('aria-checked', 'true');
        await expect(page.locator('#syncPaneGDrive')).toBeVisible();
        await expect(page.locator('#syncPaneS3')).toBeHidden();
        await send(page, driveStatus({}));
        // 最初の状態が来ても、選んだ欄（Drive）のまま
        await expect(page.locator('#syncTargetGDrive')).toHaveAttribute('aria-checked', 'true');
        await expect(page.locator('#gdriveAccount')).toHaveText('Not signed in to Google Drive');
        await expect(page.locator('#gdriveSignIn')).toBeVisible();
        await expect(page.locator('#gdriveSignOut')).toBeHidden();
        await expect(page.locator('#gdriveFolder')).toHaveText('Not synced yet — Google Drive Sync creates My Drive › Fractal › shop');
        await expect(page.locator('#s3BtnSync')).toHaveText('Google Drive Sync');
        await expect(page.locator('#s3BtnSync')).toBeDisabled();
        await expect(page.locator('#s3BtnRemoteDeleteUpload')).toBeDisabled();

        await page.click('#gdriveSignIn');
        expect((await sent(page, 'notesGDriveSignIn')).length).toBe(1);
        await expect(page.locator('#gdriveAccount')).toHaveText('Finish signing in in your browser…');
        await expect(page.locator('#gdriveSignIn')).toBeDisabled();
        await page.locator('#gdriveSignIn').click({ force: true });
        expect((await sent(page, 'notesGDriveSignIn')).length).toBe(1);   // 待つ間は頼み直さない

        // ログインした — アカウント（HTML として解釈しない）と「ログアウト」
        await send(page, driveStatus({ signedIn: true, account: { email: '<b>person</b>@example.com', name: 'Person' } }));
        await expect(page.locator('#gdriveAccount')).toHaveText('Signed in as <b>person</b>@example.com');
        expect(await page.locator('#gdriveAccount b').count()).toBe(0);
        await expect(page.locator('#gdriveSignIn')).toBeHidden();
        await expect(page.locator('#gdriveSignOut')).toBeVisible();
        await expect(page.locator('#s3BtnSync')).toBeEnabled();
        await expect(page.locator('#s3BtnRemoteDeleteUpload')).toBeDisabled();
        await expect(page.locator('#s3BtnLocalDeleteDownload')).toBeDisabled();

        // フォルダが無い — 同期は「はじめる」（host が Fractal/<ノート> を作る・同じ名前なら聞く）
        await page.click('#s3BtnSync');
        expect((await sent(page, 'notesGDriveStart')).length).toBe(1);
        expect(await sent(page, 'notesGDriveSync')).toEqual([]);
        expect(await sent(page, 'notesS3Sync')).toEqual([]);
        await expect(page.locator('#s3BtnSync')).toBeDisabled();
        await send(page, driveStatus({ signedIn: true, account: { email: 'person@example.com' }, folder: { id: 'fid-1', name: 'shop' } }));
        await send(page, { type: 'notesS3Progress', phase: 'complete', message: 'Synced: 2 uploaded' });
        await expect(page.locator('#s3BtnSync')).toBeEnabled();
        await expect(page.locator('#gdriveFolder')).toHaveText('My Drive › Fractal › shop');
        await expect(page.locator('#gdriveStatus')).toHaveText('Synced: 2 uploaded');
        await expect(page.locator('#s3BtnRemoteDeleteUpload')).toBeEnabled();
        await expect(page.locator('#s3BtnLocalDeleteDownload')).toBeEnabled();
        // フォルダができた — 次からは同期
        await page.click('#s3BtnSync');
        expect((await sent(page, 'notesGDriveSync')).length).toBe(1);
        await send(page, { type: 'notesS3Progress', phase: 'complete', message: 'Synced' });

        // ログアウト
        await page.click('#gdriveSignOut');
        expect((await sent(page, 'notesGDriveSignOut')).length).toBe(1);
        await send(page, driveStatus({ signedIn: false, folder: { id: 'fid-1', name: 'shop' } }));
        await expect(page.locator('#gdriveSignIn')).toBeVisible();
        await expect(page.locator('#s3BtnSync')).toBeDisabled();
    });

    test('GDS-AC-4 Drive とつないだ note は Google Drive の欄で開く。S3 に戻すのは確かめてから（Drive のファイルは消さない — notesGDriveUnlink）・取り消せばそのまま。Remote Delete & Upload は Drive のフォルダの名前で確かめる', async ({ page }) => {
        await boot(page);
        await send(page, S3_READY);
        await send(page, driveStatus({ signedIn: true, account: { email: 'person@example.com' }, folder: { id: 'fid-1', name: 'shop' } }));
        await expect(page.locator('#syncTargetGDrive')).toHaveAttribute('aria-checked', 'true');
        await expect(page.locator('#syncPaneGDrive')).toBeVisible();

        await page.click('#s3BtnRemoteDeleteUpload');
        await expect(page.locator('#s3ConfirmOverlay')).toContainText('My Drive › Fractal › shop');
        await page.locator('#s3ConfirmOverlay button', { hasText: 'Cancel' }).click();
        await expect(page.locator('#s3ConfirmOverlay')).toHaveCount(0);
        expect(await sent(page, 'notesGDriveRemoteDeleteUpload')).toEqual([]);

        // S3 に戻す: 確かめ（取り消し → そのまま）
        await page.click('#syncTargetS3');
        await expect(page.locator('#s3ConfirmOverlay')).toContainText('Sync with S3 instead');
        await expect(page.locator('#s3ConfirmOverlay')).toContainText('The files in Google Drive are not deleted.');
        await page.locator('#s3ConfirmOverlay button', { hasText: 'Cancel' }).click();
        await expect(page.locator('#syncTargetGDrive')).toHaveAttribute('aria-checked', 'true');
        expect(await sent(page, 'notesGDriveUnlink')).toEqual([]);
        // 確かめて戻す — host が外したら S3 の欄
        await page.click('#syncTargetS3');
        await page.click('#s3ConfirmOk');
        expect((await sent(page, 'notesGDriveUnlink')).length).toBe(1);
        await send(page, driveStatus({ signedIn: true, account: { email: 'person@example.com' }, folder: null }));
        await expect(page.locator('#syncTargetS3')).toHaveAttribute('aria-checked', 'true');
        await expect(page.locator('#syncPaneS3')).toBeVisible();
        await expect(page.locator('#s3BtnSync')).toHaveText('Sync (Backup)');
    });

    test('GDS-AC-4 この版では使えない（Fractal のクライアントが入っていない）: その文と「設定を開く」（自分のクライアント — notesOpenSyncSettings）。ログインも同期も押せない', async ({ page }) => {
        await boot(page);
        await page.click('#syncTargetGDrive');
        await send(page, driveStatus({ available: false, clientSource: null }));
        await expect(page.locator('#gdriveAccount')).toHaveText(/^Google Drive sync is not available in this build/);
        await expect(page.locator('#gdriveSignIn')).toBeHidden();
        await expect(page.locator('#gdriveOpenSettings')).toBeVisible();
        await expect(page.locator('#s3BtnSync')).toBeDisabled();
        await page.click('#gdriveOpenSettings');
        expect(await sent(page, 'notesOpenSyncSettings')).toEqual([{ type: 'notesOpenSyncSettings', kind: 'gdrive' }]);
    });

    test('GDS-AC-4 自動同期の状態は保存した同期先のもの: Drive の note は「Google Drive 同期」の文。ほかの欄を見ている間（Drive をつなぐ前に Drive の欄を見ている）は出さない', async ({ page }) => {
        await boot(page);
        const el = page.locator('#s3AutoSyncStatus');
        // S3 の note（Drive のフォルダ無し）— S3 の文
        await send(page, S3_READY);
        await send(page, driveStatus({ signedIn: true }));
        await send(page, { type: 'notesS3AutoSyncStatus', state: 'needs-manual', reason: 'first' });
        await expect(el).toHaveText('Press S3 Sync once to start auto sync');
        // Drive の欄を見ている間は出さない（状態は S3 のもの）
        await page.click('#syncTargetGDrive');
        await expect(el).toBeHidden();
        await page.click('#syncTargetS3');
        await expect(el).toBeVisible();
        // Drive とつないだ — Drive の文
        await send(page, driveStatus({ signedIn: true, folder: { id: 'fid-1', name: 'shop' } }));
        await expect(page.locator('#syncTargetGDrive')).toHaveAttribute('aria-checked', 'true');
        await send(page, { type: 'notesS3AutoSyncStatus', state: 'held', reason: '3 files disappeared' });
        await expect(el).toHaveText('Deletes held — press Google Drive Sync to decide');
        await expect(el).toHaveAttribute('title', '3 files disappeared');
        await send(page, { type: 'notesS3AutoSyncStatus', state: 'needs-manual', reason: 'first' });
        await expect(el).toHaveText('Press Google Drive Sync once to start auto sync');
        // あと N 秒は受け取った時から数える（欄を出し直しても数え直さない）
        await send(page, { type: 'notesS3AutoSyncStatus', state: 'pending', remainingMs: 3000 });
        await expect(el).toHaveText('Auto sync in 3 s');
        await expect(el).toHaveText('Auto sync in 2 s', { timeout: 2500 });
        // 状態が来て欄を出し直した直後（同じ処理の中で読む）も、残りは数えたまま
        const status = driveStatus({ signedIn: true, account: { email: 'person@example.com' }, folder: { id: 'fid-1', name: 'shop' } });
        const right = await page.evaluate((m) => {
            (window as any).__testApi.emitHostMessage(m);
            return document.getElementById('s3AutoSyncStatus')!.textContent;
        }, status);
        expect(right).toMatch(/^Auto sync in [012] s$/);
    });

    test('GDS-AC-4 「S3 / Google Drive にあるノートを開く…」は見ている同期先で host に頼む（notesOpenNoteFromRemote — 一覧と置き場所は host が出す）', async ({ page }) => {
        await boot(page);
        await send(page, S3_READY);
        await expect(page.locator('#syncOpenRemoteNote')).toHaveText('Open a note from S3 / Google Drive…');
        await page.click('#syncOpenRemoteNote');
        await page.click('#syncTargetGDrive');
        await send(page, driveStatus({ signedIn: true }));
        await page.click('#syncOpenRemoteNote');
        expect(await sent(page, 'notesOpenNoteFromRemote')).toEqual([
            { type: 'notesOpenNoteFromRemote', kind: 's3' },
            { type: 'notesOpenNoteFromRemote', kind: 'gdrive' },
        ]);
    });

    // 2026-12-14 のレビュー
    test('GDS-AC-4 Drive のフォルダが見えない・ゴミ箱の中: その失敗の状態（folderMissing）が来たら「つなぎ直す」を出し（ほかの状態が来ても同じフォルダの間は出したまま）、押すと host に頼む（notesGDriveRelink — 待つ間は押せない）。つなぎ直して同期できたら消える', async ({ page }) => {
        await boot(page);
        await send(page, S3_READY);
        const folder = { id: 'fid-1', name: 'shop' };
        const account = { email: 'person@example.com' };
        await send(page, driveStatus({ signedIn: true, account, folder }));
        const relink = page.locator('#gdriveRelink');
        await expect(relink).toBeHidden();
        await send(page, driveStatus({ signedIn: true, account, folder, folderMissing: true, error: 'The Google Drive folder of this note is in the Google Drive trash, so nothing was changed.' }));
        await expect(relink).toBeVisible();
        await expect(relink).toHaveText('Reconnect');
        await expect(page.locator('#gdriveStatus')).toContainText('in the Google Drive trash');
        await send(page, driveStatus({ signedIn: true, account, folder }));
        await expect(relink).toBeVisible();
        await clearSent(page);
        await relink.click();
        expect(await sent(page, 'notesGDriveRelink')).toEqual([{ type: 'notesGDriveRelink' }]);
        await expect(relink).toBeDisabled();
        await expect(page.locator('#s3BtnSync')).toBeDisabled();
        await relink.click({ force: true });
        expect((await sent(page, 'notesGDriveRelink')).length).toBe(1);   // 待つ間は頼み直さない
        await send(page, driveStatus({ signedIn: true, account, folder: { id: 'fid-2', name: 'shop' } }));
        await send(page, { type: 'notesS3Progress', phase: 'complete', message: 'Synced' });
        await expect(relink).toBeHidden();
        await expect(page.locator('#s3BtnSync')).toBeEnabled();
        await expect(page.locator('#gdriveFolder')).toHaveText('My Drive › Fractal › shop');
    });

    test('GDS-AC-4 ログインを待っている間は、その前に出た状態が来ても「待っている」のまま（押せない）。host が待っていると知らせた（signingIn — ほかのパネルで始めたものも）なら待っていると出し、終わった（signInFinished・ログインした）ら戻る', async ({ page }) => {
        await boot(page);
        await send(page, S3_READY);
        await page.click('#syncTargetGDrive');
        await send(page, driveStatus({}));
        const accountEl = page.locator('#gdriveAccount');
        const signIn = page.locator('#gdriveSignIn');
        await signIn.click();
        await expect(accountEl).toHaveText('Finish signing in in your browser…');
        // 押す前に出ていた状態（Tools タブを開き直した — host はまだログインを始めていない）が届いた
        await send(page, driveStatus({}));
        await expect(accountEl).toHaveText('Finish signing in in your browser…');
        await expect(signIn).toBeDisabled();
        await send(page, driveStatus({ signingIn: true }));
        await expect(signIn).toBeDisabled();
        // 取り消した・時間切れ — この panel が押したログインが終わった
        await send(page, driveStatus({ signInFinished: true }));
        await expect(accountEl).toHaveText('Not signed in to Google Drive');
        await expect(signIn).toBeEnabled();
        // ほかのパネルで始めたログイン（host の signingIn）— このパネルも待っていると出す
        await send(page, driveStatus({ signingIn: true }));
        await expect(accountEl).toHaveText('Finish signing in in your browser…');
        await expect(signIn).toBeDisabled();
        await send(page, driveStatus({ signedIn: true, account: { email: 'person@example.com' } }));
        await expect(accountEl).toHaveText('Signed in as person@example.com');
    });
});
