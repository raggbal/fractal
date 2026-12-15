import * as fs from 'fs';
import * as path from 'path';
import * as flatLayout from './flat-layout';
import * as assetMover from './notes-asset-mover';
import { isUnderNoteDir, collectMdLinkClosure, applyLinkUrlRewrites, extractAllAssetRefs, generateUniqueFileNamePreserving, copyFileEntity, normalizeMdLinkKeys } from './paste-asset-handler';
import type { MdPasteAssetReport } from './paste-asset-handler';
import { isHtmlFileName, htmlDestForNote, isRealPathUnderRoots } from './html-asset-transfer';
import type { HtmlTransferResult } from './html-asset-transfer';
import { buildUniqueDrawioName } from './drawioTemplate';
import { safeResolveUnderDir } from './path-safety';
import { HistoryEntry, HistoryPane, historyPaneOf, historyRowKey, pushHistoryEntry } from './history-store';
import { isViewerTarget, VIEWER_SIZE_LIMIT } from './viewer-target';
import { extractFirstH1, parseAtxHeadingText, setFirstH1, titleMatchesHeadingText, writeFileIfChanged } from './md-h1-utils';
import { DocExtractCache } from './doc-extract-cache';
import { DocBacklinksResolver, BacklinkRef } from './doc-backlinks';
// spec 20261201-1713-canvas AC-5（前方互換）: この版が知っている項目の種類の正典（知らない種類は消さない・出さない・開かない）
import { isKnownTreeFileExt, isMainPaneDocExt, UNREADABLE_LEDGER_PREFIX, REBUILT_LEDGER_PREFIX } from './tree-item-kinds';
import { writeFileAtomicSync } from './atomic-write';
import { folderLinkPlacementProblem } from './linkedfd-boundary';
// spec 20261208-1235-canvas-as-attachment: md・ノードのキャンバスの正典（持ち物の印・作る・運ぶ）と、持っているかの数え方（D1）
import {
    markAttachedCanvas, isMarkedAttachedCanvas, unmarkAttachedCanvas, createAttachedCanvasFileAt, extractCanvasLinks, resolveCanvasLinkFromMd,
    copyCanvasAsAttachment, relCanvasUrl, nodeCanvasIdOf, normalizeLinkUrl, setCanvasTitleAt, canvasTitleFromText,
} from './canvas-attachment';
import { listOwnedCanvasIds } from './note-references';
const mdLinkParser = require('./markdown-link-parser');
// AC-6（spec 20261027-1700-mcp-full-ops D3）: 外部変更の 3-way マージの正典（webview と共有の UMD）
const externalMerge = require('./external-merge');
// spec 20261201-1713-canvas: canvas の正典（作る・読む・書き出す・画像の src の一覧と書き換え）。host はこれだけを使う（L-20261109-new-out-node-format）
const canvasModel = require('./canvas-model');
// spec 20261215-1541-mcp-canvas-write D4: 保存の衝突（外が先に書いた）を混ぜる canvas の 3-way の正典（同期・VS Code のキャンバスのエディタ・画面と同じ関数）
const canvasMerge = require('./canvas-merge');

/** spec 20261215-1541 D4: エディタとやり取りした canvas の中身を覚える数（保存の衝突の基準を baseHash で引く — 正典 canvas-merge の createRecentTexts） */
const CANVAS_RECENT_TEXTS = 8;
/** 同じく、中身を覚えておく canvas の数（最近やり取りしたものから — 古く使った canvas の分は捨てる。基準が無ければ両方が同じ所だけを基準にする） */
const CANVAS_RECENT_FILES = 4;

/** spec 20261201-1713-canvas: canvas の中身を読む（壊れた JSON・version の無い JSON は ok:false。未知の version は readOnly） */
export function parseCanvasText(text: string): { ok: boolean; canvas: { id?: string; title?: string; items?: unknown[]; edges?: unknown[] } | null; readOnly: boolean; error?: string } {
    return canvasModel.parseCanvas(text);
}

/** spec 20261201-1713-canvas: 台帳の項目の場所（親フォルダ・兄弟の並びの位置と前後の兄弟）。外が台帳から外した canvas を元の場所へ戻すのに使う */
interface TreePlacement {
    parentId: string | null;
    index: number;
    prevId: string | null;
    nextId: string | null;
}

export interface NotesFileEntry {
    filePath: string;
    title: string;
    id: string;
    kind?: 'out' | 'md' | 'file' | 'folder' | 'canvas'; // FR-TF: 列挙元の種別（.out / .md / tree file）+ FR-FLV: folder link + canvas（spec 20261201-1713-canvas D3）
    broken?: boolean; // FR-FLV-03: folder link のリンク切れ（実体不在/非フォルダ）。folder のみ
}

/**
 * AC-6: .out の外部変更を webview に知らせる内容。
 * base = data がどの内容に対する変更か（webview が画面の未送信の編集と 3-way で合成するための基準）。
 */
export interface ExternalOutChange {
    data: Record<string, unknown>;
    content: string;
    base: string | null;
    fileChangeId: number;
}

// ── .note 構造管理 ──

export interface NoteTreeFile {
    type: 'file';
    id: string;        // ファイル名（拡張子なし）
    title: string;     // 表示タイトル（.outのtitleと同期）
    color?: string;    // v11: Tailwind palette name ('red', 'orange', ..., 'zinc') or undefined
    ext?: 'out' | 'md' | 'file' | 'folder' | 'canvas'; // v0.207.75: ファイル拡張子。省略時は 'out' (back-compat). ADR-008
                                 // 'canvas'（spec 20261201-1713-canvas D3）: <note>/<id>.canvas（.out と同じ note 直下。画像は note の images/）
                                 // 'file' (FR-TF): 任意拡張子の添付を files/ 配下に実体保持する tree file item。
                                 // 'folder' (FR-FLV): note 外ローカル実フォルダへの参照（folder link）。実体管理は非関与。
    filename?: string; // FR-TF: ext:'file' の実体名（files/ 配下・拡張子込み）。id とは別（id は uuid）。
    folderPath?: string; // FR-FLV-02 (ADRL-0071): ext:'folder' 専用のリンク先絶対パス。
                         // webview へは出さない（getStructureForWebview が strip）。他 ext には付けない。
}

export interface NoteTreeFolder {
    type: 'folder';
    id: string;        // フォルダ固有ID
    title: string;     // フォルダ名
    childIds: string[]; // 子アイテムID（順序付き）
    collapsed: boolean;
    color?: string;    // v11: Tailwind palette name or undefined
}

export type NoteTreeItem = NoteTreeFile | NoteTreeFolder;

/**
 * spec 20261119-1746-html-asset-import: 運んだ HTML 1 つぶんの結果（name = 元の名前）。
 * notifyHtmlAssetResults にそのまま渡せる形。呼ぶ側は 1 回の操作ぶん集めてから 1 回知らせる。
 */
export interface HtmlCarryResult {
    name: string;
    result: HtmlTransferResult;
}

/**
 * spec 20261207-1323 CU-01: outline.note が読めない・空・無いとき、ほかのプロセスが書いている途中（truncate → write の間）かもしれないので
 * 読み直す回数と間（ms）。書きかけの窓は短い（1 回の writeFileSync）ので、待つのは合わせて 0.16 秒まで（読めない台帳を開くときだけ）
 */
const LEDGER_REREAD_TRIES = 5;
const LEDGER_REREAD_WAIT_MS = 40;
/**
 * 同じ: outline.note が無い note で「台帳から外れたかもしれない」と数えるのは、これより前（ms）に書かれた md・添付だけ（新しい note に
 * 今作った最初の md・今入れた添付 — createMarkdownFile・registerTreeFile は実体を書いてから台帳を読む — は台帳の失くしものではない）
 */
const LEDGER_MISSING_FRESH_MS = 10_000;

/** 同期で待つ（loadStructure は同期 — 読み直しの間だけ。待てない環境では待たない） */
function sleepSync(ms: number): void {
    try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* 待たない */ }
}

/**
 * spec 20261207-1323 CU-01: 台帳を tmp + rename で書く（読む側が truncate → write の途中 = 空・途中で切れた中身を読まない。MCP の書き込みと
 * 同じ — agent-capability guard.withAtomicWrites）。tmp は同じフォルダの隠しファイル（候補・watcher の対象にならない）。台帳が symlink の
 * とき・rename できないとき（Windows で開かれている等）は、今までどおりそのまま書く。正典は atomic-write の writeFileAtomicSync
 * （outline.relations も同じ関数 — spec 20261211-1033。上の import）
 */

/** p がフォルダか（ゴミ箱へ移すときの recursive。symlink はたどらない） */
function isDirectoryPath(p: string): boolean {
    try { return fs.lstatSync(p).isDirectory(); } catch { return false; }
}

/** p が dirs（path.resolve 済み）のどれかの中か。フォルダそのものは含まない（判定は isUnderNoteDir） */
function isInsideAnyDir(p: string, dirs: string[]): boolean {
    const r = path.resolve(p);
    return dirs.some((d) => r !== d && isUnderNoteDir(r, d));
}

/** p に何かあるか（ファイル・フォルダ・リンク切れの symlink も — lstat） */
function lexists(p: string): boolean {
    try { fs.lstatSync(p); return true; } catch { return false; }
}

/** キャンバスの id（ファイル名）を比べる形（macOS・Windows は大文字小文字・NFC / NFD を区別しない — note-references と同じ畳み方） */
function foldCanvasId(id: string): string {
    return process.platform === 'darwin' || process.platform === 'win32' ? id.normalize('NFC').toLowerCase() : id;
}

/** dir の下の全部のパス（dir からの相対。symlink のフォルダはたどらない）。無ければ空 */
function listTreeRel(dir: string): Set<string> {
    const out = new Set<string>();
    const walk = (d: string, rel: string): void => {
        let ents: fs.Dirent[] = [];
        try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
        for (const e of ents) {
            const r = rel ? path.join(rel, e.name) : e.name;
            out.add(r);
            if (e.isDirectory()) { walk(path.join(d, e.name), r); }
        }
    };
    walk(dir, '');
    return out;
}

/** 移動先で重ならない名前（drawio の多重拡張子は foo-1.drawio.svg — handleFileAsset と同じ。ほかは正典 generateUniqueFileNamePreserving） */
function uniqueAssetName(dir: string, name: string): string {
    return /\.drawio\.(svg|png)$/i.test(name)
        ? buildUniqueDrawioName(name, (n) => fs.existsSync(path.join(dir, n)))
        : generateUniqueFileNamePreserving(dir, name);
}

/**
 * spec 20261119-1746 data-safety F1: Move to Other Note の移動先へのコピーの記録（失敗したときの巻き戻し用）。
 * 巻き戻しで消すのは、この移動で新しくできたパスだけ。前からあった移動先のファイル・フォルダは消さない
 * （md の資産の同じ名前のコピーで上書きしたものも消さない — 中身は戻せないが、消すよりよい）。
 */
class DstCopyJournal {
    /** この移動で作ったパス（フォルダなら中身ごとこの移動のもの） */
    private readonly made: string[] = [];
    /** 前からあったフォルダと、そのときの中身（dir からの相対）。巻き戻しでは増えた分だけ消す */
    private readonly grown: Array<{ dir: string; before: Set<string> }> = [];

    /** onMade: 作ったパスを外の journal にも知らせる（spec 20261208-1235 — キャンバスの写しを Move to Other Note の巻き戻しに入れる） */
    constructor(private readonly onMade?: (p: string) => void) {}

    /** これから dst（ファイル）を書く。まだ何もなければ巻き戻しで消すものに入れる（あれば消さない） */
    file(dst: string): void {
        if (!lexists(dst)) { this.made.push(dst); this.onMade?.(dst); }
    }
    /** これから dir の中に書く。前からあれば今の中身を覚え、無ければ dir ごと消すものに入れる */
    dir(dir: string): void {
        if (lexists(dir)) { this.grown.push({ dir, before: listTreeRel(dir) }); } else { this.made.push(dir); this.onMade?.(dir); }
    }
    /** mkdirSync（recursive）が作った一番上のフォルダ（undefined = 作っていない） */
    mkdir(made: string | undefined): void {
        if (made) { this.made.push(made); this.onMade?.(made); }
    }
    /** 外（ほかの journal）が作ったパスを、巻き戻しで消すものに入れる */
    adopt(p: string): void {
        this.made.push(p);
    }
    rollback(): void {
        for (const g of this.grown) {
            // 子から先に（長いパスほど深い）
            const added = Array.from(listTreeRel(g.dir)).filter((r) => !g.before.has(r)).sort((a, b) => b.length - a.length);
            for (const r of added) {
                try { fs.rmSync(path.join(g.dir, r), { recursive: true, force: true }); } catch { /* noop */ }
            }
        }
        for (const p of this.made.slice().reverse()) {
            try { fs.rmSync(p, { recursive: true, force: true }); } catch { /* noop */ }
        }
    }
}

/** spec 20261119-1746 data-safety F1: Move to Other Note が移動先の名前と重ならない名前で運んだ資産（元の実体 path.resolve → 移動先の実体） */
interface MovedAddedAssets {
    /** node の添付・画像（HTML 以外） */
    files: Map<string, string>;
    /** HTML（node の添付・md の 📎）と、参照先を運んだ結果 */
    html: Map<string, { dstAbs: string; result: HtmlTransferResult }>;
}

export interface NoteStructure {
    version: number;
    rootIds: string[];                    // トップレベルの順序
    items: Record<string, NoteTreeItem>;  // 全アイテムのマップ
    panelWidth?: number;                  // 左パネル幅 (px)
    sidePanelWidth?: number;              // ノート全体共通の sidepanel md 幅 (px)
    sidePanelOutlineWidth?: number;       // ノート全体共通の sidepanel TOC 幅 (px)
    s3BucketPath?: string;                // S3バケットパス (例: "my-bucket/notes-backup")
    // spec 20261214-0000-gdrive-sync D4: Google Drive の同期先（Fractal/<ノート> のフォルダの id と名前）。あれば同期先は Drive（S3 か Drive の
    // どちらか 1 つ — src/note-sync-location.ts）。null = Drive をはっきりやめた
    googleDriveFolder?: { id: string; name: string } | null;
    favorites?: string[];                 // v0.207.36: お気に入り outliner ID 配列 (NoteTreeFile.id を参照、順序維持)
    noteTitle?: string;                   // FR-NT-01: note フォルダ全体のタイトル。未設定=フォルダ名表示 (後方互換)
    history?: HistoryEntry[];             // FR-HP-02: 最近開いたファイル履歴 (最新順・最大 HISTORY_MAX 件)
    historyPanelHeight?: number;          // FR-HP-07: history パネルの高さ (px)
    historyPanelCollapsed?: boolean;      // FR-HP-06: history パネルの開閉状態
}

// ── 検索関連 ──

export interface SearchResult {
    fileId: string;
    fileTitle: string;
    fileType: 'out' | 'md' | 'file' | 'canvas';   // 'canvas'（spec 20261201-1713-canvas）: fileId = canvas の id（台帳の item id = ファイル名）
    matches: SearchMatch[];
    parentOutFileId?: string;  // pages .md の場合、親.outのfileId
    pageId?: string;           // pages .md の場合、pageId
    mdFilePath?: string;       // ルート直下.mdのフルパス
    parentNodeText?: string;   // pages .md の場合、ページが紐づくノード名
}

export interface SearchMatch {
    /** .out: 当たった node の id。canvas（spec 20261201-1713-canvas）: 当たった item / 矢印（edge）の id（タイトルの一致は無し） */
    nodeId?: string;
    field: 'text' | 'subtext' | 'content';
    lineText: string;
    matchStart: number;
    matchEnd: number;
    lineNumber?: number;  // .mdファイルの行番号 (0-based)
    loc?: string;         // FR-DS-09: 添付中身ヒットの位置（p.5 / slide 3 / シート名!B12）。docx は無し
}

export interface SearchOptions {
    caseSensitive: boolean;
    wholeWord: boolean;
    useRegex: boolean;
    /** FR-SEF-02 (sprint 20260822-203347): ext: フィルタ（正典 parse 済みの小文字拡張子）。null/未指定 = フィルタなし */
    exts?: string[] | null;
}

/**
 * Notes 共通ファイルマネージャ
 * .outファイルのCRUD、pageDir解決、デバウンス保存を管理
 * .noteファイルによるフォルダ/ツリー構造管理
 * VSCode拡張・Electron の両方で使用可能（純粋 Node.js fs + path のみ）
 */
export class NotesFileManager {
    private mainFolderPath: string;
    private currentFilePath: string | null = null;
    private isDirty = false;
    private saveTimer: ReturnType<typeof setTimeout> | null = null;
    private lastJsonString: string | null = null;
    private structure: NoteStructure | null = null;
    private fileChangeId = 0;
    /**
     * 直近の openFile() 失敗理由（.out の JSON 破損など）。成功時は null に戻る。
     * sprint 20260901-075849 TASK-77 / FR-OPF-01: openFile は失敗を null で返すだけで
     * console にしか理由を出しておらず、tree を click しても無言で何も起きなかった。
     * 呼び出し側がユーザーへ提示できるよう理由を保持する。
     */
    private lastOpenError: string | null = null;
    private isWriting = false;
    private isWritingTimer: ReturnType<typeof setTimeout> | null = null;
    private isWritingStructure = false;
    private isWritingStructureTimer: ReturnType<typeof setTimeout> | null = null;
    /**
     * AC-6: 今開いている .out の基準 = 自分が最後に disk から読んだ / disk に書いた中身。
     * disk がこれと違えば自分以外（MCP・AI CLI 等）が書いた。書く直前と watcher の照合で使う
     * （isWriting のような時間窓でイベントを捨てない — 内容で判定する）。
     */
    private outDiskBase: string | null = null;
    /** AC-6: outline.note の基準（最後に読んだ / 書いた中身）。saveStructure の read-modify-write に使う */
    private structureDiskBase: string | null = null;
    /** AC-6: 外部変更を取り込んだ（または合成して書いた）ときに webview へ知らせる口（provider が登録） */
    private externalOutListener: ((ev: ExternalOutChange) => void) | null = null;
    /** AC-6: outline.note を外部の変更と合成して書いたときに tree を描き直させる口（provider が登録） */
    private structureMergedListener: (() => void) | null = null;
    /**
     * spec 20261201-1713-canvas（外が台帳から外した canvas — AC-5 / AC-7）: invalidateStructureCache の前の構造。
     * canvas を知らない古い版の Fractal（同じ note を開いた desktop app・別のエディタ）は canvas の項目を台帳から消す。
     * 読み直した台帳に無く、実体（<note>/<id>.canvas）が残っている canvas は、ここでの場所へ戻す（末尾に足さない）
     */
    private previousStructure: NoteStructure | null = null;
    /** 同上: 実体が無い間に台帳から外れた canvas の、外れる前の場所（実体が戻ったとき・保存で台帳に戻すときに使う） */
    private canvasPlacementMemo = new Map<string, { placement: TreePlacement | null; item: NoteTreeFile }>();
    /** 同上: 外が台帳から外した canvas を戻したときの通知口（provider が登録。引数 = 戻した canvas の title） */
    private canvasRestoredListener: ((titles: string[]) => void) | null = null;
    /**
     * spec 20261211-0047-back-forward-browser-like D3: この NotesFileManager（= この画面）が pushHistory で記録した Recent の行の鍵
     * （historyRowKey）。メモリだけ（保存しない）。送るときに openedHere を付ける — 同期・ほかの画面が足した行と見分ける。
     * Recent に残っている行の分だけ持つ（上限 HISTORY_MAX）
     */
    private openedHereKeys = new Set<string>();

    private static SAVE_DEBOUNCE_MS = 1000;

    /**
     * spec 20261027-1700-mcp-full-ops D1/D6: ゴミ箱へ移す実装の差し替え口。
     * 既定（null）は従来どおり vscode.workspace.fs.delete({ useTrash: true }) を遅延 require して使う（拡張機能）。
     * vscode の無いプロセス（MCP サーバー）は OS のゴミ箱実装をここに注入する。注入が無く vscode も
     * 無いときは require が throw し、各 delete は従来どおり catch でログして何も消さない（完全削除はしない）。
     */
    static trashImpl: ((absPath: string, opts: { recursive: boolean }) => Promise<void>) | null = null;

    /** ゴミ箱へ移す（trashImpl が無ければ vscode の useTrash 削除） */
    static async moveToTrash(absPath: string, recursive: boolean): Promise<void> {
        if (NotesFileManager.trashImpl) {
            await NotesFileManager.trashImpl(absPath, { recursive });
            return;
        }
        const vscode = require('vscode');
        await vscode.workspace.fs.delete(vscode.Uri.file(absPath), { useTrash: true, recursive });
    }

    // v0.207.76: Markdown ファイル用の仮想 outliner フォルダ
    // mainFolderPath/_notes_md/ 配下に <id>.md を直接配置し、
    // images/ files/ サブディレクトリだけを補助的に持つ。"_notes_md" は予約名。
    // v0.207.82: _notes_md/pages/<id>.md → _notes_md/<id>.md にフラット化。
    //            md ファイル側から見た相対パスが ./images/xxx.png となるよう統一。
    static MD_VIRTUAL_DIR = '_notes_md';
    static MD_IMAGES_SUBDIR = 'images';
    static MD_FILES_SUBDIR = 'files';

    // FR-DS-04: 添付中身検索の抽出キャッシュ dir（globalStorageUri 配下を provider が string 注入。
    // optional — 既存の 1 引数呼び出し（unit spec / electron / dstFm）は null = 都度抽出に縮退。
    // note フォルダ内は不可（S3 sync / cleanup の走査対象になる — NFR-DS-06 / ADRL-0058）
    private docCache: DocExtractCache;
    // FR-DS-10: 逆参照（参照元 md / node）resolver — 同じ cacheDir にインデックスを永続
    private backlinks: DocBacklinksResolver;

    constructor(mainFolderPath: string, docCacheDir?: string | null) {
        this.mainFolderPath = mainFolderPath;
        this.docCache = new DocExtractCache(docCacheDir ?? null);
        this.backlinks = new DocBacklinksResolver(docCacheDir ?? null);
    }

    /**
     * FR-DS-10: file ヒット（fileId = `files/<rel>`）の逆参照（参照元 md / node）を解決する。
     * 呼び出し側（notes-message-handler）は notesSearchEnd 送出**後**に非同期で呼ぶこと
     * （検索の初期表示を遅くしない — ADRL-0061 の非同期契約）。
     */
    resolveFileBacklinks(fileIds: string[]): Map<string, BacklinkRef[]> {
        return this.backlinks.resolve(this.mainFolderPath, fileIds);
    }

    getMainFolderPath(): string { return this.mainFolderPath; }

    // ── v0.207.76: Markdown 仮想フォルダのパス解決 ──
    // notes-flat-storage (2026-07-07): md=mainFolder 直下 / images・files=共有。
    // legacy _notes_md/ は flat-layout の fallback で読む（新 wins）。
    getMdRootDirPath(): string {
        return flatLayout.resolveMdRootDir(this.mainFolderPath);
    }
    getMdImagesDirPath(): string {
        return flatLayout.resolveMdImagesDir(this.mainFolderPath);
    }
    getMdFilesDirPath(): string {
        return flatLayout.resolveMdFilesDir(this.mainFolderPath);
    }
    getMdFilePath(id: string): string {
        return flatLayout.resolveMdFilePath(this.mainFolderPath, id);
    }
    private ensureMdDirs(): void {
        try {
            fs.mkdirSync(this.getMdRootDirPath(), { recursive: true });
            fs.mkdirSync(this.getMdImagesDirPath(), { recursive: true });
            fs.mkdirSync(this.getMdFilesDirPath(), { recursive: true });
        } catch (e) {
            console.error('[NotesFileManager] ensureMdDirs error:', e);
        }
    }

    // ── FR-TF: tree file item（ext:'file'）— 任意拡張子の添付を files/ 配下に実体保持 ──

    /**
     * filename（相対名）を files/ 共有サブフォルダ配下の絶対パスに解決する（getStructure 非依存）。
     * design §1: traversal（`../..` / `..%2F`）は safeResolveUnderDir で files/ 外へ escape させず null に clamp。
     * loadStructure→syncStructureWithDisk からも呼べるよう getStructure() を参照しない。
     */
    private resolveTreeFileEntity(filename: string | undefined): string | null {
        if (!filename) { return null; }
        const filesDir = flatLayout.resolveMdFilesDir(this.mainFolderPath);
        return safeResolveUnderDir(filesDir, filename);
    }

    /**
     * FR-TF §1: tree file item（ext:'file'）の実体パスを返す。
     * @returns files/ 配下の絶対パス / null（item が file でない・filename 無し・traversal escape）
     */
    getTreeFilePath(itemId: string): string | null {
        const structure = this.getStructure();
        const item = structure.items[itemId];
        if (!item || item.type !== 'file' || item.ext !== 'file') { return null; }
        return this.resolveTreeFileEntity(item.filename);
    }

    /**
     * FR-TF §4y: tree file の実体名を markdown リンク構文で安全な名前に正規化する。
     * - `?` `#` `[` `]` + 制御文字（\x00-\x1f, \x7f）→ `_`（常に置換）
     * - `(` `)` は balanced（開閉が対応）なら保持・unbalanced なら `_` に置換
     *   （markdown-link-parser は balanced-paren aware なので、対応が取れた括弧は URL 部で壊れない）。
     * - `.` は保持する（連続ドット名 archive..tar.gz を破壊しない — §4z の趣旨。global `\.\.` replace 禁止）。
     */
    static sanitizeTreeFileName(name: string): string {
        let s = String(name || '');
        // markdown リンク構文の破壊文字（label 終端 `]` / 誤解析 `?#[`）+ 制御文字を _ に。
        // eslint-disable-next-line no-control-regex
        s = s.replace(/[?#[\]\x00-\x1f\x7f]/g, '_');
        // () の balance 判定（depth が負になる or 最終 depth≠0 なら unbalanced）
        let depth = 0;
        let balanced = true;
        for (const ch of s) {
            if (ch === '(') { depth++; }
            else if (ch === ')') { depth--; if (depth < 0) { balanced = false; break; } }
        }
        if (depth !== 0) { balanced = false; }
        if (!balanced) { s = s.replace(/[()]/g, '_'); }
        return s;
    }

    /**
     * FR-TF §0/§2: tree file item（ext:'file'）を新規登録する。
     * filename を sanitize（§4y）+ uniquify（§4z generateUniqueFileNamePreserving）して files/ に実体を書き、
     * outline.note の items に {type:'file', ext:'file', filename, title} を登録する。
     * @param bytes 実体バイト列（省略時は空ファイル。台帳登録が主目的で bytes は D&D 経路が渡す）
     * @returns 生成した item id（uuid・filename とは別）
     */
    registerTreeFile(
        filename: string,
        title: string,
        parentId: string | null,
        index: number,
        bytes?: Buffer | Uint8Array
    ): string {
        const filesDir = flatLayout.resolveMdFilesDir(this.mainFolderPath);
        try { fs.mkdirSync(filesDir, { recursive: true }); } catch { /* ignore */ }
        // §4y sanitize → §4z uniquify（generateUniqueFileNamePreserving が入口で basename + 厳密名 ./.. ガード）
        const sanitized = NotesFileManager.sanitizeTreeFileName(path.basename(String(filename || 'file')));
        const uniqueName = generateUniqueFileNamePreserving(filesDir, sanitized);
        const entityPath = path.join(filesDir, uniqueName);
        try {
            fs.writeFileSync(entityPath, bytes ?? Buffer.alloc(0));
        } catch (e) {
            console.error('[NotesFileManager] registerTreeFile write error:', e);
        }
        return this.insertTreeFileItem(uniqueName, title, parentId, index);
    }

    /**
     * registerTreeFile の path 版（spec 20261119-1746-html-asset-import — 場所の分かる口: エクスプローラーの D&D・+file・
     * フォルダの登録・linkedfd → ツリー）。実体のコピーは正典 copyFileEntity:
     * - HTML は参照先ごと（transferHtmlWithAssets — 画像 → images/・ほか → files/・URL を書き換え）。運ぶのは HTML のフォルダと
     *   opts.sourceRoots の中を指す参照だけ（D2）。HTML の名前は registerTreeFile と同じ §4y sanitize + §4z uniquify
     * - それ以外は registerTreeFile と同じ（files/ へ sanitize + uniquify してコピー）
     * 実体をコピーできなければ登録しない（registerTreeFile と違い、実体の無い項目を作らない）。
     * @returns 登録した item id と、HTML なら運んだ結果（outside・failed・truncated は呼ぶ側が notifyHtmlAssetResults で知らせる）/ null
     */
    registerTreeFileFromPath(
        srcAbs: string,
        title: string,
        parentId: string | null,
        index: number,
        opts?: { sourceRoots?: string[]; report?: MdPasteAssetReport }
    ): { id: string; html: HtmlTransferResult | null } | null {
        try {
            if (!srcAbs || !fs.statSync(srcAbs).isFile()) { return null; }
        } catch {
            return null;
        }
        const sanitized = NotesFileManager.sanitizeTreeFileName(path.basename(srcAbs));
        const r = copyFileEntity(srcAbs, htmlDestForNote(this.getMdImagesDirPath(), this.getMdFilesDirPath()), sanitized, {
            sourceRoots: opts?.sourceRoots,
            report: opts?.report,
        });
        if (!r) {
            console.error('[NotesFileManager] registerTreeFileFromPath error: copy failed:', srcAbs);
            return null;
        }
        return { id: this.insertTreeFileItem(r.newName, title, parentId, index), html: r.html };
    }

    /** tree file item（ext:'file'）を台帳に足す（実体は files/<filename> に置いてあること）。registerTreeFile 系の共通部 */
    private insertTreeFileItem(filename: string, title: string, parentId: string | null, index: number): string {
        const id = NotesFileManager.generateOutlineId();
        const structure = this.getStructure();
        structure.items[id] = { type: 'file', id, title: title || filename, ext: 'file', filename };

        const siblings = parentId && structure.items[parentId]?.type === 'folder'
            ? (structure.items[parentId] as NoteTreeFolder).childIds
            : structure.rootIds;
        const safeIndex = Math.max(0, Math.min(index, siblings.length));
        siblings.splice(safeIndex, 0, id);

        this.saveStructure();
        return id;
    }

    /**
     * FR-TF: 物理実体（files/ 配下）は残したまま、outline.note 構造からのみ tree file item を除去する。
     * unregisterMdFromStructureOnly の tree file 版（D&D で別 note へ移した後の src エントリ除去用）。
     * @returns 除去した実体の filePath（or null）
     */
    unregisterTreeFileFromStructureOnly(itemId: string): string | null {
        const structure = this.getStructure();
        const item = structure.items[itemId];
        if (!item || item.type !== 'file' || item.ext !== 'file') { return null; }
        const filePath = this.getTreeFilePath(itemId);

        this.removeItemFromStructure(structure, itemId);
        this.saveStructure();

        if (filePath && this.currentFilePath === filePath) {
            this.currentFilePath = null;
            this.isDirty = false;
            this.lastJsonString = null;
        }
        return filePath;
    }

    /**
     * FR-TF §7: tree file item を削除する（files/ 実体を trash へ + 構造から除去）。
     * deleteFile（.out/.md 用の filePath ベース経路）には載せない（id ベースの別経路）。
     */
    async deleteTreeFile(itemId: string): Promise<void> {
        try {
            const structure = this.getStructure();
            const item = structure.items[itemId];
            if (!item || item.type !== 'file' || item.ext !== 'file') { return; }
            const entityPath = this.getTreeFilePath(itemId);
            if (entityPath && fs.existsSync(entityPath)) {
                await NotesFileManager.moveToTrash(entityPath, false);
                // SEC-3: 抽出テキストキャッシュも実体削除に連動して evict
                //（削除済み添付の本文テキストを globalStorage に残さない）
                this.docCache.evict(entityPath);
            }
            this.removeItemFromStructure(structure, itemId);
            this.saveStructure();
        } catch (e) {
            console.error('[NotesFileManager] deleteTreeFile error:', e);
        }
    }
    // ── FR-FLV: folder link（ext:'folder'）— note 外ローカル実フォルダへの参照（第 4 管理対象） ──

    /** FR-FLV-03: folderPath が実在するディレクトリか（broken 判定の単一実装）。 */
    private static isExistingDirectory(p: string | undefined): boolean {
        if (!p) { return false; }
        try { return fs.statSync(p).isDirectory(); } catch { return false; }
    }

    /**
     * FR-FLV-01 (ADRL-0071): folder link を新規登録する。folderPath は絶対パスで保存
     * （webview へは getStructureForWebview が strip）。ガードは呼び出し側が
     * guardFolderSelection で済ませてから呼ぶ（本メソッドは登録のみ）。
     * @returns 生成した item id
     */
    registerFolderLink(folderPath: string, parentId?: string | null): string {
        const id = NotesFileManager.generateOutlineId();
        const structure = this.getStructure();
        structure.items[id] = {
            type: 'file',
            id,
            title: path.basename(folderPath) || folderPath,
            ext: 'folder',
            folderPath,
        };
        // FR-FTM-02 (sprint 20260818-183407): メニュー起点の New link folder はその場所へ登録
        // （parentId 省略 = root = 従来互換。placement は registerMarkdownFile と同型）
        const siblings = parentId && structure.items[parentId]?.type === 'folder'
            ? (structure.items[parentId] as NoteTreeFolder).childIds
            : structure.rootIds;
        siblings.push(id);
        this.saveStructure();
        return id;
    }

    /**
     * FR-FLV / host-api §2: folderLinkId → 実フォルダ絶対パス（folderRoot）の単一解決関数。
     * 全 folder view fs 操作（bridge 台帳 #6-16）はこれを経由する（getTreeFilePath と同格）。
     * @returns 絶対パス / null（folder item でない・folderPath 無し・実体不在/非フォルダ = broken）
     */
    resolveFolderRoot(itemId: string): string | null {
        const structure = this.getStructure();
        const item = structure.items[itemId];
        if (!item || item.type !== 'file' || item.ext !== 'folder' || !item.folderPath) { return null; }
        return NotesFileManager.isExistingDirectory(item.folderPath) ? item.folderPath : null;
    }

    /**
     * FR-FLV-06: folder link の台帳のみ除去（Remove Link）。実フォルダ・fs には一切触れない
     * （既存 Delete 経路 = deleteTreeFile の trash に合流させない — TC-FLV-49 counterfactual）。
     */
    removeFolderLink(itemId: string): boolean {
        const structure = this.getStructure();
        const item = structure.items[itemId];
        if (!item || item.type !== 'file' || item.ext !== 'folder') { return false; }
        this.removeItemFromStructure(structure, itemId);
        this.saveStructure();
        return true;
    }

    /** FR-FLV-06: folder link の表示名のみ変更（folderPath・実フォルダ名は不変）。 */
    setFolderLinkTitle(itemId: string, title: string): boolean {
        const structure = this.getStructure();
        const item = structure.items[itemId];
        if (!item || item.type !== 'file' || item.ext !== 'folder') { return false; }
        item.title = title;
        this.saveStructure();
        return true;
    }

    /** FR-FLV-04: folder link のリンク先を差し替える（再指定）。ガードは呼び出し側で実施済み前提。 */
    setFolderLinkPath(itemId: string, folderPath: string): boolean {
        const structure = this.getStructure();
        const item = structure.items[itemId];
        if (!item || item.type !== 'file' || item.ext !== 'folder') { return false; }
        item.folderPath = folderPath;
        this.saveStructure();
        return true;
    }

    /**
     * FR-FLV-01/04 (ADRL-0072): folder link の追加・再指定ガード。
     * realpath 正規化して mainFolder 自身/祖先/子孫を reject（symlink 経由も realpath で捕捉）+
     * 既存 folder link との重複（realpath 同一実体）を reject。
     * @param excludeItemId 再指定（relink）時に重複判定から除外する自 item id
     */
    guardFolderSelection(selectedPath: string, excludeItemId?: string): { ok: boolean; reason?: 'invalid' | 'self' | 'ancestor' | 'descendant' | 'duplicate' } {
        // 自身・祖先・子孫（正典 folderLinkPlacementProblem — spec 20261216-0102 D3: MCP の fractal_folder も同じ関数で確かめる）
        const problem = folderLinkPlacementProblem(this.mainFolderPath, selectedPath);
        if (problem) { return { ok: false, reason: problem }; }
        let real: string;
        try { real = fs.realpathSync(selectedPath); } catch { return { ok: false, reason: 'invalid' }; }
        // 重複（realpath 比較 — symlink 経由の同一実体も弾く）
        for (const [itemId, item] of Object.entries(this.getStructure().items)) {
            if (excludeItemId && itemId === excludeItemId) { continue; }
            if (item.type !== 'file' || item.ext !== 'folder' || !item.folderPath) { continue; }
            try {
                if (fs.realpathSync(item.folderPath) === real) { return { ok: false, reason: 'duplicate' }; }
            } catch { /* 壊れたリンクは重複判定外 */ }
        }
        return { ok: true };
    }

    getCurrentFilePath(): string | null { return this.currentFilePath; }
    isDirtyState(): boolean { return this.isDirty; }
    getFileChangeId(): number { return this.fileChangeId; }
    getIsWriting(): boolean { return this.isWriting; }
    getIsWritingStructure(): boolean { return this.isWritingStructure; }
    getLastKnownContent(): string | null { return this.lastJsonString; }

    /**
     * 外部変更検知時に呼び出す。lastJsonStringを更新し、
     * 残っているデバウンスタイマーを停止する（古いデータの書き戻しを防止）。
     */
    updateLastKnownContent(jsonString: string): void {
        this.lastJsonString = jsonString;
        this.outDiskBase = jsonString;
        this.isDirty = false;
        if (this.saveTimer) {
            clearTimeout(this.saveTimer);
            this.saveTimer = null;
        }
    }

    /**
     * 構造キャッシュを無効化する。外部変更検知時に呼び出す。
     */
    invalidateStructureCache(): void {
        // spec 20261201-1713-canvas: 読み直しの前の構造を覚える（外が台帳から外した canvas を元の場所へ戻す — loadStructure）
        if (this.structure) { this.previousStructure = this.structure; }
        this.structure = null;
    }

    /**
     * outline.note の最後の既知内容を取得する（内容比較用）。
     */
    getLastKnownStructureContent(): string | null {
        // AC-6: 最後に読んだ / 書いた中身（基準）。無ければ従来どおりキャッシュの直列化
        if (this.structureDiskBase !== null) return this.structureDiskBase;
        if (!this.structure) return null;
        return JSON.stringify(this.structure, null, 2);
    }

    /**
     * 外部変更検知後に outline.note の最後の既知内容を更新する。
     */
    updateLastKnownStructureContent(content: string): void {
        try {
            this.structure = JSON.parse(content);
        } catch {
            // パースエラーは無視
        }
    }

    // ── outline.note 構造管理 ──

    private getNoteFilePath(): string {
        return path.join(this.mainFolderPath, 'outline.note');
    }

    private static generateItemId(): string {
        return 'f' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    }

    /**
     * spec 20261207-1323-cleanup-reference-safety D4（CEN-02）: 読めなかった outline.note の中身を `outline.note.unreadable-<時刻>` に残す
     * （新しい名前だけに書く — 'wx'。同じ名前があれば番号を足す）。残せなくても開くのは止めない（console に出す）
     */
    private keepUnreadableLedger(content: string): void {
        this.writeLedgerSideFile(UNREADABLE_LEDGER_PREFIX, content, 'outline.note could not be read; kept its content as');
    }

    /** note 直下に新しい名前（prefix + 時刻、あれば番号）で書く（'wx' — 前からあるファイルは上書きしない）。書けなくても開くのは止めない */
    private writeLedgerSideFile(prefix: string, content: string, logMessage: string): void {
        const base = `${prefix}${Date.now()}`;
        for (let n = 0; n < 100; n++) {
            const p = path.join(this.mainFolderPath, n === 0 ? base : `${base}-${n}`);
            try {
                fs.writeFileSync(p, content, { encoding: 'utf8', flag: 'wx' });
                console.warn('[NotesFileManager]', logMessage, p);
                return;
            } catch (e) {
                if ((e as NodeJS.ErrnoException)?.code !== 'EEXIST') {
                    console.error('[NotesFileManager] could not write', prefix, e);
                    return;
                }
            }
        }
    }

    /**
     * spec 20261207-1323 CEN-02 / CU-01: 台帳を作り直すと外れるもの（md 項目になりうる note 直下・_notes_md の md と、ツリーの添付に
     * なりうる files/ の中身 — .out・canvas は disk から台帳へ戻る）。上限まで（印の中身にする）
     */
    private listLedgerContentAtRisk(limit = 1000, olderThanMs?: number): { md: string[]; files: string[] } {
        const md: string[] = [];
        const files: string[] = [];
        // olderThanMs: それより後に書かれたもの（この起動で今作った md・添付 — createMarkdownFile は md を書いてから台帳を読む）は数えない
        const old = (st: fs.Stats) => olderThanMs === undefined || st.mtimeMs < olderThanMs;
        const mdIn = (dir: string, relBase: string) => {
            let names: string[] = [];
            try { names = fs.readdirSync(dir); } catch { return; }
            for (const n of names) {
                if (md.length >= limit) { return; }
                if (n.startsWith('.') || !/\.(md|markdown)$/i.test(n)) { continue; }
                try {
                    const st = fs.statSync(path.join(dir, n));
                    if (st.isFile() && old(st)) { md.push(relBase ? `${relBase}/${n}` : n); }
                } catch { /* 消えた */ }
            }
        };
        mdIn(this.mainFolderPath, '');
        mdIn(path.join(this.mainFolderPath, flatLayout.LEGACY_MD_DIR), flatLayout.LEGACY_MD_DIR);
        for (const dir of [path.join(this.mainFolderPath, NotesFileManager.MD_FILES_SUBDIR), path.join(this.mainFolderPath, flatLayout.LEGACY_MD_DIR, NotesFileManager.MD_FILES_SUBDIR)]) {
            let names: string[] = [];
            try { names = fs.readdirSync(dir); } catch { continue; }
            for (const n of names) {
                if (files.length >= limit) { break; }
                if (n.startsWith('.')) { continue; }
                try {
                    if (old(fs.statSync(path.join(dir, n)))) { files.push(path.relative(this.mainFolderPath, path.join(dir, n)).split(path.sep).join('/')); }
                } catch { /* 消えた */ }
            }
        }
        return { md, files };
    }

    /**
     * spec 20261207-1323 CEN-02 / CU-01: outline.note が空（書きかけ — 中身を残せない）か無いのに、作り直すと台帳から外れるもの（md・
     * files/ の添付）がある note に、作り直した印（outline.note.rebuilt-<時刻>）を残す。印がある間、Clean Unused Files・MCP の後始末は
     * この note で何も消さない（md 項目・ツリーの添付を「未使用」にしない — note-references の readLedger）
     */
    private markRebuiltLedger(reason: 'empty' | 'missing' | 'unreadable'): void {
        // 無い台帳: 前からあったもの（LEDGER_MISSING_FRESH_MS より前に書かれたもの）だけ。今作った note に今書いた md・添付は台帳の
        // 失くしものではない（新しい note の最初の md・添付 — 印を残すと Clean Unused Files が止まる）。空の台帳は普通の流れでは起きない
        const atRisk = this.listLedgerContentAtRisk(1000, reason === 'missing' ? Date.now() - LEDGER_MISSING_FRESH_MS : undefined);
        if (atRisk.md.length === 0 && atRisk.files.length === 0) { return; }
        const body = {
            reason,
            at: new Date().toISOString(),
            note: `outline.note ${reason === 'empty' ? 'was empty' : reason === 'missing' ? 'was missing' : 'could not be read'} when Fractal opened this note`
                + (reason === 'empty' ? ' (another program may have been writing it)' : '')
                + ', so the tree was rebuilt from the outlines and canvases only. The md pages and attachments below may have dropped out of the tree. Check them, then delete this file.',
            md: atRisk.md,
            files: atRisk.files,
        };
        this.writeLedgerSideFile(REBUILT_LEDGER_PREFIX, JSON.stringify(body, null, 2), `outline.note was ${reason}; rebuilt it and left a marker`);
    }

    /**
     * outline.note を読む（spec 20261207-1323 CU-01）。読めない・空・無いときは、ほかのプロセス（2 つ目のウィンドウ・古い版・同期）が
     * 書いている途中かもしれないので、少し待って読み直す（LEDGER_REREAD_*。無いうえに作り直しても外れるものが無い note — 新しい note — は待たない）
     */
    private readLedgerForLoad(noteFilePath: string): { kind: 'ok'; content: string; parsed: NoteStructure } | { kind: 'unreadable'; content: string | null } | { kind: 'missing' } {
        for (let attempt = 1; ; attempt++) {
            const exists = fs.existsSync(noteFilePath);
            let content: string | null = null;
            if (exists) {
                try { content = fs.readFileSync(noteFilePath, 'utf8'); } catch { content = null; }
                if (content !== null) {
                    let parsed: unknown = null;
                    try { parsed = JSON.parse(content); } catch { parsed = null; }
                    const o = parsed as { items?: unknown } | null;
                    if (o && typeof o === 'object' && !Array.isArray(o) && o.items && typeof o.items === 'object' && !Array.isArray(o.items)) {
                        return { kind: 'ok', content, parsed: parsed as NoteStructure };
                    }
                }
            }
            let done = attempt >= LEDGER_REREAD_TRIES;
            if (!done && !exists) {
                const risk = this.listLedgerContentAtRisk(1, Date.now() - LEDGER_MISSING_FRESH_MS);
                done = risk.md.length === 0 && risk.files.length === 0;
            }
            if (done) { return exists ? { kind: 'unreadable', content } : { kind: 'missing' }; }
            sleepSync(LEDGER_REREAD_WAIT_MS);
        }
    }

    /**
     * outline.note ファイルを読み込み、ディスク上の .out と同期する
     * outline.note が存在しない場合は全 .out からフラット構造を自動生成
     * 旧 .note が存在する場合は自動マイグレーション
     */
    loadStructure(): NoteStructure {
        if (this.structure) return this.structure;

        const noteFilePath = this.getNoteFilePath();

        // マイグレーション: 旧 .note → outline.note
        if (!fs.existsSync(noteFilePath)) {
            const legacyPath = path.join(this.mainFolderPath, '.note');
            if (fs.existsSync(legacyPath)) {
                try {
                    fs.renameSync(legacyPath, noteFilePath);
                    console.log('[NotesFileManager] Migrated .note → outline.note');
                } catch (e) {
                    console.error('[NotesFileManager] Migration .note → outline.note failed:', e);
                }
            }
        }

        let structure: NoteStructure;
        let diskText: string | null = null;   // 読めた outline.note の中身（spec 20261201-1713-canvas: 書き合いを止める判定に使う）

        const ledger = this.readLedgerForLoad(noteFilePath);
        if (ledger.kind === 'ok') {
            structure = ledger.parsed;
            // AC-6: 読んだ中身を基準にする（このあとの saveStructure は disk がこれから変わっていれば合成する）
            this.structureDiskBase = ledger.content;
            diskText = ledger.content;
        } else {
            // spec 20261207-1323-cleanup-reference-safety D4（CEN-02 / CU-01）: 読めない outline.note（同期の書きかけ・競合の印など）を空の構造で
            // 作り直して上書きする前に、元の中身を note の直下に残す（md 項目・添付・フォルダの台帳を手で戻せる。残っている間は
            // Clean Unused Files・MCP の後始末がこの note で何も消さない — 台帳から消えた md 項目・添付を「未使用」にしない）。
            // 中身が空（truncate → write の途中を読んだ書きかけはほとんど 0 バイト）・無い台帳は残せる中身が無いので、作り直すと外れる
            // md・添付があれば作り直した印を残す（同じく、ある間は何も消さない）
            if (ledger.kind === 'unreadable' && ledger.content !== null && ledger.content.trim() !== '') {
                this.keepUnreadableLedger(ledger.content);
            } else {
                this.markRebuiltLedger(ledger.kind === 'missing' ? 'missing' : ledger.content === null ? 'unreadable' : 'empty');
            }
            structure = { version: 1, rootIds: [], items: {} };
        }

        // v0.207.76 / v0.207.82: 旧配置を _notes_md/<id>.md (フラット) に集約
        // (a) 旧 flat 配置 <mainFolderPath>/<id>.md
        // (b) v0.207.76 配置 _notes_md/pages/<id>.md
        try {
            let didMigrate = false;
            const legacyPagesDir = path.join(this.getMdRootDirPath(), 'pages');
            for (const [id, item] of Object.entries(structure.items)) {
                if (item.type !== 'file' || item.ext !== 'md') continue;
                const newPath = this.getMdFilePath(id);
                if (fs.existsSync(newPath)) continue;
                // (a) <mainFolderPath>/<id>.md
                const oldFlatPath = path.join(this.mainFolderPath, `${id}.md`);
                // (b) _notes_md/pages/<id>.md
                const oldPagesPath = path.join(legacyPagesDir, `${id}.md`);
                let src: string | null = null;
                if (fs.existsSync(oldPagesPath)) src = oldPagesPath;
                else if (fs.existsSync(oldFlatPath)) src = oldFlatPath;
                if (!src) continue;
                this.ensureMdDirs();
                try {
                    fs.renameSync(src, newPath);
                    didMigrate = true;
                    console.log('[NotesFileManager] Migrated md:', src, '→', newPath);
                } catch (e) {
                    console.error('[NotesFileManager] md migration failed for', id, e);
                }
            }
            // legacy pages/ ディレクトリが空になっていれば削除
            try {
                if (fs.existsSync(legacyPagesDir)) {
                    const remaining = fs.readdirSync(legacyPagesDir);
                    if (remaining.length === 0) {
                        fs.rmdirSync(legacyPagesDir);
                        console.log('[NotesFileManager] Removed empty legacy', legacyPagesDir);
                    }
                }
            } catch (e) {
                console.error('[NotesFileManager] legacy pages/ cleanup error:', e);
            }
            if (didMigrate) {
                console.log('[NotesFileManager] _notes_md/ migration complete');
            }
        } catch (e) {
            console.error('[NotesFileManager] _notes_md migration error:', e);
        }

        // spec 20261201-1713-canvas: 読み直す前の構造にあって、読んだ台帳に無い canvas（外 — canvas を知らない古い版の Fractal 等 —
        // が台帳から外した。実体は残っている）は元の場所へ戻す（syncStructureWithDisk の孤児の扱い = 末尾 にしない）
        const prev = this.previousStructure;
        this.previousStructure = null;
        const restored = prev && structure && structure.items && Array.isArray(structure.rootIds)
            ? this.restoreDroppedCanvases(prev, structure) : [];

        // ディスク上の .out と同期
        this.syncStructureWithDisk(structure);
        this.structure = structure;
        if (restored.length > 0) {
            this.notifyCanvasRestored(structure, restored);
            // 戻したもののほかに disk と違うところが無ければ書かない。書くと古い版がまた消し、その書き込みでこちらがまた戻す
            // （outline.note の書き合いが続く）。戻したものは画面と保存の宛先には効き、次に構造を保存するときに一緒に書く
            if (diskText !== null && this.sameAsDiskWithout(structure, restored, diskText)) {
                console.warn('[NotesFileManager] canvas removed from outline.note by another writer — restored in memory:', restored.join(', '));
                return structure;
            }
        }
        this.saveStructure();
        return structure;
    }

    /** 項目 id が structure のどこにあるか（rootIds / フォルダの childIds）。どこにも無ければ null */
    private placementIn(structure: NoteStructure, id: string): TreePlacement | null {
        const at = (list: string[], parentId: string | null): TreePlacement | null => {
            const i = list.indexOf(id);
            if (i === -1) { return null; }
            return { parentId, index: i, prevId: i > 0 ? list[i - 1] : null, nextId: i + 1 < list.length ? list[i + 1] : null };
        };
        const root = at(Array.isArray(structure.rootIds) ? structure.rootIds : [], null);
        if (root) { return root; }
        for (const [fid, it] of Object.entries(structure.items || {})) {
            if (it && it.type === 'folder' && Array.isArray(it.childIds)) {
                const p = at(it.childIds, fid);
                if (p) { return p; }
            }
        }
        return null;
    }

    /**
     * 項目 id を placement の場所へ入れる（前の兄弟の後ろ → 次の兄弟の前 → 同じ位置。親のフォルダが無い・場所が分からなければ rootIds の末尾 =
     * 孤児と同じ）。structure.items[id] は呼ぶ側が入れておく
     */
    private insertAtPlacement(structure: NoteStructure, id: string, placement: TreePlacement | null): void {
        // 二重に並べない（どこかに残っていれば外してから入れる）
        structure.rootIds = structure.rootIds.filter((x) => x !== id);
        for (const it of Object.values(structure.items)) {
            if (it && it.type === 'folder' && Array.isArray(it.childIds) && it.childIds.indexOf(id) !== -1) {
                it.childIds = it.childIds.filter((x) => x !== id);
            }
        }
        let siblings = structure.rootIds;
        if (placement && placement.parentId !== null) {
            const folder = structure.items[placement.parentId];
            if (folder && folder.type === 'folder' && Array.isArray(folder.childIds)) {
                siblings = folder.childIds;
            } else {
                placement = null;   // 親のフォルダが無くなった → 末尾
            }
        }
        let at = siblings.length;
        if (placement) {
            const p = placement.prevId !== null ? siblings.indexOf(placement.prevId) : -1;
            const n = placement.nextId !== null ? siblings.indexOf(placement.nextId) : -1;
            if (placement.prevId === null) { at = 0; }
            else if (p !== -1) { at = p + 1; }
            else if (n !== -1) { at = n; }
            else { at = Math.max(0, Math.min(placement.index, siblings.length)); }
        }
        siblings.splice(at, 0, id);
    }

    /** canvas の実体（<note>/<id>.canvas）がファイルとしてあるか */
    private canvasEntityExists(id: string): boolean {
        const p = this.getCanvasFilePath(id);
        if (!p) { return false; }
        try { return fs.statSync(p).isFile(); } catch { return false; }
    }

    /**
     * from（前の構造 / 合成する前の UI の構造）にある canvas のうち、to（読み直した / 合成した構造）に無いものを戻す。
     * - 実体があれば from での場所へ戻す（title・color も from のまま）→ 戻した id を返す
     * - 実体が無ければ戻さず、場所を覚える（実体が戻ってきたら — 孤児の走査・保存の ensureCanvasRegistered — そこへ戻す）
     * 同じ id の別の項目が to にあれば触らない。
     * spec 20261208-1235-canvas-as-attachment D1 / D8（レビュー F12）: md・ノードの持ち物になったキャンバス（ほかの書き手 — 別のウィンドウ・
     * デスクトップ版・S3 の同期の相手 — が「ツリー → md / outliner」で台帳から外し、md の `[[題]](x.canvas)`・ノードの canvasId にした）は
     * 戻さず、場所も覚えない（戻すとツリーにも出て、ツリーで消す・移すと md・ノードのキャンバスまで動く — 二重の状態）。
     * 持っているかはファイルの持ち物の印（attachment — 2026-12-13 の改め: ほかの書き手がどこからも指さないまま移したものも）→ プロセスの中の印 →
     * 正典 listOwnedCanvasIds（外れたものが複数でも 1 回だけ読む — attachedCanvasIdSet）
     */
    private restoreDroppedCanvases(from: NoteStructure, to: NoteStructure): string[] {
        const restored: string[] = [];
        const dropped = Object.entries(from.items || {}).filter(([id, it]) => !!it && it.type === 'file' && it.ext === 'canvas' && !to.items[id]);
        if (dropped.length === 0) { return restored; }
        const owned = this.attachedCanvasIdSet(dropped.map(([id]) => id));
        for (const [id, it] of dropped) {
            if (!it || it.type !== 'file') { continue; }
            if (owned.has(foldCanvasId(id))) { this.canvasPlacementMemo.delete(id); continue; }
            const placement = this.placementIn(from, id);
            const item: NoteTreeFile = { ...it };
            if (!this.canvasEntityExists(id)) {
                this.rememberCanvasPlacement(id, placement, item);
                continue;
            }
            to.items[id] = item;
            this.insertAtPlacement(to, id, placement);
            this.canvasPlacementMemo.delete(id);
            restored.push(id);
        }
        return restored;
    }

    private rememberCanvasPlacement(id: string, placement: TreePlacement | null, item: NoteTreeFile): void {
        this.canvasPlacementMemo.delete(id);
        this.canvasPlacementMemo.set(id, { placement, item: { ...item } });
        // 覚えるのは直近のものだけ（note の canvas の数で頭打ちになるが、念のため上限を置く）
        while (this.canvasPlacementMemo.size > 500) {
            const oldest = this.canvasPlacementMemo.keys().next().value as string;
            this.canvasPlacementMemo.delete(oldest);
        }
    }

    /** structure から ids の項目を外した形が disk の中身と同じか（= 戻した canvas のほかに書くものが無い） */
    private sameAsDiskWithout(structure: NoteStructure, ids: string[], diskText: string): boolean {
        try {
            const clone = JSON.parse(JSON.stringify(structure)) as NoteStructure;
            for (const id of ids) { this.removeItemFromStructure(clone, id); }
            return JSON.stringify(clone, null, 2) === diskText;
        } catch {
            return false;
        }
    }

    /** 外が台帳から外した canvas を戻したことを provider に知らせる（呼び出し中の操作が終わってから） */
    private notifyCanvasRestored(structure: NoteStructure, ids: string[]): void {
        const listener = this.canvasRestoredListener;
        if (!listener || ids.length === 0) { return; }
        const titles = ids.map((id) => {
            const it = structure.items[id];
            return (it && it.title) || id;
        });
        setTimeout(() => {
            try { listener(titles); } catch (e) { console.error('[NotesFileManager] canvasRestoredListener error:', e); }
        }, 0);
    }

    /** spec 20261201-1713-canvas: 外が台帳から外した canvas を戻したときの通知口を登録する（provider が警告を出す） */
    setCanvasRestoredListener(listener: ((titles: string[]) => void) | null): void {
        this.canvasRestoredListener = listener;
    }

    /**
     * .note 構造をディスク上の .out ファイルと同期
     * - 孤児 .out（.noteに未登録）→ rootIds末尾に追加
     * - 欠損 .out（.noteにあるがディスクにない）→ 削除
     */
    private syncStructureWithDisk(structure: NoteStructure): void {
        // ディスク上の .out / .md ファイルをスキャン
        const diskOutFiles = new Map<string, string>(); // id → title
        const diskMdIds = new Set<string>();             // id (登録済みのみ意味あり)
        const diskCanvasFiles = new Map<string, string | null>(); // spec 20261201-1713-canvas: id → title（読めなければ null）
        const markedCanvasIds = new Set<string>();       // spec 20261208-1235（2026-12-13 の改め）: ファイルに持ち物の印（attachment: true）のある id
        let allEntries: string[] = [];
        try {
            allEntries = fs.readdirSync(this.mainFolderPath);
        } catch { /* ignore */ }
        for (const entry of allEntries) {
            const filePath = path.join(this.mainFolderPath, entry);
            try {
                if (!fs.statSync(filePath).isFile()) continue;
            } catch { continue; }
            if (entry.endsWith('.out')) {
                const id = entry.replace(/\.out$/, '');
                let title = 'Untitled';
                try {
                    const content = fs.readFileSync(filePath, 'utf8');
                    const data = JSON.parse(content);
                    if (data.title) title = data.title;
                } catch { /* use default */ }
                diskOutFiles.set(id, title);
            } else if (entry.endsWith('.canvas')) {
                // spec 20261201-1713-canvas: 孤児 .canvas も .out と同じく末尾に足す。タイトルは中身の title（壊れていれば null = 触らない）
                const id = entry.replace(/\.canvas$/, '');
                let title: string | null = null;
                try {
                    const parsed = parseCanvasText(fs.readFileSync(filePath, 'utf8'));
                    if (parsed.canvas && typeof parsed.canvas.title === 'string' && parsed.canvas.title) { title = parsed.canvas.title; }
                    if (canvasModel.isAttachmentCanvas(parsed.canvas)) { markedCanvasIds.add(id); }
                } catch { /* use default */ }
                diskCanvasFiles.set(id, title);
            }
        }
        // notes-flat-storage (2026-07-07): .md は mainFolder 直下 + legacy _notes_md/ の両方をスキャン。
        // diskMdIds は ext==='md' の登録済み item id でのみ照会されるため、
        // page md (<pageId>.md) が混ざっても無害（id は一意）。
        try {
            for (const id of flatLayout.listNotesMdIds(this.mainFolderPath)) {
                diskMdIds.add(id);
            }
        } catch { /* ignore */ }

        // 構造内の全 file アイテムIDを収集
        const structureFileIds = new Set<string>();
        for (const [id, item] of Object.entries(structure.items)) {
            if (item.type === 'file') {
                structureFileIds.add(id);
            }
        }

        // 孤児 .out → rootIds末尾に追加
        for (const [id, title] of diskOutFiles) {
            if (!structureFileIds.has(id)) {
                structure.items[id] = { type: 'file', id, title };
                structure.rootIds.push(id);
            } else {
                // タイトル同期 (out のみ; md は manifest が真)
                const item = structure.items[id];
                if (item && item.type === 'file' && (item.ext ?? 'out') === 'out') {
                    item.title = title;
                }
            }
        }

        // spec 20261201-1713-canvas: 孤児 .canvas → rootIds 末尾に ext:'canvas' で追加 / 登録済みはタイトル同期（.out と同じ）。
        // 実体が無い間に台帳から外れた canvas（canvasPlacementMemo）は、外れる前の場所へ戻す（color も）。
        // spec 20261208-1235-canvas-as-attachment D1: md・ノードが持っているキャンバス（md の `[[題]](x.canvas)`・ノードの canvasId —
        // 正典 listOwnedCanvasIds。この版が md・ノードのために作った・写したもの — 持ち物の印）はツリーへ足さない（md のサブページ・ノードの
        // ページと同じ）。足すのは、どこからも持たれていない直下のキャンバスだけ（古い版・外で作ったもの・外したもの）
        // 数えるのは、台帳に無い直下のキャンバスがあるときだけ（印の無いものが全部見つかれば読むのをやめる）。外れる前の場所を覚えている
        // もの（memo）も先に持ち主を確かめる（レビュー F12 — ほかの書き手が md・ノードへ移したものを、実体が戻ったときにツリーへ戻さない）
        // 2026-12-13 の改め（D1 案 B）: ファイルに持ち物の印のあるもの（上で読んだ — markedCanvasIds）は、どこからも指されていなくても足さない
        //（md のリンクを消した・ノードから外した・別の note へ移した元 — 起動し直しても戻らない。Clean Unused Files の候補）。台帳にあれば触らない
        //（古い版が足し直した — ツリーに残る）
        const unregistered = Array.from(diskCanvasFiles.keys()).filter((id) => !structure.items[id]);
        const ownedFolded = unregistered.length > 0 ? this.attachedCanvasIdSet(unregistered, markedCanvasIds) : new Set<string>();
        for (const [id, title] of diskCanvasFiles) {
            const item = structure.items[id];
            if (!item) {
                const memo = this.canvasPlacementMemo.get(id);
                if (ownedFolded.has(foldCanvasId(id))) {
                    if (memo) { this.canvasPlacementMemo.delete(id); }
                    continue;
                }
                structure.items[id] = {
                    type: 'file', id, title: title || memo?.item.title || 'Untitled', ext: 'canvas',
                    ...(memo?.item.color ? { color: memo.item.color } : {}),
                };
                if (memo) {
                    this.insertAtPlacement(structure, id, memo.placement);
                    this.canvasPlacementMemo.delete(id);
                } else {
                    structure.rootIds.push(id);
                }
            } else if (item.type === 'file' && item.ext === 'canvas') {
                // 台帳にある（ツリーの項目 — 古い版・ほかの書き手が足し直したものも）: md・ノードのために付けたプロセスの中の印は外す（古い印で、あとで
                // ほかの書き手が台帳から外したときに元の場所へ戻さない・どこからも指されないまま足さない、を起こさない — 2026-12-13 レビュー）
                unmarkAttachedCanvas(path.join(this.mainFolderPath, `${id}.canvas`));
                if (title) { item.title = title; }
            }
        }

        // 欠損ファイル → 構造から削除
        // ext === 'md' なら .md、ext === 'file' なら files/ 実体、それ以外は .out の存在を確認
        // FR-TF §2 :346-356: tree file item（ext:'file'）は実体を files/ 配下に filename で持つため
        //   diskOutFiles/diskMdIds のどちらにも現れない。第 3 分岐で getTreeFilePath 実在を確認する
        //   （この分岐が無いと file item が else に落ち diskOutFiles 非該当で誤削除される）。
        //   disk→items 自動追加は行わない（未登録 stray はスキャンしない）。
        const toRemove: string[] = [];
        for (const [id, item] of Object.entries(structure.items)) {
            if (item.type !== 'file') continue;
            const ext = item.ext ?? 'out';
            if (ext === 'md') {
                if (!diskMdIds.has(id)) toRemove.push(id);
            } else if (ext === 'file') {
                // getTreeFilePath は getStructure() 依存で loadStructure 中は再入するため、
                // item.filename から直接解決する getStructure-free ヘルパを使う。
                const entityPath = this.resolveTreeFileEntity(item.filename);
                if (!entityPath || !fs.existsSync(entityPath)) toRemove.push(id);
            } else if (ext === 'canvas') {
                if (!diskCanvasFiles.has(id)) {
                    // 実体が戻ってきたら同じ場所へ（同期の途中・tmp + rename で一時的に無いだけのことがある）
                    this.rememberCanvasPlacement(id, this.placementIn(structure, id), item);
                    toRemove.push(id);
                }
            } else if (ext === 'folder') {
                // FR-FLV-05: folder link は存在確認せず温存（file と真逆 — リンク切れでも列挙して
                // 再指定させる。この分岐が無いと else の .out 確認に落ち loadStructure のたびに
                // silent 消失 + re-save で S3 伝播する）。
            } else if (ext === 'out') {
                if (!diskOutFiles.has(id)) toRemove.push(id);
            }
            // それ以外（この版が知らない ext — 新しい版の Fractal が足した種類）は消さない（AC-5 前方互換 — isKnownTreeFileExt）。
            // 実体の場所が分からないので .out とみなさない（1.4.2 / 1.4.3-rc.6 は 'canvas' を .out とみなして消した）
        }
        for (const id of toRemove) {
            this.removeItemFromStructure(structure, id);
        }

        // rootIds の整合性チェック（存在しないIDを除去）
        structure.rootIds = structure.rootIds.filter(id => id in structure.items);
    }

    /**
     * 構造からアイテムを削除（rootIds・親の childIds から除去）
     */
    private removeItemFromStructure(structure: NoteStructure, itemId: string): void {
        // rootIds から除去
        const rootIdx = structure.rootIds.indexOf(itemId);
        if (rootIdx !== -1) structure.rootIds.splice(rootIdx, 1);

        // 親フォルダの childIds から除去
        for (const item of Object.values(structure.items)) {
            if (item.type === 'folder') {
                const idx = item.childIds.indexOf(itemId);
                if (idx !== -1) item.childIds.splice(idx, 1);
            }
        }

        // フォルダの場合、子を親に移動
        const target = structure.items[itemId];
        if (target && target.type === 'folder') {
            const parentId = this.findParentId(structure, itemId);
            if (parentId) {
                const parent = structure.items[parentId] as NoteTreeFolder;
                const idx = parent.childIds.indexOf(itemId);
                // 子を親の同じ位置に挿入
                parent.childIds.splice(idx, 0, ...target.childIds);
            } else {
                const idx = structure.rootIds.indexOf(itemId);
                const insertAt = idx !== -1 ? idx : structure.rootIds.length;
                structure.rootIds.splice(insertAt, 0, ...target.childIds);
            }
        }

        delete structure.items[itemId];
    }

    /**
     * アイテムの親フォルダIDを探す（ルートなら null）
     */
    private findParentId(structure: NoteStructure, itemId: string): string | null {
        for (const [id, item] of Object.entries(structure.items)) {
            if (item.type === 'folder' && item.childIds.includes(itemId)) {
                return id;
            }
        }
        return null;
    }

    /**
     * outline.note ファイルに構造を書き込む
     */
    saveStructure(): void {
        if (!this.structure) return;
        try {
            const noteFilePath = this.getNoteFilePath();
            let out = JSON.stringify(this.structure, null, 2);
            // AC-6: キャッシュを丸ごと書き戻す前に disk を確かめる（read-modify-write）。
            // 最後に読んだ / 書いた中身（基準）から disk が変わっていれば自分以外（MCP 等）が書いた。
            // そのときは disk の最新に「基準 → キャッシュ」の変更だけを重ね、UI が触っていない項目
            // （MCP が足した md など。.out と違い syncStructureWithDisk では戻らない）を落とさない。
            let disk: string | null = null;
            try { disk = fs.readFileSync(noteFilePath, 'utf8'); } catch { /* 無い = 新規 */ }
            if (disk !== null && this.structureDiskBase !== null && disk !== this.structureDiskBase && disk !== out) {
                const merged = this.mergeStructureWithDisk(this.structureDiskBase, disk);
                if (merged) { out = merged; }
            }
            if (disk === out) {
                // 中身が同じなら書かない（mtime を動かさない）。基準だけ合わせる
                this.structureDiskBase = out;
                return;
            }
            this.isWritingStructure = true;
            // spec 20261207-1323 CU-01: tmp + rename（ほかのウィンドウ・MCP・Clean Unused Files が書きかけの台帳を読まない）
            writeFileAtomicSync(noteFilePath, out);
            this.structureDiskBase = out;
            if (this.isWritingStructureTimer) clearTimeout(this.isWritingStructureTimer);
            this.isWritingStructureTimer = setTimeout(() => {
                this.isWritingStructure = false;
                this.isWritingStructureTimer = null;
            }, 300);
        } catch (e) {
            this.isWritingStructure = false;
            console.error('[NotesFileManager] saveStructure error:', e);
        }
    }

    /**
     * AC-6: outline.note の 3-way 合成（基準 = baseStr / UI = this.structure / 外部 = diskStr）。
     * 合成結果を this.structure に**その場で**入れる（呼び出し側が持っている structure の参照も新しくなる）。
     * disk が読めない JSON（書きかけ等）なら null（呼び出し側は従来どおり UI の内容を書く）。
     */
    private mergeStructureWithDisk(baseStr: string, diskStr: string): string | null {
        if (!this.structure) return null;
        let theirs: NoteStructure;
        let base: NoteStructure;
        try { theirs = JSON.parse(diskStr); } catch { return null; }
        if (!theirs || typeof theirs !== 'object' || !theirs.items) return null;
        try { base = JSON.parse(baseStr); } catch { base = { version: 1, rootIds: [], items: {} }; }
        const merged = externalMerge.mergeNoteStructure(base, this.structure, theirs) as NoteStructure;
        // spec 20261201-1713-canvas: 外が台帳から外した canvas（canvas を知らない古い版の Fractal 等 — 実体は残っている）は
        // 合成で落ちる（UI は変えていない = 外の削除が勝つ）。実体があれば UI の構造での場所へ戻す（保存が not_registered で黙って捨てられない）
        const restored = this.restoreDroppedCanvases(this.structure, merged);
        const target = this.structure as unknown as Record<string, unknown>;
        for (const k of Object.keys(target)) { delete target[k]; }
        Object.assign(target, merged);
        console.log('[NotesFileManager] outline.note changed externally — merged UI change onto disk (AC-6)');
        if (restored.length > 0) {
            console.warn('[NotesFileManager] canvas removed from outline.note by another writer — restored:', restored.join(', '));
            this.notifyCanvasRestored(this.structure, restored);
        }
        // 合成結果を書いたあとは disk = 基準になり、外部書き込みの watcher イベントは「自分の書き込み」と
        // 区別できない。tree の描き直しはここから頼む（呼び出し中の操作が終わってから）
        const listener = this.structureMergedListener;
        if (listener) {
            setTimeout(() => {
                try { listener(); } catch (e) { console.error('[NotesFileManager] structureMergedListener error:', e); }
            }, 0);
        }
        return JSON.stringify(this.structure, null, 2);
    }

    /** AC-6: outline.note を外部の変更と合成して書いたときの通知口を登録する */
    setStructureMergedListener(listener: (() => void) | null): void {
        this.structureMergedListener = listener;
    }

    /**
     * v0.207.36: お気に入り outliner ID 一覧を取得 (順序維持)
     */
    getFavorites(): string[] {
        const arr = this.getStructure().favorites;
        return Array.isArray(arr) ? arr.slice() : [];
    }

    /**
     * v0.207.36: お気に入りを toggle (存在すれば削除、無ければ末尾追加)。返り値は更新後の状態
     */
    toggleFavorite(fileId: string): { favorites: string[]; isFavorited: boolean } {
        const structure = this.getStructure();
        const favs = Array.isArray(structure.favorites) ? structure.favorites.slice() : [];
        const idx = favs.indexOf(fileId);
        let isFavorited;
        if (idx >= 0) {
            favs.splice(idx, 1);
            isFavorited = false;
        } else {
            favs.push(fileId);
            isFavorited = true;
        }
        structure.favorites = favs;
        this.saveStructure();
        return { favorites: favs, isFavorited };
    }

    /**
     * v11: ツリーの項目（ファイル・フォルダ）の色。spec 20261216-0102-mcp-remaining-parity D1: notes-message-handler の notesSetItemColor の case の中から
     * 切り出した正典（画面の Set Color と MCP の fractal_tree set-color が同じ関数を通る）。
     * color = パレット（notes-color-palette.js の 20 色）の名前 / null・undefined = 色を外す（欄ごと消す — 後方互換）。パレットに無い名前は書かない
     * （v11 セキュリティ）。台帳に無い id も書かない
     * @returns 'set' / 'cleared'（書いた）/ 'invalid'（パレットに無い名前）/ 'not-found'（項目が無い）— どちらも書かない
     */
    setItemColor(itemId: string, color: string | null | undefined): 'set' | 'cleared' | 'invalid' | 'not-found' {
        const structure = this.getStructure();
        const items = structure && structure.items;
        if (!items || typeof itemId !== 'string' || !Object.prototype.hasOwnProperty.call(items, itemId) || !items[itemId]) { return 'not-found'; }
        const item = items[itemId];
        if (color === null || color === undefined) {
            // color クリア: delete で undefined 化 (後方互換)
            delete item.color;
            this.saveStructure();
            return 'cleared';
        }
        // v11 セキュリティ: パレット登録済み色名のみ許可
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { NOTES_COLOR_PALETTE } = require('./notes-color-palette') as { NOTES_COLOR_PALETTE: Array<{ name: string; hex: string }> };
        if (!NOTES_COLOR_PALETTE.some((c) => c.name === color)) {
            console.warn('[notes-message-handler] Invalid color name rejected:', color);
            return 'invalid';
        }
        item.color = color;
        this.saveStructure();
        return 'set';
    }

    /**
     * v0.207.36: 指定 outliner が favorite かどうか
     */
    isFavorited(fileId: string): boolean {
        const arr = this.getStructure().favorites;
        return Array.isArray(arr) && arr.indexOf(fileId) >= 0;
    }

    /**
     * 左パネル幅を outline.note に保存
     */
    savePanelWidth(width: number): void {
        const structure = this.getStructure();
        structure.panelWidth = width;
        this.saveStructure();
    }

    /**
     * 左パネル幅を取得
     */
    getPanelWidth(): number | undefined {
        return this.getStructure().panelWidth;
    }

    /**
     * ノート共通の sidepanel md 幅を outline.note に保存
     */
    saveSidePanelWidth(width: number): void {
        const structure = this.getStructure();
        structure.sidePanelWidth = width;
        this.saveStructure();
    }

    getSidePanelWidth(): number | undefined {
        return this.getStructure().sidePanelWidth;
    }

    // ── FR-HP: 最近開いたファイル履歴（outline.note に永続化） ──
    /** history に entry を push（開いた順に積む・直前と同じものだけまとめる + 50 件トリム = D1）して保存。 */
    pushHistory(entry: HistoryEntry): void {
        const structure = this.getStructure();
        structure.history = pushHistoryEntry(structure.history, entry);
        // spec 20261211-0047 D3: この画面で記録した行を覚える（Recent に残っている行の分だけ）
        const keep = new Set<string>();
        for (const e of structure.history) {
            const k = historyRowKey(e);
            if (e === entry || this.openedHereKeys.has(k)) { keep.add(k); }
        }
        this.openedHereKeys = keep;
        this.saveStructure();
    }
    getHistory(): HistoryEntry[] {
        return this.getStructure().history || [];
    }

    /**
     * 履歴 entry の title を「現在の値」で再解決して返す（保存値は変えない・非破壊）。
     * entry.title は記録時点のスナップショットなので、その後 title/H1 を変えると stale になる。
     * webview へ送出する時にこれを通すことで、ファイル切替（再描画）タイミングで最新 title が出る。
     * 解決元（kind 別）: note-md → items[basename].title（items 外の絶対パス md は先頭 H1）、out → .out disk data.title。
     * 解決不可（ファイル無し等）は stored title/id にフォールバック。
     * spec 20261027-1142-recent-history-nav: pane を正規化（無い旧 entry は main = D2）し、開けない entry
     * （消えたファイル / 消えた folder link）に missing:true を付ける（D5: Back / Forward が飛ばす。保存はしない派生値）。
     * spec 20261211-0047-back-forward-browser-like D3: この画面で記録した行に openedHere、Fractal のビューアで見られない file
     * （対象外・50MB 超 — tryShowNoteViewer と同じ判定）に externalApp を付ける（どちらも保存しない派生値 — webview の道が使う）。
     */
    getHistoryWithFreshTitles(): HistoryEntry[] {
        const history = this.getStructure().history || [];
        return history.map((entry) => {
            let fresh: string | null = null;
            let missing = false;
            let externalApp = false;
            try {
                if (entry.kind === 'folder') {
                    // FR-RCT-01: folder link は items の現在 title（rename 追従）
                    const it = this.getStructure().items?.[entry.id] as { title?: string; folderPath?: string } | undefined;
                    if (it && it.title) { fresh = it.title; }
                    missing = !it || !NotesFileManager.isExistingDirectory(it.folderPath);
                } else if (entry.kind === 'file') {
                    // FR-RCT-02: file は保存 title（basename）のまま — 読み込み不要
                    missing = !fs.existsSync(entry.id);
                    // spec 20261211-0047 D3: 開くと OS の既定のアプリ（判定は viewer-target の唯一の判定点）
                    if (!missing) {
                        externalApp = !isViewerTarget(path.basename(entry.id)) || fs.statSync(entry.id).size > VIEWER_SIZE_LIMIT;
                    }
                } else if (entry.kind === 'canvas') {
                    // spec 20261201-1713-canvas: 台帳の title（保存のたびに中身の title から同期）→ 中身の title
                    missing = !fs.existsSync(entry.id);
                    fresh = missing ? null : this.resolveTitleForPath(entry.id);
                } else if (entry.kind === 'out') {
                    missing = !fs.existsSync(entry.id);
                    // .out の disk data.title（listFiles と同じ）
                    if (fs.existsSync(entry.id)) {
                        const data = JSON.parse(fs.readFileSync(entry.id, 'utf8'));
                        if (typeof data.title === 'string' && data.title) { fresh = data.title; }
                    }
                } else {
                    // note-md: items[basename].title（tree title の正）優先。
                    // ★reopen 2026-07-23: items に無い絶対パス md（page md / 他 note / note 外）は先頭 H1 を再解決
                    //   （page-md kind 廃止で統一。旧 page-md 分岐が持っていた live H1 解決を維持する）。
                    //   items ヒットは file 非読込（安い）。items 外のみ readFileSync。保存値 history は非破壊。
                    const id = entry.id.replace(/^.*[/\\]/, '').replace(/\.(md|out)$/i, '');
                    const item = this.getStructure().items?.[id] as { title?: string } | undefined;
                    if (item && item.title) {
                        fresh = item.title;
                    } else if (/\.md$/i.test(entry.id) && fs.existsSync(entry.id)) {
                        fresh = extractFirstH1(fs.readFileSync(entry.id, 'utf8'));
                    }
                    missing = !fs.existsSync(entry.id);
                }
            } catch { /* 解決失敗はフォールバック */ }
            // fresh が取れたらそれを、無ければ stored title（さらに無ければ id）
            const out: HistoryEntry = { ...entry, title: fresh || entry.title || entry.id, pane: historyPaneOf(entry) };
            if (missing) { out.missing = true; } else { delete out.missing; }
            if (externalApp) { out.externalApp = true; } else { delete out.externalApp; }
            if (this.openedHereKeys.has(historyRowKey(entry))) { out.openedHere = true; } else { delete out.openedHere; }
            return out;
        });
    }

    /**
     * webview へ送る structure（history の title を最新解決した非破壊 clone）。
     * notesFileListChanged を送る全経路（notes-message-handler / notesEditorProvider の 9 箇所）は
     * getStructure()/loadStructure() の生 structure ではなくこれを送ることで、
     * 履歴パネルが常に最新 title を描画する（保存値 getStructure().history は非破壊）。
     */
    getStructureForWebview(): NoteStructure {
        const structure = this.getStructure();
        // FR-FLV-02 (ADRL-0071): folder link の folderPath（絶対パス）を webview へ出さない。
        // items を浅複製し、folder item だけ folderPath を strip + broken（派生状態）を付与する。
        // 施行点はここ 1 箇所（notesFileListChanged の全送出経路が getStructureForWebview に統一済み）。
        let items = structure.items;
        let hasFolderLink = false;
        for (const item of Object.values(items)) {
            if (item.type === 'file' && item.ext === 'folder') { hasFolderLink = true; break; }
        }
        if (hasFolderLink) {
            const stripped: Record<string, NoteTreeItem> = {};
            for (const [id, item] of Object.entries(items)) {
                if (item.type === 'file' && item.ext === 'folder') {
                    const clone: NoteTreeFile & { broken?: boolean } = { ...item };
                    delete clone.folderPath;
                    clone.broken = !NotesFileManager.isExistingDirectory(item.folderPath);
                    stripped[id] = clone;
                } else {
                    stripped[id] = item;
                }
            }
            items = stripped;
        }
        return { ...structure, items, history: this.getHistoryWithFreshTitles() };
    }
    /**
     * FR-HP-03: filePath（note の md/.out）を履歴に記録する共通ヘルパ。
     * title は structure.items[id].title（human-readable）優先・無ければ basename。
     * 全 open 経路（ツリークリック / 検索ジャンプ / Today / アプリ内リンク等）から呼ぶ。
     */
    /**
     * FR-RCT-02/03: viewer 対象・外部起動 file の Recent 記録（kind='file'・title=basename）。
     * pane（D2）は呼び出し側が「開いた場所」で必ず決める（main = note 面 viewer / file タブ、side = viewer sidepanel）。
     */
    recordViewerFileHistory(absPath: string, pane: HistoryPane): void {
        if (!absPath) return;
        this.pushHistory({ kind: 'file', id: absPath, title: absPath.replace(/^.*[/\\]/, ''), ts: Date.now(), pane });
    }
    /** FR-RCT-01: folder link の Recent 記録（id = folderLinkId — 絶対パス不含 = ADRL-0071）。folder view は常にメイン。 */
    recordFolderLinkHistory(folderLinkId: string): void {
        const item = this.getStructure().items?.[folderLinkId] as { title?: string } | undefined;
        if (!item) return;
        this.pushHistory({ kind: 'folder', id: folderLinkId, title: item.title || 'Folder', ts: Date.now(), pane: 'main' });
    }
    /** FR-RCT click clamp: 絶対パスが note フォルダ or 登録済み folder link root の配下か。 */
    isUnderNoteOrFolderLinkRoots(absPath: string): boolean {
        const p = path.resolve(absPath);
        const under = (base: string) => isUnderNoteDir(p, base); // 正典再利用（QUAL-3 — 重複実装しない）
        if (under(this.mainFolderPath)) { return true; }
        const items = this.getStructure().items || {};
        for (const key of Object.keys(items)) {
            const it = items[key] as { type?: string; ext?: string; folderPath?: string };
            if (it && it.type === 'file' && it.ext === 'folder' && it.folderPath && under(it.folderPath)) { return true; }
        }
        return false;
    }
    recordFileHistory(filePath: string, pane: HistoryPane): void {
        if (!filePath) return;
        const isMd = /\.md$/i.test(filePath);
        const isOut = /\.out$/i.test(filePath);
        const isCanvas = /\.canvas$/i.test(filePath);
        if (!isMd && !isOut && !isCanvas) return;
        const id = filePath.replace(/^.*[/\\]/, '').replace(/\.(md|out|canvas)$/i, '');
        this.pushHistory({
            kind: isMd ? 'note-md' : (isCanvas ? 'canvas' : 'out'),
            id: filePath,
            title: this.resolveTitleForPath(filePath) || id,
            ts: Date.now(),
            pane, // D2: main = メインペイン / side = md sidepanel
        });
    }
    /**
     * sprint 20260724-063158 (FR-TP-04): filePath の表示 title を解決する（tab 名 / Recent 共通）。
     * 「items[basename].title 優先 → md は先頭 H1（extractFirstH1・CommonMark ATX 準拠で C#/F# を壊さない）
     *  → out は .out data.title → basename」。content を渡せば md の H1 抽出にそれを使う（disk 再読込を避ける）。
     * items 外の md（他 note / note 外）は H1、out は data.title で解決。
     */
    resolveTitleForPath(filePath: string, content?: string): string {
        if (!filePath) return '';
        const isMd = /\.md$/i.test(filePath);
        const isOut = /\.out$/i.test(filePath);
        const isCanvas = /\.canvas$/i.test(filePath);
        const id = filePath.replace(/^.*[/\\]/, '').replace(/\.(md|out|canvas)$/i, '');
        const item = this.getStructure().items?.[id] as { title?: string } | undefined;
        let title = (item && item.title) || '';
        if (!title && isCanvas) {
            // spec 20261201-1713-canvas: 台帳に無い canvas（別 note 等）は中身の title
            try {
                const parsed = parseCanvasText(typeof content === 'string' ? content : fs.readFileSync(filePath, 'utf8'));
                if (parsed.canvas && typeof parsed.canvas.title === 'string' && parsed.canvas.title) { title = parsed.canvas.title; }
            } catch { /* ignore */ }
        }
        if (!title && isMd) {
            try {
                const md = typeof content === 'string' ? content : fs.readFileSync(filePath, 'utf8');
                title = extractFirstH1(md) || '';
            } catch { /* ignore */ }
        }
        if (!title && isOut) {
            try {
                const raw = typeof content === 'string' ? content : fs.readFileSync(filePath, 'utf8');
                const data = JSON.parse(raw);
                if (typeof data.title === 'string' && data.title) { title = data.title; }
            } catch { /* ignore */ }
        }
        return title || id;
    }
    // ★reopen 2026-07-23: recordPageHistory は廃止（page md も recordFileHistory で note-md・絶対パス記録に統一）。
    saveHistoryPanelHeight(height: number): void {
        const structure = this.getStructure();
        structure.historyPanelHeight = height;
        this.saveStructure();
    }
    getHistoryPanelHeight(): number | undefined {
        return this.getStructure().historyPanelHeight;
    }
    saveHistoryPanelCollapsed(collapsed: boolean): void {
        const structure = this.getStructure();
        structure.historyPanelCollapsed = collapsed;
        this.saveStructure();
    }
    getHistoryPanelCollapsed(): boolean {
        return !!this.getStructure().historyPanelCollapsed;
    }

    /**
     * ノート共通の sidepanel TOC 幅を outline.note に保存
     */
    saveSidePanelOutlineWidth(width: number): void {
        const structure = this.getStructure();
        structure.sidePanelOutlineWidth = width;
        this.saveStructure();
    }

    getSidePanelOutlineWidth(): number | undefined {
        return this.getStructure().sidePanelOutlineWidth;
    }

    /**
     * S3バケットパスを outline.note に保存
     */
    saveS3BucketPath(bucketPath: string): void {
        const structure = this.getStructure();
        structure.s3BucketPath = bucketPath;
        this.saveStructure();
    }

    /**
     * S3バケットパスを取得
     */
    getS3BucketPath(): string | undefined {
        return this.getStructure().s3BucketPath;
    }

    /**
     * spec 20261214-0000-gdrive-sync D4: Google Drive の同期先（Fractal/<ノート> のフォルダ）を outline.note に保存（null = Drive をやめる — 同期先は
     * S3 の s3BucketPath に戻る）。outline.note は同期されるので、ほかの端末にも伝わる
     */
    saveGoogleDriveFolder(folder: { id: string; name: string } | null): void {
        const structure = this.getStructure();
        structure.googleDriveFolder = folder ? { id: folder.id, name: folder.name } : null;
        this.saveStructure();
    }

    /** Google Drive の同期先（無い・やめた = undefined） */
    getGoogleDriveFolder(): { id: string; name: string } | undefined {
        const v = this.getStructure().googleDriveFolder;
        return v && typeof v.id === 'string' && v.id ? { id: v.id, name: typeof v.name === 'string' ? v.name : '' } : undefined;
    }

    /**
     * FR-NT-01/02: note フォルダ全体のタイトル。
     * 表示用 getNoteTitle は未設定時にフォルダ名 (basename) へフォールバック。
     * getRawNoteTitle は保存値そのもの (未設定なら undefined)。
     */
    getNoteTitle(): string {
        const t = this.getStructure().noteTitle;
        return (t && t.trim()) ? t.trim() : path.basename(this.mainFolderPath);
    }

    getRawNoteTitle(): string | undefined {
        return this.getStructure().noteTitle;
    }

    /**
     * note タイトルを outline.note に保存。空文字で確定するとクリア (= フォルダ名表示に戻る)。
     */
    setNoteTitle(title: string): void {
        const structure = this.getStructure();
        const v = (title || '').trim();
        if (v) {
            structure.noteTitle = v;
        } else {
            delete structure.noteTitle;
        }
        this.saveStructure();
    }

    /**
     * 現在の構造を取得（ロード済みならキャッシュ利用）
     */
    getStructure(): NoteStructure {
        return this.structure || this.loadStructure();
    }

    /**
     * フォルダ作成
     * afterId 指定時は、その兄弟リストにおいて afterId の直後に挿入する。
     * afterId が見つからない、または指定なしの場合は parentId 配下の先頭に挿入する。
     */
    createFolder(title: string, parentId?: string | null, afterId?: string | null): NoteStructure {
        const structure = this.getStructure();
        const id = NotesFileManager.generateItemId();
        structure.items[id] = { type: 'folder', id, title, childIds: [], collapsed: false };

        const siblings = parentId && structure.items[parentId]?.type === 'folder'
            ? (structure.items[parentId] as NoteTreeFolder).childIds
            : structure.rootIds;

        const insertIdx = afterId ? siblings.indexOf(afterId) : -1;
        if (insertIdx !== -1) {
            siblings.splice(insertIdx + 1, 0, id);
        } else {
            siblings.unshift(id);
        }

        this.saveStructure();
        return structure;
    }

    /**
     * フォルダ削除（中身は親レベルに移動）
     */
    deleteFolder(folderId: string): NoteStructure {
        const structure = this.getStructure();
        const folder = structure.items[folderId];
        if (!folder || folder.type !== 'folder') return structure;

        this.removeItemFromStructure(structure, folderId);
        this.saveStructure();
        return structure;
    }

    /**
     * フォルダ名変更
     */
    renameFolder(folderId: string, newTitle: string): NoteStructure {
        const structure = this.getStructure();
        const folder = structure.items[folderId];
        if (folder && folder.type === 'folder') {
            folder.title = newTitle;
            this.saveStructure();
        }
        return structure;
    }

    /**
     * フォルダの展開/折りたたみ切替
     */
    toggleFolderCollapsed(folderId: string): NoteStructure {
        const structure = this.getStructure();
        const folder = structure.items[folderId];
        if (folder && folder.type === 'folder') {
            folder.collapsed = !folder.collapsed;
            this.saveStructure();
        }
        return structure;
    }

    /**
     * アイテム移動（D&D）
     * @param itemId 移動するアイテム
     * @param targetParentId 移動先の親フォルダID（null=ルート）
     * @param index 挿入位置
     */
    moveItem(itemId: string, targetParentId: string | null, index: number): NoteStructure {
        const structure = this.getStructure();
        if (!structure.items[itemId]) return structure;

        // 循環参照チェック: 自分自身の中 / 自身の子孫に移動しない
        // （`targetParentId === itemId` = 自己ネスト。これを欠くと親/rootIds から外れて
        //  自分の childIds に入り、**root からも親からも辿れない**状態が saveStructure() で
        //  永続化される = 不可逆データ消失。`moveItems` は同じ形のガードを既に持つ
        //  — B-3 / NFR-FDP-03 / INV-1・TASK-01）
        if (targetParentId && (targetParentId === itemId || this.isDescendant(structure, itemId, targetParentId))) {
            return structure;
        }

        // 現在の親から除去
        const currentParentId = this.findParentId(structure, itemId);
        if (currentParentId) {
            const parent = structure.items[currentParentId] as NoteTreeFolder;
            const idx = parent.childIds.indexOf(itemId);
            if (idx !== -1) parent.childIds.splice(idx, 1);
        } else {
            const idx = structure.rootIds.indexOf(itemId);
            if (idx !== -1) structure.rootIds.splice(idx, 1);
        }

        // 新しい親に挿入
        if (targetParentId && structure.items[targetParentId]?.type === 'folder') {
            const parent = structure.items[targetParentId] as NoteTreeFolder;
            const safeIndex = Math.min(index, parent.childIds.length);
            parent.childIds.splice(safeIndex, 0, itemId);
        } else {
            const safeIndex = Math.min(index, structure.rootIds.length);
            structure.rootIds.splice(safeIndex, 0, itemId);
        }

        this.saveStructure();
        return structure;
    }

    /**
     * FR-MSEL-05 (TASK-87): ツリー**内**の複数選択移動を 1 回で適用する。
     *
     * `moveItem` を N 回呼ばない理由:
     *   1. 1 回ごとに `saveStructure()` + postback が走り、webview 側の index 計算（呼び出し時点の
     *      兄弟配列が前提）が 2 件目以降で崩れる
     *   2. 「移動元を抜く」と挿入位置がずれるため、index を持ち回ると N 件目が 1 つずつずれる
     *   → **挿入位置は index ではなく anchor（index の位置に居た非移動 item の id）で覚える**。
     *      全件を抜いた後に anchor の現在位置へ順序を保って差し込む。index は「抜く前の兄弟配列上の
     *      位置」で受ける（webview は単一移動用の -1 調整を掛けずに渡す）。
     *
     * 除外規則（`moveItem` と同じ意味論を id ごとに適用）:
     *   - 存在しない id / 重複はスキップ
     *   - 自分自身の中 / 自分の子孫の中へは動かさない（フォルダの循環）
     *   - 呼び出し側（webview）が祖先も選択されている子孫を落としているので、ここでは順序のみ保つ
     */
    moveItems(itemIds: string[], targetParentId: string | null, index: number): NoteStructure {
        const structure = this.getStructure();
        const uniq = (itemIds || []).filter((id, i, arr) => !!structure.items[id] && arr.indexOf(id) === i);
        const moving = uniq.filter(
            id => !(targetParentId && (targetParentId === id || this.isDescendant(structure, id, targetParentId)))
        );
        if (moving.length === 0) return structure;

        const movingSet = new Set(moving);
        const dstIsFolder = !!(targetParentId && structure.items[targetParentId]?.type === 'folder');
        const dstArray = (): string[] =>
            dstIsFolder ? (structure.items[targetParentId!] as NoteTreeFolder).childIds : structure.rootIds;

        // 挿入位置を anchor（= index 位置以降で最初の「移動しない」item）で覚える。
        // 見つからなければ末尾追加。選択集合の上に落とされた場合もここで自然に後ろへ送られる。
        const before = dstArray();
        let anchor: string | null = null;
        for (let i = Math.max(0, Math.min(index, before.length)); i < before.length; i++) {
            if (!movingSet.has(before[i])) { anchor = before[i]; break; }
        }

        // 現在の親から全件を抜く（フォルダは子を連れたまま = `moveItem` と同じ）
        for (const id of moving) {
            const curParentId = this.findParentId(structure, id);
            if (curParentId) {
                const parent = structure.items[curParentId] as NoteTreeFolder;
                const at = parent.childIds.indexOf(id);
                if (at !== -1) parent.childIds.splice(at, 1);
            } else {
                const at = structure.rootIds.indexOf(id);
                if (at !== -1) structure.rootIds.splice(at, 1);
            }
        }

        const arr = dstArray();
        let insertAt = anchor ? arr.indexOf(anchor) : arr.length;
        if (insertAt < 0) insertAt = arr.length;
        arr.splice(insertAt, 0, ...moving);

        this.saveStructure();
        return structure;
    }

    /**
     * itemId が targetId の子孫かどうか判定（循環参照防止）
     */
    private isDescendant(structure: NoteStructure, ancestorId: string, targetId: string): boolean {
        const item = structure.items[ancestorId];
        if (!item || item.type !== 'folder') return false;

        const stack = [...item.childIds];
        while (stack.length > 0) {
            const id = stack.pop()!;
            if (id === targetId) return true;
            const child = structure.items[id];
            if (child && child.type === 'folder') {
                stack.push(...child.childIds);
            }
        }
        return false;
    }

    // ── 既存ファイル操作（.note同期付き） ──

    /**
     * メインフォルダ内の .out ファイル一覧を返す
     * 各ファイルのJSON内 title を読み取って表示名とする
     */
    listFiles(): NotesFileEntry[] {
        try {
            const entries = fs.readdirSync(this.mainFolderPath);
            const result: NotesFileEntry[] = [];
            // .out ファイル
            for (const entry of entries) {
                if (!entry.endsWith('.out')) continue;
                const filePath = path.join(this.mainFolderPath, entry);
                const stat = fs.statSync(filePath);
                if (!stat.isFile()) continue;
                const id = entry.replace(/\.out$/, '');
                let title = 'Untitled';
                try {
                    const content = fs.readFileSync(filePath, 'utf8');
                    const data = JSON.parse(content);
                    if (data.title) title = data.title;
                } catch {
                    // JSON parse failure — use default title
                }
                result.push({ filePath, title, id, kind: 'out' });
            }
            // v0.207.82: .md ファイル — _notes_md/ 直下から、outline.note 構造に登録された ID のみ列挙 (フラット化)
            const structure = this.getStructure();
            const mdRoot = this.getMdRootDirPath();
            if (fs.existsSync(mdRoot)) {
                for (const entry of fs.readdirSync(mdRoot)) {
                    if (!entry.endsWith('.md')) continue;
                    const id = entry.replace(/\.md$/, '');
                    const item = structure.items[id];
                    if (!item || item.type !== 'file' || item.ext !== 'md') continue;
                    const filePath = path.join(mdRoot, entry);
                    try {
                        if (!fs.statSync(filePath).isFile()) continue;
                    } catch { continue; }
                    result.push({ filePath, title: item.title || id, id, kind: 'md' });
                }
            }
            // spec 20261201-1713-canvas: canvas（ext:'canvas'）を登録ベースで列挙（実体が無いものは出さない）。
            //   title は台帳（syncStructureWithDisk と保存のたびに中身の title から同期）
            for (const [id, item] of Object.entries(structure.items)) {
                if (item.type !== 'file' || item.ext !== 'canvas') continue;
                const filePath = this.getCanvasFilePath(id);
                if (!filePath || !fs.existsSync(filePath)) continue;
                result.push({ filePath, title: item.title || id, id, kind: 'canvas' });
            }
            // FR-TF §3: tree file item（ext:'file'）を登録ベースで列挙（files/ 全 walk はしない）。
            //   実体が存在するものだけ列挙（実体欠損 item は非列挙）。
            for (const [id, item] of Object.entries(structure.items)) {
                if (item.type !== 'file' || item.ext !== 'file') continue;
                const filePath = this.getTreeFilePath(id);
                if (!filePath || !fs.existsSync(filePath)) continue;
                result.push({ filePath, title: item.title || id, id, kind: 'file' });
            }
            // FR-FLV-03: folder link を登録ベースで列挙。file と真逆に**実体不在でも列挙**し
            //   broken フラグで表示させる（リンク切れ → 再指定の導線）。filePath は空
            //  （絶対パスを webview へ出さない — ADRL-0071 / NFR-TF-02 拡張適用）。
            for (const [id, item] of Object.entries(structure.items)) {
                if (item.type !== 'file' || item.ext !== 'folder') continue;
                result.push({
                    filePath: '',
                    title: item.title || id,
                    id,
                    kind: 'folder',
                    broken: !NotesFileManager.isExistingDirectory(item.folderPath),
                });
            }
            // AC-5 前方互換: この版が知らない種類（isKnownTreeFileExt が false）は列挙しない = ツリーに出さない
            //（台帳には残す — syncStructureWithDisk は消さない。新しい版で開けば元の場所にある）
            result.sort((a, b) => a.title.localeCompare(b.title));
            return result;
        } catch (e) {
            console.error('[NotesFileManager] listFiles error:', e);
            return [];
        }
    }

    /**
     * .out / .md ファイルを開いて中身を返す
     * .out → JSON 文字列 (parseable)
     * .md  → raw markdown text
     * currentFilePathを更新する
     */
    openFile(filePath: string): string | null {
        try {
            const content = fs.readFileSync(filePath, 'utf8');
            if (filePath.endsWith('.md')) {
                // Markdown: validate only existence, no JSON parse
            } else if (filePath.endsWith('.canvas')) {
                // spec 20261201-1713-canvas D6: 壊れた JSON でも開く（webview が「開けません」を出し、上書きしない）。
                // 中身の検査は canvas-model（webview）が行う。ここで落とすと何も出ずに開かなくなる
            } else {
                JSON.parse(content); // validate
            }
            this.currentFilePath = filePath;
            this.isDirty = false;
            this.lastJsonString = content;
            this.outDiskBase = content; // AC-6: 開いた中身が基準
            if (filePath.endsWith('.canvas')) { this.setCanvasLedger(path.resolve(filePath), content); } // D6: ledger
            this.fileChangeId++;
            this.lastOpenError = null;
            return content;
        } catch (e) {
            // TASK-77 / FR-OPF-01: 理由を保持して呼び出し側がユーザーへ提示できるようにする
            this.lastOpenError = e instanceof Error ? e.message : String(e);
            console.error('[NotesFileManager] openFile error:', e);
            return null;
        }
    }

    /**
     * 直近の openFile() 失敗理由を返す（成功後・未実行なら null）。
     * TASK-77 / FR-OPF-01: 無言失敗をやめるための理由取得口。
     */
    getLastOpenError(): string | null {
        return this.lastOpenError;
    }

    /**
     * デバウンス付き保存 (1秒後に書き込み)
     */
    saveCurrentFile(jsonString: string): void {
        // spec 20261201-1713-canvas D6: canvas は saveCanvasFile（パス指定・中身を検査）だけで書く。
        // 開いている canvas に outliner の syncData（古い .out の中身）が流れても上書きしない
        if (this.currentFilePath && this.currentFilePath.endsWith('.canvas')) {
            console.warn('[NotesFileManager] saveCurrentFile ignored for canvas:', this.currentFilePath);
            return;
        }
        // v0.207.39: 診断 log — 誰が saveCurrentFile を呼んだか
        console.log('[NotesFileManager] saveCurrentFile size=', jsonString.length, 'B at', new Date().toISOString(), 'stack:', new Error().stack);
        this.lastJsonString = jsonString;
        this.isDirty = true;

        if (this.saveTimer) {
            clearTimeout(this.saveTimer);
        }
        this.saveTimer = setTimeout(() => {
            this.saveTimer = null;
            this._writeFile(jsonString);
        }, NotesFileManager.SAVE_DEBOUNCE_MS);
    }

    /**
     * outliner (.out) の title 変更を tree（items[id].title）へ即反映する。
     * syncData で受け取った .out JSON から data.title を抽出し、現在の tree title と
     * 異なれば items[id].title を更新して true を返す（呼び出し側が sendFileList で再描画）。
     * md の syncTitleFromH1 と対称の「.out title → tree」経路。反映なしなら false。
     * 対象は現在開いている .out（currentFilePath）のみ。
     */
    syncOutTitleToTree(jsonString: string): boolean {
        const cur = this.currentFilePath;
        if (!cur || !cur.endsWith('.out')) { return false; }
        let title: unknown;
        try {
            title = JSON.parse(jsonString).title;
        } catch {
            return false;
        }
        if (typeof title !== 'string') { return false; }
        const id = path.basename(cur, '.out');
        const structure = this.getStructure();
        const item = structure.items[id];
        if (!item || item.type !== 'file') { return false; }
        if (item.title === title) { return false; } // 冪等
        item.title = title;
        this.saveStructure();
        // ★1テンポ遅れバグの真因修正: file panel の main tree は fileList（listFiles() = .out の
        // disk data.title を readFileSync で読む）から title を表示し、items[id].title は使わない。
        // saveCurrentFile は 1000ms debounce のため、この時点で disk はまだ旧 title。
        // pending 保存を即 flush して disk に新 title を書き、直後の listFiles() が新 title を読めるようにする。
        // （別ファイル click で反映されていたのは、切替時の flush で disk が更新されていたため）
        this.flushSave();
        return true;
    }

    /**
     * 即座に保存 (ウィンドウ閉じ時等)
     */
    saveCurrentFileImmediate(jsonString?: string): void {
        const toSave = jsonString || this.lastJsonString;
        if (this.saveTimer) {
            clearTimeout(this.saveTimer);
            this.saveTimer = null;
        }
        if (toSave) {
            this._writeFile(toSave);
        }
    }

    /**
     * デバウンスタイマーをフラッシュ (保存待ちがあれば即実行)
     */
    flushSave(): void {
        if (this.saveTimer && this.lastJsonString) {
            clearTimeout(this.saveTimer);
            this.saveTimer = null;
            this._writeFile(this.lastJsonString);
        }
    }

    private _writeFile(jsonString: string): void {
        if (!this.currentFilePath) return;
        // spec 20261201-1713-canvas D6: canvas はここで書かない（saveCanvasFile だけ。lastJsonString は開いたときの古い中身）
        if (this.currentFilePath.endsWith('.canvas')) return;
        // BUG FIX: 内容が disk と byte 一致なら書かない (mtime 不変を保証)
        // outliner-toolbar-s3-sync の sync 判定が mtime に依存するため、内容変更なしの
        // wasteful 書込で mtime が NOW に更新されると、別マシンで真に編集された S3 側より
        // local が新しく見えて誤って upload してしまう。
        // 注意: byte 比較のみ。semantic equal (parse + deep equal) は採用しない。
        // 「内容が違うのに skip して local の更新漏れが起きる」リスクを避けるため。
        // formatting 差で毎回 write する場合は、上位の sync 経路 (preFlushLocalInfo + 毎回確認 dialog) で safety net を取る。
        let existing: string | null = null;
        try {
            existing = fs.readFileSync(this.currentFilePath, 'utf8');
            if (existing === jsonString) {
                this.isDirty = false;
                this.outDiskBase = existing;
                return;
            }
        } catch {
            // disk に未存在 (新規ファイル等) → そのまま書く
        }
        // AC-6（D3 拡張機能側）: 書く直前の版の確認。disk が基準（最後に読んだ / 書いた中身）から
        // 変わっていれば自分以外（MCP 等）が書いた = まだ取り込んでいない外部変更がある。
        // 古いモデルで丸ごと上書きせず、disk の最新に UI の変更を重ねて書き、合成結果を webview に知らせる
        // （watcher の取りこぼし・isWriting 窓に来た外部書き込みもここで拾える）。
        let mergedEvent: ExternalOutChange | null = null;
        if (existing !== null && this.outDiskBase !== null && existing !== this.outDiskBase
            && this.currentFilePath.endsWith('.out')) {
            const m = externalMerge.mergeOutJson(this.outDiskBase, jsonString, existing);
            if (m) {
                console.log('[NotesFileManager] .out changed externally before save — merged (AC-6) conflicts=', m.conflicts.length);
                mergedEvent = { data: m.data, content: m.json, base: jsonString, fileChangeId: 0 };
                jsonString = m.json;
            }
        }
        try {
            this.isWriting = true;
            // v0.207.39: 診断 log
            const stack = new Error().stack;
            console.log('[NotesFileManager] _writeFile to', this.currentFilePath, 'size=', jsonString.length, 'B at', new Date().toISOString());
            console.log('[NotesFileManager] _writeFile stack:', stack);
            fs.writeFileSync(this.currentFilePath, jsonString, 'utf8');
            this.outDiskBase = jsonString;
            this.isDirty = false;
            if (mergedEvent) {
                this.lastJsonString = jsonString;
                // stale な syncData（合成前の古いモデル）を handler で落とすため fileChangeId を進める
                this.fileChangeId++;
                mergedEvent.fileChangeId = this.fileChangeId;
                this.emitExternalOutChange(mergedEvent);
            }
            // FileSystemWatcherの発火タイミングを考慮し、遅延でフラグをリセット
            if (this.isWritingTimer) clearTimeout(this.isWritingTimer);
            this.isWritingTimer = setTimeout(() => {
                this.isWriting = false;
                this.isWritingTimer = null;
            }, 300);
        } catch (e) {
            this.isWriting = false;
            console.error('[NotesFileManager] write error:', e);
        }
    }

    /** AC-6: 外部変更を webview へ知らせる口を登録する（provider が panel ごとに 1 つ） */
    setExternalOutChangeListener(listener: ((ev: ExternalOutChange) => void) | null): void {
        this.externalOutListener = listener;
    }

    private emitExternalOutChange(ev: ExternalOutChange): void {
        try {
            this.externalOutListener?.(ev);
        } catch (e) {
            console.error('[NotesFileManager] externalOutListener error:', e);
        }
    }

    /**
     * AC-6: 今開いている .out の外部変更の照合（watcher から呼ぶ。ADRL-0045 の保留照合）。
     * - isWriting の時間窓では判定しない。disk の中身を基準（自分が最後に読んだ / 書いた中身）と比べ、
     *   同じなら自分の書き込みのはね返り（null）、違えば外部変更として取り込む。
     * - まだ disk に書いていない UI の変更（debounce 中）があれば、disk の最新に重ねて書く（3-way）。
     * - fileChangeId を進めて通知する（合成前の古い syncData は handler の stale 判定で落ちる）。
     * webview は base（取り込む内容が何に対する変更か）を使い、画面の未送信の編集と 3-way で合成する。
     */
    reconcileExternalOutChange(): ExternalOutChange | null {
        const cur = this.currentFilePath;
        if (!cur || !cur.endsWith('.out')) return null;
        let disk: string;
        try { disk = fs.readFileSync(cur, 'utf8'); } catch { return null; }
        if (disk === this.outDiskBase) return null;
        try { JSON.parse(disk); } catch { return null; } // 書きかけ等は次のイベントを待つ
        let content = disk;
        let webviewBase: string | null = this.outDiskBase;
        if (this.saveTimer && this.isDirty && this.lastJsonString !== null && this.outDiskBase !== null) {
            // UI の変更が書き込み待ち: 捨てずに disk の最新へ重ねる
            clearTimeout(this.saveTimer);
            this.saveTimer = null;
            const m = externalMerge.mergeOutJson(this.outDiskBase, this.lastJsonString, disk);
            webviewBase = this.lastJsonString;
            if (m && m.json !== disk) {
                content = m.json;
                try {
                    this.isWriting = true;
                    fs.writeFileSync(cur, content, 'utf8');
                    if (this.isWritingTimer) clearTimeout(this.isWritingTimer);
                    this.isWritingTimer = setTimeout(() => { this.isWriting = false; this.isWritingTimer = null; }, 300);
                } catch (e) {
                    this.isWriting = false;
                    console.error('[NotesFileManager] reconcile write error:', e);
                    content = disk;
                }
            }
        }
        this.outDiskBase = content;
        this.lastJsonString = content;
        this.isDirty = false;
        this.fileChangeId++;
        let data: Record<string, unknown>;
        try { data = JSON.parse(content); } catch { return null; }
        const ev: ExternalOutChange = { data, content, base: webviewBase, fileChangeId: this.fileChangeId };
        this.emitExternalOutChange(ev);
        return ev;
    }

    /**
     * pageDir解決: JSON内のpageDirフィールドを優先、なければデフォルト ./pages
     */
    /**
     * .out JSON ヒント（pageDir/imageDir/fileDir）を outJsonData or currentFilePath から取り出す
     */
    private readOutHints(outJsonData?: Record<string, unknown>): flatLayout.OutDirHints {
        if (outJsonData) {
            return {
                pageDir: outJsonData.pageDir as string | undefined,
                imageDir: outJsonData.imageDir as string | undefined,
                fileDir: outJsonData.fileDir as string | undefined,
            };
        }
        if (this.currentFilePath) {
            try {
                const data = JSON.parse(fs.readFileSync(this.currentFilePath, 'utf8'));
                return { pageDir: data.pageDir, imageDir: data.imageDir, fileDir: data.fileDir };
            } catch { /* fallthrough */ }
        }
        return {};
    }

    // notes-flat-storage (2026-07-07): .out ページ/画像/添付のパスは flat-layout に一元化。
    // md=basedir 直下、images/files=共有サブフォルダ。currentFilePath があれば outFile 基準。
    getPagesDirPath(outJsonData?: Record<string, unknown>): string {
        return flatLayout.resolvePagesDir(this.currentFilePath ?? null, this.mainFolderPath, this.readOutHints(outJsonData));
    }

    /**
     * ページファイルのフルパスを返す
     */
    getPageFilePath(pageId: string, outJsonData?: Record<string, unknown>): string {
        return flatLayout.resolvePageFilePath(this.currentFilePath ?? null, pageId, this.mainFolderPath, this.readOutHints(outJsonData));
    }

    /**
     * fileDir解決: 共有 files/ (flat-layout)
     */
    getFileDirPath(outJsonData?: Record<string, unknown>): string {
        return flatLayout.resolveFilesDir(this.currentFilePath ?? null, this.mainFolderPath, this.readOutHints(outJsonData));
    }

    /**
     * ★HIGH-1: .out 画像 dir の共有 builder（Notes provider のインライン導出を集約）。
     * 共有 <basedir>/images。currentFilePath があれば outFile 基準。
     */
    getOutlinerImageDirPath(outJsonData?: Record<string, unknown>): string {
        return flatLayout.resolveImagesDir(this.currentFilePath ?? null, this.mainFolderPath, this.readOutHints(outJsonData));
    }

    /**
     * ★HIGH-1: .out 添付 dir の共有 builder（getFileDirPath の別名。明示的に対称化）。
     */
    getOutlinerFileDirPath(outJsonData?: Record<string, unknown>): string {
        return flatLayout.resolveFilesDir(this.currentFilePath ?? null, this.mainFolderPath, this.readOutHints(outJsonData));
    }

    /**
     * 一意のアウトラインIDを生成
     */
    static generateOutlineId(): string {
        return Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    }

    /**
     * 新規 .out ファイルを作成しファイルパスを返す
     * ページフォルダも同時に作成、.note構造にも追加
     * afterId 指定時は、その兄弟リストにおいて afterId の直後に挿入する。
     */
    createFile(title: string, parentId?: string | null, afterId?: string | null): string {
        const id = NotesFileManager.generateOutlineId();
        const filePath = path.join(this.mainFolderPath, `${id}.out`);

        const firstNodeId = 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
        // notes-flat-storage (2026-07-07): 新規 .out は flat 規約。
        // md=basedir(=mainFolder) 直下、images/files=共有。per-<id>/ フォルダは作らない。
        const data = {
            title: title || 'Untitled',
            pageDir: flatLayout.FLAT_OUT_HINTS.pageDir,
            imageDir: flatLayout.FLAT_OUT_HINTS.imageDir,
            fileDir: flatLayout.FLAT_OUT_HINTS.fileDir,
            rootIds: [firstNodeId],
            // 空の 1 行目。形は outliner-model.js の addNode が作るノードと同じ（children で親子。旧 childIds は
            // OutlinerModel が「旧形式」として捨てるので書かない — test/unit/new-out-format.spec.ts が番人）
            nodes: {
                [firstNodeId]: {
                    id: firstNodeId,
                    parentId: null,
                    children: [],
                    text: '',
                    tags: [],
                    isPage: false,
                    pageId: null,
                    collapsed: false,
                    checked: null,
                    subtext: '',
                    images: [],
                    filePath: null,
                },
            } as Record<string, unknown>,
        };

        fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
        // 共有 dir はページ/画像追加時に必要に応じて作成される（ここでは per-<id>/ を作らない）。

        // .note 構造に追加
        const structure = this.getStructure();
        structure.items[id] = { type: 'file', id, title: title || 'Untitled' };

        const siblings = parentId && structure.items[parentId]?.type === 'folder'
            ? (structure.items[parentId] as NoteTreeFolder).childIds
            : structure.rootIds;
        const insertIdx = afterId ? siblings.indexOf(afterId) : -1;
        if (insertIdx !== -1) {
            siblings.splice(insertIdx + 1, 0, id);
        } else {
            siblings.unshift(id);
        }

        this.saveStructure();

        return filePath;
    }

    /**
     * FR-MV-01/02: この note の item (file: .out or .md) を別 note フォルダへ物理移動し、
     * 移動先 outline.note の rootIds 先頭に登録する。フォルダ item は対象外 (file のみ)。
     *
     * - .out: `<src>/<id>.out` + pageDir `<src>/<id>/`（pages/assets 丸ごと）を dst へ移動。
     * - .md : `<src>/_notes_md/<id>.md` + その md が参照する images/files を dst の `_notes_md/` へ移動。
     * - id が dst で衝突する場合は dst 用に採番し直す（ファイル名・pageDir・構造 id を一貫更新）。
     * - copy→検証→元削除の順で、途中失敗時は dst の部分コピーを cleanup（NFR-03）。消すのはこの移動で dst に新しくできたものだけ
     *   （前からあった dst のファイルは消さない — spec 20261119-1746 data-safety F1）。
     * - spec 20261119-1746-html-asset-import: 運ぶ HTML（tree file item・md の 📎・.out の node の添付）は参照先も運ぶ。
     *   .out は node の添付（filePath）と画像も運ぶ（D10）。元の資産は、ほかの item・HTML が使わないものだけ消す（D5）
     * - node の添付・画像と HTML（と参照先）は移動先の名前と重ならない名前（-N）で運び、移動先の .out の node・md のリンクを書き換える
     *   （移動先の同じ名前のファイルは上書きしない — data-safety F1）。参照先を全部は運べなかった HTML は元に残す（コピー扱い — F4）
     *
     * @param opts.htmlResults 運んだ HTML の結果を積む（呼ぶ側が notifyHtmlAssetResults で 1 回知らせる）
     * @param opts.report 元の後始末の結果を積む（spec 20261207-1323: 残したもの・ゴミ箱へ移せなかったもの・数えきれなかった理由 —
     *   呼ぶ側が知らせる）。元の後始末は正典 census（notes-asset-mover.cleanupSources）で数え、消すのは OS のゴミ箱だけ（D1 / D4 / D6）
     * @returns 移動先での新 id（成功時）/ null（対象が file でない・存在しない等）。元をゴミ箱へ移せなかったときも新 id
     *   （移動先の写しはある。元は台帳ごと残る — report.subjectKept）
     */
    async moveFileItemToOtherNote(
        itemId: string,
        dstFolderPath: string,
        opts?: { htmlResults?: HtmlCarryResult[]; report?: assetMover.SourceCleanupReport },
    ): Promise<string | null> {
        // spec 20261207-1323 D6: 保存待ちの .out を先に書き出す（写しに最新の中身を入れ、後始末は最新の参照で数える）
        this.flushSave();
        const structure = this.getStructure();
        const item = structure.items[itemId];
        if (!item || item.type !== 'file') { return null; }
        const report = opts?.report ?? assetMover.emptyCleanupReport();
        // FR-TF §5 / §2 :1124: 明示 3 値化。tree file item（ext:'file'）は専用経路へ分岐し、
        //   .md/.out closure 機構に載せない（else-out に落とすと <src>/<uuid>.out が無く copy されず、
        //   dst に実体なし item が登録される回帰 = TC-TF-17 counterfactual）。
        if (item.ext === 'file') {
            return this._moveTreeFileToOtherNote(itemId, item, dstFolderPath, opts?.htmlResults, report);
        }
        // FR-FLV (data-model §5 #4): folder link は Move Other Note 対象外（UI 非表示 + host 直叩き防御）。
        //   else-out に落とすと <src>/<id>.out が無いのに .out 複製経路へ流れる（TC-FLV-18 counterfactual）。
        if (item.ext === 'folder') { return null; }
        // spec 20261201-1713-canvas D5: canvas は画像を運ぶ専用経路（.out の page / closure 機構に載せない）
        if (item.ext === 'canvas') { return this._moveCanvasToOtherNote(itemId, item, dstFolderPath, report); }
        // AC-5 前方互換: この版が知らない種類は動かさない（.out の経路に流すと実体を置いたまま台帳だけ動く）
        if (!isKnownTreeFileExt(item.ext)) { return null; }
        const ext: 'out' | 'md' = item.ext === 'md' ? 'md' : 'out';

        const dstFm = new NotesFileManager(dstFolderPath);
        const dstStructure = dstFm.getStructure();
        // id 衝突なら dst 用に採番
        let newId = itemId;
        if (dstStructure.items[newId]) {
            newId = NotesFileManager.generateOutlineId();
        }

        // コピー対象 (src 絶対パス → dst 絶対パス) を収集
        const copies: Array<{ src: string; dst: string; recursive: boolean }> = [];
        // spec 20261119-1746: note の共有の画像・添付フォルダ（運ぶ資産・消してよい候補の範囲。D10 / N18）
        const sharedDirs = this._sharedAssetDirs();
        // move-other-note-recursive-md: md 再帰移動の状態（.md / .out(flat) 両分岐が plan から充填）
        // closure md を元から消すか残すか（copy-fallback）は、写したあとの後始末で正典 census が決める（spec 20261207-1323 CEN-06）
        let mdClosureIdMap = new Map<string, string>();     // srcMdAbs → dst 新 id（起点 + closure）
        let mdClosureItemIds: { srcId: string; newId: string; title: string }[] = []; // dst 登録する md item
        // md-move-link-recursion-unify (scope1): .md / .out(flat) 両方で closure 本文書換・cleanup を行うフラグ。
        let hasMdClosurePlan = false;
        // notes-flat-storage (2026-07-07): flat .out は per-id フォルダを持たない。
        // page md は Note 直下、images/files は共有。フラットかどうかを .out の pageDir で判定。
        let outIsFlat = false;
        // spec 20261119-1746 D10: .out の node の添付・画像（下のコピーで移動先の名前と重ならない名前にする — data-safety F1）
        let nodeAssets: string[] = [];
        const srcOutPath = path.join(this.mainFolderPath, `${itemId}.out`);
        if (ext === 'out') {
            copies.push({ src: srcOutPath, dst: path.join(dstFolderPath, `${newId}.out`), recursive: false });
            const srcPageDir = path.join(this.mainFolderPath, itemId);
            if (fs.existsSync(srcPageDir)) {
                // legacy per-id フォルダ: 丸ごと移動
                copies.push({ src: srcPageDir, dst: path.join(dstFolderPath, newId), recursive: true });
            } else {
                // flat: page md（Note 直下）を起点として .md 分岐と同じ closure 機構に載せる。
                // md-move-link-recursion-unify (scope1): substring 収集を廃止し、page md の md-link 先を再帰移動。
                outIsFlat = true;
                try {
                    const outData = JSON.parse(fs.readFileSync(srcOutPath, 'utf8'));
                    const nodes = (outData.nodes || {}) as Record<string, { isPage?: boolean; pageId?: string }>;
                    // 起点 = 各 page md。★pageId 維持で copies 追加 + rootIdMap 構築（呼び出し側の責務）
                    const rootIdMap = new Map<string, string>();
                    for (const n of Object.values(nodes)) {
                        if (!n.isPage || !n.pageId) { continue; }
                        const p = path.join(this.mainFolderPath, `${n.pageId}.md`);
                        if (!fs.existsSync(p)) { continue; }
                        copies.push({ src: p, dst: path.join(dstFolderPath, `${n.pageId}.md`), recursive: false }); // pageId 維持
                        rootIdMap.set(path.resolve(p), n.pageId); // 起点 dst id = 元 pageId
                    }
                    if (rootIdMap.size > 0) {
                        const plan = this._planMdRecursiveMove({
                            rootIdMap, srcMdRoot: this.getMdRootDirPath(),
                            dstFm, dstStructure, structure,
                            reservedIds: new Set<string>([newId, ...rootIdMap.values()]),
                        });
                        for (const c of plan.closureCopies) { copies.push(c); } // ★closure 分だけ取り込む（起点は上で追加済み）
                        mdClosureIdMap = plan.mdClosureIdMap;
                        mdClosureItemIds = plan.mdClosureItemIds;
                        hasMdClosurePlan = true;
                    }
                    // spec 20261119-1746 D10: node の添付（filePath）と画像（images[]）も運ぶ（今までは運ばず元に孤児が残っていた）。
                    // 同じ名前の計画（cpSync）には乗せない（移動先の同じ名前のファイルを上書きする — data-safety F1）。
                    // 下のコピーで -N にして、移動先の .out の node を書き換える。元の後始末は下の候補に足す
                    nodeAssets = this._outNodeAssetPaths(outData, sharedDirs);
                } catch { /* .out 読めなければ本体だけ移動 */ }
            }
        } else {
            // move-other-note-recursive-md / md-move-link-recursion-unify (scope1):
            // 移動する md が参照する自note内 md を再帰移動。起点 copies + 起点 seed は呼び出し側に残し、
            // closure 収集・move/copy 判定・asset 収集は共通ヘルパ _planMdRecursiveMove に委譲する。
            const srcMd = this.getMdFilePath(itemId);
            // 起点 md（新 id で dst へ）= 呼び出し側で copies 追加
            copies.push({ src: srcMd, dst: dstFm.getMdFilePath(newId), recursive: false });
            const rootIdMap = new Map<string, string>([[path.resolve(srcMd), newId]]); // 起点 seed
            const plan = this._planMdRecursiveMove({
                rootIdMap, srcMdRoot: this.getMdRootDirPath(),
                dstFm, dstStructure, structure, reservedIds: new Set<string>([newId]),
            });
            for (const c of plan.closureCopies) { copies.push(c); } // closure md 本体 + そのアセット
            mdClosureIdMap = plan.mdClosureIdMap;
            mdClosureItemIds = plan.mdClosureItemIds;
            hasMdClosurePlan = true;
        }
        // spec 20261119-1746 N18 / data-safety F1: md・page md の 📎 の HTML は同じ名前の計画から外す（参照先ごと移動先の名前と
        // 重ならない名前で運び、md のリンクを書き換える — 下のコピー）。md のほかの資産は今までどおり同じ名前（範囲外）
        const planHtml: string[] = [];
        for (let i = copies.length - 1; i >= 0; i--) {
            const c = copies[i];
            if (c.recursive || !isHtmlFileName(c.src) || !isInsideAnyDir(c.src, sharedDirs)) { continue; }
            planHtml.unshift(path.resolve(c.src));
            copies.splice(i, 1);
        }

        // copy フェーズ (dst に配置)。失敗したら、この移動で dst に新しくできたものだけ消す
        // （前からあった dst のファイルは消さない — data-safety F1。journal が cpSync の前に有無を記録する）。
        const journal = new DstCopyJournal();
        let added: MovedAddedAssets = { files: new Map(), html: new Map() };
        // spec 20261208-1235-canvas-as-attachment D8: 一緒に運んだキャンバス（元の絶対パス → 移動先と運んだ画像・ファイル）
        let movedCanvases = new Map<string, { dstAbs: string; id: string; carried: string[] }>();
        try {
            const fresh = new Map<string, string>(); // 同じ名前の計画で、前から無かった名前へ運んだファイル（元 → 移動先）
            for (const c of copies) {
                if (!fs.existsSync(c.src)) { continue; }
                const isNew = !lexists(c.dst);
                if (c.recursive) { journal.dir(c.dst); } else { journal.file(c.dst); }
                journal.mkdir(fs.mkdirSync(path.dirname(c.dst), { recursive: true }));
                fs.cpSync(c.src, c.dst, { recursive: c.recursive });
                if (isNew && !c.recursive && fs.lstatSync(c.src).isFile()) { fresh.set(path.resolve(c.src), c.dst); }
            }
            // spec 20261119-1746 D10 / N18: node の添付・画像と HTML（参照先も）は移動先の名前と重ならない名前で運び、参照を書き換える
            added = this._copyAddedAssets(nodeAssets, planHtml, dstFolderPath, fresh, journal);
            if (ext === 'out' && outIsFlat) { this._rewriteMovedOutNodeRefs(path.join(dstFolderPath, `${newId}.out`), added); }
            if (hasMdClosurePlan) { this._rewriteMovedMdHtmlLinks(mdClosureIdMap, dstFm, added.html); }
            // spec 20261208-1235 D4 / D8: 移す md（起点・closure・page md）が持つキャンバス（`[[題]](x.canvas)`）と .out のノードの
            // キャンバス（canvasId）も一緒に運ぶ（md のサブページ・ノードのページと同じ）。移動先で空いていれば同じ id、重なれば新しい id
            // （md のリンク・ノードの欄を書き換える）。画像・ファイルも（正典 copyCanvasEntityTo）。運べなければ移動全体を巻き戻す
            movedCanvases = this._carryOwnedCanvasesForMove({
                mdMap: hasMdClosurePlan ? mdClosureIdMap : null,
                dstOutPath: ext === 'out' ? path.join(dstFolderPath, `${newId}.out`) : null,
                dstFm, dstFolderPath, dstStructure, journal,
            });
        } catch (e) {
            journal.rollback();
            console.error('[NotesFileManager] moveFileItemToOtherNote copy error:', e);
            return null;
        }
        if (opts?.htmlResults) {
            for (const [src, h] of added.html) { opts.htmlResults.push({ name: path.basename(src), result: h.result }); }
        }

        // dst 構造に登録 (rootIds 先頭)。.out は title/pageDir を newId に合わせる。
        const movedItem: NoteTreeFile = { type: 'file', id: newId, title: item.title, ...(item.color ? { color: item.color } : {}), ...(ext === 'md' ? { ext: 'md' } : {}) };
        dstStructure.items[newId] = movedItem;
        dstStructure.rootIds.unshift(newId);

        // move-other-note-recursive-md / md-move-link-recursion-unify (scope1):
        // closure md item を dst に登録 + 起点/closure の dst コピー本文を書換。
        // .md 分岐（起点 1 個）と .out(flat) 分岐（起点 = 複数 page md）の両方で実行する。
        // ★closure md item 登録は .md 由来のみ（mdClosureItemIds は helper が ext:'md' item のみ積む。
        //   .out の page md は .out 側で管理され item 登録不要 = 空になるので .out でも安全）。
        if (hasMdClosurePlan) {
            // closure md item（元 note で ext:'md' item だったもの）を dst 登録
            for (const ci of mdClosureItemIds) {
                dstStructure.items[ci.newId] = { type: 'file', id: ci.newId, title: ci.title, ext: 'md' };
                dstStructure.rootIds.unshift(ci.newId);
            }
            // 起点 + closure 各 dst コピー本文の md-link を書換（closure→新 id / external→dst 相対）。
            // srcMdAbs → newId の対応表を「その md の本文中に現れる生 ref → 新 ref」に変換して applyLinkUrlRewrites。
            for (const [srcMdAbs, dstNewId] of mdClosureIdMap.entries()) {
                const dstMdAbs = dstFm.getMdFilePath(dstNewId);
                if (!fs.existsSync(dstMdAbs)) { continue; }
                let body = '';
                try { body = fs.readFileSync(dstMdAbs, 'utf8'); } catch { continue; }
                const curDir = path.dirname(srcMdAbs); // 相対リンクの解決基準 = 元 md の dir
                const renames = new Map<string, string>();
                for (const ref of extractAllAssetRefs(body).mdLinks) {
                    const targetAbs = path.isAbsolute(ref) ? path.resolve(ref) : path.resolve(curDir, ref);
                    if (mdClosureIdMap.has(targetAbs)) {
                        // closure 内 → dst の新 id 相対
                        const targetNewId = mdClosureIdMap.get(targetAbs)!;
                        const newRel = path.relative(dstFm.getMdRootDirPath(), dstFm.getMdFilePath(targetNewId)).replace(/\\/g, '/');
                        if (newRel !== ref) { renames.set(ref, newRel); }
                    } else if (fs.existsSync(targetAbs)) {
                        // 自note外だが実在 → dst から元 md への相対（絶対にしない）
                        const newRel = path.relative(dstFm.getMdRootDirPath(), targetAbs).replace(/\\/g, '/');
                        if (newRel !== ref) { renames.set(ref, newRel); }
                    }
                }
                if (renames.size > 0) {
                    try { fs.writeFileSync(dstMdAbs, applyLinkUrlRewrites(body, renames), 'utf8'); } catch { /* ignore */ }
                }
            }
        }

        // .out の pageDir を書き換え。flat は "."（Note 直下）、legacy per-id は './<newId>'。
        if (ext === 'out') {
            try {
                const dstOut = path.join(dstFolderPath, `${newId}.out`);
                const data = JSON.parse(fs.readFileSync(dstOut, 'utf8'));
                if (outIsFlat) {
                    data.pageDir = flatLayout.FLAT_OUT_HINTS.pageDir;
                    data.imageDir = flatLayout.FLAT_OUT_HINTS.imageDir;
                    data.fileDir = flatLayout.FLAT_OUT_HINTS.fileDir;
                } else {
                    data.pageDir = `./${newId}`;
                }
                // spec 20261211-1033-db-relations-two-way D6: 別の note へ移した .out の DB リンク列はつながりの切れた列（つながりは note ごと —
                // D2。組は写さない）。古い形の列（rc.14〜17 — セルがそのつながりの唯一の写し）は残し、自分自身を指す列だけ移した先へ付け替える
                // （移動 — 元はゴミ箱へ行く）。正典 disconnectCopiedDbLinkColumns（遅延 require — 読み込みの輪を作らない）
                // eslint-disable-next-line @typescript-eslint/no-var-requires
                require('./outline-relations').disconnectCopiedDbLinkColumns(data, {
                    move: { from: { noteFolder: this.mainFolderPath, outId: itemId }, to: { noteFolder: dstFolderPath, outId: newId } },
                });
                fs.writeFileSync(dstOut, JSON.stringify(data, null, 2), 'utf8');
            } catch { /* pageDir 書換失敗は致命的でない */ }
        }
        dstFm.saveStructure();

        // src の後始末（copy 検証済み）。spec 20261207-1323-cleanup-reference-safety D1 / D4 / D6:
        //   (1) 項目そのもの（.out・md・旧 per-id フォルダ）をゴミ箱へ（移せなければ何も消さず、元は台帳ごと残る = 複製）
        //   (2) 一緒に出ていくもの（page md・closure md・画像・添付・HTML と参照先）は、残った参照を正典 census で数え直し、
        //       どこからも使われていないものだけをゴミ箱へ（closure md も同じ — 残る md・canvas のカード・In-App リンク・.out の node が
        //       指していれば元に残す = copy-fallback。CEN-06 M3）。数えきれない note では全部残す（D4）
        //   完全に消す API は使わない（CEN-06 / CU-11 — 今までは残る参照を狭く数えて消していた）
        const subjects: string[] = [];
        const candidates: assetMover.SourceCleanupCandidate[] = [];
        // 台帳の md 項目の実体なら、その id（出ていくなら台帳でも数えない。残るなら台帳の項目も残す）
        const mdTreeIdOf = (abs: string): string | undefined => {
            const id = path.basename(abs).replace(/\.md$/i, '');
            const it = structure.items[id];
            return it && it.type === 'file' && it.ext === 'md' && path.resolve(this.getMdFilePath(id)) === path.resolve(abs) ? id : undefined;
        };
        if (ext === 'out') {
            subjects.push(srcOutPath);
            const srcPageDir = path.join(this.mainFolderPath, itemId);
            if (fs.existsSync(srcPageDir)) {
                // legacy per-id フォルダ: この .out だけの場所（項目そのものと一緒にゴミ箱へ）
                subjects.push(srcPageDir);
            } else if (outIsFlat) {
                for (const c of copies) {
                    if (c.src === srcOutPath || c.recursive) { continue; }
                    candidates.push({ absPath: c.src, treeId: mdTreeIdOf(c.src) });
                }
            }
        } else {
            const srcMd = this.getMdFilePath(itemId);
            subjects.push(srcMd);
            for (const c of copies) {
                if (path.resolve(c.src) === path.resolve(srcMd) || c.recursive) { continue; }
                candidates.push({ absPath: c.src, treeId: mdTreeIdOf(c.src) });
            }
        }
        // spec 20261119-1746 D10 / N18: -N で運んだ node の資産と HTML（と運べた参照先）も候補（images/・files/ の中だけ）。参照先を全部は
        // 運べなかった HTML（コピーの失敗・上限）は、HTML も参照先も元に残す（コピー扱い — data-safety F4。移動先の HTML の運べなかった
        // URL は元のまま）
        for (const src of added.files.keys()) { candidates.push({ absPath: src }); }
        // spec 20261208-1235 D8: 一緒に運んだキャンバスと、その画像・ファイルも候補（残る md・ノード・リンクが使っていれば census が残す）
        for (const [src, mc] of movedCanvases) {
            candidates.push({ absPath: src });
            for (const a of mc.carried) { candidates.push({ absPath: path.resolve(a) }); }
        }
        for (const [src, h] of added.html) {
            if (h.result.failed.length > 0 || h.result.truncated) { continue; }
            candidates.push({ absPath: src });
            for (const a of h.result.copied) {
                if (isInsideAnyDir(a, sharedDirs)) { candidates.push({ absPath: path.resolve(a) }); }
            }
        }
        try {
            await assetMover.cleanupSources(
                { root: this.mainFolderPath, kind: 'note', subjects, subjectTreeIds: [itemId], candidates },
                (p) => NotesFileManager.moveToTrash(p, isDirectoryPath(p)),
                report,
            );
            for (const d of report.trashed) { this.docCache.evict(d); }
        } catch (e) {
            console.error('[NotesFileManager] moveFileItemToOtherNote src cleanup error:', e);
        }
        // 項目そのものがまだあれば（ゴミ箱へ移せなかった・後始末が止まった）、元の台帳はそのまま（移動先に写しがある = 複製）
        if (subjects.some((s) => lexists(s))) {
            report.subjectKept = true;
            return newId;
        }
        this.removeItemFromStructure(structure, itemId);
        // move-other-note-recursive-md: ゴミ箱へ移った closure md の項目を src の台帳から外す（残した closure md = copy-fallback は残す）
        const trashedAbs = new Set(report.trashed.map((p) => path.resolve(p)));
        for (const c of candidates) {
            if (c.treeId && trashedAbs.has(path.resolve(c.absPath)) && structure.items[c.treeId]) {
                this.removeItemFromStructure(structure, c.treeId);
            }
        }
        this.saveStructure();

        return newId;
    }

    /**
     * FR-TF §5: tree file item（ext:'file'）を別 note へ移動する専用経路。
     * - src 実体（files/<filename>）を dst の files/ へ sanitize(§4y)+uniquify(§4z) して copy。
     * - dst outline.note に {type:'file', ext:'file', filename:new, title, color} を rootIds 先頭で登録。
     * - src 残留参照判定（§5 / spec 20261207-1323 D1）: 残るもの（ほかの添付の項目・md・.out・canvas・HTML — 正典 census）が実体を
     *   使っていれば src 実体温存、使っていなければ OS のゴミ箱へ（notes-asset-mover.cleanupSources。数えきれない note では温存）。
     * - src structure エントリを除去。
     * @returns dst での新 id / null（filename 無し・実体不在・copy 失敗）
     */
    /**
     * FR-TF-18 (§4l): file 実体を別 note の files/ へコピーする共有部品（sanitize §4y + uniquify §4z）。
     * Move Other Note（src 掃除つき）と cross-note D&D（source orphan 契約 = src 不触）の両方が使う。
     * spec 20261119-1746-html-asset-import（C8）: コピーは正典 copyFileEntity。HTML は参照先ごと
     * （画像 → dst の images/・ほか → dst の files/・URL を書き換え）。運ぶのは opts.sourceRoots（省略時は実体の note —
     * files/ の中の実体ならその 1 つ上。HTML は files/ から ../images/ を指す — D1）と HTML のフォルダの中を指す参照だけ（D2）。
     * @param opts.htmlResults HTML を運んだ結果を積む（呼ぶ側が notifyHtmlAssetResults で 1 回知らせる）
     * @returns dst files/ 内の実体名（コピー失敗は null）
     */
    static copyTreeFileEntityTo(
        srcEntityAbs: string,
        dstFolderPath: string,
        opts?: { sourceRoots?: string[]; report?: MdPasteAssetReport; htmlResults?: HtmlCarryResult[] }
    ): string | null {
        try {
            const dstFilesDir = flatLayout.resolveMdFilesDir(dstFolderPath);
            fs.mkdirSync(dstFilesDir, { recursive: true });
            const sanitized = NotesFileManager.sanitizeTreeFileName(path.basename(srcEntityAbs));
            // uniquify + copy は複製正典に委譲（TASK-01 集約 — sanitize/files 解決/返り値契約は不変）
            const r = copyFileEntity(srcEntityAbs, htmlDestForNote(flatLayout.resolveMdImagesDir(dstFolderPath), dstFilesDir), sanitized, {
                sourceRoots: opts?.sourceRoots ?? NotesFileManager.noteRootsOfEntity(srcEntityAbs),
                report: opts?.report,
            });
            if (!r) {
                // 旧実装の外側 catch と同等の診断ログを復元（TASK-05 — canon は swallow 契約のまま）
                console.error('[NotesFileManager] copyTreeFileEntityTo error: copy failed:', srcEntityAbs);
                return null;
            }
            if (r.html && opts?.htmlResults) { opts.htmlResults.push({ name: path.basename(srcEntityAbs), result: r.html }); }
            return r.newName;
        } catch (e) {
            console.error('[NotesFileManager] copyTreeFileEntityTo error:', e);
            return null;
        }
    }

    /**
     * spec 20261119-1746 D2: note の実体の参照先を運んでよい範囲（copyTreeFileEntityTo の既定）。
     * files/ の中の実体ならその 1 つ上（= note・standalone outliner・md の添付の置き場）。ほかは HTML のフォルダだけ（[]）
     */
    private static noteRootsOfEntity(entityAbs: string): string[] {
        const dir = path.dirname(path.resolve(entityAbs));
        return path.basename(dir) === NotesFileManager.MD_FILES_SUBDIR ? [path.dirname(dir)] : [];
    }

    private async _moveTreeFileToOtherNote(
        itemId: string,
        item: NoteTreeFile,
        dstFolderPath: string,
        htmlResults?: HtmlCarryResult[],
        report: assetMover.SourceCleanupReport = assetMover.emptyCleanupReport(),
    ): Promise<string | null> {
        const structure = this.getStructure();
        const filename = item.filename;
        if (!filename) { return null; }
        const srcEntity = this.getTreeFilePath(itemId);
        if (!srcEntity || !fs.existsSync(srcEntity)) { return null; }

        const dstFm = new NotesFileManager(dstFolderPath);
        const dstStructure = dstFm.getStructure();

        // dst files/ へ copy（§4y sanitize + §4z uniquify — §4l 共有部品）。
        // spec 20261119-1746 N18: HTML は参照先ごと（この note の中を指すものだけ — D2）
        const carried: HtmlCarryResult[] = [];
        const dstName = NotesFileManager.copyTreeFileEntityTo(srcEntity, dstFolderPath, { sourceRoots: [this.mainFolderPath], htmlResults: carried });
        if (!dstName) { return null; }
        if (htmlResults) { htmlResults.push(...carried); }

        // dst 構造に登録（rootIds 先頭）
        let newId = itemId;
        if (dstStructure.items[newId]) { newId = NotesFileManager.generateOutlineId(); }
        dstStructure.items[newId] = {
            type: 'file', id: newId, title: item.title, ext: 'file', filename: dstName,
            ...(item.color ? { color: item.color } : {}),
        };
        dstStructure.rootIds.unshift(newId);
        dstFm.saveStructure();

        // spec 20261119-1746 data-safety F4: HTML の参照先を全部は運べなかった（コピーの失敗・上限）ときは、元の HTML・参照先・
        // ツリーの項目を残す（コピー扱い。移動先の HTML の運べなかった URL は元のまま = 元を消すと取り返せない）。
        // 知らせるのは呼ぶ側（htmlResults の failed / truncated → notifyHtmlAssetResults）
        if (carried.some((c) => c.result.failed.length > 0 || c.result.truncated)) { return newId; }

        // src の後始末（§5 / spec 20261207-1323 D1 / D4 / D6）: 実体（files/ の添付）と、HTML なら運んだ参照先は、正典 census で残った
        // 参照（ほかのツリーの添付が同じ実体・md の 📎・リンク・canvas のカード・.out の node・HTML）を数え、どこからも使われていなければ
        // ゴミ箱へ（使われていれば残す = 複製。数えきれない note では残す）。完全に消す API は使わない
        try {
            const candidates: assetMover.SourceCleanupCandidate[] = [{ absPath: srcEntity }];
            // spec 20261119-1746 N18 / D5: HTML は運んだ参照先も候補（運んだ結果の copied = 運べた参照先の元のパス）。
            // 消してよいのは note の images/・files/ の中だけ
            if (isHtmlFileName(srcEntity) && carried.length > 0) {
                const sharedDirs = this._sharedAssetDirs();
                for (const a of carried[0].result.copied) {
                    if (isInsideAnyDir(a, sharedDirs)) { candidates.push({ absPath: path.resolve(a) }); }
                }
            }
            await assetMover.cleanupSources(
                { root: this.mainFolderPath, kind: 'note', subjects: [], subjectTreeIds: [itemId], candidates },
                (p) => NotesFileManager.moveToTrash(p, isDirectoryPath(p)),
                report,
            );
            // SEC-3: src 実体が削除されうる経路なのでキャッシュも evict（本文テキストを残さない対称性）
            for (const d of report.trashed) { this.docCache.evict(d); }
        } catch (e) {
            console.error('[NotesFileManager] _moveTreeFileToOtherNote src cleanup error:', e);
        }

        // src 構造エントリ除去
        this.removeItemFromStructure(structure, itemId);
        this.saveStructure();
        return newId;
    }

    /** spec 20261119-1746: note の共有の画像・添付フォルダ（flat の images/・files/ と、解決した legacy の置き場） */
    private _sharedAssetDirs(): string[] {
        return Array.from(new Set([
            path.join(this.mainFolderPath, NotesFileManager.MD_IMAGES_SUBDIR),
            path.join(this.mainFolderPath, NotesFileManager.MD_FILES_SUBDIR),
            this.getMdImagesDirPath(),
            this.getMdFilesDirPath(),
        ].map((d) => path.resolve(d))));
    }

    /**
     * spec 20261119-1746 D10: .out の node の添付（filePath）と画像（images[]）の実体。基準は .out の dir（= note。cleanup-core と同じ
     * safeResolveUnderDir）。note の images/・files/ の中にあるファイルだけ（ほかは運ばない・消さない）。
     */
    private _outNodeAssetPaths(outData: unknown, sharedDirs: string[]): string[] {
        const nodes = (outData && typeof outData === 'object' ? (outData as { nodes?: unknown }).nodes : null) || {};
        const found = new Set<string>();
        const add = (rel: unknown): void => {
            if (typeof rel !== 'string' || !rel) { return; }
            const abs = safeResolveUnderDir(this.mainFolderPath, rel);
            if (!abs || found.has(abs) || !isInsideAnyDir(abs, sharedDirs)) { return; }
            try { if (!fs.statSync(abs).isFile()) { return; } } catch { return; }
            found.add(abs);
        };
        for (const n of Object.values(nodes as Record<string, { images?: unknown; filePath?: unknown } | null>)) {
            if (!n || typeof n !== 'object') { continue; }
            if (Array.isArray(n.images)) { for (const r of n.images) { add(r); } }
            add(n.filePath);
        }
        return Array.from(found);
    }

    /**
     * spec 20261119-1746 data-safety F1（D10 / N18 / D11）: Move to Other Note が運ぶようにした資産を、移動先の名前と重ならない名前で
     * 移動先の images/・files/ へ運ぶ（同じ名前で上書きすると、移動先の項目が別の中身を指し、移動先の元の中身は戻らない）。
     * - node の添付・画像（HTML 以外）: 元の images/ の中なら移動先の images/、ほかは files/ へ（衝突は -N。COPYFILE_EXCL で上書きしない）。
     *   同じ名前の計画（page md の資産）が前から無かった名前へ同じ実体を運んでいれば、それを使う（1 回だけコピー — D11）
     * - HTML（node の添付・md の 📎）: 正典 copyFileEntity（参照先も -N・URL を書き換え。運ぶのはこの note の中を指すものだけ — D2）
     * - 実体が symlink でこの note の外を指すものは運ばない（D2。参照は元のまま）
     * 書き込む images/・files/ は journal に記録する。運べなければ throw（呼ぶ側が巻き戻す）。
     * @param planHtml md・page md の 📎 の HTML（同じ名前の計画から外したもの）
     * @param fresh 同じ名前の計画で、前から無かった名前へ運んだファイル（元 path.resolve → 移動先）
     */
    private _copyAddedAssets(
        nodeAssets: string[],
        planHtml: string[],
        dstFolderPath: string,
        fresh: Map<string, string>,
        journal: DstCopyJournal
    ): MovedAddedAssets {
        const out: MovedAddedAssets = { files: new Map(), html: new Map() };
        if (nodeAssets.length === 0 && planHtml.length === 0) { return out; }
        const dstImagesDir = path.join(dstFolderPath, NotesFileManager.MD_IMAGES_SUBDIR);
        const dstFilesDir = path.join(dstFolderPath, NotesFileManager.MD_FILES_SUBDIR);
        journal.dir(dstImagesDir);
        journal.dir(dstFilesDir);
        const srcImageDirs = Array.from(new Set([
            path.join(this.mainFolderPath, NotesFileManager.MD_IMAGES_SUBDIR), this.getMdImagesDirPath(),
        ].map((d) => path.resolve(d))));
        const inNote = (p: string): boolean => isRealPathUnderRoots(p, [this.mainFolderPath]);
        const htmls: string[] = [...planHtml];
        for (const a of nodeAssets) {
            const src = path.resolve(a);
            if (isHtmlFileName(src)) { htmls.push(src); continue; }
            if (out.files.has(src) || !inNote(src)) { continue; }
            const reuse = fresh.get(src);
            if (reuse) { out.files.set(src, reuse); continue; }
            const dir = isInsideAnyDir(src, srcImageDirs) ? dstImagesDir : dstFilesDir;
            fs.mkdirSync(dir, { recursive: true });
            const dst = path.join(dir, uniqueAssetName(dir, path.basename(src)));
            fs.copyFileSync(src, dst, fs.constants.COPYFILE_EXCL);
            out.files.set(src, dst);
        }
        for (const h of htmls) {
            if (out.html.has(h) || !inNote(h)) { continue; }
            const r = copyFileEntity(h, htmlDestForNote(dstImagesDir, dstFilesDir), path.basename(h), { sourceRoots: [this.mainFolderPath] });
            if (!r || !r.html) { throw new Error(`HTML copy failed: ${h}`); }
            out.html.set(h, { dstAbs: r.destAbs, result: r.html });
        }
        return out;
    }

    /**
     * spec 20261208-1235-canvas-as-attachment D4 / D8: Move to Other Note で、移す md（mdMap = 元の md → 移動先の id — 起点・closure・
     * page md）が持つキャンバス（`[[題]](x.canvas)`）と、移す .out（dstOutPath = 移動先の写し）のノードのキャンバス（canvasId）を
     * 移動先の note の直下へ運ぶ（正典 copyCanvasAsAttachment — 移動先で空いていれば同じ id、重なれば新しい id。画像・ファイルも）。
     * 移動先の md の写しのリンク・.out の写しのノードの欄を書き換える。作ったものは journal に入れる（失敗したら移動全体を巻き戻す —
     * 運べなければ throw）。同じキャンバスを 2 つの md が指していても 1 回だけ運ぶ
     * @returns 元のキャンバスの絶対パス → 運んだ先
     */
    private _carryOwnedCanvasesForMove(params: {
        mdMap: Map<string, string> | null;
        dstOutPath: string | null;
        dstFm: NotesFileManager;
        dstFolderPath: string;
        dstStructure: NoteStructure;
        journal: DstCopyJournal;
    }): Map<string, { dstAbs: string; id: string; carried: string[] }> {
        const moved = new Map<string, { dstAbs: string; id: string; carried: string[] }>();
        const taken = new Set<string>();
        const carry = (srcAbs: string): { dstAbs: string; id: string; carried: string[] } => {
            const k = path.resolve(srcAbs);
            const hit = moved.get(k);
            if (hit) { return hit; }
            const r = copyCanvasAsAttachment(k, params.dstFolderPath, {
                keepId: true, taken, items: params.dstStructure.items, srcNoteDir: this.mainFolderPath,
                onCreated: (p) => params.journal.adopt(p),
            });
            if (!r) { throw new Error(`canvas could not be carried: ${k}`); }
            const v = { dstAbs: r.abs, id: r.id, carried: r.carried };
            moved.set(k, v);
            return v;
        };
        if (params.mdMap) {
            for (const [srcMdAbs, dstId] of params.mdMap.entries()) {
                const dstMdAbs = params.dstFm.getMdFilePath(dstId);
                if (!fs.existsSync(dstMdAbs)) { continue; }
                const body = fs.readFileSync(dstMdAbs, 'utf8');
                const renames = new Map<string, string>();
                for (const l of extractCanvasLinks(body)) {
                    if (!l.isSubpage) { continue; }   // ふつうのリンクは持たない参照（運ばない）
                    const src = resolveCanvasLinkFromMd(srcMdAbs, l.url, this.mainFolderPath);
                    if (!src) { continue; }
                    const c = carry(src);
                    const key = normalizeLinkUrl(l.url);
                    const rel = relCanvasUrl(path.dirname(dstMdAbs), c.dstAbs);
                    if (rel !== key) { renames.set(key, rel); }
                }
                if (renames.size > 0) { fs.writeFileSync(dstMdAbs, applyLinkUrlRewrites(body, renames), 'utf8'); }
            }
        }
        if (params.dstOutPath && fs.existsSync(params.dstOutPath)) {
            const data = JSON.parse(fs.readFileSync(params.dstOutPath, 'utf8'));
            const nodes = (data && typeof data.nodes === 'object' && data.nodes) || {};
            let changed = false;
            for (const n of Object.values(nodes) as Array<Record<string, unknown> | null>) {
                const cid = nodeCanvasIdOf(n);
                if (!n || !cid) { continue; }
                const src = this.getCanvasFilePath(cid);
                if (!src || !this.canvasEntityExists(cid)) { continue; }
                const c = carry(src);
                if (c.id !== cid) { n.canvasId = c.id; changed = true; }
            }
            if (changed) { fs.writeFileSync(params.dstOutPath, JSON.stringify(data, null, 2), 'utf8'); }
        }
        return moved;
    }

    /**
     * spec 20261119-1746 D10: 移動先の .out の node の添付（filePath）・画像（images[]）を、_copyAddedAssets が運んだ先へ書き換える。
     * 参照は元の .out の場所（= note — _outNodeAssetPaths と同じ）から解き、移動先の .out の場所からの相対で書く。運ばなかった参照は元のまま
     */
    private _rewriteMovedOutNodeRefs(dstOutPath: string, added: MovedAddedAssets): void {
        if (added.files.size === 0 && added.html.size === 0) { return; }
        const data = JSON.parse(fs.readFileSync(dstOutPath, 'utf8'));
        const nodes = (data && typeof data.nodes === 'object' && data.nodes) || {};
        const dstDir = path.dirname(dstOutPath);
        const moved = (ref: unknown): string | null => {
            if (typeof ref !== 'string' || !ref) { return null; }
            const abs = safeResolveUnderDir(this.mainFolderPath, ref);
            const to = abs ? (added.files.get(abs) ?? added.html.get(abs)?.dstAbs) : undefined;
            return to ? path.relative(dstDir, to).split(path.sep).join('/') : null;
        };
        let changed = false;
        for (const n of Object.values(nodes) as Array<{ images?: unknown; filePath?: unknown } | null>) {
            if (!n || typeof n !== 'object') { continue; }
            const f = moved(n.filePath);
            if (f !== null && f !== n.filePath) { n.filePath = f; changed = true; }
            if (!Array.isArray(n.images)) { continue; }
            const prev = n.images as unknown[];
            const next = prev.map((r) => moved(r) ?? r);
            if (next.some((r, i) => r !== prev[i])) { n.images = next; changed = true; }
        }
        if (changed) { fs.writeFileSync(dstOutPath, JSON.stringify(data, null, 2), 'utf8'); }
    }

    /**
     * spec 20261119-1746 N18: 移動先の md（起点・closure・page md）の、_copyAddedAssets が運んだ HTML へのリンク（📎 など）を書き換える。
     * リンクは元の md の場所から解く（生の URL と decode した URL — normalizeMdLinkKeys。decode して当たったら書く URL も encode）。
     * 書き換えるのは URL の部分だけ（applyLinkUrlRewrites）
     * @param mdMap 元の md の絶対パス → 移動先の id（mdClosureIdMap）
     */
    private _rewriteMovedMdHtmlLinks(mdMap: Map<string, string>, dstFm: NotesFileManager, html: MovedAddedAssets['html']): void {
        if (html.size === 0) { return; }
        for (const [srcMdAbs, dstId] of mdMap.entries()) {
            const dstMdAbs = dstFm.getMdFilePath(dstId);
            if (!fs.existsSync(dstMdAbs)) { continue; }
            const body = fs.readFileSync(dstMdAbs, 'utf8');
            const renames = new Map<string, string>();
            for (const lk of mdLinkParser.parseMarkdownLinks(body) as Array<{ url?: string }>) {
                const keys = normalizeMdLinkKeys(lk.url || '');
                for (let i = 0; i < keys.length; i++) {
                    const hit = keys[i] ? html.get(path.resolve(path.dirname(srcMdAbs), keys[i])) : undefined;
                    if (!hit) { continue; }
                    const rel = path.relative(path.dirname(dstMdAbs), hit.dstAbs).split(path.sep).join('/');
                    renames.set(keys[0], i === 0 ? rel : encodeURI(rel));
                    break;
                }
            }
            if (renames.size > 0) { fs.writeFileSync(dstMdAbs, applyLinkUrlRewrites(body, renames), 'utf8'); }
        }
    }

    /**
     * md-move-link-recursion-unify (scope1): Move Other Note の md 再帰移動を計画する共通ヘルパ。
     *
     * `.md` 分岐（起点 1 個）と `.out` flat 分岐（起点 = 各 page md、複数）が共有する。
     * 起点 md の dst id 決定・起点 copies 追加は呼び出し側の責務（.md=newId / .out=元 pageId 維持）。
     * このヘルパは **確定済みの起点対応表 `rootIdMap`（srcMdAbs→dstId）** を受け取り、
     * closure（起点から辿った先の md、起点自身は除く）だけを計画して返す。
     *
     * @returns
     *  - closureCopies: closure md 本体 + そのアセットの copy 計画（起点は含まない）
     *  - mdClosureIdMap: srcMdAbs → dstId（rootIdMap を seed 済 + closure を統合。本文書換の基準）
     *  - mdClosureItemIds: dst 登録する .md item（元 structure で ext:'md' item だったもののみ）
     * closure md を元から消すか（move）残すか（copy-fallback）は、ここでは決めない（spec 20261207-1323 CEN-06 — 写したあとの後始末で
     * 正典 census が、残る md・canvas のカード・In-App リンク・.out の node が指しているかを数えて決める）
     */
    private _planMdRecursiveMove(params: {
        rootIdMap: Map<string, string>;   // 起点 md 絶対パス → dst id（呼び出し側が確定。.md=newId / .out=pageId）
        srcMdRoot: string;
        dstFm: NotesFileManager;
        dstStructure: NoteStructure;
        structure: NoteStructure;
        reservedIds: Set<string>;         // dst で既に予約済みの id（起点の dst id 群。closure 採番の衝突回避）
    }): {
        closureCopies: Array<{ src: string; dst: string; recursive: boolean }>;
        mdClosureIdMap: Map<string, string>;
        mdClosureItemIds: { srcId: string; newId: string; title: string }[];
    } {
        const roots = [...params.rootIdMap.keys()].map(p => path.resolve(p)); // 起点絶対パス群
        const rootSet = new Set(roots);
        // mdClosureIdMap を rootIdMap で seed（closure→起点リンクを dst 起点 id に解決するため）
        const mdClosureIdMap = new Map(params.rootIdMap);

        // (1) 起点ごとに closure を収集し 1 本に統合（絶対パスで dedupe、起点自身は除外）
        const closureSet = new Set<string>();
        for (const rootAbs of roots) {
            // collectMdLinkClosure は単一起点しか visited seed しないため、per-root で呼び統合する。
            let perRoot: string[] = [];
            try { perRoot = collectMdLinkClosure(rootAbs, params.srcMdRoot).closure; } catch { perRoot = []; }
            for (const cAbs of perRoot) {
                const abs = path.resolve(cAbs);
                if (rootSet.has(abs)) { continue; } // ★他起点は closure に入れない（page md→別 page md 対策）
                closureSet.add(abs);
            }
        }
        const closure = [...closureSet];

        // (2) closure 各 md: dst id 採番 → copies/id-map/item 登録（元から消すかは後始末の census が決める）
        const closureCopies: Array<{ src: string; dst: string; recursive: boolean }> = [];
        const mdClosureItemIds: { srcId: string; newId: string; title: string }[] = [];
        const used = new Set<string>([...params.reservedIds, ...params.rootIdMap.values()]);
        for (const cAbs of closure) {
            const cId = path.basename(cAbs, '.md');
            let newCId = cId;
            if (params.dstStructure.items[newCId] || used.has(newCId)) { newCId = NotesFileManager.generateOutlineId(); }
            used.add(newCId);
            mdClosureIdMap.set(cAbs, newCId);
            closureCopies.push({ src: cAbs, dst: params.dstFm.getMdFilePath(newCId), recursive: false });
            // 元 structure で ext:'md' item だったものだけ dst に item 登録（.out page md 等は除く）
            const cItem = params.structure.items[cId];
            if (cItem && cItem.type === 'file' && cItem.ext === 'md') {
                mdClosureItemIds.push({ srcId: cId, newId: newCId, title: cItem.title });
            }
        }

        // (3) 起点 + closure 各 md が参照する共有 images/files を exact-ref で収集
        //     （現行 :1053-1079 と同一ロジック。md-link は closure 側で処理済みなので除外）
        const dstMdRoot = params.dstFm.getMdRootDirPath();
        const allMdAbs = [...roots, ...closure];
        for (const mdAbs of allMdAbs) {
            if (!fs.existsSync(mdAbs)) { continue; }
            let body = '';
            try { body = fs.readFileSync(mdAbs, 'utf8'); } catch { continue; }
            const refBasenames = new Set<string>();
            const refs = extractAllAssetRefs(body);
            const allLinkUrls = (mdLinkParser.parseMarkdownLinks(body) as Array<{ url: string }>).map(l => l.url);
            for (const r of [...refs.images, ...refs.files, ...allLinkUrls]) {
                if (!r || /^(https?:|data:|file:|fractal:)/i.test(r) || r.startsWith('#')) { continue; }
                if (r.toLowerCase().endsWith('.md') || r.toLowerCase().endsWith('.markdown')) { continue; } // md-link は closure 側で処理
                refBasenames.add(path.posix.basename(r.replace(/\\/g, '/').split(/[?#]/)[0]));
            }
            for (const sub of [NotesFileManager.MD_IMAGES_SUBDIR, NotesFileManager.MD_FILES_SUBDIR]) {
                const srcSub = path.join(params.srcMdRoot, sub);
                if (!fs.existsSync(srcSub)) { continue; }
                for (const fname of fs.readdirSync(srcSub)) {
                    if (refBasenames.has(fname)) {
                        const dstAsset = path.join(dstMdRoot, sub, fname);
                        if (!closureCopies.some(c => c.dst === dstAsset)) {
                            closureCopies.push({ src: path.join(srcSub, fname), dst: dstAsset, recursive: false });
                        }
                    }
                }
            }
        }

        return { closureCopies, mdClosureIdMap, mdClosureItemIds };
    }

    /**
     * v0.207.75 (ADR-008) / v0.207.82: 新規 Markdown ファイル (.md) を作成し、構造に登録する
     * 配置先は <mainFolderPath>/_notes_md/<id>.md (フラット化)
     * 関連アセット (画像/添付) は _notes_md/{images,files}/ で共有する
     */
    createMarkdownFile(title: string, parentId?: string | null, afterId?: string | null): string {
        const id = NotesFileManager.generateOutlineId();
        this.ensureMdDirs();
        const filePath = this.getMdFilePath(id);

        // 空の .md を作成 (先頭 H1 だけ入れて編集の入り口を提供)
        const initialBody = `# ${title || 'Untitled'}\n`;
        fs.writeFileSync(filePath, initialBody, 'utf8');

        const structure = this.getStructure();
        structure.items[id] = { type: 'file', id, title: title || 'Untitled', ext: 'md' };

        const siblings = parentId && structure.items[parentId]?.type === 'folder'
            ? (structure.items[parentId] as NoteTreeFolder).childIds
            : structure.rootIds;
        const insertIdx = afterId ? siblings.indexOf(afterId) : -1;
        if (insertIdx !== -1) {
            siblings.splice(insertIdx + 1, 0, id);
        } else {
            siblings.unshift(id);
        }

        this.saveStructure();
        return filePath;
    }

    // ── spec 20261201-1713-canvas: キャンバス（ext:'canvas'）— <note>/<id>.canvas。画像は note の images/（D5） ──

    /** D6: canvas ごとの「最後に自分が読んだ / 書いた中身」（self-write ledger）。watcher はこれと比べて外部変更を見分ける */
    private canvasDiskBase = new Map<string, string>();

    /**
     * spec 20261208-1235-canvas-as-attachment（2026-12-13 の改め）: 持ち物の印（top-level の attachment）だけが中身と違う ledger の、印の前の中身の
     * 指紋（hash = canvas-model.hashText）。印は host だけが書く（md・ノードのものにした / ツリーへ戻した・ほかの窓が書いた・保存の中身を disk の印に
     * 合わせた）— 開いているエディタはその前の中身を元に編集を続けるので、その指紋の保存を古い編集（楽観ロックの conflict）に数えない。
     * ledger が今の canvasDiskBase と同じときだけ使う（ほかの書き込み・取り込みが来たら効かない）
     */
    private canvasMarkAlias = new Map<string, { ledger: string; hash: string }>();

    /**
     * spec 20261215-1541-mcp-canvas-write D4: canvas ごとの、エディタとやり取りした最近の中身（ledger に入れた中身 = エディタに渡した・エディタが元に
     * する中身と、エディタから受けた保存の中身）。保存の衝突（外が先に書いた）を混ぜる基準を、エディタの baseHash で引く（正典 canvas-merge の
     * createRecentTexts — VS Code のキャンバスのエディタ・画面と同じ）
     */
    private canvasRecent = new Map<string, { remember(text: string): void; recall(hash: string | null | undefined): string | null }>();

    private canvasRecentOf(abs: string): { remember(text: string): void; recall(hash: string | null | undefined): string | null } {
        let r = this.canvasRecent.get(abs);
        if (r) {
            this.canvasRecent.delete(abs);   // 最近使った canvas を後ろへ（古く使ったものから捨てる）
        } else {
            r = canvasMerge.createRecentTexts(CANVAS_RECENT_TEXTS) as { remember(text: string): void; recall(hash: string | null | undefined): string | null };
        }
        this.canvasRecent.set(abs, r);
        // 覚えるのは最近やり取りした canvas だけ（開いている・開いていた canvas の遅れて届く保存に足りる数 — 大きな canvas の中身をいくつも持たない）。
        // 開いている canvas は押し出さない（2026-12-15 レビュー: ほかの canvas が 4 つ書かれる — AI が作った・同期で届いた — と、開いている canvas の
        // 基準が押し出され、外の変更と基準なしで混ぜていた）
        const open = this.currentFilePath ? path.resolve(this.currentFilePath) : null;
        while (this.canvasRecent.size > CANVAS_RECENT_FILES) {
            let victim: string | null = null;
            for (const k of this.canvasRecent.keys()) { if (k !== open) { victim = k; break; } }
            if (victim === null) { break; }
            this.canvasRecent.delete(victim);
        }
        return r;
    }

    /** ledger を text に進める（エディタとやり取りした中身としても覚える — 保存の衝突の基準） */
    private setCanvasLedger(abs: string, text: string): void {
        this.canvasDiskBase.set(abs, text);
        this.canvasRecentOf(abs).remember(text);
    }

    /** ledger と覚えた中身を捨てる（消した・ほかの note へ移した canvas） */
    private forgetCanvasLedger(abs: string): void {
        this.canvasDiskBase.delete(abs);
        this.canvasRecent.delete(abs);
    }

    /**
     * spec 20261215-1541 D4: 開いているエディタが今元にしている中身の指紋（ledger。印だけ進めた ledger は印の前の中身 — canvasMarkAlias）。
     * 外の変更をエディタへ送るときに baseHash として付ける（エディタはそれを基準に、まだ送っていない編集と混ぜる）。ledger が無ければ null
     */
    canvasEditorBaseHash(filePath: string): string | null {
        const abs = path.resolve(filePath);
        const base = this.canvasDiskBase.get(abs);
        if (base === undefined) { return null; }
        const alias = this.canvasMarkAlias.get(abs);
        return alias && alias.ledger === base ? alias.hash : (canvasModel.hashText(base) as string);
    }

    /**
     * canvas の実体パス（<note>/<id>.canvas）。id は外部入力（In-App リンクの canvasId）でもあるので、
     * note 直下の 1 段に clamp する（traversal・サブフォルダは null）。
     */
    getCanvasFilePath(id: string): string | null {
        if (!id || /[/\\]/.test(id)) { return null; }
        const abs = safeResolveUnderDir(this.mainFolderPath, `${id}.canvas`);
        if (!abs || path.dirname(abs) !== path.resolve(this.mainFolderPath)) { return null; }
        return abs;
    }

    /** filePath がこの note の台帳に登録された canvas か（保存・外部変更の受け口の検査） */
    isRegisteredCanvasPath(filePath: string): boolean {
        if (!filePath || !filePath.endsWith('.canvas')) { return false; }
        const id = path.basename(filePath, '.canvas');
        const p = this.getCanvasFilePath(id);
        if (!p || path.resolve(filePath) !== p) { return false; }
        const item = this.getStructure().items[id];
        return !!item && item.type === 'file' && item.ext === 'canvas';
    }

    /**
     * spec 20261208-1235-canvas-as-attachment D7: filePath がこの note の直下のキャンバスか（ツリーのもの・md / ノードのもの — 開く・
     * 外の変更を受ける口の検査）。実体が無いもの・note の外・サブフォルダ・同じ id の別の種類の項目は違う
     */
    isNoteCanvasPath(filePath: string): boolean {
        if (!filePath || !filePath.endsWith('.canvas')) { return false; }
        const id = path.basename(filePath, '.canvas');
        const p = this.getCanvasFilePath(id);
        if (!p || path.resolve(filePath) !== p || !this.canvasEntityExists(id)) { return false; }
        const item = this.getStructure().items[id];
        return !item || (item.type === 'file' && item.ext === 'canvas');
    }

    /**
     * spec 20261208-1235 D1（レビュー F11）: ツリーで消す・別の note へ移すときの「md・ノードも持っているか」— 指しているもの（正典
     * listOwnedCanvasIds — md の `[[ ]](x.canvas)`・ノードの canvasId・In-App のリンク）だけで数える。プロセスの中の印・ファイルの持ち物の印は
     * 数えない（2026-12-13 の改め: 印だけのもの — どこからも指されていない — はふつうに消す・移す。前はプロセスの中の印も数えていたので、ファイルの
     * 印から付いたプロセスの中の印で、ほかの書き手が台帳に戻した印だけのキャンバスを消せず・移すと複製になった — 2026-12-13 レビュー）
     */
    private isOwnedCanvasId(id: string): boolean {
        const k = foldCanvasId(id);
        return Array.from(listOwnedCanvasIds(this.mainFolderPath, { want: [id] }), foldCanvasId).indexOf(k) !== -1;
    }

    /**
     * spec 20261208-1235 D1（レビュー F11 / F12）: 直下のキャンバス ids のうち md・ノードの持ち物のもの（畳んだ id — foldCanvasId）。
     * 持ち物の印のあるものはそのまま、ほかは正典 listOwnedCanvasIds を 1 回だけ（全部見つかれば読むのをやめる）。持ち物には印を付ける
     */
    private ownedCanvasIdSet(ids: string[]): Set<string> {
        const out = new Set<string>();
        const rest: string[] = [];
        for (const id of ids) {
            if (isMarkedAttachedCanvas(path.join(this.mainFolderPath, `${id}.canvas`))) { out.add(foldCanvasId(id)); } else { rest.push(id); }
        }
        if (rest.length === 0) { return out; }
        const found = new Set(Array.from(listOwnedCanvasIds(this.mainFolderPath, { want: rest }), foldCanvasId));
        for (const id of rest) {
            if (!found.has(foldCanvasId(id))) { continue; }
            out.add(foldCanvasId(id));
            markAttachedCanvas(path.join(this.mainFolderPath, `${id}.canvas`));
        }
        return out;
    }

    // ── 持ち物の印（ファイルの attachment — spec 20261208-1235-canvas-as-attachment 2026-12-13 の改め・D1 案 B）──
    //   md・ノードが持つキャンバスのファイルの top-level の attachment: true（正典 canvas-model）。ツリーへの自動の登録（開いたとき — syncStructureWithDisk・
    //   保存したとき — ensureCanvasRegistered・ほかの書き手が台帳から外したとき — restoreDroppedCanvases）は、印のあるキャンバスを足さない
    //   （どこからも指されていなくても — 起動し直しても戻らない）。印の無いものは今までどおり（プロセスの中の印 → 正典 listOwnedCanvasIds）。
    //   ツリーで消す・別の note へ移すときの「md・ノードも持っているか」（isOwnedCanvasId）は指しているものだけで数える（ファイルの印・プロセスの中の印は
    //   数えない — 指されていなければふつうに消す・移す）。プロセスの中の印はツリーへ自動で足さないかの決めにだけ使い、台帳にあるキャンバスのものは
    //   開いたとき（syncStructureWithDisk）に外す（ツリーの項目になったもの — 前に md・ノードのために付けた印が残らない。2026-12-13 レビュー）

    /** 中身の文字に持ち物の印があるか（正典 canvas-model で読む — 読めない・空は false。この版より新しい version の中身も top-level の印は読む） */
    private static canvasTextMarked(text: string | null | undefined): boolean {
        if (typeof text !== 'string' || /^\s*$/.test(text)) { return false; }
        try { return !!canvasModel.isAttachmentCanvas(parseCanvasText(text).canvas); } catch { return false; }
    }

    /** 直下のキャンバス id のファイルに持ち物の印があるか（無い・読めないなら false） */
    private isCanvasFileMarked(id: string): boolean {
        const p = this.getCanvasFilePath(id);
        if (!p) { return false; }
        try { return NotesFileManager.canvasTextMarked(fs.readFileSync(p, 'utf8')); } catch { return false; }
    }

    /**
     * ツリーへ自動で足さないキャンバス（畳んだ id）: プロセスの中の印のあるもの（先に — 読まない。md・ノードのキャンバスの保存のたびに通る
     * ensureCanvasRegistered を重くしない）・ファイルに持ち物の印のあるもの（marked — 呼ぶ側が読んだ中身から渡せる。無ければ読む。見つけたら
     * プロセスの中の印も付ける — 次からは読まない。この印はツリーへ足さないかの決めにだけ効く: 消す・移すときの持ち主は isOwnedCanvasId が指している
     * ものだけで数える）と、md・ノードの持ち物（ownedCanvasIdSet — 正典 listOwnedCanvasIds。印のあるものは数えない — 読むのを減らす）
     */
    private attachedCanvasIdSet(ids: string[], marked?: Set<string>): Set<string> {
        const out = new Set<string>();
        const rest: string[] = [];
        for (const id of ids) {
            const abs = path.join(this.mainFolderPath, `${id}.canvas`);
            if (isMarkedAttachedCanvas(abs)) { out.add(foldCanvasId(id)); continue; }
            if (marked ? marked.has(id) : this.isCanvasFileMarked(id)) {
                out.add(foldCanvasId(id));
                markAttachedCanvas(abs);
                continue;
            }
            rest.push(id);
        }
        if (rest.length > 0) { for (const k of this.ownedCanvasIdSet(rest)) { out.add(k); } }
        return out;
    }

    /**
     * 2 つのキャンバスの中身が持ち物の印のほかは同じか（正典 canvas-model.sameExceptAttachment — VS Code 単体の canvas のエディタと同じ関数。
     * 読めない・この版より新しい version は false）
     */
    private static sameCanvasExceptMark(a: string, b: string): boolean {
        return !!canvasModel.sameExceptAttachment(a, b);
    }

    /**
     * この note の直下のキャンバス（filePath）のファイルに持ち物の印を付ける（on — md・ノードのものになった）/ 外す（!on — ツリーの項目になった）。
     * 正典 canvas-model.setAttachmentText（読めない・この版より新しい version・空のファイルは触らない — プロセスの中の印と、指している md・ノードで
     * 数える）。ledger が disk と同じ（外の変更を待っていない）なら、書いた中身へ進めて印の前の中身の指紋を覚える（canvasMarkAlias — 開いている
     * エディタの次の保存を古い編集にしない。エディタの中身の印は保存のときに disk に合わせる — saveCanvasFile）
     * @returns 書いたか
     */
    setCanvasAttachmentMark(filePath: string, on: boolean): boolean {
        const abs = path.resolve(filePath);
        const id = path.basename(abs, '.canvas');
        if (!/\.canvas$/i.test(abs) || this.getCanvasFilePath(id) !== abs) { return false; }
        let disk: string;
        try { disk = fs.readFileSync(abs, 'utf8'); } catch { return false; }
        const r = canvasModel.setAttachmentText(disk, on, { id }) as { text: string; changed: boolean } | null;
        if (!r || !r.changed) { return false; }
        try {
            fs.writeFileSync(abs, r.text, 'utf8');
        } catch (e) {
            console.error('[NotesFileManager] setCanvasAttachmentMark write error:', abs, e);
            return false;
        }
        const base = this.canvasDiskBase.get(abs);
        if (base === undefined || base === disk) {
            this.setCanvasLedger(abs, r.text);
            this.canvasMarkAlias.set(abs, { ledger: r.text, hash: canvasModel.hashText(disk) });
            if (this.currentFilePath && path.resolve(this.currentFilePath) === abs) {
                this.lastJsonString = r.text;
                this.outDiskBase = r.text;
            }
        }
        return true;
    }

    /**
     * 保存・画像の保存の受け口（AC-5 / AC-7）: filePath が台帳の canvas か。台帳に無くても、この note の直下に実体
     * （getCanvasFilePath(id)）があれば台帳に戻して続ける — 外（canvas を知らない古い版の Fractal 等）が台帳から外しただけで、
     * canvas は消えていない（孤児の走査と同じ扱い。場所は外れる前に覚えた場所 → 無ければ末尾）。
     * note の外・サブフォルダ・実体の無いもの（消した・移した canvas）・同じ id の別の種類の項目は戻さない。
     * spec 20261208-1235-canvas-as-attachment D1: md・ノードが持っているキャンバス（台帳に入れない）は戻さずにそのまま受ける（'attachment'）。
     * 2026-12-13 の改め: ファイルに持ち物の印（attachment: true）のあるものも（どこからも指されていなくても — md のリンクを消した・ノードから外した）
     * @returns 'registered'（もともと台帳にある）/ 'restored'（台帳に戻した — 呼ぶ側はツリーを描き直す）/ 'attachment'（md・ノードの
     *   キャンバス — 台帳は触らない）/ null（受けない）
     */
    ensureCanvasRegistered(filePath: string): 'registered' | 'restored' | 'attachment' | null {
        if (this.isRegisteredCanvasPath(filePath)) { return 'registered'; }
        if (!filePath || !filePath.endsWith('.canvas')) { return null; }
        const id = path.basename(filePath, '.canvas');
        const p = this.getCanvasFilePath(id);
        if (!p || path.resolve(filePath) !== p || !this.canvasEntityExists(id)) { return null; }
        const structure = this.getStructure();
        if (structure.items[id]) { return null; }
        // 外れる前の場所を覚えていても、先に持ち主を確かめる（ほかの書き手が md・ノードへ移したもの — レビュー F12）。ファイルの印が先（1 つ読むだけ）
        if (this.attachedCanvasIdSet([id]).has(foldCanvasId(id))) { this.canvasPlacementMemo.delete(id); return 'attachment'; }
        let title = '';
        try {
            const parsed = parseCanvasText(fs.readFileSync(p, 'utf8'));
            if (parsed.canvas && typeof parsed.canvas.title === 'string') { title = parsed.canvas.title; }
        } catch { /* 読めない — 名前は覚えた名前 / Untitled */ }
        const memo = this.canvasPlacementMemo.get(id);
        structure.items[id] = {
            type: 'file', id, title: title || memo?.item.title || 'Untitled', ext: 'canvas',
            ...(memo?.item.color ? { color: memo.item.color } : {}),
        };
        this.insertAtPlacement(structure, id, memo ? memo.placement : null);
        this.canvasPlacementMemo.delete(id);
        console.warn('[NotesFileManager] canvas was not in outline.note (removed by another writer?) — registered again:', p);
        this.saveStructure();
        this.notifyCanvasRestored(this.getStructure(), [id]);
        return 'restored';
    }

    /**
     * spec 20261208-1235-canvas-as-attachment（レビュー F5）: この note の直下のキャンバス（md・ノードのもの・ツリーのもの）の題を変える
     * （md のキャンバスの名前の変更・ノードの文字の変更 — page の H1 の同期と同じ。正典 canvas-attachment.setCanvasTitleAt）。
     * 書いた中身を ledger に入れる（watcher のはね返りを外の変更と取り違えない）。台帳にもあれば台帳の題も（renameTitle と同じ）
     * @returns 今の中身と書いたか / null（この note の直下のキャンバスでない・読めない・知らない版）
     */
    setCanvasTitle(filePath: string, title: string): { text: string; changed: boolean } | null {
        if (!this.isNoteCanvasPath(filePath)) { return null; }
        const abs = path.resolve(filePath);
        const r = setCanvasTitleAt(abs, title);
        if (!r) { return null; }
        this.setCanvasLedger(abs, r.text);
        const t = canvasTitleFromText(title);
        const it = this.getStructure().items[path.basename(abs, '.canvas')];
        if (it && it.type === 'file' && it.ext === 'canvas' && t && it.title !== t) {
            it.title = t;
            this.saveStructure();
        }
        return r;
    }

    /**
     * spec 20261208-1235-canvas-as-attachment D1 / D6: md・ノードのキャンバスを note の直下に作る（台帳には入れない — 正典
     * canvas-attachment.createAttachedCanvasFileAt。持ち物の印も付く）。id を渡すときは新しく作る形で、まだ無いものだけ（ノードの
     * 「キャンバスにする」— webview が先にノードへ書いた id）。書いた中身を ledger に入れる（watcher のはね返りを外の変更と取り違えない）
     * @returns 作ったキャンバス / null（id の形が違う・もうある・書けない）
     */
    createAttachedCanvasFile(title: string, id?: string | null): { id: string; filePath: string } | null {
        const r = createAttachedCanvasFileAt(this.mainFolderPath, title, id);
        if (!r) { return null; }
        this.setCanvasLedger(path.resolve(r.abs), r.text);
        return { id: r.id, filePath: r.abs };
    }

    /**
     * spec 20261208-1235 D8: ツリーのキャンバスを台帳からだけ外す（ファイルはそのまま — md・ノードのキャンバスになる。md の
     * unregisterMdFromStructureOnly と同じ）。持ち物の印を付ける（外したすぐ後の読み直しでツリーへ戻さない — D1）。2026-12-13 の改め: ファイルにも
     * （attachment: true — 起動し直しても・あとで md のリンクを消してもツリーへ戻さない）。台帳より先に書く（台帳の読み直しが印を見る）
     * @returns 外したキャンバスの絶対パス / null（台帳のキャンバスでない）
     */
    unregisterCanvasFromStructureOnly(id: string): string | null {
        const structure = this.getStructure();
        const item = structure.items[id];
        if (!item || item.type !== 'file' || item.ext !== 'canvas') { return null; }
        const abs = this.getCanvasFilePath(id);
        if (!abs) { return null; }
        markAttachedCanvas(abs);
        this.setCanvasAttachmentMark(abs, true);
        this.removeItemFromStructure(structure, id);
        this.saveStructure();
        return abs;
    }

    /**
     * spec 20261208-1235 D8: note の直下にある（md・ノードの）キャンバスを、そのままツリーの項目にする（ノード → ツリー・md → ツリー。
     * md の registerExistingMdFile と同じ）。台帳に同じ id があれば何もしない。持ち物の印を外す（プロセスの中の印とファイルの attachment —
     * 2026-12-13 の改め。台帳に足した後に外す — 間の読み直しでも台帳にあるのでツリーに残る）
     * @returns 足したか
     */
    registerExistingCanvasFile(id: string, title: string, parentId: string | null, index: number): boolean {
        const abs = this.getCanvasFilePath(id);
        if (!abs || !this.canvasEntityExists(id)) { return false; }
        const structure = this.getStructure();
        if (structure.items[id]) { return false; }
        structure.items[id] = { type: 'file', id, title: title || 'Untitled', ext: 'canvas' };
        const siblings = parentId && structure.items[parentId]?.type === 'folder'
            ? (structure.items[parentId] as NoteTreeFolder).childIds
            : structure.rootIds;
        siblings.splice(Math.max(0, Math.min(index, siblings.length)), 0, id);
        unmarkAttachedCanvas(abs);
        this.saveStructure();
        this.setCanvasAttachmentMark(abs, false);
        return true;
    }

    /**
     * spec 20261201-1713-canvas: 新しい canvas を作り、台帳に登録する（作る形は正典 canvas-model.createCanvas — L-20261109）。
     * id = ファイル名（= In-App リンクの canvasId）。afterId の直後 / 無ければ兄弟の先頭（createFile と同じ）。
     */
    createCanvasFile(title: string, parentId?: string | null, afterId?: string | null): string {
        const id = NotesFileManager.generateOutlineId();
        const filePath = path.join(this.mainFolderPath, `${id}.canvas`);
        const canvas = canvasModel.createCanvas({ id, title: title || 'Untitled' });
        const text: string = canvasModel.serializeCanvas(canvas);
        fs.writeFileSync(filePath, text, 'utf8');
        this.setCanvasLedger(path.resolve(filePath), text);

        const structure = this.getStructure();
        structure.items[id] = { type: 'file', id, title: title || 'Untitled', ext: 'canvas' };
        const siblings = parentId && structure.items[parentId]?.type === 'folder'
            ? (structure.items[parentId] as NoteTreeFolder).childIds
            : structure.rootIds;
        const insertIdx = afterId ? siblings.indexOf(afterId) : -1;
        if (insertIdx !== -1) {
            siblings.splice(insertIdx + 1, 0, id);
        } else {
            siblings.unshift(id);
        }
        this.saveStructure();
        return filePath;
    }

    /**
     * D6: webview の編集を保存する（.out と同じく編集のたび。debounce は webview 側）。
     * - 中身は正典 canvas-model で検査し、読めない・未知の version（読み取り専用）・空は書かない
     * - disk が壊れた JSON なら上書きしない（「開けません」の canvas を消さない）
     * - 書いた中身を ledger に入れる（watcher のはね返りを外部変更と取り違えない）
     * - 中身の title を台帳の title へ同期（.out の syncOutTitleToTree と対称）
     * - 楽観ロック（20261027-1700-mcp-full-ops#D3 と同じ考え方 — 外の変更を消さない）: disk が ledger と違う（外が書いて、
     *   watcher がまだ取り込んでいない）か、webview が元にした中身（opts.baseHash = canvas-model.hashText）が ledger と違う
     *   （取り込み・名前の変更の後に届いた古い編集）なら、spec 20261215-1541-mcp-canvas-write D4: 正典 canvas-merge の
     *   mergeCanvasText(エディタが元にした中身, 保存の中身, disk) で混ぜて書く（基準 = エディタとやり取りした中身を baseHash で引く。baseHash の
     *   無い呼び手は ledger。見つからなければ null = 両方が同じ所だけを基準）。ok: true と merged（混ぜた中身・衝突の数・エディタの基準 = 保存の
     *   中身の指紋）を返す — 呼ぶ側がエディタへ送る（エディタはまだ送っていない編集とそれで混ぜる）。混ぜられない（混ぜる途中の失敗）ときだけ
     *   今までどおり書かない: reason 'conflict' と disk の中身を返し、ledger を disk に進める（呼ぶ側が webview を disk の中身で読み直させる）。
     *   disk が壊れた・この版より新しい version（disk_broken / disk_read_only — 混ぜられない）も書かず、disk の中身を返して ledger を進める
     *   （呼ぶ側が読み直させる）
     * - 台帳に無くても note の直下に実体があれば台帳に戻して書く（ensureCanvasRegistered — 外が台帳から外しただけ。
     *   reregistered: true を返すので呼ぶ側はツリーを描き直す）。実体も無ければ 'not_registered'（消した・移した canvas）
     * - spec 20261208-1235-canvas-as-attachment（2026-12-13 の改め）: 持ち物の印（top-level の attachment）は host だけが書く欄 — 書く中身の印は
     *   disk の印に合わせる（エディタが印の前の中身を持っていても、保存で印を消さない・戻さない — withMarkOf）。印だけの違い（host が印を書いた —
     *   この窓・ほかの窓・ほかの NotesFileManager）は外の変更・古い編集に数えない（sameCanvasExceptMark・canvasMarkAlias）
     */
    saveCanvasFile(filePath: string, content: string, opts?: { baseHash?: string | null }): {
        ok: boolean; reason?: string; titleChanged: boolean; disk?: string; reregistered?: boolean;
        /** spec 20261215-1541 D4: 外が先に書いた中身と混ぜて書いた（text = 書いた中身・conflicts = 両方残した数・baseHash = エディタの基準 = 保存の中身） */
        merged?: { text: string; conflicts: number; baseHash: string };
        /** disk を返すとき（読み直させる）の、それまでエディタが元にしていた中身の指紋（updateData の baseHash） */
        baseHash?: string | null;
    } {
        const reg = this.ensureCanvasRegistered(filePath);
        if (!reg) { return { ok: false, reason: 'not_registered', titleChanged: false }; }
        const re = reg === 'restored' ? { reregistered: true } : {};
        const parsed = parseCanvasText(content);
        if (!parsed.ok || parsed.readOnly || !parsed.canvas || /^\s*$/.test(String(content))) {
            return { ok: false, reason: 'invalid_content', titleChanged: false, ...re };
        }
        const abs = path.resolve(filePath);
        let disk: string | null = null;
        try { disk = fs.readFileSync(abs, 'utf8'); } catch { /* 消えた — 書き直す */ }
        let diskCanvas: object | null = null;
        if (disk !== null && !/^\s*$/.test(disk)) {
            const onDisk = parseCanvasText(disk);
            if (!onDisk.ok || onDisk.readOnly) {
                // spec 20261215-1541 D4: 混ぜられない（外が読めない中身・この版より新しい version にした）— 書かずに disk の中身を返す（呼ぶ側が
                // エディタを読み直させる — 「開けません」・読み取り専用。watcher のはね返りで二重に読み直させない: ledger を disk に進める）
                const prevHash = this.canvasEditorBaseHash(abs);
                this.setCanvasLedger(abs, disk);
                this.canvasMarkAlias.delete(abs);
                if (this.currentFilePath && path.resolve(this.currentFilePath) === abs) {
                    this.lastJsonString = disk;
                    this.outDiskBase = disk;
                    this.isDirty = false;
                }
                return { ok: false, reason: onDisk.ok ? 'disk_read_only' : 'disk_broken', titleChanged: false, disk, baseHash: prevHash, ...re };
            }
            diskCanvas = onDisk.canvas;
        }
        const base = this.canvasDiskBase.get(abs);
        const alias = this.canvasMarkAlias.get(abs);
        const aliasBase = !!alias && alias.ledger === base && !!opts?.baseHash && alias.hash === opts.baseHash;
        const diskMoved = disk !== null && base !== undefined && disk !== base && !NotesFileManager.sameCanvasExceptMark(disk, base);
        const staleBase = !!opts?.baseHash && base !== undefined && canvasModel.hashText(base) !== opts.baseHash && !aliasBase;
        const text = NotesFileManager.withMarkOf(content, parsed.canvas, diskCanvas);
        if ((diskMoved || staleBase) && disk !== text) {
            if (disk === null) { return { ok: false, reason: 'conflict', titleChanged: false, ...re }; }
            // spec 20261215-1541-mcp-canvas-write D4: 外が先に書いた — 読み直して最後の編集を捨てるのでなく、正典で混ぜて書く。基準 = エディタが元に
            // した中身: baseHash が ledger（か印だけ進めた ledger の前 — aliasBase）なら ledger そのもの（覚えた中身を引かない — 2026-12-15 レビュー:
            // 押し出されて基準なしで混ぜていた）、古い中身ならエディタとやり取りした中身から引く（baseHash の無い古い呼び手は ledger）
            const editorBase = !staleBase && base !== undefined ? base
                : (opts?.baseHash ? this.canvasRecentOf(abs).recall(opts.baseHash) : (base !== undefined ? base : null));
            // disk が空（ほかの書き手が書いている途中・消した）は「全部消した」として混ぜない — 今までどおり書かずに読み直させる（下の conflict。
            // 画面の mergeableText と同じ決まり — 2026-12-15 レビュー）
            const blankDisk = /^\s*$/.test(disk);
            const merged = blankDisk ? null : NotesFileManager.mergeCanvasSave(editorBase, content, disk, diskCanvas, path.basename(abs, '.canvas'));
            if (merged) {
                if (merged.text !== disk) { fs.writeFileSync(abs, merged.text, 'utf8'); }
                this.canvasRecentOf(abs).remember(content);
                this.setCanvasLedger(abs, merged.text);
                this.canvasMarkAlias.delete(abs);
                if (this.currentFilePath && path.resolve(this.currentFilePath) === abs) {
                    this.lastJsonString = merged.text;
                    this.outDiskBase = merged.text;
                    this.isDirty = false;
                }
                console.log(`[NotesFileManager] canvas changed outside before save — merged (D4) conflicts=${merged.conflicts} base=${editorBase !== null ? 'known' : 'agreement'}:`, abs);
                const mergedCanvas = parseCanvasText(merged.text).canvas;
                return {
                    ok: true, titleChanged: mergedCanvas ? this.syncCanvasTitleToTree(abs, mergedCanvas.title) : false,
                    merged: { text: merged.text, conflicts: merged.conflicts, baseHash: canvasModel.hashText(content) as string }, ...re,
                };
            }
            console.warn(blankDisk
                ? '[NotesFileManager] canvas is empty on disk before save — not merged, not written (reload):'
                : '[NotesFileManager] canvas changed outside before save and cannot be merged — not written (reload):', abs);
            const prevHash = this.canvasEditorBaseHash(abs);
            this.setCanvasLedger(abs, disk);
            if (this.currentFilePath && path.resolve(this.currentFilePath) === abs) {
                this.lastJsonString = disk;
                this.outDiskBase = disk;
                this.isDirty = false;
            }
            const onDisk = parseCanvasText(disk);
            const titleChanged = onDisk.canvas ? this.syncCanvasTitleToTree(abs, onDisk.canvas.title) : false;
            return { ok: false, reason: 'conflict', titleChanged, disk, baseHash: prevHash, ...re };
        }
        if (disk !== text) {
            fs.writeFileSync(abs, text, 'utf8');
        }
        this.canvasRecentOf(abs).remember(content);   // spec 20261215-1541 D4: エディタの次の保存はこの中身を元にする（衝突の基準）
        this.setCanvasLedger(abs, text);
        // 印を disk に合わせて書いた: エディタの次の保存はエディタが送った中身（印の前）を元にする — その指紋を古い編集に数えない
        if (text !== content) { this.canvasMarkAlias.set(abs, { ledger: text, hash: canvasModel.hashText(content) }); }
        else { this.canvasMarkAlias.delete(abs); }
        if (this.currentFilePath && path.resolve(this.currentFilePath) === abs) {
            this.lastJsonString = text;
            this.outDiskBase = text;
            this.isDirty = false;
        }
        return { ok: true, titleChanged: this.syncCanvasTitleToTree(abs, parsed.canvas.title), ...re };
    }

    /**
     * 2026-12-13 の改め: 保存する中身（content — 読んだ形 contentCanvas）の持ち物の印を disk の印（diskCanvas — 読んだ形。空・無い = null）に合わせた中身。
     * disk に印（true）= 付ける / disk に欄が無い = 外す / disk の欄がこの版の知らない値 = 触らない。同じなら content のまま（読み直して書かない）。
     * 正典 canvas-model.matchAttachmentText（VS Code 単体の canvas のエディタの保存と同じ関数 — 2026-12-13 レビュー）
     */
    private static withMarkOf(content: string, contentCanvas: object | null, diskCanvas: object | null): string {
        return canvasModel.matchAttachmentText(content, contentCanvas, diskCanvas) as string;
    }

    /**
     * spec 20261215-1541-mcp-canvas-write D4: 保存の衝突を混ぜた中身（正典 canvas-merge の mergeCanvasText(エディタの基準, 保存の中身, disk) — 持ち物の
     * 印は disk に合わせる: withMarkOf）。混ぜられない（読めない・この版より新しい version・混ぜる途中の失敗）なら null
     */
    private static mergeCanvasSave(base: string | null, content: string, disk: string, diskCanvas: object | null, id: string): { text: string; conflicts: number } | null {
        let m: { text: string; conflicts: number } | null = null;
        try {
            m = canvasMerge.mergeCanvasText(base, content, disk, { id }) as { text: string; conflicts: number } | null;
        } catch (e) {
            console.error('[NotesFileManager] merging the canvas save with the external change failed:', e);
            return null;
        }
        if (!m) { return null; }
        const mp = parseCanvasText(m.text);
        if (!mp.ok || mp.readOnly || !mp.canvas) { return null; }
        return { text: NotesFileManager.withMarkOf(m.text, mp.canvas, diskCanvas), conflicts: m.conflicts };
    }

    /** canvas の title を台帳へ（変化したら true）。空の title は触らない */
    private syncCanvasTitleToTree(canvasAbs: string, title: unknown): boolean {
        if (typeof title !== 'string' || !title) { return false; }
        const id = path.basename(canvasAbs, '.canvas');
        const item = this.getStructure().items[id];
        if (!item || item.type !== 'file' || item.ext !== 'canvas' || item.title === title) { return false; }
        item.title = title;
        this.saveStructure();
        return true;
    }

    /**
     * D6: canvas の外部変更の照合（watcher から呼ぶ）。disk が ledger と同じなら自分の書き込みのはね返り（null）、
     * 違えば外部変更として ledger を進め、中身を返す（壊れた JSON もそのまま返す — webview が「開けません」を出す）。
     * 台帳の title も中身に合わせる（titleChanged）。
     * spec 20261208-1235-canvas-as-attachment（2026-12-13 の改め）: 持ち物の印（attachment）だけが変わった（ほかの窓・ほかのプロセスの host が md・
     * ノードのものにした / ツリーへ戻した）ときは ledger を進めるだけで null（開いているエディタを読み直さない — 見えるものは同じ・undo を消さない。
     * エディタの次の保存は印の前の中身を元にしている — canvasMarkAlias。書く中身の印は saveCanvasFile が disk に合わせる）
     * spec 20261215-1541-mcp-canvas-write D4: baseHash = それまでエディタが元にしていた中身の指紋（canvasEditorBaseHash — 呼ぶ側が updateData に
     * 付ける。エディタはそれを基準に、まだ送っていない編集と混ぜる）
     */
    reconcileExternalCanvasChange(filePath: string): { content: string; titleChanged: boolean; baseHash: string | null } | null {
        // spec 20261208-1235 D7: md・ノードのキャンバス（台帳に無い直下のもの）を開いているときも外の変更を受ける
        if (!this.isNoteCanvasPath(filePath)) { return null; }
        const abs = path.resolve(filePath);
        let disk: string;
        try { disk = fs.readFileSync(abs, 'utf8'); } catch { return null; }
        const base = this.canvasDiskBase.get(abs);
        if (base === disk) { return null; }
        const baseHash = this.canvasEditorBaseHash(abs);
        if (base !== undefined && NotesFileManager.sameCanvasExceptMark(disk, base)) {
            const prev = this.canvasMarkAlias.get(abs);
            this.canvasMarkAlias.set(abs, { ledger: disk, hash: prev && prev.ledger === base ? prev.hash : canvasModel.hashText(base) });
            this.setCanvasLedger(abs, disk);
            if (this.currentFilePath && path.resolve(this.currentFilePath) === abs) {
                this.lastJsonString = disk;
                this.outDiskBase = disk;
                this.isDirty = false;
            }
            return null;
        }
        this.setCanvasLedger(abs, disk);
        if (this.currentFilePath && path.resolve(this.currentFilePath) === abs) {
            this.lastJsonString = disk;
            this.outDiskBase = disk;
            this.isDirty = false;
        }
        const parsed = parseCanvasText(disk);
        const titleChanged = parsed.canvas ? this.syncCanvasTitleToTree(abs, parsed.canvas.title) : false;
        return { content: disk, titleChanged, baseHash };
    }

    /**
     * D5: canvas の画像の実体（item.src を canvas の dir から解決）。運ぶ・消すのは note の images/・files/ の中にあるファイルだけ
     * （外を指す src・無いファイルは運ばない・消さない）。
     * sourceRoots を渡したとき（note の外の canvas を取り込む — importCanvasFileFromPath）は、note の images/・files/ の代わりに
     * その中（linkedfd root・落としたフォルダ。symlink を解いた実体で比べる）を指す src を運ぶ（md の extraSourceRoots と同じ考え方）。
     * 絶対パス・URL の src は運ばない（src は相対パス — D5）
     */
    private _canvasImageEntries(canvasAbs: string, canvas: unknown, sourceRoots?: string[]): Array<{ src: string; abs: string }> {
        const sharedDirs = sourceRoots ? [] : this._sharedAssetDirs();
        const out: Array<{ src: string; abs: string }> = [];
        for (const src of canvasModel.listImageSrcs(canvas) as string[]) {
            if (typeof src !== 'string' || !src || /^[a-z][a-z0-9+.-]*:/i.test(src)) { continue; }
            let abs: string | null;
            if (sourceRoots) {
                abs = path.isAbsolute(src) || /^[a-zA-Z]:[\\/]/.test(src) ? null : path.resolve(path.dirname(canvasAbs), src);
                if (!abs || !isRealPathUnderRoots(abs, sourceRoots)) { continue; }
            } else {
                abs = safeResolveUnderDir(path.dirname(canvasAbs), src);
                if (!abs || !isInsideAnyDir(abs, sharedDirs)) { continue; }
            }
            try { if (!fs.statSync(abs).isFile()) { continue; } } catch { continue; }
            out.push({ src, abs });
        }
        return out;
    }

    /**
     * spec 20261207-0011-canvas-round2 D10: canvas のファイルのカードの実体（item.src を canvas の dir から解決）。運ぶ・消すのは
     * 正典 canvas-model.isSafeFileSrc を通る src（`..`・絶対パス・スキームを含むものは数えない）で、note の images/・files/ の中にある
     * 普通のファイルだけ（_canvasImageEntries と同じ範囲。sourceRoots を渡したときはその中 — note の外の canvas の取り込み）
     */
    private _canvasFileEntries(canvasAbs: string, canvas: unknown, sourceRoots?: string[]): Array<{ src: string; abs: string }> {
        return this._canvasSrcEntries(canvasAbs, canvasModel.listFileSrcs(canvas) as string[], sourceRoots);
    }

    /**
     * round2 D2: この版が知らない種類の item・欄（新しい版が version を上げずに足したもの）が指す実体（canvas-model.listUnknownSrcsLoose —
     * "src" を全部）。範囲は _canvasFileEntries と同じ（L-20261202-new-file-kind-sites）
     */
    private _canvasUnknownEntries(canvasAbs: string, canvas: unknown, sourceRoots?: string[]): Array<{ src: string; abs: string }> {
        return this._canvasSrcEntries(canvasAbs, canvasModel.listUnknownSrcsLoose(canvas) as string[], sourceRoots);
    }

    private _canvasSrcEntries(canvasAbs: string, srcs: string[], sourceRoots?: string[]): Array<{ src: string; abs: string }> {
        const sharedDirs = sourceRoots ? [] : this._sharedAssetDirs();
        const out: Array<{ src: string; abs: string }> = [];
        for (const src of srcs) {
            if (!canvasModel.isSafeFileSrc(src)) { continue; }
            const abs = path.resolve(path.dirname(canvasAbs), src);
            if (sourceRoots ? !isRealPathUnderRoots(abs, sourceRoots) : !isInsideAnyDir(abs, sharedDirs)) { continue; }
            try { if (!fs.statSync(abs).isFile()) { continue; } } catch { continue; }
            out.push({ src, abs });
        }
        return out;
    }

    /**
     * D5: canvas の実体を dstFolderPath/<newId>.canvas へ複製する（画像も dst の images/ へ。同じ名前があれば空いた名前にして
     * item.src を書き換える — L-20261124-same-name-copy-overwrites-dest）。リンクカードの先は運ばない（L-20261124-nav-links-are-not-assets）。
     * 移動・別 note への複製・Duplicate の共通部品。元は触らない。途中で失敗したらこの複製で作ったものだけ消す。
     * round2 D10: ファイルのカードの実体も dst の files/ へ運ぶ（画像と同じく空いた名前 + src の書き換え — _canvasFileEntries）。
     * - 壊れた JSON: 中身はそのまま複製（画像・ファイルは分からないので運ばない）
     * - 未知の version（D9）: 書き換えられないので、画像・ファイルの名前が変わるなら複製しない（null）
     * opts.sourceRoots: 元が note の外（linkedfd・Finder / エクスプローラー）のとき、運ぶ画像・ファイルの範囲（_canvasImageEntries）
     * opts.attachment（spec 20261208-1235-canvas-as-attachment 2026-12-13 の改め）: 写しの持ち物の印（top-level の attachment）。true = md・ノードの
     * キャンバスとして写す（canvas-attachment.copyCanvasAsAttachment）/ 無い・false = ツリーの項目として写す（Duplicate・別の note への複製 / 移動・
     * 取り込み — 元の印は写さない）。書ける中身だけ（壊れた・未知の version はそのまま写す）
     * @returns { dstAbs, carried: 運んだ画像・ファイルの元の絶対パス, text: 書いた中身 } / null（失敗）
     */
    copyCanvasEntityTo(srcAbs: string, dstFolderPath: string, newId: string, opts?: { title?: string; sourceRoots?: string[]; onCreated?: (absPath: string) => void; attachment?: boolean }): { dstAbs: string; carried: string[]; text: string } | null {
        // spec 20261208-1235-canvas-as-attachment D8: 大きな操作（Move to Other Note）が失敗したときに巻き戻せるよう、作ったものを知らせる
        //（この関数の中の失敗は自分の journal で巻き戻す）
        const journal = new DstCopyJournal(opts?.onCreated);
        try {
            const raw = fs.readFileSync(srcAbs, 'utf8');
            const dstAbs = path.join(dstFolderPath, `${newId}.canvas`);
            if (lexists(dstAbs)) { return null; }
            const parsed = parseCanvasText(raw);
            const carried: string[] = [];
            let text = raw;
            if (parsed.canvas) {
                const entries = this._canvasImageEntries(srcAbs, parsed.canvas, opts?.sourceRoots);
                // spec 20261207-1323 D8（CV-6）: 写す先はいつも note 直下の images/・files/（無ければ作る）。正典の解決（resolveImagesDir）は
                // 移行していない古い note で _notes_md/images を返し、移行の後始末（cleanupOldDirs）が _notes_md ごと消す（canvas の画像を
                // 運ぶ移行は無い）。note 直下の images/・files/ は移行が名前をよけて使う場所（消えない）
                const dstImagesDir = path.join(dstFolderPath, NotesFileManager.MD_IMAGES_SUBDIR);
                const map: Record<string, string> = {};
                let renamed = false;
                for (const en of entries) {
                    if (Object.prototype.hasOwnProperty.call(map, en.src)) { continue; }
                    if (!fs.existsSync(dstImagesDir)) { journal.mkdir(fs.mkdirSync(dstImagesDir, { recursive: true })); }
                    const name = uniqueAssetName(dstImagesDir, path.basename(en.abs));
                    const dstImg = path.join(dstImagesDir, name);
                    journal.file(dstImg);   // まだ無いときだけ巻き戻しの対象（前からあったものは消さない）
                    // 空いた名前でも、宛先が既にあれば書かない（L-20261124-same-name-copy-overwrites-dest — 失敗 = 巻き戻し）
                    fs.copyFileSync(en.abs, dstImg, fs.constants.COPYFILE_EXCL);
                    carried.push(en.abs);
                    const newSrc = path.relative(path.dirname(dstAbs), dstImg).split(path.sep).join('/');
                    map[en.src] = newSrc;
                    if (newSrc !== en.src) { renamed = true; }
                }
                // round2 D10: ファイルのカードの実体も dst の files/ へ（空いた名前 — 前からある同じ名前のファイルを上書きしない）
                const fileEntries = this._canvasFileEntries(srcAbs, parsed.canvas, opts?.sourceRoots);
                const dstFilesDir = path.join(dstFolderPath, NotesFileManager.MD_FILES_SUBDIR);
                const fileMap: Record<string, string> = {};
                for (const en of fileEntries) {
                    if (Object.prototype.hasOwnProperty.call(fileMap, en.src)) { continue; }
                    if (!fs.existsSync(dstFilesDir)) { journal.mkdir(fs.mkdirSync(dstFilesDir, { recursive: true })); }
                    const dstFile = path.join(dstFilesDir, uniqueAssetName(dstFilesDir, path.basename(en.abs)));
                    journal.file(dstFile);
                    fs.copyFileSync(en.abs, dstFile, fs.constants.COPYFILE_EXCL);
                    carried.push(en.abs);
                    const newSrc = path.relative(path.dirname(dstAbs), dstFile).split(path.sep).join('/');
                    fileMap[en.src] = newSrc;
                    if (newSrc !== en.src) { renamed = true; }
                }
                // round2 D2: この版が知らない種類の item・欄が指す実体も運ぶ。形を知らないので src を書き換えられない — 同じ相対パスのまま
                // 置けるときだけ（images/・files/ の直下で、宛先に同じ名前が無い）。名前が変わる（同じ note の Duplicate・宛先に同じ名前・
                // 知っている item と一緒に別の名前へ写した）なら、未知の version と同じく複製しない（null — この複製で作ったものは消す）
                if (!parsed.readOnly) {
                    for (const en of this._canvasUnknownEntries(srcAbs, parsed.canvas, opts?.sourceRoots)) {
                        const has = (m: Record<string, string>) => Object.prototype.hasOwnProperty.call(m, en.src);
                        const knownSrc = has(map) ? map[en.src] : has(fileMap) ? fileMap[en.src] : null;
                        if (knownSrc !== null) {
                            if (knownSrc !== en.src) { journal.rollback(); return null; }
                            continue;
                        }
                        const dstDir = en.src.split(/[\\/]/)[0] === 'images' ? dstImagesDir : dstFilesDir;
                        const dstPath = path.join(dstDir, path.basename(en.abs));
                        const newSrc = path.relative(path.dirname(dstAbs), dstPath).split(path.sep).join('/');
                        if (newSrc !== en.src || lexists(dstPath)) {
                            console.warn('[NotesFileManager] copyCanvasEntityTo refused (an item this version does not know would lose its file):', srcAbs, JSON.stringify(en.src.slice(0, 200)));
                            journal.rollback();
                            return null;
                        }
                        if (!fs.existsSync(dstDir)) { journal.mkdir(fs.mkdirSync(dstDir, { recursive: true })); }
                        journal.file(dstPath);
                        fs.copyFileSync(en.abs, dstPath, fs.constants.COPYFILE_EXCL);
                        carried.push(en.abs);
                    }
                }
                if (!parsed.readOnly) {
                    const canvas = parsed.canvas;
                    canvasModel.rewriteImageSrcs(canvas, map);
                    canvasModel.rewriteFileSrcs(canvas, fileMap);
                    canvas.id = newId;
                    if (opts && typeof opts.title === 'string') { canvas.title = opts.title; }
                    // 持ち物の印は写す先の役目で決める（md・ノードのキャンバス = 付ける / ツリーの項目 = 外す — 2026-12-13 の改め）
                    canvasModel.setAttachment(canvas, !!opts?.attachment);
                    text = canvasModel.serializeCanvas(canvas);
                } else if (renamed) {
                    journal.rollback();
                    return null;
                }
            }
            journal.file(dstAbs);
            fs.writeFileSync(dstAbs, text, { encoding: 'utf8', flag: 'wx' });
            return { dstAbs, carried, text };
        } catch (e) {
            console.error('[NotesFileManager] copyCanvasEntityTo error:', srcAbs, e);
            journal.rollback();
            return null;
        }
    }

    /**
     * spec 20261201-1713-canvas（.md の取り込みと同じ扱い）: note の外の .canvas（linkedfd・Finder / エクスプローラーの D&D）を、
     * この note の canvas の項目として取り込む。複製だけ — 元の canvas・画像は触らない（L-20261027-linkedfd-dnd-deleted-source）。
     * - id = ファイル名は新しい canvas と同じ付け方（generateOutlineId。台帳・disk の両方で空いたもの）。中身の id もそれに合わせる（D4）
     * - title = 中身の title → 元のファイル名（拡張子を除く）。中身の title も同じにする（台帳と中身の title はそろえる）
     * - 画像（item.src = 元の canvas からの相対パス）は note の images/ へ空いた名前で写し、src を書き換える（copyCanvasEntityTo —
     *   L-20261124-same-name-copy-overwrites-dest）。写すのは opts.sourceRoots（linkedfd root・落としたフォルダ。既定は canvas の
     *   フォルダ）の中の実体だけ。外を指すもの・無いもの・絶対パスは写さず src もそのまま
     * - リンクカードの link はそのまま（リンク先の文書は運ばない — L-20261124-nav-links-are-not-assets）
     * - 壊れた JSON・未知の version（D6 / D9）・version の無い JSON（JSON Canvas）は null（呼ぶ側が今までどおり添付で登録する）
     * @returns 台帳に足した canvas の id / null（何も作らない）
     */
    importCanvasFileFromPath(srcAbs: string, parentId: string | null, index: number, opts?: { sourceRoots?: string[] }): string | null {
        let raw: string;
        try {
            if (!srcAbs || !fs.statSync(srcAbs).isFile()) { return null; }
            raw = fs.readFileSync(srcAbs, 'utf8');
        } catch {
            return null;
        }
        const plan = this._planCanvasImport(raw, path.basename(srcAbs));
        if (!plan) { return null; }
        const roots = opts?.sourceRoots && opts.sourceRoots.length > 0 ? opts.sourceRoots : [path.dirname(srcAbs)];
        const r = this.copyCanvasEntityTo(srcAbs, this.mainFolderPath, plan.id, { title: plan.title, sourceRoots: roots });
        if (!r) { return null; }
        return this._registerImportedCanvas(plan.id, plan.title, parentId, index, r.dstAbs, r.text);
    }

    /**
     * importCanvasFileFromPath の中身だけ版（元の場所の分からない D&D — VS Code 版の Finder からの drop。md の registerMarkdownFile と同じ口）。
     * 画像は運べない（場所が分からない。src はそのまま — 件数は呼ぶ側が treeDropWithoutPathItems で知らせる）。読めない中身は null
     */
    importCanvasFromText(text: string, fileName: string, parentId: string | null, index: number): string | null {
        const plan = this._planCanvasImport(text, fileName);
        if (!plan) { return null; }
        const canvas = plan.canvas as { id?: string; title?: string };
        canvas.id = plan.id;
        canvas.title = plan.title;
        // ツリーの項目として取り込む（ほかの note の md・ノードのキャンバスを落とした — 元の持ち物の印は写さない: 2026-12-13 の改め）
        canvasModel.setAttachment(canvas, false);
        const out: string = canvasModel.serializeCanvas(canvas);
        const dstAbs = path.join(this.mainFolderPath, `${plan.id}.canvas`);
        try {
            fs.writeFileSync(dstAbs, out, { encoding: 'utf8', flag: 'wx' });
        } catch (e) {
            console.error('[NotesFileManager] importCanvasFromText write error:', dstAbs, e);
            return null;
        }
        return this._registerImportedCanvas(plan.id, plan.title, parentId, index, dstAbs, out);
    }

    /** 取り込む canvas の id（空いたもの）と title（中身 → ファイル名）。読めない・未知の version・version の無い中身は null */
    private _planCanvasImport(text: string, fileName: string): { id: string; title: string; canvas: object } | null {
        const parsed = parseCanvasText(text);
        if (!parsed.ok || parsed.readOnly || !parsed.canvas) { return null; }
        const id = NotesFileManager.freeCanvasId(this.mainFolderPath, this.getStructure(), NotesFileManager.generateOutlineId());
        const fromContent = typeof parsed.canvas.title === 'string' ? parsed.canvas.title.trim() : '';
        const title = fromContent || path.basename(String(fileName || '')).replace(/\.canvas$/i, '').trim() || 'Untitled';
        return { id, title, canvas: parsed.canvas };
    }

    /** 取り込んだ canvas を台帳の parentId の index に足す（ledger も書いた中身にする — watcher のはね返りを外部変更と取り違えない） */
    private _registerImportedCanvas(id: string, title: string, parentId: string | null, index: number, dstAbs: string, text: string): string {
        this.setCanvasLedger(path.resolve(dstAbs), text);
        const structure = this.getStructure();
        structure.items[id] = { type: 'file', id, title, ext: 'canvas' };
        const siblings = parentId && structure.items[parentId]?.type === 'folder'
            ? (structure.items[parentId] as NoteTreeFolder).childIds
            : structure.rootIds;
        siblings.splice(Math.max(0, Math.min(index, siblings.length)), 0, id);
        this.saveStructure();
        return id;
    }

    /** dst の台帳と disk の両方で空いている canvas の id（itemId がそのまま使えればそれ） */
    private static freeCanvasId(dstFolderPath: string, dstStructure: NoteStructure, itemId: string): string {
        let id = itemId;
        while (dstStructure.items[id] || lexists(path.join(dstFolderPath, `${id}.canvas`))) {
            id = NotesFileManager.generateOutlineId();
        }
        return id;
    }

    /**
     * D5: canvas を別 note へ複製する（元は残す）。画像は運び、空いた名前にして src を書き換える。
     * dst の rootIds 先頭に登録する（Move Other Note と同じ位置）。
     * @returns dst での新 id / null
     */
    copyCanvasToOtherNote(itemId: string, dstFolderPath: string): string | null {
        const item = this.getStructure().items[itemId];
        if (!item || item.type !== 'file' || item.ext !== 'canvas') { return null; }
        if (path.resolve(dstFolderPath) === path.resolve(this.mainFolderPath)) { return null; }
        const srcAbs = this.getCanvasFilePath(itemId);
        if (!srcAbs || !fs.existsSync(srcAbs)) { return null; }
        const dstFm = new NotesFileManager(dstFolderPath);
        const dstStructure = dstFm.getStructure();
        const newId = NotesFileManager.freeCanvasId(dstFolderPath, dstStructure, itemId);
        const r = this.copyCanvasEntityTo(srcAbs, dstFolderPath, newId);
        if (!r) { return null; }
        dstStructure.items[newId] = { type: 'file', id: newId, title: item.title, ext: 'canvas', ...(item.color ? { color: item.color } : {}) };
        dstStructure.rootIds.unshift(newId);
        dstFm.saveStructure();
        return newId;
    }

    /**
     * D5: canvas を別 note へ移動する（moveFileItemToOtherNote の canvas の枝）。複製（copyCanvasToOtherNote と同じ部品）→ dst 登録 →
     * 元の canvas をゴミ箱へ → 運んだ画像・ファイルのうち、残った参照（正典 census — spec 20261207-1323 D1）のどれも使っていないものだけを
     * ゴミ箱へ（数えきれない note では残す — D4。完全に消す API は使わない — CV-4 / CEN-06）。元の canvas をゴミ箱へ移せなければ台帳ごと残す（複製）
     */
    private async _moveCanvasToOtherNote(
        itemId: string,
        item: NoteTreeFile,
        dstFolderPath: string,
        report: assetMover.SourceCleanupReport = assetMover.emptyCleanupReport(),
    ): Promise<string | null> {
        const structure = this.getStructure();
        const srcAbs = this.getCanvasFilePath(itemId);
        if (!srcAbs || !fs.existsSync(srcAbs)) { return null; }
        if (path.resolve(dstFolderPath) === path.resolve(this.mainFolderPath)) { return null; }
        // D6 / D9: 壊れた JSON・未知の version は動かさない（使っている画像が分からない — 元を消すと画像を置いていき、
        // 元の note の Clean Unused Files が唯一の写しを消す）。null = 「移動できませんでした」（複製は元を残すので許す）
        try {
            const p = parseCanvasText(fs.readFileSync(srcAbs, 'utf8'));
            if (!p.ok || p.readOnly) {
                console.warn('[NotesFileManager] _moveCanvasToOtherNote refused (unreadable / unknown version):', srcAbs, p.error);
                return null;
            }
        } catch (e) {
            console.error('[NotesFileManager] _moveCanvasToOtherNote read error:', srcAbs, e);
            return null;
        }
        const dstFm = new NotesFileManager(dstFolderPath);
        const dstStructure = dstFm.getStructure();
        const newId = NotesFileManager.freeCanvasId(dstFolderPath, dstStructure, itemId);
        const r = this.copyCanvasEntityTo(srcAbs, dstFolderPath, newId);
        if (!r) { return null; }
        dstStructure.items[newId] = { type: 'file', id: newId, title: item.title, ext: 'canvas', ...(item.color ? { color: item.color } : {}) };
        dstStructure.rootIds.unshift(newId);
        dstFm.saveStructure();
        // spec 20261208-1235-canvas-as-attachment D1 / D8（レビュー F11）: md・ノードも持っているキャンバス（ツリーにも出ている二重の状態 —
        // 古い版の足し直し・ほかの書き手）は、元をゴミ箱へ移さない。ツリーからだけ外す（移動先には写しがある。元の md の絵・ノードの
        // キャンバスはそのまま開ける — 運んだ画像・ファイルも元のキャンバスが使い続ける）。呼ぶ側が知らせる（report.kept の 'owned'）。
        // ツリーから外すと md・ノードだけのものになる — 持ち物の印を書く（台帳より先に。印の無いもの — rc.7 / rc.8 が直して印を捨てた・手で書いた
        // [[ ]] のリンク — があとで md のリンクを消されても、起動し直してツリーへ戻らない。2026-12-13 レビュー）
        if (this.isOwnedCanvasId(itemId)) {
            report.kept.push({ absPath: path.resolve(srcAbs), reason: 'owned' });
            markAttachedCanvas(path.resolve(srcAbs));
            this.setCanvasAttachmentMark(srcAbs, true);
            this.removeItemFromStructure(structure, itemId);
            this.saveStructure();
            return newId;
        }
        try {
            await assetMover.cleanupSources(
                { root: this.mainFolderPath, kind: 'note', subjects: [srcAbs], subjectTreeIds: [itemId], candidates: r.carried.map((a) => ({ absPath: path.resolve(a) })) },
                (p) => NotesFileManager.moveToTrash(p, isDirectoryPath(p)),
                report,
            );
            for (const d of report.trashed) { this.docCache.evict(d); }
        } catch (e) {
            console.error('[NotesFileManager] _moveCanvasToOtherNote src cleanup error:', e);
        }
        if (lexists(srcAbs)) {
            // 元の canvas をゴミ箱へ移せなかった: 元は台帳ごと残す（移動先に写しがある = 複製）。呼ぶ側が知らせる
            report.subjectKept = true;
            return newId;
        }
        this.forgetCanvasLedger(path.resolve(srcAbs));
        if (this.currentFilePath && path.resolve(this.currentFilePath) === path.resolve(srcAbs)) {
            this.currentFilePath = null;
            this.isDirty = false;
            this.lastJsonString = null;
        }
        this.removeItemFromStructure(structure, itemId);
        this.saveStructure();
        return newId;
    }

    /**
     * D5: canvas を消す（OS のゴミ箱へ — .out / md と同じ）。画像も、ほかの item（.out・md・ほかの canvas）が使っていなければ消す。
     * round2 D10: ファイルのカードの実体（files/）も同じ — ほかの canvas・item が使っていない・ツリーの添付でないものだけ。
     * spec 20261207-1323 D1 / D4 / D6（CV-4 / CEN-06 M2 / CV-2 D3）: 「ほかが使っているか」は正典 census（Clean Unused Files と同じ数え方 —
     * 知らない種類の項目・ほかのフォルダの md・生の HTML・新しい形の canvas も）で数える。数えきれない note では画像・ファイルを残す。
     * canvas 本体をゴミ箱へ移せなければ何もしない（台帳もそのまま — report.subjectKept）
     */
    private async _deleteCanvasFile(filePath: string, report: assetMover.SourceCleanupReport): Promise<void> {
        this.flushSave();
        const abs = path.resolve(filePath);
        const id = path.basename(abs, '.canvas');
        // spec 20261208-1235-canvas-as-attachment D1 / D11（レビュー F11）: md の `[[題]](x.canvas)`・ノードの canvasId も持っている直下の
        // キャンバス（ツリーにも出ている二重の状態 — 古い版の足し直し・ほかの書き手・別のプロセスの自動の登録）は、ツリーから外すだけ
        // （本体はゴミ箱へ移さない — md の絵・ノードのキャンバスが「開けません」にならない。S3 の同期でほかの機械へも広げない）。
        // MCP の fractal_tree delete も同じ道。呼ぶ側が知らせる（report.kept の 'owned'）。ツリーから外すと md・ノードだけのものになる — 持ち物の
        // 印を書く（台帳より先に — 印の無いものがあとで md のリンクを消されても、起動し直してツリーへ戻らない。2026-12-13 レビュー）
        if (this.getCanvasFilePath(id) === abs && this.isOwnedCanvasId(id)) {
            const st = this.getStructure();
            const it = st.items[id];
            markAttachedCanvas(abs);
            this.setCanvasAttachmentMark(abs, true);
            if (it && it.type === 'file' && it.ext === 'canvas') {
                this.removeItemFromStructure(st, id);
                this.saveStructure();
            }
            report.kept.push({ absPath: abs, reason: 'owned' });
            return;
        }
        let owned: string[] = [];
        try {
            const parsed = parseCanvasText(fs.readFileSync(abs, 'utf8'));
            if (parsed.canvas) {
                owned = this._canvasImageEntries(abs, parsed.canvas).map((e) => e.abs)
                    .concat(this._canvasFileEntries(abs, parsed.canvas).map((e) => e.abs));
                // round2 D2: 書ける canvas の、この版が知らない種類の item・欄が指す実体も（複製・移動で運ぶものと同じ範囲）
                if (!parsed.readOnly) { owned = owned.concat(this._canvasUnknownEntries(abs, parsed.canvas).map((e) => e.abs)); }
            }
        } catch { /* 読めない — canvas 本体だけ消す */ }
        await assetMover.cleanupSources(
            { root: this.mainFolderPath, kind: 'note', subjects: [abs], subjectTreeIds: [id], candidates: owned.map((p) => ({ absPath: p })) },
            (p) => NotesFileManager.moveToTrash(p, isDirectoryPath(p)),
            report,
        );
        for (const d of report.trashed) { this.docCache.evict(d); }
        if (lexists(abs)) { report.subjectKept = true; return; }
        this.forgetCanvasLedger(abs);
        if (this.currentFilePath && path.resolve(this.currentFilePath) === abs) {
            this.currentFilePath = null;
            this.isDirty = false;
            this.lastJsonString = null;
        }
        const structure = this.getStructure();
        this.removeItemFromStructure(structure, id);
        this.saveStructure();
    }

    /**
     * v0.207.77 (D&D Feature B): 既存 markdown 文字列を新規 .md ファイルとして
     * _notes_md/<newId>.md に書き込み、構造に index 指定で挿入する。
     * parentId=null → rootIds、parentId=folder → folder.childIds の `index` 位置に挿入。
     * @returns 新しく採番した id (= ファイル名)
     */
    /**
     * TASK-18 (sprint 20260804-145603): mainFolder 直下に既に実在する md を、
     * コピー・リネームせず**そのまま**ツリー構造に登録する（id = ファイル名 stem）。
     * 既に構造に居る id なら何もしない（冪等）。
     */
    registerExistingMdFile(
        id: string,
        title: string,
        parentId: string | null,
        index: number
    ): boolean {
        const filePath = path.join(this.mainFolderPath, `${id}.md`);
        if (!fs.existsSync(filePath)) return false;
        const structure = this.getStructure();
        if (structure.items[id]) return false; // 既登録（冪等）
        structure.items[id] = { type: 'file', id, title: title || 'Untitled', ext: 'md' };
        const siblings = parentId && structure.items[parentId]?.type === 'folder'
            ? (structure.items[parentId] as NoteTreeFolder).childIds
            : structure.rootIds;
        const safeIndex = Math.max(0, Math.min(index, siblings.length));
        siblings.splice(safeIndex, 0, id);
        this.saveStructure();
        return true;
    }

    registerMarkdownFile(
        content: string,
        title: string,
        parentId: string | null,
        index: number
    ): string {
        const id = NotesFileManager.generateOutlineId();
        this.ensureMdDirs();
        const filePath = this.getMdFilePath(id);
        fs.writeFileSync(filePath, content, 'utf8');

        const structure = this.getStructure();
        structure.items[id] = { type: 'file', id, title: title || 'Untitled', ext: 'md' };

        const siblings = parentId && structure.items[parentId]?.type === 'folder'
            ? (structure.items[parentId] as NoteTreeFolder).childIds
            : structure.rootIds;
        const safeIndex = Math.max(0, Math.min(index, siblings.length));
        siblings.splice(safeIndex, 0, id);

        this.saveStructure();
        return id;
    }

    /**
     * v0.207.78 (D&D Feature A): 物理 .md ファイルは残したまま、.note 構造からのみ除去する。
     * outliner cut/paste の「画面上のデータは消す、物理ファイルは消さない」既定挙動と整合させるため、
     * Notes 内 .md を別 .out にドロップした後、コピー元 Notes panel エントリを除去する用途。
     * @returns 除去した md の filePath。currentFile だった場合はクリア。
     */
    unregisterMdFromStructureOnly(mdFileId: string): string | null {
        const structure = this.getStructure();
        const item = structure.items[mdFileId];
        if (!item || item.type !== 'file' || item.ext !== 'md') return null;
        const filePath = this.getMdFilePath(mdFileId);

        this.removeItemFromStructure(structure, mdFileId);
        this.saveStructure();

        if (this.currentFilePath === filePath) {
            this.currentFilePath = null;
            this.isDirty = false;
            this.lastJsonString = null;
        }
        return filePath;
    }

    /**
     * ファイルと対応するページフォルダ (.out のみ) を削除、.note構造からも除去
     * .md ファイルの場合は flat な単一ファイルのみを削除
     * spec 20261207-1323-cleanup-reference-safety D1 / D4 / D6: 消すのは OS のゴミ箱だけ。flat .out の page md は「その .out が持つもの」—
     * 残った参照（正典 census — ほかの .out の node・md のリンク・In-App リンク・台帳の md 項目）のどれも使っていないものだけをゴミ箱へ
     * （使われていれば残す。数えきれない note では残す）。本体をゴミ箱へ移せなければ何もしない（台帳もそのまま — report.subjectKept）
     * @returns 後始末の結果（残したもの・移せなかったもの・数えきれなかった理由 — 呼ぶ側が知らせる）
     */
    async deleteFile(filePath: string): Promise<assetMover.SourceCleanupReport> {
        const report = assetMover.emptyCleanupReport();
        try {
            if (filePath.endsWith('.canvas')) { await this._deleteCanvasFile(filePath, report); return report; }
            // D6: 保存待ちの編集を先に書き出す（ゴミ箱に入る .out を最新にし、残った参照も最新で数える）
            this.flushSave();
            const isMd = filePath.endsWith('.md');
            const id = path.basename(filePath, isMd ? '.md' : '.out');
            // notes-flat-storage (2026-07-07): flat .out（pageDir=".")は per-<id>/ フォルダを持たない。
            // page md はこの .out のノード pageId ごとに basedir 直下 <pageId>.md として存在する。
            // 削除対象の page md 一覧を、.out を消す前に集める。
            const flatPageMdPaths: string[] = [];
            const legacyPageDirAbs = isMd ? null : path.join(this.mainFolderPath, id);
            if (!isMd) {
                try {
                    const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
                    const pageDir = data.pageDir;
                    // flat（pageDir="." or basedir 直下解決）なら page md を個別収集。
                    // 旧 per-<id>/（pageDir="./<id>"）はフォルダごと削除するので個別収集不要。
                    const isLegacyPerId = typeof pageDir === 'string' && pageDir.replace(/^\.\//, '') === id;
                    if (!isLegacyPerId) {
                        const pagesDir = this.getPagesDirPath(data);
                        const nodes = (data.nodes || {}) as Record<string, { isPage?: boolean; pageId?: string }>;
                        for (const n of Object.values(nodes)) {
                            if (n && n.isPage && n.pageId) {
                                const mp = path.join(pagesDir, `${n.pageId}.md`);
                                if (fs.existsSync(mp)) flatPageMdPaths.push(mp);
                            }
                        }
                    }
                    // spec 20261208-1235-canvas-as-attachment D8: ノードのキャンバスも page md と同じく、残った参照を数えてから個別にゴミ箱へ
                    for (const n of Object.values((data.nodes || {}) as Record<string, unknown>)) {
                        const cid = nodeCanvasIdOf(n);
                        const cp = cid ? this.getCanvasFilePath(cid) : null;
                        if (cp && this.canvasEntityExists(cid as string)) { flatPageMdPaths.push(cp); }
                    }
                } catch { /* ignore parse errors — .out 本体だけ消す */ }
            }

            // 本体（と旧 per-<id>/ レイアウトの pageDir フォルダ — この .out だけの場所）はそのままゴミ箱へ。
            // flat .out は mainFolder 共有なのでフォルダを消さず、page md は残った参照を数えてから個別にゴミ箱へ
            const subjects = [filePath];
            if (!isMd && legacyPageDirAbs && fs.existsSync(legacyPageDirAbs)) { subjects.push(legacyPageDirAbs); }
            await assetMover.cleanupSources(
                { root: this.mainFolderPath, kind: 'note', subjects, subjectTreeIds: [id], candidates: flatPageMdPaths.map((p) => ({ absPath: p })) },
                (p) => NotesFileManager.moveToTrash(p, isDirectoryPath(p)),
                report,
            );
            if (subjects.some((p) => lexists(p))) {
                report.subjectKept = true;
                return report;
            }

            if (this.currentFilePath === filePath) {
                this.currentFilePath = null;
                this.isDirty = false;
                this.lastJsonString = null;
            }

            // .note 構造から除去
            const structure = this.getStructure();
            this.removeItemFromStructure(structure, id);
            this.saveStructure();
        } catch (e) {
            console.error('[NotesFileManager] deleteFile error:', e);
        }
        return report;
    }

    /**
     * .out: JSON内 title を変更、.note構造の title も同期
     * .md : FR-TH-01 で先頭 H1 を newTitle に同期（本文保持・冪等・byte skip）、.note構造の title も更新
     *       (tree title はメタデータ items[id].title が正だが、本文 H1 も追従させる)
     */
    renameTitle(filePath: string, newTitle: string): void {
        try {
            // FR-TF §2 :1647: tree file item（files/ 配下の実体パス）は id ベースの別経路。
            //   実体パスを .out/.md の filePath ベースロジック（JSON.parse / setFirstH1）に流さない
            //   （binary を JSON.parse/H1 書換すると破壊するため）。title のみ更新・実体は不変。
            const filesDir = path.resolve(flatLayout.resolveMdFilesDir(this.mainFolderPath));
            if (path.dirname(path.resolve(filePath)) === filesDir) {
                const base = path.basename(filePath);
                const structure = this.getStructure();
                for (const it of Object.values(structure.items)) {
                    if (it.type === 'file' && it.ext === 'file' && it.filename === base) {
                        it.title = newTitle;
                        this.saveStructure();
                        break;
                    }
                }
                return;
            }
            if (filePath.endsWith('.canvas')) {
                // spec 20261201-1713-canvas: 中身の title も書き換える（正典で検査。壊れた / 未知の version は中身に触らず台帳だけ）
                const cid = path.basename(filePath, '.canvas');
                try {
                    const parsed = parseCanvasText(fs.readFileSync(filePath, 'utf8'));
                    if (parsed.ok && !parsed.readOnly && parsed.canvas) {
                        parsed.canvas.title = newTitle;
                        const text: string = canvasModel.serializeCanvas(parsed.canvas);
                        writeFileIfChanged(filePath, text);
                        this.setCanvasLedger(path.resolve(filePath), text);
                    }
                } catch (e) {
                    console.error('[NotesFileManager] renameTitle canvas error:', e);
                }
                const citem = this.getStructure().items[cid];
                if (citem && citem.type === 'file') {
                    citem.title = newTitle;
                    this.saveStructure();
                }
                return;
            }
            const isMd = filePath.endsWith('.md');
            if (!isMd) {
                const content = fs.readFileSync(filePath, 'utf8');
                const data = JSON.parse(content);
                data.title = newTitle;
                fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
            } else {
                // ★FR-TH-01: .md は先頭 H1 を newTitle に同期。
                // _writeFile は private+currentFilePath 専用なので使えない → writeFileIfChanged。
                try {
                    if (fs.existsSync(filePath)) {
                        const body = fs.readFileSync(filePath, 'utf8');
                        writeFileIfChanged(filePath, setFirstH1(body, newTitle)); // 冪等
                    }
                } catch (e) {
                    console.error('[NotesFileManager] renameTitle H1 sync error:', e);
                }
            }

            // .note 構造のタイトルも同期
            const id = path.basename(filePath, isMd ? '.md' : '.out');
            const structure = this.getStructure();
            const item = structure.items[id];
            if (item && item.type === 'file') {
                item.title = newTitle;
                this.saveStructure();
            }
        } catch (e) {
            console.error('[NotesFileManager] renameTitle error:', e);
        }
    }

    /**
     * FR-TH-02: md content の先頭 H1 を tree title (items[id].title) に反映する。
     * 反映したら true（呼び出し側は sendFileListWithStructure で再描画）。
     * - 先頭 H1 が無い content は title を変更しない（H1 消失時は既存 title 維持）。
     * - tree item でない md（subpage / pages 配下 = structure.items に無い）は対象外。
     * - 冪等: title が既に H1 と同じなら false（再描画しない）。
     * - title は H1 の文字（太字・リンク等の印は外す — extractFirstH1）。H1 の書式だけが違う / title を
     *   そのまま H1 に書いた形（rename の `a*b*c` → `# a*b*c`）なら同じとみなし、title を書き換えない。
     */
    syncTitleFromH1(filePath: string, content: string): boolean {
        if (!filePath.endsWith('.md')) { return false; }
        const h1 = extractFirstH1(content);
        if (!h1) { return false; } // 先頭 H1 無し → title 変更しない
        const id = path.basename(filePath, '.md');
        const structure = this.getStructure();
        const item = structure.items[id];
        if (!item || item.type !== 'file') { return false; } // tree item でない md
        if (titleMatchesHeadingText(item.title, h1)) { return false; } // 冪等
        item.title = h1;
        this.saveStructure();
        return true;
    }

    /**
     * 構造内で指定IDのファイルパスを返す
     * 構造に登録された ext を見て .out か .md を解決する (default 'out')
     */
    getFilePathById(fileId: string): string {
        const structure = this.getStructure();
        const item = structure.items[fileId];
        const ext = (item && item.type === 'file' && item.ext) ? item.ext : 'out';
        if (ext === 'md') {
            return this.getMdFilePath(fileId);
        }
        if (ext === 'file') {
            // FR-TF §2 :1709: fake `${id}.file` を返さず実体パス（files/ 配下）へ委譲する。
            //   返り値契約は string（既存 caller が .endsWith 等で string を前提）を維持し、
            //   traversal escape 等で null のときは '' に落とす（openFile('') が readFileSync で
            //   ENOENT → null を返し caller が安全に中断する。fake .file 経路には決して流さない）。
            return this.getTreeFilePath(fileId) ?? '';
        }
        if (ext === 'canvas') {
            return this.getCanvasFilePath(fileId) ?? '';
        }
        if (ext === 'folder') {
            // FR-FLV (data-model §5 #5): folder link は open/md 経路の対象外 — fake `<id>.out` を
            //   返さない（'' で caller が安全に中断。folder の open は folder view 専用経路）。
            return '';
        }
        if (!isKnownTreeFileExt(ext)) {
            // AC-5 前方互換: この版が知らない種類は開かない（fake の <id>.<ext> を outliner で開いて .out の形で上書きしない）
            return '';
        }
        return path.join(this.mainFolderPath, `${fileId}.${ext}`);
    }

    /**
     * 構造のツリー順で最初のファイルIDを返す
     */
    findFirstFileId(): string | null {
        const structure = this.getStructure();
        return this._findFirstFileInIds(structure, structure.rootIds);
    }

    private _findFirstFileInIds(structure: NoteStructure, ids: string[]): string | null {
        for (const id of ids) {
            const item = structure.items[id];
            if (!item) continue;
            // AC-5 前方互換: この版が知らない種類（ツリーに出さない・開かない）は飛ばす。ツリーの添付（ext 'file'）・リンクしたフォルダ
            // （'folder'）も文書ではないので飛ばす（.out として読むと「outliner データが壊れています」— 2026-12-12 目次の先頭の html の添付）
            if (item.type === 'file' && isMainPaneDocExt(item.ext)) return id;
            if (item.type === 'folder') {
                const found = this._findFirstFileInIds(structure, item.childIds);
                if (found) return found;
            }
        }
        return null;
    }

    // ── 検索 ──

    /**
     * ファイル単位でストリーミング検索
     * コールバックでファイルごとの結果を返す
     */
    // FR-DS-01: 旧検索 abort 用 generation カウンタ（新検索発行で旧ループが次 check で return）
    private searchGeneration = 0;

    async searchFilesStreaming(
        query: string,
        options: SearchOptions,
        onResult: (result: SearchResult) => void
    ): Promise<void> {
        const gen = ++this.searchGeneration;
        let regex: RegExp;
        try {
            regex = this.buildSearchRegex(query, options);
        } catch {
            return; // invalid regex
        }
        // FR-SEF-02 (sprint 20260822-203347): ext: フィルタの 4 段ゲート。結果種→拡張子は
        // 第1段='out' / 第2・3段='md' / 第4段=実 extname / canvas の段='canvas'（spec 20261201-1713-canvas）。
        // matchesExt は正典（search-ext-filter.js）に統一（webview / CLI ミラーと同一規則 — inline 再実装禁止）。
        // exts 未指定は全段素通し = 従来不変。
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { matchesExt } = require('./search-ext-filter');
        const exts: string[] | null = options.exts ?? null;

        // 1. .out ファイルを検索
        let outFiles: string[];
        try {
            outFiles = fs.readdirSync(this.mainFolderPath).filter(f => f.endsWith('.out'));
        } catch {
            outFiles = [];
        }

        for (const outFile of matchesExt('out', exts) ? outFiles : []) {
            const filePath = path.join(this.mainFolderPath, outFile);
            try {
                const content = fs.readFileSync(filePath, 'utf8');
                const data = JSON.parse(content);
                const fileId = outFile.replace(/\.out$/, '');
                const matches: SearchMatch[] = [];

                for (const [nodeId, node] of Object.entries(data.nodes || {})) {
                    const n = node as any;
                    if (n.text) {
                        this.findMatches(n.text, regex, 'text', nodeId, matches);
                    }
                    if (n.subtext) {
                        this.findMatches(n.subtext.substring(0, 500), regex, 'subtext', nodeId, matches);
                    }
                }

                if (matches.length > 0) {
                    onResult({
                        fileId,
                        fileTitle: data.title || fileId,
                        fileType: 'out',
                        matches,
                    });
                }
            } catch { /* skip corrupted */ }
        }

        // 2. v0.207.82: _notes_md/ 直下の .md (Notes-md エディタが管理するファイル, フラット化)
        try {
            const mdRoot = this.getMdRootDirPath();
            if (matchesExt('md', exts) && fs.existsSync(mdRoot)) {
                const mdFiles = fs.readdirSync(mdRoot).filter(f => f.endsWith('.md'));
                const structure = this.getStructure();
                for (const mdFile of mdFiles) {
                    const id = mdFile.replace(/\.md$/, '');
                    const item = structure.items[id];
                    if (!item || item.type !== 'file' || item.ext !== 'md') continue;
                    const displayTitle = item.title || id;
                    this.searchMdFile(
                        path.join(mdRoot, mdFile),
                        mdFile, displayTitle, regex, onResult,
                        undefined, undefined
                    );
                }
            }
        } catch { /* skip */ }

        // 3. 各 .out の所有ページ(.md)のみを検索
        // pageDir は複数 outline で共有されるケースがあるため、
        // ディレクトリ内の全 .md を列挙すると他 outline 所有ページまで
        // 拾って「未リンクページ」や重複ヒットの原因になる。
        // よって outline の nodes を走査し、pageId を持つノードに対応する
        // .md だけを検索する。
        for (const outFile of matchesExt('md', exts) ? outFiles : []) {
            try {
                const outPath = path.join(this.mainFolderPath, outFile);
                const outData = JSON.parse(fs.readFileSync(outPath, 'utf8'));
                const pDir = outData.pageDir
                    ? path.resolve(path.dirname(outPath), outData.pageDir)
                    : path.join(this.mainFolderPath, 'pages');
                if (!fs.existsSync(pDir)) continue;
                const outTitle = outData.title || outFile;
                const outFileId = outFile.replace(/\.out$/, '');
                for (const [, n] of Object.entries(outData.nodes || {})) {
                    const nn = n as any;
                    if (!nn || !nn.pageId) continue;
                    const pageId = String(nn.pageId);
                    const mdPath = path.join(pDir, `${pageId}.md`);
                    if (!fs.existsSync(mdPath)) continue;
                    // 表示名フォールバック: (1) node.text → (2) .md先頭見出し → (3) pageId先頭8文字
                    let label = (nn.text || '').trim();
                    if (!label) {
                        try {
                            const mdHead = fs.readFileSync(mdPath, 'utf8').split('\n').slice(0, 20);
                            for (const ln of mdHead) {
                                // 見出し抽出は正典 parseAtxHeadingText に一本化する。
                                // 独自実装は closing hash の**前置空白を要求しない**ため `## C#` から末尾の `#` を
                                // 削っていた（実測: C# → C）。本ファイルは既に extractFirstH1 を 3 箇所で使っており、
                                // **ここだけが独自実装のまま残っていた**（同型集合の取り残し = 失敗 DB 最大クラス）。
                                const ht = parseAtxHeadingText(ln);
                                if (ht) { label = ht; break; }
                            }
                        } catch { /* skip */ }
                    }
                    if (!label) label = pageId.substring(0, 8);
                    const nodeText = label;
                    const displayTitle = `${outTitle} / ${label}`;
                    this.searchMdFile(
                        mdPath,
                        `${pageId}.md`, displayTitle,
                        regex, onResult,
                        outFileId,
                        pageId,
                        nodeText,
                    );
                }
            } catch { /* skip */ }
        }

        // 5. spec 20261201-1713-canvas: キャンバス（台帳の ext:'canvas'）の文字 — タイトル・付箋 / テキスト / 図形の文字・
        //    フレームの名前・矢印のラベル。どの文字を検索するかは正典 canvas-model.listSearchEntries に任せ、
        //    1 行ずつ当てる（ここで item の種類を数え直さない）。リンクカードのタイトル・冒頭はファイルに無いので当たらない（D2）。
        //    match.nodeId = 当たった item / 矢印の id（タイトルは無し）— 結果のクリックで canvas を開いてその item を選び、真ん中に出す。
        //    台帳から引くのは、結果のクリック（notesJumpToNode → getFilePathById）が台帳の ext で canvas として開くため。
        //    壊れた JSON は飛ばす（.out と同じ）。未知の version（読み取り専用 — D9）も読めるので当てる。
        //    第 4 段（添付の抽出・await あり）より先に回す（すぐ返る段を先に出す）
        if (matchesExt('canvas', exts)) {
            try {
                const structure = this.getStructure();
                for (const [id, item] of Object.entries(structure.items)) {
                    if (item.type !== 'file' || item.ext !== 'canvas') { continue; }
                    const canvasPath = this.getCanvasFilePath(id);
                    if (!canvasPath) { continue; }
                    let canvas: { title?: string } | null = null;
                    try { canvas = parseCanvasText(fs.readFileSync(canvasPath, 'utf8')).canvas; } catch { continue; }
                    if (!canvas) { continue; }
                    const entries = canvasModel.listSearchEntries(canvas) as Array<{ id: string | null; text: string }>;
                    const matches: SearchMatch[] = [];
                    for (const entry of entries) {
                        for (const line of String(entry.text).split('\n')) {
                            if (line) { this.findMatches(line, regex, 'text', entry.id || undefined, matches); }
                        }
                    }
                    if (matches.length > 0) {
                        onResult({
                            fileId: id,
                            fileTitle: (typeof canvas.title === 'string' && canvas.title) || item.title || id,
                            fileType: 'canvas',
                            matches,
                        });
                    }
                }
            } catch { /* canvas の段の障害はほかの段の結果に影響させない */ }
        }

        // 4. FR-DS-01 rev.2: files/ 配下の添付中身検索（再帰 walk — cleanup-core listAllFiles 同型）。
        //    files/ は tree file item・node 📎・md 📎 の共有実体置き場（ADRL-0048 決定 4）なので、
        //    1 walk で全種の添付が対象になる（rev.1 の items 台帳走査は node/md 添付を落とすため改訂）。
        //    台帳 items は表示 title の逆引きにのみ使用。抽出は DocExtractCache 経由。
        try {
            const filesDir = flatLayout.resolveMdFilesDir(this.mainFolderPath);
            // TASK-21（手動テスト実測バグ）: 抽出テキストは NFKC 済み（FR-DS-07 = 全角括弧（）→() 等）
            // なのにクエリが生のままだと needle/haystack の正規化が食い違い、全角括弧入りクエリが
            // 非ヒットになる。第 4 段専用に NFKC 正規化クエリの regex を使う（既存 3 段 = 生テキスト
            // 対象の regex は不変 — 片側だけ正規化しない対称性の原則）。
            let attachRegex = regex;
            try {
                const normalizedQuery = query.normalize('NFKC');
                if (normalizedQuery !== query) {
                    attachRegex = this.buildSearchRegex(normalizedQuery, options);
                }
            } catch { /* 正規化 regex が組めない場合は生 regex で続行 */ }
            // filename（files/ 相対）→ 台帳 title の逆引き
            const titleByRel = new Map<string, string>();
            try {
                const structure = this.getStructure();
                for (const item of Object.values(structure.items)) {
                    const it = item as { type?: string; ext?: string; filename?: string; title?: string };
                    if (it && it.type === 'file' && it.ext === 'file' && it.filename && it.title) {
                        titleByRel.set(it.filename, it.title);
                    }
                }
            } catch { /* 台帳が読めなくても walk は続行（title は basename に縮退） */ }

            for (const abs of NotesFileManager.walkContentSearchFiles(filesDir)) {
                if (gen !== this.searchGeneration) { return; }           // 旧検索 abort
                // FR-SEF-02: ext ゲートは抽出の**前**（不要な getOrExtract をスキップ = 副次高速化・
                // キャッシュ状態を汚さない。TC-SEF-02e が counterfactual 番人）
                if (!matchesExt(path.extname(abs).slice(1), exts)) { continue; }
                const res = await this.docCache.getOrExtract(abs);       // await 単位で yield
                if (gen !== this.searchGeneration) { return; }
                if (res.skipReason) { continue; }                        // 記録済み・結果には出さない（FR-DS-08）
                const rel = path.relative(filesDir, abs);
                const matches: SearchMatch[] = [];
                for (let i = 0; i < res.lines.length; i++) {
                    const before = matches.length;
                    this.findMatches(res.lines[i].text, attachRegex, 'content', undefined, matches);
                    if (matches.length > before) {
                        matches[matches.length - 1].lineNumber = i;      // 0-based（既存 md 検索と同じ）
                        // FR-DS-09: 位置メタ（p.5 / slide 3 / シート名!B12）— docx は undefined
                        matches[matches.length - 1].loc = res.lines[i].loc;
                    }
                }
                if (matches.length > 0) {
                    onResult({
                        fileId: `files/${rel}`,                          // rev.2: 同定は files/ 相対パス
                        fileTitle: titleByRel.get(rel) || path.basename(abs),
                        fileType: 'file',
                        matches,
                    });
                }
            }
        } catch { /* 第 4 段の障害は既存 3 段の結果に影響させない */ }
    }

    /**
     * FR-DS-01 rev.3（sprint 20260815）: files/ 配下の全ファイルを再帰列挙する。
     * 拡張子フィルタは撤廃 — 対象判定（専用抽出 / テキスト sniff / binary skip）は
     * extractDocText 内側に一元化（design §2。walk は列挙だけを担う）。
     * symlink は追わない（isFile/isDirectory は lstat 相当の Dirent 判定 — files/ 外への
     * escape を構造的に防ぐ。ADRL-0040 の防御思想）。walk 順は決定的（名前昇順）。
     */
    private static walkContentSearchFiles(dir: string): string[] {
        const result: string[] = [];
        const walk = (d: string): void => {
            let entries: fs.Dirent[];
            try {
                entries = fs.readdirSync(d, { withFileTypes: true });
            } catch { return; }
            entries.sort((a, b) => a.name.localeCompare(b.name));
            for (const entry of entries) {
                const full = path.join(d, entry.name);
                if (entry.isDirectory()) {                // symlink dir は isDirectory()=false → 追わない
                    walk(full);
                } else if (entry.isFile()) {              // symlink file も isFile()=false → 対象外
                    result.push(full);
                }
            }
        };
        walk(dir);
        return result;
    }

    private searchMdFile(
        filePath: string,
        fileId: string,
        fileTitle: string,
        regex: RegExp,
        onResult: (result: SearchResult) => void,
        parentOutFileId?: string,
        pageId?: string,
        parentNodeText?: string,
    ): void {
        try {
            const content = fs.readFileSync(filePath, 'utf8');
            const lines = content.split('\n');
            const matches: SearchMatch[] = [];
            for (let i = 0; i < lines.length; i++) {
                // DOMレンダ後のテキストノードと occurrence を一致させるため
                // markdown 構文を正規化してから検索する:
                //   - 画像 ![alt](url) は丸ごと削除（レンダ後 <img> は text node を持たない）
                //   - リンク [text](url) は text 部分のみ残す（url は href 属性になる）
                const normalized = lines[i]
                    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
                    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
                    .substring(0, 200);
                const lineMatches: SearchMatch[] = [];
                this.findMatches(normalized, regex, 'content', undefined, lineMatches);
                for (const m of lineMatches) {
                    m.lineNumber = i;
                    matches.push(m);
                }
            }
            if (matches.length > 0) {
                onResult({
                    fileId, fileTitle, fileType: 'md', matches,
                    parentOutFileId,
                    pageId,
                    mdFilePath: parentOutFileId ? undefined : filePath,
                    parentNodeText,
                });
            }
        } catch { /* skip */ }
    }

    private findMatches(
        text: string,
        regex: RegExp,
        field: 'text' | 'subtext' | 'content',
        nodeId: string | undefined,
        matches: SearchMatch[]
    ): void {
        regex.lastIndex = 0;
        const m = regex.exec(text);
        if (m) {
            matches.push({
                nodeId,
                field,
                lineText: text.substring(0, 200),
                matchStart: m.index,
                matchEnd: m.index + m[0].length,
            });
            regex.lastIndex = 0;
        }
    }

    private buildSearchRegex(query: string, options: SearchOptions): RegExp {
        let pattern: string;
        if (options.useRegex) {
            pattern = query;
        } else {
            pattern = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        }
        const flags = options.caseSensitive ? 'g' : 'gi';
        if (options.wholeWord) {
            // FR-MLG-02 (sprint 20260818-183407): 旧 \b は ASCII \w 基準で CJK クエリが全滅・
            // é 末尾が false negative。CJK 素通し + Unicode lookaround の共有 helper に一本化
            // （webview notes-file-panel.js / CLI fractal-search.mjs ミラーと同一規則 — ADRL-0080）。
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const { buildWholeWordRegex } = require('./whole-word');
            return buildWholeWordRegex(pattern, query, flags);
        }
        return new RegExp(pattern, flags);
    }

    // ── Daily Notes ──

    /**
     * dailynotes.out が存在しなければ作成し、outline.note にも登録
     * @returns dailynotes.out のフルパス
     */
    ensureDailyNotesFile(): string {
        const filePath = path.join(this.mainFolderPath, 'dailynotes.out');

        if (!fs.existsSync(filePath)) {
            // notes-flat-storage (2026-07-07): 新規 .out は flat 規約 (createOutlineFile と同一)。
            // ヒント無しだと notesArchiveTasks 等の書き込み側が旧 <basename>/ レイアウトを
            // 新規に作ってしまい移行ゲートが再発する (sprint 20260812-171126)。
            const initialData = {
                version: 1,
                title: 'Daily Notes',
                pageDir: flatLayout.FLAT_OUT_HINTS.pageDir,
                imageDir: flatLayout.FLAT_OUT_HINTS.imageDir,
                fileDir: flatLayout.FLAT_OUT_HINTS.fileDir,
                rootIds: [] as string[],
                nodes: {} as Record<string, unknown>,
            };
            fs.writeFileSync(filePath, JSON.stringify(initialData, null, 2), 'utf8');

            // outline.note に登録
            const structure = this.getStructure();
            if (!structure.items['dailynotes']) {
                structure.items['dailynotes'] = {
                    type: 'file' as const,
                    id: 'dailynotes',
                    title: 'Daily Notes',
                };
                // rootIds の先頭に追加
                structure.rootIds.unshift('dailynotes');
                this.saveStructure();
            }
        }

        return filePath;
    }

    /**
     * 年→月→日の階層ノードを作成/確認
     * 既存ノードがあれば再利用、なければ新規作成
     * @returns { dayNodeId: string, modified: boolean }
     */
    ensureDailyNode(
        data: any,
        year: string,
        month: string,
        day: string
    ): { dayNodeId: string; modified: boolean } {
        let modified = false;

        // 年ノード検索/作成
        let yearNodeId = this.findChildByText(data, null, year);
        if (!yearNodeId) {
            yearNodeId = this.addNodeToData(data, null, year, 'first');
            modified = true;
        }

        // 月ノード検索/作成
        let monthNodeId = this.findChildByText(data, yearNodeId, month);
        if (!monthNodeId) {
            monthNodeId = this.addNodeToData(data, yearNodeId, month, 'first');
            modified = true;
        }

        // 日ノード検索/作成
        let dayNodeId = this.findChildByText(data, monthNodeId, day);
        if (!dayNodeId) {
            dayNodeId = this.addNodeToData(data, monthNodeId, day, 'first');
            modified = true;
        }

        return { dayNodeId, modified };
    }

    /**
     * 指定親の直接子ノードから text が一致するものを検索
     */
    private findChildByText(data: any, parentId: string | null, text: string): string | null {
        const childIds = parentId ? (data.nodes[parentId]?.children || []) : data.rootIds;
        for (const childId of childIds) {
            if (data.nodes[childId]?.text === text) {
                return childId;
            }
        }
        return null;
    }

    /**
     * data JSON にノードを追加（outliner-model.js と同等のロジックをホスト側で実行）。
     * spec 20261216-0102-mcp-remaining-parity（L-20261109-new-out-node-format）: ノードの欄は outliner-model.js の addNode と同じ
     * （images・filePath も — 前は無かった。日の年 → 月 → 日のノードがこれで作られる）
     */
    addNodeToData(data: any, parentId: string | null, text: string, position: 'first' | 'last'): string {
        const nodeId = 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

        const node: Record<string, unknown> = {
            id: nodeId,
            parentId: parentId,
            children: [],
            text: text,
            tags: [],
            isPage: false,
            pageId: null,
            collapsed: false,
            checked: null,
            subtext: '',
            images: [],
            filePath: null,
        };

        data.nodes[nodeId] = node;

        if (parentId) {
            if (!data.nodes[parentId].children) {
                data.nodes[parentId].children = [];
            }
            if (position === 'first') {
                data.nodes[parentId].children.unshift(nodeId);
            } else {
                data.nodes[parentId].children.push(nodeId);
            }
        } else {
            if (position === 'first') {
                data.rootIds.unshift(nodeId);
            } else {
                data.rootIds.push(nodeId);
            }
        }

        return nodeId;
    }

    /**
     * クリーンアップ
     */
    dispose(): void {
        if (this.saveTimer) {
            clearTimeout(this.saveTimer);
            this.saveTimer = null;
        }
        if (this.isWritingTimer) {
            clearTimeout(this.isWritingTimer);
            this.isWritingTimer = null;
        }
        this.isWriting = false;
        if (this.isWritingStructureTimer) {
            clearTimeout(this.isWritingStructureTimer);
            this.isWritingStructureTimer = null;
        }
        this.isWritingStructure = false;
        if (this.isDirty && this.lastJsonString && this.currentFilePath) {
            try {
                fs.writeFileSync(this.currentFilePath, this.lastJsonString, 'utf8');
            } catch {
                // ignore on dispose
            }
        }
        this.currentFilePath = null;
        this.isDirty = false;
        this.lastJsonString = null;
        this.structure = null;
    }
}

/**
 * Daily Notes の日のノードの文字（年 = 4 桁・月 / 日 = 2 桁 — ensureDailyNode に渡す）。日付はその機械の時刻（画面の Daily Notes と同じ — new Date() の
 * getFullYear / getMonth / getDate）。spec 20261216-0102-mcp-remaining-parity D1: 画面（notesOpenDailyNotes・notesNavigateDailyNotes・notesNavigateToDate）と
 * MCP の fractal_add の daily が同じ関数で日のノードの文字を決める
 */
export function dailyDateParts(date: Date): { year: string; month: string; day: string } {
    return {
        year: String(date.getFullYear()),
        month: String(date.getMonth() + 1).padStart(2, '0'),
        day: String(date.getDate()).padStart(2, '0'),
    };
}
