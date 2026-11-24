/**
 * folder-export-host — Export folder の VS Code 依存グルー（出力先 dialog / 確認 modal / 完了通知）。
 * Sprint 20260827-172802 第 2 ラウンド（FR-EXF-01/05・design §C5）。
 *
 * Import 側 `folder-import-host.ts` の対称。2 面（outlinerProvider の standalone `.out` /
 * notesEditorProvider の Notes mode）がこの 1 実装を共有し、面側は**パス 4 本の解決**だけを持つ。
 *
 * spec 20261119-1746-html-asset-import（E2 / L2）: 書き出した HTML の参照先を運べなかった分（外・失敗・上限）は
 * 操作ぶんまとめてここで 1 回だけ知らせる（outcome.html → notifyHtmlAssetResults）。
 */
import * as vscode from 'vscode';
import { t } from '../i18n/messages';
import { runFolderExport, ExportNode, FolderExportDeps, FolderExportOutcome } from './folder-export';
import { notifyHtmlAssetResults } from './html-asset-notify';

export interface FolderExportTarget {
    /** 出力する node 木（webview の buildExportTree が組んだ DOM-ExportPayload） */
    tree: ExportNode[];
    /** .out と同階層（node.filePath / node.images の相対基準） */
    srcOutDir: string;
    /** md 添付の実体 dir（pages/ 相当・flat note は getter が解決済み） */
    srcPagesDir: string;
    /** 添付ファイルの実体 dir（files/） */
    srcFileDir: string;
    /** node 直付き画像の実体 dir（images/） */
    srcImageDir: string;
    /**
     * 出力先の妥当性判定（Notes 面のみ渡す）。`fileManager.guardFolderSelection(dest)` の戻りをそのまま渡す。
     * standalone `.out` 面には同機構が無いため undefined（= ガードしない。面差は受容事項）。
     */
    guard?: (destPath: string) => { ok: boolean; reason?: string };
    /** FR-SND-03: 宛先を確定済みにする（dialog を出さない）。folder link root を渡す */
    pickDestinationOverride?: string;
    /** md の選択範囲から書き出すとき: pageId を md の実パスに読み替える adapter（md-selection-export） */
    exportMd?: FolderExportDeps['exportMd'];
}

/**
 * guardFolderSelection の reason 別の扱い（design §C5）。
 * `invalid` / `self` / `ancestor` / `descendant` は拒否するが、**`duplicate` は拒否しない**
 * （duplicate は「その dir が folder link として既に登録済み」という export 先とは無関係な理由）。
 */
export function isExportDestinationRejected(guardResult?: { ok: boolean; reason?: string }): boolean {
    if (!guardResult || guardResult.ok) { return false; }
    return guardResult.reason !== 'duplicate';
}

/**
 * 出力先選択 → 200 超確認 → 出力 → 件数通知。
 * キャンセルは core を呼ばない（fs 書き込み 0 = 副作用ゼロ）。
 */
/**
 * FR-SND-03 (§6-2): 「linkedfd に送る」— Export folder の**宛先を folder link root に固定**した版。
 *
 * 🔴 レイアウト / 名前 / 資産コピー / uniquify / 上限 modal は **Export folder と完全に同一**
 * （`runFolderExport` をそのまま呼ぶ）。差分は `pickDestination` が dialog を出さずに
 * folder link の root を返すことだけ = FR-EXF-02/03/04 の既存裁定をそのまま継承する。
 * HTML の参照先の通知（spec 20261119-1746 L2）も runFolderExportWithDialog が 1 回出す（ここでは出さない = 二重にしない）。
 */
export async function runSendNodesToFolderLink(
    target: FolderExportTarget & { destRoot: string }
): Promise<FolderExportOutcome> {
    return runFolderExportWithDialog(Object.assign({}, target, {
        // dialog を出さない（宛先はサブメニューで確定している）。guard は Export folder と同じものを通す
        pickDestinationOverride: target.destRoot,
    }));
}

export async function runFolderExportWithDialog(target: FolderExportTarget): Promise<FolderExportOutcome> {
    const outcome = await runFolderExport(target.tree, {
        srcOutDir: target.srcOutDir,
        srcPagesDir: target.srcPagesDir,
        srcFileDir: target.srcFileDir,
        srcImageDir: target.srcImageDir,
        exportMd: target.exportMd,
        pickDestination: async () => {
            // FR-SND-03: 宛先が確定済み（folder link root）なら dialog を出さず guard だけ通す
            if (target.pickDestinationOverride) {
                const dest0 = target.pickDestinationOverride;
                if (target.guard) {
                    const g0 = target.guard(dest0);
                    if (isExportDestinationRejected(g0)) {
                        vscode.window.showErrorMessage(t('exportFolderInvalidDest') || 'Cannot export into the note folder.');
                        return undefined;
                    }
                }
                return dest0;
            }
            const picked = await vscode.window.showOpenDialog({
                canSelectFolders: true,
                canSelectFiles: false,
                canSelectMany: false,
                openLabel: 'Export here',
                title: 'Export folder',
            });
            const dest = picked && picked.length > 0 ? picked[0].fsPath : undefined;
            if (!dest) { return undefined; }
            // Notes 面のみ: note フォルダ自身/祖先/子孫への出力を拒否（duplicate は通す）
            if (target.guard) {
                const g = target.guard(dest);
                if (isExportDestinationRejected(g)) {
                    vscode.window.showErrorMessage(t('exportFolderInvalidDest') || 'Cannot export into the note folder.');
                    return undefined;
                }
            }
            return dest;
        },
        confirmLarge: async (totalCount: number) => {
            const proceed = t('exportFolderConfirmProceed');
            const answer = await vscode.window.showWarningMessage(
                t('exportFolderConfirm').replace('{count}', String(totalCount)),
                { modal: true },
                proceed
            );
            return answer === proceed;
        },
        notifyDone: (folders: number, files: number, skipped: number) => {
            const msg = t('exportFolderDone')
                .replace('{folders}', String(folders))
                .replace('{files}', String(files))
                .replace('{skipped}', String(skipped));
            vscode.window.showInformationMessage(msg);
        },
        // FR-CBD-06 / DOM-ExportLimitParity: >FOLDER_EXPORT_MAX_FILES は 0 件処理で中断し理由を通知する。
        // 🔴 ここを配線しないと「呼び出し元ゼロのゲート」（generator_failures 2026-09-02）になり、
        //    2001 件が **無言で 0 件処理**されてユーザーには何も起きなかったように見える。
        //    文言は import 側と同じ既存キーを使う（新 i18n key を作らない = 7 locale の追随を増やさない）。
        notifyLimitExceeded: () => {
            vscode.window.showWarningMessage(t('importFolderTooMany'));
        },
    });
    // spec 20261119-1746 D2 / D7（E2・L2）: file node と md の 📎 の HTML の結果は操作ぶんまとめて 1 回
    //（linkedfd に送る runSendNodesToFolderLink もここを通る。キャンセル・上限超過では html が無い = 何も出ない）
    notifyHtmlAssetResults(outcome.html || []);
    return outcome;
}
