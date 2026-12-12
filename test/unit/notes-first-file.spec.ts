/**
 * notes-first-file.spec.ts — note を開いたとき・開いているファイルを消したときに最初に開くもの（NotesFileManager.findFirstFileId）
 *
 * 不具合（ユーザー報告 2026-12-12）: デスクトップ版を開くたびに「このファイルを開けませんでした（outliner データが壊れています）:
 * アーキテクチャ見直し_構成とセキュリティ-2-1.html — Unexpected token '<'」。目次（outline.note）の先頭がツリーの添付（ext 'file' —
 * files/ の html）で、findFirstFileId が知っている種類なら何でも返したため、notesEditorProvider がそれを .out として読んでいた。
 * 文書（.out・md・canvas）だけを選ぶ（tree-item-kinds の isMainPaneDocExt）。
 */
import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { NotesFileManager as NotesFileManagerT } from '../../src/shared/notes-file-manager';

function loadFileManager(): typeof NotesFileManagerT {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Module = require('module'); const o = Module._load;
    Module._load = function (r: string) {
        if (r === 'vscode') { return { workspace: { getConfiguration: () => ({ get: () => undefined }) }, Uri: { file: (p: string) => ({ fsPath: p }) }, window: {}, env: {}, EventEmitter: class {} }; }
        // eslint-disable-next-line prefer-rest-params
        return o.apply(this, arguments as any);
    };
    try { return require('../../src/shared/notes-file-manager').NotesFileManager; } finally { Module._load = o; }
}
const NotesFileManager = loadFileManager();

const dirs: string[] = [];
function note(): string {
    const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'first-file-')));
    dirs.push(d);
    return d;
}
function put(p: string, content: string): void {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
}
const outDoc = (title: string) => JSON.stringify({ title, rootIds: ['n1'], nodes: { n1: { id: 'n1', parentId: null, children: [], text: '' } } });
test.afterAll(() => { for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* noop */ } } });

test('TFF-AC-1: 目次の先頭がツリーの添付（html）・リンクしたフォルダでも、最初に開くのは .out / md / canvas（添付を outliner として読まない）', () => {
    const n = note();
    put(path.join(n, 'files', 'アーキテクチャ見直し_構成とセキュリティ-2-1.html'), '<!doctype html><title>x</title>');
    put(path.join(n, 'o1.out'), outDoc('メモ'));
    put(path.join(n, 'outline.note'), JSON.stringify({
        version: 1, rootIds: ['att', 'lf', 'o1'],
        items: {
            att: { type: 'file', id: 'att', title: 'アーキテクチャ見直し_構成とセキュリティ.html-1', ext: 'file', filename: 'アーキテクチャ見直し_構成とセキュリティ-2-1.html' },
            lf: { type: 'file', id: 'lf', title: 'リンクしたフォルダ', ext: 'folder', folderPath: n },
            o1: { type: 'file', id: 'o1', title: 'メモ' },
        },
    }, null, 2));
    const fm = new NotesFileManager(n);
    fm.loadStructure();
    expect(fm.findFirstFileId()).toBe('o1');
    const fp = fm.getFilePathById('o1');
    expect(fm.openFile(fp)).not.toBeNull();
});

/**
 * L-20261202-new-file-kind-sites（再発 3 回 — 3 回目がこの不具合）の検査: 「この版が知っている種類か」（isKnownTreeFileExt / isKnownTreeItem）
 * を見る所は、知っている種類に添付（'file'）・リンクしたフォルダ（'folder'）も入ることを分かったうえで使う。新しく使う所・数が変わった所は、
 * 開く文書を選ぶなら isMainPaneDocExt にし、そうでなければ 'file' / 'folder' をどう扱うかを確かめてから、この一覧を直す。
 */
const KNOWN_KIND_CALL_SITES: Record<string, number> = {
    'src/shared/tree-item-kinds.ts': 2,          // isKnownTreeItem・listUnknownTreeItems（種類そのものの判定）
    'src/shared/notes-file-manager.ts': 2,       // 実体のパス（'file' は files/・'folder' は null を先に分ける）・getFilePathById（同じ）
    'agent-capability/server-src/src/doctor.ts': 1,   // 知らない種類を ERROR にしない（'file' / 'folder' はその先で見る）
    'agent-capability/server-src/src/notes.ts': 1,    // MCP の項目の種類（'file' / 'folder' はその先で見る）
};
test('TFF-AC-2: 「知っている種類か」の判定を使う所は一覧のものだけ（開く文書を選ぶ所は isMainPaneDocExt — 添付・リンクしたフォルダを文書として開かない）', () => {
    const root = path.resolve(__dirname, '../..');
    const found: Record<string, number> = {};
    const walk = (dir: string) => {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
            if (e.name === 'node_modules' || e.name.startsWith('.')) { continue; }
            const p = path.join(dir, e.name);
            if (e.isDirectory()) { walk(p); continue; }
            if (!/\.(ts|js|mjs)$/.test(e.name)) { continue; }
            const text = fs.readFileSync(p, 'utf8');
            const n = (text.match(/\bisKnownTree(?:FileExt|Item)\(/g) || []).length - (text.match(/export function isKnownTree(?:FileExt|Item)\(/g) || []).length;
            if (n > 0) { found[path.relative(root, p).split(path.sep).join('/')] = n; }
        }
    };
    walk(path.join(root, 'src'));
    walk(path.join(root, 'agent-capability', 'server-src', 'src'));
    expect(found).toEqual(KNOWN_KIND_CALL_SITES);
});

test('TFF-AC-1: 添付だけが前にある仮想フォルダの中の md・canvas も選べる。文書が 1 つも無ければ null（添付は開かない）', () => {
    const n = note();
    put(path.join(n, 'files', 'a.pdf'), '%PDF-1.4');
    put(path.join(n, 'c1.canvas'), JSON.stringify({ version: 1, id: 'c1', title: 'キャンバス', items: [], edges: [] }));
    put(path.join(n, 'outline.note'), JSON.stringify({
        version: 1, rootIds: ['att', 'F'],
        items: {
            att: { type: 'file', id: 'att', title: 'a.pdf', ext: 'file', filename: 'a.pdf' },
            F: { type: 'folder', id: 'F', title: 'フォルダ', childIds: ['att2', 'c1'] },
            att2: { type: 'file', id: 'att2', title: 'a.pdf', ext: 'file', filename: 'a.pdf' },
            c1: { type: 'file', id: 'c1', title: 'キャンバス', ext: 'canvas' },
        },
    }, null, 2));
    const fm = new NotesFileManager(n);
    fm.loadStructure();
    expect(fm.findFirstFileId()).toBe('c1');

    const n2 = note();
    put(path.join(n2, 'files', 'a.pdf'), '%PDF-1.4');
    put(path.join(n2, 'outline.note'), JSON.stringify({
        version: 1, rootIds: ['att'],
        items: { att: { type: 'file', id: 'att', title: 'a.pdf', ext: 'file', filename: 'a.pdf' } },
    }, null, 2));
    const fm2 = new NotesFileManager(n2);
    fm2.loadStructure();
    expect(fm2.findFirstFileId()).toBeNull();
});
