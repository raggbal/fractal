/**
 * outliner-mcp-host.spec.ts — 実体を写す MCP の op が、本物の画面 + 本物の host で同じ操作をしたのと同じ中身・同じファイルになる
 * （spec 20261216-0102-mcp-remaining-parity MRP-AC-1）
 *
 * - duplicate（fractal_modify）= Notes の画面の右クリックの Duplicate: page md（新しい pageId で中身ごと）・画像（新しい名前）・添付（-1 の名前）・
 *   キャンバス（新しい id）・DB リンクの組（OutlineRelationsCore.remapPastedOps → host の editRelationsReply）
 * - archive-completed（fractal_outliner）= Notes の画面の「完了を Daily Notes へ」（host の正典 task-archive.archiveTasksToDailyNotes —
 *   notesArchiveTasks の case から切り出したもの）: dailynotes.out（作る・ツリーの先頭に載せる・年 → 月 → 日・#TASK #DONE）と元の .out
 * - paste + mdSource（fractal_modify）= md の範囲を写して Notes の Outliner に貼る（host の正典 runMdIntoOutlinerPaste → webview の
 *   insertPasteNodes）: 画像・📎・サブページの行は写したノードに
 *
 * 本物の画面 = test/html/standalone-notes.html（outliner.js・outliner-model.js そのもの）、本物の host = handleNotesMessage + NotesFileManager
 * （vscode だけ mock — database-external-merge.spec.ts と同じ組み方）。画面の host への頼み（syncData・saveOutlinerClipboard・
 * handlePageAssetsCross・copyImagesCross・handleFileAssetCross・handleCanvasAssetCross・pasteMdIntoOutliner・notesArchiveTasks・DB リンク）を host
 * へ渡し、host の返事を画面へ返す。MCP は同じ中身の別の note に当て、.out・dailynotes.out・outline.relations・できたファイルを、新しい id だけ
 * 出てきた順の名前に置き換えて比べる。
 * 落ちることの確かめ方（2026-12-16 に外して回した）: notes-message-handler の notesArchiveTasks を task-archive を切り出す前の形に戻すと、
 * handler が task-archive を使わなくなり「正典 task-archive を使っている」の確かめで落ちる（使っていても通らなければ数え
 * archiveTasksToDailyNotes が 0 で落ちる）。tools-modify-ops.ts の duplicate の onImages で画像を写さずに
 * 元の画像を指す → .out とファイルの比べが落ちる。duplicate の DB リンクの組を写さない（remapPastedOps を使わない）→ 落ちる
 * 画面の「完了を Daily Notes へ」は Outliner.archiveCompletedTasks（見出しのボタンの onclick と同じ関数 — このハーネスの見出しには本番の
 * notesWebviewContent.ts のボタンが無い）
 */
import { test, expect, Page } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { McpTestClient, MCP_SERVER } from '../utils/mcp-client';

/** 本物の host（vscode だけ mock — outliner-db-relations.spec.ts・database-external-merge.spec.ts と同じ） */
function loadHost(): any {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Module = require('module'); const o = Module._load;
    Module._load = function (r: string) {
        if (r === 'vscode') { return { workspace: { getConfiguration: () => ({ get: () => undefined }), fs: { delete: async () => { throw new Error('no trash in test'); } } }, Uri: { file: (p: string) => ({ fsPath: p }), joinPath: () => ({}) }, commands: { executeCommand: () => {} }, window: { showErrorMessage: () => {}, showInformationMessage: () => {}, showWarningMessage: async () => undefined }, env: {}, ViewColumn: {}, EventEmitter: class {} }; }
        // eslint-disable-next-line prefer-rest-params
        return o.apply(this, arguments as any);
    };
    try {
        const mhPath = require.resolve('../../src/shared/notes-message-handler');
        const mh = require(mhPath);
        // 数えるために包む task-archive は、notes-message-handler が実際に使っているもの（require.cache の子）。同じ worker でほかの spec が
        // require.cache から src/ を外して読み直すと（database-external-merge.spec.ts）、ここで require し直した task-archive は別の写しになり、
        // 包んでも host の case は通らない
        const mhMod = require.cache[mhPath];
        const archiveMod = mhMod && mhMod.children.find((m: NodeModule) => /[\\/]task-archive\.[jt]s$/.test(m.id));
        return {
            NotesFileManager: require('../../src/shared/notes-file-manager').NotesFileManager,
            mh,
            archive: archiveMod ? archiveMod.exports : require('../../src/shared/task-archive'),
            archiveFromHandler: !!archiveMod,
        };
    } finally { Module._load = o; }
}
const H = loadHost();

let tmpRoot: string;
test.beforeAll(() => { tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'outliner-mrp-host-'))); });
test.afterAll(() => { try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* ignore */ } });

let c: McpTestClient;
test.beforeEach(async () => {
    expect(fs.existsSync(MCP_SERVER), 'plugin/server/server.mjs が無い（npm run compile）').toBe(true);
    c = new McpTestClient({ FRACTAL_TRASH_DIR: path.join(tmpRoot, '_trash') });
    await c.init();
});
test.afterEach(() => c.close());

async function ok(name: string, args: object): Promise<any> {
    const r = await c.call(name, args);
    expect(r.isError, `${name} → ${r.text.slice(0, 1500)}`).toBe(false);
    return r.json;
}

type Extra = Record<string, unknown>;
function N(id: string, parentId: string | null, children: string[], text: string, extra: Extra = {}) {
    return { id, parentId, children, text, tags: [], isPage: false, pageId: null, collapsed: false, checked: null, subtext: '', images: [], filePath: null, ...extra };
}
function put(p: string, content: string | Buffer): void {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
}
const readJson = (p: string) => JSON.parse(fs.readFileSync(p, 'utf8'));
/** .out の比べる形（画面の保存がいつも書く searchFocusMode: false は無いのと同じ） */
const outView = (p: string) => { const d = readJson(p); if (d.searchFocusMode === false) { delete d.searchFocusMode; } return d; };
// .out に置き場のヒント（imageDir・fileDir）は付けない: Notes の画面はファイルの切り替え（updateData）で pageDir だけ読み直し、imageDir・fileDir は
// 前のファイルの値のまま保存する（既存の挙動）ので、ヒントの有る .out を切り替えで開くと画面の保存からヒントが落ちる
/** md の範囲の貼り付けで写した画像の名前の時刻（copy-<Date.now()>- — 画面と MCP で別の時刻）を揃える */
const noTs = (v: any): any => JSON.parse(JSON.stringify(v).replace(/copy-\d{10,}-/g, 'copy-<ts>-'));
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000' + '1f15c4890000000d49444154789c6360000000000200015e2a2c2a0000000049454e44ae426082', 'hex');

/** 同じ中身の note を 2 つ（画面用・MCP 用）作る: outline.note・.out（plan — id 'plan'）・渡したファイル */
function mkPair(name: string, data: any, files: Record<string, string | Buffer>, extraOut: Record<string, any> = {}): { screen: string; mcp: string } {
    const mk = (side: string) => {
        const dir = fs.realpathSync(fs.mkdtempSync(path.join(tmpRoot, `${name}-${side}-`)));
        put(path.join(dir, 'plan.out'), JSON.stringify(data, null, 2));
        for (const [id, d] of Object.entries(extraOut)) { put(path.join(dir, `${id}.out`), JSON.stringify(d, null, 2)); }
        for (const [rel, body] of Object.entries(files)) { put(path.join(dir, rel), body); }
        const items: Record<string, unknown> = { plan: { type: 'file', id: 'plan', title: data.title || 'Plan' } };
        for (const [id, d] of Object.entries(extraOut)) { items[id] = { type: 'file', id, title: d.title || id }; }
        put(path.join(dir, 'outline.note'), JSON.stringify({ version: 1, noteTitle: name, rootIds: Object.keys(items), items }, null, 2));
        return dir;
    };
    return { screen: mk('screen'), mcp: mk('mcp') };
}

/** note の中のファイル（相対パス — outline.note と隠しファイルを除く） */
function listFiles(dir: string): string[] {
    const out: string[] = [];
    const walk = (d: string) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            if (e.name.startsWith('.')) { continue; }
            const abs = path.join(d, e.name);
            if (e.isDirectory()) { walk(abs); } else { out.push(path.relative(dir, abs).split(path.sep).join('/')); }
        }
    };
    walk(dir);
    return out.sort();
}

/**
 * 新しい id（ノード・pageId・キャンバスの id）を出てきた順の名前（N1・P1・C1 …）に。ノードは rootIds から子へたどる順。文字の中の id（画像の
 * 名前・md / canvas のファイル名）も置き換える。返すのは置き換える関数（.out と、ファイルの一覧・中身に同じ表を使う）
 */
function idMapper(data: any, known: string[]): (v: any) => any {
    const map = new Map<string, string>();
    const keep = new Set(known);
    const add = (id: unknown, p: string) => { if (typeof id === 'string' && id && !keep.has(id) && !map.has(id)) { map.set(id, `${p}${map.size + 1}`); } };
    const nodes = data.nodes || {};
    const order: string[] = [];
    const walk = (ids: string[]) => { for (const id of ids || []) { order.push(id); walk((nodes[id] && nodes[id].children) || []); } };
    walk(data.rootIds || []);
    for (const id of Object.keys(nodes)) { if (order.indexOf(id) < 0) { order.push(id); } }
    for (const id of order) {
        add(id, 'N');
        const n = nodes[id] || {};
        add(n.pageId, 'P');
        add(n.canvasId, 'C');
    }
    const keys = [...map.keys()].sort((a, b) => b.length - a.length);
    const swap = (s: string) => { let o = s; for (const k of keys) { o = o.split(k).join(map.get(k)!); } return o; };
    const deep = (v: any): any => {
        if (typeof v === 'string') { return swap(v); }
        if (Array.isArray(v)) { return v.map(deep); }
        if (v && typeof v === 'object') { const o: any = {}; for (const [k, x] of Object.entries(v)) { o[swap(k)] = deep(x); } return o; }
        return v;
    };
    return deep;
}

/** Notes の画面と本物の host（database-external-merge.spec.ts の bootNotes と同じ組み方 + 画面の outliner の host への頼みも渡す） */
async function bootNotes(page: Page, note: string, outPath: string) {
    const fm = new H.NotesFileManager(note);
    fm.loadStructure();
    fm.openFile(outPath);
    const fromHost: any[] = [];
    fm.setExternalOutChangeListener((ev: any) => {
        fromHost.push({ type: 'updateData', kind: 'out', data: ev.data, fileChangeId: ev.fileChangeId, outFileKey: fm.getCurrentFilePath(), externalBase: ev.base, externalContent: ev.content });
    });
    const sender = { postMessage: (m: unknown) => { fromHost.push(JSON.parse(JSON.stringify(m))); } };
    const info: string[] = [];
    const platform: any = {
        navigateInAppLink: () => { /* noop */ }, openExternalLink: () => { /* noop */ }, savePanelCollapsed: () => { /* noop */ },
        saveLastOpenedFile: () => { /* noop */ }, mdMainClosed: () => { /* noop */ }, getAllNoteFolders: () => [note],
        showInformationMessage: (t: string) => { info.push(t); }, showErrorMessage: (t: string) => { info.push(`error: ${t}`); },
    };
    await page.goto('/standalone-notes.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    await page.evaluate(({ fileList, cur, structure, folderName }) => {
        (window as any).__testApi.initNotesPanel(fileList, cur, structure, null, folderName);
    }, { fileList: fm.listFiles(), cur: outPath, structure: fm.getStructureForWebview(), folderName: path.basename(note) });
    await page.evaluate(({ p, data, id }) => {
        (window as any).__testApi.emitHostMessage({ type: 'updateData', kind: 'out', fileChangeId: id, outFileKey: p, data });
    }, { p: outPath, data: readJson(outPath), id: fm.getFileChangeId() });
    await page.waitForTimeout(200);
    const HOST_TYPES = ['syncData', 'notesOpenFile', 'saveOutlinerClipboard', 'handlePageAssetsCross', 'copyImagesCross', 'handleFileAssetCross', 'pasteMdIntoOutliner'];
    /** 画面の頼みを host へ（画面が送った順）、host の返事・知らせを画面へ */
    async function pump(): Promise<void> {
        for (let round = 0; round < 20; round++) {
            await page.waitForTimeout(40);
            const msgs: any[] = await page.evaluate((types) => {
                const api = (window as any).__testApi;
                const picked: any[] = [];
                for (let i = 0; i < api.messages.length; i++) {
                    const m = api.messages[i];
                    if (m && types.indexOf(m.type) >= 0) { picked.push(m); }
                }
                api.messages = api.messages.filter((m: any) => !(m && types.indexOf(m.type) >= 0));
                return picked.concat(api.notesMessages.splice(0));
            }, HOST_TYPES);
            for (const m of msgs) { await H.mh.handleNotesMessage(m, fm, sender, platform); }
            const out = fromHost.splice(0);
            for (const r of out) { await page.evaluate((x) => { (window as any).__testApi.emitHostMessage(x); }, r); }
            if (msgs.length === 0 && out.length === 0) { break; }
        }
    }
    /** 画面の今の中身を host へ送らせて、host の保存待ちを disk に書く */
    async function flushToDisk(): Promise<void> {
        await page.evaluate(() => { (window as any).Outliner.flushSync(); });
        await pump();
        fm.flushSave();
    }
    await pump();
    return { fm, pump, flushToDisk, info };
}
const nodeText = (page: Page, id: string) => page.locator(`.outliner-node[data-id="${id}"] .outliner-text`).first();

// ═══════════════════════════════ duplicate（page md・画像・添付・キャンバス・DB リンク） ═══════════════════════════════

test.describe('MRP-AC-1 duplicate・archive-completed・paste + mdSource は、本物の画面 + 本物の host と同じ中身・同じファイル', () => {
    test.use({ viewport: { width: 1400, height: 800 } });

    test('MRP-AC-1 duplicate = 右クリックの Duplicate: page md は新しい pageId で中身ごと・画像は copy-<id>-・添付は -1・キャンバスは新しい id・DB リンクの組も写る', async ({ page }) => {
        const data = {
            version: 1, title: 'Plan', rootIds: ['p', 'q'],
            columns: [{ id: 'col_outliner', type: 'outliner', name: 'Outline', width: 220 }, { id: 'c_link', type: 'dblink', name: '品目', width: 200, relation: 'rel1', side: 'a' }],
            nodes: {
                p: N('p', null, ['pg', 'im', 'fi', 'cv'], 'Parent'),
                pg: N('pg', 'p', [], 'Spec page', { isPage: true, pageId: 'page-1' }),
                im: N('im', 'p', [], 'pictures', { images: ['images/a.png'] }),
                fi: N('fi', 'p', [], 'doc.pdf', { filePath: 'files/doc.pdf' }),
                cv: N('cv', 'p', [], 'board', { canvasId: 'cv1' }),
                q: N('q', null, [], 'other'),
            },
        };
        const prod = { version: 1, title: 'Products', rootIds: ['x1'], columns: [{ id: 'col_outliner', type: 'outliner', name: 'Outline', width: 200 }, { id: 'c_back', type: 'dblink', name: '注文', width: 200, relation: 'rel1', side: 'b' }], nodes: { x1: N('x1', null, [], 'apple') } };
        const files = {
            'page-1.md': '# Spec page\n\nbody ![](images/b.png)\n',
            'images/a.png': PNG, 'images/b.png': PNG,
            'files/doc.pdf': '%PDF-1.4 x',
            'cv1.canvas': JSON.stringify({ version: 1, id: 'cv1', title: 'board', attachment: true, items: [{ id: 's', type: 'sticky', x: 0, y: 0, w: 160, h: 120, text: 'S', color: 'yellow' }], edges: [] }),
            'outline.relations': JSON.stringify({ version: 1, relations: { rel1: { a: { outId: 'plan', columnId: 'c_link' }, b: { outId: 'prod', columnId: 'c_back' }, pairs: [{ a: 'pg', b: 'x1' }] } } }),
        };
        const pair = mkPair('dup', data, files, { prod });
        const known = ['p', 'pg', 'im', 'fi', 'cv', 'q', 'page-1', 'cv1', 'x1'];

        // MCP
        const outM = path.join(pair.mcp, 'plan.out');
        const g = await ok('fractal_get', { path: outM });
        const r = await ok('fractal_modify', { note: outM, target: 'Parent', op: 'duplicate', expectedHash: g.contentHash });
        expect(r.dbLinks).toEqual({ added: 1 });
        // 画面 + host
        const outS = path.join(pair.screen, 'plan.out');
        const ui = await bootNotes(page, pair.screen, outS);
        await page.evaluate(() => {
            const w = window as any;
            w.__calls = {};
            const f = w.OutlineRelationsCore.remapPastedOps;
            w.OutlineRelationsCore.remapPastedOps = function (...a: unknown[]) { w.__calls.remap = (w.__calls.remap || 0) + 1; return f.apply(this, a); };
        });
        await ui.pump();   // DB リンクのつながりを読む（outlinerDbRelations）
        await nodeText(page, 'p').click({ button: 'right' });
        await page.locator('.outliner-context-menu .outliner-context-menu-item', { hasText: /^Duplicate/ }).first().click();
        await ui.pump();
        await ui.flushToDisk();
        expect(await page.evaluate(() => (window as any).__calls.remap)).toBe(1);

        const savedS = outView(outS), savedM = outView(outM);
        const nS = idMapper(savedS, known), nM = idMapper(savedM, known);
        expect(nM(savedM)).toEqual(nS(savedS));
        expect(listFiles(pair.mcp).map(nM).sort()).toEqual(listFiles(pair.screen).map(nS).sort());   // 並べるのは名前に置き換えてから（id は乱数）
        // 写した page md・キャンバスの中身も同じ（id は名前に置き換えて）
        for (const rel of listFiles(pair.screen)) {
            if (!/\.(md|canvas)$/.test(rel)) { continue; }
            const relM = listFiles(pair.mcp).find((x) => nM(x) === nS(rel))!;
            expect(nM(fs.readFileSync(path.join(pair.mcp, relM), 'utf8')), rel).toBe(nS(fs.readFileSync(path.join(pair.screen, rel), 'utf8')));
        }
        // DB リンクの組（写した page のノードにも x1 との組）
        const relS = readJson(path.join(pair.screen, 'outline.relations')), relM = readJson(path.join(pair.mcp, 'outline.relations'));
        expect(nM(relM)).toEqual(nS(relS));
        expect(relM.relations.rel1.pairs).toHaveLength(2);
        // 写しは元とは別の実体（1:1）
        const copyPg = savedM.nodes[r.idMap.pg];
        expect(copyPg.pageId).not.toBe('page-1');
        expect(fs.readFileSync(path.join(pair.mcp, `${copyPg.pageId}.md`), 'utf8')).toContain('# Spec page');
        expect(savedM.nodes[r.idMap.fi].filePath).toBe('files/doc-1.pdf');
        expect(savedM.nodes[r.idMap.im].images[0]).toMatch(new RegExp(`^images/copy-${r.idMap.im}-a\\.png$`));
        expect(savedM.nodes[r.idMap.cv].canvasId).not.toBe('cv1');
    });

    test('MRP-AC-1 archive-completed = 「完了を Daily Notes へ」: dailynotes.out（作ってツリーの先頭に）・今日の 年 → 月 → 日・#TASK #DONE・元の .out から外す（host の正典 archiveTasksToDailyNotes を画面も通る）', async ({ page }) => {
        const data = {
            version: 1, title: 'Tasks', rootIds: ['t1', 't2', 't3'], taskMode: true,
            nodes: {
                t1: N('t1', null, ['t1a', 't1b'], 'Write report', { checked: false }),
                t1a: N('t1a', 't1', [], 'outline', { checked: true }), t1b: N('t1b', 't1', [], 'draft', { checked: false }),
                t2: N('t2', null, ['t2a'], 'Review #work', { checked: true }), t2a: N('t2a', 't2', [], 'notes', { checked: true }),
                t3: N('t3', null, [], 'Plan trip', { checked: false, isPage: true, pageId: 'trip' }),
            },
        };
        const pair = mkPair('arch', data, { 'trip.md': '# Plan trip\n' });
        const known = ['t1', 't1a', 't1b', 't2', 't2a', 't3', 'trip', 'plan', 'dailynotes'];
        const outM = path.join(pair.mcp, 'plan.out');
        const g = await ok('fractal_get', { path: outM });
        const r = await ok('fractal_outliner', { note: outM, expectedHash: g.contentHash, ops: [{ op: 'archive-completed' }] });
        expect(r.results[0]).toMatchObject({ archived: 2, nodeIds: ['t1a', 't2'] });
        // 画面 + host（画面の host の case が切り出した正典を通るか数える）
        expect(H.archiveFromHandler, 'notes-message-handler が正典 task-archive を使っている（数えるのはその task-archive）').toBe(true);
        const calls = { n: 0 };
        const orig = H.archive.archiveTasksToDailyNotes;
        H.archive.archiveTasksToDailyNotes = (...a: any[]) => { calls.n++; return orig(...a); };
        try {
            const outS = path.join(pair.screen, 'plan.out');
            const ui = await bootNotes(page, pair.screen, outS);
            // 見出しの「完了を Daily Notes へ」のボタンの onclick と同じ関数（このハーネスの見出しには本番の notesWebviewContent.ts のボタンが無い）
            await page.evaluate(() => { (window as any).Outliner.archiveCompletedTasks(); });
            await ui.pump();
            await ui.flushToDisk();
            expect(calls.n, 'notesArchiveTasks の case が正典 archiveTasksToDailyNotes を通る').toBe(1);
            expect(ui.info).toContain('Archived 2 task(s) to Daily Notes');
            const nS = idMapper(readJson(path.join(pair.screen, 'dailynotes.out')), known);
            const nM = idMapper(readJson(path.join(pair.mcp, 'dailynotes.out')), known);
            expect(nM(readJson(path.join(pair.mcp, 'dailynotes.out')))).toEqual(nS(readJson(path.join(pair.screen, 'dailynotes.out'))));
            expect(outView(outM)).toEqual(outView(outS));
            const treeOf = (dir: string) => { const t = readJson(path.join(dir, 'outline.note')); return { rootIds: t.rootIds, items: t.items }; };
            expect(treeOf(pair.mcp)).toEqual(treeOf(pair.screen));
            const daily = readJson(path.join(pair.mcp, 'dailynotes.out'));
            const today = new Date();
            const y = daily.nodes[daily.rootIds[0]];
            expect(y.text).toBe(String(today.getFullYear()));
            const m = daily.nodes[y.children[0]];
            expect(m.text).toBe(String(today.getMonth() + 1).padStart(2, '0'));
            const d = daily.nodes[m.children[0]];
            expect(d.text).toBe(String(today.getDate()).padStart(2, '0'));
            expect(d.children).toEqual(['t1a', 't2']);
            expect(daily.nodes.t2.text).toBe('Review #work #TASK #DONE');
            expect(daily.nodes.t2a.parentId).toBe('t2');
            expect(readJson(path.join(pair.mcp, 'outline.note')).rootIds[0]).toBe('dailynotes');
        } finally {
            H.archive.archiveTasksToDailyNotes = orig;
        }
    });

    test('MRP-AC-1 paste + mdSource = md の範囲を写して Outliner に貼る: 画像・📎・サブページの行は写したノード（host の正典 runMdIntoOutlinerPaste → 正典 insertPasteNodes）', async ({ page }) => {
        const data = { version: 1, title: 'Plan', rootIds: ['a', 'b'], nodes: { a: N('a', null, [], 'Intro'), b: N('b', null, [], '') } };
        const pair = mkPair('mdpaste', data, {});
        // 元の md は別の note（写す — 別の note の画像・添付・サブページ）
        const src = fs.realpathSync(fs.mkdtempSync(path.join(tmpRoot, 'src-note-')));
        put(path.join(src, 'outline.note'), JSON.stringify({ version: 1, noteTitle: 'src', rootIds: ['doc'], items: { doc: { type: 'file', id: 'doc', title: 'Doc', ext: 'md' } } }, null, 2));
        put(path.join(src, 'images', 'pic.png'), PNG);
        put(path.join(src, 'files', 'spec.pdf'), '%PDF-1.4 y');
        put(path.join(src, 'sub.md'), '# Sub\n\nsub body\n');
        const md = path.join(src, 'doc.md');
        const text = '- 概要\n  - 詳しく\n![図](images/pic.png)\n[📎 spec.pdf](files/spec.pdf)\n[[Sub]](sub.md)';
        put(md, `# Doc\n\n${text}\n`);
        const known = ['a', 'b'];
        const outM = path.join(pair.mcp, 'plan.out');
        const g = await ok('fractal_get', { path: outM });
        const r = await ok('fractal_modify', { note: outM, target: 'b', op: 'paste', text, mdSource: md, expectedHash: g.contentHash });
        expect(r.replacedNodeId).toBe('b');
        expect(r.nodeIds).toHaveLength(5);
        // 画面 + host: md editor の範囲のコピーと同じ clipboard（text/x-any-md + その md の置き場）を空のノード b に貼る
        const outS = path.join(pair.screen, 'plan.out');
        const ui = await bootNotes(page, pair.screen, outS);
        await page.evaluate(() => {
            const w = window as any;
            w.__calls = {};
            const f = w.OutlinerModel.prototype.insertPasteNodes;
            w.OutlinerModel.prototype.insertPasteNodes = function (...a: unknown[]) { w.__calls.insert = (w.__calls.insert || 0) + 1; return f.apply(this, a); };
        });
        await nodeText(page, 'b').click();
        await page.evaluate(({ t, ctx }) => {
            const el = document.querySelector('.outliner-node[data-id="b"] .outliner-text') as HTMLElement;
            el.focus();
            const dt = new DataTransfer();
            dt.setData('text/plain', t);
            dt.setData('text/x-any-md', t);
            dt.setData('text/x-any-md-context', JSON.stringify(ctx));
            const ev = new ClipboardEvent('paste', { bubbles: true, cancelable: true });
            Object.defineProperty(ev, 'clipboardData', { value: dt });
            el.dispatchEvent(ev);
        }, { t: text, ctx: { imageDir: path.join(src, 'images'), fileDir: path.join(src, 'files'), mdDir: src } });
        await ui.pump();
        await ui.flushToDisk();
        expect(await page.evaluate(() => (window as any).__calls.insert)).toBe(1);
        const savedS = outView(outS), savedM = outView(outM);
        const nS = idMapper(savedS, known), nM = idMapper(savedM, known);
        expect(noTs(nM(savedM))).toEqual(noTs(nS(savedS)));
        expect(noTs(listFiles(pair.mcp).map(nM)).sort()).toEqual(noTs(listFiles(pair.screen).map(nS)).sort());
        const kinds = r.nodeIds.map((id: string) => savedM.nodes[id]).map((n: any) => (n.isPage ? 'page' : n.filePath ? 'file' : n.images.length ? 'image' : 'text'));
        expect(kinds).toEqual(['text', 'text', 'image', 'file', 'page']);
        // 元の note の実体はそのまま（写すだけ）
        expect(fs.existsSync(path.join(src, 'images', 'pic.png'))).toBe(true);
    });
});
