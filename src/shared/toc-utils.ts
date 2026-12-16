/**
 * TOC (Table of Contents) Extraction Utilities
 *
 * Pure functions for extracting headings from Markdown text.
 * Separated from SidePanelManager to enable unit testing without vscode dependency.
 */
import { codeFenceLineFlags, headingTextOf } from './md-h1-utils';

export interface TocItem {
    level: number;
    text: string;
    anchor: string;
}

/**
 * Markdown テキストから目次を抽出する (pure function)。
 * H1-H6 を対象にアンカーIDを生成。
 * FR-MLG-01 (sprint 20260818-183407): 文字クラスを Unicode property ベースに拡張
 * （ハングル・アクセント Latin・半角カナ・全角英数を保持）。旧クラス
 * [^\w\s　-鿿\u{20000}-\u{2fa1f}\-] の保持域は新クラスの部分集合 = 既存アンカー byte 互換。
 * ミラー: outliner.js / editor.js の TOC 生成 + editor.js scrollToAnchor slug（4 サイト対称 — 片側更新禁止）。
 * text・anchor は見出しの文字（太字・リンク・コード・文字色・画像の印を外す — 正典 headingTextOf。
 * scrollToAnchor の slug = 画面の見出しの textContent と同じ文字から作る）。
 */
export function extractToc(markdown: string): TocItem[] {
    const lines = markdown.split('\n');
    const toc: TocItem[] = [];
    // 囲みのコードの行は正典 codeFenceLineFlags（md エディタの描き方と同じ — 段落の頭の ``` a`b``c ``` は囲みではない）
    const fenced = codeFenceLineFlags(lines);
    for (let i = 0; i < lines.length; i++) {
        if (fenced[i]) { continue; }
        const line = lines[i];
        const match = line.match(/^(#{1,6})\s+(.+)$/);
        if (match) {
            const text = headingTextOf(match[2]);
            const anchor = text.toLowerCase()
                .replace(/[^\p{L}\p{N}_\s\-]/gu, '')
                .replace(/\s+/g, '-');
            toc.push({ level: match[1].length, text, anchor });
        }
    }
    return toc;
}
