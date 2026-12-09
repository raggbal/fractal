/**
 * fv-case-only-rename.spec.ts — linkedfd のフォルダビューで、大文字小文字（と NFC / NFD）だけを変える名前の付け直し
 * （spec 20261208-1354-fv-case-only-rename — AC-1 / D1 / D2）
 *
 * - 大文字小文字を区別しない場所（macOS の APFS・Windows など）: Memo.md → memo.md を「同じ名前がもうある」と断らず、同じフォルダの
 *   空いている一時の名前を経由した 2 回の rename で付け直す。中身・実体（inode）はそのまま、一覧の送り直しは 1 回の rename と同じ（D2）
 * - 大文字小文字を区別する場所（Linux など）: 今までどおり 1 回の rename
 * - 別の実体が本当にあるときは断る（この FS では作れない状態 — 区別する場所の綴り違いの別ファイル・ハードリンク — は
 *   決め方そのもの decideRenameTarget に直に渡す）
 * - 2 回目の rename が失敗したら元の名前に戻す（一時の名前のまま残さない）
 *
 * 機能を外すと落ちる: folderViewRename を元の形（existsSync で断る・1 回の rename）に戻すと AC-1a（区別しない FS で付け直しが
 * 断られる）・AC-1c（rename が 1 回も呼ばれない）が落ちる。AC-1b は decideRenameTarget が無ければ落ち、同じ実体の確かめ
 * （dev / ino・並んだ 2 つの綴り）を外しても落ちる。
 */
import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const ROOT = path.resolve(__dirname, '..', '..');
const SRC_PREFIX = path.join(ROOT, 'src') + path.sep;

function purgeSrcCache(): void {
    for (const key of Object.keys(require.cache)) {
        if (key.startsWith(SRC_PREFIX)) { delete require.cache[key]; }
    }
}

function requireWithVscodeStub(modulePath: string): any {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Module = require('module');
    const origLoad = Module._load;
    purgeSrcCache();
    Module._load = function (request: string) {
        if (request === 'vscode') {
            return {
                workspace: { getConfiguration: () => ({ get: () => undefined }), fs: { delete: async () => {} } },
                Uri: { file: (p: string) => ({ fsPath: p }), joinPath: () => ({}) },
                commands: { executeCommand: () => {} },
                window: {}, env: {}, ViewColumn: {}, EventEmitter: class {},
            };
        }
        // eslint-disable-next-line prefer-rest-params
        return origLoad.apply(this, arguments as any);
    };
    try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        return require(modulePath);
    } finally {
        Module._load = origLoad;
        purgeSrcCache();
    }
}

// 作った一時フォルダは毎回消す（ディスクに残さない）
const made: string[] = [];
function mkTmp(prefix: string): string {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    made.push(d);
    return d;
}
test.afterEach(() => {
    while (made.length > 0) {
        const d = made.pop() as string;
        try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* 消せなくても次へ */ }
    }
});

/** tmpdir の FS が大文字小文字を区別しないか（Memo と memo が同じ項目に当たるか） */
function caseInsensitiveFs(): boolean {
    const d = mkTmp('fcr-probe-');
    fs.writeFileSync(path.join(d, 'Probe'), '');
    return fs.existsSync(path.join(d, 'probe'));
}

/** tmpdir の FS が NFC / NFD を区別しないか */
function normalizationInsensitiveFs(): boolean {
    const d = mkTmp('fcr-probe-');
    fs.writeFileSync(path.join(d, 'cafe\u0301'), '');
    return fs.existsSync(path.join(d, 'caf\u00e9'));
}

/** tmpdir の FS が名前を渡したとおりの形（NFC のまま）でしまうか（HFS+ は NFD に直してしまう） */
function keepsNameForm(): boolean {
    const d = mkTmp('fcr-probe-');
    fs.writeFileSync(path.join(d, 'caf\u00e9'), '');
    return fs.readdirSync(d).includes('caf\u00e9');
}

function makeSender() {
    const messages: any[] = [];
    return { sender: { postMessage: (m: any) => { messages.push(m); } }, messages };
}

/** FolderViewDeps。renameFs は本物の fs.renameSync を呼び、呼ばれた順を残す。failOn に入れた回目（1 始まり）は失敗させる */
function makeFvDeps(opts: { failOn?: number[]; t?: (key: string) => string | undefined } = {}) {
    const renames: Array<[string, string]> = [];
    const errors: string[] = [];
    let count = 0;
    const deps = {
        showInputBox: async () => undefined,
        showErrorMessage: (msg: string) => { errors.push(msg); },
        t: opts.t || ((_key: string) => undefined as any),
        trashDelete: async () => { throw new Error('名前の付け直しはゴミ箱を使わない'); },
        openMdInSidePanel: () => {},
        openViewerPanel: () => {},
        openExternal: () => {},
        ensureResourceRoot: () => {},
        renameFs: (from: string, to: string) => {
            count += 1;
            renames.push([from, to]);
            if (opts.failOn && opts.failOn.includes(count)) {
                const e: any = new Error(`EIO: injected failure (rename #${count})`);
                e.code = 'EIO';
                throw e;
            }
            fs.renameSync(from, to);
        },
        revealInOS: () => {},
        clipboardWriteText: () => {},
    };
    return { deps, renames, errors, reset: () => { renames.length = 0; errors.length = 0; count = 0; } };
}

/** folder link 済みの note（fileManager）と、リンク先のフォルダ */
function setupLinked() {
    const { NotesFileManager } = requireWithVscodeStub('../../src/shared/notes-file-manager');
    const mod = requireWithVscodeStub('../../src/shared/notes-message-handler');
    const noteDir = mkTmp('fcr-note-');
    const root = mkTmp('fcr-root-');
    const m = new NotesFileManager(noteDir);
    m.loadStructure();
    const id = m.registerFolderLink(root);
    return { mod, m, id, root };
}

const inoOf = (p: string): bigint => fs.statSync(p, { bigint: true }).ino;

/** 大文字小文字を区別しない場所では 2 回（元 → 同じフォルダの一時の名前 → 新しい名前）、区別する場所では 1 回の rename */
function expectRenamedVia(renames: Array<[string, string]>, dir: string, from: string, to: string, twoStep: boolean, label: string): void {
    const src = path.join(dir, from);
    const dst = path.join(dir, to);
    if (!twoStep) {
        expect(renames, `${label}: 1 回の rename（今までどおり）`).toEqual([[src, dst]]);
        return;
    }
    expect(renames.length, `${label}: 一時の名前を経由した 2 回の rename`).toBe(2);
    const tmp = renames[0][1];
    expect(renames[0][0], `${label}: 1 回目は元の名前から`).toBe(src);
    expect(path.dirname(tmp), `${label}: 一時の名前は同じフォルダ`).toBe(dir);
    expect([from.normalize('NFC').toLowerCase(), to.normalize('NFC').toLowerCase()], `${label}: 一時の名前は元・新しい名前と別`)
        .not.toContain(path.basename(tmp).normalize('NFC').toLowerCase());
    expect(renames[1], `${label}: 2 回目は一時の名前から新しい名前へ`).toEqual([tmp, dst]);
}

test.describe('フォルダビュー: 大文字小文字だけを変える名前の付け直し（spec 20261208-1354）', () => {

    test('FCR-AC-1a: 大文字小文字・NFC / NFD だけ違う名前に付け直せる（ファイル・フォルダ・下の階層）。中身と実体はそのまま、一覧は 1 回の rename と同じく送り直す', async () => {
        const insensitive = caseInsensitiveFs();
        const normInsensitive = normalizationInsensitiveFs();
        const keepsForm = keepsNameForm();
        test.info().annotations.push({ type: 'fs', description: `大文字小文字を${insensitive ? '区別しない' : '区別する'} / NFC・NFD を${normInsensitive ? '区別しない' : '区別する'}` });
        const { mod, m, id, root } = setupLinked();
        const { deps, renames, errors, reset } = makeFvDeps();
        const { sender, messages } = makeSender();
        const MEMO = '# Memo\n\n[inner](Docs/inner.md)\n';
        fs.writeFileSync(path.join(root, 'Memo.md'), MEMO);
        fs.mkdirSync(path.join(root, 'Docs'));
        fs.writeFileSync(path.join(root, 'Docs', 'inner.md'), '# inner\n');
        const memoIno = inoOf(path.join(root, 'Memo.md'));
        const docsIno = inoOf(path.join(root, 'Docs'));

        // ファイル: Memo.md → memo.md
        expect(await mod.folderViewRename(m, id, 'Memo.md', 'memo.md', deps as any, sender as any), 'ファイルの大文字小文字だけの付け直しが断られた').toBe(true);
        expect(errors, '知らせることは無い').toEqual([]);
        expect(fs.readdirSync(root).sort(), '新しい綴りの 1 つだけ（元の綴り・一時の名前は残らない）').toEqual(['Docs', 'memo.md']);
        expect(fs.readFileSync(path.join(root, 'memo.md'), 'utf8'), '中身はそのまま').toBe(MEMO);
        expect(inoOf(path.join(root, 'memo.md')), '写しではなく同じ実体').toBe(memoIno);
        expectRenamedVia(renames, root, 'Memo.md', 'memo.md', insensitive, 'ファイル');
        // D2: 一覧の送り直しは 1 回の rename と同じ（親の relPath へ 1 回、新しい名前で）
        const rootLists = messages.filter((x) => x.type === 'folderViewListResult' && x.relPath === '');
        expect(rootLists.length, '親の一覧を 1 回送り直す').toBe(1);
        expect(rootLists[0].folderLinkId).toBe(id);
        expect(rootLists[0].entries.map((e: any) => e.name), '一覧は新しい綴り').toEqual(['Docs', 'memo.md']);

        // フォルダ: Docs → docs（中身ごと）
        reset(); messages.length = 0;
        expect(await mod.folderViewRename(m, id, 'Docs', 'docs', deps as any, sender as any), 'フォルダの大文字小文字だけの付け直しが断られた').toBe(true);
        expect(errors).toEqual([]);
        expect(fs.readdirSync(root).sort()).toEqual(['docs', 'memo.md']);
        expect(inoOf(path.join(root, 'docs')), 'フォルダも同じ実体').toBe(docsIno);
        expect(fs.readFileSync(path.join(root, 'docs', 'inner.md'), 'utf8'), 'フォルダの中身はそのまま').toBe('# inner\n');
        expectRenamedVia(renames, root, 'Docs', 'docs', insensitive, 'フォルダ');
        expect(messages.filter((x) => x.type === 'folderViewListResult').map((x) => x.relPath)).toEqual(['']);

        // 下の階層: docs/inner.md → INNER.md（一覧はその親 docs へ）
        reset(); messages.length = 0;
        expect(await mod.folderViewRename(m, id, 'docs/inner.md', 'INNER.md', deps as any, sender as any)).toBe(true);
        expect(fs.readdirSync(path.join(root, 'docs'))).toEqual(['INNER.md']);
        expectRenamedVia(renames, path.join(root, 'docs'), 'inner.md', 'INNER.md', insensitive, '下の階層');
        const subLists = messages.filter((x) => x.type === 'folderViewListResult');
        expect(subLists.map((x) => x.relPath)).toEqual(['docs']);
        expect(subLists[0].entries.map((e: any) => e.relPath)).toEqual(['docs/INNER.md']);

        // NFC / NFD だけの違い: NFD の café.md → NFC の café.md
        const NFD = 'cafe\u0301.md';
        const NFC = 'caf\u00e9.md';
        fs.writeFileSync(path.join(root, NFD), '# caf\u00e9\n');
        reset(); messages.length = 0;
        expect(await mod.folderViewRename(m, id, NFD, NFC, deps as any, sender as any), 'NFC / NFD だけの付け直しが断られた').toBe(true);
        expect(errors).toEqual([]);
        const cafes = fs.readdirSync(root).filter((n) => n.normalize('NFC') === NFC);
        expect(cafes.length, 'café.md は 1 つだけ').toBe(1);
        if (keepsForm) { expect(cafes[0], '綴りは NFC になる').toBe(NFC); }
        expect(fs.readFileSync(path.join(root, cafes[0]), 'utf8')).toBe('# caf\u00e9\n');
        expectRenamedVia(renames, root, NFD, NFC, normInsensitive, 'NFC / NFD');

        // 大文字小文字以外も変える付け直しは今までどおり 1 回の rename
        reset(); messages.length = 0;
        expect(await mod.folderViewRename(m, id, 'memo.md', 'Memo2.md', deps as any, sender as any)).toBe(true);
        expect(renames, '普通の付け直しは 1 回の rename').toEqual([[path.join(root, 'memo.md'), path.join(root, 'Memo2.md')]]);
        expect(fs.readFileSync(path.join(root, 'Memo2.md'), 'utf8')).toBe(MEMO);
        expect(fs.readdirSync(root).filter((n) => n.includes('fractal-rename')), '一時の名前が残っていない').toEqual([]);
    });

    test('FCR-AC-1b: 別の実体が本当にあるときは断る（綴り違いの別ファイル・ハードリンクの別の名前・symlink・ほかの名前の既存ファイル）', async () => {
        // (a) 決め方そのもの: この FS では作れない状態（区別する場所の綴り違いの別ファイル・ハードリンク）も渡す
        const { decideRenameTarget, foldEntryName } = requireWithVscodeStub('../../src/shared/case-only-rename');
        const A = { dev: BigInt(1), ino: BigInt(10) };
        const base = { srcName: 'Memo.md', dstName: 'memo.md', sameParent: true, src: A, dst: { ...A }, dirNames: ['Memo.md', 'other.md'] };
        expect(decideRenameTarget(base), '同じ実体を大文字小文字だけ違う綴りで指す = 2 回の rename で付け直す').toBe('alias');
        expect(decideRenameTarget({ ...base, dst: null }), '新しい名前に何も無い（区別する場所）= 1 回の rename').toBe('free');
        expect(decideRenameTarget({ ...base, dst: { dev: BigInt(1), ino: BigInt(11) } }), '綴り違いの別のファイル').toBe('taken');
        expect(decideRenameTarget({ ...base, dst: { dev: BigInt(2), ino: BigInt(10) } }), '別のデバイスの同じ inode 番号').toBe('taken');
        expect(decideRenameTarget({ ...base, dirNames: ['Memo.md', 'memo.md'] }), 'ハードリンクの別の名前（2 つの綴りが並ぶ）').toBe('taken');
        expect(decideRenameTarget({ ...base, dirNames: null }), '親を読めない（確かめられない）').toBe('taken');
        expect(decideRenameTarget({ ...base, sameParent: false }), '親が別のフォルダ').toBe('taken');
        expect(decideRenameTarget({ ...base, src: null }), '元が無い').toBe('taken');
        expect(decideRenameTarget({ ...base, dstName: 'MEMO~1.MD' }), '同じ実体でも綴りが大文字小文字だけの違いでない（短い名前など）').toBe('taken');
        expect(decideRenameTarget({ ...base, dirNames: ['memo.md'] }), '一覧が古い（いまの綴りがすでに新しい綴り）でも付け直せる').toBe('alias');
        expect(decideRenameTarget({ ...base, srcName: 'cafe\u0301.md', dstName: 'Caf\u00e9.md', dirNames: ['cafe\u0301.md'] }), 'NFD → NFC と大文字').toBe('alias');
        expect(foldEntryName('MEMO.md')).toBe(foldEntryName('memo.md'));
        expect(foldEntryName('cafe\u0301.md')).toBe(foldEntryName('CAF\u00c9.md'));
        expect(foldEntryName('memo.md')).not.toBe(foldEntryName('memo2.md'));

        // (b) 本物の経路
        const insensitive = caseInsensitiveFs();
        const { mod, m, id, root } = setupLinked();
        const { deps, renames, errors, reset } = makeFvDeps();
        const { sender, messages } = makeSender();
        const expectRefused = async (from: string, to: string, label: string, keep: Record<string, string>) => {
            reset(); messages.length = 0;
            expect(await mod.folderViewRename(m, id, from, to, deps as any, sender as any), `${label}: 付け直した`).toBe(false);
            expect(errors, `${label}: 同じ名前がある、と知らせる`).toEqual(['An entry with the same name already exists.']);
            expect(renames, `${label}: rename しない`).toEqual([]);
            expect(messages.filter((x) => x.type === 'folderViewListResult'), `${label}: 一覧は送らない（今までどおり）`).toEqual([]);
            for (const [name, body] of Object.entries(keep)) {
                expect(fs.readFileSync(path.join(root, name), 'utf8'), `${label}: ${name} が変わった`).toBe(body);
            }
        };
        fs.writeFileSync(path.join(root, 'a.md'), 'A');
        fs.writeFileSync(path.join(root, 'c.md'), 'C');
        await expectRefused('a.md', 'c.md', 'ほかの名前の既存ファイル', { 'a.md': 'A', 'c.md': 'C' });
        if (insensitive) {
            // 区別しない場所: 新しい綴り Other.md は別のファイル other.md に当たる（元の a.md とは別の実体）
            fs.writeFileSync(path.join(root, 'other.md'), 'OTHER');
            await expectRefused('a.md', 'Other.md', '大文字小文字だけ違う綴りの別のファイル', { 'a.md': 'A', 'other.md': 'OTHER' });
        } else {
            // 区別する場所: Memo.md と memo.md が別々のファイル / ハードリンクの 2 つの名前 / memo を指す symlink
            fs.writeFileSync(path.join(root, 'Memo.md'), 'UPPER');
            fs.writeFileSync(path.join(root, 'memo.md'), 'lower');
            await expectRefused('Memo.md', 'memo.md', '綴り違いの別のファイル', { 'Memo.md': 'UPPER', 'memo.md': 'lower' });
            fs.writeFileSync(path.join(root, 'Note.md'), 'NOTE');
            fs.linkSync(path.join(root, 'Note.md'), path.join(root, 'note.md'));
            await expectRefused('Note.md', 'note.md', 'ハードリンクの別の名前', { 'Note.md': 'NOTE', 'note.md': 'NOTE' });
            if (process.platform !== 'win32') {
                fs.writeFileSync(path.join(root, 'Link.md'), 'LINK');
                fs.symlinkSync('Link.md', path.join(root, 'link.md'));
                await expectRefused('Link.md', 'link.md', '元を指す symlink', { 'Link.md': 'LINK' });
                expect(fs.lstatSync(path.join(root, 'link.md')).isSymbolicLink(), 'symlink が残っている').toBe(true);
            }
        }
        expect(fs.readdirSync(root).filter((n) => n.includes('fractal-rename')), '一時の名前が残っていない').toEqual([]);
    });

    test('FCR-AC-1c: 2 回目の rename が失敗したら元の名前に戻す（一時の名前のまま残さない）。1 回目の失敗は何も変えない。元の名前にも戻せないときは今の名前を知らせ、一覧を合わせる', async () => {
        const insensitive = caseInsensitiveFs();
        // 区別する場所では Memo.md → memo.md は 1 回の rename（途中が無い）。同じ 2 回の rename（renameThroughFreeName）を直に呼んで戻し方を確かめる
        const helper = requireWithVscodeStub('../../src/shared/case-only-rename');
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const ja = require('../../src/i18n/locales/ja').messages;
        const { mod, m, id, root } = setupLinked();
        const BODY = '# Memo\n\nbody\n';
        const memo = path.join(root, 'Memo.md');
        fs.writeFileSync(memo, BODY);
        const ino = inoOf(memo);
        const attempt = async (failOn: number[]) => {
            const env = makeFvDeps({ failOn, t: (k) => ja[k] });
            const s = makeSender();
            const ok = insensitive
                ? await mod.folderViewRename(m, id, 'Memo.md', 'memo.md', env.deps as any, s.sender as any)
                : helper.renameThroughFreeName(memo, path.join(root, 'memo.md'), env.deps.renameFs).ok;
            return { ok, ...env, messages: s.messages };
        };

        // (1) 2 回目（一時の名前 → memo.md）が失敗 → 元の名前に戻す
        const r1 = await attempt([2]);
        expect(r1.ok, '失敗を成功と返した').toBe(false);
        expect(fs.readdirSync(root), '元の綴りに戻り、一時の名前は残らない').toEqual(['Memo.md']);
        expect(fs.readFileSync(memo, 'utf8')).toBe(BODY);
        expect(inoOf(memo), '同じ実体のまま').toBe(ino);
        expect(r1.renames.length, '元 → 一時 / 一時 → 新（失敗）/ 一時 → 元（戻す）').toBe(3);
        const tmp = r1.renames[0][1];
        expect(r1.renames[0][0]).toBe(memo);
        expect(path.dirname(tmp), '一時の名前は同じフォルダ').toBe(root);
        expect(r1.renames[1]).toEqual([tmp, path.join(root, 'memo.md')]);
        expect(r1.renames[2], '一時の名前から元の名前へ戻す').toEqual([tmp, memo]);
        if (insensitive) {
            expect(r1.errors, '失敗を知らせる（操作に失敗しました）').toEqual([ja.folderViewOperationFailed]);
        }

        // (2) 1 回目（元 → 一時の名前）が失敗 → 何も変わらない
        const r2 = await attempt([1]);
        expect(r2.ok).toBe(false);
        expect(r2.renames.length, '1 回目で止める').toBe(1);
        expect(fs.readdirSync(root)).toEqual(['Memo.md']);
        expect(fs.readFileSync(memo, 'utf8')).toBe(BODY);
        if (insensitive) { expect(r2.errors).toEqual([ja.folderViewOperationFailed]); }

        // (3) 2 回目も、元の名前へ戻すのも失敗 → 中身は一時の名前で残る。その名前を知らせ、一覧を今の名前に合わせる
        const r3 = await attempt([2, 3]);
        expect(r3.ok).toBe(false);
        const left = fs.readdirSync(root);
        expect(left.length, '項目は 1 つ（なくならない）').toBe(1);
        const stranded = path.join(root, left[0]);
        expect(r3.renames[0][1], '残ったのは 1 回目の一時の名前').toBe(stranded);
        expect(left[0], '何の名前か分かる一時の名前（見える名前）').toMatch(/^Memo\.md\.fractal-rename-[0-9a-f]+$/);
        expect(fs.readFileSync(stranded, 'utf8'), '中身は残っている').toBe(BODY);
        expect(inoOf(stranded)).toBe(ino);
        if (insensitive) {
            expect(r3.errors, '今の名前を知らせる').toEqual([ja.folderViewRenameStranded.replace('{name}', () => left[0])]);
            expect(r3.errors[0]).toContain(left[0]);
            const lists = r3.messages.filter((x: any) => x.type === 'folderViewListResult');
            expect(lists.map((x: any) => x.entries.map((e: any) => e.name)), '一覧を今の名前に合わせる').toEqual([[left[0]]]);
        }
    });
});
