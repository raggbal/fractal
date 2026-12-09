/**
 * case-only-rename — 大文字小文字（と NFC / NFD）だけを変える名前の付け直し（spec 20261208-1354-fv-case-only-rename D1）。
 *
 * 大文字小文字を区別しない場所（macOS の APFS・Windows の NTFS など）では、Memo.md → memo.md の新しい名前が元の項目そのものに
 * 当たる（existsSync が true）。linkedfd のフォルダビューの rename はこれを「同じ名前がもうある」と断っていた。
 *
 * - classifyRenameTarget: 新しい名前が 'free'（何も無い）/ 'alias'（元の項目そのもの — 綴りが大文字小文字・NFC / NFD だけ違う）/
 *   'taken'（別の実体がある）のどれか。空きは lstat で見る（壊れた symlink も「ある」 — L-20261207-symlink-dest-write）
 * - renameThroughFreeName: 'alias' のとき、同じフォルダの空いている一時の名前を経由して 2 回 rename する（同じ項目を指す名前への
 *   1 回の rename は、FS によっては何もしないで成功する — POSIX の rename は「同じファイルなら何もしない」）。2 回目が失敗したら
 *   元の名前に戻す（一時の名前のまま残さない）
 *
 * 大文字小文字を区別する場所（Linux など）では新しい名前に何も無い（'free'）ので、呼び出し側は今までどおり 1 回 rename する。
 * 呼ぶのは linkedfd のフォルダビューの rename（folderViewRename）だけ。note のツリーの rename は title を変えるだけで
 * ファイル名を変えない（md・.out・.canvas は id の名前）ので、ここを通らない。
 */
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';

export type RenameTargetKind = 'free' | 'alias' | 'taken';

/** 項目の実体（lstat の dev / ino。symlink はたどらない — symlink は自分の inode を持つ） */
export interface EntryIdentity { dev: bigint; ino: bigint; }

/** classifyRenameTarget が見たもの。decideRenameTarget はこれだけで決める（この FS では作れない状態もテストから渡せる） */
export interface RenameTargetProbe {
    /** 元の名前（フォルダビューの一覧 = readdir の名前） */
    srcName: string;
    /** 新しい名前 */
    dstName: string;
    /** 2 つの名前の親が同じフォルダ（realpath が同じ） */
    sameParent: boolean;
    /** 元の名前で当たる項目（無ければ null） */
    src: EntryIdentity | null;
    /** 新しい名前で当たる項目（無ければ null） */
    dst: EntryIdentity | null;
    /** 親フォルダの中の名前（readdir。読めなければ null） */
    dirNames: string[] | null;
}

/** 大文字小文字・NFC / NFD を同じと見る比較のための形（FS の比べ方と完全には一致しない — 一致しない名前は 'taken' 側に倒れる） */
export function foldEntryName(name: string): string {
    return name.normalize('NFC').toUpperCase().toLowerCase().normalize('NFC');
}

/**
 * 新しい名前の状態を決める。'alias' は次の全部が成り立つときだけ:
 * 新しい名前で何かに当たる・親が同じフォルダ・2 つの綴りが大文字小文字（と NFC / NFD）だけ違う・lstat の dev / ino が同じ・
 * 親の中に 2 つの綴りがそのまま並んでいない（並んでいれば別々の項目 = 大文字小文字を区別する場所のハードリンク。片方へ rename すると
 * 「同じファイルなら何もしない」で一時の名前が残る）。srcName と dstName が同じときは呼ばない（呼び出し側の no-op）
 */
export function decideRenameTarget(p: RenameTargetProbe): RenameTargetKind {
    if (!p.dst) { return 'free'; }
    if (!p.src || !p.sameParent) { return 'taken'; }
    if (p.srcName === p.dstName || foldEntryName(p.srcName) !== foldEntryName(p.dstName)) { return 'taken'; }
    if (p.src.dev !== p.dst.dev || p.src.ino !== p.dst.ino) { return 'taken'; }
    if (!p.dirNames || (p.dirNames.includes(p.srcName) && p.dirNames.includes(p.dstName))) { return 'taken'; }
    return 'alias';
}

function identityOf(p: string): EntryIdentity | null {
    try {
        const st = fs.lstatSync(p, { bigint: true });
        return { dev: st.dev, ino: st.ino };
    } catch {
        return null;
    }
}

function realDirOf(dir: string): string | null {
    try { return fs.realpathSync(dir); } catch { return null; }
}

/** absSrc を absDst へ付け直すときの、新しい名前の状態（clamp 済みの絶対パスを渡す） */
export function classifyRenameTarget(absSrc: string, absDst: string): RenameTargetKind {
    const dst = identityOf(absDst);
    if (!dst) { return 'free'; }
    const srcDir = path.dirname(absSrc);
    const realSrcDir = realDirOf(srcDir);
    let dirNames: string[] | null;
    try { dirNames = fs.readdirSync(srcDir); } catch { dirNames = null; }
    return decideRenameTarget({
        srcName: path.basename(absSrc),
        dstName: path.basename(absDst),
        sameParent: realSrcDir !== null && realSrcDir === realDirOf(path.dirname(absDst)),
        src: identityOf(absSrc),
        dst,
        dirNames,
    });
}

/** 一時の名前の印（名前を見れば Fractal の付け直しの途中だと分かる） */
const TEMP_TAG = 'fractal-rename';
/** 1 つの名前の長さの上限（APFS・ext4 は UTF-8 で 255 バイト。NTFS は UTF-16 で 255 — UTF-8 で数える方が厳しい） */
const NAME_MAX_BYTES = 255;

/**
 * 同じフォルダの空いている一時の名前（lstat で空きを見る）。元の名前を前に付ける（残ったときに何の名前か分かる）が、長すぎるときは
 * 付けない。見えない名前（. で始まる）にはしない — 戻せずに残ったとき、フォルダビュー・Finder で見つけられるように。見つからなければ null
 */
function freeTempPathIn(dir: string, srcName: string): string | null {
    for (let i = 0; i < 16; i++) {
        const tag = `${TEMP_TAG}-${crypto.randomBytes(4).toString('hex')}`;
        const withName = `${srcName}.${tag}`;
        const p = path.join(dir, Buffer.byteLength(withName, 'utf8') <= NAME_MAX_BYTES ? withName : tag);
        if (!identityOf(p)) { return p; }
    }
    return null;
}

export interface ThroughFreeNameResult {
    ok: boolean;
    /** 失敗の理由（ok: false のとき） */
    error?: unknown;
    /** 元の名前にも戻せず、一時の名前のまま残った（その絶対パス）。ok: false のときだけ。無ければ元の名前のまま */
    strandedAt?: string;
}

/**
 * 'alias' の付け直し: absSrc → 空いている一時の名前 → absDst の 2 回の rename（同じフォルダの中）。
 * 1 回目が失敗したら何も変わっていない。2 回目が失敗したら元の名前に戻す。戻せなかったときだけ strandedAt に今の場所を返す。
 * 2 回の rename の間に新しい名前・元の名前に別の実体ができていたら、それを上書きしない（rename はファイルを黙って置き換える）。
 * renameFs は呼び出し側の rename（フォルダビューは deps.renameFs = fs.renameSync。テストは失敗を差し込む）
 */
export function renameThroughFreeName(
    absSrc: string,
    absDst: string,
    renameFs: (from: string, to: string) => void
): ThroughFreeNameResult {
    const tmp = freeTempPathIn(path.dirname(absSrc), path.basename(absSrc));
    if (!tmp) { return { ok: false, error: new Error('no free temporary name') }; }
    try {
        renameFs(absSrc, tmp);
    } catch (e) {
        return { ok: false, error: e };
    }
    let error: unknown;
    try {
        if (identityOf(absDst)) { throw new Error(`${path.basename(absDst)} appeared while renaming`); }
        renameFs(tmp, absDst);
        return { ok: true };
    } catch (e) {
        error = e;
    }
    try {
        if (identityOf(absSrc)) { throw new Error(`${path.basename(absSrc)} appeared while renaming`); }
        renameFs(tmp, absSrc);
        return { ok: false, error };
    } catch {
        return { ok: false, error, strandedAt: tmp };
    }
}
