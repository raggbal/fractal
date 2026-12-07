/**
 * search-result-links.spec.ts — ツリーの検索結果のファイル名から、リンクを入れる・コピーする（spec 20261207-0012-search-result-links）
 *
 * SRL-AC-1: 検索結果のファイル名（md・.out・canvas・添付）の行は draggable で fractal:// のリンクを積む。md・アウトライナー・
 *           キャンバスに落とすとリンクが入り、ファイルは動かない（D1 / D3）
 * SRL-AC-2: ファイル名の右クリックに「リンクをコピー」「ファイルをコピー」があり、リンクは fractal:// の文字（ツリーの
 *           Copy In-App Link と同じ）、ファイルはツリーの行のコピー（Cmd+C）と同じ clipboard になる（D2）
 *
 * ハーネス: test/html/standalone-notes.html（本番と同じ notes-file-panel.js / editor.js / outliner.js / canvas.js /
 * notes-canvas-dispatcher.js / batch-payload.js）。host は本物（handleNotesMessage + NotesFileManager を一時フォルダの note に
 * 対して呼ぶ — mock は vscode だけ）。検索も本物の host（notesSearch → notesSearchStart / Partial / End を webview へ返す）。
 * D&D は行の dragstart が積んだ DataTransfer をそのまま落とし先（の、その点にある要素）へ渡す（canvas-notes.spec.ts と同じ組み方）。
 */
import { test, expect, Page, Locator } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

function loadHost(): any {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Module = require('module'); const o = Module._load;
    Module._load = function (r: string) {
        if (r === 'vscode') { return { workspace: { getConfiguration: () => ({ get: () => undefined }), fs: { delete: async () => { throw new Error('no trash in test'); } } }, Uri: { file: (p: string) => ({ fsPath: p }), joinPath: () => ({}) }, commands: { executeCommand: () => {} }, window: { showErrorMessage: () => {}, showInformationMessage: () => {}, showWarningMessage: async () => undefined }, env: {}, ViewColumn: {}, EventEmitter: class {} }; }
        // eslint-disable-next-line prefer-rest-params
        return o.apply(this, arguments as any);
    };
    try {
        return {
            NotesFileManager: require('../../src/shared/notes-file-manager').NotesFileManager,
            mh: require('../../src/shared/notes-message-handler'),
        };
    } finally { Module._load = o; }
}
const H = loadHost();
// eslint-disable-next-line @typescript-eslint/no-var-requires
const L = require('../../src/shared/inapp-link-utils.js');

const LINK_ONLY_MIME = 'application/x-fractal-link-only';
const TREE_LINKS_MIME = 'application/x-fractal-tree-links';

const dirs: string[] = [];
test.afterAll(() => { for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* noop */ } } });

const node = (id: string, text: string) => ({
    id, parentId: null, children: [], text, tags: [], isPage: false, pageId: null, collapsed: false, checked: null,
    subtext: '', images: [], filePath: null,
});

/** note の中のファイル（相対パス・中身の大きさ）。「ファイルは動かない・複製しない」の比べ方 */
function listing(root: string): string[] {
    const out: string[] = [];
    const walk = (d: string) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            const p = path.join(d, e.name);
            if (e.isDirectory()) { walk(p); } else { out.push(path.relative(root, p)); }
        }
    };
    walk(root);
    return out.sort();
}

/**
 * 一時フォルダの note: .out「ペンギン計画」（n1 / n2 = page 付き / n3）・md「ペンギンメモ」・md「書き場」（落とす先）・
 * キャンバス「ペンギンボード」・添付「ペンギン資料.txt」。どれも名前と中身に「ペンギン」を持つ（名前の一致 = Explore の行・
 * 中身の一致 = 種類ごとの見出し）。webview ⇄ 本物の host の往復
 */
async function boot(page: Page) {
    const note = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'srl-')));
    dirs.push(note);
    const fm = new H.NotesFileManager(note);
    fm.loadStructure();
    const outPath: string = fm.createFile('ペンギン計画', null, null);
    const outId = path.basename(outPath, '.out');
    const pageId = 'pg' + Date.now().toString(36);
    const out = JSON.parse(fs.readFileSync(outPath, 'utf8'));
    out.rootIds = ['n1', 'n2', 'n3'];
    out.nodes = { n1: node('n1', 'はじめ'), n2: { ...node('n2', 'ペンギンのページ'), isPage: true, pageId }, n3: node('n3', 'おわり') };
    fs.writeFileSync(outPath, JSON.stringify(out, null, 2));
    fs.writeFileSync(path.join(note, pageId + '.md'), '# ペンギンのページ\n\nペンギンは泳ぐ\n');
    const mdPath: string = fm.createMarkdownFile('ペンギンメモ', null, null);
    fs.writeFileSync(mdPath, '# ペンギンメモ\n\nペンギンの観察\n');
    const targetMdPath: string = fm.createMarkdownFile('書き場', null, null);
    fs.writeFileSync(targetMdPath, '# 書き場\n\n最初の段落\n');
    const canvasPath: string = fm.createCanvasFile('ペンギンボード', null, null);
    const cv = JSON.parse(fs.readFileSync(canvasPath, 'utf8'));
    cv.items = [{ id: 's1', type: 'sticky', x: 0, y: 0, w: 160, h: 120, color: 'yellow', text: 'ペンギンの付箋' }];
    fs.writeFileSync(canvasPath, JSON.stringify(cv));
    const fileId: string = fm.registerTreeFile('ペンギン資料.txt', 'ペンギン資料.txt', null, 0, Buffer.from('ペンギンの資料\n'));
    fm.openFile(outPath);
    const folderName = path.basename(note);
    const ids = {
        out: outId, md: path.basename(mdPath, '.md'), target: path.basename(targetMdPath, '.md'),
        canvas: path.basename(canvasPath, '.canvas'), file: fileId, pageId,
    };

    const fromHost: any[] = [];
    const sender = { postMessage: (m: unknown) => { fromHost.push(JSON.parse(JSON.stringify(m))); } };
    const platform: any = {
        openExternalLink: () => { /* noop */ },
        savePanelCollapsed: () => { /* noop */ },
        saveLastOpenedFile: () => { /* noop */ },
        mdMainClosed: () => { /* noop */ },
        getAllNoteFolders: () => [note],
        showInformationMessage: () => { /* noop */ },
    };

    await page.goto('/standalone-notes.html');
    await page.waitForFunction(() => (window as any).__testApi?.ready);
    await page.evaluate(({ fileList, cur, structure, folderName }) => {
        const api = (window as any).__testApi;
        api.initNotesPanel(fileList, cur, structure, null, folderName);
        api.initTabManager({ syncFromHost: true });
        api.tabManager.initFirstTab(cur, 'out', 'ペンギン計画');
    }, { fileList: fm.listFiles(), cur: outPath, structure: fm.getStructureForWebview(), folderName });
    await page.evaluate(({ outPath, data, id }) => {
        (window as any).__testApi.emitHostMessage({ type: 'updateData', kind: 'out', fileChangeId: id, outFileKey: outPath, data });
    }, { outPath, data: JSON.parse(fs.readFileSync(outPath, 'utf8')), id: fm.getFileChangeId() });
    await page.evaluate(() => { (window as any).__testApi.notesMessages.length = 0; (window as any).__testApi.messages.length = 0; });
    // 行の dragstart → 落とし先へ（その要素の中の点の座標で）dragenter / dragover / drop → 行の dragend（本番の 1 回の D&D と同じ順）。
    // 落とし先へ直に送る（点の上に sticky の検索バー等が重なっていても、その要素に落としたことにする）
    await page.evaluate(() => {
        (window as any).__srlDrag = function (src: Element, target: Element, fx: number, fy: number) {
            const dt = new DataTransfer();
            src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
            const r = target.getBoundingClientRect();
            const x = r.left + r.width * fx, y = r.top + r.height * fy;
            for (const type of ['dragenter', 'dragover', 'drop']) {
                target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
            }
            src.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
            return dt.types ? Array.from(dt.types) : [];
        };
    });

    /** host の返事を webview へ（本番の window の message — notesFileListChanged はテスト bridge が覚えた handler にも） */
    async function deliver(): Promise<void> {
        for (const r of fromHost.splice(0)) {
            await page.evaluate((x) => {
                const w = window as any;
                w.__testApi.emitHostMessage(x);
                if (x && x.type === 'notesFileListChanged' && typeof w.__notesFileListHandler === 'function') {
                    w.__notesFileListHandler(x.fileList, x.currentFile, x.structure, x.noteFolderName);
                }
            }, r);
        }
    }
    /** host へ 1 通（検索など webview の bridge が no-op のもの）→ 返事を webview へ */
    async function host(msg: any): Promise<void> {
        await H.mh.handleNotesMessage(msg, fm, sender, platform);
        await deliver();
    }
    /** webview が送った message を本物の host に渡し、返事を webview に返す（返事が無くなるまで）。渡したものを返す */
    async function pump(): Promise<any[]> {
        const handled: any[] = [];
        for (let round = 0; round < 10; round++) {
            const msgs: any[] = await page.evaluate(() => {
                const api = (window as any).__testApi;
                const tabOpens: any[] = [];
                for (let i = api.messages.length - 1; i >= 0; i--) {
                    if (api.messages[i] && api.messages[i].type === 'notesOpenFile') { tabOpens.unshift(api.messages.splice(i, 1)[0]); }
                }
                return api.notesMessages.splice(0).concat(tabOpens);
            });
            if (msgs.length === 0) { break; }
            for (const m of msgs) {
                const msg = m.type === 'openFile' ? { type: 'notesOpenFile', filePath: m.filePath } : m;
                handled.push(msg);
                await H.mh.handleNotesMessage(msg, fm, sender, platform);
            }
            await deliver();
        }
        return handled;
    }
    return { note, fm, outPath, mdPath, targetMdPath, canvasPath, folderName, ids, host, pump };
}

type Env = Awaited<ReturnType<typeof boot>>;

/** 検索 BOX に入れて Enter（Results タブ）→ host の検索を回して結果を webview へ（本番の notesSearch と同じ） */
async function search(page: Page, env: Env, query: string): Promise<void> {
    await page.locator('#notesSearchInput').fill(query);
    await page.locator('#notesSearchInput').press('Enter');
    await env.host({ type: 'notesSearch', query, caseSensitive: false, wholeWord: false, useRegex: false, exts: null });
}

/** 中身の当たりのファイル名の見出し（title は数え方の「 (n)」の前まで一致） */
function header(page: Page, title: string): Locator {
    const esc = title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // md の種類のアイコン（SVG）は文字「M」を持つので、見出しの文字は「Mペンギンメモ (2)」になる
    return page.locator('#notesSearchResults .file-panel-search-file-header').filter({ hasText: new RegExp('^M?' + esc + ' \\(\\d+\\)$') });
}

/** 名前の一致（Explore の節）のファイル名の行 */
function exploreRow(page: Page, title: string): Locator {
    return page.locator('#notesSearchResults .file-panel-search-section').first().locator('.file-panel-search-match', { hasText: title });
}

/** 行の dragstart が積むもの（draggable と MIME ごとの中身） */
async function dragData(loc: Locator): Promise<Record<string, any>> {
    return loc.evaluate((el) => {
        const dt = new DataTransfer();
        // effectAllowed は合成の DataTransfer では読めない（Chromium は 'none' のまま）ので見ない
        el.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
        const out: Record<string, any> = { draggable: (el as HTMLElement).draggable };
        for (const t of Array.from(dt.types)) { out[t] = dt.getData(t); }
        el.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
        return out;
    });
}

/** 落とした後に host へ送られた「所有を移す・取り込む・複製する」message（あってはならない） */
const TRANSFER_TYPES = /import|register|attach|linkMd|subpage|moveIn|moveTo|move|duplicate|paste|saveFile|readAndInsert|dropFiles|dropVscode/i;

async function sentMessages(page: Page): Promise<any[]> {
    return page.evaluate(() => {
        const api = (window as any).__testApi;
        return api.notesMessages.concat(api.messages).map((m: any) => ({ type: m.type }));
    });
}

async function clipboardOf(page: Page): Promise<Record<string, string>> {
    return page.evaluate(async () => {
        const out: Record<string, string> = {};
        for (const it of await navigator.clipboard.read()) {
            for (const t of ['text/plain', 'text/html']) { if (it.types.includes(t)) { out[t] = await (await it.getType(t)).text(); } }
        }
        return out;
    });
}

function treeClipMeta(clip: Record<string, string>): any {
    const m = (clip['text/html'] || '').match(/data-fractal-tree-clip="([^"]*)"/);
    return m ? JSON.parse(decodeURIComponent(m[1])) : null;
}

test.describe('search result links', () => {
    test('SRL-AC-1: ファイル名の行（md・.out・canvas・添付、.out の page の md、名前の一致の行）は draggable で fractal:// のリンクだけを積み、検索を描き直しても効く', async ({ page }) => {
        const env = await boot(page);
        await search(page, env, 'ペンギン');
        const f = env.folderName;
        const cases: Array<[Locator, string, string]> = [
            [header(page, 'ペンギン計画'), L.buildOutLink(f, env.ids.out), 'ペンギン計画'],
            [header(page, 'ペンギンメモ'), L.buildMdLink(f, env.ids.md), 'ペンギンメモ'],
            [header(page, 'ペンギンボード'), L.buildCanvasLink(f, env.ids.canvas), 'ペンギンボード'],
            [header(page, 'ペンギン資料.txt'), L.buildFileLink(f, env.ids.file), 'ペンギン資料.txt'],   // D3: 添付 = file の In-App リンク
            // D3: ツリーに無い md（.out の page）= その page の In-App リンク
            [header(page, 'ペンギン計画 / ペンギンのページ'), L.buildPageLink(f, env.ids.out, env.ids.pageId), 'ペンギンのページ'],
            [exploreRow(page, 'ペンギンメモ'), L.buildMdLink(f, env.ids.md), 'ペンギンメモ'],
            [exploreRow(page, 'ペンギン計画'), L.buildOutLink(f, env.ids.out), 'ペンギン計画'],
            [exploreRow(page, 'ペンギンボード'), L.buildCanvasLink(f, env.ids.canvas), 'ペンギンボード'],
            [exploreRow(page, 'ペンギン資料.txt'), L.buildFileLink(f, env.ids.file), 'ペンギン資料.txt'],
        ];
        const check = async () => {
            for (const [loc, url, title] of cases) {
                await expect(loc, title).toHaveCount(1);
                const d = await dragData(loc);
                expect(d.draggable, title).toBe(true);
                expect(JSON.parse(d[LINK_ONLY_MIME]), title).toEqual({ v: 1, links: [{ url, title }] });
                expect(JSON.parse(d[TREE_LINKS_MIME]), title + ': キャンバスはツリーの D&D と同じ MIME を読む').toEqual({ v: 1, urls: [url] });
                expect(d['text/uri-list'], title).toBe(url);
                expect(d['text/plain'], title).toBe('[' + title + '](' + url + ')');
                // ツリーの行の D&D（所有の移し替え）の MIME は積まない
                expect(Object.keys(d).filter((k) => /x-fractal-tree-(md|file)$/.test(k)), title).toEqual([]);
            }
        };
        await check();
        // 当たった行（ヒット箇所）は対象外（スコープ）
        const hit = page.locator('#notesSearchResults .file-panel-search-file-group .file-panel-search-match').first();
        expect(await hit.evaluate((el) => (el as HTMLElement).draggable)).toBe(false);
        // 入力のたびに描き直しても効く（行を作るたびに付ける）
        await search(page, env, 'ペンギン');
        await check();
        expect(await sentMessages(page), 'drag を始めただけで host に何か送った').toEqual([]);
    });

    test('SRL-AC-1: md に落とすと落とした位置に [title](fractal://…) が入り、ファイルは動かない・複製されない', async ({ page }) => {
        const env = await boot(page);
        // 落とす先の md を開く（ツリーの行のクリック → host → md のペイン）
        await page.locator(`#notesFileList [data-item-id="${env.ids.target}"]`).click();
        await env.pump();
        const para = page.locator('.markdown-container .editor p', { hasText: '最初の段落' });
        await expect(para).toBeVisible();
        await search(page, env, 'ペンギン');
        const before = { files: listing(env.note), ledger: fs.readFileSync(path.join(env.note, 'outline.note'), 'utf8') };
        await page.evaluate(() => { const a = (window as any).__testApi; a.notesMessages.length = 0; a.messages.length = 0; });

        // .out の見出しを段落の右端（文字の後ろ）へ・添付の名前の行を同じ段落の左端（文字の前）へ
        const dropOnPara = (fx: number) => (src: Element, a: number) => {
            const p = Array.from(document.querySelectorAll('.markdown-container .editor p')).find((x) => /最初の段落/.test(x.textContent || ''))!;
            const r = p.getBoundingClientRect();
            // 段落は行の幅いっぱいなので、文字のある範囲（Range の矩形）の中で x を決める
            const range = document.createRange();
            range.selectNodeContents(p);
            const tr = range.getBoundingClientRect();
            (window as any).__srlDrag(src, p, (tr.left - r.left + tr.width * a) / r.width, 0.5);
        };
        await header(page, 'ペンギン計画').evaluate(dropOnPara(0.98), 0.98);
        await exploreRow(page, 'ペンギン資料.txt').evaluate(dropOnPara(0.01), 0.01);

        const outUrl = L.buildOutLink(env.folderName, env.ids.out);
        const fileUrl = L.buildFileLink(env.folderName, env.ids.file);
        const links = page.locator('.markdown-container .editor a[href^="fractal://"]');
        await expect(links).toHaveCount(2);
        expect(await links.evaluateAll((as) => as.map((a) => [a.getAttribute('href'), a.textContent, a.closest('p')?.textContent]))).toEqual([
            [fileUrl, 'ペンギン資料.txt', 'ペンギン資料.txt最初の段落ペンギン計画'],
            [outUrl, 'ペンギン計画', 'ペンギン資料.txt最初の段落ペンギン計画'],
        ]);
        // md に書かれるのは In-App リンクを貼ったときと同じ [title](fractal://…)
        const md: string = await page.evaluate(() => {
            const w = window as any;
            const inst = w.EditorInstance.instances.find((i: any) => i.container.closest('.markdown-container'));
            return inst._getMarkdown();
        });
        expect(md).toContain('[ペンギン資料.txt](' + fileUrl + ')最初の段落[ペンギン計画](' + outUrl + ')');
        // host へは md の保存だけ（取り込み・所有の移し替え・複製の message は無い）。ファイル・台帳は変わらない
        const sent = await sentMessages(page);
        expect(sent.filter((m) => TRANSFER_TYPES.test(m.type)), JSON.stringify(sent)).toEqual([]);
        expect(listing(env.note)).toEqual(before.files);
        expect(fs.readFileSync(path.join(env.note, 'outline.note'), 'utf8')).toBe(before.ledger);
    });

    test('SRL-AC-1: アウトライナーのノードの上に落とすとそのノードの文字に、あいだに落とすと新しいノードに In-App リンクが入り（undo 1 回）、ファイルは動かない', async ({ page }) => {
        const env = await boot(page);
        await search(page, env, 'ペンギン');
        const before = { files: listing(env.note), ledger: fs.readFileSync(path.join(env.note, 'outline.note'), 'utf8') };
        await page.evaluate(() => { const a = (window as any).__testApi; a.notesMessages.length = 0; a.messages.length = 0; });
        const nodeEl = (id: string) => `.outliner-tree .outliner-node[data-id="${id}"]`;
        await expect(page.locator(nodeEl('n1'))).toBeVisible();

        // ノードの上（中央の帯）= そのノードの文字の末尾へ（貼り付けと同じく文字の中のリンク）
        await header(page, 'ペンギンメモ').evaluate((src, sel) => {
            (window as any).__srlDrag(src, document.querySelector(sel)!, 0.5, 0.45);
        }, nodeEl('n1'));
        const mdUrl = L.buildMdLink(env.folderName, env.ids.md);
        await expect.poll(async () => (await page.evaluate(() => (window as any).__testApi.getSerializedData()))?.nodes?.n1?.text)
            .toBe('はじめ [ペンギンメモ](' + mdUrl + ')');

        // ノードの下（あいだの帯）= その下に、リンクだけを文字にした新しいノード（添付は file の In-App リンク）
        await header(page, 'ペンギン資料.txt').evaluate((src, sel) => {
            (window as any).__srlDrag(src, document.querySelector(sel)!, 0.5, 0.9);
        }, nodeEl('n3'));
        const fileUrl = L.buildFileLink(env.folderName, env.ids.file);
        await expect.poll(async () => {
            const d = await page.evaluate(() => (window as any).__testApi.getSerializedData());
            return d.rootIds.map((id: string) => d.nodes[id].text);
        }).toEqual(['はじめ [ペンギンメモ](' + mdUrl + ')', 'ペンギンのページ', 'おわり', '[ペンギン資料.txt](' + fileUrl + ')']);
        const added = await page.evaluate(() => { const d = (window as any).__testApi.getSerializedData(); return d.nodes[d.rootIds[3]]; });
        expect([added.isPage, added.pageId, added.filePath, added.images], 'リンクだけ（📎 にも page にもしない）').toEqual([false, null, null, []]);
        // 文字を書いていないノード（n1 — 編集は新しいノードへ移った）はリンクとして描く
        await expect(page.locator(nodeEl('n1') + ' a[href="' + mdUrl + '"]')).toHaveText('ペンギンメモ');

        // ノードの上（上の帯）= その上に新しいノード（canvas）
        await header(page, 'ペンギンボード').evaluate((src, sel) => {
            (window as any).__srlDrag(src, document.querySelector(sel)!, 0.5, 0.1);
        }, nodeEl('n1'));
        const canvasUrl = L.buildCanvasLink(env.folderName, env.ids.canvas);
        await expect.poll(async () => {
            const d = await page.evaluate(() => (window as any).__testApi.getSerializedData());
            return d.rootIds.map((id: string) => d.nodes[id].text)[0];
        }).toBe('[ペンギンボード](' + canvasUrl + ')');

        // 1 回の D&D = undo 1 回（新しいノードが消え、次の undo でノードの文字が戻る）
        await page.locator('.outliner-undo-btn').click();
        await expect.poll(async () => {
            const d = await page.evaluate(() => (window as any).__testApi.getSerializedData());
            return d.rootIds.map((id: string) => d.nodes[id].text);
        }).toEqual(['はじめ [ペンギンメモ](' + mdUrl + ')', 'ペンギンのページ', 'おわり', '[ペンギン資料.txt](' + fileUrl + ')']);
        await page.locator('.outliner-undo-btn').click();
        await expect.poll(async () => {
            const d = await page.evaluate(() => (window as any).__testApi.getSerializedData());
            return d.rootIds.map((id: string) => d.nodes[id].text);
        }).toEqual(['はじめ [ペンギンメモ](' + mdUrl + ')', 'ペンギンのページ', 'おわり']);
        await page.locator('.outliner-undo-btn').click();
        await expect.poll(async () => {
            const d = await page.evaluate(() => (window as any).__testApi.getSerializedData());
            return d.rootIds.map((id: string) => d.nodes[id].text);
        }).toEqual(['はじめ', 'ペンギンのページ', 'おわり']);

        // host には何も送らない（アウトライナーの保存 syncData だけ）。ファイル・台帳は変わらない
        const sent = await sentMessages(page);
        expect(sent.filter((m) => m.type !== 'syncData'), JSON.stringify(sent)).toEqual([]);
        expect(listing(env.note)).toEqual(before.files);
        expect(fs.readFileSync(path.join(env.note, 'outline.note'), 'utf8')).toBe(before.ledger);
    });

    test('SRL-AC-1: キャンバスに落とすとリンクカード（元のタイトル）になり、ファイルは動かない・複製されない', async ({ page }) => {
        const env = await boot(page);
        // 落とす先のキャンバス（ツリーの行のクリック → host → canvas の面）
        await page.locator(`#notesFileList [data-item-id="${env.ids.canvas}"]`).click();
        await env.pump();
        await expect(page.locator('.canvas-container .canvas-root')).toBeVisible();
        await search(page, env, 'ペンギン');
        const filesBefore = listing(env.note);
        const ledgerBefore = fs.readFileSync(path.join(env.note, 'outline.note'), 'utf8');

        await header(page, 'ペンギンメモ').evaluate((src) => {
            (window as any).__srlDrag(src, document.querySelector('.canvas-container .canvas-viewport')!, 0.3, 0.4);
        });
        await exploreRow(page, 'ペンギン資料.txt').evaluate((src) => {
            (window as any).__srlDrag(src, document.querySelector('.canvas-container .canvas-viewport')!, 0.7, 0.4);
        });
        await env.pump();   // リンクの解決（host が元から引く）と保存
        const mdUrl = L.buildMdLink(env.folderName, env.ids.md);
        const fileUrl = L.buildFileLink(env.folderName, env.ids.file);
        const cards = page.locator('.canvas-container .canvas-item').filter({ has: page.locator('.canvas-link-title') });
        await expect(cards).toHaveCount(2);
        await expect(cards.filter({ has: page.locator('.canvas-link-title', { hasText: 'ペンギンメモ' }) })).toHaveCount(1);
        await expect(cards.filter({ has: page.locator('.canvas-link-title', { hasText: 'ペンギン資料.txt' }) })).toHaveCount(1);
        await expect.poll(async () => {
            await env.pump();
            const c = JSON.parse(fs.readFileSync(env.canvasPath, 'utf8'));
            return c.items.filter((it: any) => it.type === 'link').map((it: any) => it.link).sort();
        }).toEqual([fileUrl, mdUrl].sort());
        // 保存された canvas 以外は変わらない（ファイルのカードにして files/ へ写していない・台帳もそのまま）
        expect(listing(env.note)).toEqual(filesBefore);
        expect(fs.readFileSync(path.join(env.note, 'outline.note'), 'utf8')).toBe(ledgerBefore);
        expect(JSON.parse(fs.readFileSync(env.canvasPath, 'utf8')).items.some((it: any) => it.type === 'file')).toBe(false);
    });

    test('SRL-AC-2: 右クリック「リンクをコピー」はツリーの Copy In-App Link と同じ fractal:// の文字（添付は file・.out の page は page のリンク）', async ({ page }) => {
        const env = await boot(page);
        await search(page, env, 'ペンギン');
        const f = env.folderName;
        const copyLinkOf = async (row: Locator): Promise<string> => {
            await page.evaluate(() => navigator.clipboard.writeText('SENTINEL'));
            await row.click({ button: 'right' });
            const item = page.locator('.file-panel-context-menu .file-panel-context-item', { hasText: /^Copy Link$/ });
            await expect(item).toHaveCount(1);
            await item.click();
            await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).not.toBe('SENTINEL');
            return page.evaluate(() => navigator.clipboard.readText());
        };
        const treeCopyInAppLink = async (id: string): Promise<string> => {
            await page.evaluate(() => navigator.clipboard.writeText('SENTINEL'));
            await page.locator('.file-panel-tab[data-tab="notes"]').click();
            await page.locator(`#notesFileList [data-item-id="${id}"]`).click({ button: 'right' });
            await page.locator('.file-panel-context-menu .file-panel-context-item', { hasText: /^Copy In-App Link$/ }).click();
            await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).not.toBe('SENTINEL');
            const v = await page.evaluate(() => navigator.clipboard.readText());
            await page.locator('.file-panel-tab[data-tab="results"]').click();
            return v;
        };
        for (const [title, id] of [['ペンギンメモ', env.ids.md], ['ペンギン計画', env.ids.out], ['ペンギンボード', env.ids.canvas]] as const) {
            const fromSearch = await copyLinkOf(header(page, title));
            expect(fromSearch, title).toMatch(/^\[.+\]\(fractal:\/\/note\/.+\)$/);
            expect(fromSearch, title + ': ツリーの Copy In-App Link と同じ文字').toBe(await treeCopyInAppLink(id));
            expect(await copyLinkOf(exploreRow(page, title)), title + '（名前の一致の行）').toBe(fromSearch);
        }
        expect(await copyLinkOf(header(page, 'ペンギン資料.txt'))).toBe('[ペンギン資料.txt](' + L.buildFileLink(f, env.ids.file) + ')');
        expect(await copyLinkOf(header(page, 'ペンギン計画 / ペンギンのページ')))
            .toBe('[ペンギンのページ](' + L.buildPageLink(f, env.ids.out, env.ids.pageId) + ')');
    });

    test('SRL-AC-2: 右クリック「ファイルをコピー」はツリーの行を選んで Cmd+C したのと同じ clipboard（.out の page の md には出さない）', async ({ page }) => {
        const env = await boot(page);
        await search(page, env, 'ペンギン');
        const copyFileOf = async (row: Locator): Promise<Record<string, string>> => {
            await page.evaluate(() => navigator.clipboard.writeText('SENTINEL'));
            await row.click({ button: 'right' });
            await page.locator('.file-panel-context-menu .file-panel-context-item', { hasText: /^Copy File$/ }).click();
            await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).not.toBe('SENTINEL');
            return clipboardOf(page);
        };
        const treeCmdC = async (id: string): Promise<Record<string, string>> => {
            await page.evaluate(() => navigator.clipboard.writeText('SENTINEL'));
            await page.locator('.file-panel-tab[data-tab="notes"]').click();
            await page.locator(`#notesFileList [data-item-id="${id}"]`).click();
            await page.keyboard.press('ControlOrMeta+c');
            await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).not.toBe('SENTINEL');
            const v = await clipboardOf(page);
            await page.locator('.file-panel-tab[data-tab="results"]').click();
            return v;
        };
        const kinds: Array<[string, string, string]> = [
            ['ペンギンメモ', env.ids.md, 'md'], ['ペンギン計画', env.ids.out, 'out'],
            ['ペンギンボード', env.ids.canvas, 'canvas'], ['ペンギン資料.txt', env.ids.file, 'file'],
        ];
        for (const [title, id, kind] of kinds) {
            const fromSearch = await copyFileOf(header(page, title));
            const meta = treeClipMeta(fromSearch);
            expect(meta, title).not.toBeNull();
            expect(meta.items.map((it: any) => [it.kind, it.id]), title).toEqual([[kind, id]]);
            expect(meta.isCut, title + ': コピー（貼った先で複製）').toBe(false);
            const fromTree = await treeCmdC(id);
            const treeMeta = treeClipMeta(fromTree);
            // copyId（1 回のコピーの印）以外は同じ。text/plain（外のアプリ向けのパス）も同じ
            expect({ ...meta, copyId: '' }, title + ': ツリーの行のコピーと同じ clipboard').toEqual({ ...treeMeta, copyId: '' });
            expect(fromSearch['text/plain'], title).toBe(fromTree['text/plain']);
            const fromExplore = treeClipMeta(await copyFileOf(exploreRow(page, title)));
            expect({ ...fromExplore, copyId: '' }, title + '（名前の一致の行）').toEqual({ ...treeMeta, copyId: '' });
        }
        // ツリーに行が無い md（.out の page）は「リンクをコピー」だけ
        await header(page, 'ペンギン計画 / ペンギンのページ').click({ button: 'right' });
        await expect(page.locator('.file-panel-context-menu .file-panel-context-item')).toHaveText(['Copy Link']);
    });
});
