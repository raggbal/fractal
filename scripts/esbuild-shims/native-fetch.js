// esbuild.js が gaxios（google-auth-library の HTTP）の import('node-fetch') をこれに置き換える（spec 20261214-0000-gdrive-sync D3）。
// gdrive-oauth.ts は gaxios に Node の fetch（fetchImplementation）を渡すので node-fetch は使われない — 使われても Node の fetch を返す
// （node-fetch と polyfill をバンドルに入れない — TC-SDK-32）
module.exports = function fetch(input, init) {
    return globalThis.fetch(input, init);
};
