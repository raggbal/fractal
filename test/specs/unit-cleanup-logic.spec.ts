/**
 * v7 Cleanup Logic Unit Tests
 * - DOD-11: handleRemovePage has no workspace.fs.delete
 * - DOD-24: src/ has no unlinkSync/rmSync/rmdirSync
 * - DOD-15, 16, 31: FR-5 cleanup logic (Pass 1, Pass 2, false positive)
 */

import { test, expect } from '@playwright/test';
import { execSync } from 'child_process';
import path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { buildLiveSetPass1, buildPass2LiveImages, listAllMd, listAllImages, walkRecursive, scanSingleNoteCore, buildAllNotesCleanupGrouped } from '../../src/shared/cleanup-core';

const projectRoot = path.resolve(__dirname, '../..');

test.describe('v7 Cleanup Logic - Static Verification', () => {
    test('DOD-11: handleRemovePage does not call workspace.fs.delete', () => {
        const cmd = `grep -n 'workspace.fs.delete' "${projectRoot}/src/outlinerProvider.ts" || true`;
        const output = execSync(cmd, { encoding: 'utf-8' });

        // handleRemovePage 関数内 (L753-766 付近) に workspace.fs.delete があってはならない
        const lines = output.split('\n').filter(line => line.trim());
        const inHandleRemovePage = lines.some(line => {
            const lineNum = parseInt(line.split(':')[0], 10);
            return lineNum >= 753 && lineNum <= 770;
        });

        expect(inHandleRemovePage).toBe(false);
    });

    test('v7.2: switchTab に s3 参照が残っていない', () => {
        // 前は notes-file-panel.js のどこにも 's3' が無いことを見ていた。spec 20261214-0000-gdrive-sync D6 で Tools タブの同期の欄が
        // 同期先の値（'s3' / 'gdrive'）を持つようになったので、タブ（switchTab の中・タブを選ぶ呼び出し・タブのボタン）に s3 のタブが無いことを見る
        const panel = fs.readFileSync(path.join(projectRoot, 'src', 'shared', 'notes-file-panel.js'), 'utf-8');
        const start = panel.indexOf('function switchTab(tabName) {');
        expect(start).toBeGreaterThan(-1);
        const body = panel.slice(start, panel.indexOf('\n    }\n', start));
        expect(body).toContain("tabName === 'tools'");
        expect(body).not.toContain("'s3'");
        expect(panel).not.toMatch(/switchTab\(\s*'s3'\s*\)|currentTab\s*===\s*'s3'/);
        const html = fs.readFileSync(path.join(projectRoot, 'src', 'shared', 'notes-body-html.js'), 'utf-8');
        expect(html).not.toContain('data-tab="s3"');
    });

    test('v7.2: fractal.cleanUnusedFilesInCurrentNote コマンドが package.json に登録されている', () => {
        const cmd = `grep -n 'fractal.cleanUnusedFilesInCurrentNote' "${projectRoot}/package.json" || true`;
        const output = execSync(cmd, { encoding: 'utf-8' }).trim();
        expect(output).not.toBe('');
    });

    test('v7.2: filePanelCleanupCurrent ボタンが notes-body-html.js に存在する', () => {
        const cmd = `grep -n 'filePanelCleanupCurrent' "${projectRoot}/src/shared/notes-body-html.js" || true`;
        const output = execSync(cmd, { encoding: 'utf-8' }).trim();
        expect(output).not.toBe('');
    });

    test('v7.2: cleanupUnusedFilesCurrentNote bridge メソッドが notes-host-bridge.js に存在する', () => {
        const cmd = `grep -n 'cleanupUnusedFilesCurrentNote' "${projectRoot}/src/shared/notes-host-bridge.js" || true`;
        const output = execSync(cmd, { encoding: 'utf-8' }).trim();
        expect(output).not.toBe('');
    });

    test('v7.2: i18n notesCleanUnusedCurrentNote キーが en/ja に存在する', () => {
        const en = execSync(`grep -n 'notesCleanUnusedCurrentNote' "${projectRoot}/src/i18n/locales/en.ts" || true`, { encoding: 'utf-8' }).trim();
        const ja = execSync(`grep -n 'notesCleanUnusedCurrentNote' "${projectRoot}/src/i18n/locales/ja.ts" || true`, { encoding: 'utf-8' }).trim();
        expect(en).not.toBe('');
        expect(ja).not.toBe('');
    });

    test('v7.2: Tools タブの CSS に border がない', () => {
        const cmd = `grep -A3 'file-panel-tools-section' "${projectRoot}/src/shared/notes-body-html.js" | grep 'border' || true`;
        const output = execSync(cmd, { encoding: 'utf-8' }).trim();
        expect(output).toBe('');
    });

    test('DOD-24: src/ has no immediate delete APIs (unlinkSync, rmSync, rmdirSync)', () => {
        const cmd = `grep -rn 'unlinkSync\\|rmSync\\|rmdirSync' "${projectRoot}/src/" --include='*.ts' --include='*.js' | grep -v 'test/' | grep -v 'paste-asset-handler.ts' | grep -v 'drop-stream.ts' | grep -v 'notes-file-manager.ts' | grep -v 'flat-migrate.ts' || true`;
        const output = execSync(cmd, { encoding: 'utf-8' }).trim();

        // 例外 (DOD-24 除外リスト):
        // - paste-asset-handler.ts: cross-outliner cut-paste の move semantics (実害ゼロ)
        // - （spec 20261214-0000-gdrive-sync D5: notes-s3-sync.ts のファイルごとの除外はやめた — Local Delete & Download の削除は S3 と
        //   Google Drive で共通の sync-operations.ts へ移り、下の ALLOWED で行ごとに許す。notes-s3-sync.ts は S3 の入口だけで、消す行は無い）
        // - drop-stream.ts: ストリーミング D&D の中断時 temp ファイル削除 (ユーザーデータでない)
        // - notes-file-manager.ts: (a) 空 legacy pages/ dir の rmdirSync (remaining.length===0 ガード),
        //     (b) copy-error 時に「作成した dst コピー」のみ rollback rmSync (src ユーザーデータは消さない)。
        //     いずれもユーザーデータの unrecoverable 削除ではない。
        // - flat-migrate.ts: (a) executePlan rollback 時の逆順 rmSync (自分で作った dst コピーのみ復元用),
        //     (b) FR-MG-08 cleanupOldDirs: 移行成功後の旧 per-outliner サブフォルダ削除。呼び出し側が
        //     backup 成功 (FR-MG-07, note フォルダ全体を外部コピー) を確認した後にのみ実行 = recoverable。
        //     4 ガード (isFlatOut / !==noteDir / startsWith(noteDir+sep) / isDir) で noteDir 自身・外・親を
        //     絶対に消さない (全消し事故防止)。unrecoverable なユーザーデータ損失ではない
        //     (sprint 20260721-215959, ADRL-0002)。canvas が指す旧フォルダの中のファイルは先に救う（spec 20261207-1323 D8）
        // spec 20261207-1323-cleanup-reference-safety D6: notes-asset-mover.ts（Move to Other Note の元の後始末）は除外リストから外した。
        //   後始末は正典 census で数えて OS のゴミ箱へ移すだけ（完全に消す API を使わない）。ここで捕まえる
        // ユーザーの文書・画像・添付ではないもの（一時フォルダ・キャッシュ・Fractal の設定の sidecar）は行ごとに許す（理由つき）。
        // ファイルごとの除外にしない（同じファイルにユーザーのファイルを消す行が足されたら落ちるように）
        const ALLOWED: Array<{ file: RegExp; line: RegExp; why: string }> = [
            { file: /\/(notesEditorProvider|outlinerProvider)\.ts$|\/shared\/notes-message-handler\.ts$/, line: /rmSync\(mat\.tmpBase,/, why: 'D&D したフォルダを OS の一時フォルダに写した場所（materializeDroppedFolder）' },
            { file: /\/editorProvider\.ts$/, line: /unlinkSync\(sidecar\)/, why: '空になった .fractal.json（md の保存先の設定の sidecar）' },
            { file: /\/shared\/doc-extract-cache\.ts$/, line: /rmSync\(cachePath,/, why: '添付の本文の抽出キャッシュ（globalStorage）' },
            { file: /\/shared\/folderview-state\.ts$/, line: /unlinkSync\(p\)/, why: 'フォルダビューの開閉・表示の状態の sidecar' },
            { file: /\/shared\/notes-registry\.ts$/, line: /unlinkSync\(tmp\)/, why: 'レジストリを書くときの一時ファイル' },
            { file: /\/shared\/pdf-export-host\.ts$/, line: /rmSync/, why: 'PDF 書き出しの一時ファイル・一時フォルダ' },
            // spec 20261207-1238-s3-sync-merge: 手元のファイルを消すのは OS のゴミ箱（engine の trash — NotesFileManager.moveToTrash）だけ。
            // spec 20261214-0000-gdrive-sync D5: 同期の基準・エンジン・note の操作は S3 と Google Drive で共通のファイルへ移った（前は s3-sync-base.ts・
            // s3-per-file-sync.ts・notes-s3-sync.ts — 同じ行）
            { file: /\/sync-base\.ts$/, line: /fs\.rmSync\(target, \{ recursive: true, force: true \}\)/, why: '同期の基準（~/.fractal/sync-base の中だけ — removeUnderRoot が root の外を拒む）' },
            { file: /\/sync-engine\.ts$/, line: /fs\.unlinkSync\(tmpPath\)/, why: '同期が書きかけた一時ファイル（.fractal-sync-*.tmp — removeTemp が名前を確かめる）' },
            { file: /\/sync-operations\.ts$/, line: /try \{ fs\.unlinkSync\(tmp\); \} catch \{/, why: 'Local Delete & Download が受け取りかけた一時ファイル（受け取る一時フォルダの中 — 自分で作ったもの。受け取り直す前に消す）' },
            { file: /\/sync-operations\.ts$/, line: /fs\.rmSync\(fullPath, \{ recursive: true, force: true \}\);|fs\.unlinkSync\(fullPath\);/, why: 'Local Delete & Download（ユーザーが確かめて選ぶ「手元を全部消して受け取り直す」— 一覧を取れて、相手のファイルが全部届いてから消す。前は notes-s3-sync.ts のファイルごとの除外）' },
            // spec 20261214-0000-gdrive-sync（2026-12-14 のレビュー）: Local Delete & Download は note の直下の一時フォルダへ全部受け取ってから入れ替える
            { file: /\/sync-operations\.ts$/, line: /try \{ fs\.rmSync\(stage, \{ recursive: true, force: true \}\); \} catch \{/, why: 'Local Delete & Download が受け取った一時フォルダ（note の直下の .fractal-sync-<16 進>.tmp/ — 自分で作ったもの。入れ替えたあと・受け取りがそろわなかったとき。名前と置き場所を確かめてから消す）' },
            // spec 20261214-0000-gdrive-sync D5: Drive に埋もれたほかの端末の版を先頭に戻すとき、その版を通した一時ファイル
            { file: /\/gdrive-sync-remote\.ts$/, line: /try \{ fs\.unlinkSync\(tmp\); \} catch \{/, why: 'Drive の版を先頭に戻すときに通した一時ファイル（os.tmpdir() の fractal-gdrive-<乱数>.tmp — 自分で作ったもの）' },
            // spec 20261208-1211-canvas-selection-image D4
            { file: /\/shared\/canvas-image-export-host\.ts$/, line: /fs\.unlinkSync\(tmp\)/, why: 'キャンバスの「画像としてコピー」で OS の clipboard の道具に渡した一時ファイル（os.tmpdir() の fractal-canvas-*.png — 自分で作った PNG）' },
            // spec 20261211-1033-db-relations-two-way D1: tmp + rename で書く正典 atomic-write（outline.note の台帳・outline.relations・相手の .out の列 —
            // 前は notes-file-manager.ts の中・outline-relations(-host).ts に写しがあった）が、書けなかった一時ファイル（同じフォルダの .<名前>.tmp-* — 自分で作ったもの）
            { file: /\/shared\/atomic-write\.ts$/, line: /fs\.unlinkSync\(tmp\)/, why: 'tmp + rename で書くときの一時ファイル（書けなかったときだけ消す — 自分で作ったもの）' },
            // spec 20261208-1235-canvas-as-attachment（レビュー — MCP の move・別の note の .out へのノードの移動）: ノードのキャンバスを写せなかったとき、
            // この移動が写して作ったもの（carryNodeCanvas の onCreated — NotesFileManager の DstCopyJournal が前から無かったパスだけを知らせる）を巻き戻す
            { file: /\/shared\/notes-ops-core\.ts$/, line: /try \{ fs\.rmSync\(p, \{ recursive: true, force: true \}\); \} catch \{ \/\* 消せなければ残す（孤児 — Clean Unused Files の候補） \*\/ \}/, why: 'ノードのキャンバスを写せず移動をやめたときの、この移動が作った写しの巻き戻し（前から無かったものだけ — 元のユーザーのファイルは消さない）' },
            // spec 20261216-0347-icon-library-manager D3 / D4: アイコン集の取り込みが自分で作った一時のフォルダ（~/.fractal/icons の中の取り出し先 —
            // 置き場へ登録できなかったときの、この取り込みが今作った最終のフォルダも）と、置き場（icon-libraries.json）を書くときの一時ファイル
            { file: /\/shared\/icon-import\.ts$/, line: /try \{ fs\.rmSync\(p, \{ recursive: true, force: true \}\); \} catch \{ \/\* 片付けだけ \*\/ \}/, why: 'アイコン集の取り込みが自分で作った一時の取り出し先と、登録できずにやめたときの今作ったフォルダ（ユーザーのファイルではない — 前の版のフォルダは OS のゴミ箱へ）' },
            { file: /\/shared\/icon-library-store\.ts$/, line: /try \{ fs\.unlinkSync\(tmp\); \} catch \{ \/\* 片付けだけ \*\/ \}/, why: 'アイコン集の置き場（~/.fractal/icon-libraries.json）を tmp + rename で書くときの一時ファイル（書けなかったときだけ — 自分で作ったもの）' },
            // spec 20261216-0102-mcp-remaining-parity（見直し 3 回目 b の 1）: 開いている画面の使用中の印（~/.fractal/in-use/<pid>.json — 正典 in-use-refs.removeMark の 1 行だけ）
            { file: /\/shared\/in-use-refs\.ts$/, line: /try \{ fs\.unlinkSync\(p\); \} catch \{ \/\* 無い・ほかの process が先に消した \*\/ \}/, why: '開いている画面の使用中の印（~/.fractal/in-use の <pid>.json と書きかけの一時ファイル — Fractal が書いたもの。空になった・終わった・落ちた process の印）' },
        ];
        const offending = output.split('\n').filter((l) => l.trim()).filter((l) => {
            const file = l.slice(0, l.indexOf(':'));
            return !ALLOWED.some((a) => a.file.test(file) && a.line.test(l));
        });
        expect(offending, 'ユーザーの文書・画像・添付を完全に消す API（ゴミ箱へ移すこと — spec 20261207-1323 D6）').toEqual([]);
    });
});

test.describe('FR-5 Cleanup Logic - buildLiveSetPass1', () => {
    let tmpDir: string;

    test.beforeEach(() => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cleanup-test-'));
    });

    test.afterEach(() => {
        if (tmpDir && fs.existsSync(tmpDir)) {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    test('DOD-15: Pass 1 detects orphan md correctly', async () => {
        // Setup: .out with node.pageId='p1', and page files p1.md (alive), p2.md (orphan), p3.md (orphan)
        const outFile = path.join(tmpDir, 'test.out');
        const outData = {
            title: 'Test',
            pageDir: './pages',
            nodes: {
                a: { text: 'Node A', pageId: 'p1' },
                b: { text: 'Node B' } // no pageId
            }
        };
        fs.writeFileSync(outFile, JSON.stringify(outData, null, 2), 'utf8');

        const pagesDir = path.join(tmpDir, 'pages');
        fs.mkdirSync(pagesDir);
        fs.writeFileSync(path.join(pagesDir, 'p1.md'), 'Alive page 1', 'utf8');
        fs.writeFileSync(path.join(pagesDir, 'p2.md'), 'Orphan page 2', 'utf8');
        fs.writeFileSync(path.join(pagesDir, 'p3.md'), 'Orphan page 3', 'utf8');

        // Execute
        const { liveMd } = await buildLiveSetPass1([outFile], tmpDir);

        // Verify
        const expectedAliveMd = path.join(pagesDir, 'p1.md');
        expect(liveMd.has(expectedAliveMd)).toBe(true);
        expect(liveMd.has(path.join(pagesDir, 'p2.md'))).toBe(false);
        expect(liveMd.has(path.join(pagesDir, 'p3.md'))).toBe(false);

        // Orphan detection
        const allMd = await listAllMd(tmpDir);
        const orphanMd = allMd.filter(p => !liveMd.has(p));
        expect(orphanMd).toContain(path.join(pagesDir, 'p2.md'));
        expect(orphanMd).toContain(path.join(pagesDir, 'p3.md'));
        expect(orphanMd.length).toBe(2);
    });

    test('DOD-16: Pass 2 detects orphan images correctly', async () => {
        // Setup: node.images は outDir 基準 ('pages/images/live.png')
        // md 本文の ![](...) は mdDir 基準 ('images/aliveImg.png')
        const outFile = path.join(tmpDir, 'test.out');
        const outData = {
            title: 'Test',
            pageDir: './pages',
            nodes: {
                a: { text: 'Node A', pageId: 'p1', images: ['pages/images/live.png'] },
                b: { text: 'Node B' } // no pageId - so p_orphan.md becomes orphan
            }
        };
        fs.writeFileSync(outFile, JSON.stringify(outData, null, 2), 'utf8');

        const pagesDir = path.join(tmpDir, 'pages');
        const imagesDir = path.join(pagesDir, 'images');
        fs.mkdirSync(pagesDir);
        fs.mkdirSync(imagesDir);

        // alive md with image ref
        fs.writeFileSync(path.join(pagesDir, 'p1.md'), '# Page 1\n![](images/aliveImg.png)', 'utf8');
        // orphan md with image ref
        fs.writeFileSync(path.join(pagesDir, 'p_orphan.md'), '# Orphan Page\n![](images/orphanImg.png)', 'utf8');

        // Physical images
        fs.writeFileSync(path.join(imagesDir, 'live.png'), 'live', 'utf8');
        fs.writeFileSync(path.join(imagesDir, 'aliveImg.png'), 'aliveImg', 'utf8');
        fs.writeFileSync(path.join(imagesDir, 'orphanImg.png'), 'orphanImg', 'utf8');
        fs.writeFileSync(path.join(imagesDir, 'unused.png'), 'unused', 'utf8');

        // Execute Pass 1
        const { liveMd: liveMdPass1, liveImages: liveImagesPass1 } = await buildLiveSetPass1([outFile], tmpDir);

        // After Pass 1: liveMd has p1.md only, liveImages has live.png
        expect(liveMdPass1.has(path.join(pagesDir, 'p1.md'))).toBe(true);
        expect(liveImagesPass1.has(path.join(imagesDir, 'live.png'))).toBe(true);

        // Pass 2: Use buildPass2LiveImages
        const liveImagesPass2 = await buildPass2LiveImages(liveMdPass1, liveImagesPass1, tmpDir);

        // Verify
        expect(liveImagesPass2.has(path.join(imagesDir, 'live.png'))).toBe(true);
        expect(liveImagesPass2.has(path.join(imagesDir, 'aliveImg.png'))).toBe(true);
        expect(liveImagesPass2.has(path.join(imagesDir, 'orphanImg.png'))).toBe(false);
        expect(liveImagesPass2.has(path.join(imagesDir, 'unused.png'))).toBe(false);

        // Orphan detection
        const allImages = await listAllImages(tmpDir);
        const orphanImages = allImages.filter(p => !liveImagesPass2.has(p));
        expect(orphanImages).toContain(path.join(imagesDir, 'orphanImg.png'));
        expect(orphanImages).toContain(path.join(imagesDir, 'unused.png'));
        expect(orphanImages.length).toBe(2);
    });

    test('DOD-31: No false positives - alive files not detected as orphan', async () => {
        // Setup: All files are alive. node.images は outDir 基準 ('pages/images/*')
        const outFile = path.join(tmpDir, 'test.out');
        const outData = {
            title: 'Test',
            pageDir: './pages',
            nodes: {
                a: { text: 'Node A', pageId: 'p1', images: ['pages/images/img1.png'] },
                b: { text: 'Node B', pageId: 'p2', images: ['pages/images/img2.png'] }
            }
        };
        fs.writeFileSync(outFile, JSON.stringify(outData, null, 2), 'utf8');

        const pagesDir = path.join(tmpDir, 'pages');
        const imagesDir = path.join(pagesDir, 'images');
        fs.mkdirSync(pagesDir);
        fs.mkdirSync(imagesDir);

        fs.writeFileSync(path.join(pagesDir, 'p1.md'), '# Page 1\n![](images/img3.png)', 'utf8');
        fs.writeFileSync(path.join(pagesDir, 'p2.md'), '# Page 2', 'utf8');
        fs.writeFileSync(path.join(imagesDir, 'img1.png'), 'img1', 'utf8');
        fs.writeFileSync(path.join(imagesDir, 'img2.png'), 'img2', 'utf8');
        fs.writeFileSync(path.join(imagesDir, 'img3.png'), 'img3', 'utf8');

        // Execute
        const { liveMd, liveImages: liveImagesPass1 } = await buildLiveSetPass1([outFile], tmpDir);

        // Pass 2
        const liveImagesPass2 = await buildPass2LiveImages(liveMd, liveImagesPass1, tmpDir);

        // Verify: No orphans
        const allMd = await listAllMd(tmpDir);
        const orphanMd = allMd.filter(p => !liveMd.has(p));
        const allImages = await listAllImages(tmpDir);
        const orphanImages = allImages.filter(p => !liveImagesPass2.has(p));

        expect(orphanMd.length).toBe(0);
        expect(orphanImages.length).toBe(0);
    });

    test('DOD-18: walkRecursive scope restriction', async () => {
        // Setup
        const subDir = path.join(tmpDir, 'subdir');
        fs.mkdirSync(subDir);
        fs.writeFileSync(path.join(tmpDir, 'test.png'), 'test', 'utf8');
        fs.writeFileSync(path.join(subDir, 'nested.png'), 'nested', 'utf8');

        // Execute
        const result = walkRecursive(tmpDir, ['.png']);

        // Verify: all paths start with tmpDir
        for (const p of result) {
            expect(p.startsWith(tmpDir)).toBe(true);
        }
        expect(result).toContain(path.join(tmpDir, 'test.png'));
        expect(result).toContain(path.join(subDir, 'nested.png'));
    });
});

test.describe('FR-7 All Notes Cleanup Mode (v7.2)', () => {
    let tmpRoot: string;
    let note1: string;
    let note2: string;

    test.beforeEach(() => {
        tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'all-notes-test-'));
        note1 = path.join(tmpRoot, 'note1');
        note2 = path.join(tmpRoot, 'note2');
        fs.mkdirSync(note1);
        fs.mkdirSync(note2);
    });

    test.afterEach(() => {
        if (tmpRoot && fs.existsSync(tmpRoot)) {
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });

    /**
     * Helper: setup a note with .out, alive md, orphan md, alive image, orphan image
     * 実際の保存形式: node.images は outDir 基準の相対パス
     * (notesEditorProvider.ts:298 の path.relative(outDir, destPath) に準拠)
     * spec 20261207-1323-cleanup-reference-safety D4 / D5: 今の置き方（flat — page md は note 直下・画像は images/）と台帳（outline.note）を
     * 持つ note にする（台帳の無い note・移行していない pages/ の note は Clean Unused Files が候補を出さない）
     */
    function setupNote(mainFolderPath: string, opts: {
        outFileName: string;
        aliveMdId: string;
        orphanMdName: string;
        aliveImageName: string;
        orphanImageName: string;
    }): void {
        const outFile = path.join(mainFolderPath, opts.outFileName);
        const outData = {
            title: 'Test',
            pageDir: '.',
            nodes: {
                // images は outDir 基準 → 'images/xxx.png'
                a: { text: 'Node A', pageId: opts.aliveMdId, images: [`images/${opts.aliveImageName}`] }
            }
        };
        fs.writeFileSync(outFile, JSON.stringify(outData, null, 2), 'utf8');
        const outId = opts.outFileName.replace(/\.out$/, '');
        fs.writeFileSync(path.join(mainFolderPath, 'outline.note'), JSON.stringify({
            version: 1, rootIds: [outId], items: { [outId]: { type: 'file', id: outId, title: 'Test' } },
        }), 'utf8');

        const imagesDir = path.join(mainFolderPath, 'images');
        fs.mkdirSync(imagesDir, { recursive: true });

        // alive md
        fs.writeFileSync(path.join(mainFolderPath, `${opts.aliveMdId}.md`), 'alive page\n', 'utf8');
        // orphan md (not referenced by any node.pageId)
        fs.writeFileSync(path.join(mainFolderPath, opts.orphanMdName), 'orphan page\n', 'utf8');
        // alive image
        fs.writeFileSync(path.join(imagesDir, opts.aliveImageName), 'alive img', 'utf8');
        // orphan image
        fs.writeFileSync(path.join(imagesDir, opts.orphanImageName), 'orphan img', 'utf8');
    }

    test('DOD-37: runNotesCleanup が mainFolderPaths 配列の全 note をスキャンする', async () => {
        // Setup 2 notes with orphans
        setupNote(note1, {
            outFileName: 'a.out',
            aliveMdId: 'p1',
            orphanMdName: 'orphan1.md',
            aliveImageName: 'live1.png',
            orphanImageName: 'unused1.png'
        });
        setupNote(note2, {
            outFileName: 'b.out',
            aliveMdId: 'p2',
            orphanMdName: 'orphan2.md',
            aliveImageName: 'live2.png',
            orphanImageName: 'unused2.png'
        });

        // Execute
        const grouped = await buildAllNotesCleanupGrouped([note1, note2]);

        // Verify: 2 note 分の Map エントリが存在
        expect(grouped.size).toBe(2);
        expect(grouped.has(note1)).toBe(true);
        expect(grouped.has(note2)).toBe(true);

        // 各 note に orphan md と orphan image が検出される
        const note1Candidates = grouped.get(note1)!;
        expect(note1Candidates.length).toBe(2); // orphan1.md + unused1.png
        expect(note1Candidates.some(c => c.type === 'orphan-md' && c.relPath.includes('orphan1.md'))).toBe(true);
        expect(note1Candidates.some(c => c.type === 'orphan-image' && c.relPath.includes('unused1.png'))).toBe(true);

        const note2Candidates = grouped.get(note2)!;
        expect(note2Candidates.length).toBe(2);
        expect(note2Candidates.some(c => c.relPath.includes('orphan2.md'))).toBe(true);
        expect(note2Candidates.some(c => c.relPath.includes('unused2.png'))).toBe(true);

        // alive ファイルは候補に含まれない (false positive 0、DOD-31 とも重複検証)
        for (const candidates of grouped.values()) {
            expect(candidates.every(c => !c.relPath.includes('live'))).toBe(true);
            expect(candidates.every(c => !c.relPath.endsWith('p1.md'))).toBe(true);
            expect(candidates.every(c => !c.relPath.endsWith('p2.md'))).toBe(true);
        }
    });

    test('DOD-38: 複数 note の候補が note ごとに Map エントリとして grouping される', async () => {
        // 3 notes 用意、うち 1 つは orphan なし
        setupNote(note1, {
            outFileName: 'a.out',
            aliveMdId: 'p1',
            orphanMdName: 'orphan1.md',
            aliveImageName: 'live1.png',
            orphanImageName: 'unused1.png'
        });
        // note2 は orphan なし（flat の置き方 + 台帳 — spec 20261207-1323 D4 / D5）
        const outFile2 = path.join(note2, 'clean.out');
        fs.writeFileSync(outFile2, JSON.stringify({
            title: 'Clean',
            pageDir: '.',
            nodes: { x: { text: 'x', pageId: 'xp1' } }
        }, null, 2), 'utf8');
        fs.writeFileSync(path.join(note2, 'outline.note'), JSON.stringify({
            version: 1, rootIds: ['clean'], items: { clean: { type: 'file', id: 'clean', title: 'Clean' } },
        }), 'utf8');
        fs.writeFileSync(path.join(note2, 'xp1.md'), 'alive', 'utf8');

        // Execute
        const grouped = await buildAllNotesCleanupGrouped([note1, note2]);

        // orphan があった note のみ Map に入る
        expect(grouped.size).toBe(1);
        expect(grouped.has(note1)).toBe(true);
        expect(grouped.has(note2)).toBe(false);

        // showCleanupQuickPickGrouped で Separator を作る時の前提: 各 key が note ごとに分離されている
        const keys = Array.from(grouped.keys());
        expect(keys.length).toBe(1);
        expect(keys[0]).toBe(note1);
    });

    test('DOD-39: 空の mainFolderPaths 配列で Map が空になる', async () => {
        // Execute: empty array
        const grouped = await buildAllNotesCleanupGrouped([]);

        // Verify: Map size is 0 (UI 側で 'No registered notes found.' 通知の条件)
        expect(grouped.size).toBe(0);
    });

    test('DOD-39 (extended): 存在しない note フォルダを混ぜても他は処理継続', async () => {
        // Setup: note1 は存在、/nonexistent は存在しない
        setupNote(note1, {
            outFileName: 'a.out',
            aliveMdId: 'p1',
            orphanMdName: 'orphan1.md',
            aliveImageName: 'live1.png',
            orphanImageName: 'unused1.png'
        });

        const nonexistent = path.join(tmpRoot, 'nonexistent');

        // Execute: 存在しないパスを混ぜる
        const grouped = await buildAllNotesCleanupGrouped([note1, nonexistent]);

        // Verify: note1 は正常処理、nonexistent は Map に入らない (orphan なし扱い)
        expect(grouped.size).toBe(1);
        expect(grouped.has(note1)).toBe(true);
        expect(grouped.has(nonexistent)).toBe(false);
    });

    test('REGRESSION: Notes mode で node.images が outDir 基準で保存されている時、alive 画像が orphan 誤判定されない', async () => {
        // Notes mode の実際のファイル配置を再現:
        // - outFile: {mainFolderPath}/{id}.out
        // - pageDir: ./{id} (i.e. {mainFolderPath}/{id})
        // - 画像: {mainFolderPath}/{id}/images/image_*.png
        // - node.images: ["{id}/images/image_*.png"] (outDir 基準で保存されている)
        //
        // 以前のバグ: buildLiveSetPass1 が pageDirAbs 基準を最初に試すため、
        // {id}/images/* を {mainFolderPath}/{id}/{id}/images/* と誤 resolve し、
        // 本物の alive 画像が orphan 誤判定されて削除された

        const outlinerId = 'mnu1u5test';
        const outFile = path.join(note1, `${outlinerId}.out`);
        const idDir = path.join(note1, outlinerId);
        const imagesDir = path.join(idDir, 'images');
        fs.mkdirSync(imagesDir, { recursive: true });

        // 複数の alive 画像 (ノード A に添付された 3 枚の画像)
        const aliveImg1 = path.join(imagesDir, 'image_1775894889362.png');
        const aliveImg2 = path.join(imagesDir, 'image_1775894896857.png');
        const aliveImg3 = path.join(imagesDir, 'image_1775894920120.png');
        fs.writeFileSync(aliveImg1, 'img1 data', 'utf8');
        fs.writeFileSync(aliveImg2, 'img2 data', 'utf8');
        fs.writeFileSync(aliveImg3, 'img3 data', 'utf8');

        // .out: pageDir: './{id}', node.images は outDir 基準の相対パス (実際の保存形式)
        const outData = {
            title: 'Regression test',
            pageDir: `./${outlinerId}`,
            rootIds: ['nodeA'],
            nodes: {
                nodeA: {
                    id: 'nodeA',
                    text: 'Node with multiple images',
                    images: [
                        `${outlinerId}/images/image_1775894889362.png`,
                        `${outlinerId}/images/image_1775894896857.png`,
                        `${outlinerId}/images/image_1775894920120.png`
                    ],
                    childIds: []
                }
            }
        };
        fs.writeFileSync(outFile, JSON.stringify(outData, null, 2), 'utf8');

        // Execute
        const candidates = await scanSingleNoteCore(note1);

        // Verify: 全ての alive 画像は orphan 候補に含まれない
        const orphanImagePaths = candidates
            .filter(c => c.type === 'orphan-image')
            .map(c => c.absPath);

        expect(orphanImagePaths).not.toContain(aliveImg1);
        expect(orphanImagePaths).not.toContain(aliveImg2);
        expect(orphanImagePaths).not.toContain(aliveImg3);

        // さらに strict: orphan image candidates は 0 件であるべき
        expect(orphanImagePaths.length).toBe(0);
    });

    test('scanSingleNoteCore 単体動作: 1 note を直接スキャン', async () => {
        setupNote(note1, {
            outFileName: 'a.out',
            aliveMdId: 'p1',
            orphanMdName: 'orphan1.md',
            aliveImageName: 'live1.png',
            orphanImageName: 'unused1.png'
        });

        const candidates = await scanSingleNoteCore(note1);

        // orphan md + orphan image = 2 件
        expect(candidates.length).toBe(2);
        const relPaths = candidates.map(c => c.relPath);
        expect(relPaths.some(p => p.includes('orphan1.md'))).toBe(true);
        expect(relPaths.some(p => p.includes('unused1.png'))).toBe(true);
    });
});

test.describe('v8 File Attachment Cleanup', () => {
    let tmpDir: string;

    test.beforeEach(() => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'file-cleanup-test-'));
    });

    test.afterEach(() => {
        if (tmpDir && fs.existsSync(tmpDir)) {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    test('DOD-18: buildLiveSetPass1 tracks node.filePath in liveFiles', async () => {
        // Setup: .out with node.filePath
        const outFile = path.join(tmpDir, 'test.out');
        const outData = {
            title: 'Test',
            nodes: {
                a: { text: 'Node A', filePath: 'files/report.pdf' },
                b: { text: 'Node B', filePath: 'files/data.xlsx' },
                c: { text: 'Node C' } // no filePath
            }
        };
        fs.writeFileSync(outFile, JSON.stringify(outData, null, 2), 'utf8');

        // Create physical files
        const filesDir = path.join(tmpDir, 'files');
        fs.mkdirSync(filesDir);
        fs.writeFileSync(path.join(filesDir, 'report.pdf'), 'pdf content', 'utf8');
        fs.writeFileSync(path.join(filesDir, 'data.xlsx'), 'xlsx content', 'utf8');
        fs.writeFileSync(path.join(filesDir, 'orphan.doc'), 'orphan file', 'utf8');

        // Execute
        const { liveFiles } = await buildLiveSetPass1([outFile], tmpDir);

        // Verify: liveFiles contains paths from node.filePath
        expect(liveFiles.has(path.join(filesDir, 'report.pdf'))).toBe(true);
        expect(liveFiles.has(path.join(filesDir, 'data.xlsx'))).toBe(true);
        expect(liveFiles.has(path.join(filesDir, 'orphan.doc'))).toBe(false);
    });

    test('DOD-19: Pass 2 tracks [📎 filename](path) links in alive MDs', async () => {
        // Setup: .out with pageId → alive md with file link
        // Note: Use files within pages directory to avoid ../ which safeResolveUnderDir rejects
        const outFile = path.join(tmpDir, 'test.out');
        const outData = {
            title: 'Test',
            pageDir: './pages',
            nodes: {
                a: { text: 'Node A', pageId: 'p1' }
            }
        };
        fs.writeFileSync(outFile, JSON.stringify(outData, null, 2), 'utf8');

        const pagesDir = path.join(tmpDir, 'pages');
        const filesDir = path.join(pagesDir, 'files'); // files/ inside pages/
        fs.mkdirSync(pagesDir);
        fs.mkdirSync(filesDir);

        // Alive md with file link (relative path within pages directory)
        const mdContent = '# Page 1\n\nSee attached: [📎 document.pdf](files/document.pdf)';
        fs.writeFileSync(path.join(pagesDir, 'p1.md'), mdContent, 'utf8');

        // Physical files
        fs.writeFileSync(path.join(filesDir, 'document.pdf'), 'pdf data', 'utf8');
        fs.writeFileSync(path.join(filesDir, 'unused.txt'), 'unused file', 'utf8');

        // Execute Pass 1
        const { liveMd: liveMdPass1, liveFiles: liveFilesPass1 } = await buildLiveSetPass1([outFile], tmpDir);

        // Pass 2: buildPass2LiveFiles
        const { buildPass2LiveFiles } = await import('../../src/shared/cleanup-core');
        const liveFilesPass2 = await buildPass2LiveFiles(liveMdPass1, liveFilesPass1, tmpDir);

        // Verify: liveFiles includes file from markdown link
        expect(liveFilesPass2.has(path.join(filesDir, 'document.pdf'))).toBe(true);
        expect(liveFilesPass2.has(path.join(filesDir, 'unused.txt'))).toBe(false);
    });

    /** spec 20261207-1323 D4: 台帳（outline.note）の無い note は Clean Unused Files が候補を出さない — 台帳を置く */
    function writeLedger(dir: string, outIds: string[]): void {
        const items: Record<string, unknown> = {};
        for (const id of outIds) { items[id] = { type: 'file', id, title: id }; }
        fs.writeFileSync(path.join(dir, 'outline.note'), JSON.stringify({ version: 1, rootIds: outIds, items }), 'utf8');
    }

    test('DOD-20: Orphan files detected when not referenced', async () => {
        // Setup
        const outFile = path.join(tmpDir, 'test.out');
        const outData = {
            title: 'Test',
            pageDir: '.',   // flat の置き方（ヒントの無い .out は移行の画面と同じく古い置き方とみなす — spec 20261207-1323 D5）
            nodes: {
                a: { text: 'Node A', filePath: 'files/alive.pdf' }
            }
        };
        fs.writeFileSync(outFile, JSON.stringify(outData, null, 2), 'utf8');
        writeLedger(tmpDir, ['test']);

        const filesDir = path.join(tmpDir, 'files');
        fs.mkdirSync(filesDir);
        fs.writeFileSync(path.join(filesDir, 'alive.pdf'), 'alive', 'utf8');
        fs.writeFileSync(path.join(filesDir, 'orphan1.doc'), 'orphan 1', 'utf8');
        fs.writeFileSync(path.join(filesDir, 'orphan2.xlsx'), 'orphan 2', 'utf8');

        // Execute
        const candidates = await scanSingleNoteCore(tmpDir);

        // Verify: orphan files detected
        const orphanFiles = candidates.filter(c => c.type === 'orphan-file');
        expect(orphanFiles.length).toBe(2);

        const orphanPaths = orphanFiles.map(c => c.relPath);
        expect(orphanPaths.some(p => p.includes('orphan1.doc'))).toBe(true);
        expect(orphanPaths.some(p => p.includes('orphan2.xlsx'))).toBe(true);
        expect(orphanPaths.some(p => p.includes('alive.pdf'))).toBe(false);
    });

    test('DOD-20 (extended): File links in MD + node.filePath both tracked', async () => {
        // Setup: combined scenario（flat の置き方 + 台帳 — spec 20261207-1323 D4 / D5）
        const outFile = path.join(tmpDir, 'test.out');
        const outData = {
            title: 'Test',
            pageDir: '.',
            nodes: {
                a: { text: 'Node A', pageId: 'p1', filePath: 'files/attached.pdf' }
            }
        };
        fs.writeFileSync(outFile, JSON.stringify(outData, null, 2), 'utf8');
        writeLedger(tmpDir, ['test']);

        const filesDir = path.join(tmpDir, 'files');
        fs.mkdirSync(filesDir);

        // MD with file link（page md は note 直下・添付は共有の files/）
        fs.writeFileSync(
            path.join(tmpDir, 'p1.md'),
            'Content: [📎 linked.xlsx](files/linked.xlsx)',
            'utf8'
        );
        fs.writeFileSync(path.join(filesDir, 'linked.xlsx'), 'linked from md', 'utf8');

        // Physical files at root level
        fs.writeFileSync(path.join(filesDir, 'attached.pdf'), 'attached', 'utf8');
        fs.writeFileSync(path.join(filesDir, 'orphan.doc'), 'orphan', 'utf8');

        // Execute
        const candidates = await scanSingleNoteCore(tmpDir);

        // Verify: only orphan.doc is detected as orphan
        const orphanFiles = candidates.filter(c => c.type === 'orphan-file');
        expect(orphanFiles.length).toBe(1);
        expect(orphanFiles[0].relPath).toContain('orphan.doc');
    });
});

test.describe('Notes Editor MD Cleanup (v0.207.92)', () => {
    let tmpDir: string;

    test.beforeEach(() => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'notes-md-cleanup-test-'));
    });

    test.afterEach(() => {
        if (tmpDir && fs.existsSync(tmpDir)) {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    test('outline.note structure 経由の md (ext: md) は liveMd に含まれる', async () => {
        // Setup: outline.note に ext='md' の file item を登録
        const noteFile = path.join(tmpDir, 'outline.note');
        const structure = {
            rootIds: ['f1', 'f2', 'd1'],
            items: {
                f1: { type: 'file', id: 'f1', title: 'Alive MD', ext: 'md' },
                f2: { type: 'file', id: 'f2', title: 'Outliner page', ext: 'out' },
                d1: { type: 'folder', id: 'd1', title: 'Folder', childIds: [] }
            }
        };
        fs.writeFileSync(noteFile, JSON.stringify(structure, null, 2), 'utf8');

        const mdRoot = path.join(tmpDir, '_notes_md');
        fs.mkdirSync(mdRoot);
        fs.writeFileSync(path.join(mdRoot, 'f1.md'), '# Alive\n', 'utf8');
        // f3.md は structure に登録されていない orphan
        fs.writeFileSync(path.join(mdRoot, 'f3.md'), '# Orphan\n', 'utf8');

        // Execute (no .out files yet — only outline.note structure)
        const { liveMd } = await buildLiveSetPass1([], tmpDir);

        // Verify
        expect(liveMd.has(path.join(mdRoot, 'f1.md'))).toBe(true);
        expect(liveMd.has(path.join(mdRoot, 'f3.md'))).toBe(false);
        // ext='out' は md ではないので liveMd には入らない
        expect(liveMd.has(path.join(mdRoot, 'f2.md'))).toBe(false);
    });

    test('scanSingleNoteCore: notes-md の orphan のみが検出され alive は守られる', async () => {
        const noteFile = path.join(tmpDir, 'outline.note');
        const structure = {
            rootIds: ['f1'],
            items: {
                f1: { type: 'file', id: 'f1', title: 'Alive', ext: 'md' }
            }
        };
        fs.writeFileSync(noteFile, JSON.stringify(structure, null, 2), 'utf8');

        // flat の置き方（md 項目は note 直下 — spec 20261207-1323 D5: 移行していない _notes_md の note は候補を出さない）
        const mdRoot = tmpDir;
        fs.writeFileSync(path.join(mdRoot, 'f1.md'), '# alive', 'utf8');
        fs.writeFileSync(path.join(mdRoot, 'orphan-1.md'), '# orphan 1', 'utf8');
        fs.writeFileSync(path.join(mdRoot, 'orphan-2.md'), '# orphan 2', 'utf8');

        const candidates = await scanSingleNoteCore(tmpDir);

        const orphanMd = candidates.filter(c => c.type === 'orphan-md');
        expect(orphanMd.length).toBe(2);
        const paths = orphanMd.map(c => c.relPath);
        expect(paths.some(p => p.includes('orphan-1.md'))).toBe(true);
        expect(paths.some(p => p.includes('orphan-2.md'))).toBe(true);
        expect(paths.some(p => p.endsWith('f1.md'))).toBe(false);
    });

    test('Pass 2: notes-md 本文の ![](images/foo.png) が liveImages に追加される', async () => {
        const noteFile = path.join(tmpDir, 'outline.note');
        const structure = {
            rootIds: ['f1'],
            items: {
                f1: { type: 'file', id: 'f1', title: 'Alive', ext: 'md' }
            }
        };
        fs.writeFileSync(noteFile, JSON.stringify(structure, null, 2), 'utf8');

        // flat の置き方（md 項目は note 直下・画像は共有の images/ — spec 20261207-1323 D5）
        const mdRoot = tmpDir;
        const imagesDir = path.join(mdRoot, 'images');
        fs.mkdirSync(imagesDir, { recursive: true });

        fs.writeFileSync(
            path.join(mdRoot, 'f1.md'),
            '# Page\n![](images/alive.png)\n',
            'utf8'
        );
        fs.writeFileSync(path.join(imagesDir, 'alive.png'), 'alive', 'utf8');
        fs.writeFileSync(path.join(imagesDir, 'orphan.png'), 'orphan', 'utf8');

        const candidates = await scanSingleNoteCore(tmpDir);

        const orphanImages = candidates.filter(c => c.type === 'orphan-image');
        expect(orphanImages.length).toBe(1);
        expect(orphanImages[0].relPath).toContain('orphan.png');

        // alive.png は liveImages に守られているので候補に含まれない
        expect(orphanImages.some(c => c.relPath.includes('alive.png'))).toBe(false);
    });

    test('Pass 2: notes-md 本文の [📎 file](files/foo.pdf) が liveFiles に追加される', async () => {
        const noteFile = path.join(tmpDir, 'outline.note');
        const structure = {
            rootIds: ['f1'],
            items: {
                f1: { type: 'file', id: 'f1', title: 'Alive', ext: 'md' }
            }
        };
        fs.writeFileSync(noteFile, JSON.stringify(structure, null, 2), 'utf8');

        // flat の置き方（md 項目は note 直下・添付は共有の files/ — spec 20261207-1323 D5）
        const mdRoot = tmpDir;
        const filesDir = path.join(mdRoot, 'files');
        fs.mkdirSync(filesDir, { recursive: true });

        fs.writeFileSync(
            path.join(mdRoot, 'f1.md'),
            'Doc: [📎 doc.pdf](files/doc.pdf)',
            'utf8'
        );
        fs.writeFileSync(path.join(filesDir, 'doc.pdf'), 'pdf', 'utf8');
        fs.writeFileSync(path.join(filesDir, 'orphan.pdf'), 'orphan', 'utf8');

        const candidates = await scanSingleNoteCore(tmpDir);

        const orphanFiles = candidates.filter(c => c.type === 'orphan-file');
        expect(orphanFiles.length).toBe(1);
        expect(orphanFiles[0].relPath).toContain('orphan.pdf');
        expect(orphanFiles.some(c => c.relPath.endsWith('doc.pdf'))).toBe(false);
    });

    test('outline.note が無い古い note は例外を出さず、候補を出さない（理由 ledger-missing — spec 20261207-1323 D4）', async () => {
        // outline.note なし、.out ベースの旧 note 構造。台帳が無いと、note 直下の md のどれが Fractal のページかが分からない
        // （登録した既存のフォルダの README.md などを「未使用」にしない — CEN-11 / CU-01）。開くと台帳ができる
        const outFile = path.join(tmpDir, 'test.out');
        fs.writeFileSync(outFile, JSON.stringify({
            title: 'Old',
            pageDir: './pages',
            nodes: { a: { text: 'A', pageId: 'p1' } }
        }, null, 2), 'utf8');

        const pagesDir = path.join(tmpDir, 'pages');
        fs.mkdirSync(pagesDir);
        fs.writeFileSync(path.join(pagesDir, 'p1.md'), 'alive', 'utf8');
        fs.writeFileSync(path.join(pagesDir, 'orphan.md'), 'orphan', 'utf8');

        const candidates = await scanSingleNoteCore(tmpDir);
        expect(candidates).toEqual([]);
        const { scanNoteCleanup } = await import('../../src/shared/cleanup-core');
        const scan = await scanNoteCleanup(tmpDir);
        expect(scan.skipped.map((s) => s.kind)).toContain('ledger-missing');
    });

    test('壊れた outline.note でも例外を出さず .out ベースの判定は維持される', async () => {
        const noteFile = path.join(tmpDir, 'outline.note');
        fs.writeFileSync(noteFile, '{ this is not valid json', 'utf8');

        const outFile = path.join(tmpDir, 'test.out');
        fs.writeFileSync(outFile, JSON.stringify({
            title: 'Test',
            pageDir: './pages',
            nodes: { a: { text: 'A', pageId: 'p1' } }
        }, null, 2), 'utf8');

        const pagesDir = path.join(tmpDir, 'pages');
        fs.mkdirSync(pagesDir);
        fs.writeFileSync(path.join(pagesDir, 'p1.md'), 'alive', 'utf8');

        // Should not throw; outline.note parse failure は warn のみで処理継続
        const candidates = await scanSingleNoteCore(tmpDir);
        expect(candidates.filter(c => c.relPath.endsWith('p1.md')).length).toBe(0);
    });
});
