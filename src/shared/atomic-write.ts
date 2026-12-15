/**
 * atomic-write — ファイルを tmp + rename で書く正典（vscode 非依存。outline.note の台帳・outline.relations・相手の .out の列 —
 * spec 20261207-1323 CU-01 / 20261211-1033-db-relations-two-way）。
 *
 * - 読む側が truncate → write の途中（空・途中で切れた中身）を読まない。tmp は同じフォルダの隠しファイル
 *   `.<name>.tmp-<pid>-<時刻><乱数>`（候補・watcher の対象にならない。S3 の同期は isSyncExcluded が飛ばす — TMP_NAME_RE）
 * - 書く先が symlink のとき（rename するとリンクそのものを普通のファイルで置き換え、リンク先の実体が古いまま残る）・rename できない
 *   とき（Windows で開かれている等 — EPERM / EBUSY）は、そのまま書く（今までの台帳の書き方と同じ）
 * - opts.fsync = rename の前に tmp の中身をディスクへ（落ちたときに「rename だけ済んで中身が空」にならない）。あとでフォルダも
 *   （できる OS だけ — Windows はフォルダを開けないので飛ばす）
 * 書けなければ throw（呼ぶ側が 'io' 等にする）
 */
import * as fs from 'fs';
import * as path from 'path';

/** writeFileAtomicSync が作る tmp の名前（同期・後始末で飛ばす） */
export const TMP_NAME_RE = /^\..+\.tmp-\d+-[0-9a-z]+$/;

/**
 * 同期・plugin の一時の名前（隠しの `.fractal-sync-<16 進>.tmp`）: 同期が書きかけたファイル・Local Delete & Download の受け取りのフォルダ
 * （sync-engine の SYNC_TMP_RE — 中身ごと同期しない）と、plugin（MCP）がゴミ箱へ移す前に置く保留の名前（2026-12-16 見直し 1 — 全部通ってから
 * OS のゴミ箱へ）。後始末の数え方（note-references の census）も、note の直下のこの名前のフォルダは文書の置き場として読まない
 */
export const SYNC_TMP_NAME_RE = /^\.fractal-sync-[0-9a-f]+\.tmp$/;

function fsyncPath(p: string, flags: string): void {
    let fd: number | null = null;
    try {
        fd = fs.openSync(p, flags);
        fs.fsyncSync(fd);
    } catch { /* できない OS・ファイルシステム */ } finally {
        if (fd !== null) { try { fs.closeSync(fd); } catch { /* 閉じられなかった */ } }
    }
}

export function writeFileAtomicSync(target: string, data: string, opts?: { fsync?: boolean }): void {
    let st: fs.Stats | null = null;
    try { st = fs.lstatSync(target); } catch { st = null; }
    if (!st || !st.isSymbolicLink()) {
        const tmp = path.join(path.dirname(target), `.${path.basename(target)}.tmp-${process.pid}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`);
        try {
            fs.writeFileSync(tmp, data, { encoding: 'utf8', flag: 'wx' });
            if (st) { try { fs.chmodSync(tmp, st.mode & 0o7777); } catch { /* 権限はそのまま */ } }
            if (opts?.fsync) { fsyncPath(tmp, 'r+'); }
            fs.renameSync(tmp, target);
            if (opts?.fsync && process.platform !== 'win32') { fsyncPath(path.dirname(target), 'r'); }
            return;
        } catch {
            try { fs.unlinkSync(tmp); } catch { /* 作れなかった */ }
        }
    }
    fs.writeFileSync(target, data, 'utf8');
}
