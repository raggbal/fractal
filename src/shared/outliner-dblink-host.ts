/**
 * outliner-dblink-host — Database Mode の DB リンク列（spec 20261207-1302-outliner-db-link）の host 側の正典。
 *
 * vscode 非依存（Notes の message handler・VS Code 単体の .out の custom editor・unit テストが同じ関数を呼ぶ）。
 * - listDbLinkCandidates: 列を作るときの相手の候補 = その note のツリーの順の .out のうち、In-App リンクが同じファイルに解けて
 *   .out として読めそうなもの（参照が切れていないもの — 中身は parse しない: 先頭・末尾の形と大きさ）。頼んだ outliner 自身も出す
 *   （self — 同じファイルの別のノードを選べる）
 * - resolveDbLinkTargets: 列の相手（In-App リンク）を引き、ノードの一覧（id・文字・深さ = ツリーの順に平らにしたもの）と
 *   中身の stamp（hash）を返す（D5）。webview が覚えた stamp と同じなら一覧を送らない（unchanged）。頼んだ outliner 自身が
 *   相手なら一覧を送らない（self — webview は画面の model を引く）。相手が無い・読めない = missing（webview は「見つかりません」を
 *   出し、セルの id は残す — D2）
 * - dbLinkUrlOf: note の中の .out の In-App リンク（watcher が変わった .out を webview に知らせるとき）
 *
 * セルには node の id だけを持つ（D1）— ここは読み取りだけで、outline.note も .out も書かない。
 * リンクの解き方は開くときと同じ（登録した全一覧の和集合の note の名前 → <note>/<outId>.out — 20261026-1555#D10。
 * 正典 resolveCanvasLinkTargetPath）。
 */
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { canonicalPath } from './linkedfd-boundary';
import { resolveCanvasLinkTargetPath } from './notes-canvas-host';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const InAppLink = require('./inapp-link-utils');

/** 相手の .out の大きさの上限（20,000 ノードでおよそ 4MB。超えたものは読まない = missing 'too-large' — host を止めない） */
export const DBLINK_MAX_TARGET_BYTES = 16 * 1024 * 1024;
/** 1 つの相手から送るノードの上限（超えた分は送らない — truncated。webview はその id を「見つかりません」と出す） */
export const DBLINK_MAX_NODES = 100000;
/** ノードの文字は先頭のこれだけを送る（セルと候補の表示・絞り込みに足りる長さ。長い本文で message を太らせない） */
export const DBLINK_MAX_TEXT_CHARS = 400;
/** 1 回に引く相手の数の上限（1 つの表の DB リンク列の数。webview の不具合で host を止めない） */
export const DBLINK_MAX_TARGETS = 64;
/** 候補の上限（note の .out の数。超えた分はツリーの順で後ろのものを出さない） */
export const DBLINK_MAX_CANDIDATES = 2000;
/** ツリーの深さの上限（輪になった・深すぎる .out の番人） */
const MAX_DEPTH = 200;

export interface DbLinkTargetNode {
    id: string;
    /** node.text の先頭（マーカーはそのまま — 表示の形にするのは webview の stripInlineMarkers） */
    text: string;
    /** ツリーの深さ（rootIds の node = 0）。並びはツリーの順（rootIds → children） */
    depth: number;
}

export type DbLinkMissingReason = 'invalid-link' | 'not-found' | 'unreadable' | 'too-large';

export interface DbLinkTargetResult {
    url: string;
    /** 相手が無い・読めない（webview は「見つかりません」と出し、セルの id は残す — D2） */
    missing: boolean;
    reason?: DbLinkMissingReason;
    /** 相手は頼んだ outliner 自身（一覧は送らない — webview が画面の model を引く） */
    self?: boolean;
    /** 相手の中身の hash（webview が相手ごとに覚える鍵 — D5） */
    stamp?: string;
    /** 渡された stamp と同じ（一覧は送らない — webview は覚えたものを使い続ける） */
    unchanged?: boolean;
    /** 相手の名前（.out の title → id） */
    title?: string;
    nodes?: DbLinkTargetNode[];
    /** DBLINK_MAX_NODES を超えたので後ろのノードを送っていない */
    truncated?: boolean;
}

export interface DbLinkCandidate {
    /** 列の target に書く In-App リンク（fractal://note/{folder}/{outId}） */
    url: string;
    title: string;
    /** 頼んだ outliner 自身 */
    self: boolean;
}

/** 同じファイルか（文字のまま → Windows は大文字小文字を区別しない → symlink を解いて）。notes-canvas-host の sameFilePath と同じ比べ方 */
function samePath(a: string, b: string): boolean {
    const ra = path.resolve(a);
    const rb = path.resolve(b);
    if (ra === rb) { return true; }
    const key = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p);
    if (key(ra) === key(rb)) { return true; }
    return key(canonicalPath(ra)) === key(canonicalPath(rb));
}

/** In-App リンクが .out そのもの（fractal://note/{folder}/{outId} — node・page・md・file・canvas のリンクでない）なら outId */
function outIdOfLink(url: string): string | null {
    let p: any = null;
    try { p = InAppLink.parseFractalLink(String(url)); } catch { p = null; }
    if (!p || !p.outFileId || p.nodeId || p.pageId || p.mdFileId || p.fileId || p.canvasId) { return null; }
    const id = String(p.outFileId);
    return /[/\\]/.test(id) ? null : id;
}

type ReadError = { error: 'not-found' | 'unreadable' | 'too-large' };

/** .out の文字（大きさの上限まで）。parse はしない（stamp を比べて同じなら parse せずに答える — 確かめ直しで host を止めない） */
function readOutText(p: string): { text: string } | ReadError {
    let st: fs.Stats;
    try { st = fs.statSync(p); } catch { return { error: 'not-found' }; }
    if (!st.isFile()) { return { error: 'not-found' }; }
    if (st.size > DBLINK_MAX_TARGET_BYTES) { return { error: 'too-large' }; }
    try { return { text: fs.readFileSync(p, 'utf8') }; } catch { return { error: 'unreadable' }; }
}

/** .out の中身（nodes が object の JSON）。形が違えば unreadable */
function parseOut(text: string): { data: any } | ReadError {
    let data: any = null;
    try { data = JSON.parse(text); } catch { data = null; }
    if (!data || typeof data !== 'object' || Array.isArray(data) || !data.nodes || typeof data.nodes !== 'object' || Array.isArray(data.nodes)) {
        return { error: 'unreadable' };
    }
    return { data };
}

/**
 * 候補の .out が .out として読めそうか。中身は parse しない（先頭が '{'・末尾が '}' か、大きさの上限の中か — 列を作るたびに
 * note の .out を全部読んで parse すると、大きな note で host が止まる）。それでも壊れていたものは、列を描くときに
 * resolveDbLinkTargets が「見つかりません」を出す（D2）
 */
function looksLikeOut(p: string): boolean {
    let fd: number | null = null;
    try {
        const st = fs.statSync(p);
        if (!st.isFile() || st.size < 2 || st.size > DBLINK_MAX_TARGET_BYTES) { return false; }
        const n = Math.min(256, st.size);
        const head = Buffer.alloc(n);
        const tail = Buffer.alloc(n);
        fd = fs.openSync(p, 'r');
        fs.readSync(fd, head, 0, n, 0);
        fs.readSync(fd, tail, 0, n, st.size - n);
        return head.toString('utf8').replace(/^\uFEFF/, '').trimStart().startsWith('{') && tail.toString('utf8').trimEnd().endsWith('}');
    } catch {
        return false;
    } finally {
        if (fd !== null) { try { fs.closeSync(fd); } catch { /* 閉じられなくても答えは同じ */ } }
    }
}

function stampOf(text: string): string {
    return crypto.createHash('sha1').update(text).digest('hex');
}

/** ツリーの順（rootIds → children）に平らにしたノード。木から外れた node（画面に出ないもの）は出さない */
function flattenNodes(data: any): { nodes: DbLinkTargetNode[]; truncated: boolean } {
    const all = data.nodes as Record<string, any>;
    const out: DbLinkTargetNode[] = [];
    const seen = new Set<string>();
    let truncated = false;
    const visit = (ids: unknown, depth: number): void => {
        if (!Array.isArray(ids) || depth > MAX_DEPTH) { return; }
        for (const raw of ids) {
            if (typeof raw !== 'string' || seen.has(raw)) { continue; }
            const n = Object.prototype.hasOwnProperty.call(all, raw) ? all[raw] : null;
            if (!n || typeof n !== 'object') { continue; }
            if (out.length >= DBLINK_MAX_NODES) { truncated = true; return; }
            seen.add(raw);
            const text = typeof n.text === 'string' ? n.text : '';
            out.push({ id: raw, text: text.length > DBLINK_MAX_TEXT_CHARS ? text.slice(0, DBLINK_MAX_TEXT_CHARS) : text, depth });
            visit(n.children, depth + 1);
            if (truncated) { return; }
        }
    };
    visit(data.rootIds, 0);
    return { nodes: out, truncated };
}

function titleOf(data: any, outId: string): string {
    return (data && typeof data.title === 'string' && data.title) ? data.title : outId;
}

/**
 * D1 / D2 / D5: 列の相手（In-App リンク）を引く。urls と同じ順で返す（同じリンクが重なっていても 1 つずつ）。
 * - folders: リンクを解く note（登録した全一覧の和集合 — 開くときと同じ）
 * - opts.known: webview が覚えている相手ごとの stamp。今の中身と同じなら unchanged（一覧を送らない）
 * - opts.selfPath: 頼んだ outliner の .out（相手が自分自身なら self — 一覧を送らない）
 */
export function resolveDbLinkTargets(
    folders: string[],
    urls: unknown[],
    opts?: { known?: Record<string, unknown> | null; selfPath?: string | null },
): DbLinkTargetResult[] {
    const known = (opts && opts.known && typeof opts.known === 'object') ? opts.known : {};
    const selfPath = opts && typeof opts.selfPath === 'string' && opts.selfPath ? opts.selfPath : null;
    const list = Array.isArray(urls) ? urls.slice(0, DBLINK_MAX_TARGETS) : [];
    return list.map((raw): DbLinkTargetResult => {
        const url = String(raw || '');
        const outId = outIdOfLink(url);
        if (!outId) { return { url, missing: true, reason: 'invalid-link' }; }
        let target: { filePath: string } | null = null;
        try { target = resolveCanvasLinkTargetPath(folders, url); } catch { target = null; }
        if (!target) { return { url, missing: true, reason: 'not-found' }; }
        if (selfPath && samePath(target.filePath, selfPath)) {
            // 自分自身: 画面の model が正（保存を待たない）。名前も webview が持っている
            return { url, missing: false, self: true };
        }
        const t = readOutText(target.filePath);
        if ('error' in t) { return { url, missing: true, reason: t.error }; }
        const stamp = stampOf(t.text);
        // 覚えた stamp と同じ = webview が前に受け取った（読めた）中身と同じ文字: parse せずに「同じ」とだけ答える（名前も webview が持っている）
        if (typeof known[url] === 'string' && known[url] === stamp) {
            return { url, missing: false, stamp, unchanged: true };
        }
        const r = parseOut(t.text);
        if ('error' in r) { return { url, missing: true, reason: r.error }; }
        const title = titleOf(r.data, outId);
        const flat = flattenNodes(r.data);
        const res: DbLinkTargetResult = { url, missing: false, stamp, title, nodes: flat.nodes };
        if (flat.truncated) { res.truncated = true; }
        return res;
    });
}

/** 台帳の項目が .out か（ext の省略は .out — 後方互換） */
function isOutItem(it: any): boolean {
    return !!it && typeof it === 'object' && it.type === 'file' && (it.ext === undefined || it.ext === null || it.ext === 'out');
}

/**
 * 列を作るときの相手の候補（D1 の「note の中のアウトライナー（参照が切れていないもの）」）。noteFolder のツリーの順
 * （rootIds → フォルダの childIds）の .out のうち、
 *   - In-App リンク（fractal://note/<note の名前>/<id>）が folders で同じファイルに解ける（同じ名前のほかの note に取られない）
 *   - .out として読めそう（先頭が '{'・末尾が '}'・大きさの上限の中 — looksLikeOut。途中で切れた・大きすぎるものは出さない）
 * ものだけを返す。selfPath（頼んだ outliner）も self:true で出す。opts.structure を渡せばそれを台帳として使う（Notes は
 * NotesFileManager の今の構造）。読み取りだけ（outline.note は書かない）。上限は DBLINK_MAX_CANDIDATES 件
 */
export function listDbLinkCandidates(
    noteFolder: string,
    folders: string[],
    opts?: { structure?: unknown; selfPath?: string | null },
): DbLinkCandidate[] {
    const root = path.resolve(noteFolder);
    const folderName = path.basename(root);
    let s: any = opts && opts.structure && typeof opts.structure === 'object' ? opts.structure : null;
    if (!s) {
        try { s = JSON.parse(fs.readFileSync(path.join(root, 'outline.note'), 'utf8')); } catch { s = null; }
    }
    const items: Record<string, any> = s && s.items && typeof s.items === 'object' ? s.items : {};
    const selfPath = opts && typeof opts.selfPath === 'string' && opts.selfPath ? opts.selfPath : null;
    const out: DbLinkCandidate[] = [];
    const visited = new Set<string>();
    const walk = (ids: unknown, depth: number): void => {
        if (!Array.isArray(ids) || depth > MAX_DEPTH) { return; }
        for (const raw of ids) {
            if (out.length >= DBLINK_MAX_CANDIDATES) { return; }
            const id = String(raw);
            if (visited.has(id)) { continue; }
            visited.add(id);
            const it = Object.prototype.hasOwnProperty.call(items, id) ? items[id] : null;
            if (!it || typeof it !== 'object') { continue; }
            if (it.type === 'folder') { walk(it.childIds, depth + 1); continue; }
            if (!isOutItem(it) || /[/\\]/.test(id)) { continue; }
            const url = InAppLink.buildOutLink(folderName, id);
            let target: { filePath: string } | null = null;
            try { target = resolveCanvasLinkTargetPath(folders, url); } catch { target = null; }
            const outPath = path.join(root, `${id}.out`);
            if (!target || !samePath(target.filePath, outPath)) { continue; }
            if (!looksLikeOut(outPath)) { continue; }
            // 名前は台帳の title（ツリーの名前 — .out の title は保存のたびに台帳へ写る: syncOutTitleToTree）。無ければ id
            out.push({ url, title: (typeof it.title === 'string' && it.title) || id, self: !!selfPath && samePath(outPath, selfPath) });
        }
    };
    walk(s && s.rootIds, 0);
    return out;
}

/** outPath（.out）が直下にある登録した note のフォルダ（folders のどれか）。無ければ null（note の外の .out — 候補なし） */
export function noteFolderOfOut(folders: string[], outPath: string): string | null {
    const dir = path.dirname(path.resolve(outPath));
    return folders.find((f) => samePath(f, dir)) || null;
}

/** 列の相手（In-App リンク）の note のフォルダ（開くときと同じく folders から名前で引く）。リンクの形でない・無い note なら null */
export function dbLinkNoteFolderOf(folders: string[], url: string): string | null {
    if (!outIdOfLink(url)) { return null; }
    let p: any = null;
    try { p = InAppLink.parseFractalLink(String(url)); } catch { p = null; }
    if (!p) { return null; }
    return folders.find((f) => path.basename(f) === p.noteFolderName) || null;
}

/**
 * .out を写したとき（Duplicate・別の note への移動 — 写した .out の node の id は元と同じ）、自分自身を相手にした DB リンク列
 * （target が元の .out 自身の In-App リンク）を行き先の .out のリンクに付け替える（D4 の補い）。付け替えないと写した .out の列は
 * 元の .out を指したまま（元の文字を何の知らせもなく出し、選ぶと元のノードを指す。移動では元がゴミ箱へ行き全部「見つかりません」）。
 * ほかの相手の列・知らない種類の列はそのまま。セル（node の id）は変えない。data を書き換えたら true
 */
export function retargetSelfDbLinkColumns(
    data: unknown,
    from: { noteFolder: string; outId: string },
    to: { noteFolder: string; outId: string },
): boolean {
    const d: any = data;
    if (!d || typeof d !== 'object' || !Array.isArray(d.columns)) { return false; }
    const fromNote = path.basename(path.resolve(from.noteFolder));
    const toUrl = InAppLink.buildOutLink(path.basename(path.resolve(to.noteFolder)), to.outId);
    let changed = false;
    for (const col of d.columns) {
        if (!col || typeof col !== 'object' || col.type !== 'dblink' || typeof col.target !== 'string') { continue; }
        if (outIdOfLink(col.target) !== from.outId) { continue; }
        let p: any = null;
        try { p = InAppLink.parseFractalLink(col.target); } catch { p = null; }
        if (!p || p.noteFolderName !== fromNote) { continue; }
        if (col.target !== toUrl) { col.target = toUrl; changed = true; }
    }
    return changed;
}

/** note（noteFolder）の中の .out（outPath）の In-App リンク。note の直下の .out でなければ null */
export function dbLinkUrlOf(noteFolder: string, outPath: string): string | null {
    if (!/\.out$/i.test(outPath)) { return null; }
    if (!samePath(path.dirname(outPath), noteFolder)) { return null; }
    const id = path.basename(outPath).replace(/\.out$/i, '');
    if (!id || /[/\\]/.test(id)) { return null; }
    return InAppLink.buildOutLink(path.basename(path.resolve(noteFolder)), id);
}
