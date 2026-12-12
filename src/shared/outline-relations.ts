/**
 * outline-relations — DB リンク（双方向）のつながりの中間のファイル outline.relations の読み書きの正典
 * （spec 20261211-1033-db-relations-two-way D1 / D5 / D6 / D8 / ADR-0018）。vscode 非依存（Notes の message handler・VS Code 単体の
 * .out の custom editor・Clean Unused Files・MCP・unit テストが同じ関数を呼ぶ）。
 *
 * - 形と純粋な操作は outline-relations-core.js（webview と同じ関数）、3-way は external-merge.js の mergeRelationsData
 * - readRelations: 読む（無い = 空・壊れて読めない = broken — 書かない）
 * - commitRelations: 書く。最新を読んで変え、書く直前にもう一度読んで、読んだときから変わっていたら（ほかの画面・別の機械・MCP が
 *   書いた）「読んだとき → 変えた後」の変更だけを最新に重ねる（3-way — L-20261027-stale-model-overwrites-external）。tmp + rename
 * - refreshMissingForNote: 見つからない組に missingSince を付け・外し、30 日たったものを消す（D5）
 * - findDanglingPairs / removeDanglingPairs: Clean Unused Files の「見つからない組」
 * - disconnectCopiedDbLinkColumns: .out を写したとき（Duplicate・別の note への移動）の列をつながりの切れた列にする（D6）
 * - dbLinkViewOfOut: MCP の fractal_get が返す DB リンクの値（webview と同じ valuesForSide で引く — L-20261027-mcp-mirror-drift）
 */
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { writeFileAtomicSync } from './atomic-write';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const Core = require('./outline-relations-core');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const externalMerge = require('./external-merge');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const InAppLink = require('./inapp-link-utils');

export const RELATIONS_FILE = 'outline.relations';
/** 中間のファイルの大きさの上限（読む。超えたら読めない — 書き戻して壊さない） */
export const RELATIONS_MAX_BYTES = 64 * 1024 * 1024;
/**
 * 書く大きさの上限（S3 の同期が 3-way で混ぜられる大きさ = s3-sync-merge の MAX_MERGE_BYTES と同じ — 超えると同時の変更が競合の写しに
 * なり、その写しは読まれない）。字下げなしでおよそ組 35 万。超える中身は書かずに 'too-large'（画面は元に戻して知らせる）
 */
export const RELATIONS_MAX_WRITE_BYTES = 16 * 1024 * 1024;
/** ノードの一覧を読む .out の大きさの上限（outliner-dblink-host の相手の上限と同じ） */
export const RELATIONS_MAX_OUT_BYTES = 16 * 1024 * 1024;
/** 見つからない組を消すまでの長さ（D5: 30 日） */
export const MISSING_PRUNE_MS: number = Core.MISSING_PRUNE_MS;
/** 書く直前に変わっていたときに読み直して重ね直す回数の上限 */
const COMMIT_ATTEMPTS = 6;
/** ツリーの深さの上限（輪になった・深すぎる .out の番人） */
const MAX_DEPTH = 200;

export interface RelationSide { outId: string; columnId: string; [k: string]: unknown }
export interface RelationPair { a: string; b: string; missingSince?: string; [k: string]: unknown }
export interface Relation { a: RelationSide; b: RelationSide; pairs: RelationPair[]; [k: string]: unknown }
export interface RelationsData { version: number; relations: Record<string, Relation>; [k: string]: unknown }

export type RelationsStatus = 'ok' | 'absent' | 'broken';
export interface RelationsSnapshot {
    /** ok = 読めた / absent = まだ無い（空として扱う — 書けば作る）/ broken = 壊れて読めない（書かない） */
    status: RelationsStatus;
    data: RelationsData;
    /** 読んだ文字そのもの（無ければ null） */
    text: string | null;
    /** 読んだ中身の印（sha1。無いときは 'absent'）— webview が覚え、同じなら送らない・書く直前に比べる */
    stamp: string;
    error?: string;
}

export function relationsPathOf(noteFolder: string): string {
    return path.join(path.resolve(noteFolder), RELATIONS_FILE);
}

export function emptyRelations(): RelationsData {
    return Core.emptyData();
}

function stampOf(text: string | null): string {
    return text === null ? 'absent' : crypto.createHash('sha1').update(text).digest('hex');
}

/**
 * outline.relations を読む。無い = 空（absent — 書けば作る）。中身の無いファイル（0 バイト・空白だけ — 落ちたときに切り詰められた・同期の
 * 道具の書きかけ）・形が違う・この版より新しい・大きすぎる・読めない = broken（書かない — 次の書き込みで丸ごと置き換えない）
 */
export function readRelations(noteFolder: string): RelationsSnapshot {
    const p = relationsPathOf(noteFolder);
    let st: fs.Stats;
    try { st = fs.statSync(p); } catch { return { status: 'absent', data: emptyRelations(), text: null, stamp: stampOf(null) }; }
    // 読めない中身の印は 'broken:' で始める（読めた中身の印と重ならない — webview が覚えた「読めた」印と比べる relationsReply の近道）
    const broken = (error: string, text: string | null = null): RelationsSnapshot => ({ status: 'broken', data: emptyRelations(), text, stamp: 'broken:' + error + (text === null ? '' : ':' + stampOf(text)), error });
    if (!st.isFile()) { return broken('not-a-file'); }
    if (st.size > RELATIONS_MAX_BYTES) { return broken('too-large'); }
    let text: string;
    try { text = fs.readFileSync(p, 'utf8'); } catch (e) { return broken('unreadable'); }
    if (text.trim() === '') { return broken('empty', text); }
    let raw: unknown;
    try { raw = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { return broken('invalid-json', text); }
    const r = Core.normalizeData(raw);
    if (!r.ok) { return broken(String(r.error), text); }
    return { status: 'ok', data: r.data as RelationsData, text, stamp: stampOf(text) };
}

/**
 * 今の中身の印だけ（readRelations の stamp と同じ値 — parse しない）。書く直前に「読んだときから変わったか」・覚えた stamp と同じかを
 * 確かめるとき（組の多い中身を毎回 parse しない）
 */
export function peekRelationsStamp(noteFolder: string): string {
    const p = relationsPathOf(noteFolder);
    let st: fs.Stats;
    try { st = fs.statSync(p); } catch { return stampOf(null); }
    if (!st.isFile()) { return 'broken:not-a-file'; }
    if (st.size > RELATIONS_MAX_BYTES) { return 'broken:too-large'; }
    try { return stampOf(fs.readFileSync(p, 'utf8')); } catch { return 'broken:unreadable'; }
}

/** 書く形（字下げなし — 組が多くても小さく・速く。読むのは JSON.parse なので形は同じ）。S3 の同期で混ぜた中身も同じ形（s3-sync-merge） */
export function serializeRelations(data: RelationsData): string {
    return JSON.stringify(data);
}

export interface CommitResult {
    ok: boolean;
    /** 中身を変えて書いた */
    changed: boolean;
    /** 書く直前にほかの書き込みがあり、3-way で重ねた */
    merged?: boolean;
    /** mutate に渡した中身（読んだ中身）の stamp。merged でなければ、書いた中身 = この中身 + mutate だけ（webview の付け外しの返事は差分だけで足りる） */
    baseStamp?: string;
    /** 書いた後（書かなかったときは読んだ）中身 */
    snapshot: RelationsSnapshot;
    /**
     * broken = 中間のファイルが壊れて読めない（書かない）/ io = 書けなかった / conflict = 書き込みが続いて重ねきれなかった / invalid = 変える
     * 関数が失敗 / too-large = 書く中身が大きすぎる（RELATIONS_MAX_WRITE_BYTES — 書かない）
     */
    reason?: 'broken' | 'io' | 'conflict' | 'invalid' | 'too-large';
    error?: string;
}

/**
 * outline.relations を変えて書く（D1 の楽観ロック）。mutate(data) は渡した写しを変え、変えたら true を返す。
 * 1. 最新を読む（壊れていたら書かない — broken）2. 写しに mutate 3. 書く直前にもう一度印を見て（peekRelationsStamp — parse しない）、
 * 1 から変わっていたら最新を読み、mergeRelationsData(1 の中身, 変えた中身, 最新) で重ねる（組は (a, b) の集まり — 同時につないでも
 * 両方残る）4. 大きさを確かめ（RELATIONS_MAX_WRITE_BYTES を超えたら書かない — too-large）、正典 writeFileAtomicSync（tmp + fsync + rename・
 * symlink はそのまま書く）。opts.beforeWrite（テスト用）= 1〜3 の間に呼ぶ（ほかの画面の書き込みを挟む）
 */
export function commitRelations(
    noteFolder: string,
    mutate: (data: RelationsData) => boolean,
    opts?: { beforeWrite?: (attempt: number) => void },
): CommitResult {
    const target = relationsPathOf(noteFolder);
    let last: RelationsSnapshot = readRelations(noteFolder);
    for (let attempt = 0; attempt < COMMIT_ATTEMPTS; attempt++) {
        const base = attempt === 0 ? last : readRelations(noteFolder);
        last = base;
        if (base.status === 'broken') { return { ok: false, changed: false, snapshot: base, reason: 'broken', error: base.error }; }
        const next: RelationsData = JSON.parse(JSON.stringify(base.data));
        let changed: boolean;
        try { changed = !!mutate(next); } catch (e) { return { ok: false, changed: false, snapshot: base, reason: 'invalid', error: String((e as Error)?.message || e) }; }
        if (!changed) { return { ok: true, changed: false, baseStamp: base.stamp, snapshot: base }; }
        try { opts?.beforeWrite?.(attempt); } catch { /* テストの口 */ }
        let data = next;
        let merged = false;
        const nowStamp = peekRelationsStamp(noteFolder);
        if (nowStamp !== base.stamp) {
            const now = readRelations(noteFolder);
            if (now.status === 'broken') { return { ok: false, changed: false, snapshot: now, reason: 'broken', error: now.error }; }
            const norm = Core.normalizeData(externalMerge.mergeRelationsData(base.data, next, now.data));
            if (!norm.ok) { return { ok: false, changed: false, snapshot: now, reason: 'invalid', error: String(norm.error) }; }
            data = norm.data;
            merged = true;
            // 重ねている間にまた書かれた → 最初から（最新を読んで変え直す）
            if (peekRelationsStamp(noteFolder) !== now.stamp) { continue; }
        }
        const text = serializeRelations(data);
        if (Buffer.byteLength(text, 'utf8') > RELATIONS_MAX_WRITE_BYTES) {
            return { ok: false, changed: false, snapshot: base, reason: 'too-large', error: 'too-large' };
        }
        try {
            writeFileAtomicSync(target, text, { fsync: true });
        } catch (e) {
            return { ok: false, changed: false, snapshot: base, reason: 'io', error: String((e as Error)?.message || e) };
        }
        return { ok: true, changed: true, merged, baseStamp: base.stamp, snapshot: { status: 'ok', data, text, stamp: stampOf(text) } };
    }
    return { ok: false, changed: false, snapshot: last, reason: 'conflict' };
}

// ────────────────────────────────────────────
// .out のノード（見つからない組の判定）
// ────────────────────────────────────────────

/** .out の id → note の直下の .out のパス（id が id として使えなければ null — 中間のファイルは外から書ける） */
export function outPathOf(noteFolder: string, outId: string): string | null {
    if (!Core.isSafeId(outId)) { return null; }
    return path.join(path.resolve(noteFolder), `${outId}.out`);
}

interface OutReadCache { mtimeMs: number; size: number; value: OutSummary | undefined }
const outCache = new Map<string, OutReadCache>();
const OUT_CACHE_MAX = 256;

/** .out の読んだもの（ツリーにあるノード・列・名前） */
export interface OutSummary {
    /** ツリーの順（rootIds → children）でたどれるノード（画面に出るもの — 値を出すときに使う） */
    nodeIds: Set<string>;
    /**
     * .out にあるノード全部（nodes の id — たどれないもの・深さの上限より深いものも）。見つからない組の判定（D5 — 30 日で消す）はこちら:
     * ノードが本当に無い（消した・切り取った）組だけを「見つからない」とする（画面に出ないだけのノードの組を消さない）
     */
    allIds: Set<string>;
    /** ノードの文字（MCP の値・Clean Unused Files の名前） */
    texts: Map<string, string>;
    columns: Array<Record<string, any>>;
    title: string;
}

/** ツリーの順（rootIds → children）でたどれるノード（画面に出るもの — outliner-dblink-host の flattenNodes と同じ数え方）と、ノード全部 */
function summarize(data: any): OutSummary {
    const all = data && data.nodes && typeof data.nodes === 'object' ? data.nodes : {};
    const map: Record<string, any> = Array.isArray(all) ? Object.fromEntries(all.filter((n: any) => n && typeof n.id === 'string').map((n: any) => [n.id, n])) : all;
    const nodeIds = new Set<string>();
    const texts = new Map<string, string>();
    const visit = (ids: unknown, depth: number): void => {
        if (!Array.isArray(ids) || depth > MAX_DEPTH) { return; }
        for (const raw of ids) {
            if (typeof raw !== 'string' || nodeIds.has(raw)) { continue; }
            const n = Object.prototype.hasOwnProperty.call(map, raw) ? map[raw] : null;
            if (!n || typeof n !== 'object') { continue; }
            nodeIds.add(raw);
            texts.set(raw, typeof n.text === 'string' ? n.text : '');
            visit(n.children, depth + 1);
        }
    };
    visit(data && data.rootIds, 0);
    const allIds = new Set<string>();
    for (const id of Object.keys(map)) { if (map[id] && typeof map[id] === 'object') { allIds.add(id); } }
    for (const id of nodeIds) { allIds.add(id); }
    const columns = Array.isArray(data && data.columns) ? data.columns.filter((c: any) => c && typeof c === 'object') : [];
    return { nodeIds, allIds, texts, columns, title: data && typeof data.title === 'string' ? data.title : '' };
}

/**
 * .out を読む（大きさと mtime が同じなら前に読んだもの — 組を確かめるたびに大きな .out を parse しない）。
 * null = .out が無い（ノードも無い）/ undefined = 読めない（壊れた・大きすぎる — 組は触らない）
 */
export function readOutSummary(outPath: string): OutSummary | null | undefined {
    const key = path.resolve(outPath);
    let st: fs.Stats;
    try { st = fs.statSync(key); } catch { outCache.delete(key); return null; }
    if (!st.isFile()) { return null; }
    const hit = outCache.get(key);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) { return hit.value; }
    let value: OutSummary | undefined;
    if (st.size > RELATIONS_MAX_OUT_BYTES) {
        value = undefined;
    } else {
        try { value = summarize(JSON.parse(fs.readFileSync(key, 'utf8'))); } catch { value = undefined; }
    }
    if (outCache.size >= OUT_CACHE_MAX) { outCache.clear(); }
    outCache.set(key, { mtimeMs: st.mtimeMs, size: st.size, value });
    return value;
}

/**
 * Core.markMissing / danglingPairs に渡す nodeSetOf（note の直下の <outId>.out にあるノード — allIds）。
 * .out の実体が無いとき: note の台帳（outline.note の items）にもその .out が無い = 本当に無い（ゴミ箱へ移した・別の note へ移した — null =
 * 全部見つからない）/ 台帳にはある・台帳が読めない = 分からない（undefined — 組は触らない。iCloud の「Mac のストレージを最適化」で
 * 置き換えられた・同期の途中・外したディスク）
 */
export function nodeSetResolver(noteFolder: string): (outId: string) => Set<string> | null | undefined {
    const memo = new Map<string, Set<string> | null | undefined>();
    let ledger: Record<string, any> | null | undefined;
    return (outId: string) => {
        if (memo.has(outId)) { return memo.get(outId); }
        const p = outPathOf(noteFolder, outId);
        const s = p ? readOutSummary(p) : undefined;
        let v: Set<string> | null | undefined;
        if (s === null) {
            if (ledger === undefined) { ledger = ledgerItems(noteFolder); }
            v = (ledger && !Object.prototype.hasOwnProperty.call(ledger, outId)) ? null : undefined;
        } else {
            v = s === undefined ? undefined : s.allIds;
        }
        memo.set(outId, v);
        return v;
    };
}

/**
 * D5: 見つからない組に missingSince を付け、戻った組から外し、30 日たった組を消す（中身が変わるときだけ書く）。
 * opts.relIds = この中のつながりだけ / opts.now = 今の時刻（テスト）。読めない .out が片側の組は触らない
 */
export function refreshMissingForNote(noteFolder: string, opts?: { relIds?: string[]; now?: number }): CommitResult {
    const snap = readRelations(noteFolder);
    if (snap.status !== 'ok' || Object.keys(snap.data.relations).length === 0) { return { ok: snap.status !== 'broken', changed: false, snapshot: snap }; }
    const setOf = nodeSetResolver(noteFolder);
    const probe = JSON.parse(JSON.stringify(snap.data));
    if (!Core.markMissing(probe, setOf, opts?.now, { relIds: opts?.relIds }).changed) { return { ok: true, changed: false, snapshot: snap }; }
    return commitRelations(noteFolder, (d) => Core.markMissing(d, setOf, opts?.now, { relIds: opts?.relIds }).changed);
}

// ────────────────────────────────────────────
// Clean Unused Files（見つからない組）
// ────────────────────────────────────────────

export interface DanglingSide { outId: string; columnId: string; title: string; columnName: string; exists: boolean }
export interface DanglingRelation {
    relId: string;
    a: DanglingSide;
    b: DanglingSide;
    pairs: RelationPair[];
}

/** .out の名前（台帳の題 → .out の title → id）。webview のダイアログ・足し直す列の名前（outline-relations-host の sideView）も同じ */
export function titleOfOut(noteFolder: string, outId: string, summary: OutSummary | null | undefined, ledger: Record<string, any> | null): string {
    const it = ledger && Object.prototype.hasOwnProperty.call(ledger, outId) ? ledger[outId] : null;
    if (it && typeof it.title === 'string' && it.title) { return it.title; }
    if (summary && summary.title) { return summary.title; }
    return outId;
}

/** note の台帳（outline.note）の items。読めない・無い = null */
export function ledgerItems(noteFolder: string): Record<string, any> | null {
    try {
        const s = JSON.parse(fs.readFileSync(path.join(noteFolder, 'outline.note'), 'utf8'));
        return s && s.items && typeof s.items === 'object' ? s.items : null;
    } catch { return null; }
}

/**
 * 今見つからない組（見つからなくなってからの長さに関わらず — Clean Unused Files に出してその場で消せる。D5）。
 * 中間のファイルが壊れていれば { status: 'broken' }（数えない — 消さない）
 */
export function findDanglingPairs(noteFolder: string): { status: RelationsStatus; relations: DanglingRelation[]; error?: string } {
    const snap = readRelations(noteFolder);
    if (snap.status === 'broken') { return { status: 'broken', relations: [], error: snap.error }; }
    const setOf = nodeSetResolver(noteFolder);
    const ledger = ledgerItems(noteFolder);
    const out: DanglingRelation[] = [];
    for (const d of Core.danglingPairs(snap.data, setOf) as Array<{ relId: string; pairs: RelationPair[] }>) {
        const rel = snap.data.relations[d.relId];
        const side = (s: RelationSide): DanglingSide => {
            const p = outPathOf(noteFolder, s.outId);
            const sum = p ? readOutSummary(p) : undefined;
            const col = sum ? sum.columns.find((c) => c.id === s.columnId) : undefined;
            return { outId: s.outId, columnId: s.columnId, title: titleOfOut(noteFolder, s.outId, sum, ledger), columnName: col && typeof col.name === 'string' ? col.name : '', exists: !!sum };
        };
        out.push({ relId: d.relId, a: side(rel.a), b: side(rel.b), pairs: d.pairs });
    }
    return { status: snap.status, relations: out };
}

/** Clean Unused Files で一覧に出して選んだもの: つながりと、そのとき出した組（a・b） */
export interface DanglingPick { relId: string; pairs: Array<{ a: string; b: string }> }

/**
 * Clean Unused Files で選んだ見つからない組を消す（GEN-3 と同じ）: 消すのは「一覧に出した組」で「消す直前に数え直しても見つからない組」
 * だけ（一覧を出してから受け入れるまでに見つからなくなった組 — ほかの画面で消したばかりの行等 — は、見せていないので消さない。その間に
 * 戻った組も消さない）。{ ok, removed: 消した組の数 }
 */
export function removeDanglingPairs(noteFolder: string, picks: DanglingPick[]): { ok: boolean; removed: number; reason?: string } {
    let removed = 0;
    const listed = new Map<string, Set<string>>();
    for (const pk of Array.isArray(picks) ? picks : []) {
        if (!pk || typeof pk.relId !== 'string' || !Array.isArray(pk.pairs)) { continue; }
        const set = listed.get(pk.relId) ?? new Set<string>();
        for (const p of pk.pairs) { if (p && typeof p.a === 'string' && typeof p.b === 'string') { set.add(Core.pairKey(p.a, p.b)); } }
        listed.set(pk.relId, set);
    }
    if (listed.size === 0) { return { ok: true, removed: 0 }; }
    const setOf = nodeSetResolver(noteFolder);
    const r = commitRelations(noteFolder, (d) => {
        removed = 0;
        const dangling = Core.danglingPairs(d, setOf) as Array<{ relId: string; pairs: RelationPair[] }>;
        const ops: Array<{ op: 'remove'; rel: string; a: string; b: string }> = [];
        for (const x of dangling) {
            const keys = listed.get(x.relId);
            if (!keys) { continue; }
            for (const p of x.pairs) { if (keys.has(Core.pairKey(p.a, p.b))) { ops.push({ op: 'remove', rel: x.relId, a: p.a, b: p.b }); } }
        }
        removed = Core.applyOps(d, ops).changed;
        return removed > 0;
    });
    return { ok: r.ok, removed: r.ok ? removed : 0, ...(r.ok ? {} : { reason: r.reason }) };
}

// ────────────────────────────────────────────
// D6: 写した .out の列はつながりの切れた列
// ────────────────────────────────────────────

/**
 * .out を写したとき（ツリー・MCP の Duplicate = duplicateOutEntity・別の note への移動 = moveFileItemToOtherNote）、写した先の
 * DB リンク列をつながりの切れた列にする（D6 — 組は写さない）: つながりの id と side を外す。列そのもの（名前・幅・表示しない）は残す。
 * 古い形の列（target とセルの id — rc.14〜17。開くまで移らないので、セルがそのつながりの唯一の写し）:
 *  - 複製（opts.move なし）: target とセルの id を外す（元が残る。開いたときに移すと、写した先にも組ができてしまう — D6 / D7）
 *  - 別の note への移動（opts.move）: 残す（元はゴミ箱へ行くので、外すと DB リンクが黙って消える）。自分自身を指す列（target が元の
 *    .out 自身の In-App リンク）だけ移した先の .out のリンクへ付け替える（前の版の retargetSelfDbLinkColumns と同じ）。移した先の note で
 *    開けば D7 が移し、相手が同じ note に無ければ古い形のまま読むだけ
 * data を書き換えたら true
 */
export function disconnectCopiedDbLinkColumns(
    data: unknown,
    opts?: { move?: { from: { noteFolder: string; outId: string }; to: { noteFolder: string; outId: string } } },
): boolean {
    const d: any = data;
    if (!d || typeof d !== 'object' || !Array.isArray(d.columns)) { return false; }
    let changed = false;
    const legacyIds: string[] = [];
    const move = opts && opts.move ? opts.move : null;
    const fromNote = move ? path.basename(path.resolve(move.from.noteFolder)) : '';
    const toUrl = move ? InAppLink.buildOutLink(path.basename(path.resolve(move.to.noteFolder)), move.to.outId) : '';
    for (const col of d.columns) {
        if (!col || typeof col !== 'object' || col.type !== 'dblink') { continue; }
        if (Core.isLegacyColumn(col)) {
            if (move) {
                let p: any = null;
                try { p = InAppLink.parseFractalLink(String(col.target)); } catch { p = null; }
                if (p && p.outFileId === move.from.outId && p.noteFolderName === fromNote && !p.nodeId && !p.pageId && col.target !== toUrl) { col.target = toUrl; changed = true; }
                continue;
            }
            legacyIds.push(String(col.id)); delete col.target; changed = true;
        }
        if (col.relation !== undefined) { delete col.relation; changed = true; }
        if (col.side !== undefined) { delete col.side; changed = true; }
    }
    if (legacyIds.length && d.nodes && typeof d.nodes === 'object') {
        for (const n of Object.values<any>(d.nodes)) {
            if (!n || typeof n !== 'object' || !n.columnValues || typeof n.columnValues !== 'object') { continue; }
            for (const id of legacyIds) { if (id in n.columnValues) { delete n.columnValues[id]; } }
        }
    }
    return changed;
}

// ────────────────────────────────────────────
// MCP（fractal_get）: .out の DB リンクの値
// ────────────────────────────────────────────

export type DbLinkColumnState = 'connected' | 'disconnected' | 'legacy' | 'unreadable';
export interface DbLinkColumnView {
    id: string;
    name: string;
    hidden?: true;
    state: DbLinkColumnState;
    relation?: string;
    side?: 'a' | 'b';
    /** 相手の .out（つながりのある列・古い形で相手が分かる列） */
    other?: { outId: string; absPath: string; title: string; exists: boolean };
    /** 古い形の列で、相手（target の In-App リンク）が登録した note のどこにも解けない（値は出せない — 「つながりが無い」とは言わない） */
    unresolved?: true;
}
export interface DbLinkView {
    /** 中間のファイルの状態（broken = 壊れて読めない — つながりのある列は unreadable） */
    relationsStatus: RelationsStatus;
    columns: DbLinkColumnView[];
    /** 列の id → この .out のノード id → 相手のノード [{ id, text }]（画面と同じく、見つからない相手は出さない） */
    values: Record<string, Record<string, Array<{ id: string; text: string }>>>;
}

/**
 * MCP の fractal_get が .out の DB リンクの値を返す（D8）。つながりの値は中間のファイルから、画面と同じ正典（Core.columnState・
 * valuesForSide）で引く。見つからない組（どちらかのノードが無い）は出さない（画面と同じ — D5）。古い形の列はセルの id を相手から引く
 * （opts.resolveLegacyTarget = target の In-App リンク → 相手の .out のパス。正典 resolveCanvasLinkTargetPath を呼ぶ側が渡す）。
 * outData = 読んだ .out（JSON.parse 済み）
 */
export function dbLinkViewOfOut(
    noteFolder: string | null,
    outPath: string,
    outData: any,
    opts?: { resolveLegacyTarget?: (url: string) => string | null },
): DbLinkView | null {
    const cols = Array.isArray(outData && outData.columns) ? outData.columns.filter((c: any) => c && typeof c === 'object' && c.type === 'dblink') : [];
    if (cols.length === 0) { return null; }
    const selfId = path.basename(outPath).replace(/\.out$/i, '');
    const selfSum = summarize(outData);
    const snap: RelationsSnapshot = noteFolder ? readRelations(noteFolder) : { status: 'absent', data: emptyRelations(), text: null, stamp: 'absent' };
    const ledger = noteFolder ? ledgerItems(noteFolder) : null;
    const view: DbLinkView = { relationsStatus: snap.status, columns: [], values: {} };
    const summaryOf = (p: string | null): OutSummary | null | undefined => {
        if (!p) { return undefined; }
        return path.resolve(p) === path.resolve(outPath) ? selfSum : readOutSummary(p);
    };
    const firstLine = (s: string) => { const t = String(s || '').split('\n')[0]; return t.length > 200 ? t.slice(0, 199) + '…' : t; };
    for (const col of cols) {
        const base: DbLinkColumnView = { id: String(col.id), name: typeof col.name === 'string' ? col.name : '', state: 'disconnected', ...(col.hidden ? { hidden: true as const } : {}) };
        const legacy = Core.isLegacyColumn(col);
        if (!legacy && snap.status === 'broken' && typeof col.relation === 'string') {
            view.columns.push({ ...base, state: 'unreadable', relation: col.relation, ...(Core.isSide(col.side) ? { side: col.side } : {}) });
            continue;
        }
        const state = Core.columnState(col, selfId, snap.data) as string;
        if (state === 'connected') {
            const rel = snap.data.relations[col.relation];
            const side = col.side as 'a' | 'b';
            const other = rel[Core.otherSide(side) as 'a' | 'b'];
            const otherPath = noteFolder ? outPathOf(noteFolder, other.outId) : null;
            const otherSum = summaryOf(otherPath);
            view.columns.push({
                ...base, state: 'connected', relation: col.relation, side,
                other: { outId: other.outId, absPath: otherPath || '', title: noteFolder ? titleOfOut(noteFolder, other.outId, otherSum, ledger) : other.outId, exists: !!otherSum },
            });
            const vals = Core.valuesForSide(rel, side) as Record<string, string[]>;
            const byNode: Record<string, Array<{ id: string; text: string }>> = {};
            for (const nodeId of Object.keys(vals)) {
                if (!selfSum.nodeIds.has(nodeId)) { continue; }
                const list = vals[nodeId].filter((id) => !!otherSum && otherSum.nodeIds.has(id)).map((id) => ({ id, text: firstLine(otherSum ? otherSum.texts.get(id) || '' : '') }));
                if (list.length) { byNode[nodeId] = list; }
            }
            view.values[base.id] = byNode;
            continue;
        }
        if (legacy) {
            const tp = opts?.resolveLegacyTarget ? opts.resolveLegacyTarget(String(col.target)) : null;
            const otherSum = summaryOf(tp);
            let outId = '';
            try { const p = InAppLink.parseFractalLink(String(col.target)); outId = p && p.outFileId ? String(p.outFileId) : ''; } catch { outId = ''; }
            view.columns.push({ ...base, state: 'legacy', ...(tp ? { other: { outId, absPath: tp, title: otherSum && otherSum.title ? otherSum.title : outId, exists: !!otherSum } } : { unresolved: true as const }) });
            const byNode: Record<string, Array<{ id: string; text: string }>> = {};
            const nodes = outData && outData.nodes && typeof outData.nodes === 'object' ? outData.nodes : {};
            for (const nodeId of Object.keys(nodes)) {
                const v = nodes[nodeId] && nodes[nodeId].columnValues ? nodes[nodeId].columnValues[base.id] : undefined;
                if (!Array.isArray(v) || !selfSum.nodeIds.has(nodeId)) { continue; }
                const list = v.filter((id: unknown): id is string => typeof id === 'string' && !!otherSum && otherSum.nodeIds.has(id))
                    .map((id: string) => ({ id, text: firstLine(otherSum ? otherSum.texts.get(id) || '' : '') }));
                if (list.length) { byNode[nodeId] = list; }
            }
            view.values[base.id] = byNode;
            continue;
        }
        view.columns.push(base);
    }
    return view;
}
