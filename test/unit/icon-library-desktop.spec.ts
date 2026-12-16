/**
 * icon-library-desktop.spec.ts — デスクトップ版（本物のバンドル out/extension.js を vscode の shim の上で — 子プロセス・一時の HOME）のアイコン集の画面
 * （spec 20261216-0347-icon-library-manager D6 / D2 — ICL-AC-2）
 *
 * - ICL-AC-2: 設定の画面の行と同じコマンド fractal.manageIconLibraries でアイコン集の画面が開き（1 つ — もう一度で前に出す）、画面（バンドルが作った HTML を
 *   jsdom で — host とは本物の受け口で）から足すと置き場 ~/.fractal/icon-libraries.json に書く。各社のページは画面の言語の URL を OS で開く
 *   （shell.openExternal — 決まった URL だけ）。デスクトップ版の設定 fractal.canvas.iconLibraries（userData/User/settings.json）は、置き場が無いとき
 *   1 回だけ移る（名前は今の決め方）
 * Electron の本物のアプリの E2E は回さない（shim の上の本物のバンドル）。
 */
import { test, expect } from '@playwright/test';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const ROOT = path.resolve(__dirname, '../..');
const dirs: string[] = [];
test.afterAll(() => { for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* noop */ } } });

test('ICL-AC-2 デスクトップ版（本物のバンドルを shim の上で）: コマンド fractal.manageIconLibraries でアイコン集の画面が開き、画面から足すと置き場に書く。デスクトップ版の設定の行は置き場が無いとき 1 回だけ移る。ページは OS で開く（決まった URL）', async () => {
    test.setTimeout(120_000);
    const bundle = path.join(ROOT, 'out', 'extension.js');
    expect(fs.existsSync(bundle), 'out/extension.js is missing — run `npm run compile` at the repo root').toBe(true);
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'icl-desktop-')));
    dirs.push(tmp);
    const home = path.join(tmp, 'home');
    fs.mkdirSync(home, { recursive: true });
    const entry = path.join(tmp, 'entry.ts');
    const shimDir = path.join(ROOT, 'electron', 'src', 'vscode-shim');
    fs.writeFileSync(entry,
        `export { bootExtension } from ${JSON.stringify(path.join(shimDir, 'boot'))};\n` +
        `export { createHeadlessHost } from ${JSON.stringify(path.join(shimDir, 'adapters'))};\n`);
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    require('esbuild').buildSync({ entryPoints: [entry], outfile: path.join(tmp, 'bundle.js'), bundle: true, platform: 'node', format: 'cjs', target: 'node20', external: ['electron'], mainFields: ['module', 'main'], logLevel: 'silent' });
    const driver = path.join(tmp, 'driver.js');
    fs.writeFileSync(driver, DRIVER);
    const out = execFileSync(process.execPath, [driver, path.join(tmp, 'bundle.js'), ROOT, path.join(tmp, 'userData')], {
        env: { ...process.env, HOME: home, APPDATA: '', XDG_CONFIG_HOME: '', FRACTAL_USER_DATA: '' }, encoding: 'utf8', timeout: 90_000, stdio: ['ignore', 'pipe', 'pipe'],
    });
    const line = out.split('\n').find((l) => l.startsWith('RESULT '));
    expect(line, `driver output:\n${out}`).toBeTruthy();
    const r = JSON.parse(line!.slice('RESULT '.length));
    expect(r.fatal).toBeUndefined();
    expect(r.errors).toEqual([]);
    expect(r.panels).toEqual([{ viewType: 'fractal.iconLibraries', title: 'Icon Libraries' }]);
    // デスクトップ版の設定（userData/User/settings.json）の行が 1 回だけ移った（名前は今の決め方）
    expect(r.firstRows).toEqual(['Azure']);
    expect(r.migratedMessage).toBe('Moved 1 icon libraries here from the old setting fractal.canvas.iconLibraries.');
    // 画面から足した（フォルダを選ぶ画面 — shim の showOpenDialog）
    expect(r.rowsAfterAdd).toEqual(['Azure', 'AWS']);
    expect(r.store.libraries.map((e: any) => [e.name, e.path])).toEqual([
        ['Azure', path.join(home, 'Downloads', 'Azure_Public_Service_Icons')], ['AWS', path.join(home, 'icons', 'Asset-Package_07312025')],
    ]);
    // ページは OS で開く（決まった URL — 画面の言語は英語）
    expect(r.opened).toEqual(['https://aws.amazon.com/architecture/icons/']);
    // もう一度開くと同じ画面を前に出す（2 つ目を作らない）
    expect(r.panelsAfterReopen).toBe(1);
    // 画面の「閉じる」で、拡張機能が画面を閉じる（窓は開く前の画面に戻る）。次に開くと新しい画面
    expect(r.closedByButton).toBe(true);
    expect(r.panelsAfterClose).toEqual([true, false]);
});

/** 子プロセス（HOME = 一時）: 本物のバンドルを shim の上で動かし、アイコン集の画面を開いて操作する */
const DRIVER = String.raw`
const fs = require('fs'); const os = require('os'); const path = require('path');
const [bundlePath, repoRoot, userDataDir] = process.argv.slice(2);
const b = require(bundlePath);
const errors = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms) { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(50); } return fn(); }
function put(f, c) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, c); }
(async () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64"/></svg>';
  const aws = path.join(os.homedir(), 'icons', 'Asset-Package_07312025');
  put(path.join(aws, 'Architecture-Service-Icons_07312025', 'Arch_Compute', '64', 'Arch_Amazon-EC2_64.svg'), svg);
  const azure = path.join(os.homedir(), 'Downloads', 'Azure_Public_Service_Icons');
  put(path.join(azure, 'Icons', 'compute', '10021-icon-service-Virtual-Machine.svg'), svg);
  // デスクトップ版の今の設定（userData/User/settings.json — JSONC）
  put(path.join(userDataDir, 'User', 'settings.json'), '// desktop\n{ "fractal.canvas.iconLibraries": ["' + azure + '"], }\n');
  const host = b.createHeadlessHost({
    log: { info() {}, warn() {}, error: (...a) => errors.push(a.map(String).join(' ')) },
    ui: { showMessage: async () => undefined, showOpenDialog: async () => [aws], showSaveDialog: async () => undefined, showInputBox: async () => undefined, showQuickPick: async () => undefined },
  });
  const ext = await b.bootExtension({ extensionRoot: repoRoot, userDataDir: path.join(userDataDir, 'User'), host });
  await ext.api.commands.executeCommand('fractal.manageIconLibraries');
  const rec = await waitFor(() => host.records.panels.find((p) => p.init.viewType === 'fractal.iconLibraries'), 10000);
  const c = rec.init.controller;
  c.contentReady(c.generation);
  const { JSDOM } = require(path.join(repoRoot, 'node_modules', 'jsdom'));
  const dom = new JSDOM(c.html, { runScripts: 'dangerously', beforeParse(w) { w.acquireVsCodeApi = () => ({ postMessage: (m) => c.receiveMessage(JSON.parse(JSON.stringify(m))), getState: () => null, setState: () => {} }); } });
  let fed = 0;
  const feed = setInterval(() => { while (fed < rec.delivered.length) { dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: rec.delivered[fed++] })); } }, 20);
  const doc = dom.window.document;
  const rows = () => Array.from(doc.querySelectorAll('#ilList .il-name')).map((x) => x.value);
  await waitFor(() => doc.querySelectorAll('.il-vendor').length === 3 && rows().length === 1, 10000);
  const firstRows = rows();
  const migratedMessage = doc.getElementById('ilStore').textContent;
  doc.getElementById('ilAddFolder').click();
  await waitFor(() => rows().length === 2, 10000);
  const rowsAfterAdd = rows();
  doc.querySelector('.il-vendor[data-vendor="aws"] [data-action="page"]').click();
  await waitFor(() => host.records.openExternal.length > 0, 5000);
  await ext.api.commands.executeCommand('fractal.manageIconLibraries');
  await sleep(100);
  const panelsAfterReopen = host.records.panels.filter((p) => p.init.viewType === 'fractal.iconLibraries').length;
  const panelsBeforeClose = host.records.panels.filter((p) => p.init.viewType === 'fractal.iconLibraries').map((p) => ({ viewType: p.init.viewType, title: p.init.title }));
  doc.getElementById('ilClose').click();
  const closedByButton = !!(await waitFor(() => rec.destroyed, 5000));
  await ext.api.commands.executeCommand('fractal.manageIconLibraries');
  await waitFor(() => host.records.panels.filter((p) => p.init.viewType === 'fractal.iconLibraries').length === 2, 5000);
  const panelsAfterClose = host.records.panels.filter((p) => p.init.viewType === 'fractal.iconLibraries').map((p) => p.destroyed);
  clearInterval(feed);
  const store = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.fractal', 'icon-libraries.json'), 'utf8'));
  const result = {
    errors, panels: panelsBeforeClose,
    firstRows, migratedMessage, rowsAfterAdd, store, opened: host.records.openExternal.slice(), panelsAfterReopen, closedByButton, panelsAfterClose,
  };
  for (const p of ext.controller.panels()) p.dispose();
  await ext.deactivate();
  console.log('RESULT ' + JSON.stringify(result));
  process.exit(0);
})().catch((e) => { console.log('RESULT ' + JSON.stringify({ fatal: String(e && e.stack || e), errors })); process.exit(0); });
`;
