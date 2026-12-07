/**
 * spec 20261207-1323-cleanup-reference-safety — Clean Unused Files の参照の書き方の表（CRS-AC-1〜3）
 *
 * 1 行 = 1 つの note（temp dir に組む）を本物のスキャン（cleanup-core.scanSingleNoteCore / scanNoteCleanup = 正典 note-references）に
 * かける。各行は「使っているファイル（protect）は候補に出ない」と「どこからも使っていない対照（images/zz-orphan.png）は候補に出る」
 * （スキャンが止まっていないこと）を確かめる。CRS-AC-3 は「候補を出さず理由を返す」。
 *
 *   CRS-AC-1 md のリンクの書き方（空白・全角空白・括弧・<>・title・%xx・?#・リンクの中の画像・閉じない [・参照スタイル・生 HTML・
 *            📎 の無いリンク・files/ の画像・.markdown・大文字小文字・NFC/NFD）と、.out / canvas の知らない欄・version・置き場所
 *   CRS-AC-2 In-App リンク（node の文字・md 本文・canvas のリンクカード・page・ほかの note）だけが指すサブページとその画像
 *   CRS-AC-3 読めない outline.note / .out / canvas / md / HTML・古い置き方・隠しフォルダ・入れ子の note・note の外を指す symlink
 *   （+ Clean Unused Files の画面: 確かめられなかった note を先頭に出す・消す直前に数え直す・数える前に保存待ちの編集を書き出す —
 *     VS Code の UI だけ差し替えて本物の runNotesCleanup を動かす。名前は CRS-AC-3 / CRS-AC-4）
 *
 * 直す前のコードで全部落ちることの確かめ方（counterfactual）:
 *   (a) 直す前の commit を丸ごと写して、このファイルだけ置いて回す（38 件すべて failed を確かめた）:
 *       git archive <直す前の commit> | tar -x -C /tmp/head && ln -s $PWD/node_modules /tmp/head/node_modules
 *       （/tmp/head の playwright.config.ts の port を 3000 以外に変え、npm run compile && npm run test:build:all してから）
 *       cp test/unit/cleanup-reference-forms.spec.ts /tmp/head/test/unit/ && (cd /tmp/head && npx playwright test test/unit/cleanup-reference-forms.spec.ts)
 *   (b) 手早く: 直す前の src だけを写して CRS_CORE / CRS_CMD で差し替える（画面の 1 件 — standalone-notes.html — を除く）
 *       git archive <直す前の commit> src | tar -x -C /tmp/crs-head
 *       CRS_CORE=/tmp/crs-head/src/shared/cleanup-core.ts CRS_CMD=/tmp/crs-head/src/notesCleanupCommand.ts \
 *         npx playwright test test/unit/cleanup-reference-forms.spec.ts
 */
import { test, expect } from '@playwright/test';
import { spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const core = require(process.env.CRS_CORE || '../../src/shared/cleanup-core');
const SHARED = path.dirname(require.resolve(process.env.CRS_CORE || '../../src/shared/cleanup-core'));
const CMD_PATH = process.env.CRS_CMD || path.join(__dirname, '../../src/notesCleanupCommand');

const FOLD = process.platform === 'darwin' || process.platform === 'win32';
const CAN_CHMOD = process.platform !== 'win32' && typeof process.getuid === 'function' && process.getuid() !== 0;
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const ORPHAN = 'images/zz-orphan.png';

// ── fixture helpers ──

function mkRoot(): string {
    return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crs-forms-')));
}
function mkNote(root = mkRoot(), name = 'note'): string {
    const dir = path.join(root, name);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
}
function put(dir: string, rel: string, content: string | Buffer = PNG): string {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
    return abs;
}
interface LedgerItem { id: string; ext?: string; filename?: string; title?: string; type?: string; folderPath?: string }
function ledger(dir: string, items: LedgerItem[]): void {
    const map: Record<string, unknown> = {};
    for (const it of items) {
        map[it.id] = { type: it.type ?? 'file', id: it.id, title: it.title ?? it.id, ...(it.ext !== undefined ? { ext: it.ext } : {}), ...(it.filename ? { filename: it.filename } : {}), ...(it.folderPath ? { folderPath: it.folderPath } : {}) };
    }
    put(dir, 'outline.note', JSON.stringify({ version: 1, rootIds: items.map((i) => i.id), items: map }, null, 2));
}
/** md 項目（台帳に ext 'md' で登録した note 直下の <id>.md） */
function mdItem(id: string): LedgerItem { return { id, ext: 'md', title: id }; }
/** flat の .out（pageDir '.'）。nodes: id → node */
function outFile(dir: string, id: string, nodes: Record<string, Record<string, unknown>>, extra: Record<string, unknown> = {}): LedgerItem {
    const rootIds = Object.keys(nodes);
    const full: Record<string, unknown> = {};
    for (const [nid, n] of Object.entries(nodes)) { full[nid] = { id: nid, text: '', parentId: null, children: [], ...n }; }
    put(dir, `${id}.out`, JSON.stringify({ version: 1, title: id, pageDir: '.', imageDir: './images', fileDir: './files', rootIds, nodes: full, ...extra }, null, 2));
    return { id, title: id };
}
function canvasFile(dir: string, rel: string, content: unknown): void {
    put(dir, rel, typeof content === 'string' ? content : JSON.stringify(content, null, 2));
}
const nfc = (s: string) => s.normalize('NFC');
const rel = (p: string) => nfc(p.split(path.sep).join('/'));

async function candidatesOf(dir: string, opts?: unknown): Promise<Set<string>> {
    const warn = console.warn;
    console.warn = () => { /* skip の理由は scanNoteCleanup で確かめる */ };
    try {
        const list = await core.scanSingleNoteCore(dir, opts) as Array<{ relPath: string }>;
        return new Set(list.map((c) => rel(c.relPath)));
    } finally {
        console.warn = warn;
    }
}

/** protect は候補に出ない・ORPHAN（対照）は候補に出る */
async function expectProtected(dir: string, protect: string[], opts?: unknown, orphans: string[] = [ORPHAN]): Promise<void> {
    for (const p of protect) { expect(fs.existsSync(path.join(dir, p)), `fixture: ${p} exists`).toBe(true); }
    const c = await candidatesOf(dir, opts);
    const listed = protect.map(nfc).filter((p) => c.has(p));
    expect(listed, `used files must not be offered for deletion (candidates: ${[...c].join(', ')})`).toEqual([]);
    for (const o of orphans) { expect(c.has(nfc(o)), `control ${o} is still offered (the scan ran)`).toBe(true); }
}

/** 候補を出さず（対照も出ない）、理由（kind）を返す */
async function expectSkipped(dir: string, kinds: string[]): Promise<void> {
    const c = await candidatesOf(dir);
    expect([...c], 'a note that cannot be counted offers nothing').toEqual([]);
    const scan = await core.scanNoteCleanup(dir);
    expect(scan.candidates).toEqual([]);
    const got = (scan.skipped as Array<{ kind: string; path: string }>).map((s) => s.kind);
    for (const k of kinds) { expect(got, `reason ${k}`).toContain(k); }
    for (const s of scan.skipped as Array<{ path: string }>) { expect(path.isAbsolute(s.path)).toBe(true); }
}

// ═══════════════════════════════════════════════════════════════════════════
// CRS-AC-1 md のリンクの書き方（と .out / canvas の書き方）
// ═══════════════════════════════════════════════════════════════════════════

interface FormRow {
    id: string;
    title: string;
    findings: string;
    /** note を組み、使っているファイル（note からの相対パス）を返す */
    build(dir: string): string[];
    only?: boolean;
    skip?: boolean;
}

const MD_FORMS: FormRow[] = [
    {
        id: 'F01', title: '空白・全角空白・括弧の入った subpage 名（Fractal が D&D で書く [[名前]](名前.md)）', findings: 'CEN-01 CU-02',
        build(dir) {
            ledger(dir, [mdItem('main')]);
            put(dir, 'main.md', '# Main\n\n[[Meeting Notes]](Meeting Notes.md)\n\n[[議事録　12月]](議事録　12月.md)\n\n[[memo(1)]](memo(1).md)\n');
            put(dir, 'Meeting Notes.md', '# MN\n\n![](images/mn.png)\n\n[📎 agenda.pdf](files/agenda.pdf)\n');
            put(dir, '議事録　12月.md', '# 議事録\n\n![](images/板書.png)\n');
            put(dir, 'memo(1).md', '# memo\n\n![](images/memo-img.png)\n');
            put(dir, 'images/mn.png'); put(dir, 'files/agenda.pdf', 'PDF'); put(dir, 'images/板書.png'); put(dir, 'images/memo-img.png');
            return ['Meeting Notes.md', '議事録　12月.md', 'memo(1).md', 'images/mn.png', 'files/agenda.pdf', 'images/板書.png', 'images/memo-img.png'];
        },
    },
    {
        id: 'F02', title: '<…> で囲んだ URL・title 付きのリンクと画像', findings: 'CEN-01 CU-02 CU-07 CEN-10',
        build(dir) {
            ledger(dir, [mdItem('main')]);
            put(dir, 'main.md', '# Main\n\n[[a]](<My Page.md>)\n\n[b](b.md "t")\n\n![c](images/chart.png "Q3")\n\n[📎 s](files/spec.pdf \'v2\')\n\n![alt](<images/t b.png> "t")\n');
            put(dir, 'My Page.md', '# My\n'); put(dir, 'b.md', '# b\n');
            put(dir, 'images/chart.png'); put(dir, 'files/spec.pdf', 'PDF'); put(dir, 'images/t b.png');
            return ['My Page.md', 'b.md', 'images/chart.png', 'files/spec.pdf', 'images/t b.png'];
        },
    },
    {
        id: 'F03', title: '%xx（percent-encode）で書いた画像・添付・subpage', findings: 'CEN-08 CU-07',
        build(dir) {
            ledger(dir, [mdItem('main')]);
            put(dir, 'main.md', '# Main\n\n![](images/my%20photo.png)\n\n![](images/%E5%86%99%E7%9C%9F.png)\n\n[📎 annual report.pdf](files/annual%20report.pdf)\n\n[[sub page]](sub%20page.md)\n\n[📎 Invoice #13.pdf](files/Invoice%20%2313.pdf)\n');
            put(dir, 'images/my photo.png'); put(dir, 'images/写真.png'); put(dir, 'files/annual report.pdf', 'PDF'); put(dir, 'sub page.md', '# sub\n'); put(dir, 'files/Invoice #13.pdf', 'PDF');
            return ['images/my photo.png', 'images/写真.png', 'files/annual report.pdf', 'sub page.md', 'files/Invoice #13.pdf'];
        },
    },
    {
        id: 'F04', title: '名前に # ? を含む添付・画像（md エディタが元の名前で書く）と ?query #fragment 付きの URL', findings: 'CU-06',
        build(dir) {
            ledger(dir, [mdItem('main')]);
            put(dir, 'main.md', '# Main\n\n[📎 Invoice #12.pdf](files/Invoice #12.pdf)\n\n![](images/C#.png)\n\n[📎 what?.pdf](files/what?.pdf)\n\n![](images/q.png?v=2)\n\n[資料](files/doc.pdf#page=3)\n');
            put(dir, 'files/Invoice #12.pdf', 'PDF'); put(dir, 'images/C#.png'); put(dir, 'images/q.png'); put(dir, 'files/doc.pdf', 'PDF');
            const out = ['files/Invoice #12.pdf', 'images/C#.png', 'images/q.png', 'files/doc.pdf'];
            if (process.platform !== 'win32') { put(dir, 'files/what?.pdf', 'PDF'); out.push('files/what?.pdf'); }
            return out;
        },
    },
    {
        id: 'F05', title: '名前に [ ] と対にならない ) を含む添付・画像', findings: 'CU-06',
        build(dir) {
            ledger(dir, [mdItem('main')]);
            put(dir, 'main.md', '# Main\n\n[📎 [Draft] plan.pdf](files/[Draft] plan.pdf)\n\n![](images/smile ).png)\n');
            put(dir, 'files/[Draft] plan.pdf', 'PDF'); put(dir, 'images/smile ).png');
            return ['files/[Draft] plan.pdf', 'images/smile ).png'];
        },
    },
    {
        id: 'F06', title: 'リンクの中の画像・閉じていない [ / ( の後の画像（web から貼った記事・OCR の文字・Notion の書き出し）', findings: 'RN-1 CEN-10',
        build(dir) {
            ledger(dir, [mdItem('p1')]);
            put(dir, 'p1.md', [
                '# Page', '',
                '[![share](images/linked.svg)](https://example.com/share)', '',
                '- [Headline ![video](images/in-link-text.svg)](https://news.example/1)', '',
                '"preproc\\_blocks": [', '',
                '"type": "title", 418, 124', '',
                '![Image](images/after-bracket.png)', '',
                'ok, closed now ]', '',
                '[Notion page (具体的な手順）](Sub%20page%20(%E5%85%B7%E4%BD%93%EF%BC%89.md)', '',
                '![Image](images/after-paren.png)', '',
                '（注: 手順は以下)', '',
                '[![t](images/thumb.png)](files/full.pdf)', '',
            ].join('\n'));
            for (const f of ['images/linked.svg', 'images/in-link-text.svg', 'images/after-bracket.png', 'images/after-paren.png', 'images/thumb.png']) { put(dir, f); }
            put(dir, 'files/full.pdf', 'PDF');
            return ['images/linked.svg', 'images/in-link-text.svg', 'images/after-bracket.png', 'images/after-paren.png', 'images/thumb.png', 'files/full.pdf'];
        },
    },
    {
        id: 'F07', title: '参照スタイルの画像とリンク（[id]: url）', findings: 'CEN-10 CU-11 CU-12',
        build(dir) {
            ledger(dir, [mdItem('main')]);
            put(dir, 'main.md', '# Main\n\n![d][d1] と [資料][r]\n\n[d1]: images/diagram.png\n[r]: files/ref.pdf "title"\n');
            put(dir, 'images/diagram.png'); put(dir, 'files/ref.pdf', 'PDF');
            return ['images/diagram.png', 'files/ref.pdf'];
        },
    },
    {
        id: 'F08', title: 'md の中の生の HTML（引用符の無い src・srcset・video の poster / src・a href・style の url()・picture）', findings: 'CEN-10 CU-12',
        build(dir) {
            ledger(dir, [mdItem('main')]);
            put(dir, 'main.md', [
                '# Main', '',
                '<img src=images/unq.png>', '',
                '<img srcset="images/s1.png 1x, images/s2.png 2x" src="images/s0.png">', '',
                '<video poster="images/poster.png" src="files/clip.mp4"></video>', '',
                '<a href="files/manual.pdf">manual</a> <a href="other.md">other</a>', '',
                '<div style="background:url(images/bg.png)">x</div>', '',
                '<picture><source srcset="images/pic.webp"></picture>', '',
            ].join('\n'));
            for (const f of ['images/unq.png', 'images/s1.png', 'images/s2.png', 'images/s0.png', 'images/poster.png', 'images/bg.png', 'images/pic.webp']) { put(dir, f); }
            put(dir, 'files/clip.mp4', 'MP4'); put(dir, 'files/manual.pdf', 'PDF'); put(dir, 'other.md', '# other\n');
            return ['images/unq.png', 'images/s1.png', 'images/s2.png', 'images/s0.png', 'images/poster.png', 'files/clip.mp4', 'files/manual.pdf', 'other.md', 'images/bg.png', 'images/pic.webp'];
        },
    },
    {
        id: 'F09', title: '📎 の無い files/ へのリンク（HTML ならその参照先も）・files/ の中の画像（drawio の -1 も）・画像へのリンク', findings: 'RN-2 RN-3 CEN-10 CU-12',
        build(dir) {
            ledger(dir, [mdItem('main')]);
            put(dir, 'main.md', '# Main\n\n[契約書](files/contract.pdf)\n\n[PACE](files/page.html)\n\n![files/diagram.drawio.svg](files/diagram.drawio-1.svg)\n\n![photo](files/photo.png)\n\n[full size](images/big.png)\n');
            put(dir, 'files/contract.pdf', 'PDF');
            put(dir, 'files/page.html', '<html><body><img src="page_assets/pic.png"><a href="sub.html">s</a></body></html>');
            put(dir, 'files/page_assets/pic.png'); put(dir, 'files/sub.html', '<html><body>sub</body></html>');
            put(dir, 'files/diagram.drawio-1.svg', '<svg/>'); put(dir, 'files/photo.png'); put(dir, 'images/big.png');
            return ['files/contract.pdf', 'files/page.html', 'files/page_assets/pic.png', 'files/sub.html', 'files/diagram.drawio-1.svg', 'files/photo.png', 'images/big.png'];
        },
    },
    {
        id: 'F10', title: '.markdown の subpage の中の画像・添付', findings: 'CU-09 CEN-10',
        build(dir) {
            ledger(dir, [mdItem('main')]);
            put(dir, 'main.md', '# Main\n\n[[Notes]](notes.markdown)\n');
            put(dir, 'notes.markdown', '# Notes\n\n![](images/k.png)\n\n[📎 k.pdf](files/k.pdf)\n');
            put(dir, 'images/k.png'); put(dir, 'files/k.pdf', 'PDF');
            return ['images/k.png', 'files/k.pdf'];
        },
    },
    {
        id: 'F11', title: 'note の中を指す絶対パス・file:// の URL・webview の resource URL', findings: 'CEN-08 CU-07',
        build(dir) {
            ledger(dir, [mdItem('main')]);
            const fileUrl = pathToFileURL(path.join(dir, 'images', 'fu.png')).href;
            put(dir, 'main.md', `# Main\n\n![](${path.join(dir, 'images', 'abs.png').split(path.sep).join('/')})\n\n![](${fileUrl})\n\n![](https://file%2B.vscode-resource.vscode-cdn.net${dir.split(path.sep).join('/')}/images/wv.png)\n`);
            put(dir, 'images/abs.png'); put(dir, 'images/fu.png'); put(dir, 'images/wv.png');
            return ['images/abs.png', 'images/fu.png', 'images/wv.png'];
        },
    },
    {
        id: 'F12', title: 'サブフォルダの md から ../ で指す画像・添付・md（note の中に収まるもの）', findings: 'NEW-1 CV-4(b)',
        build(dir) {
            ledger(dir, [mdItem('main')]);
            put(dir, 'main.md', '# Main\n\n[[Sub]](sub/x.md)\n');
            put(dir, 'sub/x.md', '# Sub\n\n![](../images/a.png)\n\n[📎 spec.pdf](../files/spec.pdf)\n\n[[Up]](../up.md)\n');
            put(dir, 'images/a.png'); put(dir, 'files/spec.pdf', 'PDF'); put(dir, 'up.md', '# up\n');
            return ['images/a.png', 'files/spec.pdf', 'up.md'];
        },
    },
    {
        id: 'F13', title: 'frontmatter の値（cover: images/… ・ - files/…）', findings: 'CU-12',
        build(dir) {
            ledger(dir, [mdItem('main')]);
            put(dir, 'main.md', '---\ntitle: Main\ncover: images/cover.png\nattachments:\n  - files/fm.pdf\n---\n# Main\n');
            put(dir, 'images/cover.png'); put(dir, 'files/fm.pdf', 'PDF');
            return ['images/cover.png', 'files/fm.pdf'];
        },
    },
    {
        id: 'F14', title: '大文字小文字・NFC / NFD だけが違う参照（md・.out・canvas・ツリーの添付）', findings: 'CEN-09 CU-08 CV-7', skip: !FOLD,
        build(dir) {
            const panf = 'パンフレット'; const button = 'ボタン';
            const o = outFile(dir, 'o1', { n1: { text: 'node', filePath: 'files/Spec.DOCX', images: [`images/${nfc(button)}.png`] } });
            ledger(dir, [mdItem('main'), o, { id: 'c1', ext: 'canvas', title: 'c1' }, { id: 'f1', ext: 'file', filename: 'Budget.XLSX', title: 'Budget' }]);
            put(dir, 'main.md', `# Main\n\n![](images/Logo.PNG)\n\n![](images/${nfc(panf)}.png)\n\n[📎 Report](files/report.pdf)\n`);
            canvasFile(dir, 'c1.canvas', { version: 1, id: 'c1', title: 'c1', items: [{ id: 'i1', type: 'image', x: 0, y: 0, w: 10, h: 10, src: 'images/board-photo.png' }], edges: [] });
            put(dir, 'images/logo.png'); put(dir, `images/${panf.normalize('NFD')}.png`); put(dir, 'files/Report.pdf', 'PDF');
            put(dir, 'files/spec.docx', 'DOCX'); put(dir, `images/${button.normalize('NFD')}.png`); put(dir, 'images/Board-Photo.png'); put(dir, 'files/budget.xlsx', 'XLSX');
            return ['images/logo.png', `images/${panf}.png`, 'files/Report.pdf', 'files/spec.docx', `images/${button}.png`, 'images/Board-Photo.png', 'files/budget.xlsx'];
        },
    },
];

const FILE_FORMS: FormRow[] = [
    {
        id: 'F20', title: 'outliner の node.images が files/ を指す（md から貼った draw.io）', findings: 'CEN-07',
        build(dir) {
            const o = outFile(dir, 'o1', { n1: { text: 'arch', images: ['files/arch.drawio.svg'] } });
            ledger(dir, [o]);
            put(dir, 'files/arch.drawio.svg', '<svg/>');
            return ['files/arch.drawio.svg'];
        },
    },
    {
        id: 'F21', title: 'canvas の知らない version・形（items が object・src が object）・知らない種類と欄（"src" 以外の名前）', findings: 'CV-2 CV-10 CU-13',
        build(dir) {
            ledger(dir, [{ id: 'v99', ext: 'canvas' }, { id: 'v2', ext: 'canvas' }]);
            canvasFile(dir, 'v99.canvas', {
                version: 99, id: 'v99', title: 'future',
                items: { k1: { type: 'image', src: 'images/a.png' }, k2: { type: 'image', src: { path: 'images/b.png' } }, k3: { type: 'pdfpage', file: 'files/deck.pdf', thumb: 'images/thumb.png' } },
                edges: {},
            });
            canvasFile(dir, 'v2.canvas', {
                version: 2, id: 'v2', title: 'unknown kinds',
                items: [{ id: 'i1', type: 'video', x: 0, y: 0, w: 10, h: 10, src: 'files/v.mp4', poster: 'images/poster.png', media: { href: 'files/clip.mp4' } }],
                edges: [],
            });
            for (const f of ['images/a.png', 'images/b.png', 'images/thumb.png', 'images/poster.png']) { put(dir, f); }
            put(dir, 'files/deck.pdf', 'PDF'); put(dir, 'files/v.mp4', 'MP4'); put(dir, 'files/clip.mp4', 'MP4');
            return ['images/a.png', 'images/b.png', 'files/deck.pdf', 'images/thumb.png', 'files/v.mp4', 'images/poster.png', 'files/clip.mp4'];
        },
    },
    {
        id: 'F22', title: '.out の知らない欄・知らない version（新しい版が足した欄・形）', findings: 'D4 CU-13',
        build(dir) {
            const o = outFile(dir, 'o1', { n1: { text: 'node', attachments: [{ path: 'files/att.pdf' }] } }, { cover: 'images/outcover.png' });
            put(dir, 'o2.out', JSON.stringify({ version: 2, title: 'future', nodes: [{ id: 'x', blocks: [{ kind: 'image', ref: 'images/v2.png' }] }] }));
            ledger(dir, [o, { id: 'o2', title: 'o2' }]);
            put(dir, 'files/att.pdf', 'PDF'); put(dir, 'images/outcover.png'); put(dir, 'images/v2.png');
            return ['files/att.pdf', 'images/outcover.png', 'images/v2.png'];
        },
    },
    {
        id: 'F23', title: 'note の files/ やユーザーのフォルダの中の canvas（ファイルのカード）・note 直下の canvas / .out の symlink', findings: 'CV-8 CV-9', skip: process.platform === 'win32',
        build(dir) {
            ledger(dir, [{ id: 'link', ext: 'canvas' }, { id: 'olink', title: 'olink' }]);
            canvasFile(dir, 'files/board.canvas', { version: 2, id: 'board', title: 'b', items: [
                { id: 'i1', type: 'image', x: 0, y: 0, w: 10, h: 10, src: 'images/shot.png' },
                { id: 'i2', type: 'file', x: 0, y: 0, w: 10, h: 10, src: 'files/spec.pdf', name: 'spec.pdf', size: 3 },
            ], edges: [] });
            put(dir, 'files/images/shot.png'); put(dir, 'files/files/spec.pdf', 'PDF');
            canvasFile(dir, 'boards/plan.canvas', { version: 1, id: 'plan', title: 'p', items: [{ id: 'i1', type: 'image', x: 0, y: 0, w: 10, h: 10, src: '../images/fromsub.png' }], edges: [] });
            put(dir, 'images/fromsub.png');
            const ext = path.join(path.dirname(dir), 'outside');
            canvasFile(ext, 'real.canvas', { version: 1, id: 'link', title: 'l', items: [{ id: 'i1', type: 'image', x: 0, y: 0, w: 10, h: 10, src: 'images/sym.png' }], edges: [] });
            put(ext, 'real.out', JSON.stringify({ version: 1, title: 'o', pageDir: '.', rootIds: ['n'], nodes: { n: { id: 'n', text: 'x', images: ['images/symout.png'] } } }));
            fs.symlinkSync(path.join(ext, 'real.canvas'), path.join(dir, 'link.canvas'));
            fs.symlinkSync(path.join(ext, 'real.out'), path.join(dir, 'olink.out'));
            put(dir, 'images/sym.png'); put(dir, 'images/symout.png');
            return ['files/images/shot.png', 'files/files/spec.pdf', 'images/fromsub.png', 'images/sym.png', 'images/symout.png'];
        },
    },
];

for (const row of [...MD_FORMS, ...FILE_FORMS]) {
    const fn = row.skip ? test.skip : row.only ? test.only : test;
    fn(`CRS-AC-1 ${row.id} ${row.title}（${row.findings}）`, async () => {
        const dir = mkNote();
        const protect = row.build(dir);
        put(dir, ORPHAN);
        await expectProtected(dir, protect);
    });
}

test('CRS-AC-1 F15 ほかの登録した note の md が ../ や絶対パスで指す画像・添付（Clean Unused Files は全 note の md から集めて渡す — CU-12）', async () => {
    const root = mkRoot();
    const a = mkNote(root, 'NoteA');
    const b = mkNote(root, 'NoteB');
    ledger(a, [mdItem('a1')]);
    put(a, 'a1.md', `# A\n\n![](../NoteB/images/x.png)\n\n[📎 spec](${path.join(b, 'files', 'spec.pdf').split(path.sep).join('/')})\n`);
    ledger(b, [mdItem('b1')]);
    put(b, 'b1.md', '# B\n');
    put(b, 'images/x.png'); put(b, 'files/spec.pdf', 'PDF'); put(b, ORPHAN);
    const cross = typeof core.collectCrossNoteReferences === 'function' ? core.collectCrossNoteReferences([a, b]) : { inAppLinks: [], paths: [] };
    const extraRefs = cross.paths.map((p: { absPath: string; fromNote: string }) => ({ absPath: p.absPath, from: p.fromNote }));
    await expectProtected(b, ['images/x.png', 'files/spec.pdf'], { extraRefs });
});

test('CRS-AC-1 ユーザーのフォルダ・隠しフォルダの md・HTML が ../ で使う note の画像・添付（その md は一覧に出ないので、画像だけを候補にしない。読めなくても止めない — D5）', async () => {
    const dir = mkNote();
    ledger(dir, [mdItem('main')]);
    put(dir, 'main.md', '# Main\n');
    put(dir, 'archive/2025-notes.md', '# Archived\n\n![](../images/diagram.png)\n\n[📎 spec.pdf](../files/spec.pdf)\n');
    put(dir, 'archive/deep/old.markdown', '<img src="../../images/deep.png">\n');
    put(dir, 'archive/site/index.html', '<html><body><img src="../../images/site.png"><a href="page2.html">2</a></body></html>');
    put(dir, 'archive/site/page2.html', '<html><body><img src="../../files/site-figure.svg"></body></html>');
    put(dir, '.tmp-hearing/extract.md', '# tmp\n\n![](../images/hearing.png)\n');
    for (const f of ['images/diagram.png', 'images/deep.png', 'images/site.png', 'images/hearing.png']) { put(dir, f); }
    put(dir, 'files/spec.pdf', 'PDF'); put(dir, 'files/site-figure.svg', '<svg/>');
    if (CAN_CHMOD) {
        // 読めない md がユーザーのフォルダにあっても、ほかは数える（数えきれない扱いにしない — その md は候補ではない）
        put(dir, 'archive/locked.md', '![](../images/locked.png)\n');
        fs.chmodSync(path.join(dir, 'archive', 'locked.md'), 0o000);
    }
    put(dir, ORPHAN);
    try {
        await expectProtected(dir, ['images/diagram.png', 'files/spec.pdf', 'images/deep.png', 'images/site.png', 'files/site-figure.svg', 'images/hearing.png']);
        const scan = await core.scanNoteCleanup(dir);
        expect(scan.skipped, 'an unreadable md in a user folder does not stop the scan').toEqual([]);
    } finally {
        if (CAN_CHMOD) { fs.chmodSync(path.join(dir, 'archive', 'locked.md'), 0o644); }
    }
});

test('CRS-AC-1 互いにリンクした HTML が 1000 枚ある note（取り込んだドキュメント一式）でも、数え方は線形（closure に入った HTML を起点にし直さない — 性能）', async () => {
    test.setTimeout(180000);
    const N = 1000;
    const dir = mkNote();
    const links: string[] = [];
    for (let i = 0; i < N; i++) {
        put(dir, `files/site/p${i}.html`, `<html><body><a href="p${(i + N - 1) % N}.html">prev</a> <a href="p${(i + 1) % N}.html">next</a> <a href="index.html">index</a><img src="img/i${i}.png"></body></html>`);
        put(dir, `files/site/img/i${i}.png`);
        links.push(`<li><a href="p${i}.html">p${i}</a></li>`);
    }
    put(dir, 'files/site/index.html', `<html><body><ul>${links.join('')}</ul></body></html>`);
    ledger(dir, [{ id: 'f1', ext: 'file', filename: 'site/index.html', title: 'site' }]);
    put(dir, ORPHAN);
    // Clean Unused Files の走査（旧 collectHtmlRefsUnion は N=1000 で 0.4 秒。起点にし直すと 25 秒）
    const t0 = Date.now();
    const scan = await core.scanNoteCleanup(dir);
    const scanMs = Date.now() - t0;
    expect(scan.candidates.map((c: { relPath: string }) => rel(c.relPath)), 'every page and image of the site is in use').toEqual([ORPHAN]);
    expect(scanMs, `scan of ${N} interlinked HTML took ${scanMs} ms`).toBeLessThan(5000);
    // 削除・移動の後始末（1 回の canvas の削除・Move to Other Note の数え方）と linkedfd の数え方も同じ読み方
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mover = require(path.join(SHARED, 'notes-asset-mover'));
    const t1 = Date.now();
    const plan = mover.planSourceCleanup({ root: dir, kind: 'note', subjects: [], candidates: [{ absPath: path.join(dir, ORPHAN) }] });
    const planMs = Date.now() - t1;
    expect(plan.remove.map((c: { absPath: string }) => c.absPath)).toEqual([path.join(dir, ORPHAN)]);
    expect(planMs, `planSourceCleanup took ${planMs} ms`).toBeLessThan(5000);
    const site = path.join(dir, 'files', 'site');
    const t2 = Date.now();
    const fplan = mover.planSourceCleanup({ root: site, kind: 'folder', subjects: [], candidates: [{ absPath: path.join(site, 'img', 'i0.png') }] });
    const folderMs = Date.now() - t2;
    expect(fplan.keep.map((k: { reason: string }) => k.reason)).toEqual(['referenced']);
    expect(folderMs, `linkedfd census took ${folderMs} ms`).toBeLessThan(5000);
});

// ═══════════════════════════════════════════════════════════════════════════
// CRS-AC-2 In-App リンクだけが指すサブページ md とその画像
// ═══════════════════════════════════════════════════════════════════════════

test('CRS-AC-2 outliner の node の文字の In-App リンクが指す（台帳に無い）md と、その md の画像・その先の md（RN-4）', async () => {
    const dir = mkNote(mkRoot(), 'projcects');
    const o = outFile(dir, 'o1', { n1: { text: '[Meeting Minutes — Weekly Sync](fractal://note/projcects/md/ms1surjitq6l)' } });
    ledger(dir, [o]);
    put(dir, 'ms1surjitq6l.md', '# Minutes\n\n![](images/sub1.png)\n\n[[Fix billing webhook retry logic]](b654b8b2.md)\n');
    put(dir, 'b654b8b2.md', '# Fix\n\n[[Back]](ms1surjitq6l.md)\n');
    put(dir, 'images/sub1.png'); put(dir, ORPHAN);
    await expectProtected(dir, ['ms1surjitq6l.md', 'b654b8b2.md', 'images/sub1.png']);
});

test('CRS-AC-2 md 本文の In-App リンク（Copy In-App Link・検索結果の D&D の形）が指す md とその画像（CEN-05 / CU-10 / CV-3）', async () => {
    const dir = mkNote(mkRoot(), 'Note');
    ledger(dir, [mdItem('parent')]);
    put(dir, 'parent.md', '# Parent\n\nsee [Child](fractal://note/Note/md/child) and [Sub3](fractal://note/Note/md/Sub3#section).\n');
    put(dir, 'child.md', '# Child\n\n![](images/child.png)\n');
    put(dir, 'Sub3.md', '# Sub3\n\n![](images/s3.png)\n');
    put(dir, 'images/child.png'); put(dir, 'images/s3.png'); put(dir, ORPHAN);
    await expectProtected(dir, ['child.md', 'images/child.png', 'Sub3.md', 'images/s3.png']);
});

test('CRS-AC-2 canvas のリンクカードだけが指すサブページ（空白入りの名前も）とその画像（CV-3 / CEN-05 / CU-10）', async () => {
    const dir = mkNote(mkRoot(), 'Note');
    ledger(dir, [mdItem('parent'), { id: 'board', ext: 'canvas' }]);
    put(dir, 'parent.md', '# Parent\n\n（[[ ]] の行は消した）\n');
    canvasFile(dir, 'board.canvas', { version: 1, id: 'board', title: 'b', items: [
        { id: 'l1', type: 'link', x: 0, y: 0, w: 260, h: 104, link: 'fractal://note/Note/md/meeting' },
        { id: 'l2', type: 'link', x: 0, y: 200, w: 260, h: 104, link: 'fractal://note/Note/md/My%20Sub' },
    ], edges: [] });
    put(dir, 'meeting.md', '# Meeting\n\n![](images/meeting-photo.png)\n');
    put(dir, 'My Sub.md', '# My Sub\n\n![](images/s.png)\n');
    put(dir, 'images/meeting-photo.png'); put(dir, 'images/s.png'); put(dir, ORPHAN);
    await expectProtected(dir, ['meeting.md', 'images/meeting-photo.png', 'My Sub.md', 'images/s.png']);
});

test('CRS-AC-2 page の In-App リンク（page の node を消した後も開ける md）', async () => {
    const dir = mkNote(mkRoot(), 'Note');
    const o = outFile(dir, 'o1', { n1: { text: 'still here' } });
    ledger(dir, [o, mdItem('index')]);
    put(dir, 'index.md', '# Index\n\n[Old page](fractal://note/Note/o1/page/pg-gone)\n');
    put(dir, 'pg-gone.md', '# Gone node\n\n![](images/pg.png)\n');
    put(dir, 'images/pg.png'); put(dir, ORPHAN);
    await expectProtected(dir, ['pg-gone.md', 'images/pg.png']);
});

test('CRS-AC-2 ほかの登録した note からの In-App リンク（Clean Unused Files は全 note の本文からリンクを集めて渡す — RN-4）', async () => {
    const root = mkRoot();
    const a = mkNote(root, 'NoteA');
    const b = mkNote(root, 'NoteB');
    ledger(a, [mdItem('a1')]);
    put(a, 'a1.md', '# A\n\nB のページ: [B sub](fractal://note/NoteB/md/subB)\n');
    ledger(b, [mdItem('b1')]);
    put(b, 'b1.md', '# B\n');
    put(b, 'subB.md', '# Sub of B\n\n![](images/subB.png)\n');
    put(b, 'images/subB.png'); put(b, ORPHAN);
    const links = typeof core.collectInAppLinksFromNotes === 'function' ? core.collectInAppLinksFromNotes([a, b]) : [];
    await expectProtected(b, ['subB.md', 'images/subB.png'], { externalInAppLinks: links });
});

test('CRS-AC-2 ほかの note からの参照は、掃除する note を指すものだけを集め（その note 自身は読まない）、変わっていないファイルは読み直さない（Current Note の Clean・削除の後始末の性能）', async () => {
    test.skip(!CAN_CHMOD, 'needs chmod');
    const root = mkRoot();
    const t = mkNote(root, 'Target');
    ledger(t, [mdItem('t1')]);
    put(t, 't1.md', '# t\n\n[self](fractal://note/Target/md/selfsub)\n');
    const o = mkNote(root, 'Other');
    ledger(o, [mdItem('o1'), mdItem('o2')]);
    put(o, 'o1.md', '# o1\n\n[to target](fractal://note/Target/md/sub)\n\n![](../Target/images/x.png)\n');
    put(o, 'o2.md', '# o2\n\n[to third](fractal://note/Third/md/z)\n');
    const third = mkNote(root, 'Third');
    ledger(third, []);
    const collect = (): { inAppLinks: Array<{ url: string; fromNote: string }>; paths: Array<{ absPath: string }> } =>
        core.collectCrossNoteReferences([t, o, third], { targets: [t] });
    const first = collect();
    // 本文から拾った形（md のリンクの閉じ括弧まで拾った形も — census が切って試す）。先が Target で、Target 自身からのものは無い
    expect(first.inAppLinks.map((l) => l.url), 'the link to the target note is collected').toContain('fractal://note/Target/md/sub');
    expect(first.inAppLinks.every((l) => l.url.startsWith('fractal://note/Target/md/sub') && path.basename(l.fromNote) === 'Other'),
        `only links that point at the target note, from the other notes: ${JSON.stringify(first.inAppLinks)}`).toBe(true);
    expect(first.paths.map((p) => rel(path.relative(t, p.absPath)))).toEqual(['images/x.png']);
    // 中身の変わっていない o1.md は読み直さない（読めなくしても、前に読んだ参照を使う — mtime・大きさ・inode が同じ）
    const o1 = path.join(o, 'o1.md');
    fs.chmodSync(o1, 0o000);
    try {
        const again = collect();
        expect(again.inAppLinks.map((l) => l.url).sort(), 'served from what was read before').toEqual(first.inAppLinks.map((l) => l.url).sort());
        expect(again.paths.length).toBe(1);
    } finally {
        fs.chmodSync(o1, 0o644);
    }
    // 変わったファイルは読み直す（足されたリンクも数える — 消す直前の数え直しが古い参照を使わない）
    fs.writeFileSync(path.join(o, 'o2.md'), '# o2\n\n[to target too](fractal://note/Target/md/later)\n');
    const later = collect();
    expect(later.inAppLinks.map((l) => l.url), 'a link added since is counted').toContain('fractal://note/Target/md/later');
});

test('CRS-AC-2 id に (1)・\' を含む md と、名前に括弧を含む note への In-App リンク（md 本文・node の文字・ほかの note から — Fractal は encodeURIComponent で書くので ( ) \' がそのまま残る）', async () => {
    const root = mkRoot();
    // (a) md 本文（取り込んだ md の名前が id になる — 「network-management-v3 (1)」）
    const body = mkNote(root, 'NoteBody');
    ledger(body, [mdItem('m1')]);
    put(body, 'm1.md', '# m\n\nsee [Sub](fractal://note/NoteBody/md/sub%20(1)) and [It](fractal://note/NoteBody/md/it\'s)\n');
    put(body, 'sub (1).md', '# sub\n\n![](images/sub1.png)\n');
    put(body, 'it\'s.md', '# it\n\n![](images/it.png)\n');
    put(body, 'images/sub1.png'); put(body, 'images/it.png'); put(body, ORPHAN);
    await expectProtected(body, ['sub (1).md', 'images/sub1.png', 'it\'s.md', 'images/it.png']);

    // (b) .out の node の文字: 名前に括弧のある note（フォルダ名「p (x)」）の md リンクと、文の中の生の URL（閉じ括弧が続く形）
    const paren = mkNote(root, 'p (x)');
    const o = outFile(paren, 'o1', {
        n1: { text: '[Sub](fractal://note/p%20(x)/md/sub1)' },
        n2: { text: '(see fractal://note/p%20(x)/md/sub%20(2))' },
    });
    ledger(paren, [o]);
    put(paren, 'sub1.md', '# s1\n\n![](images/s1.png)\n');
    put(paren, 'sub (2).md', '# s2\n\n![](images/s2.png)\n');
    put(paren, 'images/s1.png'); put(paren, 'images/s2.png'); put(paren, ORPHAN);
    await expectProtected(paren, ['sub1.md', 'images/s1.png', 'sub (2).md', 'images/s2.png']);

    // (c) ほかの登録した note から（Clean Unused Files が全 note の本文から集めて渡す形）
    const target = mkNote(root, 'Target (1)');
    ledger(target, [mdItem('t1')]);
    put(target, 't1.md', '# t\n');
    put(target, 'it\'s (draft).md', '# draft\n\n![](images/draft.png)\n');
    put(target, 'images/draft.png'); put(target, ORPHAN);
    const from = mkNote(root, 'From');
    ledger(from, [mdItem('f1')]);
    put(from, 'f1.md', '# f\n\n[Draft](fractal://note/Target%20(1)/md/it\'s%20(draft))\n');
    const links = typeof core.collectInAppLinksFromNotes === 'function' ? core.collectInAppLinksFromNotes([from, target]) : [];
    await expectProtected(target, ['it\'s (draft).md', 'images/draft.png'], { externalInAppLinks: links });
});

// ═══════════════════════════════════════════════════════════════════════════
// CRS-AC-3 数えきれない note は候補を出さず理由を返す（D4）・見る範囲（D5）
// ═══════════════════════════════════════════════════════════════════════════

/** md 項目・その画像と添付・ツリーの添付・page の node を持つふつうの note（壊す前は候補 = ORPHAN だけ） */
function normalNote(dir: string): void {
    const o = outFile(dir, 'work', { n1: { text: 'page', isPage: true, pageId: 'p1', images: ['images/node.png'], filePath: 'files/report.xlsx' } });
    ledger(dir, [o, mdItem('m1'), { id: 'f1', ext: 'file', filename: 'contract.pdf', title: 'contract.pdf' }]);
    put(dir, 'm1.md', '# M1\n\n![](images/whiteboard.png)\n\n[📎 slides.pdf](files/slides.pdf)\n');
    put(dir, 'p1.md', '# P1\n\n![](images/in-page.png)\n');
    for (const f of ['images/whiteboard.png', 'images/node.png', 'images/in-page.png']) { put(dir, f); }
    for (const f of ['files/slides.pdf', 'files/contract.pdf', 'files/report.xlsx']) { put(dir, f, 'DATA'); }
    put(dir, ORPHAN);
}

test('CRS-AC-3 outline.note が読めない（途中で切れた・git の競合の印・空）note は候補を出さず理由を返す（GEN-1 / CEN-02 / CU-01）', async () => {
    const root = mkRoot();
    const cases: Array<[string, (t: string) => string]> = [
        ['truncated', (t) => t.slice(0, Math.floor(t.length * 0.6))],
        ['conflict', (t) => `<<<<<<< HEAD\n${t}\n=======\n${t}\n>>>>>>> theirs\n`],
        ['empty', () => ''],
    ];
    for (const [name, breakIt] of cases) {
        const dir = mkNote(root, `note-${name}`);
        normalNote(dir);
        await expectProtected(dir, ['m1.md', 'images/whiteboard.png', 'files/slides.pdf', 'files/contract.pdf']);
        const p = path.join(dir, 'outline.note');
        fs.writeFileSync(p, breakIt(fs.readFileSync(p, 'utf8')));
        await expectSkipped(dir, ['ledger-unreadable']);
    }
});

test('CRS-AC-3 開いたときに読めなかった outline.note は写しを残し、写しがある間は候補を出さない（CEN-02 — loadStructure の作り直し）', async () => {
    const dir = mkNote();
    normalNote(dir);
    const p = path.join(dir, 'outline.note');
    const broken = fs.readFileSync(p, 'utf8').replace('"items"', '"items",');
    fs.writeFileSync(p, broken);
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { NotesFileManager } = require(path.join(SHARED, 'notes-file-manager'));
    const fm = new NotesFileManager(dir);
    fm.loadStructure();
    const kept = fs.readdirSync(dir).filter((n) => n.startsWith('outline.note.unreadable-'));
    expect(kept.length, 'the unreadable outline.note is kept next to the rebuilt one').toBe(1);
    expect(fs.readFileSync(path.join(dir, kept[0]), 'utf8')).toBe(broken);
    await expectSkipped(dir, ['ledger-unreadable']);
});

/** 条件が満たされるまで待つ（子プロセスの返事など） */
async function waitUntil(cond: () => boolean, ms = 10000): Promise<void> {
    const t0 = Date.now();
    while (!cond()) {
        if (Date.now() - t0 > ms) { throw new Error('timed out'); }
        await new Promise((r) => setTimeout(r, 5));
    }
}

test('CRS-AC-3 開いたときに outline.note が空・空白だけ・無かった note は、作り直した印を残し、印がある間は候補を出さない（CEN-02 / CU-01 — 書きかけはほとんど 0 バイト）', async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { NotesFileManager } = require(path.join(SHARED, 'notes-file-manager'));
    const root = mkRoot();
    const cases: Array<[string, (p: string) => void]> = [
        ['empty', (p) => fs.writeFileSync(p, '')],
        ['whitespace', (p) => fs.writeFileSync(p, '\n  \n')],
        ['missing', (p) => fs.rmSync(p)],          // 同期の競合・git checkout で消えた
    ];
    const warn = console.warn;
    console.warn = () => { /* 印を残したときの知らせ */ };
    try {
        for (const [name, breakIt] of cases) {
            const dir = mkNote(root, `note-${name}`);
            normalNote(dir);
            await expectProtected(dir, ['m1.md', 'images/whiteboard.png', 'files/slides.pdf', 'files/contract.pdf']);
            backdate(dir);   // しばらく使っている note（今作った md・添付ではない）
            breakIt(path.join(dir, 'outline.note'));
            // 開く（panel を開く・watcher の読み直し・MCP）: .out・canvas だけの台帳で作り直す — md 項目・ツリーの添付は外れる
            new NotesFileManager(dir).loadStructure();
            const marks = fs.readdirSync(dir).filter((n) => n.startsWith('outline.note.'));
            expect(marks.length, `${name}: a marker is left next to the rebuilt outline.note`).toBe(1);
            await expectSkipped(dir, ['ledger-unreadable']);
            const mark = JSON.parse(fs.readFileSync(path.join(dir, marks[0]), 'utf8'));
            expect(mark.md, `${name}: the marker lists the md that may have dropped out of the tree`).toContain('m1.md');
            expect(mark.files).toEqual(expect.arrayContaining(['files/contract.pdf', 'files/slides.pdf']));
            // 一覧の先頭・知らせの理由は印の名前を出す（確かめてから消す）
            const scan = await core.scanNoteCleanup(dir);
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            require(path.join(SHARED, '..', 'i18n', 'messages')).initLocale('en', 'en');
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const { describeSkipReason } = require(path.join(SHARED, 'cleanup-reasons'));
            expect((scan.skipped as unknown[]).map((x) => describeSkipReason(dir, x)).join(' / ')).toContain(marks[0]);
        }
    } finally {
        console.warn = warn;
    }
    // 対照: 作り直しても外れるもの（md・添付）が無い note（新しく作った note — outline.note がまだ無い）には印を残さない（Clean を止めない）
    const fresh = mkNote(root, 'brand-new');
    put(fresh, ORPHAN);
    new NotesFileManager(fresh).loadStructure();
    expect(fs.readdirSync(fresh).filter((n) => n.startsWith('outline.note.'))).toEqual([]);
    expect([...(await candidatesOf(fresh))]).toEqual([ORPHAN]);
    // 対照: 新しい note に最初の md・添付を作る（createMarkdownFile・registerTreeFile は実体を書いてから台帳を読む）— 今書いたものは失くしものではない
    const first = mkNote(root, 'first-md');
    const fm = new NotesFileManager(first);
    fm.createMarkdownFile('First', null);
    fm.registerTreeFile('a.pdf', 'a.pdf', null, 0, Buffer.from('PDF'));
    expect(fs.readdirSync(first).filter((n) => n.startsWith('outline.note.'))).toEqual([]);
    expect((await core.scanNoteCleanup(first)).skipped).toEqual([]);
});

/** note の中のファイル・フォルダの時刻を 1 時間前にする（しばらく使っている note） */
function backdate(dir: string): void {
    const t = new Date(Date.now() - 3600 * 1000);
    const walk = (d: string) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            const abs = path.join(d, e.name);
            if (e.isDirectory()) { walk(abs); }
            fs.utimesSync(abs, t, t);
        }
    };
    walk(dir);
}

test('CRS-AC-3 開いたときに outline.note が書きかけ（ほかのプロセスが書いている途中の 0 バイト）なら、少し待って読み直す（作り直して md 項目・添付を落とさない — CU-01）', async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { NotesFileManager } = require(path.join(SHARED, 'notes-file-manager'));
    const dir = mkNote();
    normalNote(dir);
    const p = path.join(dir, 'outline.note');
    const good = path.join(path.dirname(dir), 'ledger.good');
    fs.copyFileSync(p, good);
    // ほかのプロセス（2 つ目のウィンドウ・古い版・同期）: 「go」を受けてから 15 ms 後に台帳を書き終える
    const writer = spawn(process.execPath, ['-e', `
        const fs = require('fs');
        process.stdin.once('data', () => setTimeout(() => {
            const t = ${JSON.stringify(path.join(path.dirname(dir), 'ledger.tmp'))};
            fs.copyFileSync(${JSON.stringify(good)}, t);
            fs.renameSync(t, ${JSON.stringify(p)});
            process.stdout.write('written');
        }, 15));
        process.stdout.write('ready');
    `], { stdio: ['pipe', 'pipe', 'inherit'] });
    let out = '';
    writer.stdout.on('data', (d) => { out += String(d); });
    const exited = new Promise((r) => writer.on('exit', r));
    try {
        await waitUntil(() => out.includes('ready'));
        fs.writeFileSync(p, '');           // truncate の直後（書きかけ）
        writer.stdin.write('go\n');
        // すぐ開く（書き終わる前に 0 バイトを読む）
        const s = new NotesFileManager(dir).loadStructure();
        await waitUntil(() => out.includes('written'));
        expect(Object.keys(s.items).sort(), 'the tree is the finished ledger (md item and attachment kept)').toEqual(['f1', 'm1', 'work']);
        expect(fs.readdirSync(dir).filter((n) => n.startsWith('outline.note.')), 'nothing to mark — it read the finished ledger').toEqual([]);
        await expectProtected(dir, ['m1.md', 'images/whiteboard.png', 'files/slides.pdf', 'files/contract.pdf']);
    } finally {
        writer.stdin.end();
        writer.kill();
        await exited;
    }
});

test('CRS-AC-3 台帳は tmp + rename で書く（ほかのプロセス・ウィンドウが読み続けても、空や途中で切れた outline.note を読まない — CU-01 の根）', async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { NotesFileManager } = require(path.join(SHARED, 'notes-file-manager'));
    const dir = mkNote();
    normalNote(dir);
    const p = path.join(dir, 'outline.note');
    // 書くのに時間がかかる大きめの台帳（添付の項目 8000 — 1 MB ほど）
    const led = JSON.parse(fs.readFileSync(p, 'utf8'));
    for (let i = 0; i < 8000; i++) {
        led.items[`a${i}`] = { type: 'file', id: `a${i}`, title: `attachment ${i} `.repeat(4), ext: 'file', filename: `a${i}.pdf` };
        led.rootIds.push(`a${i}`);
    }
    fs.writeFileSync(p, JSON.stringify(led, null, 2));
    const fm = new NotesFileManager(dir);
    const st = fm.loadStructure();
    // 読み続けるほかのプロセス（Clean Unused Files・MCP・2 つ目のウィンドウの loadStructure と同じ読み方）
    const reader = spawn(process.execPath, ['-e', `
        const fs = require('fs');
        const p = ${JSON.stringify(p)};
        let reads = 0, torn = 0, stop = false;
        process.stdin.on('data', () => { stop = true; });
        const loop = () => {
            const t0 = Date.now();
            while (Date.now() - t0 < 30) {
                let s;
                try { s = fs.readFileSync(p, 'utf8'); } catch { continue; }
                reads++;
                try { JSON.parse(s); } catch { torn++; }
            }
            if (stop) { process.stdout.write('result:' + JSON.stringify({ reads, torn })); return; }
            setImmediate(loop);
        };
        process.stdout.write('ready');
        loop();
    `], { stdio: ['pipe', 'pipe', 'inherit'] });
    let out = '';
    reader.stdout.on('data', (d) => { out += String(d); });
    const exited = new Promise((r) => reader.on('exit', r));
    try {
        await waitUntil(() => out.includes('ready'));
        const t0 = Date.now();
        for (let i = 0; Date.now() - t0 < 2000; i++) {
            st.items.m1.title = `m1 ${i}`;
            fm.saveStructure();
        }
        reader.stdin.write('stop');
        await waitUntil(() => out.includes('result:'));
    } finally {
        reader.stdin.end();
        reader.kill();
        await exited;
    }
    const r = JSON.parse(out.slice(out.indexOf('result:') + 7));
    expect(r.reads, 'the other process kept reading while the ledger was rewritten').toBeGreaterThan(100);
    expect(r.torn, 'reads of an empty / half-written outline.note').toBe(0);
    expect(fs.readdirSync(dir).filter((n) => n.startsWith('.outline.note.tmp')), 'no temp file left behind').toEqual([]);
});

test('CRS-AC-3 .out が読めない（2 世代混在・途中で切れた）note は候補を出さず理由を返す（CEN-03 / CU-01）', async () => {
    const root = mkRoot();
    for (const [name, breakIt] of [
        ['spliced', (t: string) => t.replace('"images": [', '"images": [][')],
        ['truncated', (t: string) => t.slice(0, t.length - 30)],
    ] as Array<[string, (t: string) => string]>) {
        const dir = mkNote(root, `note-${name}`);
        normalNote(dir);
        await expectProtected(dir, ['p1.md', 'images/node.png', 'images/in-page.png', 'files/report.xlsx']);
        const p = path.join(dir, 'work.out');
        fs.writeFileSync(p, breakIt(fs.readFileSync(p, 'utf8')));
        await expectSkipped(dir, ['out-unreadable']);
    }
});

test('CRS-AC-3 canvas が読めない（書きかけの JSON・権限）note は候補を出さず理由を返す（CV-2）', async () => {
    const root = mkRoot();
    const make = (name: string): string => {
        const dir = mkNote(root, name);
        ledger(dir, [{ id: 'board', ext: 'canvas' }]);
        canvasFile(dir, 'board.canvas', { version: 1, id: 'board', title: 'Board', items: [
            { id: 's1', type: 'sticky', x: 0, y: 0, w: 160, h: 120, text: 'x'.repeat(200) },
            { id: 'i1', type: 'image', x: 0, y: 0, w: 240, h: 180, src: 'images/cv.png' },
        ], edges: [] });
        put(dir, 'images/cv.png'); put(dir, ORPHAN);
        return dir;
    };
    const partial = make('partial');
    await expectProtected(partial, ['images/cv.png']);
    const p = path.join(partial, 'board.canvas');
    const text = fs.readFileSync(p, 'utf8');
    fs.writeFileSync(p, text.slice(0, text.indexOf('"i1"') - 10));   // 画像の item の前で切れた（別プロセスが書いている途中）
    await expectSkipped(partial, ['canvas-unreadable']);

    if (CAN_CHMOD) {
        const locked = make('locked');
        fs.chmodSync(path.join(locked, 'board.canvas'), 0o000);
        try { await expectSkipped(locked, ['canvas-unreadable']); } finally { fs.chmodSync(path.join(locked, 'board.canvas'), 0o644); }
    }
});

test('CRS-AC-3 使っている md・HTML の中を読めない（権限・UTF-16）note は候補を出さず理由を返す（CU-15）', async () => {
    const root = mkRoot();
    const html = mkNote(root, 'html');
    ledger(html, [{ id: 'f1', ext: 'file', filename: 'u16.htm', title: 'u16.htm' }]);
    const body = '<html><head><link rel="stylesheet" href="u16.css"></head><body><img src="../images/u16.png"></body></html>';
    put(html, 'files/u16.htm', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(body, 'utf16le')]));
    put(html, 'files/u16.css', 'body { background: url(../images/u16bg.png); }');
    put(html, 'images/u16.png'); put(html, 'images/u16bg.png'); put(html, ORPHAN);
    await expectSkipped(html, ['html-unreadable']);

    if (CAN_CHMOD) {
        const md = mkNote(root, 'md');
        ledger(md, [mdItem('m1')]);
        put(md, 'm1.md', '# M1\n\n![](images/locked.png)\n');
        put(md, 'images/locked.png'); put(md, ORPHAN);
        fs.chmodSync(path.join(md, 'm1.md'), 0o000);
        try { await expectSkipped(md, ['md-unreadable']); } finally { fs.chmodSync(path.join(md, 'm1.md'), 0o644); }
    }
});

test('CRS-AC-3 移行していない古い置き方の note（per-outliner・pages/・_notes_md/pages・.note だけ）は候補を出さず理由を返す（CEN-04 / CU-04）', async () => {
    const root = mkRoot();
    // L1: pageDir の無い .out — page は <stem>/p1.md、画像は <stem>/images
    const l1 = mkNote(root, 'L1');
    put(l1, 'o1.out', JSON.stringify({ version: 1, title: 'o1', rootIds: ['n'], nodes: { n: { id: 'n', text: 'p', isPage: true, pageId: 'p1', images: ['o1/images/node.png'] } } }));
    ledger(l1, [{ id: 'o1', title: 'o1' }]);
    put(l1, 'o1/p1.md', '# P1\n\n![](images/inpage.png)\n'); put(l1, 'o1/images/inpage.png'); put(l1, 'o1/images/node.png');
    put(l1, 'p-flat-orphan.md', '# looks like an orphan at the root\n');
    await expectSkipped(l1, ['legacy-layout']);
    // L2: pageDir:'pages' — pages/p1.md が ../images・../files を指す
    const l2 = mkNote(root, 'L2');
    put(l2, 'o1.out', JSON.stringify({ version: 1, title: 'o1', pageDir: 'pages', rootIds: ['n'], nodes: { n: { id: 'n', text: 'p', isPage: true, pageId: 'p1' } } }));
    ledger(l2, [{ id: 'o1', title: 'o1' }]);
    put(l2, 'pages/p1.md', '# P1\n\n![](../images/shared.png)\n\n[📎 a.pdf](../files/a.pdf)\n'); put(l2, 'images/shared.png'); put(l2, 'files/a.pdf', 'PDF');
    await expectSkipped(l2, ['legacy-layout']);
    // B5: v0.207.76 の _notes_md/pages/<id>.md（開くと loadStructure が動かす）
    const b5 = mkNote(root, 'B5');
    ledger(b5, [mdItem('m1')]);
    put(b5, '_notes_md/pages/m1.md', '# M1\n\n![](../images/board.png)\n'); put(b5, '_notes_md/images/board.png');
    put(b5, 'images/board.png'); put(b5, ORPHAN);
    await expectSkipped(b5, ['legacy-layout']);
    // 旧 .note しか無い（outline.note が無い）
    const dotNote = mkNote(root, 'dotnote');
    put(dotNote, '.note', JSON.stringify({ version: 1, rootIds: [], items: {} }));
    put(dotNote, 'page.md', '# page\n\n![](images/x.png)\n'); put(dotNote, 'images/x.png');
    await expectSkipped(dotNote, ['legacy-layout']);
});

test('CRS-AC-3 隠しフォルダ・ユーザーのフォルダ・node_modules・入れ子の note は見ない（候補に出さず excluded に理由 — RN-5 / CEN-11 / CU-03）', async () => {
    const root = mkRoot();
    const dir = mkNote(root, 'A');
    ledger(dir, [mdItem('main')]);
    put(dir, 'main.md', '# Main\n');
    put(dir, '.collected/docs/x.md', '# cache\n\n![](x_artifacts/fig.png)\n'); put(dir, '.collected/docs/x_artifacts/fig.png');
    put(dir, '.collected/docs/_manifest.json', JSON.stringify({ file: 'x.md' }));
    put(dir, '.tmp-hearing/extract.md', '# tmp\n');
    put(dir, '.obsidian/themes/cover.png');
    put(dir, 'archive/x.md', '![](pics/y.png)\n'); put(dir, 'archive/pics/y.png');
    put(dir, 'node_modules/pkg/README.md', '# pkg\n'); put(dir, 'node_modules/pkg/logo.png');
    // 入れ子の note（自分の outline.note を持つ）— 中身は外側の note の候補にしない
    const nested = path.join(dir, 'ProjectX');
    normalNote(nested);
    // images/・files/ の中の入れ子の note と隠しファイル
    ledger(path.join(dir, 'files', 'sub-note'), [mdItem('s1')]);
    put(dir, 'files/sub-note/s1.md', '# s1\n'); put(dir, 'files/sub-note/images/s.png');
    put(dir, 'files/.DS_Store', 'x'); put(dir, 'files/.$diagram.drawio.bkp', 'x');
    put(dir, ORPHAN);

    const c = await candidatesOf(dir);
    const outsideScope = [...c].filter((p) => p !== ORPHAN);
    expect(outsideScope, 'nothing outside note-root md / images/ / files/ (and nothing in nested notes) is offered').toEqual([]);
    expect(c.has(ORPHAN)).toBe(true);
    const scan = await core.scanNoteCleanup(dir);
    const excluded = new Map((scan.excluded as Array<{ kind: string; absPath: string }>).map((e) => [rel(path.relative(dir, e.absPath)), e.kind]));
    expect(excluded.get('.collected')).toBe('hidden');
    expect(excluded.get('.tmp-hearing')).toBe('hidden');
    expect(excluded.get('archive')).toBe('user-folder');
    expect(excluded.get('node_modules')).toBe('not-managed');
    expect(excluded.get('ProjectX')).toBe('nested-note');
    expect(excluded.get('files/sub-note')).toBe('nested-note');
    expect(excluded.get('files/.DS_Store')).toBe('hidden');
    // 入れ子の note 自身のスキャンは、その中の孤児だけを出す
    expect([...(await candidatesOf(nested))]).toEqual([ORPHAN]);
});

test('CRS-AC-3 files/ が note の外を指す symlink なら見ない（外のファイルを候補に出さない — GEN-2）', async () => {
    test.skip(process.platform === 'win32', 'symlink needs privileges on Windows');
    const root = mkRoot();
    const shared = path.join(root, 'SharedAttachments');
    put(shared, 'used-by-other-note.pdf', 'PDF'); put(shared, 'pic-in-shared.png');
    const dir = mkNote(root, 'NoteA');
    ledger(dir, [mdItem('main')]);
    put(dir, 'main.md', '# Main\n');
    fs.symlinkSync(shared, path.join(dir, 'files'));
    put(dir, ORPHAN);
    const c = await candidatesOf(dir);
    expect([...c].filter((p) => p.startsWith('files/'))).toEqual([]);
    expect(c.has(ORPHAN)).toBe(true);
    const scan = await core.scanNoteCleanup(dir);
    expect((scan.excluded as Array<{ kind: string; absPath: string }>).some((e) => e.absPath === path.join(dir, 'files') && e.kind === 'link-outside')).toBe(true);
});

// ═══════════════════════════════════════════════════════════════════════════
// Clean Unused Files の画面（本物の runNotesCleanup。VS Code の UI だけ差し替える）
// ═══════════════════════════════════════════════════════════════════════════

interface FakeQuickPick {
    items: any[];
    selectedItems: any[];
    title?: string;
    placeholder?: string;
}
interface Harness {
    trashed: string[];
    info: string[];
    warn: string[];
    picks: FakeQuickPick[];
    /** QuickPick を出している間に呼ぶ（選び方を変える・note を書き換える）。返したら Enter */
    onShown?: (qp: FakeQuickPick) => Promise<void> | void;
}
let harness: Harness | null = null;
let trashDir = '';

function vscodeStub(): unknown {
    class ThemeIcon { constructor(public id: string) { } }
    return {
        window: {
            withProgress: async (_o: unknown, task: (p: unknown, t: unknown) => Promise<unknown>) => task({ report: () => { /* */ } }, { isCancellationRequested: false }),
            showInformationMessage: (m: string) => { harness?.info.push(m); return Promise.resolve(undefined); },
            showWarningMessage: (m: string) => { harness?.warn.push(m); return Promise.resolve(undefined); },
            showErrorMessage: () => Promise.resolve(undefined),
            createQuickPick: () => {
                const listeners: Record<string, Array<(...a: any[]) => void>> = { accept: [], hide: [], button: [], sel: [] };
                const on = (k: string) => (f: (...a: any[]) => void) => { listeners[k].push(f); return { dispose() { /* */ } }; };
                const qp: any = {
                    items: [], selectedItems: [], buttons: [], canSelectMany: false,
                    onDidAccept: on('accept'), onDidHide: on('hide'), onDidTriggerButton: on('button'), onDidChangeSelection: on('sel'),
                    show: () => {
                        harness?.picks.push(qp);
                        setTimeout(async () => {
                            if (harness?.onShown) { await harness.onShown(qp); }
                            for (const f of listeners.accept) { f(); }
                        }, 0);
                    },
                    hide: () => { setTimeout(() => { for (const f of listeners.hide) { f(); } }, 0); },
                    dispose: () => { /* */ },
                };
                return qp;
            },
        },
        workspace: {
            textDocuments: [],
            fs: {
                delete: async (uri: { fsPath: string }, opts: { useTrash?: boolean }) => {
                    expect(opts && opts.useTrash, 'Clean Unused Files always uses the OS trash').toBe(true);
                    harness?.trashed.push(uri.fsPath);
                    fs.renameSync(uri.fsPath, path.join(trashDir, `${Date.now()}-${Math.random().toString(36).slice(2)}-${path.basename(uri.fsPath)}`));
                },
            },
            getConfiguration: () => ({ get: () => undefined }),
        },
        Uri: { file: (p: string) => ({ fsPath: p, scheme: 'file' }) },
        QuickPickItemKind: { Separator: -1, Default: 0 },
        ProgressLocation: { Notification: 15 },
        ThemeIcon,
        env: { language: 'en' },
    };
}

function loadCommand(): { runNotesCleanup: (ctx: any) => Promise<void> } {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Module = require('module');
    const orig = Module._load;
    const stub = vscodeStub();
    Module._load = function (request: string, ...rest: unknown[]) {
        if (request === 'vscode') { return stub; }
        // eslint-disable-next-line prefer-rest-params
        return orig.apply(this, arguments as any);
    };
    try {
        const resolved = require.resolve(CMD_PATH);
        delete require.cache[resolved];
        const mod = require(resolved);
        // 拡張機能の起動と同じく英語で文言を読む（読まないと t() はキーの名前を返す）
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        require(path.join(path.dirname(resolved), 'i18n', 'messages')).initLocale('en', 'en');
        return mod;
    } finally {
        Module._load = orig;
    }
}

function startHarness(h: Partial<Harness> = {}): Harness {
    trashDir = fs.mkdtempSync(path.join(os.tmpdir(), 'crs-trash-'));
    harness = { trashed: [], info: [], warn: [], picks: [], ...h };
    return harness;
}

test('CRS-AC-3 Clean Unused Files の一覧の先頭に、確かめられなかった note と理由を出す（選べない）。md は既定で選ばない', async () => {
    const root = mkRoot();
    const broken = mkNote(root, 'BrokenNote');
    normalNote(broken);
    fs.writeFileSync(path.join(broken, 'work.out'), '{ "nodes": { "n1": { "pageId": "p1", ');
    const ok = mkNote(root, 'OkNote');
    ledger(ok, [mdItem('main')]);
    put(ok, 'main.md', '# Main\n');
    put(ok, 'orphan-page.md', '# a page whose node was deleted\n');
    put(ok, ORPHAN);
    const h = startHarness();
    const { runNotesCleanup } = loadCommand();
    await runNotesCleanup({ mainFolderPaths: [broken, ok] });
    expect(h.picks.length).toBe(1);
    const items = h.picks[0].items;
    // 先頭: 確かめられなかった note の見出しと行（候補ではない・選ばれていない）
    expect(items[0].kind).toBe(-1);
    expect(items[1].info).toBe(true);
    expect(String(items[1].label)).toContain('BrokenNote');
    expect(String(items[1].detail || '')).not.toBe('');
    expect(items[1].candidate).toBeUndefined();
    const firstCandidate = items.findIndex((i: any) => i.candidate);
    expect(firstCandidate).toBeGreaterThan(1);
    // BrokenNote のファイルは 1 つも候補に出ない
    expect(items.filter((i: any) => i.candidate && String(i.candidate.absPath).startsWith(broken))).toEqual([]);
    // md（ページ）は既定で選ばない・画像は選ぶ
    const picked = new Set(h.picks[0].selectedItems.map((i: any) => rel(path.relative(ok, i.candidate.absPath))));
    expect(picked.has('orphan-page.md')).toBe(false);
    expect(picked.has(ORPHAN)).toBe(true);
    expect(h.warn.join('\n')).toContain('BrokenNote');
    // Enter（既定の選択）で消えるのは対照の画像だけ
    expect(h.trashed.map((p) => rel(path.relative(ok, p)))).toEqual([ORPHAN]);
    expect(fs.existsSync(path.join(broken, 'images', 'whiteboard.png'))).toBe(true);
});

test('CRS-AC-4 Clean Unused Files は消す直前に数え直し、一覧を出している間に使われたファイルは消さない（GEN-3）', async () => {
    const dir = mkNote();
    ledger(dir, [mdItem('main')]);
    put(dir, 'main.md', '# Main\n');
    put(dir, 'images/a.png'); put(dir, 'images/b.png');
    const h = startHarness({
        onShown: () => {
            // 一覧を出している間に、別のウィンドウ・同期・undo で a.png がまた使われる
            fs.writeFileSync(path.join(dir, 'main.md'), '# Main\n\n![](images/a.png)\n');
        },
    });
    const { runNotesCleanup } = loadCommand();
    await runNotesCleanup({ mainFolderPaths: [dir] });
    expect(h.trashed.map((p) => rel(path.relative(dir, p)))).toEqual(['images/b.png']);
    expect(fs.existsSync(path.join(dir, 'images', 'a.png'))).toBe(true);
});

test('CRS-AC-4 Clean Unused Files は消す直前に、ほかの登録した note からの参照も集め直す（一覧を出している間に、ほかの note の md が In-App リンク・../ のパスで使い始めたファイルは消さない — GEN-3 / RN-4）', async () => {
    const root = mkRoot();
    const a = mkNote(root, 'NoteA');
    ledger(a, [mdItem('main')]);
    put(a, 'main.md', '# Main\n');
    put(a, 'images/x.png'); put(a, 'images/y.png');
    put(a, 'sub.md', '# Sub (no longer linked)\n\n![](images/in-sub.png)\n'); put(a, 'images/in-sub.png');
    put(a, ORPHAN);
    const b = mkNote(root, 'NoteB');
    ledger(b, [mdItem('b1')]);
    put(b, 'b1.md', '# B\n');
    const h = startHarness({
        onShown: (qp) => {
            // 一覧で全部を選んで Enter する前に、ほかの note（MCP の agent・同期）が A の画像とサブページを使い始めた
            qp.selectedItems = qp.items.filter((i: any) => i.candidate);
            fs.writeFileSync(path.join(b, 'b1.md'), '# B\n\n![](../NoteA/images/x.png)\n\n[A sub](fractal://note/NoteA/md/sub)\n');
        },
    });
    const { runNotesCleanup } = loadCommand();
    await runNotesCleanup({ mainFolderPaths: [a], allNoteFolders: [a, b] });
    const offered = new Set(h.picks.flatMap((q) => q.items.filter((i: any) => i.candidate).map((i: any) => rel(path.relative(a, i.candidate.absPath)))));
    expect([...offered].sort(), 'fixture: all of them were unused when the list was shown').toEqual(['images/in-sub.png', 'images/x.png', 'images/y.png', ORPHAN, 'sub.md'].sort());
    expect(h.trashed.map((p) => rel(path.relative(a, p))).sort(), 'only what is still unused right before moving to the trash').toEqual(['images/y.png', ORPHAN].sort());
    for (const f of ['images/x.png', 'sub.md', 'images/in-sub.png']) { expect(fs.existsSync(path.join(a, f)), `${f} is now used from NoteB`).toBe(true); }
});

test('CRS-AC-4 Clean Unused Files は、選ばなかった md が使う画像を消さない（残る md の画像が切れない）', async () => {
    const dir = mkNote();
    ledger(dir, []);
    put(dir, 'README.md', '# 既存のフォルダの md（台帳に無い）\n\n![](images/logo.png)\n');
    put(dir, 'images/logo.png'); put(dir, ORPHAN);
    const h = startHarness();   // 既定の選択のまま Enter
    const { runNotesCleanup } = loadCommand();
    await runNotesCleanup({ mainFolderPaths: [dir] });
    expect(fs.existsSync(path.join(dir, 'README.md'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'images', 'logo.png')), 'README.md stays, so its image stays').toBe(true);
    expect(h.trashed.map((p) => rel(path.relative(dir, p)))).toEqual([ORPHAN]);
});

test('CRS-AC-4 Clean Unused Files は数える前に保存待ちの編集を書き出し、切り取り中の node の page・画像・添付を数える（CEN-12 / CU-14）', async () => {
    const dir = mkNote();
    const o = outFile(dir, 'o1', { n1: { text: 'keep' } });
    ledger(dir, [o]);
    put(dir, 'images/pasted.png');                       // 貼ったばかり（.out はまだ debounce 中）
    put(dir, 'pcut.md', '# cut page\n\n![](images/in-cut-page.png)\n');
    put(dir, 'images/in-cut-page.png'); put(dir, 'images/cut-node.png'); put(dir, 'files/cut.pdf', 'PDF');
    put(dir, ORPHAN);
    // 切り取った node（貼るまで .out には無い）
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { OutlinerClipboardStore } = require(path.join(SHARED, 'outliner-clipboard-store'));
    OutlinerClipboardStore.save({
        plainText: 'cut', isCut: true,
        nodes: [{ text: 'cut', level: 0, isPage: true, pageId: 'pcut', images: ['images/cut-node.png'], filePath: 'files/cut.pdf' }],
        sourcePagesDirPath: dir, sourceImagesDirPath: path.join(dir, 'images'), sourceFileDirPath: path.join(dir, 'files'), sourceOutDir: dir,
    });
    let flushes = 0;
    const h = startHarness();
    const { runNotesCleanup } = loadCommand();
    try {
        await runNotesCleanup({
            mainFolderPaths: [dir],
            flushPendingSaves: async () => {
                flushes++;
                // 画面の保存待ちの編集（貼った画像の node）が disk に書かれる
                const p = path.join(dir, 'o1.out');
                const d = JSON.parse(fs.readFileSync(p, 'utf8'));
                d.nodes.n1.images = ['images/pasted.png'];
                fs.writeFileSync(p, JSON.stringify(d));
            },
        });
    } finally {
        OutlinerClipboardStore.save(null);
    }
    expect(flushes, 'flushed before counting and again before moving to the trash').toBe(2);
    const offered = new Set(h.picks.flatMap((q) => q.items.filter((i: any) => i.candidate).map((i: any) => rel(path.relative(dir, i.candidate.absPath)))));
    for (const p of ['images/pasted.png', 'pcut.md', 'images/in-cut-page.png', 'images/cut-node.png', 'files/cut.pdf']) {
        expect(offered.has(p), `${p} is in use (pending save / cut node)`).toBe(false);
    }
    expect(offered.has(ORPHAN)).toBe(true);
    expect(h.trashed.map((p) => rel(path.relative(dir, p)))).toEqual([ORPHAN]);
});

test('CRS-AC-4 Notes の画面は、保存待ちの編集（canvas・outliner・md・サイドパネルの md）を送ってから返事をする（D6 の webview 側 — notes-host-bridge.js）', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const vm = require('vm');
    const SRC_ROOT = path.dirname(require.resolve(CMD_PATH));
    const src = fs.readFileSync(path.join(SRC_ROOT, 'shared', 'notes-host-bridge.js'), 'utf8');
    const listeners: Array<(e: { data: unknown }) => void> = [];
    const order: string[] = [];
    const win: any = {
        addEventListener: (t: string, f: (e: { data: unknown }) => void) => { if (t === 'message') { listeners.push(f); } },
        __createSidePanelBridgeMethods: () => ({}),
        Outliner: { flushSync: () => order.push('outliner'), flushSidePanelSync: () => order.push('side panel md') },
        __notesMdDispatcher: { getMdInstance: () => ({ flushPendingSync: () => order.push('md') }) },
        __notesCanvasDispatcher: { isCanvasShown: () => true, flushSave: () => order.push('canvas') },
    };
    const ctx: any = { window: win, self: win, console, setTimeout, document: { addEventListener: () => { /* */ } } };
    ctx.acquireVsCodeApi = () => ({ postMessage: (m: { type?: string }) => order.push(`posted:${m.type}:${(m as any).requestId ?? ''}`) });
    vm.createContext(ctx);
    vm.runInContext(src, ctx);
    for (const f of listeners) { f({ data: { type: 'notesFlushPendingSaves', requestId: 'r-1' } }); }
    expect(order).toEqual(['canvas', 'outliner', 'md', 'side panel md', 'posted:notesPendingSavesFlushed:r-1']);
});

test('CRS-AC-4 outliner はサイドパネルの md の保存待ちの編集をすぐ送れる（Outliner.flushSidePanelSync — D6）', async ({ page }) => {
    await page.goto('/standalone-notes.html');
    await page.waitForFunction(() => !!(window as any).Outliner);
    const r = await page.evaluate(() => {
        const o = (window as any).Outliner;
        if (typeof o.flushSidePanelSync !== 'function') { return 'missing'; }
        try { o.flushSidePanelSync(); return 'ok'; } catch (e) { return 'threw: ' + String(e); }
    });
    expect(r).toBe('ok');
});
