/**
 * tools-notes.ts — fractal_notes（Fractal の一覧 .fractal と同期の設定 — spec 20261216-0102-mcp-remaining-parity D2 / D3 / D4 / ADR-0022）と、
 * fractal_list_folders / fractal_list_notes が返す一覧・同期の設定（D7 の自分の分）
 *
 * - D1: 書く道は画面と同じ正典だけ（src/shared/notes-registry — 一覧を作る createRegistryFile・notes を変える updateRegistryNotes に
 *   addRegistryNote / removeRegistryNote / reorderRegistryNotes・同期の設定 applyRegistrySyncPatch。src/sync-settings — S3 の置き場所の確かめ
 *   s3LocationInput・変更の形 registrySyncPatchFrom。src/note-sync-location — ノートの同期先 writeNoteSyncLocation / unlinkNoteDriveFolder）。
 *   画面（NotesFolderProvider・Fractal の設定の画面）も同じ関数を呼ぶ。知らない欄を残す・書く直前に読み直す・読み取り専用は書かずに断る
 *   （READ_ONLY）のは正典の決まり
 * - D3: 書ける一覧は ~/.fractal の直下の `<名前>.fractal` だけ（guard の requireFractalListFile — ほかの場所の一覧は読むだけ）。ノートの
 *   同期先は note の outline.note（Notes フォルダの中 — 今までどおり）
 * - D4: 新しい同期先は、この PC で一度手で同期するまで自動では同期しない（同期の基準は「ノートと同期先の組」ごと — src/sync-base。MCP は
 *   基準に触らない。返り値の established でその組がもう同期したものかを返す — 正典 sync-established）
 * - D6: ops は順に全部通すか何も書かない（失敗したら書いたもの — 一覧・作った一覧・outline.note — を記録から戻す）・expectedHash → CONFLICT・
 *   一番上の引数も strict・上限・dryRun（触るファイルの写しの上で同じ関数を走らせる）
 * - しないこと: 同期そのものの実行（S3 / Google Drive のログインの情報は VS Code・デスクトップ版の中にあり、plugin からは触れない）・ノートごとの
 *   自動同期の上書き（この PC の保存場所 — VS Code の globalState・デスクトップ版の userData — は動いている間に外から書けない）・Fractal List へ
 *   の登録（同じく globalState）・Google Drive のフォルダにつなぐ（Drive に作る・見つけるのにログインが要る）
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { z } from 'zod';
import {
    NotesRegistryDoc, RegistryReadOnlyError, addRegistryNote, applyRegistrySyncPatch, createRegistryFile, isRegistryReadOnly, readRegistry,
    registryDisplayName, registryFileName, registrySyncOf, removeRegistryNote, reorderRegistryNotes, updateRegistryNotes, validateName,
    REGISTRY_EXT,
} from '../../../src/shared/notes-registry';
import type { RegistrySync } from '../../../src/shared/notes-registry';
import { registrySyncPatchFrom, s3LocationInput, effectiveSyncLocation, fractalGlobalSync, globalSyncLocationFor, globalS3Setting } from '../../../src/sync-settings';
import { readNoteSyncLocation, syncLocationString, unlinkNoteDriveFolder, writeNoteSyncLocation } from '../../../src/note-sync-location';
import type { NoteSyncLocation } from '../../../src/note-sync-location';
import { normalizeS3BucketSetting, normalizeS3BucketPath } from '../../../src/note-sync-layout';
import { s3SyncBaseEstablished, syncLocationEstablished } from '../../../src/sync-established';
import {
    ToolError, WriteJournal, checkExpectedHash, folderPlaceProblem, fractalHomeDir, hashOfFile, lockNote, nativeRealPath, placeKey, requireAbs,
    requireDir, requireFractalListFile, serialized, withAtomicWrites,
} from './guard';
import { noteRootOfNotesDir } from './tools-write';
import { dryRunNote } from './runtime';

type Json = Record<string, unknown>;

/** 1 回に受ける op の数（一覧の並べ替え・足すのを 1 つずつ並べても足りる数 — 誤った大量の op で止まらないため） */
export const MAX_NOTES_OPS = 200;
/** 呼び出しの後の一覧のノートの数（画面で作れる数として十分 — 前からそれより多い一覧は、増やさなければ書ける） */
export const MAX_REGISTRY_NOTES = 10_000;
/** S3 のパス・置き場所の長さ（S3 のキーは 1024 バイトまで） */
export const MAX_S3_PATH = 1024;

// ═══════════════════════════════════════════════════════════════════════════
// 引数（zod — 一番上も ops の中も strict）
// ═══════════════════════════════════════════════════════════════════════════

const ABS = z.string().min(1).max(4096).refine((v) => !v.startsWith('-'), { message: 'パスは "-" で始められません' });
const POSITION = z.enum(['first', 'last']).optional();
const HASH_OP = z.string().optional();

const opAdd = z.strictObject({ op: z.literal('add'), note: ABS, before: ABS.optional(), position: POSITION });
const opRemove = z.strictObject({ op: z.literal('remove'), note: ABS });
const opMove = z.strictObject({ op: z.literal('move'), notes: z.array(ABS).min(1).max(MAX_REGISTRY_NOTES), before: ABS.optional(), position: POSITION });
const opSync = z.strictObject({
    op: z.literal('sync'), enabled: z.boolean().optional(), target: z.enum(['s3', 'gdrive']).optional(), autoSync: z.boolean().optional(),
    s3Location: z.string().max(MAX_S3_PATH).optional(),
});
const opNoteSync = z.strictObject({
    op: z.literal('note-sync'), note: ABS, s3: z.string().max(MAX_S3_PATH).optional(), gdrive: z.null().optional(), expectedHash: HASH_OP,
});

export const notesOpsSchema = z.array(z.discriminatedUnion('op', [opAdd, opRemove, opMove, opSync, opNoteSync])).max(MAX_NOTES_OPS);

export type NotesOp = z.infer<typeof notesOpsSchema>[number];
export interface NotesArgs { fractal?: string; create?: string; expectedHash?: string; dryRun?: boolean; ops?: NotesOp[] }

/** server.mjs の登録の行が使う定義（説明・引数） */
export const notesToolDef = {
    description: [
        'Fractal の一覧（Fractal List の 1 つ = `<名前>.fractal` — 中のノートの並び）と同期の設定を変える。画面と同じ正典の関数を通る（知らない欄は残る・書く直前に読み直す）。詳しくは skill の references/notes.md。',
        '書ける一覧は ~/.fractal の直下の `<名前>.fractal` だけ（ほかの場所の一覧は読むだけ — OUTSIDE_NOTES）。読み取り専用の一覧は書かない（READ_ONLY — 画面も書かない）。一覧とその同期の設定は fractal_list_folders の fractals（path・contentHash・notes・sync・writable）で読む。',
        '対象: fractal（一覧の絶対パス）か create（新しい一覧の名前 — 英数字・-・_ の 1〜64 字。~/.fractal/<名前>.fractal を作る。画面の Fractal List に出すには Fractal で「Add existing .fractal…」— 登録は VS Code・デスクトップ版の中の保存場所で、plugin からは書けない）。note-sync だけなら要らない。',
        'ops（順に全部当てるか何も書かない）: add（note = ノートのフォルダの絶対パス — 末尾に足す。before = このノートの前に・position: first。実体のパス（大文字小文字・Unicode の書き方もディスクのとおり）で足す。もうあれば足さない — before / position があれば置き場だけ動かす（already: true・moved）。ホームとそれを含むフォルダ・ルート・~/.fractal・秘密の置き場 — ~/.ssh など — とそれを含むフォルダは足さない）/ remove（note — 一覧から外すだけ。フォルダは消さない）/ move（notes: [並べ替えるノート] を before の前へ・無ければ末尾 / position: first — 画面のドラッグと同じ）/',
        'sync（その Fractal の同期の設定 — enabled・target: s3|gdrive（同期先をまだ持たないノートの既定）・autoSync（この Fractal の自動同期）・s3Location（`バケット` か `バケット/フォルダ` — 同期先の無いノートの既定は `<置き場所>/Fractal/<フォルダ名>`。"" で外す。使えない形は INVALID））/',
        'note-sync（ノートの同期先 — outline.note。note = ノートのフォルダ・expectedHash = その outline.note の contentHash（fractal_list_notes / fractal_get）。s3 = S3 のパス（`バケット/…` — Google Drive からも S3 に切り替わる。Drive のファイルは消さない）か gdrive: null（Google Drive の同期先を外す — S3 のパスがあればそれに戻る））。',
        '新しい同期先・Fractal の同期先は、この PC で一度手で（画面の同期のボタン・すべて同期で）同期するまで自動では同期しない（同期の基準は「ノートと同期先の組」ごと）。手で同期するときも、この PC から初めて送る行き先なら、画面が送る前に行き先（s3://… / マイドライブ › Fractal › …）を出してユーザーに確かめる（すべて同期はまとめて 1 回 — 断ったノートは送らない）。返り値の note-sync の established = その組をこの PC でもう同期したか。',
        'しないこと（わけ）: 同期そのものの実行と Google Drive のフォルダにつなぐ（ログインの情報が VS Code・デスクトップ版の中にある）・ノートごとの自動同期の上書きと Fractal List への登録（その PC の保存場所 — 動いている間に外から書けない）。ユーザーに画面で頼む。',
        `expectedHash = fractal の一覧の contentHash（違えば CONFLICT）。dryRun で書かずに結果だけ。上限: ops ${MAX_NOTES_OPS}・一覧のノート ${MAX_REGISTRY_NOTES}・S3 のパス ${MAX_S3_PATH} 字。`,
        '例: {fractal:"/Users/me/.fractal/default.fractal", expectedHash, ops:[{op:"add", note:"/Users/me/notes/work"}, {op:"sync", enabled:true, target:"s3", s3Location:"my-bucket"}]} / {ops:[{op:"note-sync", note:"/Users/me/notes/work", s3:"my-bucket/Fractal/work", expectedHash:"<outline.note の contentHash>"}]}',
    ].join('\n'),
    inputSchema: z.strictObject({
        fractal: ABS.describe('変える一覧（~/.fractal/<名前>.fractal の絶対パス — create と排他）').optional(),
        create: z.string().max(64).describe('新しい一覧の名前（~/.fractal/<名前>.fractal を作る — 英数字・-・_）').optional(),
        expectedHash: z.string().describe('fractal の contentHash（fractal_list_folders の fractals）。違えば CONFLICT。省略すると「ロック無し」').optional(),
        dryRun: z.boolean().describe('true なら書かずに、触るファイルの写しで同じ処理をした結果だけ').optional(),
        ops: notesOpsSchema.describe('順に当てる操作（全部通るか何も書かないか）').optional(),
    }),
    annotations: { destructiveHint: true },
};

// ═══════════════════════════════════════════════════════════════════════════
// 入口
// ═══════════════════════════════════════════════════════════════════════════

/** op の失敗を「どの op か」付きにする（ToolError は code のまま。ほかは FAILED。一覧の読み取り専用は READ_ONLY） */
function opError(i: number, op: { op?: string } | undefined, e: unknown): ToolError {
    const label = `ops[${i}]（${String(op && op.op)}）`;
    if (e instanceof ToolError) {
        if (e.details && e.details.opIndex !== undefined) { return e; }
        return new ToolError(e.code, `${label}: ${e.message}`, { ...e.details, opIndex: i, op: op && op.op });
    }
    if (e instanceof RegistryReadOnlyError) {
        return new ToolError('READ_ONLY', `${label}: ${path.basename(e.file)} は読み取り専用なので書きません（Fractal の画面も書きません）`, { opIndex: i, op: op && op.op, absPath: e.file });
    }
    return new ToolError('FAILED', `${label}: ${String((e as Error)?.message || e)}`, { opIndex: i, op: op && op.op });
}

/**
 * ノートのフォルダとして一覧に足してよいか（D3: 画面で選べるフォルダのうち、ホームとそれを含むフォルダ・ルート・~/.fractal の中とそれを含む
 * フォルダ・秘密の置き場の中とそれを含むフォルダは plugin からは足さない）。2026-12-16 見直し 4: 先に実体のパス（realpath.native — 大文字小文字・
 * Unicode の書き方もディスクのとおり）にしてから確かめ（前は書いたままのパスで比べ、`/…/HOME`・`~/.FRACTAL`・ホームの親が通った）、その実体の
 * パスで足す（同じフォルダが書き方違いで 2 つ並ばない）。確かめは link-folder と同じ関数（guard の folderPlaceProblem — use: 'note'）
 */
async function canonicalNoteFolder(abs: string): Promise<string> {
    requireDir(abs, 'note');
    const real = nativeRealPath(abs) ?? path.resolve(abs);
    const problem = await folderPlaceProblem(real, { use: 'note' });
    if (problem) {
        throw new ToolError(problem.code === 'NOT_FOUND' ? 'NOT_FOUND' : 'INVALID', problem.message, { absPath: abs, reason: problem.reason });
    }
    return real;
}

/**
 * 実体のパスで比べる鍵（1 回の呼び出しの間は覚えておく — 1 万のノートの一覧に 200 の op でも、1 つのパスの realpath は 1 回。呼び出しの
 * 初めに忘れる — 呼び出しの間にフォルダの名前が変わることは考えない）
 */
const keyMemo = new Map<string, string>();
function memoPlaceKey(p: string): string {
    let k = keyMemo.get(p);
    if (k === undefined) { k = placeKey(p); keyMemo.set(p, k); }
    return k;
}

/** 一覧の中で p と同じフォルダ（書いたままの文字列か、実体のパスで比べて同じもの — 大文字小文字・NFC / NFD・symlink 違い）。無ければ null */
function findInList(list: readonly string[], p: string): string | null {
    const abs = path.resolve(p);
    if (list.includes(abs)) { return abs; }
    const key = memoPlaceKey(abs);
    return list.find((x) => memoPlaceKey(x) === key) ?? null;
}

/** 一覧を読む（読めない・壊れている・新しい version は書かない — INVALID） */
function readListOrThrow(file: string, what: string): NotesRegistryDoc {
    const r = readRegistry(file);
    if (!r.ok) { throw new ToolError('INVALID', `${what}（${path.basename(file)}）を読めないので書きません: ${r.error}（Fractal の画面も直すまで書きません）`, { absPath: file, readError: r.error }); }
    return r.doc;
}

/** S3 の同期先の見せ方（s3:// …/） */
function locationView(loc: NoteSyncLocation | null): Json | null {
    if (!loc) { return null; }
    if (loc.kind === 'gdrive') { return { kind: 'gdrive', folder: { id: loc.folder.id, name: loc.folder.name } }; }
    const bp = normalizeS3BucketPath(loc.bucketPath);
    return bp ? { kind: 's3', bucketPath: loc.bucketPath, uri: `s3://${bp}/` } : { kind: 's3', bucketPath: loc.bucketPath, empty: true };
}

/**
 * ノートの同期先の見せ方（fractal_get の note の sync.location と fractal_list_notes の sync.location で同じ形 — 2026-12-16 見直し 8）:
 * S3 = { kind: 's3', bucketPath, uri }（パスが空なら empty: true）・Google Drive = { kind: 'gdrive', folder }・Google Drive を外して S3 のパスも
 * 無い = { kind: 'none', googleDriveFolderCleared: true }・どれも無い = null。raw = outline.note の中身（googleDriveFolder: null を見る）
 */
export function syncLocationView(loc: NoteSyncLocation | null, raw: Record<string, unknown> | null | undefined): Json | null {
    if (loc) { return locationView(loc); }
    return raw && raw.googleDriveFolder === null ? { kind: 'none', googleDriveFolderCleared: true } : null;
}

/** outline.note の中身（読めなければ null） */
function rawLedger(noteDir: string): Record<string, unknown> | null {
    try {
        const v = JSON.parse(fs.readFileSync(path.join(noteDir, 'outline.note'), 'utf8'));
        return v && typeof v === 'object' ? v as Record<string, unknown> : null;
    } catch { return null; }
}

const AUTO_SYNC_RULE = 'この PC でこのノートとこの同期先の組を一度手で（画面の同期のボタン・すべて同期で）同期するまで、自動同期はしません（同期の基準は組ごと）';

export async function toolNotes(a: NotesArgs): Promise<Json> {
    keyMemo.clear();
    const ops = Array.isArray(a.ops) ? a.ops : [];
    if (a.fractal !== undefined && a.create !== undefined) { throw new ToolError('INVALID', 'fractal（今ある一覧）か create（新しい一覧）のどちらか 1 つにしてください'); }
    if (ops.length > MAX_NOTES_OPS) { throw new ToolError('INVALID', `ops は 1 回に ${MAX_NOTES_OPS} 個までです（${ops.length} 個）`, { max: MAX_NOTES_OPS }); }
    const needsList = ops.some((o) => o.op !== 'note-sync');
    if (needsList && a.fractal === undefined && a.create === undefined) {
        throw new ToolError('INVALID', 'add / remove / move / sync には fractal（一覧の絶対パス — fractal_list_folders の fractals）か create（新しい一覧の名前）が要ります');
    }
    if (!ops.length && a.create === undefined) { throw new ToolError('INVALID', 'ops が空です（何を変えるかを ops に並べてください）'); }

    // ── 対象の一覧（D3: ~/.fractal の直下だけ） ──
    let listFile: string | null = null;
    if (a.create !== undefined) {
        const nameErr = validateName(String(a.create));
        if (nameErr) { throw new ToolError('INVALID', `create の名前（${JSON.stringify(a.create)}）は使えません: ${nameErr}`); }
        listFile = requireFractalListFile(path.join(fractalHomeDir(), registryFileName(String(a.create))), 'create', { mustExist: false });
        if (fs.existsSync(listFile)) { throw new ToolError('INVALID', `${listFile} はもうあります（変えるときは fractal にそのパス）`, { absPath: listFile }); }
    } else if (a.fractal !== undefined) {
        listFile = requireFractalListFile(a.fractal, 'fractal', { mustExist: true });
        readListOrThrow(listFile, 'fractal');
    } else if (a.expectedHash !== undefined) {
        throw new ToolError('INVALID', 'expectedHash は fractal の一覧の contentHash です（note-sync の outline.note は op の expectedHash に）');
    }

    // ── note-sync の note（Notes フォルダ — outline.note のあるフォルダ） ──
    const noteDirs: string[] = [];
    ops.forEach((o, i) => {
        if (o.op !== 'note-sync') { return; }
        try {
            const dir = noteRootOfNotesDir(requireAbs(o.note, 'note'), 'note');
            if ((o.s3 === undefined) === (o.gdrive === undefined)) { throw new ToolError('INVALID', 's3（S3 のパス）か gdrive: null（Google Drive の同期先を外す）のどちらか 1 つを指定してください'); }
            if (!noteDirs.includes(dir)) { noteDirs.push(dir); }
        } catch (e) { throw opError(i, o, e); }
    });

    return serialized(async () => {
        // 触るファイル: 一覧（作るときはまだ無い）・note-sync の outline.note。dryRun はそれだけを写した所で同じ関数を走らせる
        const dryRun = !!a.dryRun;
        let sandbox: string | null = null;
        const work = new Map<string, string>();
        if (dryRun) {
            sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'fractal-notes-dryrun-'));
            if (listFile) {
                const dir = path.join(sandbox, 'fractal');
                fs.mkdirSync(dir, { recursive: true });
                const to = path.join(dir, path.basename(listFile));
                if (fs.existsSync(listFile)) { fs.copyFileSync(listFile, to); }   // 読み取り専用の印（mode）も写る — 正典が同じに断る
                work.set(listFile, to);
            }
            noteDirs.forEach((d, i) => {
                const to = path.join(sandbox!, 'notes', String(i), path.basename(d));
                fs.mkdirSync(to, { recursive: true });
                fs.copyFileSync(path.join(d, 'outline.note'), path.join(to, 'outline.note'));
                work.set(d, to);
            });
        }
        const w = (p: string) => work.get(p) ?? p;
        const before = new Map<string, string | null>();
        const touched = [...(listFile ? [listFile] : []), ...noteDirs.map((d) => path.join(d, 'outline.note'))];
        for (const p of touched) { before.set(p, hashOfFile(p)); }
        // 一覧のノートの数の上限（前からそれより多い一覧は、増やさなければ書ける）
        const capNotes = Math.max(MAX_REGISTRY_NOTES, listFile && fs.existsSync(listFile) ? countNotes(listFile) : 0);
        const journal = new WriteJournal();
        // 書いた後の中身の hash（dryRun は写しの上 — 片付ける前に取る）
        const after = new Map<string, string | null>();

        const run = async (): Promise<Json> => {
            const results: Json[] = [];
            let lock: 'checked' | 'none' = 'none';
            let created = false;
            if (listFile) {
                if (a.create !== undefined) {
                    // 画面の Create new .fractal…（正典 createRegistryFile — 同じ名前があれば上書きしない）。~/.fractal がまだ無ければ作る
                    // （画面の一覧のダイアログも作る — dialogStartUri。作ったフォルダは失敗したら記録から消す）
                    fs.mkdirSync(path.dirname(w(listFile)), { recursive: true });
                    createRegistryFile(path.dirname(w(listFile)), String(a.create));
                    created = true;
                } else {
                    lock = checkExpectedHash(w(listFile), a.expectedHash);
                }
            }
            for (let i = 0; i < ops.length; i++) {
                const op = ops[i];
                try {
                    results.push(await applyOp(op, listFile ? w(listFile) : null, w));
                    if (listFile) {
                        const doc = readListOrThrow(w(listFile), 'fractal');
                        if (doc.notes.length > capNotes) {
                            throw new ToolError('INVALID', `一覧のノートは ${capNotes} 個までです（この op の後で ${doc.notes.length} 個）`, { max: capNotes });
                        }
                    }
                } catch (e) {
                    throw opError(i, op, e);
                }
            }
            const out: Json = { op: 'notes', results, ...(listFile && a.create === undefined ? lockNote(lock) : {}) };
            if (listFile) {
                const doc = readListOrThrow(w(listFile), 'fractal');
                out.fractal = {
                    path: listFile, name: registryDisplayName(listFile), notes: doc.notes, sync: registrySyncOf(doc),
                    ...(dryRun ? {} : { contentHash: hashOfFile(listFile) }),
                    ...(created ? { created: true } : {}),
                };
                if (created) {
                    out.registerHint = `${listFile} を作りました。画面の Fractal List に出すには、Fractal で「Add existing .fractal…」からこのファイルを足してください（Fractal List の登録は VS Code・デスクトップ版の中の保存場所で、plugin からは書けません）`;
                }
            }
            for (const p of touched) { after.set(p, hashOfFile(p === listFile ? w(p) : path.join(w(path.dirname(p)), 'outline.note'))); }
            return out;
        };

        let result: Json;
        try {
            // 書いてよい所: ~/.fractal（一覧）と note-sync の Notes フォルダ（symlink の先がこの外なら書かない — withAtomicWrites）
            result = dryRun ? await run() : await withAtomicWrites(run, journal, [fractalHomeDir(), ...noteDirs]);
        } catch (e) {
            if (!dryRun) {
                const failed = journal.rollback();
                if (failed.length) {
                    console.error('[fractal-mcp] rollback failed:', failed);
                    if (e instanceof ToolError) { e.details = { ...e.details, rollbackFailed: failed }; }
                    else { throw new ToolError('FAILED', String((e as Error)?.message || e), { rollbackFailed: failed }); }
                }
            }
            throw e;
        } finally {
            if (sandbox) { try { fs.rmSync(sandbox, { recursive: true, force: true }); } catch { /* 片付けだけ */ } }
        }
        // 変えた・作ったファイル（dryRun は写しの上の値 — 本番の expectedHash には今の contentHash を使う）
        const changed: Json[] = [];
        const createdFiles: Json[] = [];
        for (const p of touched) {
            const now = after.has(p) ? after.get(p)! : hashOfFile(p);
            if (before.get(p) === null && now !== null) { createdFiles.push({ absPath: p, contentHash: now }); } else if (before.get(p) !== now) { changed.push({ absPath: p, contentHash: now }); }
        }
        if (dryRun) { delete result.lockWarning; }
        return {
            ok: true, ...result, dryRun,
            changed, created: createdFiles, trashed: [],
            ...(dryRun ? dryRunNote(false) : {}),
            hint: dryRun
                ? 'dryRun — 書いていません（fractal の contentHash は返しません）。書くときは dryRun を外して同じ ops を送り、expectedHash には今の contentHash（fractal_list_folders）を付ける。'
                : '一覧は fractal_list_folders の fractals、ノートの同期先は fractal_list_notes の sync で読める。続けて書くときは fractal.contentHash を expectedHash に。',
        };
    });
}

/** 前からある一覧のノートの数（上限は増やさなければ超えてよい） */
function countNotes(file: string): number {
    const r = readRegistry(file);
    return r.ok ? r.doc.notes.length : 0;
}

/** 1 つの op（list = 操作する一覧のパス — dryRun では写し。w = 本物 → 操作するパス） */
async function applyOp(op: NotesOp, list: string | null, w: (p: string) => string): Promise<Json> {
    switch (op.op) {
        case 'add': {
            const note = await canonicalNoteFolder(path.resolve(requireAbs(op.note, 'note')));
            const cur = readListOrThrow(list!, 'fractal').notes;
            const existing = findInList(cur, note);
            if (existing !== null) {
                if (op.before === undefined && op.position === undefined) {
                    return { op: 'add', note: existing, already: true, message: 'もう一覧にあります（何も変えていません — 画面も足し直さない）' };
                }
                // もうあるノートに置き場（before / position）— 足さずに並べ替えだけ（画面のドラッグと同じ正典 reorderRegistryNotes。2026-12-16 見直し 9:
                // 前は並べ替えたのに「足した」と返していた）
                const target = targetOf(cur.filter((p) => p !== existing), op.before, op.position);
                const next = reorderRegistryNotes(cur, [existing], target);
                if (next.every((p, i) => p === cur[i])) {
                    return { op: 'add', note: existing, already: true, moved: false, message: 'もう一覧のその位置にあります（何も変えていません）' };
                }
                updateRegistryNotes(list!, (n) => reorderRegistryNotes(n, [existing], target));
                return { op: 'add', note: existing, already: true, moved: true, order: readListOrThrow(list!, 'fractal').notes, message: 'もう一覧にあったので、足さずに置き場だけ動かしました（画面のドラッグと同じ）' };
            }
            const target = targetOf(cur, op.before, op.position);
            // 画面の Add Existing Note Folder…（正典 addRegistryNote — 末尾）と、置き場（並べ替え — 正典 reorderRegistryNotes）
            updateRegistryNotes(list!, (n) => {
                const added = addRegistryNote(n, note);
                return op.before === undefined && op.position === undefined ? added : reorderRegistryNotes(added, [note], target);
            });
            return { op: 'add', note, isNote: fs.existsSync(path.join(note, 'outline.note')), ...(fs.existsSync(path.join(note, 'outline.note')) ? {} : { hint: 'outline.note の無いフォルダです。Fractal で開くと新しいノートとして始まります' }) };
        }
        case 'remove': {
            const asked = path.resolve(requireAbs(op.note, 'note'));
            const cur = readListOrThrow(list!, 'fractal').notes;
            const note = findInList(cur, asked);
            if (note === null) { throw new ToolError('NOT_FOUND', `${asked} はこの一覧にありません`, { note: asked, notes: cur }); }
            // 画面の Remove（正典 removeRegistryNote — フォルダは消さない）
            updateRegistryNotes(list!, (n) => removeRegistryNote(n, note));
            return { op: 'remove', note, folderKept: true };
        }
        case 'move': {
            const asked = op.notes.map((p) => path.resolve(requireAbs(p, 'notes')));
            const cur = readListOrThrow(list!, 'fractal').notes;
            const missing = asked.filter((p) => findInList(cur, p) === null);
            if (missing.length) { throw new ToolError('NOT_FOUND', `この一覧に無いノートがあります: ${missing.join(', ')}`, { missing, notes: cur }); }
            const moving = [...new Set(asked.map((p) => findInList(cur, p)!))];
            if (op.before !== undefined && moving.includes(findInList(cur, path.resolve(op.before)) ?? path.resolve(op.before))) { throw new ToolError('INVALID', 'before に動かすノート自身は指定できません'); }
            const target = targetOf(cur.filter((p) => !moving.includes(p)), op.before, op.position);
            // 画面のドラッグ & ドロップ（正典 reorderRegistryNotes — 変わらなければ書かない）
            const next = reorderRegistryNotes(cur, moving, target);
            if (next.every((p, i) => p === cur[i])) { return { op: 'move', notes: moving, unchanged: true }; }
            updateRegistryNotes(list!, (n) => reorderRegistryNotes(n, moving, target));
            return { op: 'move', notes: moving, order: readListOrThrow(list!, 'fractal').notes };
        }
        case 'sync': {
            // 画面の Fractal の設定（確かめ方 s3LocationInput・変更の形 registrySyncPatchFrom・書き方 applyRegistrySyncPatch — 正典）。
            // 使えない S3 の置き場所は画面は書かずに捨てる — plugin は INVALID で知らせる（黙って捨てない）
            if (typeof op.s3Location === 'string' && !s3LocationInput(op.s3Location).valid) {
                throw new ToolError('INVALID', `s3Location（${JSON.stringify(op.s3Location)}）は使えない形です（\`バケット\` か \`バケット/フォルダ\` — バケットの名前は 3〜63 字の英小文字・数字・. と -。"" で外す）`, { s3Location: op.s3Location });
            }
            const patch: Partial<RegistrySync> = registrySyncPatchFrom({ enabled: op.enabled, target: op.target, autoSync: op.autoSync, s3Location: op.s3Location });
            if (!Object.keys(patch).length) { throw new ToolError('INVALID', 'sync に変える欄がありません（enabled / target / autoSync / s3Location）'); }
            const doc = applyRegistrySyncPatch(list!, patch);
            const sync = registrySyncOf(doc);
            const s3 = sync ? s3LocationInput(sync.s3Location ?? '') : null;
            return {
                op: 'sync', sync, ...(s3 && s3.root ? { s3Root: s3.root } : {}),
                autoSyncNote: sync && sync.enabled && sync.autoSync
                    ? `自動同期はこの Fractal のノートのうち、この PC で一度手で同期したもの（ノートと同期先の組）だけが走ります。同期先をまだ持たないノートは、最初の手動の同期・すべて同期でこの Fractal の同期先がノートに書かれます`
                    : undefined,
            };
        }
        case 'note-sync': {
            const realNote = noteRootOfNotesDir(requireAbs(op.note, 'note'), 'note');
            const note = w(realNote);
            const ledger = path.join(note, 'outline.note');
            const lock = checkExpectedHash(ledger, op.expectedHash, 'expectedHash（outline.note）');
            const prevLoc = readNoteSyncLocation(note);
            if (op.s3 !== undefined) {
                // 画面の Tools タブの S3 のパスの「保存」（Drive とつないだノートは「S3 で同期する」で Drive を外してから — 正典 writeNoteSyncLocation が
                // 同じ欄を書く: s3BucketPath・Drive のフォルダは null）。形は S3 の置き場所と同じ確かめ（normalizeS3BucketSetting — 使えなければ INVALID）
                const bucketPath = normalizeS3BucketSetting(op.s3);
                if (!bucketPath) {
                    throw new ToolError('INVALID', `s3（${JSON.stringify(op.s3)}）は使えない S3 のパスです（\`バケット/フォルダ…\` — バケットの名前は 3〜63 字の英小文字・数字・. と -。空にはできません — 画面も空のパスは保存しない）`, { s3: op.s3 });
                }
                writeNoteSyncLocation(note, { kind: 's3', bucketPath });
            } else {
                // 画面の「S3 で同期する」（gdriveUnlink → googleDriveFolder: null — Drive のファイルは消さない。正典 unlinkNoteDriveFolder）
                if (!unlinkNoteDriveFolder(note)) {
                    return { op: 'note-sync', note: realNote, unchanged: true, message: 'Google Drive の同期先はありません（何も変えていません）', location: syncLocationView(prevLoc, rawLedger(note)), ...lockNote(lock) };
                }
            }
            const loc = readNoteSyncLocation(note);
            const locStr = loc ? syncLocationString(loc) : '';
            // 同期の基準は本物のノートのパスの組（dryRun の写しでも本物で見る）
            const established = !!locStr && syncLocationEstablished(realNote, locStr);
            const changedLoc = !prevLoc || !loc || syncLocationString(prevLoc) !== locStr;
            return {
                op: 'note-sync', note: realNote, previous: locationView(prevLoc), location: syncLocationView(loc, rawLedger(note)), established,
                autoSync: established ? 'この PC でこの組はもう同期しているので、自動同期がオンなら自動で同期します' : AUTO_SYNC_RULE,
                ...(changedLoc && locStr ? { firstSync: established ? undefined : '最初の同期は Fractal の画面のこのノートの同期のボタンで（この PC から初めて送る行き先なので、送る前に行き先を出して確かめます。同じ名前のノートが同期先にあれば、そこで聞かれます）' } : {}),
                ...lockNote(lock),
            };
        }
        default:
            throw new ToolError('INVALID', `知らない op です: ${String((op as { op?: unknown }).op)}`);
    }
}

/** 置き場（before = このノートの前・position: first = 先頭・どちらも無ければ末尾 — reorderRegistryNotes の target） */
function targetOf(remaining: string[], before: string | undefined, position: 'first' | 'last' | undefined): string | null {
    if (before !== undefined) {
        const asked = path.resolve(requireAbs(before, 'before'));
        const b = findInList(remaining, asked);
        if (b === null) { throw new ToolError('NOT_FOUND', `before（${asked}）はこの一覧にありません`, { before: asked, notes: remaining }); }
        return b;
    }
    if (position === 'first') { return remaining[0] ?? null; }
    return null;
}

// ═══════════════════════════════════════════════════════════════════════════
// 読む: 一覧（fractal_list_folders の fractals）・ノートの同期の設定（fractal_list_notes の sync）
// ═══════════════════════════════════════════════════════════════════════════

/** CLI の --list-folders の folders[].sources（vscode-registry の detail = 登録した一覧のパス） */
interface FolderSource { kind?: string; editor?: string; detail?: string }
interface FolderEntryLike { path: string; sources?: unknown[] }

/**
 * デスクトップ版の Fractal List に登録した一覧（userData/User/globalState.json の notesRegistries — 読むだけ。VS Code 系は CLI が state.vscdb から
 * 読む）。読めなければ空
 */
function desktopRegistries(): string[] {
    const home = os.homedir();
    const base = process.platform === 'darwin' ? path.join(home, 'Library', 'Application Support')
        : process.platform === 'win32' ? (process.env.APPDATA || path.join(home, 'AppData', 'Roaming'))
            : (process.env.XDG_CONFIG_HOME || path.join(home, '.config'));
    try {
        const st = JSON.parse(fs.readFileSync(path.join(base, 'Fractal', 'User', 'globalState.json'), 'utf8')) as { notesRegistries?: unknown };
        return Array.isArray(st.notesRegistries) ? st.notesRegistries.filter((x): x is string => typeof x === 'string' && path.isAbsolute(x)) : [];
    } catch { return []; }
}

/**
 * 見つけられる一覧（.fractal）: ~/.fractal の直下のもの・画面の Fractal List に登録した一覧（VS Code 系 — CLI の sources・デスクトップ版 —
 * globalState.json）。値 = 登録した所の名前（空 = どの画面にも登録していない）
 */
function discoverLists(entries: FolderEntryLike[]): Map<string, string[]> {
    const lists = new Map<string, string[]>();
    const add = (p: string, by?: string) => {
        const k = path.resolve(p);
        if (!lists.has(k)) { lists.set(k, []); }
        if (by && !lists.get(k)!.includes(by)) { lists.get(k)!.push(by); }
    };
    const home = fractalHomeDir();
    try {
        for (const name of fs.readdirSync(home).sort()) {
            if (name.toLowerCase().endsWith(REGISTRY_EXT) && !name.startsWith('.')) { add(path.join(home, name)); }
        }
    } catch { /* ~/.fractal が無い */ }
    for (const e of entries) {
        for (const s of (Array.isArray(e.sources) ? e.sources : []) as FolderSource[]) {
            if (s && s.kind === 'vscode-registry' && typeof s.detail === 'string' && s.detail) { add(s.detail, s.editor ? `vscode:${s.editor}` : 'vscode'); }
        }
    }
    for (const f of desktopRegistries()) { add(f, 'desktop'); }
    return lists;
}

/** 1 つの一覧の見え方（読むだけ） */
function listView(file: string, registeredIn: string[]): Json {
    const r = readRegistry(file);
    let writable = true;
    let why: string | undefined;
    try { requireFractalListFile(file, 'fractal', { mustExist: true }); } catch (e) { writable = false; why = (e as Error).message; }
    const readOnly = isRegistryReadOnly(file);
    if (readOnly) { writable = false; why = '読み取り専用の一覧（Fractal の画面も書かない）'; }
    if (!r.ok) { writable = false; why = `読めない: ${r.error}`; }
    return {
        path: file, name: registryDisplayName(file), contentHash: hashOfFile(file),
        ...(r.ok ? { notes: r.doc.notes, sync: registrySyncOf(r.doc) } : { error: r.error }),
        writable, ...(why && !writable ? { notWritable: why } : {}), ...(readOnly ? { readOnly: true } : {}),
        ...(registeredIn.length ? { registeredIn } : {}),
    };
}

/**
 * fractal_list_folders: CLI の { folders } に、見つけられる一覧（fractals — ~/.fractal の直下・VS Code 系に登録した一覧）とその同期の設定を
 * 足す（spec 20261216-0102 D7 の自分の分）
 */
export function toolListFolders(cliJson: string): Json {
    let parsed: { folders?: FolderEntryLike[] } = {};
    try { parsed = JSON.parse(cliJson) as { folders?: FolderEntryLike[] }; } catch { parsed = {}; }
    const folders = Array.isArray(parsed.folders) ? parsed.folders : [];
    const fractals = [...discoverLists(folders).entries()].map(([file, by]) => listView(file, by));
    return {
        folders, fractals,
        hint: '一覧（fractals）を変えるのは fractal_notes（書けるのは writable: true — ~/.fractal の直下の一覧だけ）。ノートの同期先は fractal_list_notes の sync。',
    };
}

/**
 * fractal_list_notes の各ノートの sync（spec 20261216-0102 D7 の自分の分）: ノートの同期先（outline.note — fractal_get と同じ形 syncLocationView）・
 * この PC でその組をもう同期したか・ノートを含む一覧とその同期の設定（registered = 画面の Fractal List に登録した一覧か）・実効の同期先。
 * 実効の同期先は、画面の Fractal List に登録した一覧だけから（画面はそれしか見ない — 2026-12-16 見直し 7: 前は登録していない ~/.fractal の
 * 一覧 — plugin が作ったばかりのもの — の同期先を「実効」と返していた）。それが 1 つのときだけ決める（画面は Notes に出している一覧を先に
 * 見るので、2 つ以上なら決めない）。ノートごとの自動同期の上書き（この PC の保存場所）は読めないので返さない
 */
export function noteSyncResolver(entries: FolderEntryLike[]): (noteDir: string) => Json {
    const lists = [...discoverLists(entries).entries()].map(([file, by]) => {
        const r = readRegistry(file);
        // 一覧のノートの実体のパスの鍵（大文字小文字・NFC / NFD 違いでも同じノート）— 一覧ごとに 1 回だけ数える
        return { file, registered: by.length > 0, r, keys: new Set(r.ok ? r.doc.notes.map((n) => placeKey(n)) : []) };
    });
    return (noteDir: string) => {
        const key = path.resolve(noteDir);
        const loc = readNoteSyncLocation(key);
        const locStr = loc ? syncLocationString(loc) : '';
        const noteKey = placeKey(key);
        const holders = lists.filter((l) => l.r.ok && (l.r.doc.notes.includes(key) || l.keys.has(noteKey)));
        const out: Json = {
            location: syncLocationView(loc, rawLedger(key)),
            ...(locStr ? { established: syncLocationEstablished(key, locStr) } : {}),
            fractals: holders.map((h) => ({ path: h.file, name: registryDisplayName(h.file), registered: h.registered, sync: h.r.ok ? registrySyncOf(h.r.doc) : null })),
        };
        const shown = holders.filter((h) => h.registered);
        if (shown.length <= 1) {
            const h = shown[0];
            const global = fractalGlobalSync(h && h.r.ok ? { file: h.file, name: registryDisplayName(h.file), sync: registrySyncOf(h.r.doc) } : null, () => undefined);
            const eff = effectiveSyncLocation(loc, global, (target) => globalSyncLocationFor(target, key, globalS3Setting(global), (bp) => s3SyncBaseEstablished(key, bp)));
            out.effective = eff.source === 'note' ? { source: 'note', location: locationView(eff.location) }
                : eff.source === 'global' ? { source: 'fractal', ...(eff.location.usable ? { location: eff.location.kind === 's3' ? { kind: 's3', bucketPath: eff.location.bucketPath, uri: `s3://${normalizeS3BucketPath(eff.location.bucketPath)}/` } : { kind: 'gdrive', folderName: `マイドライブ/Fractal/${eff.location.name}` } } : { problem: eff.location.problem }), firstSync: '最初の手動の同期・すべて同期でこの同期先がノートに書かれます（それまで自動同期はしません）' }
                    : { source: 'none' };
        } else {
            out.effective = { source: 'ambiguous', hint: '画面の Fractal List に登録した 2 つ以上の一覧に入っています — 画面は Notes に出している一覧の設定を使います' };
        }
        if (holders.length > shown.length) {
            out.unregisteredFractalsNote = '画面の Fractal List に登録していない一覧（registered: false）の同期の設定は、実効の同期先に入れていません（画面も見ません）';
        }
        return out;
    };
}
