/**
 * canvas-link-candidates.spec.ts —「リンクを置く」のポップアップの候補（spec 20261207-0011-canvas-round2 D5 / R2-AC-4 の host 側）
 *
 * 正典 listCanvasLinkCandidates（src/shared/notes-canvas-host.ts）: その note のツリーの順に md・.out・canvas・添付 + .out の page
 * （node の文字・.out の title を context）+ md のサブページ（md の In-App リンク・親の md を context）。開いている canvas 自身・
 * フォルダへの参照・知らない種類は出さない。Notes（notesCanvasLinkCandidates）と VS Code 単体の custom editor
 * （requestCanvasLinkCandidates — この canvas が直下にある登録済みの note から）が同じ関数を呼ぶ。
 * サブページのリンクカードが「見つかりません」にならない（resolveCanvasLinks がツリーに無い md も引く）ことも見る。
 */
import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { listCanvasLinkCandidates, resolveCanvasLinks, CANVAS_MAX_LINK_CANDIDATES } from '../../src/shared/notes-canvas-host';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const L = require('../../src/shared/inapp-link-utils.js');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const CM = require('../../src/shared/canvas-model.js');

const dirs: string[] = [];
function tmp(prefix: string): string {
    const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
    dirs.push(d);
    return d;
}
test.afterAll(() => { for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* noop */ } } });

const canvasText = (id: string, title: string) => CM.serializeCanvas(CM.parseCanvas(JSON.stringify({ version: 1, id, title, items: [], edges: [] })).canvas);

/** ツリーの順・入れ子のフォルダ・page のある .out・サブページの鎖（循環・note の外・無いファイルを含む）のある md の note */
function makeNote(): { note: string; folder: string; self: string } {
    const parent = tmp('canvas-cand-');
    const note = path.join(parent, 'my notes');
    fs.mkdirSync(note);
    const folder = path.basename(note);
    fs.writeFileSync(path.join(note, 'outline.note'), JSON.stringify({
        version: 1,
        rootIds: ['out1', 'fold', 'md1', 'cv1', 'self', 'att1', 'lnk', 'unk'],
        items: {
            out1: { type: 'file', id: 'out1', title: '台帳の計画' },   // ext 省略 = .out
            fold: { type: 'folder', id: 'fold', title: 'F', childIds: ['md2', 'out2'], collapsed: false },
            md2: { type: 'file', id: 'md2', title: 'メモ2', ext: 'md' },
            out2: { type: 'file', id: 'out2', title: '空の out', ext: 'out' },
            md1: { type: 'file', id: 'md1', title: 'メモ', ext: 'md' },
            cv1: { type: 'file', id: 'cv1', title: 'ボード', ext: 'canvas' },
            self: { type: 'file', id: 'self', title: '開いている canvas', ext: 'canvas' },
            att1: { type: 'file', id: 'att1', title: '資料.pdf', ext: 'file', filename: '資料.pdf' },
            lnk: { type: 'file', id: 'lnk', title: '外のフォルダ', ext: 'folder', folderPath: parent },
            unk: { type: 'file', id: 'unk', title: '未来の種類', ext: 'hologram' },
            orphan: { type: 'file', id: 'orphan', title: 'どこにも並んでいない', ext: 'md' },
        },
    }));
    fs.writeFileSync(path.join(note, 'out1.out'), JSON.stringify({
        version: 1, title: '計画', rootIds: ['n1', 'n2'],
        nodes: {
            n1: { id: 'n1', text: '<b>第一章</b> & 序', children: ['n3'], isPage: true, pageId: 'p1' },
            n2: { id: 'n2', text: 'ふつうの node', children: [], isPage: false, pageId: null },
            n3: { id: 'n3', text: '', children: [], isPage: true, pageId: 'p3' },
            n4: { id: 'n4', text: 'はぐれの page', children: [], isPage: true, pageId: 'p4' },   // 木から外れた node
        },
    }));
    fs.writeFileSync(path.join(note, 'p1.md'), '# 第一章のページ\n');
    fs.writeFileSync(path.join(note, 'p3.md'), '# 第三節\n本文\n');
    fs.writeFileSync(path.join(note, 'out2.out'), JSON.stringify({ version: 1, title: '', rootIds: [], nodes: {} }));
    fs.writeFileSync(path.join(note, 'md1.md'), [
        '# メモ', '',
        '[[サブ]](sub1.md)',
        '[[外へ]](../outside.md)',
        '[[無い]](nothere.md)',
        '[[ツリーの md]](md2.md)',
        '[ふつうのリンク](plain.md)',
        '',
    ].join('\n'));
    fs.writeFileSync(path.join(note, 'sub1.md'), '# サブ一\n\n[[孫]](sub%20two.md)\n[[戻る]](md1.md)\n');
    fs.writeFileSync(path.join(note, 'sub two.md'), '見出しの無い本文\n\n[[ひ孫]](deep/three.md)\n[[循環]](sub1.md)\n');
    fs.mkdirSync(path.join(note, 'deep'));
    fs.writeFileSync(path.join(note, 'deep', 'three.md'), '# 三\n');
    fs.writeFileSync(path.join(note, 'md2.md'), '# メモ2\n');
    fs.writeFileSync(path.join(note, 'plain.md'), '# プレーン\n');
    fs.writeFileSync(path.join(parent, 'outside.md'), '# note の外\n');
    fs.writeFileSync(path.join(note, 'cv1.canvas'), canvasText('cv1', 'ボード'));
    fs.writeFileSync(path.join(note, 'self.canvas'), canvasText('self', '開いている canvas'));
    fs.mkdirSync(path.join(note, 'files'));
    fs.writeFileSync(path.join(note, 'files', '資料.pdf'), '%PDF-1.4\n');
    return { note, folder, self: path.join(note, 'self.canvas') };
}

test.describe('「リンクを置く」の候補（round2 D5）', () => {
    test('R2-AC-4: ツリーの順に md・.out・canvas・添付と、.out の page・md のサブページ（sub:true・context = 親の名前）を返す。開いている canvas・フォルダへの参照・知らない種類・note の外は出さない', () => {
        const { note, folder, self } = makeNote();
        const got = listCanvasLinkCandidates(note, { excludePath: self });
        expect(got).toEqual([
            { url: L.buildOutLink(folder, 'out1'), title: '計画', kind: 'out', sub: false, context: '' },
            { url: L.buildPageLink(folder, 'out1', 'p1'), title: '第一章 & 序', kind: 'page', sub: true, context: '計画' },
            { url: L.buildPageLink(folder, 'out1', 'p3'), title: '第三節', kind: 'page', sub: true, context: '計画' },
            { url: L.buildPageLink(folder, 'out1', 'p4'), title: 'はぐれの page', kind: 'page', sub: true, context: '計画' },
            { url: L.buildMdLink(folder, 'md2'), title: 'メモ2', kind: 'md', sub: false, context: '' },
            { url: L.buildOutLink(folder, 'out2'), title: '空の out', kind: 'out', sub: false, context: '' },
            { url: L.buildMdLink(folder, 'md1'), title: 'メモ', kind: 'md', sub: false, context: '' },
            { url: L.buildMdLink(folder, 'sub1'), title: 'サブ一', kind: 'subpage', sub: true, context: 'メモ' },
            { url: L.buildMdLink(folder, 'sub two'), title: 'sub two', kind: 'subpage', sub: true, context: 'サブ一' },
            { url: L.buildMdLink(folder, 'deep/three'), title: '三', kind: 'subpage', sub: true, context: 'sub two' },
            { url: L.buildCanvasLink(folder, 'cv1'), title: 'ボード', kind: 'canvas', sub: false, context: '' },
            { url: L.buildFileLink(folder, 'att1'), title: '資料.pdf', kind: 'file', sub: false, context: '' },
        ]);
        // 開いている canvas を渡さなければ出す（ツリーの順のまま）
        const all = listCanvasLinkCandidates(note);
        expect(all.map((c) => c.url)).toContain(L.buildCanvasLink(folder, 'self'));
        // 渡した台帳（Notes の今の構造）を使う — 並べたものだけ
        const only = listCanvasLinkCandidates(note, { structure: { version: 1, rootIds: ['cv1'], items: { cv1: { type: 'file', id: 'cv1', title: '台帳だけの名前', ext: 'canvas' } } } });
        expect(only).toEqual([{ url: L.buildCanvasLink(folder, 'cv1'), title: '台帳だけの名前', kind: 'canvas', sub: false, context: '' }]);
        // outline.note が無い・壊れている note は空（落ちない）
        const empty = tmp('canvas-cand-empty-');
        expect(listCanvasLinkCandidates(empty)).toEqual([]);
        fs.writeFileSync(path.join(empty, 'outline.note'), '{ broken');
        expect(listCanvasLinkCandidates(empty)).toEqual([]);
    });

    test('R2-AC-4: md のサブページの In-App リンクはリンクカードで引ける（ツリーに無い md も note の中なら「見つかりません」にしない・note の外へは出ない）', () => {
        const { note, folder } = makeNote();
        const [sub, deep, outside] = resolveCanvasLinks([note], [
            L.buildMdLink(folder, 'sub two'), L.buildMdLink(folder, 'deep/three'), L.buildMdLink(folder, '../outside'),
        ]);
        expect(sub).toMatchObject({ kind: 'md', missing: false, title: 'sub two', excerpt: expect.stringContaining('見出しの無い本文') });
        expect(deep).toMatchObject({ kind: 'md', missing: false, title: '三' });
        // `..` は note の中の同じ名前（basename）に縮める — note の外の md は引かない
        expect(outside).toMatchObject({ kind: 'md', missing: true });
        // ツリーの md は今までどおり台帳の名前
        expect(resolveCanvasLinks([note], [L.buildMdLink(folder, 'md1')])[0]).toMatchObject({ missing: false, title: 'メモ' });
    });

    test('R2-AC-4: 候補は CANVAS_MAX_LINK_CANDIDATES 件まで（数千件の note でも止めない）', () => {
        const note = tmp('canvas-cand-many-');
        const items: Record<string, unknown> = {};
        const rootIds: string[] = [];
        for (let i = 0; i < CANVAS_MAX_LINK_CANDIDATES + 500; i++) {
            const id = `m${i}`;
            items[id] = { type: 'file', id, title: `メモ ${i}`, ext: 'md' };
            rootIds.push(id);
        }
        fs.writeFileSync(path.join(note, 'outline.note'), JSON.stringify({ version: 1, rootIds, items }));
        const t0 = Date.now();
        const got = listCanvasLinkCandidates(note);
        expect(got).toHaveLength(CANVAS_MAX_LINK_CANDIDATES);
        expect(got[0].title).toBe('メモ 0');
        expect(Date.now() - t0).toBeLessThan(5000);
    });
});

// ── Notes の host（notesCanvasLinkCandidates）と VS Code 単体の custom editor（requestCanvasLinkCandidates）──

function loadNotesHost(): any {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Module = require('module'); const o = Module._load;
    Module._load = function (r: string) {
        if (r === 'vscode') { return { workspace: { getConfiguration: () => ({ get: () => undefined }), fs: {} }, Uri: { file: (p: string) => ({ fsPath: p }), joinPath: () => ({}) }, commands: { executeCommand: () => {} }, window: { showErrorMessage: () => {}, showInformationMessage: () => {}, showWarningMessage: async () => undefined }, env: {}, ViewColumn: {}, EventEmitter: class {} }; }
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

function loadCanvasProvider(posted: any[], receiveRef: { fn: null | ((m: any) => Promise<void> | void) }): any {
    const uriOf = (p: string) => ({ fsPath: p, scheme: 'file', toString: () => 'file://' + p });
    const vscodeNs: any = {
        Uri: { file: (p: string) => uriOf(p), joinPath: (base: any, ...parts: string[]) => uriOf(path.join(base.fsPath, ...parts)), parse: (s: string) => ({ toString: () => s }) },
        Range: class { constructor(..._a: unknown[]) { /* noop */ } },
        WorkspaceEdit: class { replace() { /* noop */ } },
        RelativePattern: class { constructor(..._a: unknown[]) { /* noop */ } },
        TextDocumentChangeReason: { Undo: 1, Redo: 2 },
        workspace: {
            getConfiguration: () => ({ get: (_k: string, d: unknown) => d }),
            applyEdit: async () => true,
            onDidChangeTextDocument: () => ({ dispose: () => { /* noop */ } }),
            onDidChangeConfiguration: () => ({ dispose: () => { /* noop */ } }),
            createFileSystemWatcher: () => ({ onDidChange: () => ({ dispose: () => { /* noop */ } }), dispose: () => { /* noop */ } }),
            fs: { readFile: async () => new Uint8Array() },
        },
        window: { showErrorMessage: () => undefined, showWarningMessage: () => undefined, showInformationMessage: () => undefined },
        commands: { executeCommand: async () => undefined },
        env: { language: 'en', openExternal: async () => true },
        ViewColumn: {},
        EventEmitter: class { event = () => ({ dispose: () => { /* noop */ } }); fire() { /* noop */ } },
    };
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Module = require('module');
    const orig = Module._load;
    Module._load = function (request: string) {
        if (request === 'vscode') { return vscodeNs; }
        // eslint-disable-next-line prefer-rest-params
        return orig.apply(this, arguments as any);
    };
    try {
        Object.keys(require.cache).filter((k) => k.includes(`${path.sep}src${path.sep}`)).forEach((k) => { delete require.cache[k]; });
        const mod = require('../../src/canvasProvider');
        return {
            mod,
            /** canvasPath を custom editor で開く（webview の postMessage を posted に記録・受け口を receiveRef に） */
            open: async (canvasPath: string, folders: string[]) => {
                const text = fs.readFileSync(canvasPath, 'utf8');
                const document = {
                    uri: uriOf(canvasPath), getText: () => text, lineCount: text.split('\n').length,
                    positionAt: (n: number) => ({ offset: n }), isDirty: false, save: async () => true,
                };
                const webview: any = {
                    html: '', options: {}, cspSource: 'vscode-resource:',
                    asWebviewUri: (u: any) => ({ toString: () => 'vscode-resource:' + u.fsPath }),
                    postMessage: (m: any) => { posted.push(JSON.parse(JSON.stringify(m))); return Promise.resolve(true); },
                    onDidReceiveMessage: (h: any) => { receiveRef.fn = h; return { dispose: () => { /* noop */ } }; },
                };
                const panel: any = { webview, active: true, visible: true, onDidChangeViewState: () => ({ dispose: () => { /* noop */ } }), onDidDispose: () => ({ dispose: () => { /* noop */ } }) };
                const provider = new mod.CanvasProvider({ extensionUri: { fsPath: '/ext' }, globalState: { get: () => true } } as any, { getNoteFolders: () => folders });
                await provider.resolveCustomTextEditor(document as any, panel, {} as any);
            },
        };
    } finally {
        Module._load = orig;
        Object.keys(require.cache).filter((k) => k.includes(`${path.sep}src${path.sep}`)).forEach((k) => { delete require.cache[k]; });
    }
}

test.describe('「リンクを置く」の候補の口（Notes・VS Code 単体）', () => {
    test('R2-AC-4: Notes の notesCanvasLinkCandidates は今の note の候補を正典で返す（開いている canvas 自身は出さない・requestId を返す）', async () => {
        const H = loadNotesHost();
        const note = tmp('canvas-cand-notes-');
        const fm = new H.NotesFileManager(note);
        fm.loadStructure();
        const outPath: string = fm.createFile('計画', null, null);
        const mdPath: string = fm.createMarkdownFile('メモ', null, null);
        const cvPath: string = fm.createCanvasFile('いま開いている', null, null);
        const otherCv: string = fm.createCanvasFile('ほかのボード', null, null);
        const folder = path.basename(note);
        const sent: any[] = [];
        await H.mh.handleNotesMessage({ type: 'notesCanvasLinkCandidates', filePath: cvPath, requestId: 'lc7' }, fm, { postMessage: (m: unknown) => { sent.push(JSON.parse(JSON.stringify(m))); } }, {});
        expect(sent).toHaveLength(1);
        expect(sent[0]).toMatchObject({ type: 'canvasLinkCandidates', filePath: cvPath, requestId: 'lc7' });
        const urls = sent[0].candidates.map((c: any) => c.url);
        expect(urls.sort()).toEqual([
            L.buildOutLink(folder, path.basename(outPath, '.out')),
            L.buildMdLink(folder, path.basename(mdPath, '.md')),
            L.buildCanvasLink(folder, path.basename(otherCv, '.canvas')),
        ].sort());
        // 返り値は正典と同じ（今の構造を台帳として使う）
        expect(sent[0].candidates).toEqual(listCanvasLinkCandidates(note, { structure: fm.getStructure(), excludePath: cvPath }));
    });

    test('R2-AC-4: VS Code 単体の custom editor は、その canvas が直下にある登録済みの note の候補を返し（自分は出さない）、note の外の canvas には何も返さない', async () => {
        const { note, folder, self } = makeNote();
        const posted: any[] = [];
        const receive = { fn: null as null | ((m: any) => Promise<void> | void) };
        const prov = loadCanvasProvider(posted, receive);
        await prov.open(self, [tmp('canvas-cand-other-'), note]);
        await receive.fn!({ type: 'requestCanvasLinkCandidates', requestId: 'r1' });
        const msg = posted.find((m) => m.type === 'canvasLinkCandidates');
        expect(msg).toMatchObject({ requestId: 'r1' });
        expect(msg.candidates).toEqual(listCanvasLinkCandidates(note, { excludePath: self }));
        expect(msg.candidates.map((c: any) => c.url)).not.toContain(L.buildCanvasLink(folder, 'self'));
        expect(msg.candidates.length).toBeGreaterThan(5);

        // note の外の canvas（登録した note のどれの直下でもない）
        const loose = path.join(tmp('canvas-cand-loose-'), 'loose.canvas');
        fs.writeFileSync(loose, canvasText('loose', 'loose'));
        posted.length = 0;
        await prov.open(loose, [note]);
        await receive.fn!({ type: 'requestCanvasLinkCandidates', requestId: 'r2' });
        expect(posted.find((m) => m.type === 'canvasLinkCandidates')).toEqual({ type: 'canvasLinkCandidates', requestId: 'r2', candidates: [] });
    });

    test('R2-AC-4: VS Code 単体の webview の口（canvas-host-bridge.js）は custom editor が受ける type で候補を頼む（写しの drift の番人）', () => {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const vm = require('vm');
        const win: any = {};
        vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../src/shared/canvas-host-bridge.js'), 'utf8'), { window: win });
        const sent: any[] = [];
        const bridge = win.__createCanvasHostBridge((m: unknown) => { sent.push(m); });
        bridge.requestCanvasLinkCandidates('lc3');
        expect(sent).toEqual([{ type: 'requestCanvasLinkCandidates', requestId: 'lc3' }]);
        const provider = fs.readFileSync(path.join(__dirname, '../../src/canvasProvider.ts'), 'utf8');
        expect(provider).toContain("case 'requestCanvasLinkCandidates':");
        // Notes の口（notes-host-bridge.js）と message handler も同じ type
        const notesBridge = fs.readFileSync(path.join(__dirname, '../../src/shared/notes-host-bridge.js'), 'utf8');
        expect(notesBridge).toContain("type: 'notesCanvasLinkCandidates'");
        expect(fs.readFileSync(path.join(__dirname, '../../src/shared/notes-message-handler.ts'), 'utf8')).toContain("case 'notesCanvasLinkCandidates':");
        expect(fs.readFileSync(path.join(__dirname, '../build-standalone-notes.js'), 'utf8')).toContain("type: 'notesCanvasLinkCandidates'");
    });
});
