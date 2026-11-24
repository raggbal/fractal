/**
 * spec 20261119-1746-html-asset-import — 外から Fractal に入る口（paths.md の A）で、HTML・md の参照先がそろって入る
 *
 * AC-3: importFiles（A6 / X2）・エクスプローラーからの D&D（A3 = processDropVscodeUrisImport）・
 *       Import folder / フォルダの D&D（A4 / A5 / A7 = runFolderImport・runSendToOutliner）・Send to Outliner の 1 件（L5）
 * AC-4: md の 1 枚取り込みの口（A3 の md・Import .md files = importMdFiles + fileDir・md エディタへの md の D&D =
 *       saveDroppedMdAsSubpageFromPath）は md のフォルダの中の画像と 📎 を運び、外は運ばない
 * AC-8: 中身だけ届く D&D（A1 = processDropFilesImport）は HTML・md のローカル参照の数を結果に載せる（参照の無いものは 0）
 * AC-9: フォルダ取り込みで HTML が参照するファイルは別の node にならず、二重にコピーされない（a.html ⇄ b.html も 1 回ずつ）。
 *       HTML がリンクする md だけは例外で page・md 項目のまま（D9 — HTML の転送は files/ にただの写しを運ぶ）
 *
 * 後から cell を足す人へ（ツリーの T* など）: 上のヘルパー（tmp / put / listFiles / flatten / makeSite / makeNote /
 * folderDeps / makeMdFolder / assertHtmlResolves / assertMdResolves / contentCounts / requireWithVscodeStub）は
 * そのまま使える。assertHtmlResolves は「コピーした HTML（とたどれる HTML・CSS）のローカル URL が、取り込み先の中の
 * 実在するファイルを指す」ことを html-asset-refs で走査して確かめる（ファイルがあるかだけを見ない）。
 * フォルダの HTML だけの closure（md をたどらない）は folder-import の computeHtmlClosure。
 */
import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as url from 'url';

const ROOT = path.resolve(__dirname, '..', '..');
const SRC_PREFIX = path.join(ROOT, 'src') + path.sep;

// eslint-disable-next-line @typescript-eslint/no-var-requires
const refsLib = require('../../src/shared/html-asset-refs');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const mdLinkParser = require('../../src/shared/markdown-link-parser');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const fileImport = require('../../src/shared/file-import');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const dropImport = require('../../src/shared/drop-import');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const mdImport = require('../../src/shared/markdown-import');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const subpage = require('../../src/shared/md-subpage-utils');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const folderImport = require('../../src/shared/folder-import');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const hat = require('../../src/shared/html-asset-transfer');

// ────────────────────────────────────────────
// ヘルパー（ほかの cell でも使う）
// ────────────────────────────────────────────

/** 一時フォルダ（realpath。macOS の /var → /private/var で比較がずれないように） */
function tmp(prefix: string): string {
    return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}
function put(p: string, content: string | Buffer): void {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
}
function read(p: string): string { return fs.readFileSync(p, 'utf8'); }

/** dir の下のファイルの一覧（'/' 区切りの相対パス・名前順） */
function listFiles(dir: string): string[] {
    const out: string[] = [];
    const walk = (d: string): void => {
        if (!fs.existsSync(d)) { return; }
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            const p = path.join(d, e.name);
            if (e.isDirectory()) { walk(p); } else { out.push(path.relative(dir, p).split(path.sep).join('/')); }
        }
    };
    walk(dir);
    return out.sort();
}

/** Import folder の entries 木 → `<親>/<kind>:<name>` の並び */
function flatten(entries: any[], prefix = ''): string[] {
    const out: string[] = [];
    for (const e of entries) {
        out.push(`${prefix}${e.kind}:${e.name}`);
        if (e.kind === 'dir') { out.push(...flatten(e.children, `${prefix}${e.name}/`)); }
    }
    return out;
}

function isInside(abs: string, dir: string): boolean {
    const rel = path.relative(dir, abs);
    return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** HTML・CSS の 1 ファイルのローカル参照（書いてある URL と、それを解決した絶対パス） */
function localRefsOf(fileAbs: string): Array<{ raw: string; abs: string }> {
    const text = fs.readFileSync(fileAbs).toString('latin1');
    const isCss = /\.css$/i.test(fileAbs);
    const refs = isCss ? refsLib.scanCssRefs(text) : refsLib.scanHtmlRefs(text).refs;
    const out: Array<{ raw: string; abs: string }> = [];
    for (const r of refs) {
        // 文字参照は HTML の属性（style 属性の CSS を含む）だけ戻す（engine と同じ）
        const inAttr = !(r.kind === 'css-url' || r.kind === 'css-import') || r.attr === 'style';
        const u = inAttr ? refsLib.decodeEntities(r.raw) : r.raw;
        if (!refsLib.isLocalRef(u)) { continue; }
        const p = refsLib.splitRefSuffix(String(u).trim().replace(/\\/g, '/')).path;
        let abs: string;
        if (/^file:/i.test(p)) {
            abs = url.fileURLToPath(p);
        } else {
            let dec = p;
            try { dec = decodeURIComponent(p); } catch { /* そのまま */ }
            abs = path.isAbsolute(dec) ? dec : path.resolve(path.dirname(fileAbs), dec);
        }
        out.push({ raw: r.raw, abs });
    }
    return out;
}

/**
 * コピーした HTML（とそこからたどれる HTML・CSS）のローカル URL が、すべて `within` の中の実在のファイルを指す。
 * keep = 書き換えずに元のまま残るはずの URL（D2 の外を指す参照）。残っていることも確かめる。
 * @returns たどった HTML・CSS の絶対パス
 */
function assertHtmlResolves(htmlAbs: string, opts: { within: string; keep?: string[] }): string[] {
    const keep = new Set(opts.keep || []);
    const keptSeen = new Set<string>();
    const seen = new Set<string>();
    const queue = [htmlAbs];
    let refs = 0;
    while (queue.length > 0) {
        const f = queue.shift()!;
        if (seen.has(f)) { continue; }
        seen.add(f);
        for (const r of localRefsOf(f)) {
            if (keep.has(r.raw)) { keptSeen.add(r.raw); continue; }
            refs++;
            expect(fs.existsSync(r.abs), `${path.basename(f)} の ${r.raw} → ${r.abs} が無い（リンク切れ）`).toBe(true);
            expect(isInside(r.abs, opts.within), `${path.basename(f)} の ${r.raw} が取り込み先の外（${r.abs}）を指している`).toBe(true);
            if (/\.(html?|css)$/i.test(r.abs)) { queue.push(r.abs); }
        }
    }
    expect(refs, `${path.basename(htmlAbs)} にローカル参照が 1 つも無い（書き換えで消えた）`).toBeGreaterThan(0);
    for (const k of keep) { expect(keptSeen.has(k), `外を指す ${k} が元のまま残っていない`).toBe(true); }
    return Array.from(seen);
}

/**
 * md のローカルのリンク・画像（http 等・#… を除く）が、すべて `within` の中の実在のファイルを指す。
 * keep = 書き換えずに元のまま残るはずの URL。@returns 確かめた参照の数
 */
function assertMdResolves(mdAbs: string, opts: { within: string; keep?: string[] }): number {
    const body = read(mdAbs);
    const keep = new Set(opts.keep || []);
    let n = 0;
    for (const t of mdLinkParser.parseMarkdownLinks(body) as Array<{ url: string }>) {
        const u = String(t.url || '').trim();
        if (!u || /^(https?:|data:|mailto:|fractal:|#)/i.test(u) || keep.has(u)) { continue; }
        let dec = u.split(/[?#]/)[0];
        try { dec = decodeURIComponent(dec); } catch { /* そのまま */ }
        const abs = path.resolve(path.dirname(mdAbs), dec);
        expect(fs.existsSync(abs), `${path.basename(mdAbs)} の ${u} → ${abs} が無い（リンク切れ）`).toBe(true);
        expect(isInside(abs, opts.within), `${path.basename(mdAbs)} の ${u} が取り込み先の外を指している`).toBe(true);
        n++;
    }
    for (const k of keep) { expect(body.includes(`](${k})`), `外を指す ${k} が元のまま残っていない`).toBe(true); }
    return n;
}

/**
 * 典型的な HTML のフォルダ: 画像・srcset・CSS（とその中の画像・フォント）・PDF・リンク先の HTML・外部 URL・
 * フォルダの外を指す参照（root/outside-secret.png — D2 で運ばれてはいけない）。tag は中身の区別用。
 * backLink（既定 true）: sub/other.html が page.html へ戻るリンクを持つ（循環）。フォルダ取り込みでは
 * ADRL-0110 の循環 root ルール（走査順 = フォルダ先行の先頭が root）で sub/other.html が node になる。
 */
function makeSite(tag = 'A', opts?: { backLink?: boolean }) {
    const root = tmp(`hip-site-${tag}-`);
    const site = path.join(root, 'site');
    put(path.join(root, 'outside-secret.png'), `SECRET-${tag}`);
    put(path.join(site, 'img', 'photo.png'), `PNG-photo-${tag}`);
    put(path.join(site, 'img', 'photo@2x.png'), `PNG-photo2x-${tag}`);
    put(path.join(site, 'img', 'bg.png'), `PNG-bg-${tag}`);
    put(path.join(site, 'fonts', 'f.woff2'), `FONT-${tag}`);
    put(path.join(site, 'docs', 'manual.pdf'), `PDF-${tag}`);
    put(path.join(site, 'css', 'style.css'), 'body{background:url(../img/bg.png)}\n@font-face{src:url("../fonts/f.woff2")}\n');
    put(path.join(site, 'sub', 'other.html'), opts?.backLink === false
        ? '<img src="../img/photo.png">'
        : '<img src="../img/photo.png"><a href="../page.html">back</a>');
    const html = path.join(site, 'page.html');
    const body = [
        '<!DOCTYPE html><html><head><meta charset="utf-8">',
        '<link rel="stylesheet" href="css/style.css"></head><body>',
        '<img src="img/photo.png" srcset="img/photo@2x.png 2x">',
        '<a href="docs/manual.pdf#page=2">manual</a> <a href="sub/other.html">other</a>',
        '<img src="../outside-secret.png"> <a href="https://example.com/x.png">ext</a>',
        '</body></html>',
    ].join('\n');
    put(html, body);
    return {
        root, site, html, body,
        outsideUrl: '../outside-secret.png',
        outsideAbs: path.join(root, 'outside-secret.png'),
        /** note（htmlDestForNote）に入ったときのファイル（HTML は files/、画像は images/、ほかは files/） */
        noteFiles: [
            'files/f.woff2', 'files/manual.pdf', 'files/other.html', 'files/page.html', 'files/style.css',
            'images/bg.png', 'images/photo.png', 'images/photo@2x.png',
        ],
    };
}

/** 取り込み先の note（images/ と files/ は作らない = あるときだけ作られることも見える） */
function makeNote(): { note: string; ctx: { fileDir: string; pageDir: string; imageDir: string; outDir: string } } {
    const note = tmp('hip-note-');
    return { note, ctx: { fileDir: path.join(note, 'files'), pageDir: note, imageDir: path.join(note, 'images'), outDir: note } };
}

/** runFolderImport / runSendToOutliner の deps（通知は記録だけ） */
function folderDeps(ctx: { fileDir: string; pageDir: string; imageDir: string; outDir: string }) {
    const calls = { skipped: [] as number[], limit: [] as string[] };
    return {
        calls,
        deps: {
            confirmLarge: () => true,
            notifyLimitExceeded: (e: string) => { calls.limit.push(e); },
            notifySkipped: (n: number) => { calls.skipped.push(n); },
            pageDir: ctx.pageDir, imageDir: ctx.imageDir, fileDir: ctx.fileDir, outDir: ctx.outDir,
        },
    };
}

function purgeSrcCache(): void {
    for (const k of Object.keys(require.cache)) { if (k.startsWith(SRC_PREFIX)) { delete require.cache[k]; } }
}
/** vscode を import する host の module を stub で読む。shown に showWarningMessage の文言が積まれる */
function requireWithVscodeStub(modulePath: string, shown: string[] = [], openDialog?: string): any {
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
                window: {
                    showErrorMessage: () => undefined,
                    showInformationMessage: () => undefined,
                    showWarningMessage: (m: string) => { shown.push(m); return Promise.resolve(undefined); },
                    showOpenDialog: async () => (openDialog ? [{ fsPath: openDialog }] : undefined),
                },
                env: { appName: 'Visual Studio Code' }, ViewColumn: {}, EventEmitter: class {},
            };
        }
        // eslint-disable-next-line prefer-rest-params
        return origLoad.apply(this, arguments as any);
    };
    try { return require(modulePath); } finally { Module._load = origLoad; purgeSrcCache(); }
}

/** md のフォルダ（中の画像・📎・subpage と、外を指す画像・📎） */
function makeMdFolder() {
    const root = tmp('hip-md-');
    const dir = path.join(root, 'notes');
    put(path.join(root, 'outside.png'), 'PNG-outside');
    put(path.join(root, 'outside.pdf'), 'PDF-outside');
    put(path.join(dir, 'images', 'a.png'), 'PNG-a');
    put(path.join(dir, 'images', 's.png'), 'PNG-s');
    put(path.join(dir, 'files', 'spec.pdf'), 'PDF-spec');
    put(path.join(dir, 'sub.md'), '# Sub\n\n![s](images/s.png)\n');
    const md = path.join(dir, 'doc.md');
    put(md, '# Doc\n\n![a](images/a.png)\n\n[📎 spec](files/spec.pdf)\n\n[[Sub]](sub.md)\n\n![up](../outside.png)\n\n[📎 up](../outside.pdf)\n');
    return { root, dir, md, keep: ['../outside.png', '../outside.pdf'] };
}

/**
 * 外を指す symlink を中に持つ md のフォルダ（SEC-2）: pic.png・notes.txt は ../secret/id_rsa、sub.md は ../secret/diary.md を指す。
 * ok.png は中の本物（対照 = 運ばれる）。字面だけで中かどうかを見ると 3 つとも「中」に見える
 */
function makeSymlinkMdFolder() {
    const root = tmp('hip-symmd-');
    const secret = path.join(root, 'secret');
    put(path.join(secret, 'id_rsa'), 'SECRET-KEY');
    put(path.join(secret, 'diary.md'), '# Diary\n\nSECRET-DIARY\n');
    const dir = path.join(root, 'doc');
    put(path.join(dir, 'ok.png'), 'PNG-ok');
    fs.symlinkSync(path.join(secret, 'id_rsa'), path.join(dir, 'pic.png'));
    fs.symlinkSync(path.join(secret, 'id_rsa'), path.join(dir, 'notes.txt'));
    fs.symlinkSync(path.join(secret, 'diary.md'), path.join(dir, 'sub.md'));
    const md = path.join(dir, 'readme.md');
    put(md, '# Readme\n\n![p](pic.png)\n\n[📎 notes](notes.txt)\n\n[[Sub]](sub.md)\n\n![ok](ok.png)\n');
    return { root, dir, md, links: [path.join(dir, 'notes.txt'), path.join(dir, 'pic.png')] };
}

/** 取り込み先のどのファイルにも外を指す symlink の中身（SECRET）が無く、中の本物の画像（ok.png）は入っている */
function assertNoSecretCopied(destDir: string): void {
    const files = listFiles(destDir);
    for (const f of files) {
        expect(read(path.join(destDir, f)).includes('SECRET'), `外を指す symlink の中身が ${f} に入った: ${files}`).toBe(false);
    }
    expect(files.some((f) => /ok\.png$/.test(f) && read(path.join(destDir, f)) === 'PNG-ok'), `中の画像が入っていない: ${files}`).toBe(true);
}

/** md の取り込み結果の確認: 中の画像・📎・subpage は入り、外は入らず URL も元のまま */
function assertMdImported(note: string, pageAbs: string, keep: string[]): void {
    const files = listFiles(note);
    expect(files.some((f) => /^images\/.*a\.png$/.test(f)), `画像が入っていない: ${files}`).toBe(true);
    expect(files, '📎 が入っていない').toContain('files/spec.pdf');
    expect(files, 'subpage が入っていない').toContain('sub.md');
    expect(files.some((f) => f.includes('outside')), `外を指すものが入った: ${files}`).toBe(false);
    expect(assertMdResolves(pageAbs, { within: note, keep })).toBe(3);
    expect(assertMdResolves(path.join(note, 'sub.md'), { within: note })).toBe(1);
}

/** 取り込み先に、元の中身がそれぞれ何回入ったか（二重コピーの検出。中身は fixture で一意にしておく） */
function contentCounts(destDir: string): Map<string, number> {
    const m = new Map<string, number>();
    for (const f of listFiles(destDir)) {
        const c = read(path.join(destDir, f));
        m.set(c, (m.get(c) || 0) + 1);
    }
    return m;
}

/** D2 の「外の参照を運ばなかった」通知（文言は 7 言語。stub では t() が key を返す） */
const OUTSIDE_NOTICE = /htmlAssetsOutsideSkipped|outside its folder|外にある/;

/** queueHtmlAssetResults（400ms でまとめて 1 回）が出し終わるまで待つ */
const afterQueue = (): Promise<void> => new Promise((r) => setTimeout(r, 450));

/**
 * requireWithVscodeStub の複数版: 同じ stub・同じ module のまとまりで読む（html-asset-notify の待ち行列を
 * drop の handler と host で共有させる = provider と同じ形）。i18n は英語で初期化する（文言に {name}・{count} が入る）
 */
function requireManyWithVscodeStub(modulePaths: string[], shown: string[]): any[] {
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
                window: {
                    showErrorMessage: () => undefined,
                    showInformationMessage: () => undefined,
                    showWarningMessage: (m: string) => { shown.push(m); return Promise.resolve(undefined); },
                    showOpenDialog: async () => undefined,
                },
                env: { appName: 'Visual Studio Code' }, ViewColumn: {}, EventEmitter: class {},
            };
        }
        // eslint-disable-next-line prefer-rest-params
        return origLoad.apply(this, arguments as any);
    };
    try {
        const mods = modulePaths.map((p) => require(p));
        require('../../src/i18n/messages').initLocale('en', 'en');
        return mods;
    } finally { Module._load = origLoad; purgeSrcCache(); }
}

// ────────────────────────────────────────────
// AC-3 — 外からの取り込み（場所の分かる口）
// ────────────────────────────────────────────

test.describe('AC-3 外からの取り込みで HTML の参照先がそろって入る', () => {
    test('AC-3 importFiles (A6 / X2) carries an HTML with its images and files; its URLs resolve inside the note', () => {
        const s = makeSite();
        const { note, ctx } = makeNote();
        const pdf2 = path.join(s.site, 'docs', 'manual.pdf');
        const [r, pdf] = fileImport.importFiles([s.html, pdf2], ctx.fileDir, ctx.outDir, { imageDir: ctx.imageDir });

        expect(r.title).toBe('page.html');
        expect(r.filePath, 'filePath は outDir からの相対').toBe('files/page.html');
        expect(r.html.outside, 'フォルダの外を指す参照は運ばず結果に出る').toEqual([s.outsideAbs]);
        expect(r.html.failed).toEqual([]);
        expect(r.html.copied.length, '参照先 7 件（画像 3・CSS・フォント・PDF・リンク先の HTML）').toBe(7);
        // HTML 以外は今のまま（HTML が運んだ manual.pdf とは別に -1 で入る・html は無い）
        expect(pdf).toEqual({ title: 'manual.pdf', filePath: 'files/manual-1.pdf' });
        expect(listFiles(note)).toEqual([...s.noteFiles, 'files/manual-1.pdf'].sort());
        assertHtmlResolves(path.join(note, 'files', 'page.html'), { within: note, keep: [s.outsideUrl] });
        // 元は触らない・外の実体は入っていない
        expect(read(s.html)).toBe(s.body);
        expect(listFiles(note).some((f) => f.includes('outside-secret'))).toBe(false);
    });

    test('AC-3 importFiles puts the HTML images next to fileDir when no imageDir is given', () => {
        const s = makeSite();
        const { note, ctx } = makeNote();
        const [r] = fileImport.importFiles([s.html], ctx.fileDir, ctx.outDir);
        expect(r.filePath).toBe('files/page.html');
        expect(listFiles(note)).toEqual(s.noteFiles);
        assertHtmlResolves(path.join(note, 'files', 'page.html'), { within: note, keep: [s.outsideUrl] });
    });

    test('AC-3 Explorer drop (A3 = processDropVscodeUrisImport) imports an HTML with its assets and reports what stayed outside', async () => {
        const s = makeSite();
        const { note, ctx } = makeNote();
        const txt = path.join(s.root, 'notes.txt');
        put(txt, 'TXT');
        const res = await dropImport.processDropVscodeUrisImport([url.pathToFileURL(s.html).href, url.pathToFileURL(txt).href], ctx);

        expect(res[0]).toMatchObject({ kind: 'file', ok: true, title: 'page.html', filePath: 'files/page.html' });
        expect(res[0].html).toEqual({ name: 'page.html', outside: [s.outsideAbs], failed: [], truncated: false });
        // HTML 以外の結果は今のまま（キーも増えない）
        expect(res[1]).toEqual({ kind: 'file', ok: true, title: 'notes.txt', filePath: 'files/notes.txt' });
        expect(listFiles(note)).toEqual([...s.noteFiles, 'files/notes.txt'].sort());
        assertHtmlResolves(path.join(note, 'files', 'page.html'), { within: note, keep: [s.outsideUrl] });
    });

    test('AC-3 one drop of two HTML files hands both outcomes to onHtmlAssets once; each copy points at its own assets', async () => {
        const a = makeSite('A');
        const b = makeSite('B');
        const { note, ctx } = makeNote();
        const htmlCalls: any[] = [];
        const noPathCalls: any[] = [];
        const posted: any[] = [];
        const handler = dropImport.createDropImportHandler(dropImport.processDropVscodeUrisImport, {
            resolveDirs: () => ctx,
            postMessage: (m: any) => posted.push(m),
            onHtmlAssets: (items: any[]) => htmlCalls.push(items),
            onDropWithoutPath: (items: any[]) => noPathCalls.push(items),
        });
        await handler([url.pathToFileURL(a.html).href, url.pathToFileURL(b.html).href], 'n1', 'after');

        expect(htmlCalls.length, '1 回の drop で 1 回だけ').toBe(1);
        expect(htmlCalls[0].map((x: any) => [x.name, x.result.outside.length])).toEqual([['page.html', 1], ['page.html', 1]]);
        expect(noPathCalls, '場所の分かる drop では D4 の案内を出さない').toEqual([]);
        const results = posted[0].results;
        expect(results.map((r: any) => r.filePath)).toEqual(['files/page.html', 'files/page-1.html']);
        // 2 つ目は名前が衝突した参照先を -N で持ち、自分の参照先（B の中身）を指す
        assertHtmlResolves(path.join(note, 'files', 'page-1.html'), { within: note, keep: [b.outsideUrl] });
        const imgOfB = localRefsOf(path.join(note, 'files', 'page-1.html')).find((r) => /photo(-\d+)?\.png$/.test(r.abs))!;
        expect(read(imgOfB.abs)).toBe('PNG-photo-B');
        const imgOfA = localRefsOf(path.join(note, 'files', 'page.html')).find((r) => /photo(-\d+)?\.png$/.test(r.abs))!;
        expect(read(imgOfA.abs)).toBe('PNG-photo-A');
    });

    test('AC-3 Import folder (A7 / A4) brings an HTML in with its assets; only the HTML becomes a node', async () => {
        const s = makeSite('A', { backLink: false });
        const { note, ctx } = makeNote();
        const { deps, calls } = folderDeps(ctx);
        const outcome = await folderImport.runFolderImport({ ...deps, pickFolder: () => s.site });

        expect(outcome.status).toBe('imported');
        expect(flatten(outcome.entries), 'HTML の参照先（img/ css/ fonts/ docs/ sub/）は node にならない').toEqual(['dir:site', 'site/file:page.html']);
        expect(outcome.entries[0].children[0].filePath).toBe('files/page.html');
        expect(listFiles(note)).toEqual(s.noteFiles);
        assertHtmlResolves(path.join(note, 'files', 'page.html'), { within: note, keep: [s.outsideUrl] });
        expect(outcome.html.map((h: any) => [h.name, h.result.outside])).toEqual([['page.html', [s.outsideAbs]]]);
        expect(calls.skipped).toEqual([]);
    });

    test('AC-3 Send to Outliner with one HTML file (L5) carries its assets; containment is the HTML folder', async () => {
        const s = makeSite();
        const { note, ctx } = makeNote();
        const { deps } = folderDeps(ctx);
        const outcome = await folderImport.runSendToOutliner({ ...deps, roots: [s.html] });

        expect(outcome.status).toBe('imported');
        expect(outcome.entries).toEqual([{ kind: 'file', name: 'page.html', filePath: 'files/page.html' }]);
        expect(listFiles(note)).toEqual(s.noteFiles);
        assertHtmlResolves(path.join(note, 'files', 'page.html'), { within: note, keep: [s.outsideUrl] });
        expect(outcome.html.map((h: any) => h.result.outside)).toEqual([[s.outsideAbs]]);
    });

    test('AC-3 Finder folder drop (A5) materialized into a temp folder carries the HTML references inside that folder', async () => {
        const { note, ctx } = makeNote();
        const mat = dropImport.materializeDroppedFolder({
            name: 'site',
            files: [
                { relPath: 'index.html', kind: 'file', bytesBase64: Buffer.from('<img src="img/a.png"><a href="d/x.pdf">x</a>').toString('base64') },
                { relPath: 'img/a.png', kind: 'image', dataUrl: 'data:image/png;base64,' + Buffer.from('PNG-a').toString('base64') },
                { relPath: 'd/x.pdf', kind: 'file', bytesBase64: Buffer.from('PDF-x').toString('base64') },
            ],
        });
        try {
            const { deps } = folderDeps(ctx);
            const outcome = await folderImport.runSendToOutliner({ ...deps, roots: [mat.root] });
            expect(flatten(outcome.entries)).toEqual(['dir:site', 'site/file:index.html']);
            expect(listFiles(note)).toEqual(['files/index.html', 'files/x.pdf', 'images/a.png']);
            assertHtmlResolves(path.join(note, 'files', 'index.html'), { within: note });
        } finally { fs.rmSync(mat.tmpBase, { recursive: true, force: true }); }
    });

    test('AC-3 the host shows the outside notice once per operation (Send to Outliner of two HTML files, Import folder dialog)', async () => {
        const a = makeSite('A', { backLink: false });
        const b = makeSite('B');
        const shown: string[] = [];
        const host = requireWithVscodeStub('../../src/shared/folder-import-host', shown, a.site);
        const n1 = makeNote();
        const sent = await host.runSendToOutlinerWithDialogs(n1.ctx, [a.html, b.html]);
        expect(sent.status).toBe('imported');
        expect(sent.html.length).toBe(2);
        await afterQueue();   // 通知は待ち行列（同じ操作のほかの分と 1 回にまとめる）
        expect(shown.length, `通知: ${JSON.stringify(shown)}`).toBe(1);
        expect(shown[0]).toMatch(OUTSIDE_NOTICE);

        shown.length = 0;
        const n2 = makeNote();
        const imported = await host.runFolderImportWithDialog(n2.ctx);   // dialog は a.site を返す
        expect(imported.status).toBe('imported');
        await afterQueue();
        expect(shown.length, `通知: ${JSON.stringify(shown)}`).toBe(1);
        expect(shown[0]).toMatch(OUTSIDE_NOTICE);
        assertHtmlResolves(path.join(n2.note, 'files', 'page.html'), { within: n2.note, keep: [a.outsideUrl] });
    });

    test('AC-3 one Explorer drop of a file and a folder shows the outside notice once (the drop handler and the folder import share the queue)', async () => {
        const shown: string[] = [];
        const [host, notify, di] = requireManyWithVscodeStub([
            '../../src/shared/folder-import-host', '../../src/shared/html-asset-notify', '../../src/shared/drop-import',
        ], shown);
        const a = makeSite('A');                          // ファイルとして落とす page.html → ../outside-secret.png
        const b = makeSite('B', { backLink: false });     // フォルダとして落とす site/（page.html → ../outside-secret.png）
        const { note, ctx } = makeNote();
        const posted: any[] = [];
        const sender = { postMessage: (m: any) => posted.push(m) };
        // provider（dropVscodeUrisImport）と同じ順: ファイルは drop の handler（onHtmlAssets = 待ち行列）、フォルダは importDroppedFoldersIntoOut
        const { dirs, others } = di.partitionDroppedUris([url.pathToFileURL(a.html).href, url.pathToFileURL(b.site).href]);
        expect([dirs.length, others.length]).toEqual([1, 1]);
        const handler = di.createDropImportHandler(di.processDropVscodeUrisImport, {
            resolveDirs: () => ctx, postMessage: sender.postMessage, onHtmlAssets: notify.queueHtmlAssetResults,
        });
        await handler(others, 'n1', 'after');
        await host.importDroppedFoldersIntoOut(ctx, dirs, sender, 'n1', 'after');
        expect(posted.map((m) => m.type)).toEqual(['dropFilesResult', 'importFolderResult']);
        await afterQueue();
        const notices = shown.filter((m) => OUTSIDE_NOTICE.test(m));
        expect(notices, `通知: ${JSON.stringify(shown)}`).toHaveLength(1);
        expect(notices[0]).toContain('2 file(s)');
        assertHtmlResolves(path.join(note, 'files', 'page.html'), { within: note, keep: [a.outsideUrl] });
    });
});

// ────────────────────────────────────────────
// AC-4 — md の 1 枚取り込みの口（D3）
// ────────────────────────────────────────────

test.describe('AC-4 md の 1 枚取り込みの口は md のフォルダの中の画像と 📎 を運ぶ', () => {
    test('AC-4 Explorer drop of an md (A3) brings its images, 📎 files and subpages from its folder, not the ones outside', async () => {
        const m = makeMdFolder();
        const { note, ctx } = makeNote();
        const res = await dropImport.processDropVscodeUrisImport([url.pathToFileURL(m.md).href], ctx);
        expect(res[0]).toMatchObject({ kind: 'md', ok: true, title: 'Doc' });
        assertMdImported(note, path.join(note, `${res[0].pageId}.md`), m.keep);
    });

    test('AC-4 importMdFiles with fileDir (Import .md files) uses the same canon; without fileDir the legacy path is unchanged', () => {
        const m = makeMdFolder();
        const a = makeNote();
        const [r] = mdImport.importMdFiles([m.md], a.ctx.pageDir, a.ctx.imageDir, { fileDir: a.ctx.fileDir });
        expect(r.title).toBe('Doc');
        assertMdImported(a.note, path.join(a.note, `${r.pageId}.md`), m.keep);

        // 移行前の呼び出し（fileDir なし）は今のまま: 画像だけ（外の画像も）image_<ts>_ の名前で、📎 は運ばない
        const b = makeNote();
        const [legacy] = mdImport.importMdFiles([m.md], b.ctx.pageDir, b.ctx.imageDir);
        const files = listFiles(b.note);
        expect(files.filter((f) => /^images\/image_\d+_[a-z0-9]+\.png$/.test(f)).length).toBe(2);
        expect(files.some((f) => f.startsWith('files/'))).toBe(false);
        expect(legacy.content).toContain('[📎 spec](files/spec.pdf)');
    });

    test('AC-4 an md dropped on an md editor (M2 = saveDroppedMdAsSubpageFromPath) carries its assets next to the target md', () => {
        const root = tmp('hip-sub-');
        const note = path.join(root, 'note');
        const target = path.join(note, 'main.md');
        put(target, '# Main\n');
        const ext = path.join(root, 'ext');
        put(path.join(root, 'o.png'), 'PNG-o');
        put(path.join(ext, 'images', 'a.png'), 'PNG-a');
        put(path.join(ext, 'files', 'd.pdf'), 'PDF-d');
        put(path.join(ext, 's.md'), '# S\n');
        const src = path.join(ext, 'drop.md');
        const body = '# Dropped Page\n\n![a](images/a.png)\n\n[📎 d](files/d.pdf)\n\n[[S]](s.md)\n\n![o](../o.png)\n';
        put(src, body);

        const r = subpage.saveDroppedMdAsSubpageFromPath(target, src);
        expect(r).toEqual({ relPath: 'drop.md', title: 'Dropped Page', fileName: 'drop.md' });
        const files = listFiles(note);
        expect(files.some((f) => /^images\/.*a\.png$/.test(f)), `画像が入っていない: ${files}`).toBe(true);
        expect(files).toContain('files/d.pdf');
        expect(files).toContain('s.md');
        expect(files.some((f) => f.includes('o.png')), `外を指す画像が入った: ${files}`).toBe(false);
        expect(assertMdResolves(path.join(note, 'drop.md'), { within: note, keep: ['../o.png'] })).toBe(3);
        expect(read(src), '元は触らない').toBe(body);

        // 名前の衝突は saveDroppedMdAsSubpage と同じ -N。opts の dir があればそこへ
        const r2 = subpage.saveDroppedMdAsSubpageFromPath(target, src, { imageDir: path.join(note, 'img2'), fileDir: path.join(note, 'att') });
        expect(r2.relPath).toBe('drop-1.md');
        expect(listFiles(path.join(note, 'att'))).toEqual(['d.pdf']);
        expect(listFiles(path.join(note, 'img2')).length).toBe(1);
        expect(assertMdResolves(path.join(note, 'drop-1.md'), { within: note, keep: ['../o.png'] })).toBe(3);
    });

    test('AC-4 saveDroppedMdAsSubpageFromPath carries a 📎 HTML with its references and fills htmlResults', () => {
        const s = makeSite();
        const md = path.join(s.site, 'guide.md');
        put(md, '# Guide\n\n[📎 page](page.html)\n');
        const note = tmp('hip-sub-html-');
        const target = path.join(note, 'main.md');
        put(target, '# Main\n');
        const htmlResults: any[] = [];
        const r = subpage.saveDroppedMdAsSubpageFromPath(target, md, { htmlResults });
        expect(r).toEqual({ relPath: 'guide.md', title: 'Guide', fileName: 'guide.md' });
        expect(listFiles(note)).toEqual([...s.noteFiles, 'guide.md', 'main.md'].sort());
        expect(assertMdResolves(path.join(note, 'guide.md'), { within: note })).toBe(1);
        assertHtmlResolves(path.join(note, 'files', 'page.html'), { within: note, keep: [s.outsideUrl] });
        expect(htmlResults.map((h) => [h.name, h.result.outside])).toEqual([['page.html', [s.outsideAbs]]]);
    });

    test('AC-4 an md whose 📎 is an HTML carries that HTML with its references and reports the outcome', async () => {
        const s = makeSite();
        const md = path.join(s.site, 'guide.md');
        put(md, '# Guide\n\n[📎 page](page.html)\n');
        const { note, ctx } = makeNote();
        const htmlCalls: any[] = [];
        const posted: any[] = [];
        const handler = dropImport.createDropImportHandler(dropImport.processDropVscodeUrisImport, {
            resolveDirs: () => ctx, postMessage: (m: any) => posted.push(m), onHtmlAssets: (items: any[]) => htmlCalls.push(items),
        });
        await handler([url.pathToFileURL(md).href], null, 'after');
        const res = posted[0].results[0];
        expect(res).toMatchObject({ kind: 'md', ok: true, title: 'Guide' });
        expect(listFiles(note)).toEqual([...s.noteFiles, `${res.pageId}.md`].sort());
        expect(assertMdResolves(path.join(note, `${res.pageId}.md`), { within: note })).toBe(1);
        assertHtmlResolves(path.join(note, 'files', 'page.html'), { within: note, keep: [s.outsideUrl] });
        expect(htmlCalls.length).toBe(1);
        expect(htmlCalls[0].map((x: any) => [x.name, x.result.outside])).toEqual([['page.html', [s.outsideAbs]]]);
    });

    test('AC-4 SEC-2 a single-md import copies no image, 📎 file or subpage that is a symlink pointing outside the md folder (every md entry point)', async () => {
        const m = makeSymlinkMdFolder();

        // Import .md files（importMdFiles + fileDir）: 外を指す 2 件は運ばずリンクも元のまま、md の名前で件数を返す
        const a = makeNote();
        const htmlResults: any[] = [];
        const [r] = mdImport.importMdFiles([m.md], a.ctx.pageDir, a.ctx.imageDir, { fileDir: a.ctx.fileDir, htmlResults });
        assertNoSecretCopied(a.note);
        const body = read(path.join(a.note, `${r.pageId}.md`));
        expect(body).toContain('![p](pic.png)');
        expect(body).toContain('[📎 notes](notes.txt)');
        expect(body, 'subpage は運ばない（元の場所を指すリンクになる）').not.toContain('[[Sub]](sub.md)');
        expect(htmlResults.map((h) => [h.name, [...h.result.outside].sort()])).toEqual([['readme.md', m.links]]);

        // エクスプローラーからの D&D（A3 = processDropVscodeUrisImport）
        const b = makeNote();
        const res = await dropImport.processDropVscodeUrisImport([url.pathToFileURL(m.md).href], b.ctx);
        expect(res[0]).toMatchObject({ kind: 'md', ok: true, title: 'Readme' });
        assertNoSecretCopied(b.note);

        // md エディタへの D&D（M2 = saveDroppedMdAsSubpageFromPath）
        const c = tmp('hip-symsub-');
        put(path.join(c, 'main.md'), '# Main\n');
        subpage.saveDroppedMdAsSubpageFromPath(path.join(c, 'main.md'), m.md);
        assertNoSecretCopied(c);

        // Send to Outliner の md 1 件（L5）・Import folder（containment = フォルダ。走査は symlink をたどらない）
        const d = makeNote();
        await folderImport.runSendToOutliner({ ...folderDeps(d.ctx).deps, roots: [m.md] });
        assertNoSecretCopied(d.note);
        const e = makeNote();
        const outcome = await folderImport.runFolderImport({ ...folderDeps(e.ctx).deps, pickFolder: () => m.dir });
        expect(flatten(outcome.entries)).toEqual(['dir:doc', 'doc/md:readme.md']);
        assertNoSecretCopied(e.note);
    });

    test('AC-4 md single-file imports report the md’s own references outside its folder once, named after the md (D2 count)', async () => {
        const m = makeMdFolder();   // doc.md → ../outside.png・../outside.pdf
        const outsideOfM = [path.join(m.root, 'outside.pdf'), path.join(m.root, 'outside.png')];
        const sorted = (xs: Array<{ name: string; result: { outside: string[] } }>) => xs.map((h) => [h.name, [...h.result.outside].sort()]);

        // エクスプローラーからの D&D: md の結果の attachedHtml に入り、dropHtmlOutcomesOf → onHtmlAssets → 通知 1 回
        const shown: string[] = [];
        const [notify] = requireManyWithVscodeStub(['../../src/shared/html-asset-notify'], shown);
        const a = makeNote();
        const res = await dropImport.processDropVscodeUrisImport([url.pathToFileURL(m.md).href], a.ctx);
        expect(sorted(dropImport.dropHtmlOutcomesOf(res))).toEqual([['doc.md', outsideOfM]]);
        const b = makeNote();
        const handler = dropImport.createDropImportHandler(dropImport.processDropVscodeUrisImport, {
            resolveDirs: () => b.ctx, postMessage: () => { /* noop */ }, onHtmlAssets: notify.notifyHtmlAssetResults,
        });
        await handler([url.pathToFileURL(m.md).href], null, 'after');
        expect(shown, `通知: ${JSON.stringify(shown)}`).toHaveLength(1);
        expect(shown[0]).toMatch(OUTSIDE_NOTICE);
        expect(shown[0]).toContain('doc.md');
        expect(shown[0]).toContain('2 file(s)');

        // md エディタへの D&D・Send to Outliner の md 1 件・Import folder も同じ形で返す
        const htmlResults: any[] = [];
        const c = tmp('hip-mdout-');
        put(path.join(c, 'main.md'), '# Main\n');
        subpage.saveDroppedMdAsSubpageFromPath(path.join(c, 'main.md'), m.md, { htmlResults });
        expect(sorted(htmlResults)).toEqual([['doc.md', outsideOfM]]);
        const sent = await folderImport.runSendToOutliner({ ...folderDeps(makeNote().ctx).deps, roots: [m.md] });
        expect(sorted(sent.html)).toEqual([['doc.md', outsideOfM]]);
        const folder = await folderImport.runFolderImport({ ...folderDeps(makeNote().ctx).deps, pickFolder: () => m.dir });
        expect(sorted(folder.html)).toEqual([['doc.md', outsideOfM]]);
        // 外を指すものが無い md は何も積まない（今までどおり）
        const plain = path.join(tmp('hip-mdplain-'), 'p.md');
        put(plain, '# P\n\n![x](x.png)\n');
        put(path.join(path.dirname(plain), 'x.png'), 'PNG-x');
        const none = await dropImport.processDropVscodeUrisImport([url.pathToFileURL(plain).href], makeNote().ctx);
        expect('attachedHtml' in none[0]).toBe(false);
    });

    test('AC-4 an md and its 📎 HTML pointing at the same outside file count it once (the HTML reports it; the md reports only its own)', async () => {
        const s = makeSite();   // page.html → ../outside-secret.png
        const up = path.join(s.root, 'up.png');
        put(up, 'PNG-up');
        const md = path.join(s.site, 'guide.md');
        put(md, '# Guide\n\n![up](../up.png)\n\n![same](../outside-secret.png)\n\n[📎 page](page.html)\n');
        const { note, ctx } = makeNote();
        const res = await dropImport.processDropVscodeUrisImport([url.pathToFileURL(md).href], ctx);
        expect(dropImport.dropHtmlOutcomesOf(res).map((h: any) => [h.name, h.result.outside])).toEqual([
            ['page.html', [s.outsideAbs]],
            ['guide.md', [up]],
        ]);
        assertHtmlResolves(path.join(note, 'files', 'page.html'), { within: note, keep: [s.outsideUrl] });
    });
});

// ────────────────────────────────────────────
// AC-8 — 場所の届かない D&D（中身だけ）
// ────────────────────────────────────────────

test.describe('AC-8 中身だけ届く D&D は本体だけ入れ、運べなかった参照の数を知らせる', () => {
    test('AC-8 Finder drop (A1 = processDropFilesImport) counts the local references of html / md, 0 without, nothing for other files', async () => {
        const { note, ctx } = makeNote();
        const pageBytes = Buffer.from('<img src="img/a.png"><link rel=stylesheet href="s.css"><img src="img/a.png#x"><a href="https://x.example/">x</a>');
        const items = [
            { kind: 'file', name: 'page.html', bytes: new Uint8Array(pageBytes) },
            { kind: 'file', name: 'plain.html', bytes: new Uint8Array(Buffer.from('<p>hi</p><a href="https://x.example/">x</a>')) },
            { kind: 'md', name: 'doc.md', content: '# Doc\n\n![a](images/a.png)\n\n[📎 d](files/d.pdf)\n\n[x](https://x.example/)\n' },
            { kind: 'md', name: 'plain.md', content: '# Plain\n\ntext\n' },
            { kind: 'file', name: 'report.pdf', bytes: new Uint8Array([0x25, 0x50, 0x44, 0x46]) },
        ];
        const noPathCalls: any[] = [];
        const htmlCalls: any[] = [];
        const posted: any[] = [];
        const handler = dropImport.createDropImportHandler(dropImport.processDropFilesImport, {
            resolveDirs: () => ctx, postMessage: (m: any) => posted.push(m),
            onDropWithoutPath: (x: any[]) => noPathCalls.push(x), onHtmlAssets: (x: any[]) => htmlCalls.push(x),
        });
        await handler(items, null, 'after');
        const res = posted[0].results;

        expect(res.map((r: any) => r.unresolvedRefs)).toEqual([2, 0, 2, 0, undefined]);
        expect('unresolvedRefs' in res[4], 'HTML・md 以外の結果は今のまま').toBe(false);
        expect(res.every((r: any) => r.ok)).toBe(true);
        // 本体は 1 バイトも変えずに入る（参照先は運べない）
        expect(fs.readFileSync(path.join(note, 'files', 'page.html')).equals(pageBytes)).toBe(true);
        expect(fs.existsSync(path.join(note, 'images')), '場所が分からないので参照先は入らない').toBe(false);
        // 1 回の drop で 1 回だけ・参照のあるものだけ
        expect(noPathCalls).toEqual([[{ name: 'page.html', count: 2 }, { name: 'doc.md', count: 2 }]]); // 案内はファイル名（md の H1 ではない）
        expect(htmlCalls).toEqual([]);
        expect(dropImport.dropUnresolvedRefsOf(res)).toEqual(noPathCalls[0]);
    });

    test('AC-8 a Finder drop without local references does not ask for the notice', async () => {
        const { ctx } = makeNote();
        const noPathCalls: any[] = [];
        const handler = dropImport.createDropImportHandler(dropImport.processDropFilesImport, {
            resolveDirs: () => ctx, postMessage: () => { /* noop */ }, onDropWithoutPath: (x: any[]) => noPathCalls.push(x),
        });
        await handler([
            { kind: 'file', name: 'plain.html', bytes: new Uint8Array(Buffer.from('<p>hi</p>')) },
            { kind: 'md', name: 'plain.md', content: '# Plain\n' },
        ], null, 'after');
        expect(noPathCalls).toEqual([]);
    });
});

// ────────────────────────────────────────────
// AC-9 — フォルダ取り込みの closure（HTML が参照するファイルは node にしない・二重にコピーしない）
// ────────────────────────────────────────────

test.describe('AC-9 フォルダ取り込みで HTML が参照するファイルは別の node にならず、二重にコピーされない', () => {
    test('AC-9 Import folder: files an HTML references are not separate nodes and are copied once; others stay nodes', async () => {
        const root = tmp('hip-c9-');
        const site = path.join(root, 'site');
        put(path.join(site, 'index.html'), '<link rel="stylesheet" href="css/s.css"><img src="img/a.png">');
        put(path.join(site, 'css', 's.css'), 'body{background:url("../img/bg.png")}');
        put(path.join(site, 'img', 'a.png'), 'PNG-a');
        put(path.join(site, 'img', 'bg.png'), 'PNG-bg');
        put(path.join(site, 'img', 'orphan.png'), 'PNG-orphan');
        put(path.join(site, 'readme.txt'), 'TXT-readme');
        const { note, ctx } = makeNote();
        const { deps } = folderDeps(ctx);
        const outcome = await folderImport.runFolderImport({ ...deps, pickFolder: () => site });

        expect(flatten(outcome.entries)).toEqual([
            'dir:site', 'site/dir:img', 'site/img/file:orphan.png', 'site/file:index.html', 'site/file:readme.txt',
        ]);
        expect(listFiles(note)).toEqual(['files/index.html', 'files/orphan.png', 'files/readme.txt', 'files/s.css', 'images/a.png', 'images/bg.png']);
        for (const [c, n] of contentCounts(note)) { expect(n, `${c} が ${n} 回入った`).toBe(1); }
        assertHtmlResolves(path.join(note, 'files', 'index.html'), { within: note });

        // closure ≡ 複製集合（ADRL-0110）: エンジンが運ぶ集合と同じ
        const walked = folderImport.walkFolderForImport(site);
        const closure = [...folderImport.computeMdClosure(walked.entries, site)].filter((p: string) => isInside(p, site)).sort();
        expect(closure).toEqual(hat.collectHtmlAssetClosure(path.join(site, 'index.html'), { sourceRoots: [site] }).assets.sort());
        // Send to Outliner（フォルダ）も同じ node 木
        const n2 = makeNote();
        const sent = await folderImport.runSendToOutliner({ ...folderDeps(n2.ctx).deps, roots: [site] });
        expect(flatten(sent.entries)).toEqual(flatten(outcome.entries));
    });

    test('AC-9 cycle a.html <-> b.html: the first in walk order becomes the node and the other is carried once', async () => {
        const root = tmp('hip-cyc-');
        const site = path.join(root, 'site');
        put(path.join(site, 'a.html'), '<a href="b.html">b</a><img src="img/x.png">');
        put(path.join(site, 'b.html'), '<a href="a.html#top">a</a><img src="img/y.png">');
        put(path.join(site, 'img', 'x.png'), 'PNG-x');
        put(path.join(site, 'img', 'y.png'), 'PNG-y');
        const { note, ctx } = makeNote();
        const outcome = await folderImport.runFolderImport({ ...folderDeps(ctx).deps, pickFolder: () => site });

        expect(flatten(outcome.entries)).toEqual(['dir:site', 'site/file:a.html']);
        expect(listFiles(note)).toEqual(['files/a.html', 'files/b.html', 'images/x.png', 'images/y.png']);
        const docs = assertHtmlResolves(path.join(note, 'files', 'a.html'), { within: note });
        expect(docs.map((d) => path.basename(d)).sort()).toEqual(['a.html', 'b.html']);
        expect(read(path.join(note, 'files', 'b.html'))).toBe('<a href="a.html#top">a</a><img src="../images/y.png">');
    });

    test('AC-9 a cycle across folders follows the ADRL-0110 walk order (folders first): the sub page is the node and nothing is lost', async () => {
        const s = makeSite();   // sub/other.html ⇄ page.html
        const { note, ctx } = makeNote();
        const outcome = await folderImport.runFolderImport({ ...folderDeps(ctx).deps, pickFolder: () => s.site });

        expect(flatten(outcome.entries)).toEqual(['dir:site', 'site/dir:sub', 'site/sub/file:other.html']);
        // page.html と参照先は other.html の随伴で 1 回ずつ入り、どこにも入らない実体は無い
        expect(listFiles(note)).toEqual(s.noteFiles);
        for (const [c, n] of contentCounts(note)) { expect(n, `${c} が ${n} 回入った`).toBe(1); }
        const docs = assertHtmlResolves(path.join(note, 'files', 'other.html'), { within: note, keep: [s.outsideUrl] });
        expect(docs.map((d) => path.basename(d)).sort()).toEqual(['other.html', 'page.html', 'style.css']);
    });

    test('AC-9 an md 📎 HTML and the files that HTML references are not separate nodes (the md carries them once)', async () => {
        const root = tmp('hip-mdh-');
        const site = path.join(root, 'site');
        put(path.join(site, 'a.md'), '# A\n\n[📎 page](page.html)\n');
        put(path.join(site, 'page.html'), '<img src="img/p.png"><link rel=stylesheet href="s.css">');
        put(path.join(site, 's.css'), 'x{background:url(img/q.png)}');
        put(path.join(site, 'img', 'p.png'), 'PNG-p');
        put(path.join(site, 'img', 'q.png'), 'PNG-q');
        const { note, ctx } = makeNote();
        const outcome = await folderImport.runFolderImport({ ...folderDeps(ctx).deps, pickFolder: () => site });

        expect(flatten(outcome.entries)).toEqual(['dir:site', 'site/md:a.md']);
        const pageId = outcome.entries[0].children[0].pageId;
        expect(listFiles(note)).toEqual([`${pageId}.md`, 'files/page.html', 'files/s.css', 'images/p.png', 'images/q.png'].sort());
        for (const [c, n] of contentCounts(note)) { expect(n, `${c} が ${n} 回入った`).toBe(1); }
        expect(assertMdResolves(path.join(note, `${pageId}.md`), { within: note })).toBe(1);
        assertHtmlResolves(path.join(note, 'files', 'page.html'), { within: note });
        expect(outcome.html.map((h: any) => h.name), 'md が運んだ HTML の結果も outcome に載る').toEqual(['page.html']);
    });

    test('AC-9 an md that an HTML links stays a page node with its own images (D9 exception); the HTML link resolves to a plain copy in files/', async () => {
        const root = tmp('hip-hmd-');
        const site = path.join(root, 'site');
        put(path.join(site, 'index.html'), '<a href="notes.md">notes</a>');
        put(path.join(site, 'notes.md'), '# Notes\n\n![n](n.png)\n');
        put(path.join(site, 'n.png'), 'PNG-n');
        const { note, ctx } = makeNote();
        const outcome = await folderImport.runFolderImport({ ...folderDeps(ctx).deps, pickFolder: () => site });

        // 前の動きのまま: md は page（自分の画像ごと）、n.png は md が運ぶので node にならない
        expect(flatten(outcome.entries)).toEqual(['dir:site', 'site/file:index.html', 'site/md:notes.md']);
        const pageId = outcome.entries[0].children[1].pageId;
        const files = listFiles(note);
        expect(files.filter((f) => !/^images\/copy-\d+-n\.png$/.test(f))).toEqual([`${pageId}.md`, 'files/index.html', 'files/notes.md'].sort());
        expect(files.filter((f) => /^images\/copy-\d+-n\.png$/.test(f)).length, `md の画像が 1 回だけ入っていない: ${files}`).toBe(1);
        expect(assertMdResolves(path.join(note, `${pageId}.md`), { within: note })).toBe(1);
        // HTML のリンクは files/ のただの写し（HTML の転送 = followLinks の既定）を指して切れない
        assertHtmlResolves(path.join(note, 'files', 'index.html'), { within: note });
        expect(read(path.join(note, 'files', 'notes.md'))).toBe('# Notes\n\n![n](n.png)\n');
    });

    test('AC-9 an md <-> HTML cycle: the md (first in walk order) becomes the node and the HTML is carried, so nothing is dropped', async () => {
        const root = tmp('hip-mhc-');
        const site = path.join(root, 'site');
        put(path.join(site, 'a.md'), '# A\n\n[📎 page](p.html)\n');
        put(path.join(site, 'p.html'), '<a href="a.md">back</a><img src="p.png">');
        put(path.join(site, 'p.png'), 'PNG-p');
        const { note, ctx } = makeNote();
        const outcome = await folderImport.runFolderImport({ ...folderDeps(ctx).deps, pickFolder: () => site });

        // root は closure に入れない（入れると a.md も p.html も node にならず何も取り込まれない）
        expect(flatten(outcome.entries)).toEqual(['dir:site', 'site/md:a.md']);
        const pageId = outcome.entries[0].children[0].pageId;
        expect(assertMdResolves(path.join(note, `${pageId}.md`), { within: note })).toBe(1);
        assertHtmlResolves(path.join(note, 'files', 'p.html'), { within: note });
        expect(listFiles(note)).toEqual([`${pageId}.md`, 'files/a.md', 'files/p.html', 'images/p.png'].sort());
    });

    test('AC-9 a reference through a symlink inside the folder is matched by its real file, not left as a second node', async () => {
        const root = tmp('hip-sym-');
        const site = path.join(root, 'site');
        put(path.join(site, 'img', 'a.png'), 'PNG-a');
        fs.symlinkSync(path.join(site, 'img'), path.join(site, 'link'));
        put(path.join(site, 'index.html'), '<img src="link/a.png">');
        const { note, ctx } = makeNote();
        const outcome = await folderImport.runFolderImport({ ...folderDeps(ctx).deps, pickFolder: () => site });

        // 走査は symlink をたどらないので img/a.png が走査の実体。エンジンは link/a.png の実体（img/a.png）を運ぶ
        expect(flatten(outcome.entries)).toEqual(['dir:site', 'site/file:index.html']);
        expect(listFiles(note)).toEqual(['files/index.html', 'images/a.png']);
        assertHtmlResolves(path.join(note, 'files', 'index.html'), { within: note });
    });

    test('AC-9 computeHtmlClosure (for tree folders) applies the HTML rule without following md references; an md the HTML links is not in either closure', () => {
        const root = tmp('hip-hc-');
        const site = path.join(root, 'site');
        put(path.join(site, 'a.md'), '# A\n\n![m](img/m.png)\n');
        put(path.join(site, 'b.markdown'), '# B\n');
        put(path.join(site, 'index.html'), '<img src="img/h.png"><a href="a.md">a</a><a href="b.markdown">b</a>');
        put(path.join(site, 'img', 'm.png'), 'M');
        put(path.join(site, 'img', 'h.png'), 'H');
        const walked = folderImport.walkFolderForImport(site);
        const rel = (s: Set<string>) => [...s].map((p) => path.relative(site, p).split(path.sep).join('/')).sort();
        // D9 の例外: HTML がリンクする md（.md / .markdown）は root のまま（page・md 項目として自分の画像ごと取り込む）
        expect(rel(folderImport.computeHtmlClosure(walked.entries, site))).toEqual(['img/h.png']);
        expect(rel(folderImport.computeMdClosure(walked.entries, site))).toEqual(['img/h.png', 'img/m.png']);
        // md だけのフォルダは今までと同じ（HTML の規則は md の closure を変えない）
        fs.rmSync(path.join(site, 'index.html'));
        const walked2 = folderImport.walkFolderForImport(site);
        expect(rel(folderImport.computeHtmlClosure(walked2.entries, site))).toEqual([]);
        expect(rel(folderImport.computeMdClosure(walked2.entries, site))).toEqual(['img/m.png']);
    });

    test('AC-9 a folder of 150 interlinked HTML pages (20 links each) computes its closure in under 3 s (each HTML is read once per computation)', () => {
        const root = tmp('hip-perf-');
        const site = path.join(root, 'site');
        const N = 150;
        for (let i = 0; i < N; i++) {
            const links = Array.from({ length: 20 }, (_, k) => `<a href="p${(i + k + 1) % N}.html">p</a>`).join('\n');
            put(path.join(site, `p${i}.html`), `<html><body>${links}<img src="img/i${i}.png"></body></html>`);
            put(path.join(site, 'img', `i${i}.png`), `PNG-${i}`);
        }
        const walked = folderImport.walkFolderForImport(site);
        // 計る量は計算そのものの CPU 時間（user + system）。壁時計はほかの worker が機械を使うと何倍にも延びる
        // （手元: 単独 0.85 秒、負荷 39 で 3.6 秒）。共有の読み（createHtmlWalkCache）が無いと CPU 時間で 19 秒超
        const measure = <T>(f: () => T): { value: T; cpuMs: number; wallMs: number } => {
            const c0 = process.cpuUsage();
            const w0 = Date.now();
            const value = f();
            const c = process.cpuUsage(c0);
            return { value, cpuMs: (c.user + c.system) / 1000, wallMs: Date.now() - w0 };
        };
        const mdRun = measure(() => folderImport.computeMdClosure(walked.entries, site));
        const htmlRun = measure(() => folderImport.computeHtmlClosure(walked.entries, site));
        expect(mdRun.cpuMs, `computeMdClosure: CPU ${Math.round(mdRun.cpuMs)}ms / 壁時計 ${mdRun.wallMs}ms`).toBeLessThan(3000);
        expect(htmlRun.cpuMs, `computeHtmlClosure: CPU ${Math.round(htmlRun.cpuMs)}ms / 壁時計 ${htmlRun.wallMs}ms`).toBeLessThan(3000);
        const md: Set<string> = mdRun.value;
        const html: Set<string> = htmlRun.value;
        // リンクだけで閉じたサイト: 走査順の先頭（p0.html）が root、ほかのページと全画像が closure
        expect(md.size).toBe(2 * N - 1);
        expect(md.has(path.join(site, 'p0.html'))).toBe(false);
        expect([...html].sort()).toEqual([...md].sort());
    });
});

// ────────────────────────────────────────────
// T — note ツリーへの外からの口（paths.md T1〜T5。NMH の registerExternal* / registerFolderIntoTree / addTreeFilesFromPaths）
// ────────────────────────────────────────────

/**
 * ツリーの host（notes-message-handler）を NotesFileManager・i18n と同じ module のまとまりで読む。
 * i18n を英語で初期化するので、通知（shown）は {name}・{count} が入った文言で記録される。
 */
function loadTreeHost(shown: string[]): { mh: any; NotesFileManager: any } {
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
                window: {
                    showErrorMessage: () => undefined,
                    showInformationMessage: () => undefined,
                    showWarningMessage: (m: string) => { shown.push(m); return Promise.resolve(undefined); },
                },
                env: { appName: 'Visual Studio Code' }, ViewColumn: {}, EventEmitter: class {},
            };
        }
        // eslint-disable-next-line prefer-rest-params
        return origLoad.apply(this, arguments as any);
    };
    try {
        const mh = require('../../src/shared/notes-message-handler');
        const { NotesFileManager } = require('../../src/shared/notes-file-manager');
        require('../../src/i18n/messages').initLocale('en', 'en');
        return { mh, NotesFileManager };
    } finally { Module._load = origLoad; purgeSrcCache(); }
}

/** 取り込み先の note のファイル（台帳 outline.note を除く） */
function noteFilesOf(note: string): string[] {
    return listFiles(note).filter((f) => f !== 'outline.note');
}
/** ツリーの台帳を `<folder>/<title>` の並びにする（folder は `dir:`、md は `md:`、file は `file:`） */
function treeOf(fm: any): string[] {
    const st = fm.getStructure();
    const out: string[] = [];
    const walk = (ids: string[], prefix: string): void => {
        for (const id of ids) {
            const it = st.items[id];
            if (!it) { continue; }
            if (it.type === 'folder') { out.push(`${prefix}dir:${it.title}`); walk(it.childIds, `${prefix}${it.title}/`); continue; }
            out.push(`${prefix}${it.ext === 'md' ? 'md' : 'file'}:${it.title}`);
        }
    };
    walk(st.rootIds, '');
    return out;
}
const noopSender = { postMessage: () => { /* 一覧の再送は見ない */ } };
const toUri = (p: string): string => url.pathToFileURL(p).href;
/** D4 の案内（VS Code 版 = エクスプローラーからつかむ案内） */
const FINDER_NOTICE = /Dropped from Finder/;

test.describe('T note ツリーへの外からの口', () => {
    test('AC-8 T1 a Finder drop on the tree registers only the bodies and shows the count notice once per drop; none without local refs', async () => {
        const shown: string[] = [];
        const { mh, NotesFileManager } = loadTreeHost(shown);
        const { note } = makeNote();
        const fm = new NotesFileManager(note);
        fm.getStructure();
        const pageBytes = Buffer.from('<img src="img/a.png"><link rel=stylesheet href="s.css"><img src="img/a.png#x"><a href="https://x.example/">x</a>');
        const items = [
            { kind: 'file', name: 'page.html', bytes: pageBytes.toString('base64') },
            { kind: 'file', name: 'plain.html', bytes: Buffer.from('<p>hi</p><a href="https://x.example/">x</a>').toString('base64') },
            { kind: 'md', name: 'doc.md', content: '# Doc\n\n![a](images/a.png)\n\n[📎 d](files/d.pdf)\n\n[x](https://x.example/)\n' },
            { kind: 'md', name: 'plain.md', content: '# Plain\n\ntext\n' },
            { kind: 'file', name: 'report.pdf', bytes: Buffer.from('%PDF').toString('base64') },
        ];
        // provider（notesEditorProvider の notesRegisterExternalMd）と同じ振り分け: md = registerMarkdownFile / file = registerExternalDroppedFileItem
        const platform = {
            notesRegisterExternalMd: (its: any[], parentId: string | null, index: number) => {
                let n = 0;
                for (const it of its) {
                    if (it.kind === 'md') { fm.registerMarkdownFile(it.content, it.name, parentId, index + n); n++; continue; }
                    if (mh.registerExternalDroppedFileItem(fm, it, parentId, index + n)) { n++; }
                }
            },
        };
        await mh.handleNotesMessage({ type: 'notesRegisterExternalMd', items, parentId: null, index: 0 }, fm, noopSender, platform);

        // 本体だけ 1 バイトも変えずに入る（場所が分からないので参照先は入らない）
        expect(fs.readFileSync(path.join(note, 'files', 'page.html')).equals(pageBytes)).toBe(true);
        expect(noteFilesOf(note).filter((f) => f.startsWith('images/')), '参照先が入った').toEqual([]);
        expect(treeOf(fm).length).toBe(5);
        // 1 回の drop で 1 回だけ。参照のある HTML（page.html: 2 件）と md（Doc: 2 件）の合計
        expect(shown.length, `通知: ${JSON.stringify(shown)}`).toBe(1);
        expect(shown[0]).toMatch(FINDER_NOTICE);
        expect(shown[0]).toContain('page.html (+1)');
        expect(shown[0]).toContain('(4)');
        expect(mh.treeDropWithoutPathItems(items)).toEqual([{ name: 'page.html', count: 2 }, { name: 'Doc', count: 2 }]);

        // 参照の無いものだけの drop では出さない
        shown.length = 0;
        await mh.handleNotesMessage({ type: 'notesRegisterExternalMd', items: [items[1], items[3], items[4]], parentId: null, index: 0 }, fm, noopSender, platform);
        expect(shown).toEqual([]);
    });

    test('AC-3 T2 an Explorer drop on the tree registers an HTML with its images and files; other files are unchanged; one outside notice', () => {
        const shown: string[] = [];
        const { mh, NotesFileManager } = loadTreeHost(shown);
        const s = makeSite();
        const { note } = makeNote();
        const fm = new NotesFileManager(note);
        fm.getStructure();
        const txt = path.join(s.root, 'notes.txt');
        put(txt, 'TXT');
        const r = mh.registerExternalDroppedUris(fm, [toUri(s.html), toUri(txt)], null, 0, noopSender);

        expect(r).toEqual({ registered: 2, failed: [] });
        expect(treeOf(fm), 'HTML の参照先は別の項目にならない').toEqual(['file:page.html', 'file:notes.txt']);
        expect(noteFilesOf(note)).toEqual([...s.noteFiles, 'files/notes.txt'].sort());
        assertHtmlResolves(path.join(note, 'files', 'page.html'), { within: note, keep: [s.outsideUrl] });
        expect(read(path.join(note, 'files', 'notes.txt'))).toBe('TXT');
        expect(read(s.html), '元は触らない').toBe(s.body);
        expect(noteFilesOf(note).some((f) => f.includes('outside-secret')), 'D2: 外は運ばない').toBe(false);
        expect(shown.length, `通知: ${JSON.stringify(shown)}`).toBe(1);
        expect(shown[0]).toMatch(OUTSIDE_NOTICE);
    });

    test('AC-4 T2 an md dropped on the tree (Explorer / Electron path) brings its images, 📎 and subpages from its folder, not the outside ones (D3)', () => {
        const shown: string[] = [];
        const { mh, NotesFileManager } = loadTreeHost(shown);
        const m = makeMdFolder();
        const { note } = makeNote();
        const fm = new NotesFileManager(note);
        fm.getStructure();
        const body = read(m.md);
        const r = mh.registerExternalDroppedUris(fm, [toUri(m.md)], null, 0, noopSender);

        expect(r).toEqual({ registered: 1, failed: [] });
        expect(treeOf(fm), 'subpage は台帳に足さない（md の closure）').toEqual(['md:Doc']);
        const id = fm.getStructure().rootIds[0];
        assertMdImported(note, fm.getMdFilePath(id), m.keep);
        expect(read(m.md), '元は触らない').toBe(body);
    });

    test('AC-4 T2 an md whose 📎 is an HTML carries that HTML with its references into the note and reports what stayed outside', () => {
        const shown: string[] = [];
        const { mh, NotesFileManager } = loadTreeHost(shown);
        const s = makeSite();
        const md = path.join(s.site, 'Guide.MD');   // 拡張子が大文字でも md として登録できる
        put(md, '# Guide\n\n[📎 page](page.html)\n');
        const { note } = makeNote();
        const fm = new NotesFileManager(note);
        // 同じ名前の .out 項目があっても登録できる（md の id は今までどおり新しい id）
        const st = fm.getStructure();
        st.items.Guide = { type: 'file', id: 'Guide', title: 'Guide outliner' };
        st.rootIds.push('Guide');
        fm.saveStructure();
        expect(mh.registerExternalDroppedUris(fm, [toUri(md)], null, 0, noopSender)).toEqual({ registered: 1, failed: [] });

        expect(treeOf(fm)).toEqual(['md:Guide', 'file:Guide outliner']);
        const mdAbs = fm.getMdFilePath(fm.getStructure().rootIds[0]);
        expect(path.basename(mdAbs), 'registerMarkdownFile と同じ <id>.md').toMatch(/^[a-z0-9]+\.md$/);
        expect(noteFilesOf(note)).toEqual([path.basename(mdAbs), ...s.noteFiles].sort());
        expect(assertMdResolves(mdAbs, { within: note })).toBe(1);
        assertHtmlResolves(path.join(note, 'files', 'page.html'), { within: note, keep: [s.outsideUrl] });
        expect(shown.length).toBe(1);
        expect(shown[0]).toMatch(OUTSIDE_NOTICE);
    });

    test('AC-3 T5 the tree "+file" (addTreeFilesFromPaths) carries an HTML and an md the same way; one notice for the whole pick', () => {
        const shown: string[] = [];
        const { mh, NotesFileManager } = loadTreeHost(shown);
        const s = makeSite('A', { backLink: false });
        const m = makeMdFolder();
        const { note } = makeNote();
        const fm = new NotesFileManager(note);
        fm.getStructure();
        mh.addTreeFilesFromPaths(fm, [s.html, m.md], noopSender);

        expect(treeOf(fm)).toEqual(['file:page.html', 'md:Doc']);
        assertHtmlResolves(path.join(note, 'files', 'page.html'), { within: note, keep: [s.outsideUrl] });
        assertMdImported(note, fm.getMdFilePath(fm.getStructure().rootIds[1]), m.keep);
        expect(shown.length, `通知: ${JSON.stringify(shown)}`).toBe(1);
        expect(shown[0]).toMatch(OUTSIDE_NOTICE);
    });
});

test.describe('AC-9 ツリーへのフォルダの D&D（T3 / T4）', () => {
    /** AC-9 の Import folder と同じフォルダ（index.html が css/ と img/ の一部を参照。orphan.png と readme.txt は参照されない） */
    function makeClosureSite(): string {
        const root = tmp('hip-t3-');
        const site = path.join(root, 'site');
        put(path.join(site, 'index.html'), '<link rel="stylesheet" href="css/s.css"><img src="img/a.png"><img src="../secret.png">');
        put(path.join(root, 'secret.png'), 'SECRET');
        put(path.join(site, 'css', 's.css'), 'body{background:url("../img/bg.png")}');
        put(path.join(site, 'img', 'a.png'), 'PNG-a');
        put(path.join(site, 'img', 'bg.png'), 'PNG-bg');
        put(path.join(site, 'img', 'orphan.png'), 'PNG-orphan');
        put(path.join(site, 'readme.txt'), 'TXT-readme');
        return site;
    }

    test('AC-9 T3 Explorer folder drop: files an HTML references are not separate tree items or folders and are copied once', () => {
        const shown: string[] = [];
        const { mh, NotesFileManager } = loadTreeHost(shown);
        const site = makeClosureSite();
        const { note } = makeNote();
        const fm = new NotesFileManager(note);
        fm.getStructure();
        const r = mh.registerExternalDroppedUris(fm, [toUri(site)], null, 0, noopSender);

        expect(r).toEqual({ registered: 1, failed: [] });
        // css/ は中身が全部 HTML の参照先なのでフォルダも作らない。img/ は orphan.png が残るので作る
        expect(treeOf(fm)).toEqual(['dir:site', 'site/dir:img', 'site/img/file:orphan.png', 'site/file:index.html', 'site/file:readme.txt']);
        expect(noteFilesOf(note)).toEqual(['files/index.html', 'files/orphan.png', 'files/readme.txt', 'files/s.css', 'images/a.png', 'images/bg.png']);
        for (const [c, n] of contentCounts(note)) { expect(n, `${c.slice(0, 40)} が ${n} 回入った`).toBe(1); }
        assertHtmlResolves(path.join(note, 'files', 'index.html'), { within: note, keep: ['../secret.png'] });
        expect(shown.length, `通知: ${JSON.stringify(shown)}`).toBe(1);
        expect(shown[0]).toMatch(OUTSIDE_NOTICE);
    });

    test('AC-9 T3 a cycle a.html <-> b.html in a tree folder: one becomes the item and the other is carried once', () => {
        const shown: string[] = [];
        const { mh, NotesFileManager } = loadTreeHost(shown);
        const root = tmp('hip-t3c-');
        const site = path.join(root, 'site');
        put(path.join(site, 'a.html'), '<a href="b.html">b</a><img src="img/x.png">');
        put(path.join(site, 'b.html'), '<a href="a.html#top">a</a><img src="img/y.png">');
        put(path.join(site, 'img', 'x.png'), 'PNG-x');
        put(path.join(site, 'img', 'y.png'), 'PNG-y');
        put(path.join(site, 'notes.md'), '# Notes\n');
        const { note } = makeNote();
        const fm = new NotesFileManager(note);
        fm.getStructure();
        expect(mh.registerFolderIntoTree(fm, site, null, 0)).toBe(3);

        expect(treeOf(fm)).toEqual(['dir:site', 'site/file:a.html', 'site/md:Notes']);
        expect(noteFilesOf(note)).toEqual(['files/a.html', 'files/b.html', 'images/x.png', 'images/y.png', 'notes.md']);
        const docs = assertHtmlResolves(path.join(note, 'files', 'a.html'), { within: note });
        expect(docs.map((d) => path.basename(d)).sort()).toEqual(['a.html', 'b.html']);
    });

    test('AC-9 T4 Finder folder drop (materialized temp folder): the HTML carries what is inside that folder; no separate items', () => {
        const shown: string[] = [];
        const { mh, NotesFileManager } = loadTreeHost(shown);
        const { note } = makeNote();
        const fm = new NotesFileManager(note);
        fm.getStructure();
        const made = mh.registerExternalDroppedFolder(fm, {
            name: 'site',
            files: [
                { relPath: 'index.html', kind: 'file', bytesBase64: Buffer.from('<img src="img/a.png"><a href="d/x.pdf">x</a>').toString('base64') },
                { relPath: 'img/a.png', kind: 'image', dataUrl: 'data:image/png;base64,' + Buffer.from('PNG-a').toString('base64') },
                { relPath: 'd/x.pdf', kind: 'file', bytesBase64: Buffer.from('PDF-x').toString('base64') },
                { relPath: 'd/y.pdf', kind: 'file', bytesBase64: Buffer.from('PDF-y').toString('base64') },
            ],
        }, null, 0, noopSender);

        expect(made).toBe(4);
        expect(treeOf(fm), 'img/ は HTML の参照先だけ・d/ は y.pdf が残る').toEqual(['dir:site', 'site/dir:d', 'site/d/file:y.pdf', 'site/file:index.html']);
        expect(noteFilesOf(note)).toEqual(['files/index.html', 'files/x.pdf', 'files/y.pdf', 'images/a.png']);
        assertHtmlResolves(path.join(note, 'files', 'index.html'), { within: note });
    });

    test('AC-9 T3 an md that an HTML in the dropped folder links stays an md item with its own images (D9 exception); the HTML link still resolves', () => {
        const { mh, NotesFileManager } = loadTreeHost([]);
        const root = tmp('hip-t3m-');
        const site = path.join(root, 'site');
        put(path.join(site, 'index.html'), '<a href="notes.md">notes</a><img src="h.png">');
        put(path.join(site, 'h.png'), 'PNG-h');
        put(path.join(site, 'notes.md'), '# Notes\n\n![n](n.png)\n');
        put(path.join(site, 'n.png'), 'PNG-n');
        const { note } = makeNote();
        const fm = new NotesFileManager(note);
        fm.getStructure();
        mh.registerFolderIntoTree(fm, site, null, 0);

        // h.png は HTML が運ぶので項目にしない。md は md 項目のまま（md の参照先 n.png は今までどおり項目にもなる）
        expect(treeOf(fm)).toEqual(['dir:site', 'site/file:index.html', 'site/file:n.png', 'site/md:Notes']);
        const mdId = Object.keys(fm.getStructure().items).find((id) => fm.getStructure().items[id].title === 'Notes');
        expect(assertMdResolves(fm.getMdFilePath(mdId), { within: note })).toBe(1);
        assertHtmlResolves(path.join(note, 'files', 'index.html'), { within: note });
    });

    test('AC-9 T3 a folder without HTML registers exactly as before (every file is an item, md carries its own assets)', () => {
        const { mh, NotesFileManager } = loadTreeHost([]);
        const root = tmp('hip-t3n-');
        const site = path.join(root, 'site');
        put(path.join(site, 'a.md'), '# A\n\n![p](img/p.png)\n');
        put(path.join(site, 'img', 'p.png'), 'PNG-p');
        put(path.join(site, 'img', 'q.png'), 'PNG-q');
        const { note } = makeNote();
        const fm = new NotesFileManager(note);
        fm.getStructure();
        mh.registerFolderIntoTree(fm, site, null, 0);
        // md の参照先も別の項目のまま（HTML の規則は md の扱いを変えない）
        expect(treeOf(fm)).toEqual(['dir:site', 'site/md:A', 'site/dir:img', 'site/img/file:p.png', 'site/img/file:q.png']);
    });
});

test.describe('AC-3 ツリーへのフォルダの D&D の containment（T3）', () => {
    test('AC-3 T3 an HTML in a subfolder may use files elsewhere in the dropped folder (containment = the dropped folder), not outside it', () => {
        const shown: string[] = [];
        const { mh, NotesFileManager } = loadTreeHost(shown);
        const root = tmp('hip-t3r-');
        const site = path.join(root, 'site');
        put(path.join(root, 'outside.png'), 'OUTSIDE');
        put(path.join(site, 'shared', 'logo.png'), 'PNG-logo');
        put(path.join(site, 'pages', 'p.html'), '<img src="../shared/logo.png"><img src="../../outside.png">');
        const { note } = makeNote();
        const fm = new NotesFileManager(note);
        fm.getStructure();
        expect(mh.registerExternalDroppedUris(fm, [toUri(site)], null, 0, noopSender)).toEqual({ registered: 1, failed: [] });

        expect(treeOf(fm), 'shared/ は HTML の参照先だけ').toEqual(['dir:site', 'site/dir:pages', 'site/pages/file:p.html']);
        expect(noteFilesOf(note)).toEqual(['files/p.html', 'images/logo.png']);
        assertHtmlResolves(path.join(note, 'files', 'p.html'), { within: note, keep: ['../../outside.png'] });
        expect(shown.length).toBe(1);
        expect(shown[0]).toMatch(OUTSIDE_NOTICE);
    });
});

// ────────────────────────────────────────────
// AC-4 — ツリーへの md の 1 枚取り込み（T2 / T5）でも、外を指して運ばなかった参照の数を知らせる
// （spec 20261119-1746 D2「件数を知らせる」を D3 の md に。coverage F2 / regressions F5）
// ────────────────────────────────────────────

test.describe('AC-4 T2 / T5 an md that points outside its folder is reported like an HTML', () => {
    test('AC-4 T2 an md dropped on the tree reports its references outside its folder once (count and name)', () => {
        const shown: string[] = [];
        const { mh, NotesFileManager } = loadTreeHost(shown);
        const m = makeMdFolder();   // ../outside.png と ../outside.pdf = 外の 2 件
        const { note } = makeNote();
        const fm = new NotesFileManager(note);
        fm.getStructure();
        expect(mh.registerExternalDroppedUris(fm, [toUri(m.md)], null, 0, noopSender)).toEqual({ registered: 1, failed: [] });

        assertMdImported(note, fm.getMdFilePath(fm.getStructure().rootIds[0]), m.keep);
        expect(shown.length, `通知: ${JSON.stringify(shown)}`).toBe(1);
        expect(shown[0]).toMatch(OUTSIDE_NOTICE);
        expect(shown[0]).toContain('2 file(s) referenced by doc.md');

        // 外を指さない md では出さない
        shown.length = 0;
        const plain = path.join(m.dir, 'plain.md');
        put(plain, '# Plain\n\n![a](images/a.png)\n\n![gone](images/missing.png)\n');
        expect(mh.registerExternalDroppedUris(fm, [toUri(plain)], null, 0, noopSender)).toEqual({ registered: 1, failed: [] });
        expect(shown, '無い参照（missing）は外として数えない').toEqual([]);
    });

    test('AC-4 T2 the outside references of an md\'s 📎 HTML are counted once (by the HTML), the md\'s own ones are added', () => {
        const shown: string[] = [];
        const { mh, NotesFileManager } = loadTreeHost(shown);
        const s = makeSite();   // page.html の ../outside-secret.png = 外の 1 件
        const md = path.join(s.site, 'guide.md');
        put(md, '# Guide\n\n[📎 page](page.html)\n');
        const { note } = makeNote();
        const fm = new NotesFileManager(note);
        fm.getStructure();
        expect(mh.registerExternalDroppedUris(fm, [toUri(md)], null, 0, noopSender)).toEqual({ registered: 1, failed: [] });
        expect(shown.length).toBe(1);
        expect(shown[0], 'md の 📎 の HTML の外の参照を 2 回数えた').toContain('1 file(s) referenced by page.html are outside');

        // md 自身も外を指す → md の分が足される（HTML の分は 1 回のまま）
        shown.length = 0;
        const md2 = path.join(s.site, 'guide2.md');
        put(md2, '# Guide2\n\n[📎 page](page.html)\n\n![up](../outside-secret.png)\n');
        expect(mh.registerExternalDroppedUris(fm, [toUri(md2)], null, 0, noopSender)).toEqual({ registered: 1, failed: [] });
        expect(shown.length).toBe(1);
        expect(shown[0]).toContain('2 file(s) referenced by page.html (+1)');
    });

    test('AC-4 T5 the tree "+file" with an HTML and an md shows one notice that counts both', () => {
        const shown: string[] = [];
        const { mh, NotesFileManager } = loadTreeHost(shown);
        const s = makeSite('A', { backLink: false });   // 外 1 件
        const m = makeMdFolder();                         // 外 2 件
        const { note } = makeNote();
        const fm = new NotesFileManager(note);
        fm.getStructure();
        mh.addTreeFilesFromPaths(fm, [s.html, m.md], noopSender);

        expect(treeOf(fm)).toEqual(['file:page.html', 'md:Doc']);
        expect(shown.length, `通知: ${JSON.stringify(shown)}`).toBe(1);
        expect(shown[0]).toContain('3 file(s) referenced by page.html (+1)');
    });
});
