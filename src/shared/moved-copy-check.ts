/**
 * moved-copy-check.ts — 動かした本体を完全に消す前に、移動先の写しを確かめる
 *
 * spec 20261207-1323-cleanup-reference-safety（2026-12-08 追記 — ユーザー確認「おすすめでいいです」）:
 * linkedfd の中の移動で、ゴミ箱が使えない環境では動かした本体（md・HTML・ファイル）を完全に消す（ADRL-FVR-2 / ADRL-0085）。
 * その前提「移動先にデータがある」を、消す直前に確かめる。どちらかが合わない・確かめられないなら消さない（元を残す）。
 *
 * (1) 別の実体: realpath（native — macOS・Windows は大文字小文字・NFC / NFD をディスクの形に直す）と dev / ino を比べる。
 *     大文字小文字だけ違う名前（APFS・NTFS）・symlink・hard link は同じ実体 = 「写し」は元そのもの（消すと何も残らない）
 * (2) 中身が同じ: 大きさと sha256（1 MiB ずつ読む — 大きいファイルも丸ごとメモリに載せない）。
 *     md・HTML の移動はリンクを書き換えて書くので、写しは元とバイトが違う。そのときは写す関数が「読んだ元」と
 *     「書いた写し」の大きさとハッシュを残し（BodyDigest — opt-in の受け皿）、今の元が読んだときのまま・今の写しが
 *     書いたときのままかを比べる（写したあとに元が書き換わった・写しが切れた / 書き換わった、を見つける）。
 *     残していなければバイトのコピー = 今の元と今の写しを比べる
 */
import * as crypto from 'crypto';
import * as fs from 'fs';

/** 中身の大きさ（バイト）と sha256（hex） */
export interface ContentDigest {
    size: number;
    sha256: string;
}

/**
 * 写す関数が埋める受け皿（opt-in）。source = 写すときに読んだ元、written = 写しに書いたもの。
 * リンクを書き換えて写したときだけ両方を入れる（バイトのままのコピーは入れない = 今の元と今の写しを比べる）
 */
export interface BodyDigest {
    source?: ContentDigest;
    written?: ContentDigest;
}

/** 動かした本体の、移動先に作った写し */
export interface MovedCopy {
    absPath: string;
    digest?: BodyDigest;
}

export type MovedCopyProblem = 'no-copy' | 'missing' | 'same-entity' | 'content-differs' | 'unreadable';
export type MovedCopyCheck = { ok: true } | { ok: false; reason: MovedCopyProblem };

export function digestBuffer(buf: Buffer): ContentDigest {
    return { size: buf.length, sha256: crypto.createHash('sha256').update(buf).digest('hex') };
}

const CHUNK = 1024 * 1024;

/** ファイルの大きさと sha256（1 MiB ずつ読む。読めなければ throw） */
export async function digestFile(abs: string): Promise<ContentDigest> {
    const hash = crypto.createHash('sha256');
    let size = 0;
    const fh = await fs.promises.open(abs, 'r');
    try {
        const buf = Buffer.allocUnsafe(CHUNK);
        for (;;) {
            const { bytesRead } = await fh.read(buf, 0, CHUNK, null);
            if (bytesRead === 0) { break; }
            hash.update(buf.subarray(0, bytesRead));
            size += bytesRead;
        }
    } finally {
        await fh.close();
    }
    return { size, sha256: hash.digest('hex') };
}

function realOf(p: string): string | null {
    try { return fs.realpathSync.native(p); } catch { /* native が使えない場所は JS 版で */ }
    try { return fs.realpathSync(p); } catch { return null; }
}

function sameDigest(a: ContentDigest, b: ContentDigest): boolean {
    return a.size === b.size && a.sha256 === b.sha256;
}

/**
 * 元（srcAbs）を完全に消してよいか: 移動先の写し（copy）が元と別の実体で、中身が元と同じか。
 * 写しが無い・読めない・確かめられないときも ok: false（消さない側に倒す）
 */
export async function verifyMovedCopy(srcAbs: string, copy: MovedCopy | null | undefined): Promise<MovedCopyCheck> {
    if (!copy || !copy.absPath) { return { ok: false, reason: 'no-copy' }; }
    let src: fs.BigIntStats;
    let dst: fs.BigIntStats;
    try { src = fs.statSync(srcAbs, { bigint: true }); } catch { return { ok: false, reason: 'unreadable' }; }
    try { dst = fs.statSync(copy.absPath, { bigint: true }); } catch { return { ok: false, reason: 'missing' }; }
    if (!dst.isFile()) { return { ok: false, reason: 'missing' }; }
    if (!src.isFile()) { return { ok: false, reason: 'unreadable' }; }
    // (1) 別の実体（stat は symlink の先を見る。ino が取れない FS で両方 0 なら同じ扱い = 消さない側）
    const srcReal = realOf(srcAbs);
    const dstReal = realOf(copy.absPath);
    if (!srcReal || !dstReal) { return { ok: false, reason: 'unreadable' }; }
    if (srcReal === dstReal || (src.dev === dst.dev && src.ino === dst.ino)) { return { ok: false, reason: 'same-entity' }; }
    // (2) 中身が同じ
    const rewritten = copy.digest && copy.digest.written && copy.digest.source
        ? { source: copy.digest.source, written: copy.digest.written } : null;
    if (rewritten) {
        if (Number(dst.size) !== rewritten.written.size || Number(src.size) !== rewritten.source.size) {
            return { ok: false, reason: 'content-differs' };
        }
    } else if (src.size !== dst.size) {
        return { ok: false, reason: 'content-differs' };
    }
    let dstNow: ContentDigest;
    let srcNow: ContentDigest;
    try {
        dstNow = await digestFile(copy.absPath);
        srcNow = await digestFile(srcAbs);
    } catch {
        return { ok: false, reason: 'unreadable' };
    }
    const same = rewritten
        ? sameDigest(dstNow, rewritten.written) && sameDigest(srcNow, rewritten.source)
        : sameDigest(dstNow, srcNow);
    return same ? { ok: true } : { ok: false, reason: 'content-differs' };
}
