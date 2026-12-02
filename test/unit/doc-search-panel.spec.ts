/**
 * doc-search-panel.spec.ts — webview 検索 UI の Files セクション（fileType:'file'）
 *
 * sprint 20260813-133248-search-doc-content / TASK-08。
 * design/system.md §5 / testcases.md D 節 / ハーネス = notetree-file-panel.spec.ts 流儀
 * （実ソース notes-file-panel.js を setContent + addScriptTag — build 成果物非依存）。
 *
 * 検証対象:
 *  - TC-DS-19: fileType:'file' の Partial が Files セクションに表示（Outliner/Md に混入しない）+ 件数
 *  - TC-DS-20: Files 行クリック → openTreeFileExternal(fileId)（明示メソッド集合 fake — Proxy 禁止）
 *  - TC-DS-36: i18n 新キーが WebviewMessages interface + 7 locale 全部に存在（ソース検査）
 *  - TC-DS-37: 既存 TC-WV-06（Explore 名前検索）は notetree-file-panel.spec.ts 側で green 維持（regression）
 */
import { test, expect, Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';

const PANEL_JS = fs.readFileSync(
    path.join(__dirname, '../../src/shared/notes-file-panel.js'), 'utf8');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { generateNotesFilePanelHtml } = require('../../src/shared/notes-body-html.js');
const PANEL = generateNotesFilePanelHtml({ collapsed: false, messages: {} });

/**
 * 明示メソッド集合の fake bridge（recorder）で panel を初期化する。
 * ⚠️ Proxy fake（任意メソッド名に応答）は使わない — typeof ガード付き呼び出し
 * （openTreeFileExternal）の欠落を検出できない tautology になる（generator_failures 2026-08-09）。
 */
async function loadPanelWithExplicitBridge(page: Page): Promise<void> {
    await page.goto('about:blank');
    await page.setContent(
        '<!DOCTYPE html><html><head><meta charset="utf-8">' +
        '<style>' + PANEL.css + '</style>' +
        '</head><body>' + PANEL.html + '</body></html>');

    await page.evaluate(() => {
        const w = window as any;
        w.__outlinerMessages = {};
        w.__calls = [];
        // 実 bridge（notes-host-bridge.js）が持つメソッドのうち panel 検索面が使う集合だけを明示定義。
        // openTreeFileExternal は実 bridge :554 に実在する（実在しないメソッドはここに書かない）。
        w.__makeExplicitBridge = function () {
            const rec = (type: string) => function () {
                const args = Array.prototype.slice.call(arguments);
                w.__calls.push({ type, args });
                if (type === 'onSearchStart') w.__onSearchStart = args[0];
                if (type === 'onSearchPartial') w.__onSearchPartial = args[0];
                if (type === 'onSearchEnd') w.__onSearchEnd = args[0];
                if (type === 'onSearchBacklinks') w.__onSearchBacklinks = args[0];
            };
            return {
                onSearchStart: rec('onSearchStart'),
                onSearchPartial: rec('onSearchPartial'),
                onSearchEnd: rec('onSearchEnd'),
                onSearchBacklinks: rec('onSearchBacklinks'),   // rev.3（実 bridge に実在）
                openTreeFileExternal: rec('openTreeFileExternal'),
                openNoteFilesExternal: rec('openNoteFilesExternal'),   // rev.2（実 bridge に実在 — notes-host-bridge.js）
                jumpToNode: rec('jumpToNode'),
                jumpToMdPage: rec('jumpToMdPage'),
                openFile: rec('openFile'),
                search: rec('search'),
            };
        };
    });
    await page.addScriptTag({ content: PANEL_JS });
    await page.evaluate(() => {
        const w = window as any;
        w.notesFilePanel.init(
            w.__makeExplicitBridge(),
            [{ id: 'att1', filePath: '/n/files/meeting.docx', title: '会議資料', kind: 'file' }],
            null,
            { version: 1, rootIds: ['att1'], items: { att1: { type: 'file', id: 'att1', title: '会議資料' } } },
            null, 'MyNote');
        w.__calls = [];
    });
}

const FILE_RESULT = {
    fileId: 'files/meeting.docx',            // rev.2: files/ 相対パス同定
    fileTitle: '会議資料',
    fileType: 'file',
    matches: [
        { field: 'content', lineText: '吾輩は猫である。名前はまだ無い。', matchStart: 0, matchEnd: 2, lineNumber: 3 },
    ],
};

test.describe('webview Files セクション（FR-DS-05）', () => {

    test('TC-DS-19: fileType:file は Files セクションに表示・Outliner/Md に混入しない・件数反映', async ({ page }) => {
        await loadPanelWithExplicitBridge(page);
        const r = await page.evaluate((fileResult) => {
            const w = window as any;
            const input = document.getElementById('notesSearchInput') as HTMLInputElement;
            input.value = '吾輩';
            w.__onSearchStart(10);
            w.__onSearchPartial(10, fileResult);
            // out 結果も 1 件流し、セクションが分離されることを確認
            w.__onSearchPartial(10, {
                fileId: 'o9', fileTitle: 'Plan', fileType: 'out',
                matches: [{ field: 'text', lineText: '吾輩メモ', matchStart: 0, matchEnd: 2, nodeId: 'n1' }],
            });
            w.__onSearchEnd(10);
            const sections = Array.from(document.querySelectorAll('#notesSearchResults .file-panel-search-section'))
                .map((s) => ({
                    title: (s.querySelector('.file-panel-search-section-title')?.textContent || '').trim(),
                    visible: (s as HTMLElement).style.display !== 'none',
                    bodies: Array.from(s.querySelectorAll('.file-panel-search-file-header')).map((h) => (h.textContent || '').trim()),
                }));
            return sections;
        }, FILE_RESULT);

        // 5 セクション（Explore / Outliner / Markdown / Canvas / Files）。Canvas は spec 20261201-1713-canvas で追加
        //（canvas の結果の振り分けは test/unit/canvas-file-ops.spec.ts の AC-7 検索パネル）
        expect(r.length).toBe(5);
        const files = r.find((s) => s.title.indexOf('Files') !== -1);
        const outliner = r.find((s) => s.title.indexOf('Outliner') !== -1);
        const md = r.find((s) => s.title.indexOf('Markdown') !== -1);
        expect(files).toBeDefined();
        expect(files!.visible).toBe(true);
        expect(files!.bodies.some((b) => b.indexOf('会議資料') !== -1)).toBe(true);   // Files に配置
        expect(files!.title).toContain('(1)');                                        // 件数カウンタ
        expect(outliner!.bodies.some((b) => b.indexOf('会議資料') !== -1)).toBe(false); // 混入なし
        expect(md!.bodies.some((b) => b.indexOf('会議資料') !== -1)).toBe(false);
        expect(outliner!.bodies.some((b) => b.indexOf('Plan') !== -1)).toBe(true);    // out は従来どおり
    });

    test('TC-DS-49: Files 行クリック → openNoteFilesExternal(relPath)（rev.2・明示 fake・Proxy 禁止）', async ({ page }) => {
        await loadPanelWithExplicitBridge(page);
        const calls = await page.evaluate((fileResult) => {
            const w = window as any;
            const input = document.getElementById('notesSearchInput') as HTMLInputElement;
            input.value = '吾輩';
            w.__onSearchStart(11);
            w.__onSearchPartial(11, fileResult);
            const match = document.querySelector('#notesSearchResults .file-panel-search-match') as HTMLElement;
            match.click();
            return {
                open: w.__calls.filter((c: any) => c.type === 'openNoteFilesExternal'),
                legacy: w.__calls.filter((c: any) => c.type === 'openTreeFileExternal'),
            };
        }, FILE_RESULT);
        expect(calls.open.length).toBe(1);
        expect(calls.open[0].args[0]).toBe('meeting.docx');   // files/ prefix を剥いた相対パス
        expect(calls.legacy.length).toBe(0);                   // 旧 id ベース経路は使わない
    });

    test('TC-DS-36: i18n キーが WebviewMessages interface + 7 locale 全部に存在', () => {
        const key = 'notesSearchFilesResults';
        const i18nRoot = path.join(__dirname, '../../src/i18n');
        const files = [
            'messages.ts',
            'locales/en.ts', 'locales/ja.ts', 'locales/es.ts', 'locales/fr.ts',
            'locales/ko.ts', 'locales/zh-cn.ts', 'locales/zh-tw.ts',
        ];
        for (const f of files) {
            const src = fs.readFileSync(path.join(i18nRoot, f), 'utf8');
            expect(src.includes(key), `${f} must contain ${key}`).toBe(true);
        }
        // interface 側は WebviewMessages ブロック内にあること（Messages 側でなく）
        const messages = fs.readFileSync(path.join(i18nRoot, 'messages.ts'), 'utf8');
        const webviewBlock = messages.substring(messages.indexOf('interface WebviewMessages'));
        expect(webviewBlock.includes(key)).toBe(true);
    });
});

test.describe('逆参照リンク + loc 表示（TASK-20 / FR-DS-10 / FR-DS-09）', () => {

    test('TC-DS-59: backlinks 受信でヒット行にリンク追加 → node = jumpToNode / md = openFile + loc badge 表示', async ({ page }) => {
        await loadPanelWithExplicitBridge(page);
        const r = await page.evaluate(() => {
            const w = window as any;
            const input = document.getElementById('notesSearchInput') as HTMLInputElement;
            input.value = '吾輩';
            w.__onSearchStart(20);
            // loc 付きヒット（FR-DS-09 の表示確認込み）
            w.__onSearchPartial(20, {
                fileId: 'files/book.xlsx', fileTitle: '売上ブック', fileType: 'file',
                matches: [{ field: 'content', lineText: '吾輩の売上', matchStart: 0, matchEnd: 2, lineNumber: 0, loc: '売上集計!B12' }],
            });
            w.__onSearchEnd(20);
            // 後追い backlinks（End 後 — ADRL-0061 の非同期契約どおりの順序で駆動）
            const backlinksCb = w.__calls.length; // marker only
            w.__onSearchBacklinks && w.__onSearchBacklinks(20, 'files/book.xlsx', [
                { kind: 'node', outFileId: 'work', nodeId: 'n1', label: 'Work Plan › 予算資料' },
                { kind: 'md', mdPath: '/n/meeting.md', label: 'meeting.md' },
            ]);
            const group = document.querySelector('[data-file-id="files/book.xlsx"]') as HTMLElement;
            const links = Array.from(group.querySelectorAll('.file-panel-search-backlink')) as HTMLElement[];
            const locBadge = group.querySelector('.file-panel-search-loc');
            // クリック（node → jumpToNode / md → openFile）
            links[0].click();
            links[1].click();
            return {
                backlinkTexts: links.map((l) => l.textContent),
                locText: locBadge ? locBadge.textContent : null,
                jumpCalls: w.__calls.filter((c: any) => c.type === 'jumpToNode').map((c: any) => c.args),
                openCalls: w.__calls.filter((c: any) => c.type === 'openFile').map((c: any) => c.args),
                unused: backlinksCb,
            };
        });
        expect(r.locText).toBe('[売上集計!B12]');                      // FR-DS-09 loc badge
        expect(r.backlinkTexts.length).toBe(2);
        expect(r.backlinkTexts[0]).toContain('Work Plan › 予算資料');
        expect(r.jumpCalls).toEqual([['work', 'n1']]);                 // node → jumpToNode
        expect(r.openCalls.length).toBe(1);
        expect(r.openCalls[0][0]).toBe('/n/meeting.md');               // md → note md ダイレクト（openFile）
    });
});

// ── TC-SEF-03 / TC-SEF-05（panel 分）— ext: クエリ構文（sprint 20260822-203347 FR-SEF-02/04） ──
// 正典（search-ext-filter.js）は本番 inline / ハーネス注入で panel より前にロードされる（TC-SEF-07 が配線番人）。
// ここでは同じ順序を再現して withCanon を切り替える（TC-SEF-03(f) = 正典不在の縮退）。

const CANON_JS = fs.readFileSync(
    path.join(__dirname, '../../src/shared/search-ext-filter.js'), 'utf8');

async function loadPanelForExt(page: Page, opts: { withCanon: boolean }): Promise<void> {
    await page.goto('about:blank');
    await page.setContent(
        '<!DOCTYPE html><html><head><meta charset="utf-8">' +
        '<style>' + PANEL.css + '</style>' +
        '</head><body>' + PANEL.html + '</body></html>');
    await page.evaluate(() => {
        const w = window as any;
        w.__outlinerMessages = {};
        w.__calls = [];
        w.__makeExplicitBridge = function () {
            const rec = (type: string) => function () {
                const args = Array.prototype.slice.call(arguments);
                w.__calls.push({ type, args });
                if (type === 'onSearchStart') w.__onSearchStart = args[0];
                if (type === 'onSearchPartial') w.__onSearchPartial = args[0];
                if (type === 'onSearchEnd') w.__onSearchEnd = args[0];
            };
            return {
                onSearchStart: rec('onSearchStart'),
                onSearchPartial: rec('onSearchPartial'),
                onSearchEnd: rec('onSearchEnd'),
                openNoteFilesExternal: rec('openNoteFilesExternal'),
                jumpToNode: rec('jumpToNode'),
                jumpToMdPage: rec('jumpToMdPage'),
                openFile: rec('openFile'),
                search: rec('search'),
            };
        };
    });
    if (opts.withCanon) { await page.addScriptTag({ content: CANON_JS }); }
    await page.addScriptTag({ content: PANEL_JS });
    await page.evaluate(() => {
        const w = window as any;
        // 名前マッチ検証用: md / out / 添付 file / folder を「会議」で全ヒットする命名にする
        w.notesFilePanel.init(
            w.__makeExplicitBridge(),
            [
                { id: 'md1', filePath: '/n/会議めも.md', title: '会議めも', kind: 'md' },
                { id: 'out1', filePath: '/n/会議計画.out', title: '会議計画', kind: 'out' },
                { id: 'att1', filePath: '/n/files/会議資料.docx', title: '会議資料', kind: 'file' },
            ],
            null,
            {
                version: 1, rootIds: ['md1', 'out1', 'att1', 'fol1'],
                items: {
                    md1: { type: 'file', id: 'md1', title: '会議めも' },
                    out1: { type: 'file', id: 'out1', title: '会議計画' },
                    att1: { type: 'file', id: 'att1', title: '会議資料' },
                    fol1: { type: 'folder', id: 'fol1', title: '会議フォルダ' },
                },
            },
            null, 'MyNote');
        w.__calls = [];
    });
}

/** 検索欄に入力して Enter（executeSearch 経由） */
async function typeAndEnter(page: Page, value: string): Promise<void> {
    await page.evaluate((v) => {
        const input = document.getElementById('notesSearchInput') as HTMLInputElement;
        input.value = v;
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    }, value);
}

test.describe('ext: クエリ構文（FR-SEF-02/04 — panel 分）', () => {

    test('TC-SEF-05a/b + TC-SEF-03e: payload byte 不変 / 先頭以外リテラル / 本文空は検索非実行', async ({ page }) => {
        await loadPanelForExt(page, { withCanon: true });
        // (05a) ext: なし → query 生 trim・exts null
        await typeAndEnter(page, ' 見積書 ');
        // (05b) 先頭以外 → リテラル残存
        await typeAndEnter(page, '見積 ext:pdf');
        // (03e) 本文空 → 検索非実行
        await typeAndEnter(page, 'ext:pdf');
        // (ext あり) → strip 済み body + exts
        await typeAndEnter(page, 'ext:docx 会議');
        const calls = await page.evaluate(() => (window as any).__calls.filter((c: any) => c.type === 'search'));
        expect(calls.length).toBe(3);   // 'ext:pdf' 単独は search を発行しない
        expect(calls[0].args[0]).toBe('見積書');
        expect(calls[0].args[1].exts ?? null).toBe(null);
        expect(calls[1].args[0]).toBe('見積 ext:pdf');
        expect(calls[1].args[1].exts ?? null).toBe(null);
        expect(calls[2].args[0]).toBe('会議');
        expect(calls[2].args[1].exts).toEqual(['docx']);
    });

    test('TC-SEF-03b/d: 名前マッチの ext 絞り込み（folder 非表示・kind 別）', async ({ page }) => {
        await loadPanelForExt(page, { withCanon: true });
        const collect = async (q: string) => {
            await page.evaluate((v) => {
                const w = window as any;
                const input = document.getElementById('notesSearchInput') as HTMLInputElement;
                input.value = v;
                w.__onSearchStart(30);
                w.__onSearchEnd(30);
            }, q);
            return page.evaluate(() => {
                const sections = Array.from(document.querySelectorAll('#notesSearchResults .file-panel-search-section'));
                const explore = sections.find((s) =>
                    ((s.querySelector('.file-panel-search-section-title')?.textContent) || '').indexOf('Explore') !== -1);
                return Array.from(explore ? explore.querySelectorAll('.file-panel-search-match') : [])
                    .map((m) => (m.textContent || '').trim());
            });
        };
        // exts=['docx'] → 添付 docx の名前マッチのみ（folder / md / out 非表示）
        const docx = await collect('ext:docx 会議');
        expect(docx.some((t) => t.indexOf('会議資料') !== -1), 'docx 名前マッチが出ない').toBe(true);
        expect(docx.some((t) => t.indexOf('会議フォルダ') !== -1), 'folder 名マッチが出た（ext 指定時は非表示）').toBe(false);
        expect(docx.some((t) => t.indexOf('会議めも') !== -1), 'md 名マッチが混入').toBe(false);
        expect(docx.some((t) => t.indexOf('会議計画') !== -1), 'out 名マッチが混入').toBe(false);
        // exts=['md'] → md のみ
        const md = await collect('ext:md 会議');
        expect(md.some((t) => t.indexOf('会議めも') !== -1)).toBe(true);
        expect(md.some((t) => t.indexOf('会議資料') !== -1)).toBe(false);
        expect(md.some((t) => t.indexOf('会議フォルダ') !== -1)).toBe(false);
        // ext なし → 従来どおり全部（folder 含む）
        const all = await collect('会議');
        expect(all.some((t) => t.indexOf('会議フォルダ') !== -1)).toBe(true);
        expect(all.some((t) => t.indexOf('会議めも') !== -1)).toBe(true);
        expect(all.some((t) => t.indexOf('会議資料') !== -1)).toBe(true);
    });

    test('TC-SEF-03c: ハイライト / クリック引き渡しに ext: が混入しない', async ({ page }) => {
        await loadPanelForExt(page, { withCanon: true });
        const r = await page.evaluate(() => {
            const w = window as any;
            const input = document.getElementById('notesSearchInput') as HTMLInputElement;
            input.value = 'ext:docx 吾輩';
            w.__onSearchStart(31);
            w.__onSearchPartial(31, {
                fileId: 'files/meeting.docx', fileTitle: '会議資料', fileType: 'file',
                matches: [{ field: 'content', lineText: '吾輩は猫である。', matchStart: 0, matchEnd: 2, lineNumber: 3 }],
            });
            w.__onSearchEnd(31);
            const match = document.querySelector('#notesSearchResults [data-file-id] .file-panel-search-match')
                || document.querySelector('#notesSearchResults .file-panel-search-match');
            const marks = Array.from((match as HTMLElement).querySelectorAll('.file-panel-search-highlight')).map((m) => m.textContent);
            (match as HTMLElement).click();
            const open = w.__calls.filter((c: any) => c.type === 'openNoteFilesExternal');
            return { marks, html: (match as HTMLElement).innerHTML, open: open.map((c: any) => c.args) };
        });
        expect(r.marks).toContain('吾輩');
        expect(r.html.indexOf('ext:docx')).toBe(-1);
        expect(r.open.length).toBe(1);
        expect(r.open[0][1]).toBe('吾輩');   // findQuery = 本文クエリ（ext: 非混入）
    });

    test('TC-SEF-05d: stateless 番人 — executeSearch 非経由の直接駆動で従来同一（counterfactual: 状態保持化で RED）', async ({ page }) => {
        await loadPanelForExt(page, { withCanon: true });
        const r = await page.evaluate(() => {
            const w = window as any;
            const input = document.getElementById('notesSearchInput') as HTMLInputElement;
            // executeSearch を一切通さない（doc-search-panel.spec 既存 8 TC と同一の駆動様式）
            input.value = '会議';
            w.__onSearchStart(40);
            w.__onSearchPartial(40, {
                fileId: 'o9', fileTitle: '会議アウトライン', fileType: 'out',
                matches: [{ field: 'text', lineText: '会議メモ', matchStart: 0, matchEnd: 2, nodeId: 'n1' }],
            });
            w.__onSearchEnd(40);
            const sections = Array.from(document.querySelectorAll('#notesSearchResults .file-panel-search-section'));
            const explore = sections.find((s) =>
                ((s.querySelector('.file-panel-search-section-title')?.textContent) || '').indexOf('Explore') !== -1);
            const exploreTexts = Array.from(explore ? explore.querySelectorAll('.file-panel-search-match') : [])
                .map((m) => (m.textContent || '').trim());
            const outMatch = document.querySelector('#notesSearchResults [data-file-id="o9"] .file-panel-search-match')
                || Array.from(document.querySelectorAll('#notesSearchResults .file-panel-search-match'))
                    .find((m) => (m.textContent || '').indexOf('会議メモ') !== -1);
            const marks = outMatch ? Array.from((outMatch as HTMLElement).querySelectorAll('.file-panel-search-highlight')).map((m) => m.textContent) : [];
            return { exploreTexts, marks };
        });
        // 名前マッチ・ハイライトとも input.value を読めている（module 状態未初期化で空にならない）
        expect(r.exploreTexts.some((t) => t.indexOf('会議フォルダ') !== -1)).toBe(true);
        expect(r.marks).toContain('会議');
    });

    test('TC-SEF-03f: 正典不在の縮退 — ext: はリテラル検索語・落ちない', async ({ page }) => {
        await loadPanelForExt(page, { withCanon: false });
        await typeAndEnter(page, 'ext:pdf 吾輩');
        const calls = await page.evaluate(() => (window as any).__calls.filter((c: any) => c.type === 'search'));
        expect(calls.length).toBe(1);
        expect(calls[0].args[0]).toBe('ext:pdf 吾輩');   // strip されずリテラル（従来挙動）
        expect(calls[0].args[1].exts ?? null).toBe(null);
    });
});
