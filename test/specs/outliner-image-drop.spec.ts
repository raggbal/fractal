/**
 * spec 20261207-0013-outliner-image-drop — アウトライナーに画像を D&D したときの付き方（webview と host の往復）
 *
 * OID-AC-1: 画像をノードの上（中央）に落とすと、そのノードの images に付き（子ノードは増えない）、undo 1 回で戻る。
 *           page・📎 のノードでも付く。画像と画像以外が混ざったら、画像はそのノード・ほかは今までどおり子ノード（D1 / D3）
 * OID-AC-2: 画像をノードの上下（あいだ）に落とすと、兄弟のノードが 1 枚ごとにでき、「📎 ファイル名」（filePath = files/…）で付く（D2 / D3）
 *
 * 本物の DataTransfer（Finder = File を積む / エクスプローラー = uri-list）を node の行の帯に dragover → drop し、webview が
 * host へ送った message をそのまま host の正典（drop-import の createDropImportHandler + processDrop*）に通して、
 * 返った dropFilesResult を webview に戻す（本番と同じ往復）。保存先（images/・files/）は一時フォルダの中身で見る。
 * Notes のアウトライナー（standalone-notes）でも同じ。余白（root の末尾）と mindmap は今までどおり（新しいノード）。
 * bridge（notes-host-bridge.js / outliner-host-bridge.js）と provider の配線は test/unit/outliner-image-drop-host.spec.ts。
 */
import { test, expect, Page } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as url from 'url';

// host 側（src から直接。out/ は compile しないと古い）。読み込みの失敗をその test だけに閉じるため使う所で require する
// eslint-disable-next-line @typescript-eslint/no-var-requires
const dropImport = () => require('../../src/shared/drop-import');

/** 1x1 の PNG と JPEG の頭（中身が元のまま写ったかを見る） */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const JPG = Buffer.from('ffd8ffe000104a46494600010100000100010000ffd9', 'hex');
const PDF = Buffer.from('%PDF-1.4 oid');

type Spec = { name: string; b64: string; type: string };
const png = (name: string): Spec => ({ name, b64: PNG.toString('base64'), type: 'image/png' });
const jpg = (name: string): Spec => ({ name, b64: JPG.toString('base64'), type: 'image/jpeg' });

/** page に置く道具: Finder / エクスプローラーから落とした形の DataTransfer と、行の帯への dragover → drop */
const PAGE_HELPERS = `
(function () {
    function bytesOf(b64) {
        var bin = atob(b64); var u = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i++) { u[i] = bin.charCodeAt(i); }
        return u;
    }
    window.__oid = {
        finder: function (specs) {
            var dt = new DataTransfer();
            specs.forEach(function (s) { dt.items.add(new File([bytesOf(s.b64)], s.name, { type: s.type })); });
            return dt;
        },
        explorer: function (uris) {
            var dt = new DataTransfer();
            dt.setData('application/vnd.code.uri-list', uris.join('\\r\\n'));
            return dt;
        },
        // ratio = 行の高さのどこに落とすか（0.1 = 上の帯 / 0.45 = 中央 / 0.9 = 下の帯）
        drop: function (target, dt, ratio) {
            var r = target.getBoundingClientRect();
            var x = r.left + r.width / 2, y = r.top + r.height * ratio;
            ['dragover', 'drop'].forEach(function (type) {
                var ev = new DragEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
                Object.defineProperty(ev, 'dataTransfer', { value: dt, configurable: true });
                target.dispatchEvent(ev);
            });
        }
    };
})();
`;

function n(id: string, text: string, extra: any = {}) {
    return Object.assign({
        id, parentId: null, children: [], text, collapsed: false, subtext: '',
        images: [], isPage: false, pageId: null, checked: null, filePath: null, tags: [],
    }, extra);
}
/** a（子 a1 が開いている）/ b = page のノード / c = 📎 のノード */
const TREE = {
    version: 1, rootIds: ['a', 'b', 'c'],
    nodes: {
        a: n('a', 'alpha', { children: ['a1'] }),
        a1: n('a1', 'alpha-1', { parentId: 'a' }),
        b: n('b', 'bravo', { isPage: true, pageId: 'pg-b' }),
        c: n('c', 'charlie.pdf', { filePath: 'files/charlie.pdf' }),
    },
};

/** 一時フォルダ（test ごとに消す。realpath = macOS の /var → /private/var で比較がずれないように） */
const tmpDirs: string[] = [];
function tmp(prefix: string): string {
    const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
    tmpDirs.push(d);
    return d;
}
test.afterEach(() => {
    for (const d of tmpDirs.splice(0)) { fs.rmSync(d, { recursive: true, force: true }); }
});

/** 一時フォルダの note（.out の隣に images/・files/・pages/） */
function makeNote() {
    const root = tmp('oid-note-');
    return {
        root,
        ctx: { fileDir: path.join(root, 'files'), pageDir: path.join(root, 'pages'), imageDir: path.join(root, 'images'), outDir: root },
        list: (sub: string): string[] => (fs.existsSync(path.join(root, sub)) ? fs.readdirSync(path.join(root, sub)).sort() : []),
        read: (rel: string): Buffer => fs.readFileSync(path.join(root, rel)),
    };
}
/** 落とす元のファイル（場所の分かるファイル。デスクトップ版の Finder の D&D）→ 名前から絶対パス */
function appFiles(files: Record<string, Buffer>): Record<string, string> {
    const dir = tmp('oid-src-');
    const paths: Record<string, string> = {};
    for (const [name, buf] of Object.entries(files)) {
        fs.writeFileSync(path.join(dir, name), buf);
        paths[name] = path.join(dir, name);
    }
    return paths;
}
/** エクスプローラーから落とす元のファイル → 名前から file:// URI（uri-list の 1 行） */
function makeSources(files: Record<string, Buffer>): Record<string, string> {
    return Object.fromEntries(Object.entries(appFiles(files)).map(([name, p]) => [name, url.pathToFileURL(p).href]));
}

type Harness = 'outliner' | 'notes';

async function boot(page: Page, harness: Harness, tree: any = TREE): Promise<void> {
    if (harness === 'outliner') {
        await page.goto('/standalone-outliner.html');
        await page.waitForFunction(() => (window as any).__testApi?.ready, undefined, { timeout: 8000 });
    } else {
        await page.goto('/standalone-notes.html');
        await page.waitForFunction(() => (window as any).__testApi?.ready, undefined, { timeout: 8000 });
        await page.evaluate(() => {
            (window as any).__testApi.initNotesPanel(
                [{ filePath: '/n/plan.out', title: 'Plan', id: 'outPlan' }], '/n/plan.out',
                { version: 1, rootIds: ['outPlan'], items: { outPlan: { type: 'file', id: 'outPlan', title: 'Plan', ext: 'out' } } });
        });
    }
    await page.evaluate((t) => { (window as any).__testApi.initOutliner(t); }, tree);
    if (tree.viewMode === 'mindmap') {
        await page.evaluate(() => (window as any).Outliner.setViewMode('mindmap'));
        await page.waitForSelector('.mindmap-node[data-node-id="a"] .mindmap-node-box', { timeout: 5000 });
    } else {
        await page.waitForSelector('.outliner-node[data-id="b"]', { timeout: 5000 });
    }
    await page.evaluate(PAGE_HELPERS);
    await page.evaluate(() => {
        const w = window as any;
        if (!w.outlinerHostBridge.dropFilesImport) {
            // Notes の harness の bridge には無い（本番の notes-host-bridge.js と同じ形で記録する。本物の bridge は unit 側で見る）
            w.outlinerHostBridge.dropFilesImport = (imports: any, targetNodeId: any, position: any, imageDrop: any) => {
                w.__testApi.messages.push({ type: 'dropFilesImport', imports, targetNodeId, position, imageDrop });
            };
            w.outlinerHostBridge.dropVscodeUrisImport = (uris: any, targetNodeId: any, position: any, imageDrop: any) => {
                w.__testApi.messages.push({ type: 'dropVscodeUrisImport', uris, targetNodeId, position, imageDrop });
            };
        }
        w.__testApi.messages.length = 0;
    });
}

/** node の行（selector）の帯に落とし、webview が host へ送った drop の message（1 本）を返す */
async function dropAndCapture(page: Page, selector: string, dt: { finder?: Spec[]; explorer?: string[] }, ratio: number): Promise<any> {
    await page.evaluate(({ selector, dt, ratio }) => {
        const w = window as any;
        w.__testApi.messages.length = 0;
        const el = document.querySelector(selector) as HTMLElement;
        w.__oid.drop(el, dt.finder ? w.__oid.finder(dt.finder) : w.__oid.explorer(dt.explorer), ratio);
    }, { selector, dt, ratio });
    // Finder の中身は FileReader で読んでから送る（非同期）。2 本目が来ないことも見るため少し待つ
    await page.waitForFunction(() => (window as any).__testApi.messages.some((m: any) => /^drop(FilesImport|VscodeUrisImport)$/.test(m.type)));
    await page.waitForTimeout(300);
    const msgs = await page.evaluate(() => JSON.parse(JSON.stringify((window as any).__testApi.messages)));
    const drops = msgs.filter((m: any) => /^drop(FilesImport|VscodeUrisImport)$/.test(m.type));
    expect(drops.length, '1 回の drop で host への message は 1 本').toBe(1);
    return drops[0];
}

/** webview の message を host の正典に通し、返った dropFilesResult を webview に戻す（本番の provider と同じ組み立て） */
async function roundTrip(page: Page, harness: Harness, msg: any, ctx: any): Promise<any> {
    const di = dropImport();
    const posted: any[] = [];
    const deps = { resolveDirs: () => ctx, postMessage: (m: any) => posted.push(m) };
    if (msg.type === 'dropFilesImport') {
        await di.createDropImportHandler(di.processDropFilesImport, deps)(msg.imports, msg.targetNodeId, msg.position, msg.imageDrop);
    } else {
        await di.createDropImportHandler(di.processDropVscodeUrisImport, deps)(msg.uris, msg.targetNodeId, msg.position, msg.imageDrop);
    }
    expect(posted.map((m) => m.type)).toEqual(['dropFilesResult']);
    const reply = JSON.parse(JSON.stringify(posted[0]));
    await page.evaluate(({ reply, harness }) => {
        const w = window as any;
        // Notes の harness は init ごとに handler を積む（本番の webview は 1 回）→ いまの outliner の 1 本にだけ渡す
        const hs = harness === 'notes' ? (w.__hostMessageHandlers || []) : [];
        if (hs.length > 0) { hs[hs.length - 1](reply); } else { w.__hostMessageHandler(reply); }
    }, { reply, harness });
    return reply;
}

/** model の今の形（比べる欄だけ） */
async function snapshot(page: Page): Promise<any> {
    return page.evaluate(() => {
        const m = (window as any).Outliner.getModel();
        const nodes: any = {};
        for (const id of Object.keys(m.nodes)) {
            const x = m.nodes[id];
            nodes[id] = { parentId: x.parentId, children: x.children.slice(), text: x.text, images: (x.images || []).slice(),
                isPage: !!x.isPage, pageId: x.pageId || null, filePath: x.filePath || null };
        }
        return { rootIds: m.rootIds.slice(), nodes };
    });
}
async function undoOnce(page: Page): Promise<void> {
    await page.locator('.outliner-undo-btn').first().click();
}

test.describe('OID-AC-1 画像をノードの上に落とすと、そのノードの images に付く（子ノードは作らない）', () => {
    for (const harness of ['outliner', 'notes'] as Harness[]) {
        test(`OID-AC-1 ${harness}: two Finder images dropped on the middle of a page node join its images; no node is added; one undo restores it`, async ({ page }) => {
            await boot(page, harness);
            const note = makeNote();
            const before = await snapshot(page);
            const nodeRows = await page.locator('.outliner-node').count();

            const msg = await dropAndCapture(page, '.outliner-node[data-id="b"]', { finder: [png('photo.png'), jpg('shot.jpg')] }, 0.45);
            expect([msg.type, msg.targetNodeId, msg.position, msg.imageDrop]).toEqual(['dropFilesImport', 'b', 'child', 'attach']);
            const reply = await roundTrip(page, harness, msg, note.ctx);
            expect(reply.imageDrop).toBe('attach');

            // host: 画像は images/（縮小画像の置き場）。files/ には何も入らない
            const imgs = note.list('images');
            expect(imgs.length).toBe(2);
            expect(note.list('files')).toEqual([]);
            const after = await snapshot(page);
            const paths = after.nodes.b.images;
            expect(paths.length).toBe(2);
            expect(paths.every((p: string) => /^images\/image_[^/]+\.(png|jpg)$/.test(p))).toBe(true);
            expect(paths.map((p: string) => note.read(p).toString('hex')).sort()).toEqual([PNG.toString('hex'), JPG.toString('hex')].sort());
            // page のノードのまま・子ノードは増えない・ほかのノードもそのまま
            expect({ ...after.nodes.b, images: [] }).toEqual(before.nodes.b);
            expect(after.rootIds).toEqual(before.rootIds);
            expect(Object.keys(after.nodes).sort()).toEqual(Object.keys(before.nodes).sort());
            await expect(page.locator('.outliner-node')).toHaveCount(nodeRows);
            await expect(page.locator('.outliner-images[data-node-id="b"] .outliner-image-thumb')).toHaveCount(2);

            await undoOnce(page);
            expect(await snapshot(page), 'undo 1 回で落とす前に戻る').toEqual(before);
            await expect(page.locator('.outliner-images[data-node-id="b"] .outliner-image-thumb')).toHaveCount(0);
        });
    }

    test('OID-AC-1 Explorer: an image and a pdf dropped on the middle of a 📎 node — the image joins the node, the pdf becomes a child as before', async ({ page }) => {
        await boot(page, 'outliner');
        const note = makeNote();
        const src = makeSources({ 'pic.png': PNG, 'memo.pdf': PDF });
        const before = await snapshot(page);

        const msg = await dropAndCapture(page, '.outliner-node[data-id="c"]', { explorer: [src['pic.png'], src['memo.pdf']] }, 0.45);
        expect([msg.type, msg.targetNodeId, msg.position, msg.imageDrop]).toEqual(['dropVscodeUrisImport', 'c', 'child', 'attach']);
        await roundTrip(page, 'outliner', msg, note.ctx);

        const after = await snapshot(page);
        // 画像は 📎 のノードの images に（filePath はそのまま）
        expect(after.nodes.c.images.length).toBe(1);
        expect(note.read(after.nodes.c.images[0]).equals(PNG)).toBe(true);
        expect(after.nodes.c.filePath).toBe('files/charlie.pdf');
        // 画像以外は今までどおり子ノード（先頭の子・📎）
        expect(after.nodes.c.children.length).toBe(1);
        const child = after.nodes[after.nodes.c.children[0]];
        expect([child.text, child.filePath, child.images]).toEqual(['memo.pdf', 'files/memo.pdf', []]);
        expect(note.list('files')).toEqual(['memo.pdf']);
        expect(after.rootIds).toEqual(before.rootIds);

        await undoOnce(page);
        expect(await snapshot(page), 'undo 1 回で画像も子ノードも戻る').toEqual(before);
    });

    test('OID-AC-1 desktop app: a Finder image whose path is known goes by path (dropVscodeUrisImport) and still joins the node it was dropped on', async ({ page }) => {
        await boot(page, 'outliner');
        const note = makeNote();
        const photo = appFiles({ 'photo.png': PNG });
        await page.evaluate((map) => {
            // panel の preload（getPathForFile）の stub: 場所のある File はその絶対パス
            (window as any).fractalElectron = { getPathForFile: (f: File) => (f && map[f.name]) || '' };
        }, photo);
        const before = await snapshot(page);

        const msg = await dropAndCapture(page, '.outliner-node[data-id="b"]', { finder: [png('photo.png')] }, 0.45);
        expect([msg.type, msg.targetNodeId, msg.position, msg.imageDrop]).toEqual(['dropVscodeUrisImport', 'b', 'child', 'attach']);
        expect(msg.uris.map((u: string) => dropImport().droppedUriToFsPath(u))).toEqual([photo['photo.png']]);
        await roundTrip(page, 'outliner', msg, note.ctx);

        const after = await snapshot(page);
        expect(after.nodes.b.images.length).toBe(1);
        expect(note.read(after.nodes.b.images[0]).equals(PNG)).toBe(true);
        expect(Object.keys(after.nodes).sort()).toEqual(Object.keys(before.nodes).sort());
        expect(note.list('files')).toEqual([]);
    });

    test('OID-AC-1 unchanged: an image dropped on the empty area (root end) or in mindmap mode still becomes a new node', async ({ page }) => {
        // 余白 = root の末尾: imageDrop を送らない → 今までどおり新しいノードの縮小画像
        await boot(page, 'outliner');
        const note = makeNote();
        const msg = await dropAndCapture(page, '.outliner-tree', { finder: [png('photo.png')] }, 0.98);
        expect([msg.targetNodeId, msg.position, msg.imageDrop ?? null]).toEqual([null, 'root-end', null]);
        await roundTrip(page, 'outliner', msg, note.ctx);
        const after = await snapshot(page);
        expect(after.rootIds.length).toBe(4);
        const added = after.nodes[after.rootIds[3]];
        expect([added.text, added.filePath, added.images.length]).toEqual(['', null, 1]);
        expect(note.list('files')).toEqual([]);

        // mindmap: node の上でも imageDrop を送らない（今までどおり）
        await boot(page, 'outliner', { version: 1, viewMode: 'mindmap', rootIds: ['r'], nodes: { r: n('r', 'Root', { children: ['a'] }), a: n('a', 'AAA', { parentId: 'r' }) } });
        const mm = await dropAndCapture(page, '.mindmap-node[data-node-id="a"] .mindmap-node-box', { finder: [png('photo.png')] }, 0.5);
        expect(mm.targetNodeId).toBe('a');
        expect(mm.imageDrop ?? null).toBeNull();
    });
});

test.describe('OID-AC-2 画像をノードの上下に落とすと、兄弟の 📎 ノードが 1 枚ごとにできる', () => {
    for (const harness of ['outliner', 'notes'] as Harness[]) {
        test(`OID-AC-2 ${harness}: two Finder images dropped on the top edge become two 📎 sibling nodes before it (files/, file name as text); one undo`, async ({ page }) => {
            await boot(page, harness);
            const note = makeNote();
            const before = await snapshot(page);

            const msg = await dropAndCapture(page, '.outliner-node[data-id="b"]', { finder: [png('photo.png'), jpg('shot.jpg')] }, 0.1);
            expect([msg.type, msg.targetNodeId, msg.position, msg.imageDrop]).toEqual(['dropFilesImport', 'b', 'before', 'file']);
            await roundTrip(page, harness, msg, note.ctx);

            // host: 実体は files/（📎 の添付と同じ・元の名前）。images/ には入らない
            expect(note.list('files')).toEqual(['photo.png', 'shot.jpg']);
            expect(note.list('images')).toEqual([]);
            expect(note.read('files/photo.png').equals(PNG)).toBe(true);
            expect(note.read('files/shot.jpg').equals(JPG)).toBe(true);

            const after = await snapshot(page);
            expect(after.rootIds.length).toBe(5);
            expect(after.rootIds[0]).toBe('a');
            expect(after.rootIds.slice(3)).toEqual(['b', 'c']);
            const added = after.rootIds.slice(1, 3).map((id: string) => after.nodes[id]);
            expect(added.map((x: any) => [x.parentId, x.text, x.filePath, x.images, x.isPage])).toEqual([
                [null, 'photo.png', 'files/photo.png', [], false],
                [null, 'shot.jpg', 'files/shot.jpg', [], false],
            ]);
            // b には付かない
            expect(after.nodes.b).toEqual(before.nodes.b);
            // 「📎 ファイル名」の形で出る（📎 のアイコン + ファイル名）
            for (const id of after.rootIds.slice(1, 3)) {
                await expect(page.locator(`.outliner-node[data-id="${id}"] .outliner-file-icon`)).toHaveCount(1);
                await expect(page.locator(`.outliner-images[data-node-id="${id}"] .outliner-image-thumb`)).toHaveCount(0);
            }
            await expect(page.locator(`.outliner-node[data-id="${after.rootIds[1]}"] .outliner-text`)).toHaveText('photo.png');

            await undoOnce(page);
            expect(await snapshot(page), 'undo 1 回で 2 枚とも戻る').toEqual(before);
        });
    }

    test('OID-AC-2 Explorer: an image dropped on the bottom edge becomes a 📎 sibling after it; a same-named file already in files/ keeps its bytes', async ({ page }) => {
        await boot(page, 'outliner');
        const note = makeNote();
        fs.mkdirSync(note.ctx.fileDir, { recursive: true });
        fs.writeFileSync(path.join(note.ctx.fileDir, 'pic.png'), 'EXISTING');
        const src = makeSources({ 'pic.png': PNG });

        const msg = await dropAndCapture(page, '.outliner-node[data-id="c"]', { explorer: [src['pic.png']] }, 0.9);
        expect([msg.type, msg.targetNodeId, msg.position, msg.imageDrop]).toEqual(['dropVscodeUrisImport', 'c', 'after', 'file']);
        await roundTrip(page, 'outliner', msg, note.ctx);

        expect(note.list('files')).toEqual(['pic-1.png', 'pic.png']);
        expect(note.read('files/pic.png').toString()).toBe('EXISTING');
        expect(note.read('files/pic-1.png').equals(PNG)).toBe(true);
        expect(note.list('images')).toEqual([]);
        const after = await snapshot(page);
        expect(after.rootIds.slice(0, 3)).toEqual(['a', 'b', 'c']);
        const added = after.nodes[after.rootIds[3]];
        expect([added.parentId, added.text, added.filePath, added.images]).toEqual([null, 'pic.png', 'files/pic-1.png', []]);
        expect(after.nodes.c.images).toEqual([]);
    });

    test('OID-AC-2 desktop app: a Finder image whose path is known dropped on the bottom edge becomes a 📎 sibling after it (files/)', async ({ page }) => {
        await boot(page, 'outliner');
        const note = makeNote();
        const photo = appFiles({ 'photo.png': PNG });
        await page.evaluate((map) => {
            (window as any).fractalElectron = { getPathForFile: (f: File) => (f && map[f.name]) || '' };
        }, photo);

        const msg = await dropAndCapture(page, '.outliner-node[data-id="c"]', { finder: [png('photo.png')] }, 0.9);
        expect([msg.type, msg.targetNodeId, msg.position, msg.imageDrop]).toEqual(['dropVscodeUrisImport', 'c', 'after', 'file']);
        await roundTrip(page, 'outliner', msg, note.ctx);

        expect(note.list('files')).toEqual(['photo.png']);
        expect(note.read('files/photo.png').equals(PNG)).toBe(true);
        expect(note.list('images')).toEqual([]);
        const after = await snapshot(page);
        expect(after.rootIds.slice(0, 3)).toEqual(['a', 'b', 'c']);
        const added = after.nodes[after.rootIds[3]];
        expect([added.parentId, added.text, added.filePath, added.images]).toEqual([null, 'photo.png', 'files/photo.png', []]);
    });

    test('OID-AC-2 the gap under a node whose children are open puts the 📎 node at the first child position, not on the node', async ({ page }) => {
        await boot(page, 'outliner');
        const note = makeNote();
        // a の下の帯 = a と a1 のあいだ（after の射影で「a の先頭の子の位置」= position 'child' になる）
        const msg = await dropAndCapture(page, '.outliner-node[data-id="a"]', { finder: [png('photo.png')] }, 0.9);
        expect([msg.targetNodeId, msg.position, msg.imageDrop]).toEqual(['a', 'child', 'file']);
        await roundTrip(page, 'outliner', msg, note.ctx);

        const after = await snapshot(page);
        expect(after.nodes.a.images, 'あいだに落とした画像はノードに付けない').toEqual([]);
        expect(after.nodes.a.children.length).toBe(2);
        expect(after.nodes.a.children[1]).toBe('a1');
        const added = after.nodes[after.nodes.a.children[0]];
        expect([added.text, added.filePath, added.images]).toEqual(['photo.png', 'files/photo.png', []]);
        expect(note.list('files')).toEqual(['photo.png']);
    });
});
