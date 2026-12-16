/**
 * notes-host-bridge-parity.spec.ts — Notes の試験の画面の host の口の写し（test/build-standalone-notes.js の「テスト用 HostBridge モック」）にある口は、
 * 本番の Notes の webview の host を作るファイルにもある（L-20260817-g03 の再発 — 2026-12-17: copyNodePaths が写しにだけあり、試験は本番の Notes に
 * 無い「パスをコピー」の項目を見て通っていた。Notes には出さないことにして写しから外し、キャンバスのパスは copyCanvasPaths の口で写す）。
 * 名前だけの静的な比べ（本番の口は notes-host-bridge.js と、そこへ畳み込む口・画面の組み立ての中の口に分かれている）。
 */
import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';

const ROOT = path.resolve(__dirname, '../..');

const KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'function', 'return']);
/** オブジェクトの口の名前: `name: function (`・`name(args) {`（短い書き方） */
function objectMethodNames(src: string): Set<string> {
    const out = new Set<string>();
    for (const re of [/^\s+([A-Za-z_$][\w$]*)\s*:\s*(?:async\s+)?function\s*\(/gm, /^\s+(?:async\s+)?([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{/gm]) {
        for (const m of src.matchAll(re)) { if (!KEYWORDS.has(m[1])) { out.add(m[1]); } }
    }
    return out;
}
/** 本番の側の口の名前（オブジェクトの口に加えて `function name(`・`name = function` — 口を作る書き方が分かれている） */
function definedNames(src: string): Set<string> {
    const out = objectMethodNames(src);
    for (const re of [/\bfunction\s+([A-Za-z_$][\w$]*)\s*\(/g, /\b([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?function\b/g]) {
        for (const m of src.matchAll(re)) { out.add(m[1]); }
    }
    return out;
}

/** 本番の Notes の webview の host を作るファイル（notesWebviewContent.ts が読み込む bridge と、そこへ畳み込む口） */
const REAL = [
    'src/shared/notes-host-bridge.js', 'src/shared/sidepanel-bridge-methods.js', 'src/shared/notes-tab-manager.js',
    'src/shared/notes-md-dispatcher.js', 'src/shared/notes-canvas-dispatcher.js', 'src/notesWebviewContent.ts',
];
/** 写しにだけあってよい口（本番のどこからも呼ばれない — 前の版の写しの残り） */
const TEST_ONLY = ['copyPageFile', 'copyPageFileCross', 'movePageFileCross', 'showConfirm'];

test('Notes の試験の画面の host の口の写しにある口は、本番の Notes の口にもある（写しにだけ足して本番で黙って何もしない、を止める）', () => {
    const mockSrc = fs.readFileSync(path.join(ROOT, 'test', 'build-standalone-notes.js'), 'utf8');
    const start = mockSrc.indexOf('テスト用 HostBridge モック');
    const end = mockSrc.indexOf('// --- HTMLテンプレート ---', start);
    expect(start, 'build-standalone-notes.js の HostBridge モックの印が見つからない').toBeGreaterThan(0);
    expect(end, 'HostBridge モックの終わり（HTMLテンプレートの印）が見つからない').toBeGreaterThan(start);
    const mock = objectMethodNames(mockSrc.slice(start, end));
    const real = new Set<string>();
    for (const f of REAL) { for (const n of definedNames(fs.readFileSync(path.join(ROOT, f), 'utf8'))) { real.add(n); } }
    expect(mock.has('copyCanvasPaths'), '写しに copyCanvasPaths がある（この試験が見ている形）').toBe(true);
    const missing = Array.from(mock).filter((n) => !real.has(n) && !TEST_ONLY.includes(n)).sort();
    expect(missing, '写しにだけある口（本番の Notes の口にも足すか、試験だけの道具なら TEST_ONLY へ）').toEqual([]);
    // 写しにだけあってよい口は、本当に本番のどこからも呼ばれない
    const webviewSrc = ['src/webview/outliner.js', 'src/webview/editor.js', 'src/webview/canvas.js', 'src/webview/file-viewer.js']
        .map((f) => fs.readFileSync(path.join(ROOT, f), 'utf8')).join('\n');
    for (const n of TEST_ONLY) { expect(webviewSrc.includes('host.' + n + '('), n).toBe(false); }
});
