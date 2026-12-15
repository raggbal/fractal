/**
 * icon-library-i18n.spec.ts — アイコン集の画面・キャンバスのアイコンの一覧のボタン・設定の案内の文が 7 つの言語にある（spec 20261216-0347-icon-library-manager
 * D6 — ICL-AC-2「i18n は 7 言語」）
 *
 * - host の文（src/iconLibraryManager.ts が t() で読む iconLibraries* — Messages と 7 つの locale）・キャンバスの webview の文（canvasIconsAddLibrary・
 *   canvasIconsManage・canvasIconsNone・canvasIconsLibrariesOmitted）・package.nls（コマンドの名前・設定の deprecationMessage・デスクトップ版の設定の行）が
 *   どの言語にもあり（空でない）、{…} の名前が英語とそろい、英語のままではない。前の案内（設定に足す・「設定を開く」）は残らない
 */
import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';

const ROOT = path.resolve(__dirname, '../..');
const LOCALES = ['en', 'ja', 'es', 'fr', 'ko', 'zh-cn', 'zh-tw'];
const src = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const vars = (s: string) => Array.from(new Set(s.match(/\{[a-z]+\}/gi) || [])).sort();
// eslint-disable-next-line @typescript-eslint/no-var-requires
const loc = (l: string) => require(`../../src/i18n/locales/${l}`);
/** 英語のままでよい文（会社の名前・記号だけ） */
const PROPER = /^(?:AWS|Azure|Google Cloud|\{[a-z]+\}|[\s…·•—\-–()（）/:：.,、。]|MB|Mo|zip|SVG|PNG)+$/i;

test('ICL-AC-2 7 つの言語: アイコン集の画面の文（host の t() — iconLibraryManager.ts が読む iconLibraries*）が Messages と 7 つの locale にあり、{…} がそろい、英語のままではない', () => {
    const used = Array.from(new Set(Array.from(src('src/iconLibraryManager.ts').matchAll(/\b(?:t|tx)\('(iconLibraries[A-Za-z]+)'/g)).map((m) => m[1]))).sort();
    expect(used.length).toBeGreaterThan(50);
    for (const k of ['iconLibrariesTitle', 'iconLibrariesDownload', 'iconLibrariesTerms', 'iconLibrariesOpenPage', 'iconLibrariesFailNotFound', 'iconLibrariesUpToDate']) {
        expect(used, `${k} を数えていない`).toContain(k);
    }
    const iface = src('src/i18n/messages.ts');
    const messagesBlock = iface.substring(iface.indexOf('export interface Messages'), iface.indexOf('export interface WebviewMessages'));
    const en = loc('en').messages;
    for (const k of used) {
        expect(messagesBlock, `Messages に ${k} が無い`).toMatch(new RegExp(`\\b${k}: string;`));
        for (const l of LOCALES) {
            const v = loc(l).messages[k];
            expect(typeof v === 'string' && v.length > 0, `${l}: ${k}`).toBe(true);
            expect(vars(v), `${l}: ${k} の {…}`).toEqual(vars(en[k]));
            if (l !== 'en' && !PROPER.test(en[k])) { expect(v, `${l}: ${k} が英語のまま`).not.toBe(en[k]); }
        }
    }
});

test('ICL-AC-2 7 つの言語: キャンバスのアイコンの一覧の「アイコン集を足す…」「管理…」・集が無いときの案内・集が多すぎるときの知らせ。前の「設定を開く」・設定に足す案内は残らない', () => {
    const en = loc('en').webviewMessages;
    for (const l of LOCALES) {
        const w = loc(l).webviewMessages;
        for (const k of ['canvasIconsAddLibrary', 'canvasIconsManage', 'canvasIconsNone', 'canvasIconsLibrariesOmitted']) {
            expect(typeof w[k] === 'string' && w[k].length > 0, `${l}: ${k}`).toBe(true);
            expect(vars(w[k]), `${l}: ${k} の {…}`).toEqual(vars(en[k]));
            if (l !== 'en') { expect(w[k], `${l}: ${k} が英語のまま`).not.toBe(en[k]); }
        }
        expect(w.canvasIconsOpenSettings, `${l}: 前の「設定を開く」`).toBeUndefined();
        expect(w.canvasIconsNone, `${l}: 前の案内（設定 fractal.canvas.iconLibraries に足す）`).not.toContain('fractal.canvas.iconLibraries');
    }
    expect(src('src/i18n/messages.ts')).not.toMatch(/canvasIconsOpenSettings/);
    expect(src('src/webview/canvas.js')).not.toMatch(/openCanvasIconSettings|data-icons-action="settings"/);
});

test('ICL-AC-2 7 つの言語: コマンド「アイコン集を管理…」・設定 fractal.canvas.iconLibraries の deprecationMessage（画面を開く案内）・デスクトップ版の設定の行の説明が package.nls のどの言語にもある', () => {
    const pkg = JSON.parse(src('package.json'));
    const cmd = pkg.contributes.commands.find((c: any) => c.command === 'fractal.manageIconLibraries');
    expect(cmd).toEqual({ command: 'fractal.manageIconLibraries', title: '%command.manageIconLibraries.title%', category: 'Fractal Note' });
    const setting = pkg.contributes.configuration.flatMap((c: any) => Object.entries(c.properties)).find(([k]: [string]) => k === 'fractal.canvas.iconLibraries')[1];
    expect(setting).toMatchObject({ deprecationMessage: '%config.deprecated.canvasIconLibraries%', scope: 'machine' });
    const en = JSON.parse(src('package.nls.json'));
    for (const suffix of ['', '.ja', '.es', '.fr', '.ko', '.zh-cn', '.zh-tw']) {
        const nls = JSON.parse(src(`package.nls${suffix}.json`));
        for (const k of ['command.manageIconLibraries.title', 'config.deprecated.canvasIconLibraries', 'config.canvasIconLibraries.manage', 'config.canvasIconLibraries.description']) {
            expect(typeof nls[k] === 'string' && nls[k].length > 0, `package.nls${suffix}: ${k}`).toBe(true);
            if (suffix) { expect(nls[k], `package.nls${suffix}: ${k} が英語のまま`).not.toBe(en[k]); }
        }
        // 案内はコマンドの名前と同じ文を使う（どこから開くかが分かる）
        expect(nls['config.deprecated.canvasIconLibraries'], `package.nls${suffix}`).toContain(nls['command.manageIconLibraries.title'].replace(/…$/, ''));
    }
});
