// md-h1-utils — Markdown 先頭 H1 の抽出/置換 と byte-skip ファイル書込。
//
// タイトル ↔ H1 双方向同期（FR-TH-01/02/04/05）の共有基盤。
// extractFirstH1 / setFirstH1 は pure（fs 非参照）でテスト容易。
// writeFileIfChanged は Node fs 依存だが vscode 非依存（tempDir で unit テスト可）。
//
// 見出しの「中身」と「文字」（2026-12-15）: md の見出しは書式（太字・リンク・コード・文字色・画像）ごと保存する
// （md エディタの mdProcessNode）。タイトル・見出しの名前として使う値は、その印を外した「文字」
// （= md エディタの見出しの textContent。正典 markdown-link-parser.js の headingText）にする。
//   *Inline … `# ` の後ろのインラインの md のまま（閉じ `#` だけ外す）
//   *Text   … その文字（parseAtxH1Text / parseAtxHeadingText / extractFirstH1 はこちら）
import * as fs from 'fs';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const mdInlineText: {
    headingText(inline: string): string;
    codeFenceLineFlags(lines: string[], maxIndent?: number): boolean[];
} = require('./markdown-link-parser');

/**
 * 見出しの中身（インラインの md）→ 見出しの文字（印を外し、前後の空白を落とす）。
 * md エディタの見出しの textContent.trim() と同じ（書式を保存しなかった頃の見出しの書き出しと同じ文字）。
 */
export function headingTextOf(inline: string): string {
    return mdInlineText.headingText(String(inline ?? ''));
}

/**
 * 行ごとに、囲みのコード（``` / ~~~）の行（開き・中・閉じ）なら true。md エディタが囲みのコードに描く行と同じ
 * （正典 markdown-link-parser.js codeFenceLineFlags — webview の目次・MCP の見出しも同じ）。
 * ` の列の後ろに ` がある行（段落の頭のインラインのコード ``` a`b``c ```）は開きではない。前は「``` で始まる行」で切り替えていて、
 * その行の後ろの見出し・H1 を囲みの中とみなしていた（2026-12-17）
 */
export function codeFenceLineFlags(lines: string[], maxIndent = 0): boolean[] {
    return mdInlineText.codeFenceLineFlags(lines, maxIndent);
}

/**
 * タイトル（ツリーの title・page node の文字の先頭行）が、H1 の文字 h1Text と「同じ」か。
 * H1 → タイトルの同期で、書き換えなくてよいかの判定に使う（書式の違いだけ・印を文字として打ったタイトルを書き換えない）:
 * - title === h1Text
 * - title をそのまま H1 に書くと h1Text になる（`**重要** 会議` と H1 `# 重要 会議` の文字 / `a*b*c` と `# a*b*c`）
 */
export function titleMatchesHeadingText(title: string, h1Text: string): boolean {
    const t = String(title ?? '');
    return t === h1Text || headingTextOf(t) === h1Text;
}

/**
 * ATX 見出し行の中身（インラインの md）。maxLevel = 1 なら H1 だけ。見出しでなければ null。
 * CommonMark: 閉じ `#` 列は「**1 個以上の空白の後**の `#` 列 + 末尾空白」のみ。
 * 空白を挟まない末尾 `#`（`C#`, `F#`）は見出しの一部として保持する。
 */
function atxHeadingInline(line: string, maxLevel: 1 | 6): string | null {
    // 末尾 CR を落としてからマッチ（`.` は \r にマッチしないため split('\n') 残留 \r を先に除去）。
    const bare = line.replace(/\r$/, '');
    // 行頭 0-3 スペース + `#`（H1 版は 1 個 / 見出し版は 1〜6 個）+ 1 個以上の空白
    const m = maxLevel === 1 ? bare.match(/^ {0,3}#[ \t]+(.*)$/) : bare.match(/^ {0,3}#{1,6}[ \t]+(.*)$/);
    if (!m) { return null; }
    let text = m[1];
    // 末尾の trailing whitespace を落とす
    text = text.replace(/[ \t]+$/, '');
    // 閉じ `#` 列（**前置空白必須**。空白を省いた形にすると C#/F# のタイトルが壊れる）
    const closing = text.match(/^(.*?)[ \t]+#+$/);
    if (closing) { text = closing[1]; }
    // 前後空白を整える（先頭空白は既に `#[ \t]+` で消費済みだが念のため）
    return text.replace(/[ \t]+$/, '').replace(/^[ \t]+/, '');
}

/** ATX H1 行の中身（インラインの md のまま。閉じ `#` は外す）。H1 でなければ null */
export function parseAtxH1Inline(line: string): string | null {
    return atxHeadingInline(line, 1);
}

/** ATX 見出し行（`#`〜`######`）の中身（インラインの md のまま。閉じ `#` は外す）。見出しでなければ null */
export function parseAtxHeadingInline(line: string): string | null {
    return atxHeadingInline(line, 6);
}

/**
 * ATX H1 行（`# ...`）なら見出しの文字を返す（太字・リンク・コード・文字色・画像の印は外す）。H1 でなければ null。
 *
 * CommonMark 準拠（★review it.2 HIGH）:
 * - 行頭のインデントは 0〜3 スペース、`#` が 1 個、直後に空白が必須。
 * - **末尾の閉じ `#` 列は「直前に空白がある時だけ」剥がす**（`# Title #` の ` #` は閉じ / `C#` の `#` はタイトルの一部）。
 *   → `# C#`→`C#`、`# F# and C#`→`F# and C#`、`# Title #`→`Title`、`# .gitignore #`→`.gitignore`。
 * - webview 側（outliner.js の firstH1 抽出）と同一ポリシーにするため、抽出はこの 1 関数に集約する意図。
 *
 * 注: 引数 line は EOL（`\r` / `\n`）を含まない 1 行想定だが、末尾 `\r` が残っていても
 *     trailing whitespace として扱われるため安全（呼び出し側で `\r` を別途保持する）。
 */
export function parseAtxH1Text(line: string): string | null {
    const inline = parseAtxH1Inline(line);
    return inline === null ? null : headingTextOf(inline);
}

/**
 * ATX 見出し行（`#` 〜 `######`）の文字を返す。H1 限定の `parseAtxH1Text` の一般化。
 * 見出しでなければ null。
 *
 * **なぜ H1 版と別に用意するか**: ページラベル用途では H1 が無く `##` から始まる md もあるため
 * H1〜H6 を受ける必要がある。その一方で closing hash の規則は H1 版と**完全に同一**でなければ
 * ならない（同じ md を H1 版と H1-H6 版で読んだときにタイトルが食い違うと双方向同期で値がブレる）。
 * → 規則を 2 か所に書かず、atxHeadingInline に 1 本化する。
 */
export function parseAtxHeadingText(line: string): string | null {
    const inline = parseAtxHeadingInline(line);
    return inline === null ? null : headingTextOf(inline);
}

/**
 * 本文に最初に現れる H1（`# 見出し`）の文字を返す（書式の印は外す）。
 * コードブロック（``` / ~~~ フェンス — 正典 codeFenceLineFlags）内の `#` は見出しとみなさない。
 * 見つからなければ null。
 */
export function extractFirstH1(md: string): string | null {
    const lines = md.split('\n');
    const fenced = codeFenceLineFlags(lines);
    for (let i = 0; i < lines.length; i++) {
        if (fenced[i]) { continue; }
        const text = parseAtxH1Text(lines[i]);
        if (text !== null) { return text; }
    }
    return null;
}

/**
 * 先頭 H1 を title に置換して返す。本文の他の行（## 以降の見出し等）は保持する。
 * 先頭 H1 が無ければ本文先頭に `# title\n\n` を挿入する。
 * 冪等: 先頭 H1 が既に title と同じなら、入力 md をそのまま（同一文字列で）返す。
 *   「同じ」= H1 の中身（インラインの md）が title と同じ、または H1 の文字が title と同じ
 *   （`# **重要** 会議` に title `重要 会議` → 書き換えない = 書式を消さない。ツリー・node の文字は H1 の文字）。
 *
 * - 「先頭 H1」判定: 先頭から見て最初の非空行が H1 ならそれを置換対象とする。
 *   最初の非空行が H1 でなければ「H1 は無い」とみなし先頭に挿入する
 *   （本文途中の ## H2 等を H1 と誤検出しないため）。
 * - CRLF 保持（★review it.2 MEDIUM）: 置換対象 H1 行の末尾に `\r` があれば維持し、mixed EOL にしない。
 */
export function setFirstH1(md: string, title: string): string {
    const lines = md.split('\n');
    const fenced = codeFenceLineFlags(lines);
    for (let i = 0; i < lines.length; i++) {
        if (fenced[i]) { continue; }   // 囲みのコードの中は見出しではない（正典 codeFenceLineFlags）
        const existing = parseAtxH1Inline(lines[i]);
        if (existing !== null) {
            // 冪等: 同値（中身か文字が title と同じ）なら書き換えない
            if (existing === title || headingTextOf(existing) === title) { return md; }
            const eol = lines[i].endsWith('\r') ? '\r' : ''; // CRLF 本文の \r を保持
            lines[i] = `# ${title}${eol}`;
            return lines.join('\n');
        }
        // 先頭の非空行が H1 でない → H1 は存在しないとみなし挿入（見出しは先頭にある前提）
        if (lines[i].trim() !== '') { break; }
    }
    // H1 無し → 先頭に挿入
    return `# ${title}\n\n` + md;
}

/**
 * disk 上の内容と byte 一致なら書き込まない（mtime を保護、NFR-TH-02）。
 * 書き込んだら true、skip したら false。未存在 path は書いて true。
 *
 * S3 sync が mtime に依存するため、内容不変の wasteful 書込で mtime を更新しない。
 */
export function writeFileIfChanged(absPath: string, content: string): boolean {
    try {
        const existing = fs.readFileSync(absPath, 'utf8');
        if (existing === content) { return false; } // 冪等・mtime 不変
    } catch {
        // 未存在（新規ファイル等）→ 書く
    }
    fs.writeFileSync(absPath, content, 'utf8');
    return true;
}
