/**
 * Chrome のウェブクリッパー（chrome-extension/）が使う Fractal 本体の正典を、そのまま写す（2026-12-17）。
 *
 *   src/webview/html-md-converter.js  → chrome-extension/lib/html-md-converter.js（HTML → md。貼り付けと同じ変換）
 *   src/shared/markdown-link-parser.js → chrome-extension/lib/markdown-link-parser.js（md の読み取りの決まり — 囲みのコードの行など）
 *
 * 拡張機能は import できない（読み込んだ lib のファイルをそのまま使う）ので、本体のファイルを正典にして写す。手で直した写しには
 * 本体の直しが届かなかった（リンクの中の書式・<del> の ~ が拡張に残っていた）。写しは直接直さない — 本体を直して
 * `npm run compile`（この script も回る）か `node scripts/copy-clipper-libs.js`。写しが本体と違えば
 * test/specs/md-inline-roundtrip.spec.ts の TC-MIR-24 が落ちる。拡張の中身が変わったら chrome-extension/manifest.json の版を上げる。
 *
 * 使用方法: node scripts/copy-clipper-libs.js
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

/** [本体の正典, 拡張の写し]（リポジトリの根からの相対パス） */
const CLIPPER_COPIES = [
    ['src/webview/html-md-converter.js', 'chrome-extension/lib/html-md-converter.js'],
    ['src/shared/markdown-link-parser.js', 'chrome-extension/lib/markdown-link-parser.js'],
];

function copyClipperLibs() {
    let changed = 0;
    for (const [from, to] of CLIPPER_COPIES) {
        const src = fs.readFileSync(path.join(ROOT, from));
        const destPath = path.join(ROOT, to);
        let cur = null;
        try { cur = fs.readFileSync(destPath); } catch (_e) { cur = null; }
        if (cur && Buffer.compare(cur, src) === 0) { continue; }
        fs.writeFileSync(destPath, src);
        changed++;
        console.log('  ✓ ' + from + ' → ' + to);
    }
    if (!changed) { console.log('  ✓ clipper libs are up to date'); }
}

if (require.main === module) {
    copyClipperLibs();
}

module.exports = { CLIPPER_COPIES, copyClipperLibs };
