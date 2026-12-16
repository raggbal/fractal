/**
 * gdrive-bundle — Google Drive 同期の入った拡張機能の大きさと、デスクトップ版にも入ること（spec 20261214-0000-gdrive-sync AC-5 / D3）
 *
 * GDS-AC-5: out/extension.js（node esbuild.js）が TC-SDK-32 の上限（4.25MB — 2026-12-14 に 3.75MB から 3.85MB、2026-12-16 に 4.0MB・4.25MB へ上げた: bundle-smoke.spec.ts）の中。Google のログインは公式のライブラリ（google-auth-library の
 *           OAuth2Client だけ — index・gcp-metadata・gtoken は入れない）、Drive の操作は REST（@googleapis/drive・googleapis-common は入れない）、
 *           gaxios の node-fetch・polyfill・proxy の agent はバンドルに入れない。Fractal のクライアントの番号は作るときに環境変数から入れ、入れない版には
 *           何も残らない。デスクトップ版: 同じバンドルを shim で起こすと Google Drive のコマンドがあり、safeStorage の暗号の secrets が起動し直しても
 *           残る。設定の画面に Google Drive のところが出る（秘密の欄は伏せる）。electron の TypeScript が通る。デスクトップ版の荷物に out/ が入る
 */
import { test, expect } from '@playwright/test';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { buildSettingsSchema, findField } from '../../electron/src/main/settings-schema';

const ROOT = path.resolve(__dirname, '../..');
const BUNDLE = path.join(ROOT, 'out', 'extension.js');
const SHIM_DIR = path.join(ROOT, 'electron', 'src', 'vscode-shim');
const LIMIT = 4.25 * 1024 * 1024;

test.setTimeout(180_000);

/** 環境変数から Google のクライアントを外した env（開発の手元に入っていても、試験のバンドルは「入れない版」にする） */
function envWithoutClient(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
    const env = { ...process.env, ...extra };
    if (!extra.FRACTAL_GOOGLE_CLIENT_ID) delete env.FRACTAL_GOOGLE_CLIENT_ID;
    if (!extra.FRACTAL_GOOGLE_CLIENT_SECRET) delete env.FRACTAL_GOOGLE_CLIENT_SECRET;
    return env;
}

test.describe.serial('GDS-AC-5 拡張機能の大きさとデスクトップ版', () => {
    test('GDS-AC-5 bundle: 上限（TC-SDK-32 の 4.25MB）の中。Google のログインは google-auth-library の OAuth2Client だけ・Drive は REST・gaxios の node-fetch / polyfill / proxy の agent は入れない。Fractal のクライアントは作るときに入れ、入れない版には残らない', async () => {
        // 作るときに入れる（環境変数）。esbuild.js の設定（buildOptions — 環境変数を読む）で、out/ でなく一時のファイルへ作る — bundle-smoke
        // （TC-SDK-30〜33）も同じ時に out/extension.js を作り直すので、4 並列で回すと番号を入れた版が上書きされてから読むことがあった
        const injectedFile = path.join(os.tmpdir(), `gds-ac5-injected-${process.pid}.js`);
        const injectScript = `require('esbuild').build({ ...require(${JSON.stringify(path.join(ROOT, 'esbuild.js'))}).buildOptions, outfile: ${JSON.stringify(injectedFile)}, sourcemap: false, logLevel: 'silent' }).catch((e) => { console.error(e); process.exit(1); });`;
        execFileSync('node', ['-e', injectScript], { cwd: ROOT, stdio: 'pipe', env: envWithoutClient({ FRACTAL_GOOGLE_CLIENT_ID: 'gds-ac5-client.example', FRACTAL_GOOGLE_CLIENT_SECRET: 'gds-ac5-secret-value' }) });
        const injected = fs.readFileSync(injectedFile, 'utf8');
        fs.rmSync(injectedFile, { force: true });
        // （バンドルは 3.8MB — 失敗の文に中身を出さないように includes で確かめる）
        expect(injected.includes('"gds-ac5-client.example"'), 'the client id injected at build time').toBe(true);
        expect(injected.includes('"gds-ac5-secret-value"'), 'the client secret injected at build time').toBe(true);
        // 入れない版（npm run compile と同じ `node esbuild.js` で out/extension.js — このあとの試験・手元で使うバンドル）
        const envPath = path.join(ROOT, '.fractal-google-client.json');
        const fileClient = fs.existsSync(envPath);
        execFileSync('node', ['esbuild.js'], { cwd: ROOT, stdio: 'pipe', env: envWithoutClient() });
        const bundle = fs.readFileSync(BUNDLE, 'utf8');
        const size = fs.statSync(BUNDLE).size;
        console.log(`[GDS-AC-5] out/extension.js ${size} bytes (limit ${LIMIT}, headroom ${LIMIT - size})`);
        expect(size).toBeLessThanOrEqual(LIMIT);
        expect(bundle.includes('gds-ac5-client.example'), 'no test client left').toBe(false);
        expect(/__FRACTAL_GOOGLE_CLIENT_(ID|SECRET)__/.test(bundle), 'no placeholder left').toBe(false);
        if (!fileClient) expect(/apps\.googleusercontent\.com"/.test(bundle), 'no client id in a build without one').toBe(false);
        // google-auth-library の OAuth2Client（token の交換・取り消し）と Drive の REST
        for (const s of ['https://oauth2.googleapis.com/token', 'https://oauth2.googleapis.com/revoke', 'https://www.googleapis.com/drive/v3', 'https://www.googleapis.com/auth/drive.file', 'require("vscode")']) {
            expect(bundle.includes(s), s).toBe(true);
        }

        // 中に入ったもの（esbuild の metafile — esbuild.js と同じ設定）
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const esbuild = require('esbuild');
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { buildOptions } = require(path.join(ROOT, 'esbuild.js'));
        // esbuild.js の plugin（gaxios の置き換え）を使うので同期の API でなく build
        const r = await esbuild.build({ ...buildOptions, write: false, metafile: true, logLevel: 'silent', outfile: path.join(os.tmpdir(), `gds-ac5-${process.pid}.js`) });
        const inputs = Object.keys(r.metafile.inputs);
        const pkgs = new Set(inputs.map((k: string) => (/node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(k) || [])[1]).filter(Boolean));
        for (const banned of ['node-fetch', 'web-streams-polyfill', 'fetch-blob', 'formdata-polyfill', 'https-proxy-agent', 'agent-base', 'debug',
            'googleapis-common', '@googleapis/drive', 'googleapis', 'gcp-metadata', 'gtoken', 'json-bigint', 'bignumber.js']) {
            expect(pkgs.has(banned), banned).toBe(false);
        }
        expect(pkgs.has('google-auth-library')).toBe(true);
        expect(pkgs.has('gaxios')).toBe(true);
        const gal = inputs.filter((k: string) => k.includes('node_modules/google-auth-library/')).map((k: string) => k.replace(/.*node_modules\/google-auth-library\//, ''));
        expect(gal).toContain('build/src/auth/oauth2client.js');
        for (const notUsed of ['build/src/index.js', 'build/src/auth/googleauth.js', 'build/src/auth/jwtclient.js', 'build/src/auth/computeclient.js', 'build/src/auth/externalclient.js']) {
            expect(gal, notUsed).not.toContain(notUsed);
        }
        expect(inputs.some((k: string) => k.endsWith('scripts/esbuild-shims/native-fetch.js'))).toBe(true);
    });

    test('GDS-AC-5 desktop: 同じバンドルをデスクトップ版の shim で起こすと Google Drive のコマンドがあり、safeStorage の暗号の secrets（ログインの情報）は起動し直しても残る。設定の画面に Google Drive のところ・荷物に out/・electron の TypeScript が通る', async () => {
        expect(fs.existsSync(BUNDLE), 'out/extension.js is missing — run `node esbuild.js`').toBe(true);
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gds-ac5-desktop-'));
        try {
            const home = path.join(tmp, 'home');
            fs.mkdirSync(home, { recursive: true });
            const entry = path.join(tmp, 'entry.ts');
            fs.writeFileSync(entry, `export { bootExtension } from ${JSON.stringify(path.join(SHIM_DIR, 'boot'))};\nexport { createHeadlessHost } from ${JSON.stringify(path.join(SHIM_DIR, 'adapters'))};\n`);
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const esbuild = require('esbuild');
            esbuild.buildSync({ entryPoints: [entry], outfile: path.join(tmp, 'shim.js'), bundle: true, platform: 'node', format: 'cjs', target: 'node20', external: ['electron'], mainFields: ['module', 'main'], logLevel: 'silent' });
            const driver = path.join(tmp, 'driver.js');
            fs.writeFileSync(driver, DRIVER);
            const out = execFileSync(process.execPath, [driver, path.join(tmp, 'shim.js'), ROOT, path.join(tmp, 'userData')], {
                env: { ...process.env, HOME: home }, encoding: 'utf8', timeout: 120_000, stdio: ['ignore', 'pipe', 'pipe'],
            });
            const line = out.split('\n').find((l) => l.startsWith('RESULT '));
            expect(line, out).toBeTruthy();
            const res = JSON.parse(line!.slice('RESULT '.length));
            expect(res.fatal).toBeUndefined();
            expect(res.errors).toEqual([]);
            expect(res.commands).toEqual(expect.arrayContaining(['fractal.googleDrive.signIn', 'fractal.googleDrive.signOut']));
            expect(res.afterRestart).toBe('{"v":1,"clientId":"c","refreshToken":"r-desktop","scope":"s"}');
            expect(res.fileHasPlain).toBe(false);
            expect(res.encryptCalls).toBeGreaterThan(0);
        } finally {
            fs.rmSync(tmp, { recursive: true, force: true });
        }
        // 設定の画面（package.json から欄を作る）: Google Drive のところ・秘密の欄は伏せる
        const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
        const ja = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.nls.ja.json'), 'utf8'));
        const en = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.nls.json'), 'utf8'));
        const sections = buildSettingsSchema(pkg, ja, en);
        expect(sections.find((s) => s.title === 'Google Drive 同期')!.fields.map((f) => f.key)).toEqual(['googleDrive.clientId', 'googleDrive.clientSecret']);
        expect(findField(sections, 'googleDrive.clientSecret')).toMatchObject({ kind: 'secret' });
        expect(findField(sections, 'googleDrive.clientId')).toMatchObject({ kind: 'string' });
        // デスクトップ版の荷物に拡張機能のバンドル（../out → ext/out）
        const epkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'electron', 'package.json'), 'utf8'));
        expect(epkg.build.extraResources).toEqual(expect.arrayContaining([expect.objectContaining({ from: '../out', to: 'ext/out' })]));
        // electron（main・shim）の TypeScript が通る
        execFileSync(process.execPath, [require.resolve('typescript/bin/tsc', { paths: [path.join(ROOT, 'electron'), ROOT] }), '-p', path.join(ROOT, 'electron', 'tsconfig.json'), '--noEmit'], { cwd: path.join(ROOT, 'electron'), stdio: 'pipe' });
    });
});

/** 子のプロセス（HOME = 一時フォルダ）: 本物のバンドルを shim で 2 回起こす（secrets は safeStorage の代わりの暗号で userData へ） */
const DRIVER = String.raw`
const fs = require('fs'); const path = require('path'); const crypto = require('crypto');
const [shimBundle, repoRoot, userDataDir] = process.argv.slice(2);
const { bootExtension, createHeadlessHost } = require(shimBundle);
const errors = [];
const key = crypto.randomBytes(32);
let encryptCalls = 0;
const xor = (b) => Buffer.from(b.map((x, i) => x ^ key[i % key.length]));
const secretCipher = {
  isAvailable: async () => true,
  encrypt: async (s) => { encryptCalls++; return Buffer.concat([Buffer.from('K1'), xor(Buffer.from(s, 'utf8'))]); },
  decrypt: async (b) => { if (b.slice(0, 2).toString() !== 'K1') throw new Error('bad'); return { value: xor(b.slice(2)).toString('utf8') }; },
};
const log = { info() {}, warn() {}, error: (...a) => errors.push(a.map(String).join(' ')) };
(async () => {
  const VALUE = '{"v":1,"clientId":"c","refreshToken":"r-desktop","scope":"s"}';
  const ext1 = await bootExtension({ extensionRoot: repoRoot, userDataDir, host: createHeadlessHost({ log, secretCipher }) });
  const commands = (await ext1.api.commands.getCommands()).filter((c) => c.startsWith('fractal.googleDrive.'));
  await ext1.context.secrets.store('fractal.googleDrive.signIn', VALUE);
  await ext1.deactivate();
  const file = fs.readFileSync(path.join(userDataDir, 'secrets.json'), 'utf8');
  const ext2 = await bootExtension({ extensionRoot: repoRoot, userDataDir, host: createHeadlessHost({ log, secretCipher }) });
  const afterRestart = await ext2.context.secrets.get('fractal.googleDrive.signIn');
  await ext2.deactivate();
  process.stdout.write('RESULT ' + JSON.stringify({ errors, commands, afterRestart, fileHasPlain: file.includes('r-desktop'), encryptCalls }) + '\n');
  process.exit(0);
})().catch((e) => { process.stdout.write('RESULT ' + JSON.stringify({ fatal: String(e && e.stack || e), errors }) + '\n'); process.exit(0); });
`;
