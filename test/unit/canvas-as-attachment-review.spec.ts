/**
 * canvas-as-attachment-review.spec.ts — spec 20261208-1235-canvas-as-attachment のレビュー（2026-12-12）で見つかった host 側の直しの番人。
 *
 * CAA-AC-1（置き場所・掃除）:
 *   - F11: ツリーにも出ていて md・ノードも持つキャンバス（二重の状態）は、ツリーで消す・別の note へ移すと本体を残してツリーからだけ外す
 *   - F12: ほかの書き手が md・ノードへ移した（台帳から外した）キャンバスを、読み直し・保存の 3-way 合成・外れる前の場所の覚え・保存の
 *     受け口でツリーへ戻さない
 *   - F18: 知らない版・欄の .out の文字の値でも、ASCII でない名前の直下のキャンバスを使っているものとして数える
 *   - F19: MCP の fractal_get が md のキャンバス（canvases）を返し、キャンバスの hint がツリーに無いキャンバスを fractal_tree へ案内しない
 * CAA-AC-4（運ぶ道）:
 *   - F13: MCP の move（別の note の .out へ）は、ノードのキャンバスを写せなければ移動全体をやめる。写せたら元と画像を後始末の候補に
 *   - F15: 同じ note の切り取りは、その瞬間に実体が無くても同じ id のまま
 *   - F16: linkedfd の .out のノードのキャンバス → ツリー・ツリーの md 行 = 写すだけ（元のノード・.out を変えない）
 *   - F17 / F5: VS Code 単体の outliner の Cmd+X → 別のフォルダの .out の Cmd+V（handleCanvasAssetCross）・ノードの文字 → キャンバスの題
 *     （Notes も同じ — syncNodeTextToCanvasTitle / syncCanvasLinkTitle）
 *
 * 正典を直接呼ぶ（UI の message・D&D・MCP が呼ぶのと同じ関数）。provider は vscode の stub の上で起動する（outliner-image-drop-host.spec.ts と
 * 同じ組み方）。MCP は本物の tool の関数（server-src の TS）を MCP の build と同じ esbuild で CommonJS に束ねて呼ぶ（outliner-gantt-mcp.spec.ts と同じ）。
 * 直す前に落ちることの確かめ: 直す前の src を /tmp/caa-r-before-repo に置き（src・agent-capability/server-src/src）
 *   CAA_SRC=/tmp/caa-r-before-repo/src CAA_MCP_SRC=/tmp/caa-r-before-repo/agent-capability/server-src/src npx playwright test test/unit/canvas-as-attachment-review.spec.ts
 */
import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as url from 'url';

const REPO = path.resolve(__dirname, '../..');
/** 読む src（既定 = この repo。CAA_SRC = 直す前の src で落ちることを確かめる） */
const SRC = process.env.CAA_SRC ? path.resolve(process.env.CAA_SRC) : path.join(REPO, 'src');
const MCP_SRC = process.env.CAA_MCP_SRC ? path.resolve(process.env.CAA_MCP_SRC) : path.join(REPO, 'agent-capability', 'server-src', 'src');
const SRC_PREFIX = SRC + path.sep;

type Msg = Record<string, any>;

// ─── 一時フォルダ・fixture ─────────────────────────────────────────

const dirs: string[] = [];
function tmp(prefix: string): string {
    const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
    dirs.push(d);
    return d;
}
/** 登録した note のように、親の下に名前のフォルダを作る */
function mkNote(name: string): string {
    const d = path.join(tmp('caa-r-'), name);
    fs.mkdirSync(d, { recursive: true });
    return d;
}
function put(p: string, content: string | Buffer): void {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
}
const readJson = (p: string): any => JSON.parse(fs.readFileSync(p, 'utf8'));
interface Item { id: string; ext?: string; title?: string; folderPath?: string }
function ledger(dir: string, items: Item[]): void {
    const map: Record<string, unknown> = {};
    for (const it of items) {
        map[it.id] = { type: 'file', id: it.id, title: it.title ?? it.id, ...(it.ext ? { ext: it.ext } : {}), ...(it.folderPath ? { folderPath: it.folderPath } : {}) };
    }
    put(path.join(dir, 'outline.note'), JSON.stringify({ version: 1, rootIds: items.map((i) => i.id), items: map }, null, 2));
}
const ledgerIds = (dir: string): string[] => Object.keys(readJson(path.join(dir, 'outline.note')).items).sort();
function node(id: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
    return { id, parentId: null, children: [], text: id, tags: [], isPage: false, pageId: null, collapsed: false, checked: null, subtext: '', images: [], filePath: null, ...extra };
}
function writeOut(dir: string, id: string, nodes: Record<string, unknown>[], title = id): string {
    const p = path.join(dir, `${id}.out`);
    const map: Record<string, unknown> = {};
    for (const n of nodes) { map[String((n as { id: string }).id)] = n; }
    put(p, JSON.stringify({ version: 1, title, pageDir: '.', imageDir: './images', fileDir: './files', rootIds: nodes.map((n) => (n as { id: string }).id), nodes: map }, null, 2));
    return p;
}
const PNG_A = Buffer.from('89504e470d0a1a0a-A', 'utf8');
const PNG_B = Buffer.from('89504e470d0a1a0a-B', 'utf8');

// eslint-disable-next-line @typescript-eslint/no-var-requires
const CM = require(path.join(SRC, 'shared/canvas-model.js'));
function writeCanvas(dir: string, id: string, opts: { title?: string; images?: string[] } = {}): string {
    const c = CM.createCanvas({ id, title: opts.title ?? id });
    CM.addItem(c, 'sticky', { x: 0, y: 0, text: `${id} のメモ` });
    let x = 0;
    for (const src of opts.images || []) { x += 200; CM.addItem(c, 'image', { x, y: 0, src }); }
    const p = path.join(dir, `${id}.canvas`);
    put(p, CM.serializeCanvas(c));
    return p;
}
const titleOf = (p: string): string => readJson(p).title;

// ─── host（vscode だけ stub — canvas-as-attachment.spec.ts と同じ） ──────────────────────

function loadHost(): any {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Module = require('module'); const o = Module._load;
    Module._load = function (r: string) {
        if (r === 'vscode') {
            return {
                workspace: { getConfiguration: () => ({ get: () => undefined }), fs: { delete: async () => { throw new Error('use trashImpl'); } }, textDocuments: [] },
                Uri: { file: (p: string) => ({ fsPath: p, scheme: 'file' }), joinPath: () => ({}) },
                commands: { executeCommand: () => { /* noop */ } },
                window: { showErrorMessage: () => { /* noop */ }, showInformationMessage: () => { /* noop */ }, showWarningMessage: async () => undefined },
                env: {}, ViewColumn: {}, EventEmitter: class { /* noop */ },
            };
        }
        // eslint-disable-next-line prefer-rest-params
        return o.apply(this, arguments as any);
    };
    try {
        return {
            NotesFileManager: require(path.join(SRC, 'shared/notes-file-manager')).NotesFileManager,
            ops: require(path.join(SRC, 'shared/notes-ops-core')),
            mh: require(path.join(SRC, 'shared/notes-message-handler')),
            refs: require(path.join(SRC, 'shared/note-references')),
            cleanup: require(path.join(SRC, 'shared/cleanup-core')),
            ca: require(path.join(SRC, 'shared/canvas-attachment')),
            mover: require(path.join(SRC, 'shared/notes-asset-mover')),
            reasons: require(path.join(SRC, 'shared/cleanup-reasons')),
            messages: require(path.join(SRC, 'i18n/messages')),
        };
    } finally { Module._load = o; }
}
const H = loadHost();
H.messages.initLocale('en', 'en');
const NotesFileManager = H.NotesFileManager;

function recorder(): { posted: Msg[]; sender: { postMessage(m: unknown): void } } {
    const posted: Msg[] = [];
    return { posted, sender: { postMessage: (m: unknown) => { posted.push(m as Msg); } } };
}
function platformFor(folders: string[], errors: string[] = []): any {
    return {
        openExternalLink: () => { /* noop */ }, savePanelCollapsed: () => { /* noop */ }, getAllNoteFolders: () => folders,
        showErrorMessage: (m: string) => { errors.push(String(m)); }, openFileInEditor: () => { /* noop */ }, navigateInAppLink: () => { /* noop */ },
        notifyError: (m: string) => { errors.push(String(m)); },
    };
}

let prevTrash: any = null;
const trashed: string[] = [];
test.beforeEach(() => {
    prevTrash = NotesFileManager.trashImpl;
    trashed.length = 0;
    NotesFileManager.trashImpl = async (abs: string, opts: { recursive: boolean }) => {
        trashed.push(abs);
        fs.rmSync(abs, { recursive: opts.recursive, force: true });
    };
});
test.afterEach(() => { NotesFileManager.trashImpl = prevTrash; });
test.afterAll(() => { for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* noop */ } } });

/** 別のプロセス（別のウィンドウ・デスクトップ版・S3 の同期の相手）の目で見る: このプロセスの持ち物の印を外す */
function forgetMarks(...abs: string[]): void {
    for (const a of abs) { if (typeof H.ca.unmarkAttachedCanvas === 'function') { H.ca.unmarkAttachedCanvas(a); } }
}

// ═══════════════════════════════════════════════════════════════════════════
// CAA-AC-1
// ═══════════════════════════════════════════════════════════════════════════

test.describe('CAA-AC-1 二重の状態・ほかの書き手（レビュー F11 / F12 / F18）', () => {
    test('CAA-AC-1: ツリーにも出ていて md・ノードも持つキャンバス（二重の状態）は、ツリーで消す・別の note へ移すと本体を残してツリーからだけ外す（md の絵・ノードのキャンバスがそのまま開ける）', async () => {
        const note = mkNote('NoteR1');
        const other = mkNote('NoteR2');
        // 古い版の足し直し・ほかの書き手の自動の登録で、md・ノードのキャンバスがツリーにも出ている
        ledger(note, [
            { id: 'doc', ext: 'md', title: 'Doc' }, { id: 'o1', title: 'Outline' },
            { id: 'cvmd', ext: 'canvas', title: 'Board' }, { id: 'cvnode', ext: 'canvas', title: 'NodeBoard' }, { id: 'cvtree', ext: 'canvas', title: 'Tree' },
        ]);
        ledger(other, []);
        put(path.join(note, 'images', 'a.png'), PNG_A);
        const cvmd = writeCanvas(note, 'cvmd', { images: ['images/a.png'] });
        const cvnode = writeCanvas(note, 'cvnode');
        const cvtree = writeCanvas(note, 'cvtree');
        put(path.join(note, 'doc.md'), '# Doc\n\n[[Board]](cvmd.canvas)\n');
        writeOut(note, 'o1', [node('n1', { canvasId: 'cvnode' })]);
        forgetMarks(cvmd, cvnode, cvtree);
        const fm = new NotesFileManager(note);
        fm.loadStructure();

        // ツリーで消す（MCP の fractal_tree delete も同じ関数）
        const rep = await fm.deleteFile(cvmd);
        expect(fs.existsSync(cvmd), 'md が持つキャンバスはゴミ箱へ移さない').toBe(true);
        expect(fs.existsSync(path.join(note, 'images', 'a.png')), 'その画像も').toBe(true);
        expect(trashed).toEqual([]);
        expect(rep.kept).toContainEqual({ absPath: cvmd, reason: 'owned' });
        expect(rep.subjectKept).toBe(false);
        expect(ledgerIds(note), 'ツリーからは外す').not.toContain('cvmd');
        expect(H.ca.resolveCanvasLinkFromMd(path.join(note, 'doc.md'), 'cvmd.canvas')).toBe(cvmd);
        expect(H.reasons.sourceCleanupWarnings('delete', note, rep, 'Board').join(' ')).toContain('Board');

        // 別の note へ移す: 写しを作り、元は残してツリーからだけ外す
        const rep2 = H.mover.emptyCleanupReport();
        const newId = await fm.moveFileItemToOtherNote('cvnode', other, { report: rep2 });
        expect(newId).toBeTruthy();
        expect(fs.existsSync(path.join(other, `${newId}.canvas`))).toBe(true);
        expect(fs.existsSync(cvnode), 'ノードが持つキャンバスはゴミ箱へ移さない').toBe(true);
        expect(rep2.kept).toContainEqual({ absPath: cvnode, reason: 'owned' });
        expect(ledgerIds(note)).not.toContain('cvnode');
        expect(trashed).toEqual([]);

        // 比べ: ツリーだけのキャンバスは今までどおりゴミ箱へ
        await fm.deleteFile(cvtree);
        expect(trashed).toContain(cvtree);

        // 開き直しても（別のプロセス — 印なし）ツリーへ足し直さない（md・ノードの持ち物）
        forgetMarks(cvmd, cvnode);
        const fm2 = new NotesFileManager(note);
        fm2.loadStructure();
        expect(Object.keys(fm2.getStructure().items).sort()).toEqual(['doc', 'o1']);
    });

    test('CAA-AC-1: ほかの書き手が md・ノードへ移した（台帳から外した）キャンバスは、読み直し・保存の 3-way 合成・外れる前の場所の覚え・保存の受け口でツリーへ戻さない（ツリーだけのものは今までどおり戻す）', async () => {
        const note = mkNote('NoteR3');
        ledger(note, [
            { id: 'doc', ext: 'md', title: 'Doc' }, { id: 'o1', title: 'Outline' },
            { id: 'cv1', ext: 'canvas', title: 'Board' }, { id: 'cv2', ext: 'canvas', title: 'NodeBoard' }, { id: 'cv3', ext: 'canvas', title: 'Tree' },
        ]);
        const cv1 = writeCanvas(note, 'cv1');
        const cv2 = writeCanvas(note, 'cv2');
        const cv3 = writeCanvas(note, 'cv3');
        put(path.join(note, 'doc.md'), '# Doc\n');
        const outPath = writeOut(note, 'o1', [node('n1')]);
        // B = もう 1 つの画面（同じ note を開いている）— 先に読む
        const fmB = new NotesFileManager(note);
        fmB.getStructure();
        // A: ツリーの cv1 → md、cv2 → ノード（台帳から外し、md の `[[題]](x.canvas)`・ノードの canvasId に）。古い版は cv3 を台帳から外す
        const fmA = new NotesFileManager(note);
        fmA.getStructure();
        fmA.unregisterCanvasFromStructureOnly('cv1');
        fmA.unregisterCanvasFromStructureOnly('cv2');
        put(path.join(note, 'doc.md'), '# Doc\n\n[[Board]](cv1.canvas)\n');
        const od = readJson(outPath);
        od.nodes.n1.canvasId = 'cv2';
        fs.writeFileSync(outPath, JSON.stringify(od, null, 2));
        const disk = readJson(path.join(note, 'outline.note'));
        delete disk.items.cv3;
        disk.rootIds = disk.rootIds.filter((x: string) => x !== 'cv3');
        fs.writeFileSync(path.join(note, 'outline.note'), JSON.stringify(disk, null, 2));
        forgetMarks(cv1, cv2, cv3);   // B は別のプロセス（A の印を知らない）

        // B: watcher が outline.note の変化を見て読み直す
        fmB.invalidateStructureCache();
        const sB = fmB.getStructure();
        expect(sB.items.cv1, 'md へ移したものは戻さない').toBeUndefined();
        expect(sB.items.cv2, 'ノードへ移したものは戻さない').toBeUndefined();
        expect(sB.items.cv3, 'ツリーだけのもの（古い版が外した）は戻す').toBeTruthy();
        // B が何かで台帳を保存しても書き戻さない
        fmB.saveStructure();
        expect(ledgerIds(note)).toEqual(['cv3', 'doc', 'o1']);
        // 保存の 3-way 合成（B の画面の構造にまだ cv1 がある — 読み直す前に A が台帳を書いた）でも戻さない
        const fmC = new NotesFileManager(note);
        fmC.getStructure();
        const fmD = new NotesFileManager(note);
        fmD.getStructure();
        put(path.join(note, 'cv4.canvas'), fs.readFileSync(cv3));
        writeCanvas(note, 'cv4', { title: 'Tree4' });
        fmD.registerExistingCanvasFile('cv4', 'Tree4', null, 0);
        fmD.unregisterCanvasFromStructureOnly('cv3');   // D が cv3 を md へ
        put(path.join(note, 'doc.md'), '# Doc\n\n[[Board]](cv1.canvas)\n\n[[Tree]](cv3.canvas)\n');
        forgetMarks(cv3);
        fmC.setNoteTitle('C が書く');   // C の保存 = 合成（C の構造には cv3 がある）
        expect(readJson(path.join(note, 'outline.note')).items.cv3, '合成でも md へ移したものは戻さない').toBeUndefined();
        expect(readJson(path.join(note, 'outline.note')).items.cv4, 'D が足したものは残る').toBeTruthy();

        // 外れる前の場所の覚え（実体が一時的に無い間に台帳から外れた）→ 実体が戻ったとき、md・ノードの持ち物なら戻さない
        const note2 = mkNote('NoteR4');
        ledger(note2, [{ id: 'doc', ext: 'md' }, { id: 'cvm', ext: 'canvas', title: 'M' }]);
        const cvm = writeCanvas(note2, 'cvm');
        put(path.join(note2, 'doc.md'), '# Doc\n');
        const fmE = new NotesFileManager(note2);
        fmE.getStructure();
        const moved = cvm + '.away';
        fs.renameSync(cvm, moved);   // S3 の同期の tmp + rename の間
        fmE.invalidateStructureCache();
        expect(fmE.getStructure().items.cvm).toBeUndefined();
        put(path.join(note2, 'doc.md'), '# Doc\n\n[[M]](cvm.canvas)\n');   // その間にほかの書き手が md へ
        const led = readJson(path.join(note2, 'outline.note'));
        delete led.items.cvm; led.rootIds = led.rootIds.filter((x: string) => x !== 'cvm');
        fs.writeFileSync(path.join(note2, 'outline.note'), JSON.stringify(led, null, 2));
        fs.renameSync(moved, cvm);
        forgetMarks(cvm);
        // 読み直しより先に保存が来ても（保存の受け口 ensureCanvasRegistered — 覚えた場所がある）台帳へ戻さない
        expect(fmE.ensureCanvasRegistered(cvm), '保存の受け口も台帳へ戻さない').toBe('attachment');
        expect(readJson(path.join(note2, 'outline.note')).items.cvm).toBeUndefined();
        forgetMarks(cvm);
        fmE.invalidateStructureCache();
        expect(fmE.getStructure().items.cvm, '覚えた場所があっても、持ち物なら戻さない').toBeUndefined();

        // 読み直し（孤児の走査）の覚えた場所の枝も: 別の note で、保存の前に読み直しが来る順
        const note3 = mkNote('NoteR4b');
        ledger(note3, [{ id: 'doc', ext: 'md' }, { id: 'cvn', ext: 'canvas', title: 'N' }]);
        const cvn = writeCanvas(note3, 'cvn');
        put(path.join(note3, 'doc.md'), '# Doc\n');
        const fmF = new NotesFileManager(note3);
        fmF.getStructure();
        fs.renameSync(cvn, cvn + '.away');
        fmF.invalidateStructureCache();
        expect(fmF.getStructure().items.cvn).toBeUndefined();
        put(path.join(note3, 'doc.md'), '# Doc\n\n[[N]](cvn.canvas)\n');
        const led3 = readJson(path.join(note3, 'outline.note'));
        delete led3.items.cvn; led3.rootIds = led3.rootIds.filter((x: string) => x !== 'cvn');
        fs.writeFileSync(path.join(note3, 'outline.note'), JSON.stringify(led3, null, 2));
        fs.renameSync(cvn + '.away', cvn);
        forgetMarks(cvn);
        fmF.invalidateStructureCache();
        expect(fmF.getStructure().items.cvn, '覚えた場所があっても、持ち物なら戻さない（読み直し）').toBeUndefined();
        expect(readJson(path.join(note3, 'outline.note')).items.cvn).toBeUndefined();
    });

    test('CAA-AC-1: 知らない版・欄の .out の文字の値でも、ASCII でない名前（空白・日本語）の直下のキャンバスを使っているものとして数える（Clean Unused Files の候補にしない）', async () => {
        const note = mkNote('NoteR5');
        ledger(note, [{ id: 'o1', title: 'O' }, { id: 'ufo', title: 'Future' }]);
        writeCanvas(note, '設計図 v2');
        writeCanvas(note, 'ノードの図');
        writeCanvas(note, 'orphan 図');
        // この版の .out の知らない欄（新しい版が足した欄）・知らない版の .out の文字の値
        writeOut(note, 'o1', [node('n1', { futureCanvasRef: 'ノードの図' })]);
        put(path.join(note, 'ufo.out'), JSON.stringify({ version: 99, rootIds: [], nodes: {}, boards: [{ ref: '設計図 v2' }] }));
        const scan = await H.cleanup.scanNoteCleanup(note);
        expect(scan.skipped).toEqual([]);
        const cand = scan.candidates.map((c: any) => `${c.type}:${c.relPath}`).sort();
        expect(cand.filter((c: string) => c.startsWith('orphan-canvas:'))).toEqual(['orphan-canvas:orphan 図.canvas']);
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// MCP（本物の tool の関数 — server-src の TS を MCP の build と同じ esbuild で CommonJS に束ねる）
// ═══════════════════════════════════════════════════════════════════════════

let mcpCache: { toolGet: (a: any) => Promise<any>; toolModify: (a: any) => Promise<any> } | null = null;
function loadMcp(): { toolGet: (a: any) => Promise<any>; toolModify: (a: any) => Promise<any> } {
    if (mcpCache) { return mcpCache; }
    const dir = tmp('caa-r-mcp-');
    const entry = path.join(dir, 'entry.ts');
    fs.writeFileSync(entry, [
        `export { toolGet } from ${JSON.stringify(path.join(MCP_SRC, 'tools-read'))};`,
        `export { toolModify } from ${JSON.stringify(path.join(MCP_SRC, 'tools-write'))};`,
    ].join('\n'));
    const file = path.join(dir, 'mcp.cjs');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    require('esbuild').buildSync({
        entryPoints: [entry], bundle: true, platform: 'node', format: 'cjs', target: 'node18', outfile: file, logLevel: 'silent',
        external: ['vscode', 'pdfjs-dist', 'pdfjs-dist/*'], loader: { '.md': 'text' },
        nodePaths: [path.join(REPO, 'agent-capability', 'server-src', 'node_modules')],
        // guard.ts の createRequire(import.meta.url) を CommonJS でも動かす（outliner-gantt-mcp.spec.ts と同じ）
        define: { 'import.meta.url': '__mcpUrl' }, banner: { js: 'var __mcpUrl = require("url").pathToFileURL(__filename).href;' },
    });
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    mcpCache = require(file);
    return mcpCache!;
}

test.describe('CAA-AC-1 MCP の fractal_get（レビュー F19）', () => {
    test('CAA-AC-1: MCP の fractal_get — md は canvases（題・href・isSubpage・absPath・exists）を返し、キャンバスの hint はツリーに無いキャンバスを fractal_tree へ案内しない', async () => {
        const note = mkNote('NoteM1');
        ledger(note, [{ id: 'doc', ext: 'md', title: 'Doc' }]);
        const cv1 = writeCanvas(note, 'cv1', { title: 'Board' });
        const cv2 = writeCanvas(note, 'cv2', { title: 'Ref' });
        put(path.join(note, 'doc.md'), '# Doc\n\n[[Board]](cv1.canvas)\n\n[参照](cv2.canvas)\n\n[[無い]](none.canvas)\n');
        const mcp = loadMcp();
        const r = await mcp.toolGet({ path: path.join(note, 'doc.md') });
        expect(r.canvases).toEqual([
            { title: 'Board', href: 'cv1.canvas', isSubpage: true, absPath: cv1, exists: true },
            { title: '参照', href: 'cv2.canvas', isSubpage: false, absPath: cv2, exists: true },
            { title: '無い', href: 'none.canvas', isSubpage: true, exists: false },
        ]);
        expect(r.subpages, 'md のサブページの一覧には入れない（.md だけ）').toEqual([]);
        expect(String(r.hint)).toContain('fractal_tree では扱えない');
        const g = await mcp.toolGet({ path: cv1 });
        expect(String(g.hint)).toContain('fractal_tree の item ではない');
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// CAA-AC-4
// ═══════════════════════════════════════════════════════════════════════════

test.describe('CAA-AC-4 運ぶ道（レビュー F13 / F15 / F16）', () => {
    test('CAA-AC-4: MCP の move（別の note の .out へ）— ノードのキャンバスを写せなければ移動全体をやめる（元の .out・キャンバスは残り、移動先に何も作らない）/ 写せたら元のキャンバスと画像も後始末の候補（Move to Other Note と同じ）', async () => {
        const A = mkNote('NoteMA');
        const B = mkNote('NoteMB');
        ledger(A, [{ id: 'oA', title: 'OA' }]);
        ledger(B, [{ id: 'oB', title: 'OB' }]);
        put(path.join(A, 'images', 'a.png'), PNG_A);
        put(path.join(B, 'images', 'a.png'), PNG_B);   // 同じ名前の別の画像
        put(path.join(A, 'images', 'b.png'), PNG_A);
        // 知らない版（新しい版）のキャンバス: 画像の名前を書き換えられないので、名前の重なる移動先へは写せない
        put(path.join(A, 'cvx.canvas'), JSON.stringify({ version: 99, id: 'cvx', title: 'Future', items: [{ id: 'i1', type: 'image', x: 0, y: 0, w: 10, h: 10, src: 'images/a.png' }], edges: [] }));
        const cvy = writeCanvas(A, 'cvy', { images: ['images/b.png'] });
        const outA = writeOut(A, 'oA', [node('n1', { text: 'Future', canvasId: 'cvx' }), node('n2', { text: 'Board', canvasId: 'cvy' })]);
        const outB = writeOut(B, 'oB', []);
        const beforeA = fs.readFileSync(outA, 'utf8');
        const beforeB = fs.readFileSync(outB, 'utf8');
        const trashDir = tmp('caa-r-trash-');
        const prevEnv = process.env.FRACTAL_TRASH_DIR;
        process.env.FRACTAL_TRASH_DIR = trashDir;
        try {
            const mcp = loadMcp();
            let err: any = null;
            try { await mcp.toolModify({ note: outA, target: 'n1', op: 'move', toOut: outB }); } catch (e) { err = e; }
            expect(err, '写せないので移動をやめる').toBeTruthy();
            expect(err.code).toBe('FAILED');
            expect(fs.readFileSync(outA, 'utf8'), '元の .out は変えない').toBe(beforeA);
            expect(fs.readFileSync(outB, 'utf8'), '移動先の .out も変えない').toBe(beforeB);
            expect(fs.existsSync(path.join(A, 'cvx.canvas')), '元のキャンバスはゴミ箱へ行かない').toBe(true);
            expect(fs.readdirSync(B).filter((n) => n.endsWith('.canvas')), '移動先に写しを残さない').toEqual([]);
            expect(fs.readdirSync(trashDir)).toEqual([]);

            // 写せるキャンバス: 正典は元のキャンバスと一緒に写した画像を後始末の候補に返す（Move to Other Note の運んだキャンバスと同じ）
            const C = mkNote('NoteMC');
            ledger(C, [{ id: 'oC', title: 'OC' }]);
            const outC = writeOut(C, 'oC', []);
            const tr = H.ops.transferOutNodesToOtherNoteCore(outA, outC, ['n2'], 'seed');
            expect(tr).toBeTruthy();
            expect(tr.srcAssetCandidates).toEqual(expect.arrayContaining([cvy, path.join(A, 'images', 'b.png')]));
            expect(fs.existsSync(path.join(C, 'cvy.canvas'))).toBe(true);
            expect(readJson(outC).nodes[tr.newRootIds[0]].canvasId).toBe('cvy');

            // MCP の move も同じ正典（移動先へ写し、もう使われていない元のキャンバスはゴミ箱へ）
            writeOut(A, 'oA', [node('n3', { text: 'Board3', canvasId: 'cvz' })]);
            const cvz = writeCanvas(A, 'cvz');
            const r = await mcp.toolModify({ note: outA, target: 'n3', op: 'move', toOut: outB });
            expect(readJson(outB).nodes[r.nodeId].canvasId).toBe('cvz');
            expect(fs.existsSync(path.join(B, 'cvz.canvas'))).toBe(true);
            expect(fs.existsSync(cvz), '元のキャンバスはもう使われていない — ゴミ箱へ').toBe(false);
            expect(fs.existsSync(path.join(A, 'images', 'a.png')), 'ほかのキャンバスが使う画像は残す').toBe(true);
        } finally {
            if (prevEnv === undefined) { delete process.env.FRACTAL_TRASH_DIR; } else { process.env.FRACTAL_TRASH_DIR = prevEnv; }
        }
    });

    test('CAA-AC-4: 同じ note の中の切り取り・貼り付けは、その瞬間にキャンバスの実体が無くても同じ id のまま（外さない — 戻れば開ける。page の cut と同じ）', async () => {
        const note = mkNote('NoteC1');
        ledger(note, [{ id: 'o1', title: 'O' }, { id: 'o2', title: 'O2' }]);
        writeOut(note, 'o1', [node('n1', { canvasId: 'gone' })]);
        const o2 = writeOut(note, 'o2', []);
        // 正典
        expect(H.ca.carryNodeCanvas({ srcNoteDir: note, dstNoteDir: note, canvasId: 'gone', isCut: true }).canvasId).toBe('gone');
        // Notes の handleCanvasAssetCross（outliner の Cmd+X → ほかの .out の Cmd+V）— 外す知らせ（updateNodeCanvasId: null）を送らない
        const store = require(path.join(SRC, 'shared/outliner-clipboard-store')).OutlinerClipboardStore;
        store.save({ plainText: 'cut-gone', isCut: true, nodes: [{ text: 'n1', level: 0, isPage: false, pageId: null, images: [], canvasId: 'gone' }], sourcePagesDirPath: note, sourceImagesDirPath: path.join(note, 'images'), sourceFileDirPath: path.join(note, 'files'), sourceOutDir: note, sourceOutFilePath: path.join(note, 'o1.out') });
        const fm = new NotesFileManager(note);
        fm.loadStructure();
        fm.openFile(o2);
        const { posted, sender } = recorder();
        await H.mh.handleNotesMessage({ type: 'handleCanvasAssetCross', canvasId: 'gone', newCanvasId: null, clipboardPlainText: 'cut-gone', targetNodeId: 'p1', isCut: true }, fm, sender, platformFor([note]));
        expect(posted.filter((m) => m.type === 'updateNodeCanvasId')).toEqual([]);
    });

    test('CAA-AC-4: linkedfd の .out のノードのキャンバス → ツリー・ツリーの md 行 = 写すだけ（元のノードの canvasId も .out も変えない — linkedfd はコピーだけ）', async () => {
        const note = mkNote('NoteL1');
        const lf = tmp('caa-r-linkedfd-');
        ledger(note, [{ id: 'doc', ext: 'md', title: 'Doc' }, { id: 'lf', ext: 'folder', title: 'LF', folderPath: lf }]);
        put(path.join(note, 'doc.md'), '# Doc\n');
        const lcv = writeCanvas(lf, 'lcv', { title: 'Linked' });
        const lout = writeOut(lf, 'lo', [node('n1', { text: 'Linked', canvasId: 'lcv' })]);
        const before = fs.readFileSync(lout, 'utf8');
        const fm = new NotesFileManager(note);
        fm.loadStructure();
        const { sender } = recorder();
        // ツリーへ（行・余白への添付の道）
        H.mh.treeNodeAssetsRegister(fm, sender, { v: 1, outFileKey: lout, nodeId: 'n1', assets: [{ kind: 'canvas', canvasId: 'lcv' }] }, null, 0);
        const treeCanvases = Object.values(fm.getStructure().items).filter((it: any) => it.ext === 'canvas') as any[];
        expect(treeCanvases.length, 'note の直下へ写してツリーへ').toBe(1);
        expect(treeCanvases[0].id).not.toBe('lcv');
        expect(fs.existsSync(path.join(note, `${treeCanvases[0].id}.canvas`))).toBe(true);
        expect(fs.readFileSync(lout, 'utf8'), 'linkedfd の .out は変えない').toBe(before);
        expect(fs.existsSync(lcv)).toBe(true);
        // ツリーの md 行へ
        expect(H.mh.outNodeAssetsAttachToMdItem(fm, sender, { v: 1, outFileKey: lout, nodeId: 'n1', assets: [{ kind: 'canvas', canvasId: 'lcv' }] }, 'doc')).toBe(true);
        const body = fs.readFileSync(path.join(note, 'doc.md'), 'utf8');
        const m = /\[\[Linked\]\]\(([^)]+\.canvas)\)/.exec(body);
        expect(m, 'md のキャンバスとして入る').toBeTruthy();
        expect(m![1]).not.toBe('lcv.canvas');
        expect(fs.existsSync(path.join(note, m![1])), 'note の直下の写し').toBe(true);
        expect(fs.readFileSync(lout, 'utf8'), 'linkedfd の .out は変えない').toBe(before);
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// provider（vscode の stub — outliner-image-drop-host.spec.ts と同じ組み方）
// ═══════════════════════════════════════════════════════════════════════════

interface FakePanel { panel: any; posted: Msg[]; send(m: Msg): Promise<void>; dispose(): void }
function makeFakePanel(): FakePanel {
    const posted: Msg[] = [];
    const disposers: Array<() => void> = [];
    let onMessage: ((m: Msg) => unknown) | null = null;
    const D = { dispose: () => undefined };
    const webview = {
        html: '', options: {} as Record<string, unknown>, cspSource: 'vscode-resource:',
        asWebviewUri: (u: { fsPath: string }) => ({ fsPath: u.fsPath, toString: () => 'vscode-resource://' + u.fsPath }),
        postMessage: (m: Msg) => { posted.push(m); return Promise.resolve(true); },
        onDidReceiveMessage: (cb: (m: Msg) => unknown) => { onMessage = cb; return D; },
    };
    const panel = {
        webview, active: true, visible: true, viewColumn: 1, title: '',
        onDidDispose: (cb: () => void) => { disposers.push(cb); return D; },
        onDidChangeViewState: () => D,
        reveal: () => undefined,
        dispose: () => { while (disposers.length > 0) { try { disposers.shift()!(); } catch { /* 後片付けは続ける */ } } },
    };
    return {
        panel, posted,
        send: async (m: Msg) => {
            if (!onMessage) { throw new Error('webview の message handler が登録されていない'); }
            await onMessage(m);
        },
        dispose: () => panel.dispose(),
    };
}
function purgeSrc(): void {
    for (const k of Object.keys(require.cache)) { if (k.startsWith(SRC_PREFIX)) { delete require.cache[k]; } }
}
function makeProviderHost(): any {
    const D = { dispose: () => undefined };
    const uri = (p: string) => ({ fsPath: p, path: p, scheme: 'file', toString: () => url.pathToFileURL(p).href });
    const watcher = () => ({ onDidChange: () => D, onDidCreate: () => D, onDidDelete: () => D, dispose: () => undefined });
    const h: any = { warnings: [] as string[], errors: [] as string[], clipboard: [] as string[], commands: [] as Array<[string, unknown[]]>, cleanups: [] as Array<() => void> };
    h.vscode = {
        Uri: { file: uri, joinPath: (b: { fsPath: string }, ...parts: string[]) => uri(path.join(b.fsPath, ...parts)), parse: (s: string) => uri(/^file:/i.test(s) ? url.fileURLToPath(s) : s) },
        workspace: {
            getConfiguration: () => ({ get: (_k: string, d?: unknown) => d, update: async () => undefined, has: () => false, inspect: () => undefined }),
            onDidChangeTextDocument: () => D, onDidChangeConfiguration: () => D, onDidSaveTextDocument: () => D, onDidOpenTextDocument: () => D, onDidCloseTextDocument: () => D,
            createFileSystemWatcher: watcher, getWorkspaceFolder: () => undefined, workspaceFolders: undefined,
            openTextDocument: async (u: { fsPath: string }) => ({ uri: u, fileName: u.fsPath, isClosed: false, isDirty: false, lineCount: 1, getText: () => fs.readFileSync(u.fsPath, 'utf8'), save: async () => true }),
            applyEdit: async () => true,
            fs: {
                readFile: async (u: { fsPath: string }) => fs.readFileSync(u.fsPath),
                writeFile: async (u: { fsPath: string }, b: Uint8Array) => { fs.writeFileSync(u.fsPath, b); },
                delete: async (u: { fsPath: string }, o?: { recursive?: boolean }) => { fs.rmSync(u.fsPath, { recursive: !!o?.recursive, force: true }); },
                stat: async (u: { fsPath: string }) => { const st = fs.statSync(u.fsPath); return { size: st.size, type: st.isDirectory() ? 2 : 1, mtime: st.mtimeMs, ctime: st.ctimeMs }; },
            },
        },
        window: {
            showWarningMessage: (m: unknown) => { h.warnings.push(String(m)); return Promise.resolve(undefined); },
            showErrorMessage: (m: unknown) => { h.errors.push(String(m)); return Promise.resolve(undefined); },
            showInformationMessage: () => Promise.resolve(undefined),
            showOpenDialog: async () => undefined, showQuickPick: async () => undefined, showInputBox: async () => undefined,
            createWebviewPanel: () => { throw new Error('not used'); },
            withProgress: async (_o: unknown, task: (p: unknown, t: unknown) => unknown) => task({ report: () => undefined }, { isCancellationRequested: false, onCancellationRequested: () => D }),
            createOutputChannel: () => ({ appendLine: () => undefined, show: () => undefined, dispose: () => undefined }),
            registerCustomEditorProvider: () => D, activeTextEditor: undefined, tabGroups: { all: [] },
        },
        commands: { executeCommand: async (id: string, ...a: unknown[]) => { h.commands.push([id, a]); return undefined; }, registerCommand: () => D },
        env: { appName: 'Visual Studio Code', language: 'en', remoteName: undefined, clipboard: { writeText: async (s: string) => { h.clipboard.push(s); }, readText: async () => '' }, openExternal: async () => true },
        RelativePattern: class { base: unknown; pattern: string; constructor(b: unknown, p: string) { this.base = b; this.pattern = p; } },
        Range: class { constructor(..._a: unknown[]) { /* stub */ } },
        Position: class { constructor(..._a: unknown[]) { /* stub */ } },
        WorkspaceEdit: class { replace(): void { /* stub */ } insert(): void { /* stub */ } },
        EndOfLine: { LF: 1, CRLF: 2 }, ViewColumn: { Active: -1, Beside: -2, One: 1, Two: 2 },
        EventEmitter: class { event = () => D; fire(): void { /* stub */ } dispose(): void { /* stub */ } },
        ProgressLocation: { Notification: 15 }, ConfigurationTarget: { Global: 1, Workspace: 2 },
        Disposable: class { static from() { return D; } dispose(): void { /* stub */ } },
        ThemeIcon: class { /* stub */ }, ThemeColor: class { /* stub */ }, TreeItem: class { /* stub */ },
        TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 }, extensions: { getExtension: () => undefined },
    };
    h.context = {
        extensionUri: uri(REPO), extensionPath: REPO, globalStorageUri: uri(tmp('caa-r-storage-')),
        globalState: { get: (_k: string, d?: unknown) => d, update: async () => undefined, keys: () => [] },
        workspaceState: { get: (_k: string, d?: unknown) => d, update: async () => undefined },
        subscriptions: [],
    };
    const stubs: Record<string, unknown> = {
        './outlinerWebviewContent': { getOutlinerWebviewContent: () => '<html></html>', getBrokenOutlinerHtml: () => '<html></html>', classifyOutlinerContent: () => ({ kind: 'ok' }) },
        './webviewContent': { getWebviewContent: () => '<html></html>', getNonce: () => 'nonce' },
        './notesWebviewContent': { getNotesWebviewContent: () => '<html></html>' },
    };
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Module = require('module');
    const origLoad = Module._load;
    purgeSrc();
    Module._load = function (request: string, ...rest: unknown[]) {
        if (request === 'vscode') { return h.vscode; }
        if (Object.prototype.hasOwnProperty.call(stubs, request)) { return stubs[request]; }
        return origLoad.call(this, request, ...rest);
    };
    h.load = (abs: string) => {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const m = require(abs);
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        require(path.join(SRC, 'i18n/messages')).initLocale('en', 'en');
        return m;
    };
    h.dispose = () => {
        for (const f of h.cleanups.splice(0)) { try { f(); } catch { /* 後片付けは続ける */ } }
        Module._load = origLoad;
        purgeSrc();
    };
    return h;
}
function makeDoc(h: any, p: string) {
    return {
        uri: h.vscode.Uri.file(p), fileName: p, isClosed: false, isDirty: false, eol: 1, version: 1,
        getText: () => { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } },
        lineCount: 1, positionAt: () => ({ line: 0, character: 0 }), save: async () => true,
    };
}

test.describe('CAA-AC-4 VS Code 単体の outliner・題の同期（レビュー F17 / F5）', () => {
    test('CAA-AC-4: VS Code 単体の outliner — 別のフォルダの .out へ Cmd+X → Cmd+V（handleCanvasAssetCross）でキャンバスを写す（cut = 同じ id・copy = 新しい id）。ノードの文字の確定でキャンバスの題も変わる', async () => {
        const h = makeProviderHost();
        try {
            const X = tmp('caa-r-x-');
            const Y = tmp('caa-r-y-');
            const cx = writeCanvas(X, 'cx', { title: '元の題' });
            const xOut = writeOut(X, 'x', [node('n1', { text: '元の題', canvasId: 'cx' })]);
            const yOut = writeOut(Y, 'y', [node('p1', { text: '貼る所' })]);
            const { OutlinerProvider } = h.load(path.join(SRC, 'outlinerProvider'));
            const px = makeFakePanel();
            const py = makeFakePanel();
            await new OutlinerProvider(h.context).resolveCustomTextEditor(makeDoc(h, xOut), px.panel, {});
            await new OutlinerProvider(h.context).resolveCustomTextEditor(makeDoc(h, yOut), py.panel, {});
            h.cleanups.push(() => px.dispose(), () => py.dispose());
            const clipNode = { text: '元の題', level: 0, isPage: false, pageId: null, images: [], filePath: null, canvasId: 'cx' };
            // Cmd+X（x の .out）→ Cmd+V（別のフォルダの y の .out）
            await px.send({ type: 'saveOutlinerClipboard', plainText: 'cut-cx', isCut: true, nodes: [clipNode] });
            await py.send({ type: 'handleCanvasAssetCross', canvasId: 'cx', newCanvasId: null, clipboardPlainText: 'cut-cx', targetNodeId: 'p2', isCut: true });
            expect(fs.existsSync(path.join(Y, 'cx.canvas')), '貼った先のフォルダへ写す（空いていれば同じ id）').toBe(true);
            expect(py.posted.filter((m) => m.type === 'updateNodeCanvasId'), '同じ id なので知らせない').toEqual([]);
            // Cmd+C → Cmd+V = 新しい id で写す
            await px.send({ type: 'saveOutlinerClipboard', plainText: 'copy-cx', isCut: false, nodes: [clipNode] });
            await py.send({ type: 'handleCanvasAssetCross', canvasId: 'cx', newCanvasId: 'newcv1', clipboardPlainText: 'copy-cx', targetNodeId: 'p3', isCut: false });
            expect(fs.existsSync(path.join(Y, 'newcv1.canvas'))).toBe(true);

            // ノードの文字の確定 → キャンバスの題（先頭の行。page の H1 と同じ）
            await px.send({ type: 'syncNodeTextToCanvasTitle', canvasId: 'cx', text: '新しい題\n2 行目' });
            expect(titleOf(cx)).toBe('新しい題');
        } finally { h.dispose(); }
    });

    test('CAA-AC-4: Notes — キャンバスのノードの文字の確定・md のキャンバスのカードの名前の変更で、キャンバスの題も変わる（ツリーへ動かしたとき・タブ・リンクカードの題がそろう）', async () => {
        const note = mkNote('NoteT1');
        ledger(note, [{ id: 'doc', ext: 'md', title: 'Doc' }, { id: 'o1', title: 'O' }]);
        const cvn = writeCanvas(note, 'cvn', { title: '新しいキャンバス' });
        const cvm = writeCanvas(note, 'cvm', { title: '新しいキャンバス' });
        put(path.join(note, 'doc.md'), '# Doc\n\n[[設計]](cvm.canvas)\n');
        const outPath = writeOut(note, 'o1', [node('n1', { text: '設計の図', canvasId: 'cvn' })]);
        const fm = new NotesFileManager(note);
        fm.loadStructure();
        fm.openFile(outPath);
        const { posted, sender } = recorder();
        const platform = platformFor([note]);
        await H.mh.handleNotesMessage({ type: 'syncNodeTextToCanvasTitle', canvasId: 'cvn', text: '設計の図\n下書き' }, fm, sender, platform);
        expect(titleOf(cvn)).toBe('設計の図');
        expect(posted.some((m) => m.type === 'canvasFileChanged' && m.filePath === cvn), 'md の中の絵を描き直させる').toBe(true);
        await H.mh.handleNotesMessage({ type: 'syncCanvasLinkTitle', href: 'cvm.canvas', title: '設計の絵', mdFilePath: path.join(note, 'doc.md') }, fm, sender, platform);
        expect(titleOf(cvm)).toBe('設計の絵');
        // 外へ出る href・形の違う id は書かない
        await H.mh.handleNotesMessage({ type: 'syncCanvasLinkTitle', href: '../x.canvas', title: 'x', mdFilePath: path.join(note, 'doc.md') }, fm, sender, platform);
        await H.mh.handleNotesMessage({ type: 'syncNodeTextToCanvasTitle', canvasId: '../cvm', text: 'x' }, fm, sender, platform);
        expect(titleOf(cvm)).toBe('設計の絵');
        // ツリーに無いまま（台帳は触らない）
        expect(fm.getStructure().items.cvn).toBeUndefined();
    });
});
