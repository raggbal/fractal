/**
 * canvas-inapp-link.spec.ts — キャンバスの In-App リンク（spec 20261201-1713-canvas D4 / ADRL-0068 の前例）
 *
 * AC-6: fractal://note/{folder}/canvas/{id} を作って解釈でき、node のリンクと取り違えない。
 * 生成と解釈は src/shared/inapp-link-utils.js（1 ファイルに置く — 2 実装の非対称を防ぐ）。
 * host 側の解決（id → 実体パス）は NotesFileManager.getCanvasFilePath（note 直下に clamp）。
 */
import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { NotesFileManager } from '../../src/shared/notes-file-manager';
import { resolveCanvasLinks, resolveCanvasLinkTargetPath } from '../../src/shared/notes-canvas-host';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const L = require('../../src/shared/inapp-link-utils.js');

const dirs: string[] = [];
function tmp(prefix: string): string {
    const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
    dirs.push(d);
    return d;
}
test.afterAll(() => { for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* noop */ } } });

test.describe('canvas の In-App リンク', () => {
    test('AC-6: buildCanvasLink → parseFractalLink で folder と canvasId が戻る（各セグメントを encode）', () => {
        const url = L.buildCanvasLink('My Notes', 'cv 1/日本');
        expect(url).toBe('fractal://note/My%20Notes/canvas/cv%201%2F%E6%97%A5%E6%9C%AC');
        const p = L.parseFractalLink(url);
        expect(p).toEqual({ noteFolderName: 'My Notes', canvasId: 'cv 1/日本' });
        // 往復しても同じ
        expect(L.buildCanvasLink(p.noteFolderName, p.canvasId)).toBe(url);
    });

    test('AC-6: canvas link は node link と取り違えない（canvas の判定は node より先）', () => {
        const p = L.parseFractalLink('fractal://note/notes/canvas/abc123');
        expect(p.canvasId).toBe('abc123');
        // node link の形（outFileId='canvas'・nodeId='abc123'）には読まない
        expect(p.outFileId).toBeUndefined();
        expect(p.nodeId).toBeUndefined();

        // 逆: 本物の node link は canvas にならない
        const node = L.parseFractalLink(L.buildNodeLink('notes', 'out1', 'n1'));
        expect(node).toEqual({ noteFolderName: 'notes', outFileId: 'out1', nodeId: 'n1' });
        expect(node.canvasId).toBeUndefined();
        // out / md / file / page link も従来どおり
        expect(L.parseFractalLink(L.buildOutLink('notes', 'out1'))).toEqual({ noteFolderName: 'notes', outFileId: 'out1' });
        expect(L.parseFractalLink(L.buildMdLink('notes', 'm1'))).toEqual({ noteFolderName: 'notes', mdFileId: 'm1' });
        expect(L.parseFractalLink(L.buildFileLink('notes', 'f1'))).toEqual({ noteFolderName: 'notes', fileId: 'f1' });
        expect(L.parseFractalLink(L.buildPageLink('notes', 'out1', 'p1'))).toEqual({ noteFolderName: 'notes', outFileId: 'out1', pageId: 'p1' });
        // id が空 / 区切りが多いものは canvas にしない（どの形にも当てはまらない = null）
        expect(L.parseFractalLink('fractal://note/notes/canvas/')).toBeNull();
        expect(L.parseFractalLink('fractal://note/notes/canvas/a/b')).toBeNull();
    });

    test('AC-6: host は canvasId を note 直下の <id>.canvas に解決し、外へ出る id は開かない', () => {
        const note = tmp('canvas-link-');
        const fm = new NotesFileManager(note);
        fm.loadStructure();
        const fp = fm.createCanvasFile('ボード', null, null);
        const id = path.basename(fp, '.canvas');
        expect(fm.getCanvasFilePath(id)).toBe(fp);
        expect(fm.isRegisteredCanvasPath(fp)).toBe(true);
        // traversal / サブフォルダ / 区切り入りは null（In-App リンクは外部入力）
        expect(fm.getCanvasFilePath('../x')).toBeNull();
        expect(fm.getCanvasFilePath('a/b')).toBeNull();
        expect(fm.getCanvasFilePath('')).toBeNull();

        const folder = path.basename(note);
        const url = L.buildCanvasLink(folder, id);
        // 全一覧の和集合で解決（20261026-1555-fractal-notes-json#D10）— 関係ない note が先にあっても引ける
        const other = tmp('canvas-link-other-');
        const [info] = resolveCanvasLinks([other, note], [url]);
        expect(info).toMatchObject({ url, kind: 'canvas', missing: false, title: 'ボード' });
        expect(resolveCanvasLinkTargetPath([other, note], url)).toEqual({ filePath: fp, kind: 'canvas' });
        // 見つからない canvas は missing（カードは残す — D7）
        const [gone] = resolveCanvasLinks([note], [L.buildCanvasLink(folder, 'nope')]);
        expect(gone).toMatchObject({ kind: 'canvas', missing: true });
        expect(resolveCanvasLinkTargetPath([note], L.buildCanvasLink(folder, '..%2Fx'))).toBeNull();
    });
});
