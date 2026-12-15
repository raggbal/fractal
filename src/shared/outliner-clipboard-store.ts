/**
 * OutlinerClipboardStore — Cross-outliner clipboard singleton.
 *
 * 全 OutlinerProvider / NotesEditorProvider パネルから参照可能。
 * webview 側で copy/cut 時に saveOutlinerClipboard メッセージ経由で保存し、
 * paste 時に copyPageFileCross / copyImagesCross メッセージ経由でソースの絶対パスを取得する。
 */

export interface ClipboardNodeData {
    text: string;
    level: number;
    isPage: boolean;
    pageId: string | null;
    images: string[];
    filePath?: string | null;
    /** spec 20261208-1235-canvas-as-attachment D5: ノードのキャンバス（note の直下の `<canvasId>.canvas` — sourceOutDir の中） */
    canvasId?: string | null;
}

interface ClipboardData {
    plainText: string;
    isCut: boolean;
    nodes: ClipboardNodeData[];
    sourcePagesDirPath: string;
    sourceImagesDirPath: string;
    sourceFileDirPath: string;
    sourceOutDir: string;  // .out ファイルのあるディレクトリ (絶対パス) — 画像パス解決の基準
    /**
     * copy / cut の対象だった **`.out` ファイルそのもの**の絶対パス（ADRL-0121 rev1 / TASK-29）。
     *
     * `sourceOutDir` だけだと containment が**ディレクトリ単位**になり、同一フォルダ内の
     * 無関係な別 `.out` 文書まで読み出せてしまう（reviewer iteration 2 SEC-6）。
     * optional にしているのは既存呼び出し元（asset 解決系 4 本）が渡さなくても壊れないため。
     */
    sourceOutFilePath?: string;
}

export class OutlinerClipboardStore {
    private static data: ClipboardData | null = null;

    static save(data: ClipboardData): void {
        this.data = data;
        this.notifyChanged();
    }

    /**
     * spec 20261216-0102-mcp-remaining-parity（見直し 3 回目 b の 1）: 中身が変わったとき（copy / cut・cut の消費）に呼ぶ。拡張機能の activate が
     * 1 つ登録し、切り取り中のノードの参照を note の外の印（in-use-refs — ~/.fractal/in-use）に書く（MCP の fractal_cleanup・別のウィンドウの
     * Clean Unused Files が数える）
     */
    static onChange(fn: () => void): { dispose(): void } {
        this.changeListeners.add(fn);
        return { dispose: () => { this.changeListeners.delete(fn); } };
    }

    private static changeListeners = new Set<() => void>();

    private static notifyChanged(): void {
        for (const fn of Array.from(this.changeListeners)) {
            try { fn(); } catch (e) { console.error('[OutlinerClipboardStore] change listener failed:', e); }
        }
    }

    /**
     * 引数を取らず「最新のコピー内容」をそのまま返す（ADRL-0121 / TASK-29）。
     *
     * 🔴 `get(plainText)` は末尾で**無条件に `this.data` を返す**ため引数に何を渡しても動くが、
     *    その性質は型シグネチャからは保証されない実装の偶然。`resolveTrustedOutPath` /
     *    `trustedSrcOutDir`（`notes-message-handler.ts`）は「plainText ではなくファイルパス」を
     *    渡していたため、将来 `get()` の一致判定が厳格化されると**常に null** を返して
     *    G-paste と D&D 送出の両方が無条件で無反応化する潜在トラップだった（reviewer iteration 2 DESIGN-5）。
     *    provenance 検査の用途はこの `peek()` を使う。
     */
    static peek(): ClipboardData | null {
        return this.data;
    }

    /**
     * W9: outliner の cut を md へ 1 回の message で「移動」として貼ったあとに呼ぶ。
     * 以降の貼り付けは複製になる（同じ実体を 2 か所のリンクが指す = 1:1 所有の破れを作らない）。
     * outliner → outliner の cut は node ごとに複数 message を送るのでここは使わない（旧 consumeIfCut の轍）。
     */
    static markCutConsumed(): void {
        if (!this.data) { return; }
        const wasCut = this.data.isCut;
        this.data = { ...this.data, isCut: false };
        this.notifyChanged();
        // outliner の webview も自分の cut（internalClipboard.isCut / OS clipboard の cut メタ）を持っているので知らせる。
        // 知らせないと、outliner へ戻って貼ったとき同じ page / 添付を持つ node を cut のまま復元してしまう
        if (wasCut) {
            const plainText = this.data.plainText;
            for (const fn of Array.from(this.cutConsumedListeners)) {
                try { fn(plainText); } catch (e) { console.error('[OutlinerClipboardStore] cutConsumed listener failed:', e); }
            }
        }
    }

    private static cutConsumedListeners = new Set<(plainText: string) => void>();

    /**
     * W9 / W11: Store の cut が md・ツリーへの移動で消費されたときに呼ばれる。outliner を開く panel ごとに登録し、
     * webview へ `outlinerCutConsumed` を送る（panel の dispose で外す）。
     */
    static onCutConsumed(fn: (plainText: string) => void): { dispose(): void } {
        this.cutConsumedListeners.add(fn);
        return { dispose: () => { this.cutConsumedListeners.delete(fn); } };
    }

    /**
     * ⚠️ 末尾の**無条件 `return this.data;`**（下記）を削除・厳格化する場合は、
     *    `src/shared/notes-message-handler.ts` の `resolveTrustedOutPath` / `trustedSrcOutDir` が
     *    `peek()` を使っていることを確認すること（かつては `get()` にファイルパスを渡していた）。
     */
    static get(plainText: string): ClipboardData | null {
        if (!this.data) return null;
        // plainText の完全一致は OS クリップボード経由の改行正規化等で
        // 壊れやすいため、シングルトン保持の最新データをそのまま返す。
        // paste 側は先に HTML メタデータ (crossMeta) の存在を確認済みで、
        // このメソッドが呼ばれる時点で stored data は同一コピー操作のもの。
        // 念のため trim 後一致でも許容する。
        if (this.data.plainText === plainText) return this.data;
        if (this.data.plainText.trim() === (plainText || '').trim()) return this.data;
        return this.data;
    }

    /**
     * sprint 20260728-200503: 旧 consumeIfCut（cut の最初の cross message 処理後に Store を
     * null 化する one-shot 消費）は廃止。paste は node ごとに 1 message
     * （handlePageAssetsCross / copyImagesCross / handleFileAssetCross）を送るため、
     * 1 個目の処理でストアを消すと 2 個目以降の全 asset が store miss → silent no-op になり
     * 「複数 asset node の cut/copy→paste で 1 個目しか複製されない」データ整合バグを生んでいた。
     * cut の「元を消す」処理は webview 側 deleteSelectedNodes() が担っており、Store の消費は
     * 不要（次の copy/cut の save で自然に上書きされる）。
     */
}
