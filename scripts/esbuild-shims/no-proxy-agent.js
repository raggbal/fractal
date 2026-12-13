// esbuild.js が gaxios の import('https-proxy-agent') をこれに置き換える（spec 20261214-0000-gdrive-sync D3）。gaxios は proxy の環境変数が
// あるときに agent を作って fetch に渡すが、gdrive-oauth.ts が渡す Node の fetch は agent を使わない（VS Code は proxy を fetch に効かせる）ので、
// 中身の無いものでよい（https-proxy-agent・agent-base・debug をバンドルに入れない — TC-SDK-32）
class HttpsProxyAgent {
    constructor() {
        /* Node の fetch は agent を見ない */
    }
}
module.exports = { HttpsProxyAgent };
