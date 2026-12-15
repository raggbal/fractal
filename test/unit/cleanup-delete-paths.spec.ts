/**
 * spec 20261207-1323-cleanup-reference-safety — 削除の経路 × 参照の書き方の表（CRS-AC-4）と、古い置き方の note への canvas（CRS-AC-5）
 *
 * CRS-AC-4: 経路（Move to Other Note の md・.out・canvas、canvas の削除、linkedfd の中の移動、MCP の削除・別の note への移動、
 *   Clean Unused Files）ごとに、参照の書き方の表の 1 行 = 1 つの note（temp dir）を組み、本物の経路を通す。どの行でも
 *     - 残るもの（下の FORMS の書き方）が使っている images/shared.png（行によって名前が違う）は元に残る
 *     - 動かす・消す項目だけが使っていた images/only.png（対照）は OS のゴミ箱へ移る（経路が止まっていないこと）。
 *       数えきれない行（keepsAll — 知らない種類の台帳の項目）は対照も残る（D4）
 *     - ゴミ箱を通らずに消えたファイルが無い（D6 — ゴミ箱の代わりは「移すだけ」の実装。消えたのに移した記録が無い = 完全に消した）
 *   を確かめる（L-20260809-d14 の経路マトリクス）。あわせて: 消す直前に使われたら消さない・ゴミ箱が使えないときは消さずに知らせる・
 *   MCP は消した項目が持っていた物だけを消し、数えきれなければ消さずに理由を返す・linkedfd のリンクの移動・.out の page・添付の移動。
 * CRS-AC-5: canvas を移行していない古い note（_notes_md の形）へ複製・移動しても、移行（planMigration → executePlan → cleanupOldDirs）
 *   で画像・ファイルが消えない。前の版が _notes_md の中に置いた canvas の画像も、移行が note 直下へ救う。
 * CRS-AC-7（2026-12-08 追記）: linkedfd の中の移動で、ゴミ箱が使えないときに動かした本体を完全に消す（ADRL-FVR-2）前の確かめ。本物の経路
 *   （folderViewMove の md・HTML、folderViewMoveIntoMd の md・画像・ファイル・HTML、folderViewMoveFromMd の 📎・サブページ）で、本体を
 *   ゴミ箱へ移そうとした瞬間に移動先の写しを細工する（切る・1 バイト変える・元への symlink にする・消す・元を書き換える）と、元は残って知らせが出る。
 *   細工しなければ今までどおり完全に消して移動になる（リンクを書き換えて写す md・HTML も）。経路からは作れない「写しが元そのもの」
 *   （大文字小文字だけ違う名前・NFD・hard link）と写しの場所が無いときは trashSourceBestEffort に直に渡す。
 *   直す前のコードで落ちることの確かめ方: trashSourceBestEffort の `if (!check.ok) { … return false; }` を外す（細工した行と直に渡す行が落ちる）。
 *   確かめが厳しすぎないこと: verifyMovedCopy を「今の元と今の写しのバイトを比べる」だけにする（書き換えて写す行の「今までどおり」が落ちる）。
 *
 * MCP は bundle（agent-capability/plugin/server/server.mjs — npm run compile）を子プロセスで起動し、FRACTAL_TRASH_DIR（tmp）を
 * ゴミ箱の代わりにする（test/unit/canvas-mcp.spec.ts と同じ経路）。
 *
 * 直す前のコードで落ちることの確かめ方（counterfactual — どのテストも落ちる。表のテストは、その経路の行のどれかが落ちる）:
 *   git archive 77767e5 | tar -x -C /tmp/cdp-head && ln -s $PWD/node_modules /tmp/cdp-head/node_modules
 *   (cd /tmp/cdp-head && node agent-capability/server-src/build.mjs)
 *   CDP_SRC=/tmp/cdp-head/src CDP_MCP_SERVER=/tmp/cdp-head/agent-capability/plugin/server/server.mjs \
 *     npx playwright test test/unit/cleanup-delete-paths.spec.ts
 */
import { test, expect } from '@playwright/test';
import { spawn, ChildProcessWithoutNullStreams } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL, fileURLToPath } from 'url';

const REPO = path.resolve(__dirname, '../..');
const SRC = process.env.CDP_SRC ? path.resolve(process.env.CDP_SRC) : path.join(REPO, 'src');
const SERVER = process.env.CDP_MCP_SERVER
    ? path.resolve(process.env.CDP_MCP_SERVER)
    : path.join(REPO, 'agent-capability', 'plugin', 'server', 'server.mjs');
const FOLD = process.platform === 'darwin' || process.platform === 'win32';
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

// ── 本物のモジュール（vscode だけ差し替える。読み込みの時だけ — 削除は trashImpl / deps で差し込む） ──

const VSCODE_STUB = {
    workspace: { getConfiguration: () => ({ get: () => undefined }), fs: { delete: async () => { throw new Error('use trashImpl'); } }, textDocuments: [] },
    Uri: { file: (p: string) => ({ fsPath: p }), joinPath: () => ({}) },
    commands: { executeCommand: () => { /* noop */ } },
    window: { showErrorMessage: () => { /* noop */ }, showInformationMessage: () => { /* noop */ }, showWarningMessage: async () => undefined },
    env: {}, ViewColumn: {}, EventEmitter: class { event = () => ({ dispose() { /* noop */ } }); fire() { /* noop */ } dispose() { /* noop */ } },
};
function load(rel: string): any {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Module = require('module');
    const orig = Module._load;
    Module._load = function (request: string) {
        if (request === 'vscode') { return VSCODE_STUB; }
        // eslint-disable-next-line prefer-rest-params
        return orig.apply(this, arguments as any);
    };
    try { return require(path.join(SRC, rel)); } finally { Module._load = orig; }
}
const NFM = load('shared/notes-file-manager').NotesFileManager;
const MH = load('shared/notes-message-handler');
const CORE = load('shared/cleanup-core');
const MIG = load('shared/flat-migrate');
const CM = load('shared/canvas-model.js');
/** 正典 note-references（NotesFileManager が使うのと同じ instance — 登録した note の一覧の口を置く） */
const REFS = load('shared/note-references');

// ── fixture ──

const made: string[] = [];
test.afterAll(() => {
    for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* noop */ } }
});
function mkRoot(prefix = 'cdp-'): string {
    const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
    made.push(d);
    return d;
}
function putAt(abs: string, content: string | Buffer = PNG): string {
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
    return abs;
}
const posix = (p: string) => p.split(path.sep).join('/');
const nfc = (s: string) => s.normalize('NFC');

interface LedgerItem { id: string; ext?: string; title?: string; filename?: string }
function writeLedger(dir: string, items: LedgerItem[]): void {
    const map: Record<string, unknown> = {};
    for (const it of items) {
        map[it.id] = { type: 'file', id: it.id, title: it.title ?? it.id, ...(it.ext !== undefined ? { ext: it.ext } : {}), ...(it.filename ? { filename: it.filename } : {}) };
    }
    putAt(path.join(dir, 'outline.note'), JSON.stringify({ version: 1, rootIds: items.map((i) => i.id), items: map }, null, 2));
}
function outJson(id: string, nodes: Record<string, Record<string, unknown>>): string {
    const full: Record<string, unknown> = {};
    for (const [nid, n] of Object.entries(nodes)) {
        full[nid] = { id: nid, parentId: null, children: [], text: nid, tags: [], isPage: false, pageId: null, collapsed: false, checked: null, subtext: '', images: [], filePath: null, ...n };
    }
    return JSON.stringify({ version: 1, title: id, pageDir: '.', imageDir: './images', fileDir: './files', rootIds: Object.keys(nodes), nodes: full }, null, 2);
}
function canvasJson(id: string, items: Array<[string, Record<string, unknown>]>): string {
    const c = CM.createCanvas({ id, title: id });
    let y = 0;
    for (const [type, props] of items) { CM.addItem(c, type, { x: 0, y: (y += 200), ...props }); }
    return CM.serializeCanvas(c);
}

/** 1 行の note（kind 'note'）か linkedfd のフォルダ（kind 'folder'） */
interface Fx {
    kind: 'note' | 'folder';
    /** note のフォルダ、または linkedfd のフォルダ */
    dir: string;
    /** 台帳の項目（note のときだけ書く） */
    items: LedgerItem[];
    /** 残るものが使う実体（dir からの相対） */
    target: string;
    put(rel: string, content?: string | Buffer): string;
}
function mkFx(kind: 'note' | 'folder', dir: string, target: string): Fx {
    const fx: Fx = { kind, dir, items: [], target, put: (rel, content) => putAt(path.join(dir, rel), content) };
    fx.put(target);
    fx.put('images/only.png');
    return fx;
}

// ── 残るものの書き方（参照の書き方の表） ──

function remainingMd(fx: Fx, id: string, body: string): void {
    fx.put(`${id}.md`, `# ${id}\n\n${body}\n`);
    if (fx.kind === 'note') { fx.items.push({ id, ext: 'md', title: id }); }
}
interface Form {
    id: string;
    title: string;
    findings: string;
    /** 残るものが使う実体（既定 images/shared.png） */
    target?: string;
    /** linkedfd（台帳の無いフォルダ）では組めない行 */
    noteOnly?: boolean;
    /** 数えきれない（D4）— 対照（only.png）も残す */
    keepsAll?: boolean;
    skip?: () => string | false;
    add(fx: Fx): void;
}
const FORMS: Form[] = [
    {
        id: 'html-img', title: '残る md の生の HTML <img src … width>', findings: 'CEN-06 M1 / CU-11',
        add: (fx) => remainingMd(fx, 'keep', `<img src="${fx.target}" width="240">`),
    },
    {
        id: 'refdef', title: '参照スタイル ![fig][r] と [r]: …', findings: 'CU-11 / CU-12 / CEN-10',
        add: (fx) => remainingMd(fx, 'keep', `![fig][r]\n\n[r]: ${fx.target}`),
    },
    {
        id: 'abs', title: 'note（フォルダ）の中を指す絶対パス', findings: 'CU-11 / CEN-08 / CU-07',
        add: (fx) => remainingMd(fx, 'keep', `![](${posix(path.join(fx.dir, fx.target))})`),
    },
    {
        id: 'pct', target: 'images/my pic.png', title: '%xx の書き方（動かす md は my pic.png、残る md は my%20pic.png）', findings: 'CU-05 / CEN-08 / CU-07',
        add: (fx) => remainingMd(fx, 'keep', '![](images/my%20pic.png)'),
    },
    {
        id: 'subdir', title: 'md からたどる sub/x.md の ../images/…', findings: 'CV-4 (b) / NEW-1',
        add: (fx) => { remainingMd(fx, 'keep', '[[Sub]](sub/x.md)'); fx.put('sub/x.md', `# x\n\n![](../${fx.target})\n`); },
    },
    {
        id: 'link-img', title: 'リンクの中の画像 [![a](…)](https://…)', findings: 'RN-1',
        add: (fx) => remainingMd(fx, 'keep', `[![a](${fx.target})](https://example.com/)`),
    },
    {
        id: 'case', title: '大文字小文字だけ違う書き方（Images/SHARED.png）', findings: 'CEN-09 / CU-08 / CV-7',
        skip: () => (!FOLD ? '大文字小文字を区別するファイルシステムでは別のファイル' : false),
        add: (fx) => remainingMd(fx, 'keep', `![](${fx.target.replace('images/shared', 'Images/SHARED')})`),
    },
    {
        id: 'canvas', title: '残る canvas の画像', findings: 'CV-1（linkedfd）/ CV-4',
        add: (fx) => {
            fx.put('keepcv.canvas', canvasJson('keepcv', [['image', { src: fx.target }]]));
            if (fx.kind === 'note') { fx.items.push({ id: 'keepcv', ext: 'canvas' }); }
        },
    },
    {
        id: 'out', title: '残る .out の node.images', findings: 'CV-1（linkedfd）',
        add: (fx) => {
            fx.put('keepout.out', outJson('keepout', { k1: { images: [fx.target] } }));
            if (fx.kind === 'note') { fx.items.push({ id: 'keepout' }); }
        },
    },
    {
        id: 'canvas-next', title: '新しい version の canvas（items が object・src が object）', findings: 'CV-2 / CV-10 / CU-13',
        add: (fx) => {
            fx.put('nextcv.canvas', JSON.stringify({ version: 99, id: 'nextcv', items: { k1: { type: 'image', src: { path: fx.target } } } }));
            if (fx.kind === 'note') { fx.items.push({ id: 'nextcv', ext: 'canvas' }); }
        },
    },
    {
        id: 'html-attach', title: '残る HTML（ツリーの添付）の <img>', findings: 'D5（今までも数えた — 対照）',
        add: (fx) => {
            fx.put('files/page.html', `<html><body><img src="../${fx.target}"></body></html>`);
            if (fx.kind === 'note') { fx.items.push({ id: 'pg', ext: 'file', filename: 'page.html' }); }
        },
    },
    {
        id: 'unknown-kind', noteOnly: true, keepsAll: true, title: 'この版が知らない種類の台帳の項目（数えきれない — 何も消さない）', findings: 'CV-4 (a) / AC-5 / D4',
        add: (fx) => { fx.items.push({ id: 'u1', ext: 'board3', title: 'future' }); fx.put('u1.board3', JSON.stringify({ media: fx.target })); },
    },
];

// ── ゴミ箱（移すだけ — 完全に消したかを確かめられる） ──

interface TrashLog { dir: string; moved: string[] }
let prevTrashImpl: unknown = null;
test.beforeEach(() => { prevTrashImpl = NFM.trashImpl; });
test.afterEach(() => { NFM.trashImpl = prevTrashImpl; });

function installTrash(root: string, onTrash?: (abs: string) => void): TrashLog {
    const log: TrashLog = { dir: path.join(root, '.TRASH'), moved: [] };
    fs.mkdirSync(log.dir, { recursive: true });
    NFM.trashImpl = async (abs: string) => {
        if (onTrash) { onTrash(path.resolve(abs)); }
        log.moved.push(path.resolve(abs));
        fs.renameSync(abs, path.join(log.dir, `${log.moved.length}-${path.basename(abs)}`));
    };
    return log;
}
function listFiles(dir: string): string[] {
    const out: string[] = [];
    const walk = (d: string) => {
        let ents: fs.Dirent[] = [];
        try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
        for (const e of ents) {
            if (e.name === '.TRASH') { continue; }
            const abs = path.join(d, e.name);
            if (e.isDirectory()) { walk(abs); } else { out.push(abs); }
        }
    };
    walk(dir);
    return out;
}
/** 前にあったファイルのうち、今は無く、ゴミ箱へ移した記録も無いもの（= 完全に消した） */
function permanentlyDeleted(before: string[], trashed: string[]): string[] {
    const t = trashed.map((p) => path.resolve(p));
    return before.filter((p) => !fs.existsSync(p) && !t.some((x) => p === x || p.startsWith(x + path.sep)));
}
const exists = (fx: Fx, rel: string) => fs.existsSync(path.join(fx.dir, rel));

/** 1 行の結果を確かめる（soft — 表の全部の行を出す） */
function expectRow(label: string, fx: Fx, form: Form, before: string[], trashed: string[], opts?: { onlyIsCandidate?: boolean }): void {
    expect.soft(exists(fx, fx.target), `${label}: 残るものが使う ${fx.target} を消した`).toBe(true);
    expect.soft(permanentlyDeleted(before, trashed).map((p) => posix(path.relative(fx.dir, p))), `${label}: ゴミ箱を通らずに消えたファイル`).toEqual([]);
    const only = path.join(fx.dir, 'images', 'only.png');
    if (opts?.onlyIsCandidate === false) { return; }
    if (form.keepsAll) {
        expect.soft(fs.existsSync(only), `${label}: 数えきれない note で images/only.png を消した`).toBe(true);
    } else {
        expect.soft(trashed.map((p) => path.resolve(p)), `${label}: 項目だけが使っていた images/only.png がゴミ箱へ移っていない（経路が止まった？）`).toContain(only);
    }
}

function formsFor(kind: 'note' | 'folder'): Form[] {
    return FORMS.filter((f) => !(kind === 'folder' && f.noteOnly) && !(f.skip && f.skip()));
}

/** note を組む: subject（動かす・消す項目）+ 行の書き方 */
function buildNoteRow(root: string, name: string, form: Form, subject: (fx: Fx) => void): Fx {
    const dir = path.join(root, name);
    fs.mkdirSync(dir, { recursive: true });
    const fx = mkFx('note', dir, form.target ?? 'images/shared.png');
    subject(fx);
    form.add(fx);
    writeLedger(dir, fx.items);
    return fx;
}
function emptyNote(root: string, name: string): string {
    const dir = path.join(root, name);
    writeLedger(dir, []);
    return dir;
}

// 動かす・消す項目（どれも target と images/only.png を、今までも数えた書き方で使う）
const SUBJECT_MD = (fx: Fx) => { fx.put('mover.md', `# Mover\n\n![](${fx.target})\n\n![](images/only.png)\n`); fx.items.push({ id: 'mover', ext: 'md', title: 'Mover' }); };
const SUBJECT_OUT = (fx: Fx) => { fx.put('mvout.out', outJson('mvout', { n1: { images: [fx.target, 'images/only.png'] } })); fx.items.push({ id: 'mvout', title: 'MvOut' }); };
const SUBJECT_CANVAS = (fx: Fx) => {
    fx.put('mvcv.canvas', canvasJson('mvcv', [['image', { src: fx.target }], ['image', { src: 'images/only.png' }]]));
    fx.items.push({ id: 'mvcv', ext: 'canvas', title: 'MvCv' });
};

// ═══════════════════════════════════════════════════════════════════════════
// CRS-AC-4 経路 × 参照の書き方（host の経路 — NotesFileManager / notes-message-handler）
// ═══════════════════════════════════════════════════════════════════════════

interface HostPath {
    id: string;
    title: string;
    findings: string;
    subject: (fx: Fx) => void;
    run(fx: Fx, root: string): Promise<void>;
    /** 移動先に写しがあるか（移動の経路） */
    dstOf?: (fx: Fx) => string;
}
const HOST_PATHS: HostPath[] = [
    {
        id: 'move-md', title: 'Move to Other Note（md）', findings: 'CEN-06 / CU-11', subject: SUBJECT_MD,
        run: async (fx, root) => {
            const fm = new NFM(fx.dir); fm.loadStructure();
            expect(await fm.moveFileItemToOtherNote('mover', emptyNote(root, 'dst-' + path.basename(fx.dir)))).toBeTruthy();
        },
    },
    {
        id: 'move-out', title: 'Move to Other Note（.out の node の画像）', findings: 'CEN-06 / CU-11', subject: SUBJECT_OUT,
        run: async (fx, root) => {
            const fm = new NFM(fx.dir); fm.loadStructure();
            expect(await fm.moveFileItemToOtherNote('mvout', emptyNote(root, 'dst-' + path.basename(fx.dir)))).toBeTruthy();
        },
    },
    {
        id: 'move-canvas', title: 'Move to Other Note（canvas）', findings: 'CEN-06 / CV-4 / CV-2 M1', subject: SUBJECT_CANVAS,
        run: async (fx, root) => {
            const fm = new NFM(fx.dir); fm.loadStructure();
            expect(await fm.moveFileItemToOtherNote('mvcv', emptyNote(root, 'dst-' + path.basename(fx.dir)))).toBeTruthy();
        },
    },
    {
        id: 'delete-canvas', title: 'canvas の削除', findings: 'CV-4 / CEN-06 M2 / CV-2 D3', subject: SUBJECT_CANVAS,
        run: async (fx) => {
            const fm = new NFM(fx.dir); fm.loadStructure();
            await fm.deleteFile(path.join(fx.dir, 'mvcv.canvas'));
            expect(fs.existsSync(path.join(fx.dir, 'mvcv.canvas'))).toBe(false);
        },
    },
];

for (const hp of HOST_PATHS) {
    test(`CRS-AC-4 ${hp.title}: 残るものがどの書き方で使っていても消さない（ゴミ箱だけ・項目だけが使っていた物はゴミ箱へ — ${hp.findings}）`, async () => {
        for (const form of formsFor('note')) {
            const root = mkRoot(`cdp-${hp.id}-${form.id}-`);
            const fx = buildNoteRow(root, 'note', form, hp.subject);
            const before = listFiles(fx.dir);
            const trash = installTrash(root);
            await hp.run(fx, root);
            expectRow(`${hp.id} × ${form.id}（${form.title} — ${form.findings}）`, fx, form, before, trash.moved);
        }
    });
}

test('CRS-AC-4 Move to Other Note: 動かす md のサブページを、残る canvas のカード・md と .out の In-App リンクが指していれば元に残す（copy-fallback — CEN-06 M3 / CU-10）', async () => {
    const variants: Array<{ id: string; add: (fx: Fx) => void }> = [
        { id: 'canvas-card', add: (fx) => { fx.put('keepcv.canvas', canvasJson('keepcv', [['link', { link: 'fractal://note/note/md/meeting' }]])); fx.items.push({ id: 'keepcv', ext: 'canvas' }); } },
        { id: 'md-inapp', add: (fx) => remainingMd(fx, 'keep', '[会議](fractal://note/note/md/meeting)') },
        { id: 'out-text', add: (fx) => { fx.put('keepout.out', outJson('keepout', { k1: { text: '見る: fractal://note/note/md/meeting' } })); fx.items.push({ id: 'keepout' }); } },
    ];
    for (const v of variants) {
        const root = mkRoot(`cdp-subpage-${v.id}-`);
        const dir = path.join(root, 'note');
        const fx = mkFx('note', dir, 'images/shared.png');
        fx.put('parent.md', '# Parent\n\n[[Meeting]](meeting.md)\n');
        fx.items.push({ id: 'parent', ext: 'md', title: 'Parent' });
        fx.put('meeting.md', '# Meeting\n\n![](images/meeting.png)\n');
        fx.put('images/meeting.png');
        v.add(fx);
        writeLedger(dir, fx.items);
        const before = listFiles(dir);
        const trash = installTrash(root);
        const fm = new NFM(dir); fm.loadStructure();
        const dst = emptyNote(root, 'dst');
        expect(await fm.moveFileItemToOtherNote('parent', dst)).toBeTruthy();
        expect.soft(fs.existsSync(path.join(dir, 'meeting.md')), `${v.id}: 残るものが指すサブページを元から消した`).toBe(true);
        expect.soft(fs.existsSync(path.join(dir, 'images', 'meeting.png')), `${v.id}: 残るサブページの画像を消した`).toBe(true);
        expect.soft(fs.readdirSync(dst).filter((n) => n.endsWith('.md')).length, `${v.id}: 移動先にサブページの写しが無い`).toBe(2);
        expect.soft(trash.moved, `${v.id}: 動かした md がゴミ箱へ移っていない`).toContain(path.join(dir, 'parent.md'));
        expect.soft(permanentlyDeleted(before, trash.moved), `${v.id}: ゴミ箱を通らずに消えた`).toEqual([]);
    }
});

test('CRS-AC-4 Move to Other Note: 消す直前に使われたもの（後始末の途中で別の文書が足した参照）は消さない（D6 / GEN-3 の移動版）', async () => {
    const root = mkRoot('cdp-late-');
    const fx = buildNoteRow(root, 'note', FORMS[0], SUBJECT_MD);
    const before = listFiles(fx.dir);
    // 動かす md をゴミ箱へ移した瞬間に、別のウィンドウ・エージェントが only.png を使う md を保存した（同期・保存待ちの書き込み）
    const trash = installTrash(root, (abs) => {
        if (abs === path.join(fx.dir, 'mover.md')) { fs.writeFileSync(path.join(fx.dir, 'late.md'), '# Late\n\n![](images/only.png)\n'); }
    });
    const fm = new NFM(fx.dir); fm.loadStructure();
    expect(await fm.moveFileItemToOtherNote('mover', emptyNote(root, 'dst'))).toBeTruthy();
    expect(trash.moved, '動かした md はゴミ箱へ').toContain(path.join(fx.dir, 'mover.md'));
    expect(exists(fx, 'images/only.png'), '消す直前に使われた only.png を消した').toBe(true);
    expect(permanentlyDeleted(before, trash.moved)).toEqual([]);
});

test('CRS-AC-4 Move to Other Note: ゴミ箱が使えないときは消さずに残し（移動は複製になる）、そのことを返す（D6 — 完全に消さない）', async () => {
    for (const subj of [{ id: 'mover', build: SUBJECT_MD }, { id: 'mvout', build: SUBJECT_OUT }, { id: 'mvcv', build: SUBJECT_CANVAS }]) {
        const root = mkRoot(`cdp-notrash-${subj.id}-`);
        const fx = buildNoteRow(root, 'note', FORMS[0], subj.build);
        const before = listFiles(fx.dir);
        NFM.trashImpl = async () => { throw new Error('ENOTSUP: this file system has no trash (simulated VS Code server)'); };
        const fm = new NFM(fx.dir); fm.loadStructure();
        const dst = emptyNote(root, 'dst');
        const report = { trashed: [] as string[], kept: [] as unknown[], failed: [] as unknown[], problems: [] as unknown[], subjectKept: false };
        const newId = await fm.moveFileItemToOtherNote(subj.id, dst, { report });
        expect.soft(newId, `${subj.id}: 移動先に写しが無い`).toBeTruthy();
        expect.soft(before.filter((p) => !fs.existsSync(p)).map((p) => posix(path.relative(fx.dir, p))), `${subj.id}: ゴミ箱が使えないのに元を消した`).toEqual([]);
        expect.soft(Object.keys(JSON.parse(fs.readFileSync(path.join(fx.dir, 'outline.note'), 'utf8')).items), `${subj.id}: 元の台帳から外した（元の実体は残っている）`).toContain(subj.id);
        expect.soft(report.subjectKept, `${subj.id}: 元を残したことを返していない（呼ぶ側が知らせられない）`).toBe(true);
    }
});

test('CRS-AC-4 Move to Other Note（ツリーの添付）: 実体を 📎 の無いリンク・canvas のカード・ほかの添付の項目が使っていれば元に残す（RN-2 / CV-3 の移動版）', async () => {
    const variants: Array<{ id: string; add: (fx: Fx) => void }> = [
        { id: 'md-plain-link', add: (fx) => remainingMd(fx, 'keep', '[仕様](files/spec.pdf)') },
        { id: 'canvas-card', add: (fx) => { fx.put('keepcv.canvas', canvasJson('keepcv', [['file', { src: 'files/spec.pdf', name: 'spec.pdf' }]])); fx.items.push({ id: 'keepcv', ext: 'canvas' }); } },
        { id: 'html-href', add: (fx) => remainingMd(fx, 'keep', '<a href="files/spec.pdf">仕様</a>') },
    ];
    for (const v of variants) {
        const root = mkRoot(`cdp-treefile-${v.id}-`);
        const dir = path.join(root, 'note');
        const fx = mkFx('note', dir, 'images/shared.png');
        fx.put('files/spec.pdf', 'PDF');
        fx.items.push({ id: 'att', ext: 'file', filename: 'spec.pdf', title: 'spec.pdf' });
        v.add(fx);
        writeLedger(dir, fx.items);
        const trash = installTrash(root);
        const fm = new NFM(dir); fm.loadStructure();
        const dst = emptyNote(root, 'dst');
        expect(await fm.moveFileItemToOtherNote('att', dst)).toBeTruthy();
        expect.soft(fs.existsSync(path.join(dir, 'files', 'spec.pdf')), `${v.id}: 残るものが使う添付の実体を元から消した`).toBe(true);
        expect.soft(fs.existsSync(path.join(dst, 'files', 'spec.pdf')), `${v.id}: 移動先に写しが無い`).toBe(true);
        expect.soft(trash.moved, `${v.id}`).toEqual([]);
    }
    // 対照: どこからも使われていない添付は元からゴミ箱へ（移動）
    const root = mkRoot('cdp-treefile-control-');
    const dir = path.join(root, 'note');
    const fx = mkFx('note', dir, 'images/shared.png');
    fx.put('files/spec.pdf', 'PDF');
    fx.items.push({ id: 'att', ext: 'file', filename: 'spec.pdf', title: 'spec.pdf' });
    writeLedger(dir, fx.items);
    const trash = installTrash(root);
    const fm = new NFM(dir); fm.loadStructure();
    expect(await fm.moveFileItemToOtherNote('att', emptyNote(root, 'dst'))).toBeTruthy();
    expect(trash.moved).toEqual([path.join(dir, 'files', 'spec.pdf')]);
});

test('CRS-AC-4 .out の削除: page md をほかの .out の node・md の In-App リンクが使っていれば消さない（使っていない page md はゴミ箱へ）', async () => {
    const root = mkRoot('cdp-outdel-');
    const dir = path.join(root, 'note');
    const fx = mkFx('note', dir, 'images/shared.png');
    fx.put('gone.out', outJson('gone', { a: { isPage: true, pageId: 'pshared' }, b: { isPage: true, pageId: 'plinked' }, c: { isPage: true, pageId: 'ponly' } }));
    fx.items.push({ id: 'gone' });
    for (const p of ['pshared', 'plinked', 'ponly']) { fx.put(`${p}.md`, `# ${p}\n`); }
    fx.put('other.out', outJson('other', { x: { isPage: true, pageId: 'pshared' } }));
    fx.items.push({ id: 'other' });
    remainingMd(fx, 'keep', '[ページ](fractal://note/note/md/plinked)');
    writeLedger(dir, fx.items);
    const before = listFiles(dir);
    const trash = installTrash(root);
    const fm = new NFM(dir); fm.loadStructure();
    await fm.deleteFile(path.join(dir, 'gone.out'));
    expect(fs.existsSync(path.join(dir, 'gone.out'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'pshared.md')), 'ほかの .out の node が使う page md を消した').toBe(true);
    expect(fs.existsSync(path.join(dir, 'plinked.md')), 'In-App リンクが指す page md を消した').toBe(true);
    expect(trash.moved).toEqual([path.join(dir, 'gone.out'), path.join(dir, 'ponly.md')]);
    expect(permanentlyDeleted(before, trash.moved)).toEqual([]);
});

/** 条件が満たされるまで待つ（ms を過ぎたら throw） */
async function waitUntil(cond: () => boolean, ms = 10000): Promise<void> {
    const t0 = Date.now();
    while (!cond()) {
        if (Date.now() - t0 > ms) { throw new Error(`timed out after ${ms} ms`); }
        await new Promise((r) => setTimeout(r, 5));
    }
}

/**
 * ほかの登録した note からの参照の表（RN-4 / CU-12）: note B の canvas・.out・md 項目を、note A の md が `../NoteB/images/…`・
 * In-App リンク（page・md）で使う。対照（only-*）は B の中の項目だけが使う
 */
function crossNoteFixture(root: string): { A: string; B: string; C: string } {
    const A = path.join(root, 'NoteA');
    const B = path.join(root, 'NoteB');
    const C = path.join(root, 'NoteC');
    putAt(path.join(B, 'board.canvas'), canvasJson('board', [['image', { src: 'images/board.png' }], ['image', { src: 'images/only-board.png' }]]));
    putAt(path.join(B, 'images', 'board.png')); putAt(path.join(B, 'images', 'only-board.png'));
    putAt(path.join(B, 'plan.out'), outJson('plan', { n1: { isPage: true, pageId: 'pg1' }, n2: { isPage: true, pageId: 'pgonly' } }));
    putAt(path.join(B, 'pg1.md'), '# pg1\n'); putAt(path.join(B, 'pgonly.md'), '# pgonly\n');
    putAt(path.join(B, 'parent.md'), '# Parent\n\n[[Spec]](spec.md)\n\n[[Only]](only.md)\n');
    putAt(path.join(B, 'spec.md'), '# Spec\n\n![](images/spec.png)\n'); putAt(path.join(B, 'images', 'spec.png'));
    putAt(path.join(B, 'only.md'), '# Only\n\n![](images/onlysub.png)\n'); putAt(path.join(B, 'images', 'onlysub.png'));
    writeLedger(B, [{ id: 'board', ext: 'canvas', title: 'Board' }, { id: 'plan', title: 'Plan' }, { id: 'parent', ext: 'md', title: 'Parent' }]);
    putAt(path.join(A, 'a1.md'), '# A\n\n![](../NoteB/images/board.png)\n\n[Plan page](fractal://note/NoteB/plan/page/pg1)\n\n[Spec](fractal://note/NoteB/md/spec)\n');
    writeLedger(A, [{ id: 'a1', ext: 'md', title: 'A' }]);
    writeLedger(C, []);
    return { A, B, C };
}

test('CRS-AC-4 削除の経路 × ほかの登録した note からの参照: canvas の削除・.out の削除・Move to Other Note は、ほかの note が ../ のパス・In-App リンクで使うものを消さない（RN-4 / CU-12 — D1 / D3）', async () => {
    const root = mkRoot('cdp-xnote-');
    const { A, B, C } = crossNoteFixture(root);
    const before = listFiles(B);
    const trash = installTrash(root);
    // 拡張機能・Electron・MCP が起動時に置く口（登録した note の一覧）
    const prev = typeof REFS.setRegisteredNotesProvider === 'function' ? REFS.setRegisteredNotesProvider(() => [A, B, C]) : null;
    try {
        const fm = new NFM(B); fm.loadStructure();
        await fm.deleteFile(path.join(B, 'board.canvas'));
        await fm.deleteFile(path.join(B, 'plan.out'));
        expect(await fm.moveFileItemToOtherNote('parent', C)).toBeTruthy();
    } finally {
        if (typeof REFS.setRegisteredNotesProvider === 'function') { REFS.setRegisteredNotesProvider(prev); }
    }
    for (const rel of ['images/board.png', 'pg1.md', 'spec.md', 'images/spec.png']) {
        expect.soft(fs.existsSync(path.join(B, rel)), `${rel} is used from NoteA but was removed from NoteB`).toBe(true);
    }
    const trashed = trash.moved.map((p) => posix(path.relative(B, p))).sort();
    expect.soft(trashed, 'only the items themselves and what nothing uses any more').toEqual(
        ['board.canvas', 'images/only-board.png', 'images/onlysub.png', 'only.md', 'parent.md', 'pgonly.md', 'plan.out'].sort());
    expect.soft(permanentlyDeleted(before, trash.moved)).toEqual([]);
    expect.soft(fs.readdirSync(C).filter((n) => n.endsWith('.md')).length, 'the moved md and its subpages are in NoteC').toBe(3);
});

test('CRS-AC-4 削除の経路 × symlink: images/・files/ が共有のフォルダへの symlink の note で、Move to Other Note・canvas の削除は共有のフォルダの本物をゴミ箱へ移さない（GEN-2 / D5）', async () => {
    test.skip(process.platform === 'win32', 'symlink needs privileges on Windows');
    const root = mkRoot('cdp-gen2-');
    const shared = path.join(root, 'Shared');
    putAt(path.join(shared, 'images', 'logo.png')); putAt(path.join(shared, 'images', 'cv-only.png'));
    putAt(path.join(shared, 'files', 'contract.pdf'), 'PDF');
    const A = path.join(root, 'NoteA');
    const B = path.join(root, 'NoteB');
    for (const n of [A, B]) {
        fs.mkdirSync(n, { recursive: true });
        fs.symlinkSync('../Shared/images', path.join(n, 'images'));
        fs.symlinkSync('../Shared/files', path.join(n, 'files'));
    }
    // NoteB も同じ実体を使う（md とツリーの添付）
    putAt(path.join(B, 'b.md'), '# B\n\n![](images/logo.png)\n');
    writeLedger(B, [{ id: 'b', ext: 'md', title: 'B' }, { id: 'f1', ext: 'file', filename: 'contract.pdf', title: 'contract.pdf' }]);
    putAt(path.join(A, 'm.md'), '# M\n\n![](images/logo.png)\n\n[📎 contract.pdf](files/contract.pdf)\n');
    putAt(path.join(A, 'cv.canvas'), canvasJson('cv', [['image', { src: 'images/logo.png' }], ['image', { src: 'images/cv-only.png' }]]));
    writeLedger(A, [{ id: 'm', ext: 'md', title: 'M' }, { id: 'cv', ext: 'canvas', title: 'CV' }]);
    const C = emptyNote(root, 'NoteC');
    const trash = installTrash(root);
    const fm = new NFM(A); fm.loadStructure();
    const report = { trashed: [] as string[], kept: [] as Array<{ absPath: string; reason: string }>, failed: [] as unknown[], problems: [] as unknown[], subjectKept: false };
    expect(await fm.moveFileItemToOtherNote('m', C, { report })).toBeTruthy();
    await fm.deleteFile(path.join(A, 'cv.canvas'));
    for (const rel of ['images/logo.png', 'images/cv-only.png', 'files/contract.pdf']) {
        expect.soft(fs.existsSync(path.join(shared, rel)), `Shared/${rel} (the real file behind the symlink) was moved to the trash`).toBe(true);
    }
    expect.soft(trash.moved.map((p) => path.basename(p)).sort(), 'only the items themselves').toEqual(['cv.canvas', 'm.md']);
    expect.soft(fs.existsSync(path.join(C, 'images', 'logo.png')) && fs.existsSync(path.join(C, 'files', 'contract.pdf')), 'NoteC has its own copies').toBe(true);
    expect.soft(report.kept.filter((k) => k.reason === 'outside').map((k) => path.basename(k.absPath)).sort()).toEqual(['contract.pdf', 'logo.png']);
});

// ═══════════════════════════════════════════════════════════════════════════
// CRS-AC-4 linkedfd の中の移動（folderViewMove — フォルダビューの D&D）
// ═══════════════════════════════════════════════════════════════════════════

interface FvEnv { fm: any; linkId: string; trashed: string[]; permanent: string[]; errors: string[]; deps: any; sender: any }
/** beforeTrash = ゴミ箱へ移そうとした瞬間（ゴミ箱が使えないなら完全に消すかを決める直前）に呼ぶ（CRS-AC-7 が移動先を細工する） */
function fvEnv(root: string, linked: string, opts?: { trashWorks?: boolean; beforeTrash?: (abs: string) => void }): FvEnv {
    const note = path.join(root, 'Note');
    fs.mkdirSync(note, { recursive: true });
    const fm = new NFM(note);
    fm.loadStructure();
    const linkId = fm.registerFolderLink(linked);
    const env: FvEnv = { fm, linkId, trashed: [], permanent: [], errors: [], deps: null, sender: { postMessage: () => { /* noop */ } } };
    const trashDir = path.join(root, '.TRASH');
    fs.mkdirSync(trashDir, { recursive: true });
    env.deps = {
        showErrorMessage: (m: string) => { env.errors.push(m); },
        showInformationMessage: () => { /* noop */ },
        t: () => undefined,
        toDisplayUri: (p: string) => p,
        trashDelete: async (abs: string) => {
            if (opts?.beforeTrash) { opts.beforeTrash(path.resolve(abs)); }
            if (opts?.trashWorks === false) { throw new Error('ENOTSUP: trash unavailable (simulated VS Code server)'); }
            env.trashed.push(path.resolve(abs));
            fs.renameSync(abs, path.join(trashDir, `${env.trashed.length}-${path.basename(abs)}`));
        },
        // FR-FLV-34 / ADRL-FVR-2: 移動した本体（写しを確かめた md）だけが使う完全削除（ゴミ箱が無い環境）
        deleteFile: async (abs: string) => { env.permanent.push(path.resolve(abs)); fs.rmSync(abs, { force: true }); },
        renameFs: (a: string, b: string) => fs.renameSync(a, b),
    };
    return env;
}

test('CRS-AC-4 linkedfd の中の md の移動: 同じフォルダの残るもの（md の書き方・canvas・.out・HTML）が使う画像は消さない（CV-1）', async () => {
    for (const form of formsFor('folder')) {
        const root = mkRoot(`cdp-fv-${form.id}-`);
        const linked = path.join(root, 'Linked');
        const fx = mkFx('folder', linked, form.target ?? 'images/shared.png');
        fx.put('doc.md', `# doc\n\n![](${fx.target})\n\n![](images/only.png)\n`);
        fs.mkdirSync(path.join(linked, 'dst'), { recursive: true });
        form.add(fx);
        const before = listFiles(linked);
        const env = fvEnv(root, linked);
        expect(await MH.folderViewMove(env.fm, env.linkId, 'doc.md', 'dst', env.deps, env.sender, env.deps)).toBe(true);
        const label = `linkedfd × ${form.id}（${form.title} — ${form.findings}）`;
        expect.soft(fs.existsSync(path.join(linked, 'doc.md')), `${label}: 動かした md が元に残った`).toBe(false);
        expectRow(label, fx, form, before, env.trashed);
        expect.soft(env.permanent, `${label}: 完全に消した`).toEqual([]);
    }
});

test('CRS-AC-4 linkedfd の中の md の移動: ゴミ箱が使えないとき、同じフォルダの canvas・.out が使う画像も、md だけが使う画像も完全には消さない（CV-1 notrash / D6）', async () => {
    const root = mkRoot('cdp-fv-notrash-');
    const linked = path.join(root, 'Linked');
    const fx = mkFx('folder', linked, 'images/shared.png');
    fx.put('images/outimg.png');
    fx.put('doc.md', '# doc\n\n![](images/shared.png)\n\n![](images/outimg.png)\n\n![](images/only.png)\n');
    fx.put('board.canvas', canvasJson('board', [['image', { src: 'images/shared.png' }]]));
    fx.put('plan.out', outJson('plan', { n1: { images: ['images/outimg.png'] } }));
    fs.mkdirSync(path.join(linked, 'sub'), { recursive: true });
    const env = fvEnv(root, linked, { trashWorks: false });
    expect(await MH.folderViewMove(env.fm, env.linkId, 'doc.md', 'sub', env.deps, env.sender, env.deps)).toBe(true);
    for (const rel of ['images/shared.png', 'images/outimg.png', 'images/only.png']) {
        expect.soft(fs.existsSync(path.join(linked, rel)), `${rel} を完全に消した`).toBe(true);
    }
    // 動かした md 本体だけは ADRL-FVR-2 どおり（移動先に写しを確かめた本体 — ゴミ箱が無い環境では完全に消して移動を成り立たせる）
    expect(env.permanent).toEqual([path.join(linked, 'doc.md')]);
    expect(env.errors.length, 'ゴミ箱へ移せなかった画像を知らせていない').toBeGreaterThanOrEqual(1);
});

test('CRS-AC-4 linkedfd: md の 📎 リンクをフォルダへ動かしても、同じフォルダの canvas のカード・ほかの md が使う実体は元に残す（mdAnchorSource）', async () => {
    const variants: Array<{ id: string; add: (fx: Fx) => void }> = [
        { id: 'canvas-card', add: (fx) => fx.put('board.canvas', canvasJson('board', [['file', { src: 'files/spec.pdf', name: 'spec.pdf' }]])) },
        { id: 'other-md', add: (fx) => fx.put('other.md', '# other\n\n<a href="files/spec.pdf">spec</a>\n') },
    ];
    for (const v of variants) {
        const root = mkRoot(`cdp-fv-anchor-${v.id}-`);
        const linked = path.join(root, 'Linked');
        const fx = mkFx('folder', linked, 'images/shared.png');
        fx.put('files/spec.pdf', 'PDF');
        fx.put('doc.md', '# doc\n\n[📎 spec.pdf](files/spec.pdf)\n');
        fs.mkdirSync(path.join(linked, 'dst'), { recursive: true });
        v.add(fx);
        const env = fvEnv(root, linked);
        expect(await MH.folderViewMoveFromMd(env.fm, env.linkId, 'dst', { href: 'files/spec.pdf', sourceMdPath: path.join(linked, 'doc.md') }, env.deps, env.sender)).toBe(true);
        expect.soft(fs.existsSync(path.join(linked, 'dst', 'spec.pdf')), `${v.id}: 移動先に写しが無い`).toBe(true);
        expect.soft(fs.existsSync(path.join(linked, 'files', 'spec.pdf')), `${v.id}: 残るものが使う実体を消した`).toBe(true);
        expect.soft(env.trashed.concat(env.permanent), `${v.id}`).toEqual([]);
    }
});

// ═══════════════════════════════════════════════════════════════════════════
// CRS-AC-4 MCP（bundle を子プロセスで — fractal_tree delete / move-to-note、fractal_modify）
// ═══════════════════════════════════════════════════════════════════════════

class Client {
    private proc: ChildProcessWithoutNullStreams;
    private buf = '';
    private nextId = 1;
    private waiting = new Map<number, (msg: any) => void>();
    constructor(trashDir: string, extraEnv: Record<string, string> = {}) {
        this.proc = spawn(process.execPath, [SERVER], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, FRACTAL_TRASH_DIR: trashDir, ...extraEnv } });
        this.proc.stdout.setEncoding('utf-8');
        this.proc.stdout.on('data', (chunk: string) => {
            this.buf += chunk;
            let nl: number;
            while ((nl = this.buf.indexOf('\n')) >= 0) {
                const line = this.buf.slice(0, nl);
                this.buf = this.buf.slice(nl + 1);
                const msg = JSON.parse(line);
                const cb = this.waiting.get(msg.id);
                if (cb) { this.waiting.delete(msg.id); cb(msg); }
            }
        });
    }
    request(method: string, params?: object): Promise<any> {
        const id = this.nextId++;
        return new Promise((resolve) => {
            this.waiting.set(id, resolve);
            this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
        });
    }
    async init(): Promise<void> {
        await this.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
        this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    }
    async ok(name: string, args: object): Promise<any> {
        const r = await this.request('tools/call', { name, arguments: args });
        const text = r.error ? String(r.error.message) : (r.result.content || []).map((x: any) => x.text).join('\n');
        expect(!r.error && !r.result.isError, `${name} ${JSON.stringify(args)} → ${text}`).toBe(true);
        return JSON.parse(text);
    }
    close(): void { this.proc.stdin.end(); this.proc.kill(); }
}

test.describe('CRS-AC-4 MCP', () => {
    let mcpRoot: string;
    let trashDir: string;
    let c: Client;
    test.beforeEach(async () => {
        expect(fs.existsSync(SERVER), 'plugin/server/server.mjs が無い（npm run compile か node agent-capability/server-src/build.mjs）').toBe(true);
        mcpRoot = mkRoot('cdp-mcp-');
        trashDir = path.join(mcpRoot, '.MCPTRASH');
        c = new Client(trashDir);
        await c.init();
    });
    test.afterEach(() => c.close());

    /** MCP の結果から: ゴミ箱へ移したもの（trashed）・ゴミ箱を通らずに消えたもの（removed） */
    function mcpRow(label: string, fx: Fx, form: Form, before: string[], r: any): void {
        expect.soft(r.removed ?? [], `${label}: ゴミ箱を通らずに消した`).toEqual([]);
        expectRow(label, fx, form, before, r.trashed ?? []);
    }

    test('CRS-AC-4 MCP fractal_tree delete（md の項目）: 残るものがどの書き方で使っていても、新しい孤児として自動でゴミ箱へ移さない（CU-05）', async () => {
        for (const form of formsFor('note')) {
            const fx = buildNoteRow(mkRoot(`cdp-mcpdel-${form.id}-`), 'note', form, SUBJECT_MD);
            const before = listFiles(fx.dir);
            const r = await c.ok('fractal_tree', { noteDir: fx.dir, op: 'delete', item: 'mover' });
            mcpRow(`mcp delete × ${form.id}（${form.title} — ${form.findings}）`, fx, form, before, r);
            expect.soft(r.trashed, `${form.id}: 消した md がゴミ箱に無い`).toContain(path.join(fx.dir, 'mover.md'));
        }
    });

    test('CRS-AC-4 MCP fractal_tree move-to-note（md の項目）: 残るものが使う画像は元に残し、元の後始末はゴミ箱へ（CEN-06 / CU-11 の MCP 版）', async () => {
        for (const form of formsFor('note')) {
            const root = mkRoot(`cdp-mcpmv-${form.id}-`);
            const fx = buildNoteRow(root, 'note', form, SUBJECT_MD);
            const dst = emptyNote(root, 'dst');
            const before = listFiles(fx.dir);
            const r = await c.ok('fractal_tree', { noteDir: fx.dir, op: 'move-to-note', item: 'mover', toNoteDir: dst });
            mcpRow(`mcp move-to-note × ${form.id}（${form.title} — ${form.findings}）`, fx, form, before, r);
            expect.soft(fs.existsSync(path.join(dst, 'images', path.basename(fx.target))), `${form.id}: 移動先に写しが無い`).toBe(true);
        }
    });

    test('CRS-AC-4 MCP: note のどこかが読めない（書きかけの .out）ときは、消した項目が持っていた物も自動でゴミ箱へ移さず、理由を返す（CU-05 B / CU-01 / D4）', async () => {
        const root = mkRoot('cdp-mcp-torn-');
        const fx = buildNoteRow(root, 'note', FORMS[0], SUBJECT_MD);
        fx.put('torn.out', '{ "version": 1, "nodes": { "n1": { "images": ["images/torn.png"');
        fx.put('images/torn.png');
        const s = JSON.parse(fs.readFileSync(path.join(fx.dir, 'outline.note'), 'utf8'));
        s.items.torn = { type: 'file', id: 'torn', title: 'torn' };
        s.rootIds.push('torn');
        fs.writeFileSync(path.join(fx.dir, 'outline.note'), JSON.stringify(s, null, 2));
        const r = await c.ok('fractal_tree', { noteDir: fx.dir, op: 'delete', item: 'mover' });
        expect(r.trashed, '消した md 本体はゴミ箱へ').toEqual([path.join(fx.dir, 'mover.md')]);
        expect(exists(fx, 'images/only.png'), '数えきれない note で自動でゴミ箱へ移した').toBe(true);
        expect(exists(fx, 'images/torn.png')).toBe(true);
        expect(JSON.stringify(r.autoTrashSkipped ?? []), '自動で消さなかった理由が返っていない').toContain('out-unreadable');
    });

    test('CRS-AC-4 MCP fractal_modify move（別の note へ）: 写した物だけを元の後始末に回し、写さなかった物（page の生の HTML の <img>）や残る md が使う物は消さない（CU-05 — 消した項目が持っていた物だけ）', async () => {
        const root = mkRoot('cdp-mcp-xnote-');
        const src = path.join(root, 'src');
        const dst = path.join(root, 'dst');
        putAt(path.join(src, 'images', 'carried.png'));
        putAt(path.join(src, 'images', 'html-only.png'));
        putAt(path.join(src, 'images', 'my pic.png'));
        putAt(path.join(src, 'p1.md'), '# P1\n\n![](images/carried.png)\n\n![](images/my pic.png)\n\n<img src="images/html-only.png" width="100">\n');
        putAt(path.join(src, 'a.out'), outJson('a', { n1: { text: 'P1', isPage: true, pageId: 'p1' } }));
        putAt(path.join(src, 'keep.md'), '# Keep\n\n![](images/my%20pic.png)\n');
        writeLedger(src, [{ id: 'a' }, { id: 'keep', ext: 'md' }]);
        putAt(path.join(dst, 'b.out'), outJson('b', { m1: { text: 'B' } }));
        writeLedger(dst, [{ id: 'b' }]);
        const r = await c.ok('fractal_modify', { note: path.join(src, 'a.out'), target: 'n1', op: 'move', toOut: path.join(dst, 'b.out') });
        expect(r.crossNote).toBe(true);
        expect(r.removed ?? [], 'ゴミ箱を通らずに消した').toEqual([]);
        expect(fs.existsSync(path.join(src, 'images', 'my pic.png')), '残る md（my%20pic.png）が使う画像を自動でゴミ箱へ移した').toBe(true);
        expect(fs.existsSync(path.join(src, 'images', 'html-only.png')), '移動先へ写さなかった画像を自動でゴミ箱へ移した（唯一の写しがゴミ箱だけになる）').toBe(true);
        expect(r.trashed, '写した page md と画像は元からゴミ箱へ').toEqual(expect.arrayContaining([path.join(src, 'p1.md'), path.join(src, 'images', 'carried.png')]));
    });
});

test('CRS-AC-4 MCP: ほかの登録した note（fractal_list_folders と同じ登録簿）が ../ のパス・In-App リンクで使うものは、fractal_tree delete・fractal_modify delete の後始末で消さない。doctor の孤児も UI と同じ（RN-4 / CU-12 / D1 / D7）', async () => {
    expect(fs.existsSync(SERVER), 'plugin/server/server.mjs が無い（npm run compile か node agent-capability/server-src/build.mjs）').toBe(true);
    const root = mkRoot('cdp-mcpx-');
    const { A, B } = crossNoteFixture(root);
    // 登録簿: 偽の HOME に Electron 版の設定（notesFolders）を置く（ここには VS Code の globalState は無い — 本物の登録簿を読まない）
    const home = path.join(root, 'home');
    const cfg = JSON.stringify({ notesFolders: [A, B] });
    for (const p of [
        path.join(home, 'Library', 'Application Support', 'fractal-desktop', 'config.json'),
        path.join(home, '.config', 'fractal-desktop', 'config.json'),
        path.join(home, 'AppData', 'Roaming', 'fractal-desktop', 'config.json'),
    ]) { putAt(p, cfg); }
    const c = new Client(path.join(root, '.MCPTRASH'), { HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'AppData', 'Roaming') });
    const relB = (xs: string[]) => (xs ?? []).map((x) => posix(path.relative(B, x))).sort();
    try {
        await c.init();
        const listed = await c.ok('fractal_list_folders', {});
        expect((listed.folders as Array<{ path: string }>).map((f) => f.path), 'fixture: both notes are registered').toEqual(expect.arrayContaining([A, B]));
        // md 項目の削除: サブページ spec.md（A の In-App リンク）とその画像は残す。only.md と画像は新しい孤児としてゴミ箱へ
        const dry = await c.ok('fractal_tree', { noteDir: B, op: 'delete', item: 'parent', dryRun: true });
        expect.soft(relB(dry.trashed), 'dryRun').toEqual(['images/onlysub.png', 'only.md', 'parent.md']);
        const del = await c.ok('fractal_tree', { noteDir: B, op: 'delete', item: 'parent' });
        expect.soft(relB(del.trashed)).toEqual(['images/onlysub.png', 'only.md', 'parent.md']);
        expect.soft(fs.existsSync(path.join(B, 'spec.md')) && fs.existsSync(path.join(B, 'images', 'spec.png')), 'spec.md is linked from NoteA').toBe(true);
        // node の削除: page pg1（A の In-App リンク）は残す。pgonly はゴミ箱へ
        const n1 = await c.ok('fractal_modify', { note: path.join(B, 'plan.out'), target: 'n1', op: 'delete' });
        expect.soft(relB(n1.trashed)).toEqual([]);
        expect.soft(fs.existsSync(path.join(B, 'pg1.md')), 'pg1.md is linked from NoteA').toBe(true);
        const n2 = await c.ok('fractal_modify', { note: path.join(B, 'plan.out'), target: 'n2', op: 'delete' });
        expect.soft(relB(n2.trashed)).toEqual(['pgonly.md']);
        // canvas の削除: A が ../NoteB/images/board.png で表示している画像は残す
        const cv = await c.ok('fractal_tree', { noteDir: B, op: 'delete', item: 'board' });
        expect.soft(relB(cv.trashed)).toEqual(['board.canvas', 'images/only-board.png']);
        expect.soft(fs.existsSync(path.join(B, 'images', 'board.png')), 'board.png is shown in NoteA').toBe(true);
        expect.soft(cv.removed ?? [], 'nothing removed without the trash').toEqual([]);
        // doctor の孤児も UI の Clean Unused Files と同じ（ほかの note から使われているものは孤児ではない）
        const doc = await c.ok('fractal_doctor', { noteDir: B });
        expect.soft((doc.cleanup.orphans as Array<{ relPath: string }>).map((o) => posix(o.relPath))).toEqual([]);
    } finally {
        c.close();
    }
});

test('CRS-AC-4 Notes パネルの「Clean Unused Files」ボタン（webview の message）から動かしても止まらない（D6 の書き出しが、自分を動かした message の処理を待たない — 本物の NotesEditorProvider）', async () => {
    const root = mkRoot('cdp-btn-');
    const note = path.join(root, 'Note');
    putAt(path.join(note, 'main.md'), '# Main\n');
    putAt(path.join(note, 'images', 'zz-unused.png'));
    writeLedger(note, [{ id: 'main', ext: 'md', title: 'Main' }]);
    const h = makeProviderHost(root);
    try {
        const { NotesEditorProvider } = h.load(path.join(SRC, 'notesEditorProvider'));
        const { runNotesCleanup } = h.load(path.join(SRC, 'notesCleanupCommand'));
        const provider = new NotesEditorProvider(h.context);
        // extension.ts と同じ配線（fractal.cleanUnusedFilesInCurrentNote — 数える前・消す前に開いている panel の保存待ちを書き出す）
        h.vscode.commands.registerCommand('fractal.cleanUnusedFilesInCurrentNote', () => runNotesCleanup({
            mainFolderPaths: [note], allNoteFolders: [note], flushPendingSaves: () => provider.flushPendingSaves(),
        }));
        await provider.openNotesFolder(note);
        expect(h.onMessage, 'the panel listens to its webview').toBeTruthy();
        // ボタン: notes-host-bridge.js の cleanupUnusedFilesCurrentNote → postMessage（handleNotesMessage → platform → コマンド）
        const t0 = Date.now();
        void h.onMessage({ type: 'cleanupUnusedFilesCurrentNote' });
        await waitUntil(() => h.quickPicks.length > 0, 4000).catch(() => { /* 下で落とす */ });
        const ms = Date.now() - t0;
        expect(h.quickPicks.length, `the Clean Unused Files list appears (waited ${ms} ms)`).toBe(1);
        expect(ms, 'without waiting for its own message').toBeLessThan(1500);
        expect(h.quickPicks[0].candidates).toEqual(['images/zz-unused.png']);
        expect(h.flushRequests, 'it flushed the panel before counting').toBeGreaterThanOrEqual(1);
        // その後も、コマンドパレットの Clean と Move to Other Note の書き出しが止まらない（止まった処理が残っていない）
        const t1 = Date.now();
        const again = h.vscode.commands.executeCommand('fractal.cleanUnusedFilesInCurrentNote');
        const flushed = provider.flushPendingSaves();
        let done = false;
        void Promise.all([again, flushed]).then(() => { done = true; });
        await waitUntil(() => done, 4000).catch(() => { /* 下で落とす */ });
        expect(done, 'Clean from the palette and the flush for Move to Other Note finish').toBe(true);
        expect(h.quickPicks.length).toBe(2);
        expect(Date.now() - t1).toBeLessThan(1500);
    } finally {
        h.dispose();
    }
});

/**
 * 本物の NotesEditorProvider を vscode の stub の上で起動する（outliner-image-drop-host.spec.ts の makeHost と同じ組み方 +
 * コマンド・QuickPick・進み具合）。webview は notes-host-bridge.js と同じく notesFlushPendingSaves に非同期で返事をする。
 * QuickPick は出たら記録して閉じる（Esc）。src の module は stub で読み直し、終わったら元の require.cache に戻す
 */
function makeProviderHost(root: string) {
    const D = { dispose: () => undefined };
    const uri = (p: string) => ({ fsPath: p, path: p, scheme: 'file', toString: () => pathToFileURL(p).href });
    const watcher = () => ({ onDidChange: () => D, onDidCreate: () => D, onDidDelete: () => D, dispose: () => undefined });
    const commands = new Map<string, (...a: any[]) => any>();
    const h: any = { quickPicks: [] as Array<{ candidates: string[] }>, onMessage: null, flushRequests: 0, messages: [] as string[] };
    const webview = {
        html: '', options: {}, cspSource: 'vscode-resource:',
        asWebviewUri: (u: { fsPath: string }) => ({ fsPath: u.fsPath, toString: () => 'vscode-resource://' + u.fsPath }),
        postMessage: (m: any) => {
            if (m && m.type === 'notesFlushPendingSaves') {
                h.flushRequests++;
                setTimeout(() => { void h.onMessage?.({ type: 'notesPendingSavesFlushed', requestId: m.requestId }); }, 20);
            }
            return Promise.resolve(true);
        },
        onDidReceiveMessage: (cb: (m: any) => Promise<void>) => { h.onMessage = cb; return D; },
    };
    const panel = {
        webview, active: true, visible: true, viewColumn: 1, title: '',
        onDidDispose: () => D, onDidChangeViewState: () => D, reveal: () => undefined, dispose: () => undefined,
    };
    h.vscode = {
        Uri: {
            file: uri,
            joinPath: (b: { fsPath: string }, ...parts: string[]) => uri(path.join(b.fsPath, ...parts)),
            parse: (s: string) => uri(/^file:/i.test(s) ? fileURLToPath(s) : s),
        },
        workspace: {
            getConfiguration: () => ({ get: (_k: string, d?: unknown) => d, update: async () => undefined, has: () => false, inspect: () => undefined }),
            onDidChangeTextDocument: () => D, onDidChangeConfiguration: () => D, onDidSaveTextDocument: () => D,
            onDidOpenTextDocument: () => D, onDidCloseTextDocument: () => D,
            createFileSystemWatcher: watcher, getWorkspaceFolder: () => undefined, workspaceFolders: undefined, textDocuments: [],
            openTextDocument: async (u: { fsPath: string }) => ({
                uri: u, fileName: u.fsPath, isClosed: false, isDirty: false, lineCount: 1,
                getText: () => fs.readFileSync(u.fsPath, 'utf8'), save: async () => true,
            }),
            applyEdit: async () => true,
            fs: {
                readFile: async (u: { fsPath: string }) => fs.readFileSync(u.fsPath),
                writeFile: async (u: { fsPath: string }, b: Uint8Array) => { fs.writeFileSync(u.fsPath, b); },
                delete: async () => { throw new Error('not used: the list is closed without picking'); },
                stat: async (u: { fsPath: string }) => {
                    const st = fs.statSync(u.fsPath);
                    return { size: st.size, type: st.isDirectory() ? 2 : 1, mtime: st.mtimeMs, ctime: st.ctimeMs };
                },
            },
        },
        window: {
            showWarningMessage: (m: unknown) => { h.messages.push(String(m)); return Promise.resolve(undefined); },
            showErrorMessage: (m: unknown) => { h.messages.push(String(m)); return Promise.resolve(undefined); },
            showInformationMessage: (m: unknown) => { h.messages.push(String(m)); return Promise.resolve(undefined); },
            showOpenDialog: async () => undefined, showQuickPick: async () => undefined, showInputBox: async () => undefined,
            createWebviewPanel: () => panel,
            withProgress: async (_o: unknown, task: (p: unknown, t: unknown) => unknown) =>
                task({ report: () => undefined }, { isCancellationRequested: false, onCancellationRequested: () => D }),
            createQuickPick: () => {
                const hide: Array<() => void> = [];
                const qp: any = {
                    items: [], selectedItems: [], buttons: [],
                    onDidTriggerButton: () => D, onDidChangeSelection: () => D, onDidAccept: () => D,
                    onDidHide: (f: () => void) => { hide.push(f); return D; },
                    show: () => {
                        h.quickPicks.push({ candidates: qp.items.filter((i: any) => i.candidate).map((i: any) => posix(path.relative(root, i.candidate.absPath)).replace(/^Note\//, '')) });
                        setTimeout(() => { for (const f of hide) { f(); } }, 0);   // Esc
                    },
                    hide: () => { setTimeout(() => { for (const f of hide) { f(); } }, 0); },
                    dispose: () => undefined,
                };
                return qp;
            },
            createOutputChannel: () => ({ appendLine: () => undefined, show: () => undefined, dispose: () => undefined }),
            registerCustomEditorProvider: () => D, activeTextEditor: undefined, tabGroups: { all: [] },
        },
        commands: {
            executeCommand: async (id: string, ...a: unknown[]) => { const f = commands.get(id); return f ? f(...a) : undefined; },
            registerCommand: (id: string, f: (...a: any[]) => any) => { commands.set(id, f); return D; },
        },
        env: {
            appName: 'Visual Studio Code', language: 'en', remoteName: undefined,
            clipboard: { writeText: async () => undefined, readText: async () => '' }, openExternal: async () => true,
        },
        RelativePattern: class { base: unknown; pattern: string; constructor(b: unknown, p: string) { this.base = b; this.pattern = p; } },
        Range: class { constructor(..._a: unknown[]) { /* stub */ } },
        Position: class { constructor(..._a: unknown[]) { /* stub */ } },
        WorkspaceEdit: class { replace(): void { /* stub */ } insert(): void { /* stub */ } },
        EndOfLine: { LF: 1, CRLF: 2 },
        ViewColumn: { Active: -1, Beside: -2, One: 1, Two: 2 },
        EventEmitter: class { event = () => D; fire(): void { /* stub */ } dispose(): void { /* stub */ } },
        ProgressLocation: { Notification: 15 },
        ConfigurationTarget: { Global: 1, Workspace: 2 },
        Disposable: class { static from() { return D; } dispose(): void { /* stub */ } },
        ThemeIcon: class { id: string; constructor(id: string) { this.id = id; } },
        ThemeColor: class { /* stub */ }, TreeItem: class { /* stub */ },
        TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
        QuickPickItemKind: { Separator: -1, Default: 0 },
        extensions: { getExtension: () => undefined },
    };
    const storage = path.join(root, 'storage');
    fs.mkdirSync(storage, { recursive: true });
    h.context = {
        extensionUri: uri(REPO), extensionPath: REPO, globalStorageUri: uri(storage),
        globalState: { get: (_k: string, d?: unknown) => d, update: async () => undefined, keys: () => [] },
        workspaceState: { get: (_k: string, d?: unknown) => d, update: async () => undefined },
        subscriptions: [],
    };
    // webview の HTML を組む module（拡張機能の media / out を読む）だけ stub
    const stubs: Record<string, unknown> = {
        './outlinerWebviewContent': {
            getOutlinerWebviewContent: () => '<html></html>', getBrokenOutlinerHtml: () => '<html></html>',
            classifyOutlinerContent: () => ({ kind: 'ok' }),
        },
        './webviewContent': { getWebviewContent: () => '<html></html>', getNonce: () => 'nonce' },
        './notesWebviewContent': { getNotesWebviewContent: () => '<html></html>' },
    };
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Module = require('module');
    const origLoad = Module._load;
    const srcPrefix = path.resolve(SRC) + path.sep;
    const saved = new Map<string, unknown>();
    for (const k of Object.keys(require.cache)) { if (k.startsWith(srcPrefix)) { saved.set(k, require.cache[k]); delete require.cache[k]; } }
    Module._load = function (request: string, ...rest: unknown[]) {
        if (request === 'vscode') { return h.vscode; }
        if (Object.prototype.hasOwnProperty.call(stubs, request)) { return stubs[request]; }
        return origLoad.call(this, request, ...rest);
    };
    h.load = (abs: string) => {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const m = require(abs);
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        require(path.join(SRC, 'i18n', 'messages')).initLocale('en', 'en');
        return m;
    };
    h.dispose = () => {
        Module._load = origLoad;
        for (const k of Object.keys(require.cache)) { if (k.startsWith(srcPrefix)) { delete require.cache[k]; } }
        for (const [k, v] of saved) { require.cache[k] = v as any; }
    };
    return h;
}

// ═══════════════════════════════════════════════════════════════════════════
// CRS-AC-4 Clean Unused Files（同じ正典 — 候補に出さない）
// ═══════════════════════════════════════════════════════════════════════════

test('CRS-AC-4 Clean Unused Files: 削除の経路と同じ書き方の表で、使っているファイルを候補に出さない（同じ正典 — D1）', async () => {
    for (const form of formsFor('note')) {
        const root = mkRoot(`cdp-clean-${form.id}-`);
        const fx = buildNoteRow(root, 'note', form, () => { /* 項目は無い — only.png は誰も使わない（対照） */ });
        const warn = console.warn;
        console.warn = () => { /* skip の理由は下で確かめる */ };
        let cands: string[];
        try { cands = (await CORE.scanSingleNoteCore(fx.dir)).map((x: any) => nfc(posix(x.relPath))); } finally { console.warn = warn; }
        const label = `clean × ${form.id}（${form.title} — ${form.findings}）`;
        expect.soft(cands, `${label}: 使っているファイルを候補に出した`).not.toContain(nfc(fx.target));
        if (form.keepsAll) { expect.soft(cands, `${label}: 数えきれない note で候補を出した`).toEqual([]); } else { expect.soft(cands, `${label}: 対照（誰も使わない only.png）が候補に出ない — スキャンが止まった？`).toContain('images/only.png'); }
    }
});

test('CRS-AC-4 後始末の正典は完全に消す API を使わない（notes-asset-mover は DOD-24 の除外から外した）', () => {
    const mover = fs.readFileSync(path.join(SRC, 'shared', 'notes-asset-mover.ts'), 'utf8');
    expect(mover).not.toMatch(/\.(rmSync|unlinkSync|rmdirSync)\(/);
    // spec 20261216-0102-mcp-remaining-parity D1: linkedfd の後始末（cleanupFvMoveSource）は notes-message-handler から folder-view-ops へ移った
    // （MCP の fractal_folder も同じ関数）— 見る所を移した先に（確かめることは同じ）
    const handler = fs.readFileSync(path.join(SRC, 'shared', 'folder-view-ops.ts'), 'utf8');
    // linkedfd の後始末の資産はゴミ箱だけ（完全に消すフォールバックは動かした本体だけ — ADRL-FVR-2）
    expect(handler.indexOf('async function cleanupFvMoveSource('), 'cleanupFvMoveSource が見つからない').toBeGreaterThan(-1);
    const body = handler.slice(handler.indexOf('async function cleanupFvMoveSource('), handler.indexOf('function htmlOutcomesIncomplete('));
    expect(body).toContain('planSourceCleanup(');
    expect((body.match(/trashSourceBestEffort\(/g) || []).length, '資産に完全に消すフォールバックを使った').toBe(1);
});

// ═══════════════════════════════════════════════════════════════════════════
// CRS-AC-5 canvas を古い置き方の note へ複製・移動しても、移行で画像が消えない（D8 / CV-6）
// ═══════════════════════════════════════════════════════════════════════════

/** 移行していない note（md 項目 m1 = _notes_md/m1.md、_notes_md/images/old.png・_notes_md/files/legacy.pdf。note 直下に images/・files/ は無い） */
function legacyNote(root: string, name = 'Legacy'): string {
    const dir = path.join(root, name);
    putAt(path.join(dir, '_notes_md', 'm1.md'), '# M1\n\n![](images/old.png)\n\n[📎 legacy.pdf](files/legacy.pdf)\n');
    putAt(path.join(dir, '_notes_md', 'images', 'old.png'));
    putAt(path.join(dir, '_notes_md', 'files', 'legacy.pdf'), 'LEGACY');
    writeLedger(dir, [{ id: 'm1', ext: 'md', title: 'M1' }]);
    return dir;
}
/** 移行の画面の「移行する」と同じ順（planMigration → validatePlan → executePlan → cleanupOldDirs。バックアップは呼ぶ側 — ここでは省く） */
function migrate(dir: string): { removed: string[] } {
    const plan = MIG.planMigration(dir);
    expect(MIG.validatePlan(plan).ok).toBe(true);
    const res = MIG.executePlan(plan);
    expect(res.rolledBack, String(res.error)).toBe(false);
    return MIG.cleanupOldDirs(plan);
}
function canvasSrcsOf(file: string): string[] {
    const c = CM.parseCanvas(fs.readFileSync(file, 'utf8')).canvas;
    return [...CM.listImageSrcs(c), ...CM.listFileSrcs(c)];
}

test('CRS-AC-5 canvas を移行していない note へ複製・移動すると、画像・ファイルのカードは note 直下の images/・files/ に入り、移行しても消えない', async () => {
    for (const op of ['copy', 'move'] as const) {
        const root = mkRoot(`cdp-legacy-${op}-`);
        const srcDir = path.join(root, 'Src');
        const fx = mkFx('note', srcDir, 'images/shared.png');
        fx.put('files/spec.pdf', 'PDF');
        fx.put('board.canvas', canvasJson('board', [['image', { src: 'images/shared.png' }], ['file', { src: 'files/spec.pdf', name: 'spec.pdf' }]]));
        fx.items.push({ id: 'board', ext: 'canvas', title: 'Board' });
        writeLedger(srcDir, fx.items);
        const dst = legacyNote(root);
        expect(MIG.summarizePlan(MIG.planMigration(dst)).total, 'fixture: 移行が要る note').toBeGreaterThan(0);
        const srcBefore = listFiles(srcDir);
        const trash = installTrash(root);
        const fm = new NFM(srcDir); fm.loadStructure();
        const newId = op === 'copy' ? fm.copyCanvasToOtherNote('board', dst) : await fm.moveFileItemToOtherNote('board', dst);
        expect(newId).toBeTruthy();
        const copied = path.join(dst, `${newId}.canvas`);
        const srcs = canvasSrcsOf(copied);
        expect.soft(srcs.filter((s) => s.startsWith('_notes_md')), `${op}: 移行で消える _notes_md の中へ写した`).toEqual([]);
        migrate(dst);
        expect.soft(fs.existsSync(path.join(dst, '_notes_md')), `${op}: fixture — 移行の後始末が _notes_md を消す`).toBe(false);
        for (const s of canvasSrcsOf(copied)) { expect.soft(fs.existsSync(path.join(dst, s)), `${op}: 移行のあと canvas の ${s} が無い`).toBe(true); }
        if (op === 'move') { expect.soft(permanentlyDeleted(srcBefore, trash.moved), `${op}: 元をゴミ箱を通らずに消した`).toEqual([]); }
    }
});

test('CRS-AC-5 前の版が _notes_md の中に置いた canvas の画像・ファイルも、移行が note 直下へ救って src を書き換える（書き換えられない canvas が使う旧フォルダは消さない）', async () => {
    const root = mkRoot('cdp-legacy-rescue-');
    const dst = legacyNote(root);
    putAt(path.join(dst, '_notes_md', 'images', 'a.png'), 'A');
    putAt(path.join(dst, '_notes_md', 'files', 'c.pdf'), 'PDF');
    // rc.9 の copyCanvasEntityTo が書いた形（src = _notes_md/images/a.png）
    putAt(path.join(dst, 'cv.canvas'), canvasJson('cv', [['image', { src: '_notes_md/images/a.png' }], ['file', { src: '_notes_md/files/c.pdf', name: 'c.pdf' }]]));
    const s = JSON.parse(fs.readFileSync(path.join(dst, 'outline.note'), 'utf8'));
    s.items.cv = { type: 'file', id: 'cv', title: 'cv', ext: 'canvas' };
    s.rootIds.push('cv');
    fs.writeFileSync(path.join(dst, 'outline.note'), JSON.stringify(s, null, 2));
    migrate(dst);
    const srcs = canvasSrcsOf(path.join(dst, 'cv.canvas'));
    expect(srcs.filter((x) => x.startsWith('_notes_md')), 'src を書き換えていない').toEqual([]);
    for (const x of srcs) { expect(fs.existsSync(path.join(dst, x)), `移行のあと canvas の ${x} が無い`).toBe(true); }
    expect(fs.readFileSync(path.join(dst, srcs[0]), 'utf8')).toBe('A');

    // 書き換えられない canvas（新しい version）が _notes_md の中を指す: 旧フォルダは消さない（画像は残る）
    const root2 = mkRoot('cdp-legacy-keep-');
    const dst2 = legacyNote(root2);
    putAt(path.join(dst2, '_notes_md', 'images', 'b.png'), 'B');
    putAt(path.join(dst2, 'nx.canvas'), JSON.stringify({ version: 99, id: 'nx', items: [{ type: 'hologram', media: '_notes_md/images/b.png' }] }));
    migrate(dst2);
    expect(fs.existsSync(path.join(dst2, '_notes_md', 'images', 'b.png')), '書き換えられない canvas が使う画像を移行で消した').toBe(true);
});

test('CRS-AC-5 ツリーの添付を移行していない note へ動かしても・前からあっても、移行で実体が消えない（同型の経路 — 移行は台帳の添付を運ばない）', async () => {
    // (a) Move to Other Note で移行していない note へ動かした添付（実体は正典 resolveMdFilesDir = _notes_md/files に入る）
    const root = mkRoot('cdp-legacy-treefile-');
    const srcDir = path.join(root, 'Src');
    const fx = mkFx('note', srcDir, 'images/shared.png');
    fx.put('files/spec.pdf', 'MOVED');
    fx.items.push({ id: 'att', ext: 'file', filename: 'spec.pdf', title: 'att' });
    writeLedger(srcDir, fx.items);
    const dst = legacyNote(root);
    // (b) 前の版がこの note に入れた添付の項目（実体は _notes_md/files。md からは使われていない）
    putAt(path.join(dst, '_notes_md', 'files', 'old.bin'), 'OLD');
    const led = JSON.parse(fs.readFileSync(path.join(dst, 'outline.note'), 'utf8'));
    led.items.old = { type: 'file', id: 'old', title: 'old.bin', ext: 'file', filename: 'old.bin' };
    led.rootIds.push('old');
    fs.writeFileSync(path.join(dst, 'outline.note'), JSON.stringify(led, null, 2));
    installTrash(root);
    const fm = new NFM(srcDir); fm.loadStructure();
    const newId = await fm.moveFileItemToOtherNote('att', dst);
    expect(newId).toBeTruthy();
    migrate(dst);
    expect.soft(fs.existsSync(path.join(dst, '_notes_md')), 'fixture — 移行の後始末が _notes_md を消す').toBe(false);
    const items = JSON.parse(fs.readFileSync(path.join(dst, 'outline.note'), 'utf8')).items;
    for (const [id, want] of [[newId as string, 'MOVED'], ['old', 'OLD']] as const) {
        const entity = path.join(dst, 'files', items[id].filename);
        expect.soft(fs.existsSync(entity) ? fs.readFileSync(entity, 'utf8') : null, `${id}: 添付の実体が移行で消えた`).toBe(want);
    }
    // m1.md の 📎 legacy.pdf（移行が運んだもの）も元の中身のまま
    const m1 = fs.readFileSync(path.join(dst, 'm1.md'), 'utf8');
    const m = /\]\((files\/[^)]+)\)/.exec(m1);
    expect.soft(m && fs.readFileSync(path.join(dst, m[1]), 'utf8'), 'md の添付').toBe('LEGACY');
});

// ═══════════════════════════════════════════════════════════════════════════
// CRS-AC-7 linkedfd の中の移動で、ゴミ箱が無いとき（ADRL-FVR-2 の完全削除）は、消す前に移動先の写しを確かめる（2026-12-08 追記）
// ═══════════════════════════════════════════════════════════════════════════

/** 新しい知らせ（folderViewMoveCopyUnverified）の印 — 今までの「ゴミ箱へ移せなかった」（folderViewTrashFailed）と見分ける */
const UNVERIFIED = '[copy-unverified] ';
function ac7Env(root: string, linked: string, opts: { trashWorks: boolean; beforeTrash?: (abs: string) => void }): FvEnv {
    const env = fvEnv(root, linked, opts);
    env.deps.t = (k: string) => (k === 'folderViewMoveCopyUnverified' ? UNVERIFIED : undefined);
    return env;
}

/** 動かす本体の経路（移動で届く trashSourceBestEffort の呼び出し 3 か所 — cleanupFvMoveSource・fvSource の本体だけ・mdAnchorSource — × 本体の種類） */
interface Ac7Path {
    id: string;
    title: string;
    /** 動かす本体・移動先の写し（linked からの相対） */
    src: string;
    dst: string;
    /** 写すときにリンク・URL を書き換えるか（true = 写す関数が残した BodyDigest で確かめる / false = バイトのコピー） */
    rewritten: boolean;
    setup(linked: string): void;
    run(env: FvEnv, linked: string): Promise<boolean>;
}
const at = (linked: string, rel: string, content: string | Buffer = PNG) => putAt(path.join(linked, rel), content);
const TARGET_MD = 'tdir/target.md';
const PAGE_HTML = '<html><body><img src="pic.png"></body></html>\n';
const AC7_PATHS: Ac7Path[] = [
    {
        id: 'fv-md', title: 'フォルダビューの中の md の移動（folderViewMove → cleanupFvMoveSource）', src: 'doc.md', dst: 'sub/doc.md', rewritten: true,
        setup: (l) => { at(l, 'doc.md', '# doc\n\n![](images/pic.png)\n'); at(l, 'images/pic.png'); fs.mkdirSync(path.join(l, 'sub')); },
        run: (env) => MH.folderViewMove(env.fm, env.linkId, 'doc.md', 'sub', env.deps, env.sender, env.deps),
    },
    {
        id: 'fv-html', title: 'フォルダビューの中の HTML の移動（folderViewMove の HTML 分岐 → cleanupFvMoveSource）', src: 'page.html', dst: 'sub/page.html', rewritten: true,
        setup: (l) => { at(l, 'page.html', PAGE_HTML); at(l, 'pic.png'); fs.mkdirSync(path.join(l, 'sub')); },
        run: (env) => MH.folderViewMove(env.fm, env.linkId, 'page.html', 'sub', env.deps, env.sender, env.deps),
    },
    {
        id: 'into-md-md', title: 'md を同じフォルダの別の md へ（folderViewMoveIntoMd → finalizeSourceSide → cleanupFvMoveSource）', src: 'doc.md', dst: 'tdir/doc.md', rewritten: true,
        setup: (l) => { at(l, 'doc.md', '# doc\n\n![](images/pic.png)\n'); at(l, 'images/pic.png'); at(l, TARGET_MD, '# Target\n'); },
        run: (env, l) => MH.folderViewMoveIntoMd(env.fm, env.linkId, 'doc.md', path.join(l, TARGET_MD), env.deps, env.sender),
    },
    {
        id: 'into-md-image', title: '画像を同じフォルダの md へ（folderViewMoveIntoMd → finalizeSourceSide の本体だけ）', src: 'pic.png', dst: 'tdir/images/pic.png', rewritten: false,
        setup: (l) => { at(l, 'pic.png'); at(l, TARGET_MD, '# Target\n'); },
        run: (env, l) => MH.folderViewMoveIntoMd(env.fm, env.linkId, 'pic.png', path.join(l, TARGET_MD), env.deps, env.sender),
    },
    {
        id: 'into-md-file', title: 'ファイルを同じフォルダの md へ（folderViewMoveIntoMd → finalizeSourceSide の本体だけ）', src: 'spec.pdf', dst: 'tdir/files/spec.pdf', rewritten: false,
        setup: (l) => { at(l, 'spec.pdf', '%PDF-1.4 spec body\n'); at(l, TARGET_MD, '# Target\n'); },
        run: (env, l) => MH.folderViewMoveIntoMd(env.fm, env.linkId, 'spec.pdf', path.join(l, TARGET_MD), env.deps, env.sender),
    },
    {
        id: 'into-md-html', title: 'HTML を同じフォルダの md へ（folderViewMoveIntoMd → finalizeSourceSide → cleanupFvMoveSource）', src: 'page.html', dst: 'tdir/files/page.html', rewritten: true,
        setup: (l) => { at(l, 'page.html', PAGE_HTML); at(l, 'pic.png'); at(l, TARGET_MD, '# Target\n'); },
        run: (env, l) => MH.folderViewMoveIntoMd(env.fm, env.linkId, 'page.html', path.join(l, TARGET_MD), env.deps, env.sender),
    },
    {
        id: 'from-md-file', title: 'md の 📎 リンクの実体をフォルダへ（folderViewMoveFromMd → finalizeSourceSide の mdAnchorSource）', src: 'files/spec.pdf', dst: 'dst/spec.pdf', rewritten: false,
        setup: (l) => { at(l, 'doc.md', '# doc\n\n[📎 spec.pdf](files/spec.pdf)\n'); at(l, 'files/spec.pdf', '%PDF-1.4 spec body\n'); fs.mkdirSync(path.join(l, 'dst')); },
        run: (env, l) => MH.folderViewMoveFromMd(env.fm, env.linkId, 'dst', { href: 'files/spec.pdf', sourceMdPath: path.join(l, 'doc.md') }, env.deps, env.sender),
    },
    {
        id: 'from-md-subpage', title: 'md のサブページをフォルダへ（folderViewMoveFromMd → finalizeSourceSide の mdAnchorSource）', src: 'sub.md', dst: 'dst/sub.md', rewritten: true,
        setup: (l) => { at(l, 'doc.md', '# doc\n\n[[Sub]](sub.md)\n'); at(l, 'sub.md', '# Sub\n\n![](images/pic.png)\n'); at(l, 'images/pic.png'); fs.mkdirSync(path.join(l, 'dst')); },
        run: (env, l) => MH.folderViewMoveFromMd(env.fm, env.linkId, 'dst', { href: 'sub.md', sourceMdPath: path.join(l, 'doc.md'), isSubpage: true }, env.deps, env.sender),
    },
];

/**
 * 本体をゴミ箱へ移そうとした瞬間（= ゴミ箱が使えず、完全に消すかを決める直前）の細工:
 * truncate = 写しが切れている（大きさが違う）/ dst-flipped = 写しの 1 バイトが違う（大きさは同じ — ハッシュでしか分からない）/
 * symlink = 写しの場所が元を指す（同じ実体）/ src-edited = 写したあとに元が書き換わった（大きさは同じ）/ dst-missing = 写しが無い
 */
type Ac7Tamper = 'none' | 'truncate' | 'dst-flipped' | 'symlink' | 'src-edited' | 'dst-missing';
/** 最後の 1 バイトだけ変える（大きさは変えない） */
function flipLastByte(buf: Buffer): Buffer {
    const b = Buffer.from(buf);
    b[b.length - 1] = b[b.length - 1] ^ 0x01;
    return b;
}
async function runAc7(p: Ac7Path, tamper: Ac7Tamper) {
    const root = mkRoot(`cdp-ac7-${p.id}-${tamper}-`);
    const linked = path.join(root, 'Linked');
    fs.mkdirSync(linked, { recursive: true });
    p.setup(linked);
    const srcAbs = path.join(linked, p.src);
    const dstAbs = path.join(linked, p.dst);
    const before = fs.readFileSync(srcAbs);
    let reached = false;
    const env = ac7Env(root, linked, {
        trashWorks: false,
        beforeTrash: (abs) => {
            if (reached || abs !== srcAbs) { return; }
            reached = true;
            if (tamper === 'truncate') { fs.truncateSync(dstAbs, Math.floor(fs.statSync(dstAbs).size / 2)); }
            if (tamper === 'dst-flipped') { fs.writeFileSync(dstAbs, flipLastByte(fs.readFileSync(dstAbs))); }
            if (tamper === 'symlink') { fs.rmSync(dstAbs); fs.symlinkSync(srcAbs, dstAbs); }
            if (tamper === 'src-edited') { fs.writeFileSync(srcAbs, flipLastByte(fs.readFileSync(srcAbs))); }
            if (tamper === 'dst-missing') { fs.rmSync(dstAbs); }
        },
    });
    const ok = await p.run(env, linked);
    return { ok, env, srcAbs, dstAbs, before, reached, label: `${p.id}（${p.title}）× ${tamper}` };
}

/** 細工した行: 元は完全には消えず中身もそのまま（src-edited は書き換えたあとの中身で）残り、元を残したことを新しい知らせで伝える */
async function expectAc7Kept(tamper: Exclude<Ac7Tamper, 'none'>): Promise<void> {
    for (const p of AC7_PATHS) {
        const r = await runAc7(p, tamper);
        expect.soft(r.ok, `${r.label}: 写しの作成（移動の前半）が失敗した`).toBe(true);
        expect.soft(r.reached, `${r.label}: 本体をゴミ箱へ移そうとしなかった（fixture — 後始末まで届いていない）`).toBe(true);
        expect.soft(r.env.permanent, `${r.label}: 元を完全に消した`).not.toContain(r.srcAbs);
        const want = tamper === 'src-edited' ? flipLastByte(r.before) : r.before;
        expect.soft(fs.existsSync(r.srcAbs) && fs.readFileSync(r.srcAbs).equals(want), `${r.label}: 元が残っていない・中身が変わった`).toBe(true);
        expect.soft(r.env.errors, `${r.label}: 元を残したことを知らせていない`).toContain(UNVERIFIED + path.basename(r.srcAbs));
    }
}

test('CRS-AC-7 ゴミ箱が無いとき、移動先の写しが元と別の実体で中身が同じなら、今までどおり元を完全に消して移動にする（ADRL-FVR-2 — リンクを書き換えて写す md・HTML も）', async () => {
    for (const p of AC7_PATHS) {
        const r = await runAc7(p, 'none');
        expect.soft(r.ok, `${r.label}: 移動が失敗した`).toBe(true);
        expect.soft(r.env.permanent, `${r.label}: 元を完全に消して移動にしていない（${JSON.stringify(r.env.errors)}）`).toContain(r.srcAbs);
        expect.soft(fs.existsSync(r.srcAbs), `${r.label}: 元が残った`).toBe(false);
        const copy = fs.existsSync(r.dstAbs) ? fs.readFileSync(r.dstAbs) : null;
        expect.soft(!!copy && copy.length > 0, `${r.label}: 移動先に写しが無い`).toBe(true);
        // 書き換えて写す経路は写しが元とバイトが違う（BodyDigest で確かめる側を通った証拠）。バイトのコピーは元と同じ
        expect.soft(!!copy && copy.equals(r.before), `${r.label}: 写しが元とバイトで同じか（書き換え ${p.rewritten ? 'あり' : 'なし'}）`).toBe(!p.rewritten);
        expect.soft(r.env.errors.filter((m) => m.startsWith(UNVERIFIED)), `${r.label}: 確かめが通るのに元を残した`).toEqual([]);
    }
});

test('CRS-AC-7 ゴミ箱が無いとき、移動先の写しが切れている・1 バイト違う（中身が違う）なら、元を完全には消さずに残して知らせる', async () => {
    await expectAc7Kept('truncate');
    await expectAc7Kept('dst-flipped');
});

test('CRS-AC-7 ゴミ箱が無いとき、移動先が元を指す symlink（同じ実体）なら、元を完全には消さずに残して知らせる', async () => {
    test.skip(process.platform === 'win32', 'symlink を作るには権限が要る');
    await expectAc7Kept('symlink');
});

test('CRS-AC-7 ゴミ箱が無いとき、写したあとに元が書き換わった・移動先の写しが無くなったなら、元を完全には消さずに残して知らせる', async () => {
    await expectAc7Kept('src-edited');
    await expectAc7Kept('dst-missing');
});

test('CRS-AC-7 ゴミ箱が無いとき、移動先が元と同じ実体（大文字小文字だけ違う名前・NFD の名前・hard link）か写しの場所が無ければ元を完全には消さない。大文字小文字だけの名前の付け直し・同じ場所への移動は、ゴミ箱があってもなくても写しと削除を通らず、データを失わない', async () => {
    // (a) trashSourceBestEffort に「元そのもの」を写しとして渡す。移動の経路は uniquify（existsSync — 大文字小文字・NFC / NFD を同じと見る）で
    //     いつも空いた名前へ写すので、経路からは作れない（下の (b)）。作れたとしても完全には消さない、を直に確かめる
    const variants: Array<{ id: string; make(l: string): { src: string; copy: string | null }; skip?: (l: string) => string | false }> = [
        {
            id: 'case（Memo.md → memo.md）',
            make: (l) => ({ src: putAt(path.join(l, 'Memo.md'), '# Memo\n\nonly copy\n'), copy: path.join(l, 'memo.md') }),
            skip: (l) => (fs.existsSync(path.join(l, 'memo.md')) ? false : '大文字小文字を区別するファイルシステム'),
        },
        {
            id: 'nfd（NFC の Café.md を NFD の名前で）',
            make: (l) => ({ src: putAt(path.join(l, nfc('Café.md')), '# Café\n'), copy: path.join(l, 'Café.md'.normalize('NFD')) }),
            skip: (l) => (fs.existsSync(path.join(l, 'Café.md'.normalize('NFD'))) ? false : 'NFC / NFD を区別するファイルシステム'),
        },
        {
            id: 'hard link',
            make: (l) => { const src = putAt(path.join(l, 'Memo.md'), '# Memo\n'); fs.linkSync(src, path.join(l, 'hard.md')); return { src, copy: path.join(l, 'hard.md') }; },
        },
        { id: '写しの場所が無い（1 つに決まらない呼び出し）', make: (l) => ({ src: putAt(path.join(l, 'Memo.md'), '# Memo\n'), copy: null }) },
    ];
    for (const v of variants) {
        const root = mkRoot('cdp-ac7-same-');
        const linked = path.join(root, 'Linked');
        const { src, copy } = v.make(linked);
        const why = v.skip ? v.skip(linked) : false;
        if (why) { test.info().annotations.push({ type: 'skipped-variant', description: `${v.id}: ${why}` }); continue; }
        const before = fs.readFileSync(src);
        const env = ac7Env(root, linked, { trashWorks: false });
        const removed = await MH.trashSourceBestEffort(env.deps, src, copy ? { absPath: copy } : null);
        expect.soft(removed, `${v.id}: 元を消したと返した`).toBe(false);
        expect.soft(env.permanent, `${v.id}: 元を完全に消した`).toEqual([]);
        expect.soft(fs.existsSync(src) && fs.readFileSync(src).equals(before), `${v.id}: 元が残っていない`).toBe(true);
        expect.soft(env.errors, `${v.id}: 元を残したことを知らせていない`).toEqual([UNVERIFIED + path.basename(src)]);
    }

    // (b) 本物の経路: 大文字小文字だけの名前の付け直し（folderViewRename = fs.rename。区別しない FS では一時の名前を経由した 2 回の rename —
    //     spec 20261208-1354-fv-case-only-rename）と同じ場所への
    //     移動（folderViewMove = 何もしない）は写しと削除を通らない。同じフォルダを大文字小文字だけ違う名前で指した移動（Sub/Memo.md → 'sub'）は
    //     写しと削除を通るが、写しは uniquify で別の名前（Memo-1.md）= 別の実体。ゴミ箱があってもなくても中身を失わない
    for (const trashWorks of [true, false]) {
        const root = mkRoot(`cdp-ac7-rename-${trashWorks ? 'trash' : 'notrash'}-`);
        const linked = path.join(root, 'Linked');
        const TOP = '# Memo\n\ntop\n';
        const NESTED = '# SubMemo\n\nnested\n';
        putAt(path.join(linked, 'Memo.md'), TOP);
        putAt(path.join(linked, 'Sub', 'Memo.md'), NESTED);
        const env = ac7Env(root, linked, { trashWorks });
        const label = trashWorks ? 'ゴミ箱あり' : 'ゴミ箱なし';
        await MH.folderViewRename(env.fm, env.linkId, 'Memo.md', 'memo.md', env.deps, env.sender);
        const top = fs.readdirSync(linked).find((n) => n.toLowerCase() === 'memo.md') as string;
        expect.soft(top && fs.readFileSync(path.join(linked, top), 'utf8'), `${label}: 名前の付け直しで中身を失った`).toBe(TOP);
        expect.soft(await MH.folderViewMove(env.fm, env.linkId, top, '', env.deps, env.sender, env.deps), `${label}: 同じ場所への移動が何かをした`).toBe(false);
        expect.soft(env.trashed.concat(env.permanent), `${label}: 名前の付け直し・同じ場所への移動が写しと削除を通った`).toEqual([]);
        await MH.folderViewMove(env.fm, env.linkId, 'Sub/Memo.md', 'sub', env.deps, env.sender, env.deps);
        const mds = listFiles(linked).filter((p) => p.endsWith('.md')).map((p) => fs.readFileSync(p, 'utf8'));
        expect.soft(mds, `${label}: 中身を失った`).toContain(TOP);
        expect.soft(mds, `${label}: 大文字小文字だけ違うフォルダ名を指した移動で中身を失った`).toContain(NESTED);
        expect.soft(env.errors.filter((m) => m.startsWith(UNVERIFIED)), `${label}: 別の実体へ写せたのに元を残した`).toEqual([]);
    }
});

test('CRS-AC-7 ゴミ箱が無いとき、UTF-8 として読みきれない md（書き換えて写すと元のバイトが U+FFFD に変わる）は、元を完全には消さずに残して知らせる', async () => {
    const root = mkRoot('cdp-ac7-latin1-');
    const linked = path.join(root, 'Linked');
    // Latin-1 の é（0xE9）— UTF-8 では読めない。写しは U+FFFD になるので、元を消すと元のバイトが戻らない
    const bytes = Buffer.concat([Buffer.from('# caf'), Buffer.from([0xe9]), Buffer.from('\n\n![](images/pic.png)\n')]);
    putAt(path.join(linked, 'doc.md'), bytes);
    putAt(path.join(linked, 'images', 'pic.png'));
    fs.mkdirSync(path.join(linked, 'sub'));
    const env = ac7Env(root, linked, { trashWorks: false });
    expect(await MH.folderViewMove(env.fm, env.linkId, 'doc.md', 'sub', env.deps, env.sender, env.deps)).toBe(true);
    expect(fs.existsSync(path.join(linked, 'sub', 'doc.md')), 'fixture — 写しができていない').toBe(true);
    expect(env.permanent, '元を完全に消した').not.toContain(path.join(linked, 'doc.md'));
    expect(fs.existsSync(path.join(linked, 'doc.md')) && fs.readFileSync(path.join(linked, 'doc.md')).equals(bytes), '元のバイトが残っていない').toBe(true);
    expect(env.errors, '元を残したことを知らせていない').toContain(UNVERIFIED + 'doc.md');
});
