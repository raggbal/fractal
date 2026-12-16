#!/usr/bin/env node
/**
 * fractal-mcp — Fractal（Notes / Outliner .out / outline.note / page md / Canvas .canvas）を読み書きする MCP サーバー（stdio）。
 * キャンバスの中身は fractal_canvas が画面と同じ正典の関数で書く（spec 20261215-1541-mcp-canvas-write / ADR-0022）。
 *
 * spec 20261027-1700-mcp-full-ops / ADR-0012:
 * - このファイルは「ソースの入口」。実行するのは esbuild で 1 ファイルにした agent-capability/plugin/server/server.mjs
 *   （`npm run compile` か `node agent-capability/server-src/build.mjs` で作る。SDK・zod・src/shared の正典を全部含む）。
 *   ここは TypeScript（server-src/src/*.ts）を import するので、node で直接は起動できない。
 * - 中身の処理は src/shared の正典（拡張機能と同じ関数）と webview と同じ OutlinerModel を呼ぶ（server-src/src/*.ts）。
 *   書き込みは 1 本ずつ・tmp + rename・Notes フォルダの中だけ・expectedHash（contentHash）で楽観ロック。
 * - 検索（fractal_search / list_folders）と summary は従来の CLI（server-src/cli/*.mjs）を同じ bundle の
 *   `--fractal-cli <name>` で子プロセスとして走らせる（timeout と出力上限を保つ）。
 * - 公式 SDK（@modelcontextprotocol/sdk）の McpServer + stdio transport。引数の型・必須・enum は zod で検査する
 * - stdout には JSON-RPC 以外を書かない（ログは stderr）
 */
import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { main as searchMain } from '../cli/fractal-search.mjs';
import { main as summaryMain } from '../cli/fractal-summary.mjs';
import { ToolError } from './guard.ts';
import { toolGet, toolResolve, toolListNotes, toolDoctor, resolveSummaryNode } from './tools-read.ts';
import { toolAdd, toolModify, toolAttach, toolTree } from './tools-write.ts';
import { toolCanvas } from './tools-canvas.ts';
// spec 20261216-0102-mcp-remaining-parity D2 / D5: Clean Unused Files（fractal_cleanup）
import { toolCleanup } from './tools-cleanup.ts';
import { canvasOpsSchema } from './canvas-schema.ts';
import { toolDatabase, DATABASE_TOOL_DESCRIPTION } from './tools-database.ts';
import { databaseOpsSchema } from './database-schema.ts';
import { toolDiagram } from './tools-diagram.ts';
import { diagramNodesSchema, diagramGroupsSchema, diagramEdgesSchema, diagramCoordSchema, diagramKinds, diagramDirections, diagramRectSchema, diagramMaxSideSchema } from './diagram-schema.ts';
// spec 20261216-0102-mcp-remaining-parity D2: Fractal の一覧・同期の設定（fractal_notes）・リンクしたフォルダの中（fractal_folder）
import { notesToolDef, toolNotes, toolListFolders, noteSyncResolver } from './tools-notes.ts';
import { folderToolDef, toolFolder } from './tools-folder.ts';
// spec 20261216-0347-icon-library-manager D7: キャンバスのアイコン集の置き場（fractal_icon_libraries）
import { toolIconLibraries, ICON_LIBRARY_OPS, ICON_LIBRARIES_TOOL_DESCRIPTION } from './tools-icon-libraries.ts';
import { setRegisteredNotesProvider } from './runtime.ts';
// spec 20261216-0102-mcp-remaining-parity: .out の設定とマインドマップ（fractal_outliner）
import { toolOutliner } from './tools-outliner.ts';
import { outlinerOpsSchema } from './outliner-schema.ts';
// データモデルの説明の原本は skill の参照 md（1 か所）。fractal_structure はこれを bundle に埋め込んで返す
import STRUCTURE_MD from '../../plugin/skills/fractal/references/structure.md';
// Database・ガント・DB リンクの書き方（fractal_database — spec 20261215-2351-mcp-database-gantt D7）。fractal_structure が 2 つ目の文書で返す
import DATABASE_MD from '../../plugin/skills/fractal/references/database.md';

const SELF = fileURLToPath(import.meta.url);
const TIMEOUT_MS = 120_000;
const MAX_BUFFER = 10 * 1024 * 1024;


// ─── 引数の型 ───────────────────────────────────────

function noDash(what) { return z.string().min(1).refine((v) => !v.startsWith('-'), { message: `${what} は "-" で始められません` }); }
const P = (description) => noDash('パス').describe(description).optional();
const PL = (description) => z.array(noDash('パス')).describe(description).optional();
const T = (description) => z.string().describe(description).optional();
const TL = (description) => z.array(noDash('値')).describe(description).optional();
const B = (description) => z.boolean().describe(description).optional();
const N = (description) => z.number().int().min(1).describe(description).optional();
const MATCH = z.enum(['exact', 'prefix', 'contains']).describe('本文 / タイトルで指定したときの一致のしかた。exact（既定・完全一致）/ prefix（前方一致）/ contains（部分一致）。2 件以上に一致したら書き込まずに AMBIGUOUS（candidates に id・本文・パンくず）を返す').optional();
const HASH = (what) => z.string().describe(`${what} の contentHash（fractal_get / fractal_resolve の返り値）。今の内容と違えば書かずに CONFLICT を返す。省略すると「ロック無し」で書く（返り値の lock: "none"）`).optional();
const NODE_POS = z.enum(['child', 'first', 'after', 'before']).describe('位置（Fractal の画面と同じ）。child（既定）= 基準ノードの子の末尾（基準が無ければルートの末尾）/ first = 子の先頭 / after = 基準ノードの直後の兄弟 / before = 直前の兄弟').optional();
const MD_POS = z.enum(['end', 'start']).describe('md の中の位置。end（既定）= heading の節の末尾（heading 無しなら本文の末尾）/ start = heading の直後（heading 無しなら先頭 H1 の直後）').optional();
const DRY = B('true なら書き込まず、Notes フォルダの写しで同じ処理を走らせて「何が変わるか」（changed / created / trashed）だけを返す');
// spec 20261216-0102-mcp-remaining-parity: fractal_attach の relink / inapp-link の元と先（中の欄も strict — 綴りの違う欄を黙って捨てない）
const RELINK_FROM = z.strictObject({
    noteDir: P('ツリーの項目のとき: その項目のツリーの Notes フォルダ（item と一緒に）'),
    item: T('ツリーの項目（md / 添付 / キャンバス — inapp-link は .out も）の id / タイトル / 絶対パス'),
    note: P('ノードの添付のとき: .out の絶対パス（node と一緒に）'),
    node: T('ノード（id か本文）'),
    asset: z.enum(['file', 'page', 'canvas']).describe('ノードの添付の種類（ノードが 2 つ以上持つときに選ぶ。inapp-link は "page" = ページのリンク）').optional(),
    md: P('md のリンクのとき: リンクのある md の絶対パス（href と一緒に）'),
    href: T('md のリンクの href（fractal_get の md の subpages / files / canvases の href そのまま）'),
}).describe('元: { noteDir, item }（ツリーの項目）/ { note, node, asset? }（ノードの添付・inapp-link はノード / ページ）/ { md, href }（md のリンク）のどれか 1 つ');
const RELINK_TO = z.strictObject({
    tree: P('ツリーへ: Notes フォルダの絶対パス（parentFolder / after / position — 既定 = ルートの先頭）'),
    parentFolder: T('tree: 仮想フォルダ（id かタイトル。"root" = ルート）'),
    after: T('tree: この項目の直後'),
    position: z.enum(['first', 'last', 'child', 'after', 'before']).describe('tree: first（既定）/ last。note: child（既定 = parent の子の末尾。parent 無し = ルートの末尾）/ first / after / before').optional(),
    note: P('ノードへ: .out の絶対パス（parent / position）'),
    parent: T('note: 基準ノード（id か本文。省略 = ルート）'),
    md: P('md へ: md の絶対パス（heading / mdPosition — 既定 = 本文の末尾）'),
    heading: T('md: リンクを入れる見出し（テキストか "親 > 子"）'),
    mdPosition: MD_POS,
}).describe('先: { tree, parentFolder?, after?, position? } / { note, parent?, position? } / { md, heading?, mdPosition? } のどれか 1 つ');

// ─── 実行 ──────────────────────────────────────────

function runScript(cli, args, okExitCodes = [0]) {
    return new Promise((resolve) => {
        execFile(process.execPath, [SELF, '--fractal-cli', cli, ...args], { timeout: TIMEOUT_MS, maxBuffer: MAX_BUFFER, encoding: 'utf-8' }, (err, stdout, stderr) => {
            const code = err ? (typeof err.code === 'number' ? err.code : null) : 0;
            if (code !== null && okExitCodes.includes(code)) {
                resolve({ ok: true, stdout: stdout || '', stderr: stderr || '' });
                return;
            }
            const why = err?.killed ? `timeout（${TIMEOUT_MS / 1000} 秒）` : err?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ? '出力が大きすぎます' : `exit ${code ?? err?.code}`;
            resolve({ ok: false, message: `fractal-${cli} が失敗しました（${why}）\n${(stderr || stdout || '').trim()}` });
        });
    });
}

const text = (s) => ({ content: [{ type: 'text', text: s }] });
const json = (o) => text(JSON.stringify(o, null, 2));
const fail = (code, message, details = {}) => ({ isError: true, content: [{ type: 'text', text: JSON.stringify({ ok: false, error: { code, message, ...details } }, null, 2) }] });

/** handler の例外を isError の JSON にそろえる（ToolError は code 付き） */
const wrap = (fn) => async (a) => {
    try {
        return await fn(a ?? {});
    } catch (e) {
        if (e instanceof ToolError) { return fail(e.code, e.message, e.details); }
        console.error('[fractal-mcp]', e);
        return fail('FAILED', String(e?.message || e));
    }
};

async function cliText(cli, args, okExitCodes) {
    const r = await runScript(cli, args, okExitCodes);
    if (!r.ok) { throw new ToolError('FAILED', r.message); }
    return r.stdout || r.stderr || '(出力なし)';
}

/** 登録済み Notes フォルダ（VS Code 系 / Electron の設定から） */
async function discoverFolders() {
    const out = await cliText('search', ['--list-folders', '--json']);
    try { return JSON.parse(out).folders || []; } catch { return []; }
}

const folderArgs = (a) => (a.folders?.length ? a.folders.flatMap((f) => ['--folder', f]) : ['--auto']);

/**
 * spec 20261207-1323-cleanup-reference-safety D1 / D3 / D7: 登録した note の一覧（後始末・doctor が、ほかの note からの参照を UI の
 * Clean Unused Files と同じに数える）。fractal_list_folders と同じ登録簿を子プロセスで読むので、続けて呼ぶときは使い回す（REGISTRY_TTL_MS）。
 * 読めなければ throw（後始末は何も消さず理由を返す — fail closed）
 */
const REGISTRY_TTL_MS = 30_000;
let registryCache = null;
async function registeredNoteFolders() {
    if (registryCache && Date.now() - registryCache.at < REGISTRY_TTL_MS) { return registryCache.folders; }
    const out = await cliText('search', ['--list-folders', '--json']);
    const folders = (JSON.parse(out).folders || []).map((f) => f && f.path).filter((p) => typeof p === 'string' && p);
    registryCache = { at: Date.now(), folders };
    return folders;
}

/** [key, flag, kind] の表から CLI 引数を組み立てる。kind: 'value' | 'bool' | 'list' */
function flags(a, spec) {
    const out = [];
    for (const [key, flag, kind = 'value'] of spec) {
        const v = a[key];
        if (v === undefined || v === false) continue;
        if (kind === 'bool') out.push(flag);
        else if (kind === 'list') for (const x of v) out.push(flag, x);
        else out.push(flag, String(v));
    }
    return out;
}

// ─── tools ─────────────────────────────────────────

async function startServer() {
    setRegisteredNotesProvider(registeredNoteFolders);
    const server = new McpServer(
        { name: 'fractal', version: '2.0.0' },
        {
            instructions: [
                'Fractal（アウトライナー .out / outline.note / page md / キャンバス .canvas）を読み書きする tools。初めて触るときは fractal_structure を読む。',
                '手順: (1) 対象を fractal_resolve（タイトル → 絶対パス / id）か fractal_get（中身と contentHash）で特定する。Notes フォルダが分からなければ fractal_list_folders / fractal_list_notes。候補が複数ならユーザーに選んでもらう',
                '(2) 書き込み（fractal_add / fractal_modify / fractal_attach / fractal_tree / fractal_canvas / fractal_diagram / fractal_database / fractal_notes / fractal_folder / fractal_cleanup / fractal_icon_libraries）は expectedHash に読んだときの contentHash を付ける。CONFLICT なら読み直してやり直す。md の本文は自分で直接編集してよい（H1 を変えるときは fractal_tree rename（md item）/ fractal_modify set-text（page）。画像・添付・subpage は fractal_attach / fractal_add。.out / outline.note / .canvas / outline.relations は直接書かない。キャンバスの中身（付箋・図形・線・フレーム・レイヤー・画像）は fractal_canvas で書き、図（構成図・流れ図など — 座標を計算しない）は fractal_diagram で描き・絵で見る。改名・削除・複製・移動は fractal_tree。.out の Database の列・セル・選択肢・ガントチャート・DB リンクは fractal_database。Fractal の一覧（.fractal）・同期の設定・ノートの同期先は fractal_notes、リンクしたフォルダの中は fractal_folder。キャンバスのアイコン集（PC に 1 つの ~/.fractal/icon-libraries.json — 画面のアイコンの一覧と fractal_diagram の icons・place-icon が読む）を見る・足す・名前・外す・並べ替え・各社から取り込むのは fractal_icon_libraries（expectedHash は無い — 書く前に libraries で今の並びを見る））',
                '(3) 返り値の JSON（nodeId / pageId / absPath / contentHash）で次の操作を続ける。本文で指定して AMBIGUOUS になったら candidates の id を使う',
                '.out の表示モード・タスクモード・完了を隠す・アーカイブ・ピン留めのタグ・検索のフォーカス・マインドマップは fractal_outliner（expectedHash も同じ）。ノードのサブテキスト・折りたたみ・インデント・画像・添付を外す・複製・分割 / 結合・キャンバスを外す・md を行ごとにノードへは fractal_modify の op。',
                '削除・移動・ページ解除の前は dryRun で確かめられる。削除は OS のゴミ箱へ移す。使われていないファイルの掃除（Clean Unused Files）は fractal_cleanup — 既定は一覧を見せるだけ、消すのはユーザーに確かめてから渡した id だけ。',
                'ツリーの色・お気に入り・フォルダの開閉・ノートの名前・まとめて動かす・外のファイル / md / フォルダの取り込み・folderLink は fractal_tree の op（set-color / set-favorite / set-collapsed / set-note-title / move-items / import / link-folder / relink-folder）、ツリーの項目 ⇄ ノードの添付 ⇄ md のリンクの付け替え・md のリンクの複製・draw.io・キャンバスの名前・In-App リンクは fractal_attach の op（relink / duplicate-link / drawio / canvas-title / inapp-link）、日のノート（Daily Notes）は fractal_add の daily。',
                'HTML を note に入れるときは、画像・ファイルを HTML と同じフォルダかその下に置いて相対パスで参照し、fractal_attach の files で添付する（参照先は images/ files/ へコピーされ URL が書き換わる。外を指す参照は取り込まない）。note の files/ に HTML を直接書かない。',
            ].join('\n'),
        },
    );
    // 書く tool は一番上の引数も strict（綴りの違う欄 — dryrun・expected_hash など — を黙って捨てて本当に書く・ロック無しで書くことをしない。
    // ops の中は前から strict — canvas-schema.ts。2026-12-15 レビュー 4）
    const WRITE_TOOLS = new Set(['fractal_add', 'fractal_modify', 'fractal_attach', 'fractal_tree', 'fractal_canvas', 'fractal_diagram', 'fractal_database', 'fractal_notes', 'fractal_folder', 'fractal_cleanup', 'fractal_icon_libraries']);
    const reg = (name, def, handler) => server.registerTool(name,
        // 素の shape だけを strict に包む（自分で z.strictObject を作った tool — fractal_notes・fractal_folder — はそのまま）
        WRITE_TOOLS.has(name) && def.inputSchema && typeof def.inputSchema.safeParse !== 'function' ? { ...def, inputSchema: z.strictObject(def.inputSchema) } : def, wrap(handler));

    // ── 読む ──

    reg('fractal_structure', {
        description: 'Fractal の Notes / Outliner(.out) / outline.note / Page(md) / Canvas(.canvas) / 画像・ファイルのデータモデルと、Notes フォルダの見つけ方の説明を返す（Markdown の文書）。2 つ目の文書は .out の Database・ガントチャート・DB リンクの書き方（fractal_database）。Fractal のファイルを読む・書く前に一度読む。',
        annotations: { readOnlyHint: true },
    }, async () => ({ content: [{ type: 'text', text: STRUCTURE_MD }, { type: 'text', text: DATABASE_MD }] }));

    reg('fractal_list_folders', {
        description: '登録済みの Fractal Notes フォルダ（VSCode / Cursor / Kiro / VSCodium / Antigravity の globalState と Notes 一覧ファイル、Electron の設定から自動検出）を JSON で返す: { folders: [{ path, name（note の表示名）, dirName, sources }], fractals: [{ path, name, contentHash, notes（並び）, sync（その Fractal の同期の設定 { enabled, target, autoSync, s3Location? } か null）, writable（fractal_notes で書けるか — ~/.fractal の直下だけ）, readOnly?, error?, registeredIn? }] }（fractals = Fractal の一覧 .fractal — ~/.fractal の直下と、VS Code 系・デスクトップ版の Fractal List に登録した一覧。registeredIn = 登録した画面 — 無ければどの画面にも出ていない）。',
        annotations: { readOnlyHint: true },
    }, async () => json(toolListFolders(await cliText('search', ['--list-folders', '--json']))));

    reg('fractal_list_notes', {
        description: 'note（Notes フォルダ = outline.note のあるフォルダ）の一覧と、各 note のツリーの項目（.out / md / キャンバス canvas / 添付 file / 仮想 folder / folderLink）を JSON で返す。folders を渡したらそのフォルダだけを見る（自動検出しない）。返り値: { notes: [{ noteDir, noteTitle, noteTitleSet（false = 名前を付けていない — フォルダ名で出している）, dirName, outlineNotePath, contentHash, counts, favorites（お気に入りの id の並び — 画面の Favorites と同じく実体のある項目だけ）, sync: { location（ノートの同期先 — outline.note の { kind: "s3", bucketPath, uri }（パスが空なら empty: true）/ { kind: "gdrive", folder: { id, name } } / { kind: "none", googleDriveFolderCleared: true }（Google Drive を外した）/ null（決めていない）— fractal_get の sync.location と同じ形。読むだけ）, established（この PC でその組をもう同期したか — 自動同期はそれからだけ）, fractals（このノートを含む Fractal の一覧と同期の設定・registered = 画面の Fractal List に登録した一覧か）, effective（実効の同期先 — 画面の Fractal List に登録した一覧だけから。登録していない一覧の設定は画面も使わない）}, items?: [{ id, type: out|md|canvas|file|folder|folderLink, title, folderPath, absPath, exists, color?（ツリーの色）, favorite?, collapsed?（フォルダの開閉） }] }] }。items は folders / noteName を指定したとき（または includeItems: true）だけ出る。同期先・Fractal の同期の設定を変えるのは fractal_notes。',
        inputSchema: {
            folders: PL('Notes フォルダの絶対パス（省略時は登録済みを自動検出）'),
            noteName: TL('note 名（noteTitle かフォルダ名）の部分一致で絞る'),
            includeItems: B('各 note のツリーの項目を出す（既定: folders / noteName 指定時だけ）'),
        },
        annotations: { readOnlyHint: true },
    }, async (a) => json(await toolListNotes(a, discoverFolders, noteSyncResolver)));

    reg('fractal_resolve', {
        description: 'タイトルや本文から対象（note / ツリーの項目 / ノード / page / md の見出し）を特定して、絶対パス・id・contentHash を返す。完全一致が既定（match で prefix / contains）。1 件ならその 1 件を { ok, result } で返し、2 件以上なら isError の AMBIGUOUS で候補（kind / title / id / absPath / パンくず）を返す（ユーザーに選んでもらう）。0 件は NOT_FOUND。kind: note（note の表示名）/ item（outline.note の .out・md・キャンバス・添付・フォルダ）/ page（page ノード。node の本文か page md の H1）/ node（.out のノード。within で .out を指定すると速い）/ heading（within の md の見出し）/ any（既定 = note + item + page）。result の例: { kind: "item", type: "md", title, itemId, noteDir, absPath, contentHash } / { kind: "page", nodeId, outPath, pageMdPath, contentHash }。',
        inputSchema: {
            query: z.string().min(1).describe('探すタイトル / 本文 / 見出し（または id）'),
            kind: z.enum(['any', 'note', 'item', 'node', 'page', 'heading']).describe('探す対象の種類（既定 any = note・ツリーの項目・page）').optional(),
            match: MATCH,
            folders: PL('探す Notes フォルダ（省略時は登録済みを全部）'),
            within: P('この .out のノード / この md の見出しの中だけを探す（絶対パス）'),
            limit: N('候補の最大件数（既定 50）'),
        },
        annotations: { readOnlyHint: true },
    }, async (a) => json(await toolResolve(a, discoverFolders)));

    reg('fractal_get', {
        description: '1 つの対象の中身を JSON で返す（読むだけ）。path に (a) Notes フォルダ → note のツリー（tree: id / type / title / absPath / 入れ子 / color（ツリーの色）/ favorite / collapsed（フォルダの開閉）。favorites（お気に入りの並び）・noteTitle と noteTitleSet・sync.location（同期先 — 読むだけ。fractal_list_notes と同じ形））(b) .out → ノード木（各ノード: id / text / children / checked / isPage・pageId・pageMdPath / canvasId・canvasPath（ノードのキャンバス — ツリーの項目ではない）/ images / filePath・fileAbsPath / tags / columnValues（Database のセル）/ gantt（日付・親の状態・deps・auto）/ dbLinks。.out の上には viewMode・taskScope・taskFilter・pinnedTags・searchFocusMode・columns（Database の列 — 選択肢は options）・gantt（欄の設定）・dbLinkColumns。書くのは fractal_database。node で部分木、depth で深さを絞れる）(c) md → 本文 body・h1・headings（level / text / line / path）・subpages・images・files（📎 添付）・canvases（md のキャンバス: title / href / isSubpage（true = `[[題]](x.canvas)` = この md が持つキャンバス）/ absPath / exists — ツリーの項目ではないので fractal_tree では扱えない）・owner（tree の md item / page node のどちらの持ち物か）(d) .canvas → キャンバス canvas（{ version, id, title, items: [{ id, type: sticky|text|shape|frame|image|link|file, x, y, w, h, text?, color?, shape?, link?（fractal:// の In-App リンク）, src?（画像・ファイルの相対パス）, name?, size?（file = ファイルのカード） }], edges: [{ id, from, to, label?, color?, style?, width? }] }。並び順が重なり順 — 同じレイヤーの中では frame がいつもほかの item の下・フレームどうしは面積の大きい方が下（入れ子は外が下・一部だけ重なるフレームは小さい方が上 — structure.md）。知らない種類の item・欄もそのまま入る）・title・itemCount・edgeCount・images（src / absPath / exists）・files（ファイルのカード: src / name / size / absPath / exists。Fractal が開くのは note の files/ の中だけ — 外は outside・`..` や絶対パスは unsafe）・readOnly（未知の version）。キャンバスの中身を書くのは fractal_canvas（contentHash を expectedHash に）。どれも contentHash を返すので、書き込み系の expectedHash に渡す。',
        inputSchema: {
            path: noDash('パス').describe('Notes フォルダ / outline.note / .out / .md / .canvas の絶対パス'),
            node: T('.out のとき: このノード（id か本文）の部分木だけ'),
            match: MATCH,
            depth: z.number().int().min(0).describe('.out のとき: 返す深さ（0 = 指定したノード / ルートだけ。省略 = 全部）').optional(),
            maxBodyChars: N('md の本文の最大文字数（既定 400000。超えたら truncated: true）'),
        },
        annotations: { readOnlyHint: true },
    }, async (a) => json(await toolGet(a, { registeredFolders: registeredNoteFolders })));

    reg('fractal_search', {
        description: 'Fractal の outline ノード / page md / ルート md / キャンバスの文字（付箋・テキスト・図形・フレームの名前・矢印のラベル・タイトル。kind: "canvas"・canvasPath・matches[].itemId = 当たった item / 矢印の id）/ 添付ファイル（PDF / Office / テキストの中身も）を横断検索し、JSON で返す。全フィルタは AND（note → outliner → md(H1) → 行）。tags / checked / outlineName / h1 を指定すれば query は省略できる（キャンバスは query があるときだけ・outlineName / h1 を指定したら対象外）。',
        inputSchema: {
            query: T('検索語（"ext:pdf" のように拡張子でも絞れる。キャンバスだけなら "ext:canvas"）'),
            folders: PL('Notes フォルダの絶対パス（省略時は自動検出）'),
            regex: B('query を正規表現として扱う'),
            caseSensitive: B('大文字小文字を区別する'),
            wholeWord: B('単語単位で一致'),
            scope: z.array(z.enum(['outline', 'node', 'page', 'md', 'file', 'canvas'])).describe('検索対象の種類（canvas = キャンバスの文字）').optional(),
            tags: TL('タグで絞る（# なしでも可）'),
            checked: z.enum(['true', 'false', 'none', 'any']).describe('タスク状態で絞る').optional(),
            noteName: TL('note 名の部分一致'),
            excludeNote: TL('除外する note 名'),
            outlineName: T('.out のタイトルの部分一致'),
            h1: T('md 先頭 H1 の部分一致'),
            maxResults: N('結果の上限'),
            maxPerFile: N('1 ファイルあたりの上限'),
            summary: B('件数の要約だけ返す'),
            noCache: B('キャッシュを使わない'),
        },
        annotations: { readOnlyHint: true },
    }, async (a) => {
        if (a.query === undefined && !a.tags?.length && !a.checked && !a.outlineName && !a.h1) {
            throw new ToolError('INVALID', 'query か tags / checked / outlineName / h1 のどれかが必要です');
        }
        const args = flags(a, [
            ['query', '--query'],
            ['regex', '--regex', 'bool'], ['caseSensitive', '--case-sensitive', 'bool'], ['wholeWord', '--whole-word', 'bool'],
            ['tags', '--tag', 'list'], ['noteName', '--note-name', 'list'], ['excludeNote', '--exclude-note', 'list'],
            ['outlineName', '--outline-name'], ['h1', '--h1'], ['checked', '--checked'],
            ['maxResults', '--max-results'], ['maxPerFile', '--max-per-file'],
            ['summary', '--summary', 'bool'], ['noCache', '--no-cache', 'bool'],
        ]);
        if (a.scope?.length) args.push('--scope', a.scope.join(','));
        return text(await cliText('search', [...args, ...folderArgs(a), '--json']));
    });

    reg('fractal_summary', {
        description: 'Outliner(.out) か md（subpage を再帰で含む）の全内容を 1 本の Markdown にして返す（読むだけ）。要約・質問に答えるための入力に使う。node（id か本文の完全一致。曖昧なら AMBIGUOUS で候補）でその部分木だけにできる。',
        inputSchema: {
            note: P('.out の絶対パス（md と排他）'),
            node: T('note のうち、このノード（id か本文）以下だけ'),
            match: MATCH,
            md: P('md の絶対パス（note と排他）'),
        },
        annotations: { readOnlyHint: true },
    }, async (a) => {
        if ((a.note === undefined) === (a.md === undefined)) throw new ToolError('INVALID', 'note か md のどちらか 1 つを指定してください');
        const args = a.md !== undefined ? ['--md', a.md] : ['--note', a.note];
        if (a.node !== undefined) {
            if (a.note === undefined) throw new ToolError('INVALID', 'node は note と一緒に使います');
            args.push('--node', resolveSummaryNode(a.note, a.node, a.match));
        }
        return text(await cliText('summary', args));
    });

    reg('fractal_doctor', {
        description: 'note フォルダの整合性を検査する（読むだけ）。JSON: { status: clean|info|warnings|errors, counts, findings: [{ level: ERROR|WARN|INFO, check: structure|tree|refs|ownership|layout|orphans, message, file? }], cleanup: { orphanCount, orphans } }。検査: outline.note の項目と実体（.out / md / 添付 / folderLink）・rootIds・childIds の宙ぶらりん、.out の親子の整合と到達性、壊れた参照（画像 / 添付 / page md / md 内のリンクを subpage まで再帰）、pageId の重複（.out をまたいで）、未移行レイアウト。孤児（どこからも参照されない md / 画像 / 添付）は Fractal の Cleanup（Clean Unused Files）と同じ判定。',
        inputSchema: { noteDir: noDash('パス').describe('note フォルダ（outline.note がある dir）の絶対パス') },
        annotations: { readOnlyHint: true },
    }, async (a) => json(await toolDoctor(a)));

    // ── 書く ──

    reg('fractal_add', {
        description: [
            'Fractal に足す（追加系）。モードは 5 つで、どれか 1 つを指定する:',
            '(1) note（.out の絶対パス）+ text → ノードを 1 つ足す（tags は本文の #tag から、taskMode の .out ならルートのノードに checkbox が付く。画面と同じ）。note + md（取り込む md の絶対パス。複数なら groupName の親ノードの下にまとめる。dir/*.md も可）→ md を page ノードとして取り込む（md の画像・📎 添付・ローカルファイルへのリンク・subpage は Notes フォルダへ複製して書き換える。📎 の HTML は参照する画像・ファイルごと。秘密の置き場 — ~/.ssh・~/.aws・.env など — の md・md から指したファイルは写さない: INVALID・reason: secret-path）。位置は parent（基準ノードの id か本文。省略 = ルート）と position（child = 子の末尾が既定）。',
            '(2) createOutliner（タイトル）+ notesDir → 新しい .out を作り outline.note に登録（parentFolder / after でツリーの置き場。既定 = ルートの先頭）。',
            '(3) createMd（タイトル）+ notesDir → 新しい独立 md（# タイトル）を作り登録。',
            '(4) targetMd（md の絶対パス）+ md（取り込む md）か text（新しい subpage のタイトル）→ subpage を作って [[タイトル]](xxx.md) のリンクを targetMd に入れる（heading の節の末尾 / mdPosition）。',
            '(5) daily: true + notesDir → 日のノート（画面の Daily Notes と同じ: 無ければ dailynotes.out を作ってツリーの先頭に・年 → 月 → 日のノードを無いものだけ先頭に足す — date = YYYY-MM-DD、省略 = 今日）。text があれば日のノードの子に足す（position: child = 子の末尾（既定）/ first = 子の先頭 — after / before は断る）。返り値 { absPath, date, dayNodeId, fileCreated, dayCreated, nodeId? }。expectedHash は dailynotes.out の contentHash（まだ無ければ outline.note）。例: { daily: true, notesDir, text: "今日のメモ #todo" }（今日の日のノートの子に 1 つ）。',
            '返り値 JSON: add-node → { nodeId, parentId, absPath, changed: [{ absPath, contentHash }] } / add-pages → { pages: [{ nodeId, pageId, pageMdPath, title }], groupNodeId? } / create-outliner・create-md → { absPath, itemId } / add-subpage → { subpages: [{ absPath, title, link }] }。md を取り込んで 📎 の HTML を運んだときは html: [{ name, copied, outside, missing, failed, truncated }]、md 自身が md のフォルダの外を指して運ばなかった参照は pages[] / subpages[] の outside。運ばなかった参照があれば htmlWarning（ユーザーに伝える）。',
        ].join('\n'),
        inputSchema: {
            note: P('書き込む .out の絶対パス'),
            text: T('追加するノードの本文（targetMd では新しい subpage のタイトル。md と一緒なら page ノードの本文）'),
            md: PL('page / subpage として取り込む md の絶対パス（複数可・dir/*.md 可）'),
            parent: T('基準ノード（id か本文）。省略時はルート'),
            position: NODE_POS,
            groupName: T('md を複数取り込むとき、まとめる親ノードの名前'),
            createOutliner: T('新しい .out のタイトル（notesDir と一緒に）'),
            createMd: T('新しい独立 md のタイトル（notesDir と一緒に）'),
            notesDir: P('createOutliner / createMd の作成先・daily の Notes フォルダ（outline.note のあるフォルダ）'),
            parentFolder: T('createOutliner / createMd: ツリーの仮想フォルダ（id かタイトル。省略 = ルート）'),
            after: T('createOutliner / createMd: この項目（id かタイトル）の直後に置く'),
            targetMd: P('subpage を足す md の絶対パス'),
            heading: T('targetMd: リンクを入れる見出し（テキストか "親 > 子" のパス）'),
            mdPosition: MD_POS,
            match: MATCH,
            expectedHash: HASH('書き込む .out / targetMd / outline.note（create のとき）/ dailynotes.out（daily のとき）'),
            daily: B('true = 日のノート（notesDir・date・text）'),
            date: T('daily: その日（YYYY-MM-DD。省略 = 今日 — この機械の時刻）'),
        },
    }, async (a) => json(await toolAdd(a)));

    reg('fractal_modify', {
        description: [
            'note（.out）の既存ノードを 1 つ変更する。target はノードの id か本文（既定は完全一致。曖昧なら書かずに AMBIGUOUS で候補）。op:',
            'set-text（text に書き換え。page ノードなら page md の H1 も同期）/ check / uncheck / clear-check（checkbox を消す）/',
            'delete（子孫ごと消す。そのノードたちだけが使っていた page md・画像・添付はゴミ箱へ）/',
            'move（moveTo = 基準ノードか "root" と position。toOut に別の .out を渡すとそちらへ移す: 同じ note なら参照を引き継ぎ、別の note なら page md・画像・添付を移動先へ複製してから移し元の実体をゴミ箱へ。移動先での位置の既定はルートの先頭）/',
            'make-page（ノードをページにして # 本文の先頭行 の page md を作る）/ unpage（ページを解除。page md はゴミ箱へ）/',
            'page-to-md（page ノードをツリーの独立 md item にする。parentFolder / after で置き場。元のノードは空のノードとして残る＝画面と同じ）/',
            'md-to-page（mdItem = 同じ note のツリーの md item を、この .out の page ノードにする。target / position で位置。md item はツリーから外れる）/',
            'ノードの細かい操作（画面と同じ正典の関数を通る — references/outliner.md）: set-subtext（text — 空 "" で消す）/ collapse / expand（子のあるノードだけ）/ indent（Tab — 前の兄弟の子の末尾へ）/ outdent（Shift+Tab — 親の直後へ・後ろの兄弟を自分の子に）/ remove-image（index）/ move-image（index → to — 動かした後の位置）/ remove-file（添付を外す — 文字は残る）/ duplicate（右クリックの Duplicate — 子孫・page md・画像・添付・キャンバスを写して直後に。DB リンクの組も）/ split（offset — 文中の Enter。「- [ ] 」で始まる行は分けずにタスクになる）/ merge（行頭の Backspace — 前のノードの後ろへ文字・子を移す）/ remove-canvas（ノードから外す）/ paste（text の md を行ごとにノードへ — target の直後・空のノードは置き換え。mdSource = その md から写したときの元 — 画像・📎・サブページ・キャンバスの行はその実体を写したノード）。外す操作（remove-image / remove-file / remove-canvas）は、外した実体のうち新しく孤児になったものだけをゴミ箱へ。merge と、空のノードを置き換える paste は、そのノードがページ・画像・添付・キャンバスを持つと INVALID（外れた実体を黙って消さない — 消すなら delete）。',
            'dryRun で変更内容だけ確かめられる。返り値 JSON: { op, nodeId, absPath, changed: [{ absPath, contentHash }], created, trashed, ... }（make-page → pageId / pageMdPath、page-to-md → mdItemId / absPath、md-to-page → nodeId / pageId、move toOut → 移動先での nodeId と previousNodeId、delete → removedNodeIds）。別の note へ move して HTML の添付を運んだときは html: [{ name, copied, outside, missing, failed, truncated }]、運ばなかった参照があれば htmlWarning（ユーザーに伝える）。',
        ].join('\n'),
        inputSchema: {
            note: noDash('パス').describe('.out の絶対パス'),
            target: T('対象ノード（id か本文）。md-to-page では位置の基準ノード（省略 = ルート）'),
            op: z.enum(['set-text', 'check', 'uncheck', 'clear-check', 'delete', 'move', 'make-page', 'unpage', 'page-to-md', 'md-to-page',
                'set-subtext', 'collapse', 'expand', 'indent', 'outdent', 'remove-image', 'move-image', 'remove-file', 'duplicate', 'split', 'merge', 'remove-canvas', 'paste']).describe('操作'),
            text: T('set-text の新しい本文 / set-subtext のサブテキスト / paste の md（行ごとにノード）'),
            index: z.number().int().min(0).describe('remove-image / move-image: 画像の位置（0 = 先頭 — fractal_get の images の順）').optional(),
            to: z.number().int().min(0).describe('move-image: 動かした後の位置（0 = 先頭）').optional(),
            offset: z.number().int().min(0).describe('split: text の何文字目で分けるか（0 = 先頭 — 前に空のノード）').optional(),
            mdSource: P('paste: text を写した元の md の絶対パス（その md の画像・📎・サブページ・キャンバスを写す。省略 = ほかのアプリの文字の貼り付け）'),
            moveTo: T('move の基準ノード（id か本文、ルートは "root"）。toOut があるときは移動先の .out の中のノード'),
            position: NODE_POS,
            toOut: P('move: 別の .out（同じ note でも別の note でも可）の絶対パス'),
            mdItem: T('md-to-page: ページにする md item（id / タイトル / 絶対パス）'),
            parentFolder: T('page-to-md: ツリーの仮想フォルダ（id かタイトル。省略 = ルート）'),
            after: T('page-to-md: この項目の直後に置く'),
            dryRun: DRY,
            match: MATCH,
            expectedHash: HASH('note（.out）'),
            targetExpectedHash: HASH('toOut（移動先の .out）'),
        },
        annotations: { destructiveHint: true },
    }, async (a) => json(await toolModify(a)));

    reg('fractal_attach', {
        description: [
            '画像・ファイルを Fractal に取り込む（Notes フォルダの images/ files/ へコピーして相対パスで参照）。秘密の置き場（~/.ssh・~/.aws・~/.gnupg・~/.config/gcloud・~/.kube・~/Library/Keychains・.env など — symlink の先も。HTML が参照するファイルも）のファイルは写さない（INVALID・reason: secret-path — 同期・共有に乗せない。何も書かない）。',
            '(1) note（.out）→ 画像ノード（images を 1 ノードに）/ 添付ノード（files を 1 ファイル 1 ノード）を parent・position の位置に足す。',
            '(2) note + target + append → 既存ノードに後付け（画像は追加、添付は 1 つだけ。page ノードには添付を付けられない＝page と file は排他。既に添付があれば replace: true で置き換え、古い添付はゴミ箱へ）。',
            '(3) targetMd（md）→ 画像は ![](images/...)、添付は [📎 名前](files/...) のリンクを heading の節の末尾（mdPosition）に入れる（Fractal の画面と同じ書式。Cleanup が添付として数える）。',
            'HTML（.html / .htm）は files で渡す: HTML が参照するローカルの画像を images/、ほかのファイル（CSS・PDF・フォント・別の HTML 等）を files/ へコピーし、HTML の URL をコピー先に書き換える（HTML は files/ に入り、画像を ../images/名前 で参照する）。コピーするのは HTML と同じフォルダかその下を指す参照だけ（../・絶対パス・file:// はコピーせず URL もそのまま）。HTML を作るときは画像・ファイルを HTML のフォルダの中に置いて相対パスで参照する（data: URL で埋め込んだ 1 ファイルの HTML でもよい）。',
            'ファイル名の [ ] ? # と対応しない括弧は _ に置き換える（リンクが壊れないように）。返り値 JSON: { op, absPath, nodeId / nodeIds, images / files / assets: [{ absPath, rel, html? }], links?, changed, created, htmlWarning? }。html（HTML のとき）= { copied（運んだ参照先の数）, outside, missing, failed, truncated }。htmlWarning があればユーザーに伝える。',
            'op を付けると画面のほかの操作（画面と同じ正典の関数 — どれも全部通るか何も書かないか・dryRun・expectedHash / targetExpectedHash）:',
            'relink（付け替え — 画面の D&D と同じく所有を移す）: from = { noteDir, item }（ツリーの md / 添付 / キャンバス）/ { note, node, asset? }（ノードのページ・📎 の添付・キャンバス）/ { md, href }（md の subpage・📎・キャンバスのリンク）、to = { tree, parentFolder?, after?, position? }（ツリーへ）/ { note, parent?, position? }（ノードへ — md = page のノード・添付 = 📎 のノード・キャンバス = キャンバスのノード）/ { md, heading?, mdPosition? }（md へ — `[[題]](x.md)`・`[📎 名前](files/…)`・`[[題]](x.canvas)` をその md のファイルに直接書く）。元からは外れる（ツリーの項目・ノードの添付・md のリンク — 実体は動かさない。別の note は写す）。ノードからツリーへ移すと、添付が全部外れた子の無いノードは消える（画面のバレットの D&D と同じ）。expectedHash = 元の入れ物（outline.note / .out / md）・targetExpectedHash = 先。',
            'duplicate-link（targetMd・href — md のリンクの Duplicate: 実体ごと写して、複製のリンクを画面の editor と同じ所（同じ正典）に — 箇条書きは次の項目（番号付きは番号を送る）・段落の行と見出しはその行の直後・引用と表の中は文書の末尾。同じ href が 2 つ以上なら最初のもの）/ drawio（targetMd・heading / mdPosition — md の files/ に draw.io のひな形 diagram.drawio.svg を作って `![…](files/…)`）/ canvas-title（targetMd・href・title — md のキャンバスのカードの名前とキャンバスの題を title に）/ inapp-link（from = { noteDir, item } か { note, node, asset?: "page" } — Copy In-App Link と同じ `[題](fractal://…)` を返す。targetMd があればその md に入れる）。',
            '例 — ツリーの md をノードの子（page のノード）に: { op: "relink", from: { noteDir, item: "議事録" }, to: { note: "/…/work.out", parent: "<nodeId>", position: "child" } }。md の 📎 をツリーへ: { op: "relink", from: { md: "/…/a.md", href: "files/spec.pdf" }, to: { tree: "<noteDir>" } }。ノードの添付を md へ: { op: "relink", from: { note: "/…/work.out", node: "<nodeId>" }, to: { md: "/…/a.md", heading: "参考" } }。ノードの In-App リンクを md に: { op: "inapp-link", from: { note: "/…/work.out", node: "<nodeId>" }, targetMd: "/…/a.md", heading: "参考" }。',
        ].join('\n'),
        inputSchema: {
            note: P('.out の絶対パス（targetMd と排他）'),
            targetMd: P('リンクを足す md の絶対パス'),
            images: PL('画像ファイルの絶対パス'),
            files: PL('添付ファイルの絶対パス（HTML は参照する画像・ファイルごと取り込む）'),
            parent: T('新しいノードの基準ノード（id か本文）'),
            position: NODE_POS,
            text: T('新しいノードの本文'),
            target: T('append の対象ノード（id か本文）'),
            append: B('target の既存ノードに後付けする'),
            replace: B('append で既にある添付を置き換える（古い添付はゴミ箱へ）'),
            heading: T('targetMd: リンクを入れる見出し'),
            mdPosition: MD_POS,
            match: MATCH,
            expectedHash: HASH('note（.out）か targetMd（relink は from の入れ物）'),
            op: z.enum(['attach', 'relink', 'duplicate-link', 'drawio', 'canvas-title', 'inapp-link']).describe('省略 / attach = 画像・ファイルを添付する。ほかは上の説明').optional(),
            from: RELINK_FROM.optional(),
            to: RELINK_TO.optional(),
            href: T('duplicate-link / canvas-title: targetMd の中のリンクの href'),
            title: T('canvas-title: 新しい名前（キャンバスの題にもなる）'),
            dryRun: DRY,
            targetExpectedHash: HASH('relink の先の入れ物（outline.note / .out / md）'),
        },
    }, async (a) => json(await toolAttach(a)));

    reg('fractal_tree', {
        description: [
            'note のツリー（outline.note: .out / md / キャンバス canvas / 添付 file / 仮想フォルダ / folderLink）を操作する。item は項目の id / タイトル（既定は完全一致・曖昧なら AMBIGUOUS で候補）/ 絶対パス。op:',
            'rename（title に変える。.out は title、md は先頭 H1、canvas は中身の title も一緒に変わる）/ delete（.out は持っている page md（ほかが使っていないもの）ごと、md / 添付はその実体を、canvas はほかの項目が使っていない画像・ファイルのカードの実体ごと OS のゴミ箱へ。ほかの登録した note が In-App リンク・../ のパスで使っているもの、note の外の実体（images/・files/ の symlink の先 — sourceKeptOutside）は消さない。note のどこかが読めないときは項目だけ消して画像・page は残し、理由を返す（autoTrashSkipped / sourceUncheckedReasons）。canvas が md の `[[題]](x.canvas)`・ノードの canvasId でも使われている（ツリーにも出ている）ときは、本体を残してツリーからだけ外す（delete・move-to-note とも — sourceKeptOwned）。仮想フォルダは中身を親へ移して消す。folderLink はリンクだけ外す）/',
            'move（parentFolder（"root" か仮想フォルダ）と after（この項目の直後）/ position（first / last・既定 last）でツリーの中を移動）/ create-folder（title の仮想フォルダを作る。既定 = 先頭）/',
            'duplicate（.out / md / canvas / 添付を資産ごと複製して直後に置く）/ move-to-note（toNoteDir の別の note へ、page md・subpage・資産ごと移す）。canvas の複製・移動は画像・ファイルのカードの実体も運び、同じ名前があれば空いた名前にして src を書き換える（リンクカードの先の文書は運ばない）。',
            '削除・移動は dryRun で確かめられる。返り値 JSON: { op, itemId, type, title, absPath, noteDir, changed: [{ absPath, contentHash }], created, trashed }（duplicate / move-to-note は新しい itemId / absPath）。duplicate / move-to-note で HTML を運んだときは html: [{ name, copied, outside, missing, failed, truncated }]。運ばなかった参照があれば htmlWarning（ユーザーに伝える）。',
            '画面のほかのツリーの操作（画面と同じ正典の関数・全部通るか何も書かないか・その op で使わない欄は断る）: set-color（item・color = red orange amber yellow lime green emerald teal cyan sky blue indigo violet purple fuchsia pink rose slate gray zinc / null か "none" = 色を外す）/ set-favorite（item・favorite: true | false — .out / md / キャンバス / 添付）/ set-collapsed（item = 仮想フォルダ・collapsed: true = 閉じる | false = 開く）/ set-note-title（title = ノートの名前。"" = 外してフォルダ名に戻す）/',
            'move-items（items = 項目の並び・parentFolder / after / position — 画面の複数選択の D&D と同じく順を保って 1 回で。フォルダと一緒にその中のものを選んだら中のものはフォルダと動く）/ import（paths = 外のファイル・md・フォルダの絶対パス — 画面のツリーへの D&D と同じ: md は画像・📎・subpage ごと、フォルダはツリーのフォルダと中身（2000 ファイル・深さ 20 まで）、HTML は参照先ごと、.canvas はキャンバス、ほかは添付。置き場は parentFolder / after / position（既定 = ルートの先頭）。秘密の置き場（~/.ssh・.env など）のものは写さない）/',
            'link-folder（folderPath = note の外の実フォルダ・parentFolder — folderLink を足す。リンクすると fractal_folder がその中を書けるようになるので、どのフォルダをリンクするかはユーザーに確かめてから。ノートのフォルダ自身・親・中・もうリンクしたフォルダ・ホームとそれを含むフォルダ・秘密の置き場・~/.fractal・~/Library・ホームの直下の隠しフォルダ・システムのフォルダ・ほかのノートの中と登録したノートを含むフォルダは断る — 実体のパスで比べる。そこをリンクするならユーザーが画面から）/ relink-folder（item = folderLink・folderPath — リンク先を付け替える。断る所は同じ）。上限: items・paths は 2000 個・title は 1000 字。',
            '例 — 色: { noteDir, op: "set-color", item: "会議メモ", color: "red", expectedHash }。お気に入り: { noteDir, op: "set-favorite", item: "会議メモ", favorite: true }。まとめて動かす: { noteDir, op: "move-items", items: ["会議メモ", "議事録"], parentFolder: "資料", position: "first" }。取り込み: { noteDir, op: "import", paths: ["/Users/me/Downloads/spec.md", "/Users/me/Downloads/figures"], parentFolder: "資料" }。',
        ].join('\n'),
        inputSchema: {
            noteDir: noDash('パス').describe('Notes フォルダ（outline.note のあるフォルダ）の絶対パス'),
            op: z.enum(['rename', 'delete', 'move', 'create-folder', 'duplicate', 'move-to-note',
                'set-color', 'set-favorite', 'set-collapsed', 'set-note-title', 'move-items', 'import', 'link-folder', 'relink-folder']).describe('操作'),
            item: T('対象の項目（id / タイトル / 絶対パス）'),
            title: T('rename / create-folder の名前・set-note-title のノートの名前（"" = 外す）'),
            color: z.union([z.string(), z.null()]).describe('set-color: パレットの色の名前（null か "none" = 色を外す）').optional(),
            favorite: B('set-favorite: true = お気に入りに足す / false = 外す'),
            collapsed: B('set-collapsed: true = フォルダを閉じる / false = 開く'),
            items: z.array(z.string().min(1)).describe('move-items: 動かす項目（id / タイトル / 絶対パス）の並び').optional(),
            paths: PL('import: 取り込む外のファイル・md・フォルダの絶対パス'),
            folderPath: P('link-folder / relink-folder: リンクする実フォルダの絶対パス'),
            parentFolder: T('move / create-folder / move-items / import / link-folder の置き場の仮想フォルダ（id かタイトル、ルートは "root"）'),
            after: T('move / create-folder / move-items / import: この項目（id かタイトル）の直後に置く'),
            position: z.enum(['first', 'last']).describe('after が無いときの置き場（move・move-items の既定 last / create-folder・import の既定 first）').optional(),
            toNoteDir: P('move-to-note の移動先 Notes フォルダの絶対パス'),
            dryRun: DRY,
            match: MATCH,
            expectedHash: HASH('noteDir の outline.note'),
            targetExpectedHash: HASH('toNoteDir の outline.note'),
        },
        annotations: { destructiveHint: true },
    }, async (a) => json(await toolTree(a)));

    // spec 20261216-0102-mcp-remaining-parity D2: .out の設定とマインドマップ（画面と同じ正典の関数だけを通す — ADR-0022）。書く tool なので
    // 一番上の引数も strict（WRITE_TOOLS — fractal_canvas と同じ）
    WRITE_TOOLS.add('fractal_outliner');
    reg('fractal_outliner', {
        description: [
            'Outliner（.out）の設定とマインドマップを書く: 表示モード・タスクモード・完了を隠す・完了を Daily Notes へアーカイブ・ピン留めのタグ・検索のフォーカスモード・マインドマップ（レイアウト・ノードの色と形・グループ・関係線）。画面と同じ正典の関数を通るので、画面で同じ操作をしたのと同じ中身になる。詳しくは skill の references/outliner.md。',
            'note = .out の絶対パス。ops は順に全部当てるか何も書かない（1 つでも失敗なら何も変えず error.opIndex。archive-completed が書く dailynotes.out・台帳も戻す）。一番上の欄・op の欄も綴りの違うものは断る。expectedHash に .out の contentHash。dryRun で書かずに結果だけ（contentHash は返さない）。返り値: results（op ごと）・refs（ref → グループ / 関係線の id）・settings（書いた後の viewMode・taskMode・taskScope・taskFilter・pinnedTags・searchFocusMode・mindmap）・contentHash。上限: ops 1000・op が指すノード（nodes）は合わせて 2 万・文字の欄 1000 字・ピン留めのタグ 1000 個・グループ / 関係線 1 万。',
            'op（欄）: view-mode（mode: outliner|database|mindmap — ファイルに書くだけ。開いている画面はそのモードに切り替わる）/ task-mode（on・scope: top（ルートのノードだけ — 既定は前の範囲）|all — ON は範囲のノードに未完了の checkbox を付けて完了を隠す・OFF は範囲の checkbox を完了の印ごと外す。もう ON のときに違う scope は INVALID — 範囲を変えるなら先に on:false）/ hide-completed（on — 完了を隠す）/ archive-completed（祖先がどれも完了でない完了のノードを子孫ごと dailynotes.out の今日の 年 → 月 → 日 のノードへ・#TASK #DONE を足す・page md・画像・添付も）/ search-focus（on — 検索で当たったノードと子だけ出す）',
            '/ pin-tag（tag — # か @ で始まるタグはその形のまま・ほかは # を付ける。もうあれば足さない）/ edit-pinned-tag（tag か index・text — 空 "" で外す）/ unpin-tag（tag か index）/ move-pinned-tag（tag か index・to — 動かした後の位置）',
            '/ mindmap-layout（layout: radial|right|left|balanced）/ node-style（nodes: [id か本文]・fill: #ffd1d1|#ffe8c2|#fff7b2|#d7f5c2|#c2e8ff|#e0d1ff|#ffd1f0|null（消す）・shape: rounded|rectangle|capsule|none）/ add-group（nodes・label・ref）/ rename-group（id か "$ref"・label — 空 "" で名前を消す）/ remove-group（id）/ add-relation（from・to（ノード）・ref）/ remove-relation（id）。',
            '例 — タスクモードにして完了を隠し、#TODO をピン留め: ops [{op:"task-mode",on:true,scope:"top"},{op:"pin-tag",tag:"TODO"}]。マインドマップで 2 つを囲んで線でつなぐ: ops [{op:"view-mode",mode:"mindmap"},{op:"add-group",ref:"g",nodes:["案 A","案 B"],label:"候補"},{op:"add-relation",from:"案 A",to:"結論"}]。',
            'エラーの code: CONFLICT（読んだ後に変わった — fractal_get で読み直す）/ NOT_FOUND / AMBIGUOUS（本文で指したノードが 2 つ以上 — candidates の id で）/ INVALID / OUTSIDE_NOTES。',
        ].join('\n'),
        inputSchema: {
            note: noDash('パス').describe('.out の絶対パス'),
            ops: outlinerOpsSchema.describe('順に当てる操作（全部通るか何も書かないか）'),
            match: MATCH,
            expectedHash: HASH('note（.out）'),
            dryRun: DRY,
        },
        annotations: { destructiveHint: true },
    }, async (a) => json(await toolOutliner(a)));
    // spec 20261216-0102-mcp-remaining-parity D5: Clean Unused Files（既定は見せるだけ・消すのは渡した id だけを OS のゴミ箱へ — ADR-0022 の 4）
    reg('fractal_cleanup', {
        description: [
            '使われていないファイル（どこからも指されていない md・ツリーに無いキャンバス・images/ の画像・files/ の添付）と DB リンクの見つからない組を探す・消す（画面の Clean Unused Files と同じ正典 — 数え方も、ほかの登録した note からの In-App リンク・パスを使用中に数えるのも同じ）。',
            '既定（trash なし）は一覧を見せるだけ（何も消さない）: { notes: [{ noteDir, noteTitle, candidates: [{ id, type: orphan-md|orphan-canvas|orphan-image|orphan-file, relPath, absPath, sizeBytes, selectedByDefault }], danglingPairs: [{ id, relId, count, a, b }], skipped? }] }。skipped のある note（outline.note・.out・canvas・md が読めない・知らない種類・移行していない古い置き方など）は候補を出さない（消さない）。',
            '消すときは、ユーザーに一覧を見せて確かめてから trash に id を渡す（md・ツリーに無いキャンバスはユーザーのものかもしれない — selectedByDefault: false）。消す直前に数え直し、そのときも使われていないものだけを OS のゴミ箱へ移す（完全には消さない。ゴミ箱が無ければ TRASH_UNAVAILABLE）。今の候補に無い id（一覧の後に使われ始めた・書き換わった — id はファイルの大きさと更新時刻も見る）があれば何も消さずに INVALID。開いている Fractal の画面で切り取り / コピー中のノードの画像・添付と保存していない文書は、画面が書いた印（~/.fractal/in-use）で数える（返り値 inUse）— 画面の保存待ち（打ってから数秒）は数えられないので、画面で保存・貼り付けが済んでから。dryRun: true は数え直して消すはずのものだけを返す。返り値 { trashed, kept（数え直して使われていた・数えきれなかった）, failed, pairsRemoved }。',
            'notes = 掃除する Notes フォルダ（省略 = 登録した note の全部 — 画面の All Notes）。上限: trash は 2000 個。Fractal の画面で入力中の変更は数えられないので、保存が済んでから（画面の Clean Unused Files は保存待ちを書き出してから数える）。',
            '例 — 見せる: { notes: ["/…/MyNote"] } → 一覧をユーザーに見せて確かめる → 消す: { notes: ["/…/MyNote"], trash: ["file-…", "dblink-…"] }（先に dryRun: true で確かめられる）。',
        ].join('\n'),
        inputSchema: {
            notes: PL('掃除する Notes フォルダ（outline.note のあるフォルダ）の絶対パス（省略 = 登録した note の全部）'),
            trash: z.array(z.string()).describe('ゴミ箱へ移す候補の id（一覧の candidates[].id / danglingPairs[].id）。省略 = 一覧を見せるだけ').optional(),
            dryRun: B('trash と一緒に: 消さずに、数え直して消すはずのものだけを返す'),
        },
        annotations: { destructiveHint: true },
    }, async (a) => json(await toolCleanup(a)));

    // spec 20261215-1541-mcp-canvas-write D2 / D8: キャンバスの中身を書く（画面と同じ正典の関数だけを通す — ADR-0022）
    reg('fractal_canvas', {
        description: [
            'キャンバス（.canvas）の中身を書く: 付箋・テキスト・図形・フレーム・リンクカード・画像 / ファイルのカード・線（矢印）・重なり順・レイヤー・フレームの見た目・アイコンをフレームに・写す・揃える・等間隔。画面と同じ正典の関数を通るので、画面で同じ操作をしたのと同じ中身になる（線の端・フレームの中身・version）。詳しくは fractal_structure の §6b。',
            '対象: path（今あるキャンバスの絶対パス — fractal_get / fractal_resolve の absPath）か create: "tree" + noteDir（ツリーに足す。parentFolder / after — 既定 = ルートの先頭）/ "node" + note（.out）+ target（そのノードのキャンバス — 題はノードの文字）/ "md" + md（md の heading / mdPosition の所に `[[題]](x.canvas)` を入れる）。title = 題（既定 Untitled）。create のあとに ops を続けて書ける。',
            'ops は順に全部当てるか何も書かない（1 つでも失敗 — 無い id・範囲外 — なら何も変えず、error.opIndex にその番号。create の台帳・.out・md も元に戻し、作ったキャンバス・写した画像も残さない）。一番上の欄も綴りの違うもの（dryrun など）は断る。expectedHash に path の contentHash（create は outline.note / .out / md の contentHash）。dryRun で書かずに結果だけ（contentHash は返さない — expectedHash には今の contentHash）。返り値: refs（ref → 付いた id）・contentHash（次の expectedHash）・items / edges / layers（added / changed / removed の id）・results（op ごと）・layerNotices。上限（超えたら INVALID）: 座標・ずらし ±1000 万 world px・大きさ 100 万・文字 1 つの欄 10 万字・レイヤーの名前 1000 字・呼び出しの後の item・線 2 万。symlink のキャンバスは先の実体へ書く（note の外を指すものは OUTSIDE_NOTES）。',
            '座標は world px（x は右・y は下が +。x, y は item の左上 — fractal_get の canvas.items と同じ。w, h を省くと既定 — 付箋 160×120・テキスト 200×40・図形 160×100・フレーム 480×320・リンクカード 260×104・ファイル 240×64・画像は元の大きさから画面と同じ決め方（長い辺が 480 より大きければ 480 に・64 より小さければ 64 に — PNG・JPEG・GIF・WebP・SVG の頭から読む。読めない形は 240×180））。id の欄には前の op の ref を "$名前" で書ける（ref は英数字・_・-）。layer = レイヤーの id（"" = 一番奥）。',
            'op（欄）: add（type: sticky|text|shape|frame|link・x・y・w・h・text・color・shape・attributes / operations（shape: uml-class の区画）・link（fractal:// の In-App リンク）か target（この note の項目の id / 題 / 絶対パス・page md の絶対パス）・corner（round|square）/ stroke / fill（"none" も）/ lineStyle（dashed|solid）— frame・layer・ref。frame はそのレイヤーの一番奥に置く）',
            '/ place（path = ローカルのファイルの絶対パス・x・y・w・h・layer・ref — 画面に貼るのと同じ: 画像は note の images/（20MB まで）、ほかは files/（50MB まで）へ写して画像 / ファイルのカード、登録した note の md・.out はリンクカード。登録した note の canvas・ツリーの添付と、秘密の置き場（~/.ssh・~/.aws・~/.gnupg・~/.config/gcloud・~/.kube・~/Library/Keychains・.env など — symlink の先も）のファイルは写さない）',
            '/ update（id・text・color・shape・attributes・operations・label（アイコンの名前）・link / target・corner・stroke・fill・lineStyle（null で既定）・icon: null（フレームの角のアイコンを外す））/ move（ids・edges（点の端を持つ線）・dx・dy か x・y（ids の 1 つめの左上）— 選んだフレームの中に収まっているもの・生存線の実行中の箱も一緒に動く）/ resize（id・x・y・w・h — 画面のハンドルと同じく 20 より小さくしない（元がもっと小さければ元の大きさ）・整数に丸める）',
            '/ remove（ids・edges — 付いていた線も消える。画像・ファイルの実体は消さない）/ order（ids・to: front|back|forward|backward — フレームは自動で下）/ copy（ids・edges・dx・dy（既定 20）・layer・refs: { "元の id か $ref": "写しの ref" }）',
            '/ connect（from（item の id）か fromPoint {x,y} か fromOn {edge,t,end?}・to / toPoint / toOn も同じ・fromAnchor / toAnchor {x,y}（箱の中の割合 0〜1）・label・color・fromEnd / toEnd（none|arrow|triangle|diamond|diamond-filled — 既定 始点 none・終点 arrow）・style（solid|dashed|dotted）・width（thin|normal|thick）・route（straight|elbow|curve）・layer・ref）/ update-edge（id・label・color・fromEnd・toEnd・style・width・route — null で既定）/ set-end（id・which: from|to・item（+ anchor）か point か on）/ bend（id・manual・points [{x,y}] — 渡すと手動の線。点は整数に丸める）/ reverse（edges）',
            '/ add-layer（name・above・ref — name を省くと英語の既定の名前 Layer n。画面は表示の言語の名前なので、ユーザーの言語に合わせるなら name を渡す）/ update-layer（id・name・visible・locked・index（0 = 一番奥））/ remove-layer（id — 中身は 1 つ奥へ）/ to-layer（layer・ids・edges）/ icon-to-frame（ids（アイコン）・color — 直角・実線・400×300 のフレームにして角にアイコン。color を省くと既定の色: 画面はアイコンの画像のいちばん多い色を使うが MCP は画像を描けないので、同じ色にするなら color を渡す）',
            '/ align（ids（2 つ以上）・edge: left|hcenter|right|top|vcenter|bottom — 画面で複数を選んだときの左揃え・左右中央揃え・右揃え・上揃え・上下中央揃え・下揃え。基準は ids 全体の範囲。フレームは中に収まっているものごと動き、フレームとその中身を一緒に渡したらフレームごと 1 つとして揃える。付いた線は付いていく）/ distribute（ids（3 つ以上）・axis: horizontal|vertical — 左右に / 上下に等間隔。位置の順に並べ、両端の 2 つは動かさず、間の隙間（箱と箱のあいだ）を同じにする。まとまりの決め方は align と同じ）。動く分は整数に丸める。',
            '新しいもののレイヤーは layer を省くと画面と同じ（今のレイヤー — 初めは表示でロックの無いいちばん手前。add-layer で足した・layer を付けた op の後はそれ）。非表示・ロックのレイヤーの item・線も変えてよい（そのまま変わる — レイヤーの表示・ロックは変えない）。リンクカードの link は fractal:// だけ（web の URL は付箋の text に）。',
            '色: red orange amber yellow lime green emerald teal cyan sky blue indigo violet purple fuchsia pink rose slate gray zinc か #rrggbb。shape: rect rounded ellipse diamond triangle parallelogram hexagon cylinder cloud callout / flow-process flow-decision flow-terminator flow-data flow-document flow-database / uml-class uml-interface uml-actor uml-usecase uml-component uml-package uml-note uml-lifeline uml-activation uml-start uml-end uml-fork。',
            '例 — 付箋を 3 つ並べて線でつなぐ: ops [{op:"add",ref:"a",type:"sticky",x:0,y:0,text:"案 A"},{op:"add",ref:"b",type:"sticky",x:240,y:0,text:"案 B"},{op:"add",ref:"c",type:"sticky",x:480,y:0,text:"案 C"},{op:"connect",from:"$a",to:"$b"},{op:"connect",from:"$b",to:"$c"}]。フレームで囲む: {op:"add",type:"frame",x:-40,y:-60,w:720,h:240,text:"案",layer:"<囲む item のレイヤーの id>"}（囲む item の外側の箱 — 中に収まった item はフレームと一緒に動く。フレームは置いたレイヤーの一番奥に描くので、囲む item と同じレイヤーに置く — 手前のレイヤーに置くと中身を隠す。レイヤーが 1 枚なら layer は要らない）。',
            'エラーの code: CONFLICT（読んだ後に変わった — fractal_get で読み直す）/ NOT_FOUND / READ_ONLY（この版より新しい version）/ INVALID（壊れたキャンバス・引数）/ OUTSIDE_NOTES。',
        ].join('\n'),
        inputSchema: {
            path: P('今あるキャンバス（.canvas）の絶対パス（create と排他）'),
            create: z.enum(['tree', 'node', 'md']).describe('新しいキャンバスを作る: tree = ツリーに足す（noteDir）/ node = ノードのキャンバス（note + target）/ md = md のキャンバス（md）').optional(),
            noteDir: P('create: "tree" — Notes フォルダ（outline.note のあるフォルダ）'),
            parentFolder: T('create: "tree" — ツリーの仮想フォルダ（id かタイトル。省略 = ルート）'),
            after: T('create: "tree" — この項目（id かタイトル）の直後に置く'),
            note: P('create: "node" — .out の絶対パス'),
            target: T('create: "node" — キャンバスを付けるノード（id か本文）'),
            md: P('create: "md" — キャンバスを持たせる md の絶対パス'),
            heading: T('create: "md" — リンクを入れる見出し（テキストか "親 > 子" のパス）'),
            mdPosition: MD_POS,
            title: T('create: "tree" / "md" — キャンバスの題（既定 Untitled。ノードのキャンバスの題はノードの文字）'),
            match: MATCH,
            expectedHash: HASH('path のキャンバス（create のときは outline.note / .out / md）'),
            dryRun: DRY,
            ops: canvasOpsSchema.describe('順に当てる操作（全部通るか何も書かないか）').optional(),
        },
        annotations: { destructiveHint: true },
    }, async (a) => json(await toolCanvas(a)));

    // spec 20261215-2351-mcp-database-gantt D2 / D7: Outliner の Database・ガントチャート・DB リンクを書く（画面と同じ正典の関数だけ — ADR-0022）
    reg('fractal_database', {
        description: DATABASE_TOOL_DESCRIPTION,
        inputSchema: {
            path: noDash('パス').describe('.out の絶対パス'),
            match: MATCH,
            expectedHash: HASH('.out'),
            dryRun: DRY,
            ops: databaseOpsSchema.describe('順に当てる操作（全部通るか何も書かないか）'),
        },
        annotations: { destructiveHint: true },
    }, async (a) => json(await toolDatabase(a)));
    // spec 20261215-2337-canvas-diagram D3 / ADR-0023: 図を描く・整える・確かめる・絵で見る・アイコン（並べるのは ELK・見た目の型・正典の関数だけで書く）
    reg('fractal_diagram', {
        description: [
            'キャンバスに綺麗な図を描く。座標は計算しない — 何がどうつながるかを渡すと、Fractal が並べ（ELK）、見た目の型（8px の格子・色の役割・直角の線）で色と大きさを決め、フレーム 1 つにまとめて空いた所に置く。手引きは skill の references/diagram.md（図の種類ごとの作り方・手順・悪い例）。',
            'op: diagram（kind・nodes・edges・groups・style・direction・name・x / y）/ tidy（frame か ids を並べ直す・揃える — 手で動かした位置は上書き。kind: auto|flow|architecture|tree|mindmap|class|er|cards・direction。シーケンス図・時間の流れは断る）/ check（frame か ids か全体の問題: overlap・overflow・edge-crossing・edge-through-item・edge-detour・off-grid・text-too-small — 読むだけ。ok は問題 0 件で全部見たときだけ）/ preview（キャンバス全体か frame か rect の AI 用の絵 = PNG の image と、width・height・scale・warnings の文字。maxSide = 長い辺 64〜2048px（既定 2048 — 大きい図は縮める）。読むだけ）/ icons（query・library・limit — アイコン集（PC に 1 つの置き場 ~/.fractal/icon-libraries.json — 画面のアイコンの一覧と同じ。足す・各社から取り込むのは fractal_icon_libraries）を探す。読むだけ）/ place-icon（icon = icons の path か探す語・library・x・y・w・h・label）。op ごとに使う引数だけ（ほかの op の引数は INVALID）。',
            'kind（図の種類）: flow（流れ図 — node.type: process|decision|start|end|data|document|database|note）/ architecture（構成図 — service|database|storage|queue|user|external|note・groups の入れ子 = フレーム）/ tree・mindmap（木・マインドマップ — node.parent か edges）/ sequence（シーケンス図 — nodes = 参加者 participant|actor（左から順）・edges = メッセージ（上から順）type: call|return|async|self）/ timeline（時間の流れ — nodes の順・node.date・type: event|milestone）/ cards（カードの並び — groups = 列）/ class・er（クラス図 / ER 図 — node.attributes・operations（行の並び）・type: class|interface|abstract|enum / entity・edge.type: inherit|implement|compose|aggregate|depend|association / one-to-one|one-to-many|many-to-many）。',
            'node: { id（その図の中の名前 — 英数字 _ . : -。頭の __ は使えない）, label, type, role（primary|secondary|attention|neutral|group — 色の役割）, color, shape（形を指定するとき）, group, parent, icon（アイコン集のアイコンで描く: 探す語 "s3" か icons が返した { library, path }。1 つに決まらなければ書かずに AMBIGUOUS / NOT_FOUND と候補）, attributes, operations, date }。group: { id, label, parent, role, color, icon（角のアイコン = アイコンフレーム: 直角・実線・色はアイコンのいちばん多い色（color・role を渡せばそれ）— 画面の「フレームにする」と同じ形。探す語か { library, path } — node.icon と同じ決め方。ノードのどれかが icon を使う図では、渡さなくても置き場のどの集にでも名前に合うアイコンがあれば自動で付く（図の種類は問わない。AWS Cloud・VPC・Private subnet・Region・オンプレミス・Resource group・Subscription・Virtual network・Subnet など — 頭の会社の名前は無くても同じ・英語の単数と複数は同じ・名前の後ろの略語と日本語の別名も。いくつか当たればノードのアイコンに多く使った集 → グループのアイコンの分類 → 名前がぴったり同じ → 置き場の先の集。「VPC エンドポイント」のように後ろにほかの語が続く名前・決まらないときは今のフレーム — 断らない）。false = 付けない） }。edge: { from, to（ノードかグループの id — グループはフレームの辺に付く）, label, type, style（solid|dashed|dotted）, arrow（none|end|start|both）, color, role }。',
            'style: standard（標準）/ soft（やわらか）/ mono（モノクロ）。direction: down|right|up|left（tree・mindmap は both も）。書き込みは fractal_canvas と同じ: path（今あるキャンバス）か create（tree / node / md）・expectedHash・dryRun・layer。全部通るか何も書かない。',
            '返り値: diagram → ids（node.id → item の id）・groups・edgeIds（edges の番号 → 線の id）・groupIcons（アイコンフレームにしたグループ → name・library・path・auto（名前から自動）・iconColor（null = 型のグループの色））・diagram.frame / box・check（問題の一覧 — 0 件が目標）・contentHash。手順: diagram → check を見る → preview（path と frame に diagram.frame）で絵を見る → 直す（tidy・fractal_canvas）→ もう一度 check・preview。',
        ].join('\n'),
        inputSchema: {
            op: z.enum(['diagram', 'tidy', 'check', 'preview', 'icons', 'place-icon']).describe('操作'),
            path: P('今あるキャンバス（.canvas）の絶対パス（create と排他。check・preview は必須）'),
            create: z.enum(['tree', 'node', 'md']).describe('新しいキャンバスに描く: tree（noteDir）/ node（note + target）/ md（md）').optional(),
            noteDir: P('create: "tree" — Notes フォルダ'), parentFolder: T('create: "tree" — ツリーの仮想フォルダ'), after: T('create: "tree" — この項目の直後'),
            note: P('create: "node" — .out'), target: T('create: "node" — ノード（id か本文）'), md: P('create: "md" — md'), heading: T('create: "md" — 見出し'), mdPosition: MD_POS,
            title: T('create のキャンバスの題（図の題は name）'), match: MATCH,
            expectedHash: HASH('path のキャンバス（create は outline.note / .out / md）'), dryRun: DRY,
            layer: T('新しい item を置くレイヤーの id（"" = 一番奥。省くと画面と同じ今のレイヤー）'),
            kind: z.enum([...new Set([...diagramKinds, 'auto'])]).describe('diagram: 図の種類 / tidy: 並べ方（auto|flow|architecture|tree|mindmap|class|er|cards）').optional(),
            style: z.enum(['standard', 'soft', 'mono']).describe('見た目の型（既定 standard）').optional(),
            direction: z.enum(diagramDirections).describe('向き（既定は種類ごと — flow down・architecture right・tree down・mindmap both・class down・er right）').optional(),
            name: z.string().max(2000).describe('図の題（外枠のフレームの名前）').optional(),
            nodes: diagramNodesSchema.describe('ノード（id・label・type・role・group・parent・icon・attributes・operations・date）').optional(),
            groups: diagramGroupsSchema.describe('グループ（入れ子のフレーム — id・label・parent・icon（角のアイコン — false で付けない））').optional(),
            edges: diagramEdgesSchema.describe('線（from・to・label・type・style・arrow）').optional(),
            x: diagramCoordSchema.describe('diagram・place-icon: 置く左上（world px — 省くと今の item の右の空いた所）').optional(),
            y: diagramCoordSchema.describe('diagram・place-icon: 置く左上').optional(),
            frame: T('tidy・check・preview: 図のフレームの id（その中を見る・描く）'),
            ids: z.array(z.string().min(1)).max(2000).describe('tidy・check: item の id（フレームは中身ごと）').optional(),
            maxIssues: z.number().int().min(1).max(1000).describe('check の問題を返す数（既定 200）').optional(),
            rect: diagramRectSchema.describe('preview: 描く範囲 { x, y, w, h }（world px — frame より先）').optional(),
            maxSide: diagramMaxSideSchema.describe('preview: PNG の長い辺の上限（px — 既定・上限 2048）').optional(),
            query: z.string().max(200).describe('icons: 探す語（名前・分類・集の名前・頭文字・略称 — 画面のアイコンの一覧と同じ。空白区切りは全部を含むもの）').optional(),
            library: z.string().max(4096).describe('icons・place-icon: アイコン集（icons の libraries の library か name — AWS など。place-icon は icon に path を渡すときに一緒に）').optional(),
            limit: z.number().int().min(1).max(500).describe('icons: 返す数（既定 50）').optional(),
            icon: z.string().min(1).max(4096).describe('place-icon: icons が返した path（library と一緒に）か探す語').optional(),
            w: z.number().positive().max(100000).describe('place-icon: 幅（省くと画面と同じ — 長い辺 64）').optional(),
            h: z.number().positive().max(100000).describe('place-icon: 高さ').optional(),
            label: z.string().max(2000).describe('place-icon: 下に出す名前（省くとアイコンの名前）').optional(),
        },
        annotations: { destructiveHint: true },
    }, async (a) => {
        const r = await toolDiagram(a);
        if (!r.image) { return json(r); }
        // preview: 大きさ・倍率・範囲・警告は文字、絵（PNG）は MCP の image（base64）
        const { image, ...rest } = r;
        return { content: [...json(rest).content, { type: 'image', data: image.data, mimeType: image.mimeType }] };
    });
    // spec 20261216-0102-mcp-remaining-parity D2: 一覧・同期の設定 / リンクしたフォルダの中（説明・引数は tools-notes.ts / tools-folder.ts — 一番上も strict）
    reg('fractal_notes', notesToolDef, async (a) => json(await toolNotes(a)));
    reg('fractal_folder', folderToolDef, async (a) => json(await toolFolder(a)));

    // spec 20261216-0347-icon-library-manager D7: アイコン集の置き場（~/.fractal/icon-libraries.json）を見る・変える・各社から取り込む（画面と同じ正典 —
    // fractal_diagram の icons・place-icon も同じ置き場を読む）。素の shape なので reg が strict に包む（WRITE_TOOLS）
    reg('fractal_icon_libraries', {
        description: ICON_LIBRARIES_TOOL_DESCRIPTION,
        inputSchema: {
            op: z.enum(ICON_LIBRARY_OPS).describe('libraries / add-library / rename-library / remove-library / reorder-libraries / import-library'),
            path: P('add-library: アイコンのフォルダ（絶対パスか ~/…）'), name: z.string().max(1000).describe('add-library / rename-library: 名前（空 = 今の決め方）').optional(),
            library: T('rename / remove: 集（id・名前・パス）'), order: z.array(z.string().max(4096)).max(100).describe('reorder-libraries: 集の並び').optional(),
            vendor: z.enum(['aws', 'azure', 'google-cloud']).describe('import-library: 各社（ユーザーが画面でその会社の利用規約に同意していること — まだなら断る）').optional(), zip: P('import-library: 手元の zip の絶対パス（vendor の代わり — 同意は聞かない）'),
            lang: z.enum(['en', 'ja', 'es', 'fr', 'ko', 'zh-cn', 'zh-tw']).describe('ページ・利用規約の URL の言語（既定 en）').optional(),
        },
        annotations: { destructiveHint: true, openWorldHint: true },
    }, async (a) => json(await toolIconLibraries(a)));

    await server.connect(new StdioServerTransport());
}

// ─── 入口: bundle を CLI として使う口（検索・summary を子プロセスで走らせる） ───────────
if (process.argv[2] === '--fractal-cli') {
    const name = process.argv[3];
    const rest = process.argv.slice(4);
    const mains = { search: searchMain, summary: summaryMain };
    if (!mains[name]) { console.error(`unknown cli: ${name}`); process.exit(2); }
    process.argv = [process.argv[0], `fractal-${name}.mjs`, ...rest];
    await mains[name]();
} else {
    await startServer();
}
