/**
 * notes-sync-global — Notes のパネルの Tools タブの同期の欄の「このノート」（spec 20261214-1335-sync-global-defaults D2・D5 / ADR-0021）
 *
 * standalone-notes.html（本物の notes-body-html.js・notes-file-panel.js）に host の message（notesSyncSettings・notesS3Status・
 * notesGDriveStatus・notesS3Progress）を送り、画面を本物のクリックで操作して、host へ頼んだ message（__testApi.notesMessages — 本番の
 * notes-host-bridge.js と同じ type）を確かめる。host の側（実効の値の決め方・上書きの保存場所・全体の同期先に合わせる）は
 * test/unit/sync-global-defaults.spec.ts（SGD-AC-1〜3）。
 *
 * SGD-AC-4: このノートの自動同期（Fractal に従う / オン / オフ — この PC だけ）と実効の値（どの Fractal の設定か）・同期先が無くその Fractal が
 *           同期するなら「Fractal「…」の同期先で同期します」（使えなければわけ）・同期先が Fractal と違えば「Fractal の同期先に合わせる」（確かめて
 *           から）。2026-12-14 の改め: 全体 = そのノートの Fractal（全体の切り替えは Tools タブに置かない — Fractal の設定の画面: SGD-AC-5）。
 *           Tools タブの「S3 / Google Drive にあるノートを開く…」は外した（同じ日の決定）。2026-12-15 の改め: S3 のパスの欄の既定（その Fractal の
 *           S3 の置き場所）が変わったら、手で書き換えていない欄は新しい既定に
 */
import { test, expect, type Page } from '@playwright/test';

type Msg = Record<string, unknown>;

async function boot(page: Page): Promise<void> {
    await page.goto('/standalone-notes.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    await page.evaluate(() => (window as any).__testApi.initNotesPanel([], null, null, null, 'shop'));
    await page.click('.file-panel-tab[data-tab="tools"]');
}
const send = (page: Page, msg: Msg) => page.evaluate((m) => (window as any).__testApi.emitHostMessage(m), msg);
const sent = (page: Page, type: string) => page.evaluate((t) => (window as any).__testApi.notesMessages.filter((m: Msg) => m.type === t), type);
const clearSent = (page: Page) => page.evaluate(() => { (window as any).__testApi.notesMessages.length = 0; });

const S3_READY = { type: 'notesS3Status', bucketPath: '', defaultBucketPath: '', credentialSource: 'cli', hasCredentials: true, region: 'us-east-1' };
const driveStatus = (o: Msg) => ({ type: 'notesGDriveStatus', available: true, clientSource: 'fractal', signedIn: true, account: { email: 'person@example.com' }, folder: null, ...o });
/** host の同期の欄の状態（全体の設定は host が差し替え口から読んだもの） */
const settings = (global: Msg, note: Msg) => ({
    type: 'notesSyncSettings',
    global: { enabled: false, target: null, autoSync: false, delaySeconds: 30, fractal: 'work', ...global },
    note: { hasLocation: true, location: { kind: 's3', uri: 's3://my-bucket/Fractal/shop/' }, matchesGlobal: false, autoOverride: 'inherit', autoEffective: false, autoSource: 'off', globalLocation: null, globalProblem: '', ...note },
});

test.describe('SGD-AC-4 Tools タブの同期の欄の「このノート」', () => {
    test('SGD-AC-4 このノートの自動同期（Fractal に従う / オン / オフ — この PC だけ）: 押すと host に頼み（notesSyncSetAutoOverride）、実効の値（どの Fractal の設定から来たか）を出す。Tools タブを開くと状態を頼む', async ({ page }) => {
        await boot(page);
        // Tools タブを開くと状態を頼む（このハーネスはタブの受け口が 2 重 — 数は見ない。ほかのタブでは頼まない）
        await page.click('.file-panel-tab[data-tab="notes"]');
        await clearSent(page);
        await page.click('.file-panel-tab[data-tab="notes"]');
        expect(await sent(page, 'notesSyncGetSettings')).toEqual([]);
        await page.click('.file-panel-tab[data-tab="tools"]');
        expect((await sent(page, 'notesSyncGetSettings')).length).toBeGreaterThan(0);
        await send(page, S3_READY);
        const inherit = page.locator('#syncNoteAutoInherit');
        const on = page.locator('#syncNoteAutoOn');
        const off = page.locator('#syncNoteAutoOff');
        const effective = page.locator('#syncNoteAutoEffective');
        await expect(inherit).toHaveText('As the Fractal');
        await expect(page.locator('#syncNoteAuto')).toHaveAttribute('aria-label', 'Auto sync on this computer');
        // 状態がまだ来ていない — 実効の値は出さない（全体に従うを選んだ形）
        await expect(inherit).toHaveAttribute('aria-checked', 'true');
        await expect(effective).toBeHidden();
        // その Fractal は同期しない設定（無効）
        await send(page, settings({}, {}));
        await expect(effective).toBeVisible();
        await expect(effective).toHaveText('Now off (Fractal “work” does not sync)');
        // どの Fractal にも入っていない
        await send(page, settings({ fractal: null }, {}));
        await expect(effective).toHaveText('Now off (this note is not in a Fractal)');
        // その Fractal の自動同期がオン — どの Fractal の設定から来たかを出す
        await send(page, settings({ enabled: true, autoSync: true }, { autoEffective: true, autoSource: 'global' }));
        await expect(effective).toHaveText('Now on (Fractal “work”)');
        await send(page, settings({ enabled: true, autoSync: false, fractal: 'home' }, { autoEffective: false, autoSource: 'global' }));
        await expect(effective).toHaveText('Now off (Fractal “home”)');
        await send(page, settings({ enabled: true, autoSync: true }, { autoEffective: true, autoSource: 'global' }));
        // このノートだけオフ — host に頼む（画面は押したところを先に選ぶ）→ host が実効の値を返す
        await clearSent(page);
        await off.click();
        expect(await sent(page, 'notesSyncSetAutoOverride')).toEqual([{ type: 'notesSyncSetAutoOverride', value: 'off' }]);
        await expect(off).toHaveAttribute('aria-checked', 'true');
        await expect(inherit).toHaveAttribute('aria-checked', 'false');
        await send(page, settings({ enabled: true, autoSync: true }, { autoOverride: 'off', autoEffective: false, autoSource: 'note' }));
        await expect(effective).toHaveText('Now off (this note, on this computer)');
        // 同じものをもう一度押しても頼み直さない
        await off.click();
        expect((await sent(page, 'notesSyncSetAutoOverride')).length).toBe(1);
        await on.click();
        await send(page, settings({ enabled: true, autoSync: true }, { autoOverride: 'on', autoEffective: true, autoSource: 'note' }));
        await expect(effective).toHaveText('Now on (this note, on this computer)');
        await expect(on).toHaveAttribute('aria-checked', 'true');
        await inherit.click();
        expect((await sent(page, 'notesSyncSetAutoOverride')).map((m: Msg) => m.value)).toEqual(['off', 'on', 'inherit']);
        // Fractal が同期しなくても、このノートの上書きは効く（host の値のまま）
        await send(page, settings({}, { autoOverride: 'on', autoEffective: true, autoSource: 'note' }));
        await expect(on).toHaveAttribute('aria-checked', 'true');
        await expect(effective).toHaveText('Now on (this note, on this computer)');
        // 自動同期の状態は今までどおり同期ボタンのすぐ下（この欄はその上）
        expect(await page.evaluate(() => document.getElementById('s3BtnSync')!.nextElementSibling!.id)).toBe('s3AutoSyncStatus');
    });

    test('SGD-AC-4 同期先が無くその Fractal が同期するなら「Fractal「…」の同期先で同期します」（S3 = s3://…/・Google Drive = マイドライブ › Fractal › … — 相手の名前を決め打ちしない）。使えなければわけ。Fractal の同期先が Drive ならその欄を出す', async ({ page }) => {
        await boot(page);
        await send(page, S3_READY);
        const hint = page.locator('#syncNoteGlobalHint');
        const adopt = page.locator('#syncAdoptGlobal');
        // 全体を使っていない — 何も出さない
        await send(page, settings({}, { hasLocation: false, location: null }));
        await expect(hint).toBeHidden();
        await expect(adopt).toBeHidden();
        // 全体の同期先 = S3
        await send(page, settings({ enabled: true, target: 's3' }, { hasLocation: false, location: null, globalLocation: { kind: 's3', uri: 's3://my-bucket/Fractal/shop/' } }));
        await expect(hint).toBeVisible();
        await expect(hint).toHaveText('This note has no sync location yet. It syncs with the sync location of Fractal “work”: s3://my-bucket/Fractal/shop/');
        await expect(adopt).toBeHidden();
        await expect(page.locator('#syncTargetS3')).toHaveAttribute('aria-checked', 'true');
        // 全体の同期先 = Google Drive — 同期先の無いノートは Drive の欄を出す（最初の同期はそこで）。文に S3 を入れない
        await send(page, driveStatus({}));
        await send(page, settings({ enabled: true, target: 'gdrive' }, { hasLocation: false, location: null, globalLocation: { kind: 'gdrive', name: 'shop' } }));
        await expect(hint).toHaveText('This note has no sync location yet. It syncs with the sync location of Fractal “work”: My Drive › Fractal › shop');
        await expect(hint).not.toContainText('S3');
        await expect(page.locator('#syncTargetGDrive')).toHaveAttribute('aria-checked', 'true');
        await expect(page.locator('#syncPaneGDrive')).toBeVisible();
        await expect(page.locator('#s3BtnSync')).toHaveText('Google Drive Sync');
        // 使えない（ログインしていない・既定のバケットが無い）— わけを出す（注意の色）
        await send(page, settings({ enabled: true, target: 'gdrive' }, { hasLocation: false, location: null, globalLocation: { kind: 'gdrive', name: 'shop' }, globalProblem: 'Sign in to Google Drive to sync this note.' }));
        await expect(hint).toHaveText('The sync location of Fractal “work” cannot be used now: Sign in to Google Drive to sync this note.');
        await expect(hint).toHaveClass(/attention/);
        // 文字として出す（host から来た名前を HTML として読まない）
        await send(page, settings({ enabled: true, target: 'gdrive' }, { hasLocation: false, location: null, globalLocation: { kind: 'gdrive', name: '<b>shop</b>' } }));
        await expect(hint).toHaveText('This note has no sync location yet. It syncs with the sync location of Fractal “work”: My Drive › Fractal › <b>shop</b>');
        expect(await page.locator('#syncNoteGlobalHint b').count()).toBe(0);
    });

    test('SGD-AC-4 同期先が Fractal と違えば「Fractal の同期先に合わせる」— 押すと確かめ（どこからどこへ・前の同期先は消さない）、取り消せば何もせず、合わせると host に頼む（notesSyncAdoptGlobal — 同期の間は押せない）。Fractal の決まりの中なら出さない', async ({ page }) => {
        await boot(page);
        await send(page, { ...S3_READY, bucketPath: 'my-bucket/backup' });
        const adopt = page.locator('#syncAdoptGlobal');
        const st = settings({ enabled: true, target: 's3' }, {
            hasLocation: true, location: { kind: 's3', uri: 's3://my-bucket/backup/' }, matchesGlobal: false, globalLocation: { kind: 's3', uri: 's3://my-bucket/Fractal/shop/' },
        });
        await send(page, st);
        await expect(adopt).toBeVisible();
        await expect(adopt).toHaveText('Use the Fractal’s Sync Location');
        await expect(page.locator('#syncNoteGlobalHint')).toBeHidden();
        await clearSent(page);
        await adopt.click();
        const dialog = page.locator('#s3ConfirmOverlay');
        await expect(dialog).toContainText('This note will sync with s3://my-bucket/Fractal/shop/ instead of s3://my-bucket/backup/.');
        await expect(dialog).toContainText('Nothing at s3://my-bucket/backup/ is deleted.');
        await dialog.locator('button', { hasText: 'Cancel' }).click();
        await expect(dialog).toHaveCount(0);
        expect(await sent(page, 'notesSyncAdoptGlobal')).toEqual([]);
        await adopt.click();
        await expect(page.locator('#s3ConfirmOk')).toHaveText('Switch');
        await page.click('#s3ConfirmOk');
        expect(await sent(page, 'notesSyncAdoptGlobal')).toEqual([{ type: 'notesSyncAdoptGlobal' }]);
        await expect(adopt).toBeDisabled();
        await expect(page.locator('#s3BtnSync')).toBeDisabled();
        await send(page, { type: 'notesS3Progress', phase: 'complete', message: 'Synced' });
        await expect(adopt).toBeEnabled();
        // 合わせた — 全体の決まりの中（host が出し直す）: もう出さない
        await send(page, settings({ enabled: true, target: 's3' }, { hasLocation: true, location: { kind: 's3', uri: 's3://my-bucket/Fractal/shop/' }, matchesGlobal: true, globalLocation: { kind: 's3', uri: 's3://my-bucket/Fractal/shop/' } }));
        await expect(adopt).toBeHidden();
        // 全体の同期先が Drive で、ノートは S3 — Drive の文で確かめる（相手の名前を決め打ちしない）
        await send(page, settings({ enabled: true, target: 'gdrive' }, { hasLocation: true, location: { kind: 's3', uri: 's3://my-bucket/backup/' }, matchesGlobal: false, globalLocation: { kind: 'gdrive', name: 'shop' } }));
        await adopt.click();
        await expect(dialog).toContainText('This note will sync with My Drive › Fractal › shop instead of s3://my-bucket/backup/.');
        await dialog.locator('button', { hasText: 'Cancel' }).click();
        // 全体を使っていない・全体の同期先が無い — 出さない
        await send(page, settings({ enabled: false, target: 's3' }, { hasLocation: true, matchesGlobal: false, globalLocation: null }));
        await expect(adopt).toBeHidden();
        await send(page, settings({ enabled: true, target: null }, { hasLocation: true, matchesGlobal: false, globalLocation: null }));
        await expect(adopt).toBeHidden();
    });

    test('SGD-AC-4 Tools タブに「S3 / Google Drive にあるノートを開く…」は無い（2026-12-14 の決定 — Fractal の道具: Notes の一覧の見出し・コマンド・デスクトップ版の File のメニュー）', async ({ page }) => {
        await boot(page);
        await send(page, S3_READY);
        await expect(page.locator('#syncOpenRemoteNote')).toHaveCount(0);
        await expect(page.locator('#notesSyncSection')).not.toContainText('Open a note from S3 / Google Drive');
    });
});

test.describe('SGD-AC-4 2026-12-14 のレビューの直し（Tools タブ）', () => {
    test('SGD-AC-4 実効の自動同期がオンでも動かないとき（同期先が無い・この PC でまだ同期していない）は「まだ動いていません: わけ」を出す。動ける・オフなら出さない（レビュー 8）', async ({ page }) => {
        await boot(page);
        await send(page, S3_READY);
        const blocked = page.locator('#syncNoteAutoBlocked');
        await send(page, { ...settings({ enabled: true, autoSync: true }, { hasLocation: false, location: null, autoEffective: true, autoSource: 'global' }), autoBlocked: 'noLocation' });
        await expect(page.locator('#syncNoteAutoEffective')).toHaveText('Now on (Fractal “work”)');
        await expect(blocked).toBeVisible();
        await expect(blocked).toHaveText('Not running yet: this note has no sync location yet — sync it once with the sync button.');
        await expect(blocked).toHaveClass(/attention/);
        await send(page, { ...settings({}, { autoOverride: 'on', autoEffective: true, autoSource: 'note' }), autoBlocked: 'needsFirstSync' });
        await expect(blocked).toHaveText('Not running yet: this note has not been synced on this computer yet — sync it once with the sync button.');
        await send(page, { ...settings({}, { autoOverride: 'on', autoEffective: true, autoSource: 'note' }), autoBlocked: null });
        await expect(blocked).toBeHidden();
        await send(page, { ...settings({}, { autoEffective: false }), autoBlocked: 'noLocation' });
        await expect(blocked).toBeHidden();
    });

    test('SGD-AC-4 閉じている間の同期（起動したとき）で知らせたこと（両方残した・消せなかった）は、開いたときに「HH:MM に同期」の title と注意の色で出す（レビュー 1）', async ({ page }) => {
        await boot(page);
        await send(page, { ...S3_READY, bucketPath: 'my-bucket/Fractal/shop' });
        const status = page.locator('#s3AutoSyncStatus');
        const detail = 'S3 auto sync (shop): Both versions were kept in: pic.png';
        await send(page, { type: 'notesS3AutoSyncStatus', state: 'synced', at: Date.UTC(2026, 11, 14, 6, 5), detail });
        await expect(status).toBeVisible();
        await expect(status).toHaveAttribute('title', detail);
        await expect(status).toHaveClass(/attention/);
        // 手動の同期のあと（detail が無い）— ふつうの「HH:MM に同期」
        await send(page, { type: 'notesS3AutoSyncStatus', state: 'synced', at: Date.UTC(2026, 11, 14, 6, 6) });
        await expect(status).not.toHaveClass(/attention/);
        expect(await status.getAttribute('title')).toBeNull();
    });
});

test.describe('SGD-AC-4 2 回目のレビューの直し（Tools タブ）', () => {
    test('SGD-AC-4 このノートの自動同期の pill（role="radio"）は ← → Home End で選べる（2 回目のレビュー 8b — Fractal の設定の画面と同じ radio-pills.js）', async ({ page }) => {
        await boot(page);
        await send(page, S3_READY);
        await send(page, settings({ enabled: true, autoSync: true }, { autoEffective: true, autoSource: 'global' }));
        await clearSent(page);
        await page.focus('#syncNoteAutoInherit');
        await page.keyboard.press('ArrowRight');
        await expect(page.locator('#syncNoteAutoOn')).toBeFocused();
        await expect(page.locator('#syncNoteAutoOn')).toHaveAttribute('aria-checked', 'true');
        await page.keyboard.press('ArrowRight');
        await expect(page.locator('#syncNoteAutoOff')).toHaveAttribute('aria-checked', 'true');
        await page.keyboard.press('ArrowRight');   // 端で回る
        await expect(page.locator('#syncNoteAutoInherit')).toBeFocused();
        await page.keyboard.press('End');
        await expect(page.locator('#syncNoteAutoOff')).toBeFocused();
        await page.keyboard.press('ArrowLeft');
        await expect(page.locator('#syncNoteAutoOn')).toHaveAttribute('aria-checked', 'true');
        expect((await sent(page, 'notesSyncSetAutoOverride')).map((m: Msg) => m.value)).toEqual(['on', 'off', 'inherit', 'off', 'on']);
        // 同期先（S3 / Google Drive）の pill も
        await page.focus('#syncTargetS3');
        await page.keyboard.press('ArrowRight');
        await expect(page.locator('#syncTargetGDrive')).toHaveAttribute('aria-checked', 'true');
        await expect(page.locator('#syncPaneGDrive')).toBeVisible();
    });
});

test.describe('SGD-AC-4 2026-12-15 の改め（Tools タブ — Fractal ごとの S3 の置き場所）', () => {
    test('SGD-AC-4 S3 のパスの欄: 同期先の無いノートの既定のパス（その Fractal の S3 の置き場所 — host が決める）が変わったら、手で書き換えていなければ新しい既定にする（書き換えていれば残す・保存したパスがあればそれ）', async ({ page }) => {
        await boot(page);
        const input = page.locator('#s3BucketPathInput');
        await send(page, { ...S3_READY, defaultBucketPath: 'team-bucket/work/Fractal/shop' });
        await expect(input).toHaveValue('team-bucket/work/Fractal/shop');
        // その Fractal の場所を変えた
        await send(page, { ...S3_READY, defaultBucketPath: 'team-bucket/other/Fractal/shop' });
        await expect(input).toHaveValue('team-bucket/other/Fractal/shop');
        // 場所が無くなった（使えない形など）— 前の既定を残さない
        await send(page, { ...S3_READY, defaultBucketPath: '' });
        await expect(input).toHaveValue('');
        // 空にした — 共通の設定 fractal.s3Bucket
        await send(page, { ...S3_READY, defaultBucketPath: 'common-bucket/Fractal/shop' });
        await expect(input).toHaveValue('common-bucket/Fractal/shop');
        // 手で書き換えた — 残す
        await input.fill('my-bucket/own');
        await send(page, { ...S3_READY, defaultBucketPath: 'team-bucket/work/Fractal/shop' });
        await expect(input).toHaveValue('my-bucket/own');
        // 保存したパスがあればそれ（今のパスは動かさない）
        await send(page, { ...S3_READY, bucketPath: 'team-bucket/saved', defaultBucketPath: 'team-bucket/work/Fractal/shop' });
        await expect(input).toHaveValue('team-bucket/saved');
    });
});
