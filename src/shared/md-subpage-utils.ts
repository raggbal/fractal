// md-subpage-utils — 外部 .md D&D の subpage 登録（FR-B07 / sprint 20260804-145603）の共有純関数。
//
// editorProvider（standalone md）と notesEditorProvider（Notes md）の両 host が
// 同一実装を import する（同名 local shadow を作らない）。
import * as fs from 'fs';
import * as path from 'path';
import { extractFirstH1 } from './md-h1-utils';
import {
    generateUniqueFileNamePreserving, transferMdWithAssets, makeTransferCoords, adjacentCoords, mdCoords, mdOutsideOutcome,
} from './paste-asset-handler';
import type { MdPasteAssetReport } from './paste-asset-handler';
import type { HtmlTransferResult } from './html-asset-transfer';

/**
 * subpage リンクの表示タイトルを解決する。
 * 先頭 H1 → 無ければファイル名 stem。
 *
 * markdown-link-parser.js の subpage 分岐はラベル終端を最初の `]` で切る
 * （ラベルに `]` 単体を含められない）ため、`[` `]` は全て除去する。
 */
export function resolveSubpageTitle(content: string, fileName: string): string {
    const h1 = extractFirstH1(content || '');
    const stem = String(fileName || '').replace(/\.md$/i, '').replace(/^.*[\\/]/, '');
    const raw = (h1 && h1.trim()) ? h1.trim() : (stem || 'untitled');
    const safe = raw.replace(/[\[\]]/g, '').trim();
    return safe || 'untitled';
}

/**
 * D&D された md を「対象 md と同じフォルダ」に一意名で保存し、subpage リンク情報を返す。
 *
 * 置き場を dirname(対象 md) にするのは本体のリンク解決（相対 .md href は
 * dirname(currentMd) 基準）と一致させるため（designer_failures 2026-07-26:
 * note ルート固定にすると legacy 配置 md からリンク切れ）。Notes は md ルート直下
 * flat・standalone は編集中 md の隣 = どちらも「同じフォルダ」で仕様どおり。
 *
 * @returns relPath = 対象 md からの相対パス（= ファイル名）・title = H1 or stem（[] 除去済み）
 */
export function saveDroppedMdAsSubpage(
    targetMdPath: string,
    content: string,
    fileName: string
): { relPath: string; title: string; fileName: string } {
    const dir = path.dirname(targetMdPath);
    fs.mkdirSync(dir, { recursive: true });
    const unique = generateUniqueFileNamePreserving(dir, path.basename(String(fileName || 'untitled.md')));
    const destPath = path.join(dir, unique);
    fs.writeFileSync(destPath, content, 'utf8');
    return {
        relPath: unique,
        title: resolveSubpageTitle(content, unique),
        fileName: unique,
    };
}

/**
 * spec 20261119-1746 D3（paths.md M2）: 場所の分かる md の D&D（エクスプローラーから）。
 * 置き場・名前（uniquify）・返り値は saveDroppedMdAsSubpage と同じで、md の画像・📎・subpage も運ぶ
 * （正典 transferMdWithAssets。source 座標 = 落とした md のフォルダとその images/ files/ = containment もそこまで、
 * dest 座標 = 対象 md の隣 + opts の dir か resolveImagesDirForMd / resolveFilesDirForMd）。
 * opts.htmlResults: md の 📎 の HTML を参照先ごと運んだ結果の受け皿（呼ぶ側が notifyHtmlAssetResults で 1 回知らせる）。
 * md 自身が外を指して運ばなかった画像・📎 も md の名前で 1 件積む（D2 の件数。📎 の HTML が出した分は引く）。
 * fs の失敗（元が無い・書けない）は throw（saveDroppedMdAsSubpage と同じ契約）。
 */
export function saveDroppedMdAsSubpageFromPath(
    targetMdAbs: string,
    srcMdAbs: string,
    opts?: { imageDir?: string; fileDir?: string; htmlResults?: Array<{ name: string; result: HtmlTransferResult }> }
): { relPath: string; title: string; fileName: string } {
    const dest = mdCoords(targetMdAbs);
    const coords = makeTransferCoords(adjacentCoords(path.dirname(srcMdAbs)), {
        mdDir: dest.mdDir,
        imageDir: opts?.imageDir ?? dest.imageDir,
        fileDir: opts?.fileDir ?? dest.fileDir,
    });
    const sink = opts?.htmlResults;
    const from = sink ? sink.length : 0;
    const report: MdPasteAssetReport | undefined = sink ? { copied: [], copyFailed: [], skipped: [] } : undefined;
    const r = transferMdWithAssets(srcMdAbs, coords, path.basename(srcMdAbs), { htmlResults: sink, report });
    if (sink && report) {
        // spec 20261119-1746 D2 / D3: 外を指して運ばなかった md の参照の件数（この md の 📎 の HTML の分は引く）
        const md = mdOutsideOutcome(path.basename(srcMdAbs), report, sink.slice(from));
        if (md) { sink.push(md); }
    }
    return {
        relPath: r.newName,
        title: resolveSubpageTitle(fs.readFileSync(r.destMdPath, 'utf8'), r.newName),
        fileName: r.newName,
    };
}

/** dataUrl（base64）を utf8 文字列にデコードする（D&D の FileReader 経路用） */
export function dataUrlToUtf8(dataUrl: string): string {
    const base64 = String(dataUrl || '').replace(/^data:[^;]*;base64,/, '');
    return Buffer.from(base64, 'base64').toString('utf8');
}
