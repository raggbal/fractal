// md-link-actions-host — md エディタのリンク右クリック（Reveal in Finder）と、選択範囲の
// Export bundle / Export folder の VS Code 依存部分。3 provider（notes / standalone md / outliner sidepanel）が共通で使う。
// リンクの解決（clamp root）は各 provider が Copy Path と同じものを resolvers で渡す。
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { t } from '../i18n/messages';
import { runExportBundle } from './export-bundle-host';
import { runFolderExportWithDialog } from './folder-export-host';
import { ExportOptions } from './md-export-core';
import {
    MdLinkResolvers, buildMdSelectionExportTree, makeMdSelectionExportMd, selectionBundleRootPath,
} from './md-selection-export';
import { isViewerTarget, VIEWER_SIZE_LIMIT, viewerViewType } from './viewer-target';

/**
 * standalone md の 📎 リンク（md 以外のローカルファイル）を開く。
 * FR-FV-01 マトリクス行5: viewer 対象は standalone 面（新タブで kind 別 viewType）。50MB 超・例外は openExternal 縮退（ARCH-5 / FR-FV-07）。
 * sprint 20261009-130815 / TC-DIO-41b: resolveCustomTextEditor のクロージャから切り出した seam（unit から呼べるように）。
 * 2026-12-13: editorProvider から移した（outliner のサイドパネルの md の新しいタブも同じ開き方 — openMdLinkInVscodeTab。editorProvider は re-export）
 */
export function openLocalLinkTarget(resolvedUri: vscode.Uri): void {
    let viewerOpened = false;
    try {
        const kind = isViewerTarget(path.basename(resolvedUri.fsPath));
        if (kind && fs.existsSync(resolvedUri.fsPath)
            && fs.statSync(resolvedUri.fsPath).size <= VIEWER_SIZE_LIMIT) {
            // ADRL-0093: kind → viewType は viewer-target.ts の表が唯一の定義（インライン複製しない）
            vscode.commands.executeCommand('vscode.openWith', resolvedUri, viewerViewType(kind));
            viewerOpened = true;
        }
    } catch { viewerOpened = false; }
    if (!viewerOpened) {
        // Non-MD local file - open with OS default application
        vscode.env.openExternal(resolvedUri);
    }
}

/**
 * md のリンクを VS Code のタブで開く（VS Code 単体の面の正典 — md エディタのリンクのクリック・新しいタブ / md エディタと outliner の
 * サイドパネルの md の新しいタブ）。相対の href はリンクを書いた md（fromMdUri）から解く。
 * fractal:// = In-App リンク・http(s) = 外のブラウザ・#… = scrollToAnchor（その md の中）・md = Fractal の md エディタ・
 * .canvas = canvas のエディタ（spec 20261208-1235 D7 / D10 — OS の既定のアプリへ渡さない）・ほか = openLocalLinkTarget（ビューアのタブ / OS）
 */
export function openMdLinkInVscodeTab(href: string, fromMdUri: vscode.Uri, scrollToAnchor: (anchor: string) => void): void {
    if (!href) { return; }
    if (href.startsWith('fractal://')) {
        vscode.commands.executeCommand('fractal.navigateInAppLink', href);
    } else if (href.startsWith('http')) {
        vscode.env.openExternal(vscode.Uri.parse(href));
    } else if (href.startsWith('#')) {
        scrollToAnchor(href.substring(1));
    } else {
        const resolvedUri = path.isAbsolute(href)
            ? vscode.Uri.file(href)
            : vscode.Uri.joinPath(fromMdUri, '..', href);
        const resolvedPath = resolvedUri.fsPath.toLowerCase();
        if (resolvedPath.endsWith('.md') || resolvedPath.endsWith('.markdown')) {
            vscode.commands.executeCommand('vscode.openWith', resolvedUri, 'fractal.editor');
        } else if (resolvedPath.endsWith('.canvas')) {
            vscode.commands.executeCommand('vscode.openWith', resolvedUri, 'fractal.canvas');
        } else {
            openLocalLinkTarget(resolvedUri);
        }
    }
}

/** md / subpage / file / キャンバスのリンクのリンク先を OS のファイラで選択表示する。解決できない・実体が無いときは警告 */
export async function revealMdLinkTarget(href: string, kind: string, r: MdLinkResolvers): Promise<void> {
    // spec 20261208-1235（レビュー F7）: md の中のキャンバス（kind 'canvas'）も（md の note の直下 — resolveCanvas）
    const abs = kind === 'file' ? r.resolveFile(href)
        : kind === 'md' ? r.resolveMd(href)
            : kind === 'canvas' ? (r.resolveCanvas ? r.resolveCanvas(href) : null) : null;
    if (!abs || !fs.existsSync(abs)) {
        vscode.window.showWarningMessage(t('fileNotFoundOrUnsafe'));
        return;
    }
    await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(abs));
}

/** 選択範囲を 1 本の md にした Export bundle（フォルダ選択 → md-export-core） */
export async function runExportMdSelectionBundle(mdFilePath: string, markdown: string, options: ExportOptions): Promise<void> {
    if (!mdFilePath || !markdown) return;
    await runExportBundle(selectionBundleRootPath(mdFilePath), options, markdown);
}

/** 選択範囲のリンク先を、箇条書きの入れ子どおりのフォルダ木に書き出す（Export folder と同じ出力・確認・通知） */
export async function runExportMdSelectionFolder(
    markdown: string,
    r: MdLinkResolvers,
    guard?: (destPath: string) => { ok: boolean; reason?: string },
): Promise<void> {
    const plan = buildMdSelectionExportTree(markdown, r);
    if (plan.linkCount === 0) {
        vscode.window.showWarningMessage(t('fileNotFoundOrUnsafe'));
        return;
    }
    await runFolderExportWithDialog({
        tree: plan.tree,
        // md は exportMd adapter が実パスから、file は絶対パスで複製するので src dir は使わない
        srcOutDir: '', srcPagesDir: '', srcFileDir: '', srcImageDir: '',
        guard,
        exportMd: makeMdSelectionExportMd(plan.mdByKey),
    });
}
