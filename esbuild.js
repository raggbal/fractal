// esbuild bundle script (sprint 20260802-212934-aws-sdk-migration / DOM-BundleBuild)
//
// entry: src/extension.ts -> out/extension.js（バンドル一本化）
//   --bundle --platform=node --external:vscode --format=cjs --minify --sourcemap
//   process.argv に --watch があれば watch モード。
//
// SDK（@aws-sdk/*）はバンドルに畳み込む（external にしない）。vscode のみ external
// （実行時に VS Code が供給）。手書き .js（editor-body-html 等）への variable require は
// esbuild が静的解決できず素通しするため警告が出るが、out/shared に copy 済みで
// 実行時 disk require が正しい挙動（research R-2）。警告はビルドを止めない。
//
// 静的 require（i18n/messages.ts の LOCALE_LOADERS 等）は esbuild がバンドルに畳み込む
// （R-1/R-2 の HIGH = i18n locales の variable require はソースの静的マップ化で解消済み）。

const path = require('path');
const fs = require('fs');
const esbuild = require('esbuild');

const watch = process.argv.includes('--watch');

// spec 20261214-0000-gdrive-sync D1: Fractal の Google の OAuth クライアント（デスクトップのアプリ）の番号は git にもリポジトリの中の設定にも
// 書かない — 作るときに環境変数 FRACTAL_GOOGLE_CLIENT_ID / FRACTAL_GOOGLE_CLIENT_SECRET か、git に入れないファイル .fractal-google-client.json
// （{ "clientId": "…", "clientSecret": "…" }）から入れる（src/gdrive-oauth.ts の bundledGoogleClient）。どちらも無ければ空 — この版では
// Google Drive 同期は使えず、設定 fractal.googleDrive.clientId / clientSecret に自分のクライアントを入れると使える
function googleClient() {
  let id = process.env.FRACTAL_GOOGLE_CLIENT_ID || '';
  let secret = process.env.FRACTAL_GOOGLE_CLIENT_SECRET || '';
  if (!id) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(__dirname, '.fractal-google-client.json'), 'utf8'));
      id = j && typeof j.clientId === 'string' ? j.clientId : '';
      secret = j && typeof j.clientSecret === 'string' ? j.clientSecret : '';
    } catch {
      /* 入れない版 */
    }
  }
  return { id: id.trim(), secret: secret.trim() };
}
const google = googleClient();

// spec 20261214-0000-gdrive-sync D3: gaxios（google-auth-library の HTTP）の node-fetch・https-proxy-agent をバンドルに入れない（TC-SDK-32）。
// src/gdrive-oauth.ts は gaxios に Node の fetch（fetchImplementation）を渡すので node-fetch（と polyfill — 約 95KB）は使われず、Node の fetch は
// agent を使わないので proxy の agent（約 16KB）も要らない。置き換えるのは gaxios が読むときだけ（scripts/esbuild-shims）
const gaxiosShims = {
  name: 'gaxios-native-fetch',
  setup(build) {
    build.onResolve({ filter: /^(node-fetch|https-proxy-agent)$/ }, (args) => {
      if (!/[\\/]node_modules[\\/]gaxios[\\/]/.test(args.importer)) { return undefined; }
      return { path: path.join(__dirname, 'scripts', 'esbuild-shims', args.path === 'node-fetch' ? 'native-fetch.js' : 'no-proxy-agent.js') };
    });
  },
};

/** @type {import('esbuild').BuildOptions} */
const buildOptions = {
  entryPoints: [path.join(__dirname, 'src', 'extension.ts')],
  outfile: path.join(__dirname, 'out', 'extension.js'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  external: ['vscode'],
  minify: true,
  sourcemap: true,
  logLevel: 'info',
  // 文字列の ASCII でない文字（7 つの言語の文 — 日本語・韓国語・中国語は 1 字が \uXXXX の 6 バイト）を UTF-8 のまま出す（Node は .js を UTF-8 で
  // 読むので中身は同じ。2026-12-14 spec 20261214-0000-gdrive-sync で、Google のログインのライブラリと Drive の文が入って TC-SDK-32 の 3.75MB を
  // 超えた（ASCII のままで 3,979,558 バイト）ため。UTF-8 で 3,845,158 バイト — 上限は変えていない）
  charset: 'utf8',
  define: {
    __FRACTAL_GOOGLE_CLIENT_ID__: JSON.stringify(google.id),
    __FRACTAL_GOOGLE_CLIENT_SECRET__: JSON.stringify(google.secret),
  },
  plugins: [gaxiosShims],
};

function reportSize() {
  try {
    const stat = fs.statSync(buildOptions.outfile);
    const mb = (stat.size / 1024 / 1024).toFixed(2);
    console.log(`[esbuild] out/extension.js: ${mb} MB (${stat.size} bytes)`);
  } catch (e) {
    console.warn('[esbuild] size report failed:', e && e.message);
  }
}

async function main() {
  if (watch) {
    const ctx = await esbuild.context(buildOptions);
    await ctx.watch();
    console.log('[esbuild] watching for changes...');
    // context().watch() は解決後もプロセスを生かし続ける（tsc -watch 相当）。
  } else {
    await esbuild.build(buildOptions);
    reportSize();
  }
}

// require されたとき（unit がバンドルの中身を metafile で確かめる — GDS-AC-5）は作らずに設定だけを出す
module.exports = { buildOptions };

if (require.main === module) {
  main().catch((err) => {
    console.error('[esbuild] build failed:', err);
    process.exit(1);
  });
}
