/**
 * external-md-watcher — standalone md（AnyMarkdownEditorProvider）の外部変更検知 seam。
 *
 * FR-LV-01 (sprint 20260806-165116): 素の FSW onDidChange 単独購読では
 * Claude Code 等の atomic rename 保存（temp 書き → rename・新 inode）を取りこぼす
 * （rename は FSW では onDidCreate で上がる / workspace 外では FSW 自体が fire しない）。
 * createHybridFileWatcher（FSW onDidChange + onDidCreate + fs.watchFile 1s polling）へ
 * 差し替え、onDidCreate も同一ハンドラで購読する。
 *
 * resolveCustomTextEditor の巨大クロージャから切り出した export seam（依存注入）。
 * unit は fake vscode/fs を注入して behavioral に駆動する（先例: test/unit/hybrid-watcher.spec.ts）。
 *
 * ⚠️ 先頭に isApplyingEdit 系の early-return ガードを置かないこと（設計 §1 で明示禁止）。
 * fs.watchFile はエッジトリガ（再配送なし）のため、ここでイベントを捨てると次の
 * disk 変化まで永久に反映されない。自己保存由来の発火は onExternalChange 側の
 * 差分チェック（newContent !== currentContent）が no-op に吸収する。
 */
import { createHybridFileWatcher } from './drawioWatcher';
import { recordSelfWrite, isRecentSelfWrite } from './self-write-registry';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const externalMerge = require('./external-merge');

export interface ExternalMdWatcherHandle {
    dispose(): void;
}

/**
 * FR-LV-06 (sprint 20260825-055613 / ADRL-0098): standalone md の外部変更照合ボディ。
 * editorProvider.resolveCustomTextEditor の onFsEvent inline クロージャから 1:1 抽出した seam
 * （designer_failures 2026-08-07: counterfactual TC には seam が前提）。
 * 挙動差分は自己書き込み台帳の照合/記録の追加のみ:
 * - disk 内容が台帳にあれば no-op（自己保存の残響 — doc 比較より先に判定。編集中は doc が
 *   disk より先行するため、差分チェックだけだと自己保存を外部編集と誤認して巻き戻す）
 * - 適用に成功した外部内容は記録（直後に自分が save する = 残響イベントも自己書き込み扱い）
 *
 * spec 20261217-1248-desktop-standalone-files D8（L-20261027-stale-model-overwrites-external — ノートの md と同じ 3-way）:
 * - getDiskBase があるとき、文書がそれ（disk にあった中身 — 読んだ / 保存した / 取り込んだ）から進んでいる = 画面の保存していない
 *   編集がある: 外の中身で置き換えずに、正典 external-merge.js の mergeText（行単位の 3-way — 衝突は画面の行のあとに外の行を並べて
 *   両方残す）で「基準 → 外」の変更だけを文書に重ねる。無いときは今までどおり外の中身で置き換える
 * - flushPendingEdit: 画面から来て待たせている編集（100 ms の debounce）を先に文書へ（混ぜる前の文書に入れる — 後から古い画面の
 *   中身で上書きしない）
 * - postUpdate の 2 つ目は基準（externalBase = 混ぜる前の文書 = 画面が最後に送った中身）。画面はまだ送っていない編集とそれで 3-way で
 *   取り込む（editor.js の update — Notes の md と同じ受け口）
 */
export async function reconcileStandaloneMd(deps: {
    filePath: string;
    vscodeNs: any;
    document: any;
    setIsApplying: (b: boolean) => void;
    /** convertImagePaths 等、webview へ渡す前の変換 */
    convertContent: (raw: string) => string;
    /** webview への update push（postMessage）。externalBase = 何に対する変更か（変換前の中身） */
    postUpdate: (content: string, externalBase?: string) => void;
    onApplied?: (content: string) => void;
    /** D8: disk にあった中身（基準）。無ければ 3-way にしない（今までどおり置き換える） */
    getDiskBase?: () => string | undefined;
    setDiskBase?: (text: string) => void;
    /** D8: 画面から来て待たせている編集を先に文書へ当てる */
    flushPendingEdit?: () => Promise<void>;
}): Promise<void> {
    const { vscodeNs, document } = deps;
    try {
        if (deps.flushPendingEdit) { await deps.flushPendingEdit(); }
        const fileContent = await vscodeNs.workspace.fs.readFile(document.uri);
        const newContent = new TextDecoder().decode(fileContent);
        if (isRecentSelfWrite(deps.filePath, newContent)) {
            if (deps.setDiskBase) { deps.setDiskBase(newContent); }
            return;
        }
        const currentContent = document.getText();
        const base = deps.getDiskBase ? deps.getDiskBase() : undefined;
        // D8: the file is what this editor last knew on disk — nothing came from outside (a save asks with no FS event: the
        // edits not saved yet must stay)
        if (base !== undefined && lf(newContent) === lf(base)) { return; }

        if (newContent !== currentContent) {
            let next = newContent;
            if (base !== undefined && lf(currentContent) !== lf(base) && lf(newContent) !== lf(base)) {
                const m = externalMerge.mergeText(lf(base), lf(currentContent), lf(newContent)) as { text: string; conflicts: number };
                next = withEolOf(m.text, currentContent);
                console.log(`[Any MD] ${deps.filePath} changed outside with unsaved edits open — merged (3-way, conflicts=${m.conflicts})`);
            }
            // Sync VS Code document with file content (triggers onDidChangeTextDocument)
            deps.setIsApplying(true);
            const fullRange = new vscodeNs.Range(
                document.positionAt(0),
                document.positionAt(currentContent.length)
            );
            const edit = new vscodeNs.WorkspaceEdit();
            edit.replace(document.uri, fullRange, next);
            await vscodeNs.workspace.applyEdit(edit);
            // applyEdit 成功「後」に記録（throw 時に未適用内容が台帳に残ると外部編集が反映されない）
            recordSelfWrite(deps.filePath, next);
            deps.setIsApplying(false);

            // Save immediately to clear dirty state — file on disk is already up to date (merged: the merge goes to disk)
            await document.save();
            if (deps.setDiskBase) { deps.setDiskBase(document.getText()); }

            // Notify webview directly (since isApplyingOwnEdit suppressed onDidChangeTextDocument)
            deps.postUpdate(deps.convertContent(next), currentContent);
            if (deps.onApplied) { deps.onApplied(next); }
        } else if (deps.setDiskBase) {
            deps.setDiskBase(newContent);
        }
    } catch (error) {
        deps.setIsApplying(false);
        console.error('[Any MD] Error reading file after external change:', error);
    }
}

const lf = (s: string) => String(s).replace(/\r\n/g, '\n');

/** mergeText は LF で返す: 文書が CRLF ならそれに戻す */
function withEolOf(text: string, like: string): string {
    return like.includes('\r\n') ? text.replace(/\r?\n/g, '\r\n') : text;
}

/**
 * D8: 外の変更を画面へ知らせたあと、それを見る前の画面から届いた編集（基準 = 知らせる前の文書 outstandingBase）を、今の文書に
 * 3-way で重ねる。画面がもう外の変更を持っている（重ねても同じ）なら caughtUp。衝突するなら画面の中身のまま（画面は知らせを
 * 取り込むときに自分で混ぜる — editor.js の update）
 */
export function mergeLateEdit(outstandingBase: string, pageContent: string, documentText: string): { content: string; caughtUp: boolean } {
    const m = externalMerge.mergeText(lf(outstandingBase), lf(pageContent), lf(documentText)) as { text: string; conflicts: number };
    if (lf(m.text) === lf(pageContent)) { return { content: pageContent, caughtUp: true }; }
    if (m.conflicts > 0) { return { content: pageContent, caughtUp: true }; }
    return { content: withEolOf(m.text, pageContent), caughtUp: false };
}

/**
 * filePath の外部変更を検知し、debounce 後に onFsEvent を呼ぶ watcher を張る。
 * onDidChange（in-place 書き込み・kiro 等）と onDidCreate（atomic rename・Claude Code 等）の
 * 両方を同一ハンドラで購読する。二重発火（FSW + polling が同一変更を両方検知）は
 * 呼び出し側の差分チェックで no-op になる。
 */
export function setupExternalMdWatcher(deps: {
    filePath: string;
    vscodeNs: any;
    fsNs: any;
    /** FS イベント検知時に debounce(100ms) 後に呼ばれる。disk 読み・差分チェック・反映は呼び出し側の責務 */
    onFsEvent: () => void;
    debounceMs?: number;
}): ExternalMdWatcherHandle {
    const debounceMs = deps.debounceMs ?? 100;
    const hybrid = createHybridFileWatcher(deps.filePath, deps.vscodeNs, deps.fsNs);
    let timer: ReturnType<typeof setTimeout> | null = null;
    const fire = () => {
        if (timer) { clearTimeout(timer); }
        timer = setTimeout(() => {
            timer = null;
            deps.onFsEvent();
        }, debounceMs);
    };
    const changeSub = hybrid.onDidChange(fire);
    // onDidCreate は DrawioFileWatcher interface 上 optional（実装 createDrawioFileWatcher は常に提供）
    const createSub = hybrid.onDidCreate ? hybrid.onDidCreate(fire) : { dispose: () => { /* noop */ } };
    return {
        dispose() {
            if (timer) { clearTimeout(timer); timer = null; }
            try { changeSub.dispose(); } catch { /* ignore */ }
            try { createSub.dispose(); } catch { /* ignore */ }
            try { hybrid.dispose(); } catch { /* ignore */ }
        },
    };
}
