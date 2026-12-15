/**
 * mcp-tree-open-notes.spec.ts — 開いている Notes のツリーに AI（plugin / MCP）が書いても、画面の編集も AI の書き込みも消えない
 * （spec 20261216-0102-mcp-remaining-parity MRP-AC-6 の Notes のツリーの分 — 担当 b）
 *
 * 組み立て: 画面 = test/html/standalone-notes.html（本番と同じ notes-file-panel.js）+ 本物の NotesEditorProvider（caa-harness の bootNotes —
 * provider の fileManager・handleNotesMessage・3-way の合成・outline.note の watcher の受け口）。AI = 本物の MCP の bundle（子プロセス）。
 * watcher は自分では動かないので、VS Code がファイルの変更を知らせるのと同じ所（provider が outline.note に張った watcher の受け口）を
 * h.fireWatcher で呼ぶ。
 *
 * 1. 画面を開いたまま AI が書く（色・お気に入り・まとめて動かす・日のノート — 画面の provider の台帳の写しは古いまま）→ 画面で色を変える
 *    → disk に両方・画面にも両方（provider が disk の今と合成して書き、ツリーを描き直す）
 * 2. AI が書いて watcher が知らせる → 画面に AI の書き込み（ノートの名前・フォルダを閉じる）が出る
 * 3. 画面が先に書き、AI が古い contentHash で書く → CONFLICT（画面の編集を上書きしない）→ 読み直して書けば両方残る
 * 4. ツリーで名前を打っている途中に AI が書いて watcher が知らせても、入力欄は消えない（描き直しは打ち終えるまで待つ — 見直し 3 回目 b の 6）
 */
import { test, expect, Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { bootNotes, cleanupTmp, sleep, tmp, ledger } from '../utils/caa-harness';
import { McpTestClient, MCP_SERVER } from '../utils/mcp-client';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const CM = require('../../src/shared/canvas-model.js');

test.afterEach(() => cleanupTmp());

function put(p: string, content: string | Buffer): void {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
}
function node(id: string, text: string, extra: Record<string, unknown> = {}) {
    return { id, parentId: null, children: [], text, tags: [], isPage: false, pageId: null, collapsed: false, checked: null, subtext: '', images: [], filePath: null, ...extra };
}

/** ツリー = o1（.out）/ m1（md）/ fd（仮想フォルダ — m2）/ c1（キャンバス） */
function setupNote(note: string): void {
    put(path.join(note, 'o1.out'), JSON.stringify({ version: 1, title: 'O1', pageDir: './', imageDir: './images', fileDir: './files', rootIds: ['n1'], nodes: { n1: node('n1', 'one') } }, null, 2));
    put(path.join(note, 'm1.md'), '# M1\n\nbody\n');
    put(path.join(note, 'm2.md'), '# M2\n\nbody\n');
    const cv = CM.createCanvas({ id: 'c1', title: 'Board' });
    CM.addItem(cv, 'sticky', { x: 0, y: 0, text: 'hi' });
    put(path.join(note, 'c1.canvas'), CM.serializeCanvas(cv));
    put(path.join(note, 'outline.note'), JSON.stringify({
        version: 1, rootIds: ['o1', 'm1', 'fd', 'c1'],
        items: {
            o1: { type: 'file', id: 'o1', title: 'O1' },
            m1: { type: 'file', id: 'm1', title: 'M1', ext: 'md' },
            fd: { type: 'folder', id: 'fd', title: 'Folder', childIds: ['m2'], collapsed: false },
            m2: { type: 'file', id: 'm2', title: 'M2', ext: 'md' },
            c1: { type: 'file', id: 'c1', title: 'Board', ext: 'canvas' },
        },
    }, null, 2));
}

/** AI（本物の MCP の bundle）。登録した note = この note（デスクトップ版の config.json — 偽の HOME） */
async function aiFor(note: string): Promise<McpTestClient> {
    expect(fs.existsSync(MCP_SERVER), 'plugin/server/server.mjs が無い（node agent-capability/server-src/build.mjs）').toBe(true);
    const home = tmp('mrp-ac6-home-');
    for (const p of [
        path.join(home, 'Library', 'Application Support', 'fractal-desktop', 'config.json'),
        path.join(home, '.config', 'fractal-desktop', 'config.json'),
        path.join(home, 'AppData', 'Roaming', 'fractal-desktop', 'config.json'),
    ]) { put(p, JSON.stringify({ notesFolders: [note] })); }
    const x = new McpTestClient({ HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'AppData', 'Roaming'), FRACTAL_TRASH_DIR: tmp('mrp-ac6-trash-') });
    await x.init();
    return x;
}
async function ok(x: McpTestClient, name: string, args: object): Promise<any> {
    const r = await x.call(name, args);
    expect(r.isError, `${name} ${JSON.stringify(args)} → ${r.text.slice(0, 800)}`).toBe(false);
    return r.json;
}

/** テスト用の bridge の名前（setItemColor・toggleFolder・renameTitle・renameFolder）を本番の notes-host-bridge.js の type に（caa-harness の pump は名前の違うものだけ直す） */
async function asHostTypes(page: Page): Promise<void> {
    await page.evaluate(() => {
        const map: Record<string, string> = { setItemColor: 'notesSetItemColor', toggleFolder: 'notesToggleFolder', renameTitle: 'notesRenameTitle', renameFolder: 'notesRenameFolder' };
        for (const m of (window as any).__testApi.notesMessages) { if (m && map[m.type]) { m.type = map[m.type]; } }
    });
}

const row = (id: string) => `#notesFileList .file-panel-item[data-item-id="${id}"]:not([data-fav-section="1"])`;
const folderEl = (id: string) => `#notesFileList .file-panel-folder[data-folder-id="${id}"]`;

/** 画面のツリーに出ているもの（色・お気に入り・フォルダの中身と開閉・ノートの名前） */
async function screenOf(page: Page) {
    return page.evaluate(() => {
        const colorOf = (el: Element | null) => { const m = el ? /notes-item-color-(\w+)/.exec(el.className) : null; return m ? m[1] : null; };
        const rows: Record<string, string | null> = {};
        document.querySelectorAll('#notesFileList .file-panel-item[data-item-id]').forEach((el) => {
            if ((el as HTMLElement).dataset.favSection === '1') { return; }
            rows[(el as HTMLElement).dataset.itemId!] = colorOf(el);
        });
        const folders: Record<string, { collapsed: boolean; children: string[] }> = {};
        document.querySelectorAll('#notesFileList .file-panel-folder[data-folder-id]').forEach((el) => {
            folders[(el as HTMLElement).dataset.folderId!] = {
                collapsed: el.classList.contains('collapsed'),
                children: Array.from(el.querySelectorAll('.file-panel-item[data-item-id]')).map((x) => (x as HTMLElement).dataset.itemId!),
            };
        });
        const favs = Array.from(document.querySelectorAll('.file-panel-item[data-fav-section="1"]')).map((el) => (el as HTMLElement).dataset.itemId);
        return { rows, folders, favs, title: (document.getElementById('notesTitleLabel')?.textContent || '').trim() };
    });
}

test.describe('MRP-AC-6 開いている Notes のツリーに AI が書いても、画面の編集も AI の書き込みも消えない', () => {
    test('MRP-AC-6 ツリー: 画面を開いたまま AI が色・お気に入り・まとめて動かす・日のノートを書き、画面で色を変える → disk にも画面にも両方。watcher の知らせで AI の書き込み（ノートの名前・フォルダを閉じる）が画面に出る。画面が先に書いたら AI の古い contentHash は CONFLICT', async ({ page }) => {
        const env = await bootNotes(page, { noteName: 'Note', setup: (note) => setupNote(note) });
        const ai = await aiFor(env.note);
        try {
            const notePath = path.join(env.note, 'outline.note');
            // ── 1. 画面を開いたまま AI が書く（provider の台帳の写しは古いまま — watcher はまだ来ていない） ──
            let g = await ok(ai, 'fractal_get', { path: env.note });
            let r = await ok(ai, 'fractal_tree', { noteDir: env.note, op: 'set-color', item: 'O1', color: 'red', expectedHash: g.contentHash });
            r = await ok(ai, 'fractal_tree', { noteDir: env.note, op: 'set-favorite', item: 'M1', favorite: true, expectedHash: r.changed[0].contentHash });
            await ok(ai, 'fractal_tree', { noteDir: env.note, op: 'move-items', items: ['Board'], parentFolder: 'Folder', position: 'first', expectedHash: r.changed[0].contentHash });
            const d = await ok(ai, 'fractal_add', { daily: true, notesDir: env.note, date: '2026-12-16', text: 'AI のメモ' });
            // 画面: m2 の色を変える（右クリックの Set Color — 古い写しの上の操作）
            await page.locator(row('m2')).click({ button: 'right' });
            await page.locator('.file-panel-context-menu .file-panel-context-item', { hasText: 'Set Color' }).first().click();
            await page.locator('.file-panel-context-menu .file-panel-color-swatch[data-color="blue"]').click();
            await asHostTypes(page);
            await env.pump();
            expect(env.sent.map((m) => m.type)).toContain('notesSetItemColor');
            // disk: 両方
            let s = ledger(env.note);
            expect(s.items.m2.color, '画面の色').toBe('blue');
            expect(s.items.o1.color, 'AI の色').toBe('red');
            expect(s.favorites, 'AI のお気に入り').toEqual(['m1']);
            expect(s.items.fd.childIds, 'AI が動かしたキャンバス').toEqual(['c1', 'm2']);
            expect(s.rootIds[0], 'AI の日のノート（ツリーの先頭）').toBe('dailynotes');
            expect(s.rootIds).not.toContain('c1');
            const daily = JSON.parse(fs.readFileSync(path.join(env.note, 'dailynotes.out'), 'utf8'));
            expect(daily.nodes[d.nodeId]).toMatchObject({ text: 'AI のメモ', parentId: d.dayNodeId });
            // 画面: 両方（provider が合成して書いたあと、ツリーを描き直す）
            let sc = await screenOf(page);
            expect(sc.rows).toMatchObject({ o1: 'red', m2: 'blue', m1: null, dailynotes: null, c1: null });
            expect(sc.favs).toEqual(['m1']);
            expect(sc.folders.fd).toEqual({ collapsed: false, children: ['c1', 'm2'] });

            // ── 2. AI が書いて、watcher が知らせる → 画面に出る ──
            g = await ok(ai, 'fractal_get', { path: env.note });
            r = await ok(ai, 'fractal_tree', { noteDir: env.note, op: 'set-note-title', title: 'AI のノート', expectedHash: g.contentHash });
            await ok(ai, 'fractal_tree', { noteDir: env.note, op: 'set-collapsed', item: 'Folder', collapsed: true, expectedHash: r.changed[0].contentHash });
            expect(env.h.fireWatcher('outline.note', 'change', notePath), 'provider は outline.note を見張っている').toBeGreaterThan(0);
            await sleep(400);   // provider の watcher の受け口は 200ms 待ってから読み直す
            await env.pump();
            sc = await screenOf(page);
            expect(sc.title).toBe('AI のノート');
            expect(sc.folders.fd.collapsed).toBe(true);
            expect(sc.rows).toMatchObject({ o1: 'red', m2: 'blue' });

            // ── 3. 画面が先に書いたら、AI の古い contentHash は CONFLICT（画面の編集を上書きしない）──
            const stale = (await ok(ai, 'fractal_get', { path: env.note })).contentHash;
            await page.locator(`${folderEl('fd')} > .file-panel-folder-header`).click();   // 画面: フォルダを開く
            await asHostTypes(page);
            await env.pump();
            expect(ledger(env.note).items.fd.collapsed, '画面がフォルダを開いた').toBe(false);
            const e = await ai.call('fractal_tree', { noteDir: env.note, op: 'set-color', item: 'o1', color: 'green', expectedHash: stale });
            expect(e.isError).toBe(true);
            expect(e.json?.error?.code).toBe('CONFLICT');
            s = ledger(env.note);
            expect(s.items.fd.collapsed, '画面の編集は残る').toBe(false);
            expect(s.items.o1.color).toBe('red');
            // 読み直して書く → 両方残る。watcher → 画面にも
            g = await ok(ai, 'fractal_get', { path: env.note });
            await ok(ai, 'fractal_tree', { noteDir: env.note, op: 'set-color', item: 'o1', color: 'green', expectedHash: g.contentHash });
            env.h.fireWatcher('outline.note', 'change', notePath);
            await sleep(400);
            await env.pump();
            s = ledger(env.note);
            expect(s).toMatchObject({ noteTitle: 'AI のノート', favorites: ['m1'], items: { o1: { color: 'green' }, m2: { color: 'blue' }, fd: { collapsed: false, childIds: ['c1', 'm2'] } } });
            expect(s.rootIds[0]).toBe('dailynotes');
            sc = await screenOf(page);
            expect(sc).toMatchObject({ title: 'AI のノート', favs: ['m1'], rows: { o1: 'green', m2: 'blue' }, folders: { fd: { collapsed: false, children: ['c1', 'm2'] } } });
        } finally {
            ai.close();
            env.dispose();
        }
    });
    test('MRP-AC-6 ツリーで名前を打っている途中に AI が台帳を書いて watcher が知らせても、入力欄は消えない（描き直しは打ち終えるまで待つ）。打ち終えると画面の名前も AI の書き込みも両方残る（disk と画面）', async ({ page }) => {
        const env = await bootNotes(page, { noteName: 'Note', setup: (note) => setupNote(note) });
        const ai = await aiFor(env.note);
        try {
            const notePath = path.join(env.note, 'outline.note');
            const inputState = () => page.evaluate(() => {
                const i = document.querySelector('.file-panel-rename-input') as HTMLInputElement | null;
                return i ? { value: i.value, active: document.activeElement === i } : null;
            });
            // 画面: m1 の名前を変え始める（名前のダブルクリック → 入力欄）
            await page.locator(`${row('m1')} .file-panel-item-title`).dblclick();
            await page.keyboard.press('End');
            await page.keyboard.type(' renamed');
            expect(await inputState()).toEqual({ value: 'M1 renamed', active: true });
            // AI: 打っている間に色を付ける → watcher の知らせ → provider がツリーを送り直す
            const g = await ok(ai, 'fractal_get', { path: env.note });
            await ok(ai, 'fractal_tree', { noteDir: env.note, op: 'set-color', item: 'O1', color: 'red', expectedHash: g.contentHash });
            expect(env.h.fireWatcher('outline.note', 'change', notePath)).toBeGreaterThan(0);
            await sleep(400);
            await env.pump();
            // 入力欄は残っていて、打った名前もそのまま・続きを打てる（描き直しは待っている — まだ色は出ない）
            expect(await inputState()).toEqual({ value: 'M1 renamed', active: true });
            expect((await screenOf(page)).rows.o1).toBeNull();
            await page.keyboard.type('!');
            await page.keyboard.press('Enter');
            await asHostTypes(page);
            await env.pump();
            // disk: 両方（画面の改名 — md の H1 も — と AI の色）
            const s = ledger(env.note);
            expect(s.items.m1.title).toBe('M1 renamed!');
            expect(fs.readFileSync(path.join(env.note, 'm1.md'), 'utf8').split('\n')[0]).toBe('# M1 renamed!');
            expect(s.items.o1.color).toBe('red');
            // 画面: 両方
            const sc = await screenOf(page);
            expect(sc.rows.o1).toBe('red');
            expect((await page.locator(`${row('m1')} .file-panel-item-title`).textContent() || '').trim()).toBe('M1 renamed!');
            expect(await inputState()).toBeNull();
            // Esc で入力をやめたときも、待たせた描き直しを描く（m2 の名前の入力欄）
            await page.locator(`${row('m2')} .file-panel-item-title`).dblclick();
            const g2 = await ok(ai, 'fractal_get', { path: env.note });
            await ok(ai, 'fractal_tree', { noteDir: env.note, op: 'set-color', item: 'm1', color: 'blue', expectedHash: g2.contentHash });
            env.h.fireWatcher('outline.note', 'change', notePath);
            await sleep(400);
            await env.pump();
            expect((await screenOf(page)).rows.m1, '入力中はまだ描かない').toBeNull();
            await page.keyboard.press('Escape');
            await expect.poll(async () => (await screenOf(page)).rows.m1).toBe('blue');
        } finally {
            ai.close();
            env.dispose();
        }
    });
});
