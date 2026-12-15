/**
 * canvas-i18n.spec.ts — キャンバスの文言が i18n の表（src/i18n/messages.ts の interface + 7 locale）にあること（spec 20261201-1713-canvas）
 *
 * canvas.js / canvas-render.js は msg('canvasX', '英語の既定') で window の i18n を読む。表にキーが無いと本番は全 locale で
 * 英語の既定のまま（AC-4 の「見つかりません」・AC-10 の「開けません」が日本語で出ない）。テストの画面（standalone-canvas）は
 * 本物の ja の表を渡すので、ここで「使っているキーが全部表にある」ことを見張る。
 */
import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';

const ROOT = path.resolve(__dirname, '../..');
const LOCALES = ['en', 'ja', 'es', 'fr', 'ko', 'zh-cn', 'zh-tw'];
const src = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');

/** ソースの中で使っている canvas* のキー（呼び方ごとの正規表現） */
function keysUsed(file: string, re: RegExp): string[] {
    const out = new Set<string>();
    for (const m of src(file).matchAll(re)) { out.add(m[1]); }
    return Array.from(out).sort();
}

const WEBVIEW_KEYS = Array.from(new Set([
    ...keysUsed('src/webview/canvas.js', /\bmsg\('(canvas[A-Za-z]+)'/g),
    ...keysUsed('src/webview/canvas-render.js', /\bmsgs\.(canvas[A-Za-z]+)/g),
    ...keysUsed('src/webview/canvas-render.js', /ctx\.messages\.(canvas[A-Za-z]+)/g),
    // spec 20261215-2337-canvas-diagram D2: 画面と AI 用の絵が共通に使う正典（リンクカードの種類の名前）と AI 用の絵（canvas-svg-render — 英語の表で描く）
    ...keysUsed('src/shared/canvas-model.js', /\bmsgs\.(canvas[A-Za-z]+)/g),
    ...keysUsed('src/shared/canvas-svg-render.js', /\bmsgs\.(canvas[A-Za-z]+)/g),
    ...keysUsed('src/shared/notes-canvas-dispatcher.js', /\btmsg\('(canvas[A-Za-z]+)'/g),
    ...keysUsed('src/shared/notes-file-panel.js', /\bi18n\.(canvas[A-Za-z]+)/g),
    ...keysUsed('src/canvasProvider.ts', /\bmsgOr\('(canvas[A-Za-z]+)'/g),
    ...keysUsed('src/canvasWebviewContent.ts', /\bmsg\.(canvas[A-Za-z]+)/g),
])).sort();

const HOST_KEYS = Array.from(new Set([
    ...keysUsed('src/shared/notes-message-handler.ts', /\btOr\('(canvas[A-Za-z]+)'/g),
    ...keysUsed('src/notesEditorProvider.ts', /\bt\('(canvas[A-Za-z]+)'/g),
])).sort();

test.describe('canvas の i18n', () => {
    test('AC-4 / AC-10: canvas の画面の文言のキーが WebviewMessages と 7 locale の webviewMessages に全部ある（空でない）', () => {
        // 取りこぼしの番人: 主な文言は必ず数えている
        for (const k of ['canvasLinkNotFound', 'canvasCannotOpen', 'canvasReadOnlyVersion', 'canvasAddSticky', 'canvasConnectHint', 'canvasDropSkipped', 'canvasPlaceLink']) {
            expect(WEBVIEW_KEYS, `${k} を数えていない（正規表現が古い）`).toContain(k);
        }
        const iface = src('src/i18n/messages.ts');
        const webviewBlock = iface.substring(iface.indexOf('export interface WebviewMessages'));
        for (const k of WEBVIEW_KEYS) {
            expect(webviewBlock, `WebviewMessages に ${k} が無い`).toMatch(new RegExp(`\\b${k}\\??: string;`));
        }
        for (const loc of LOCALES) {
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const m = require(`../../src/i18n/locales/${loc}`);
            for (const k of WEBVIEW_KEYS) {
                expect(typeof m.webviewMessages[k] === 'string' && m.webviewMessages[k].length > 0, `${loc}.ts の webviewMessages に ${k} が無い`).toBe(true);
            }
        }
        // {count} を持つ文言は全 locale で {count} を持つ
        for (const loc of LOCALES) {
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const m = require(`../../src/i18n/locales/${loc}`);
            expect(m.webviewMessages.canvasDropSkipped, `${loc}: canvasDropSkipped に {count} が無い`).toContain('{count}');
            expect(m.webviewMessages.canvasLinkPickerMore, `${loc}: canvasLinkPickerMore に {count} が無い`).toContain('{count}');
        }
        // AC-4 / AC-10 の日本語の文言
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const ja = require('../../src/i18n/locales/ja');
        expect(ja.webviewMessages.canvasLinkNotFound).toBe('見つかりません');
        expect(ja.webviewMessages.canvasCannotOpen).toContain('開けません');
    });

    test('AC-4 / AC-10: host の通知（t()）の canvas のキーが Messages と 7 locale の messages に全部ある', () => {
        // 「リンクを置く」の host の QuickPick（canvasPlaceLinkPick）は canvas の中のポップアップに替えた（round2 D5）
        expect(HOST_KEYS).toEqual(expect.arrayContaining(['canvasCannotOpen', 'canvasImageSaveFailed', 'canvasImageTooLarge', 'canvasReloadedExternal']));
        expect(HOST_KEYS).not.toContain('canvasPlaceLinkPick');
        const iface = src('src/i18n/messages.ts');
        const messagesBlock = iface.substring(iface.indexOf('export interface Messages'), iface.indexOf('export interface WebviewMessages'));
        for (const k of HOST_KEYS) {
            expect(messagesBlock, `Messages に ${k} が無い`).toMatch(new RegExp(`\\b${k}: string;`));
        }
        for (const loc of LOCALES) {
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const m = require(`../../src/i18n/locales/${loc}`);
            for (const k of HOST_KEYS) {
                expect(typeof m.messages[k] === 'string' && m.messages[k].length > 0, `${loc}.ts の messages に ${k} が無い`).toBe(true);
            }
        }
    });
});
