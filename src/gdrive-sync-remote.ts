/**
 * gdrive-sync-remote.ts — 同期の相手としての Google Drive（sync-remote.ts の SyncRemote — spec 20261214-0000-gdrive-sync D3〜D5 / ADR-0020）
 *
 * 同期の決まり（3-way・基準・削除の止め方・競合の写し・取り直し）は共通の sync-engine のまま。Drive の決まりはここに閉じる:
 * - 場所 = マイドライブの `Fractal/<ノートのフォルダ名>/`（D4 — gdrive-layout.ts が作る）。relPath = その下のフォルダをたどった名前
 *   （一覧はフォルダをたどる — 1 回の検索で 30 個までのフォルダの中を見る）。基準の場所の印は `gdrive:<フォルダの id>`
 * - 版の印 = headRevisionId（中身を書くたびに変わる — 名前を変えただけでは変わらない）。md5 = md5Checksum（いつも中身の md5 —
 *   md5IsExact は true）
 * - Drive には条件付きの書き込みが無い（S3 の If-Match の代わり — D5）: 書く前に今の版を確かめ（違えば投げる — エンジンが取り直して混ぜ直す）、
 *   書いたあとに版の並びを見て、自分の版のすぐ前が確かめた版でなければ（確かめてから書くまでの間にほかの端末が書いた — その版は自分の版の
 *   下に埋もれた）、その版を先頭に戻してから投げる（エンジンが取り直して混ぜ直す — 消えるものは無い）。版の並びが取れない・自分の版が
 *   まだ見えない・先頭に戻せないときは、書いたものとして確かめた版（unverifiedSince）を返す — エンジンが基準に覚え、次の同期の初めに
 *   checkWrite で確かめて、埋もれた版があれば混ぜ直す（sync-engine の recoverUnverifiedWrites — 2026-12-14 のレビュー）
 * - 同じ名前のファイル・フォルダを Drive は作れる: 同じ relPath が 2 つ以上あれば、いちばん古いもの（作った時刻・同じなら id の順）を使う
 *   （どの端末も同じものを選ぶ）。まだ無い名前で作ったあとに同じ名前がほかにもあれば、こちらが新しいなら自分のものをゴミ箱へ入れて投げる
 *   （エンジンが取り直して混ぜる）。一覧で見つけた使わないほう（検索の遅れで 2 台とも自分が古いと見た）は、中身が同じならゴミ箱へ、違えば
 *   `<名前> (duplicate <id>)` へ名前を変えて別のファイルにする（隠すと、それを作った端末の中身が次の同期で消える）。同じ名前のフォルダは中身を
 *   合わせて見る（新しく置くのは古いほう）
 * - 消すのは Drive のゴミ箱へ（S3 の .fractal-trash/ の代わり — Drive の画面で戻せる）。入れた直後の版が基準の版と違えば（その間にほかの端末が
 *   書いた）ゴミ箱から戻して 'changed'
 * - Remote Delete & Upload の全消しは、見えるファイルだけをゴミ箱へ（フォルダは残す — drive.file の範囲では、使う人が Drive の画面で
 *   入れたファイルは見えないので、フォルダごと消すとそれも消える）
 * - Google のドキュメント（中身を Drive が持つ形）・ショートカット・使えない名前（空・. ・.. ・/ を含む）は同期しない
 * - 共有の設定（permissions）は作らない（D3 — gdrive-api に口が無い）
 * - 1 つの操作（1 回の同期・Remote Delete & Upload・Local Delete & Download）ごとに 1 つ作る（一覧で見たファイルの id・フォルダの id を
 *   その間だけ覚える）。vscode 非依存
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
    DriveApi,
    DriveApiError,
    DRIVE_FOLDER_MIME,
    DRIVE_NATIVE_MIME_PREFIX,
    UploadSourceChangedError,
    driveQ,
    driveSize,
    type DriveFile,
    type UploadResult,
    type UploadSource,
} from './gdrive-api';
import { runWithConcurrency } from './shared/run-with-concurrency';
import type {
    SyncRemote,
    SyncBaseLocation,
    RemoteEntry,
    RemoteWriteCondition,
    RemoteContent,
    RemoteFileRead,
    RemoteWritten,
    RemoteFileWritten,
    RemoteRemoveResult,
    RemoteWriteCheck,
} from './sync-remote';

/** 書いた結果（unverifiedSince = 書いたあとの確かめが終わらなかった — 確かめた版。SyncRemote の RemoteWritten と同じ意味） */
type WriteResult = UploadResult & { unverifiedSince?: string };

/** 同期の基準の場所の印・同期先の文字列（自動同期の host.bucketPath）の頭 — S3 のバケットの名前に ':' は使えないので重ならない */
export const GDRIVE_LOCATION_PREFIX = 'gdrive:';

/** 1 回の検索で中を見るフォルダの数（q の長さを抑える） */
const PARENTS_PER_QUERY = 30;
/** 全消しの並列 */
const TRASH_CONCURRENCY = 8;

/** 判定のあとに Drive の側が変わった（書く前の版が違う・書いている間にほかの版が入った・同じ名前が同時に作られた）— エンジンが取り直す */
export class GDriveChangedError extends Error {
    constructor(readonly relPath: string, why: string) {
        super(`Google Drive changed while syncing (${why}): ${relPath}`);
        this.name = 'GDriveChangedError';
    }
}

/** note の Drive のフォルダが無い・ゴミ箱の中・フォルダでない — 何もせずに止める（一覧が空に見えて全部消したことにしない） */
export class GDriveFolderMissingError extends Error {
    constructor(readonly folderId: string, readonly trashed: boolean) {
        super(trashed ? `The Google Drive folder of this note is in the trash: ${folderId}` : `The Google Drive folder of this note was not found: ${folderId}`);
        this.name = 'GDriveFolderMissingError';
    }
}

/** 版の印（headRevisionId。中身の無い形で無ければ version — どちらも書くたびに変わる） */
export function driveRevisionOf(f: DriveFile): string {
    return f.headRevisionId || (f.version ? `v${f.version}` : '');
}

/** 同じ名前が 2 つ以上あるときに使うもの（作った時刻の古い順・同じなら id の順 — どの端末も同じものを選ぶ） */
export function byAge(a: DriveFile, b: DriveFile): number {
    const ta = a.createdTime || '', tb = b.createdTime || '';
    if (ta !== tb) { return ta < tb ? -1 : 1; }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** 同期に使える名前（手元のファイル・フォルダの名前にできる 1 つの部分） */
function usableName(name: unknown): name is string {
    return typeof name === 'string' && name !== '' && name !== '.' && name !== '..' && !name.includes('/') && !name.includes('\0');
}

/** 中身を受け取れるファイル（フォルダ・Google のドキュメント・ショートカットでない） */
function isContentFile(f: DriveFile): boolean {
    return f.mimeType !== DRIVE_FOLDER_MIME && !String(f.mimeType || '').startsWith(DRIVE_NATIVE_MIME_PREFIX);
}

function splitRel(relPath: string): { dir: string; name: string } {
    const i = relPath.lastIndexOf('/');
    return i < 0 ? { dir: '', name: relPath } : { dir: relPath.slice(0, i), name: relPath.slice(i + 1) };
}

function inParents(ids: string[]): string {
    return ids.length === 1 ? `${driveQ(ids[0])} in parents` : `(${ids.map((id) => `${driveQ(id)} in parents`).join(' or ')})`;
}

function modifiedOf(f: DriveFile): Date {
    const t = f.modifiedTime ? Date.parse(f.modifiedTime) : NaN;
    return new Date(Number.isFinite(t) ? t : 0);
}

export interface GDriveSyncRemoteOptions {
    /** Drive の口（ログインした access token で呼ぶ — gdrive-account / unit は偽の Drive） */
    api: DriveApi;
    /** note の Drive のフォルダ（outline.note の googleDriveFolder.id — D4） */
    folderId: string;
}

export class GDriveSyncRemote implements SyncRemote {
    readonly name = 'Google Drive';
    readonly baseLocation: SyncBaseLocation;
    private readonly api: DriveApi;
    private readonly folderId: string;
    /** relDir（'' = note のフォルダ）→ その名前のフォルダの id（古い順 — 新しく置くのは先頭。中身は全部を合わせて見る） */
    private readonly dirs = new Map<string, string[]>();
    /** relPath → 一覧・stat で見たファイル（同じ名前が 2 つ以上なら使うほう） */
    private readonly files = new Map<string, DriveFile>();
    /** 同じ relPath の使わないほう（Remote Delete & Upload はこれもゴミ箱へ） */
    private readonly extras: DriveFile[] = [];
    /** 作っている途中のフォルダ（同じフォルダを並列の書き込みが 2 回作らない） */
    private readonly making = new Map<string, Promise<string>>();

    constructor(o: GDriveSyncRemoteOptions) {
        this.api = o.api;
        this.folderId = o.folderId;
        this.baseLocation = { bucket: GDRIVE_LOCATION_PREFIX + o.folderId, prefix: '' };
        this.dirs.set('', [o.folderId]);
    }

    /** note のフォルダがあるか（無い・ゴミ箱の中なら止める — L-20261109-delete-before-remote-check: 一覧が取れないなら何も消さない） */
    async connect(): Promise<void> {
        const f = await this.api.get(this.folderId, 'id,name,mimeType,trashed');
        if (!f || f.trashed || f.mimeType !== DRIVE_FOLDER_MIME) { throw new GDriveFolderMissingError(this.folderId, !!(f && f.trashed)); }
    }

    private entry(relPath: string, f: DriveFile): RemoteEntry {
        const e: RemoteEntry = { relPath, revision: driveRevisionOf(f), size: driveSize(f), lastModified: modifiedOf(f) };
        if (f.md5Checksum && /^[0-9a-fA-F]{32}$/.test(f.md5Checksum)) { e.md5 = f.md5Checksum.toLowerCase(); }
        return e;
    }

    /** note のフォルダの中の全部（フォルダをたどる。同じ relPath は 1 つ — byAge の先頭） */
    async list(): Promise<RemoteEntry[]> {
        this.dirs.clear();
        this.files.clear();
        this.extras.length = 0;
        this.dirs.set('', [this.folderId]);
        const dirOfId = new Map<string, string>([[this.folderId, '']]);
        const fileCands = new Map<string, DriveFile[]>();
        let level = [this.folderId];
        while (level.length > 0) {
            const folderCands = new Map<string, DriveFile[]>();
            for (let i = 0; i < level.length; i += PARENTS_PER_QUERY) {
                const batch = level.slice(i, i + PARENTS_PER_QUERY);
                for (const f of await this.api.listAll(`${inParents(batch)} and trashed = false`)) {
                    const parent = (f.parents || []).find((p) => batch.includes(p));
                    if (parent === undefined || !usableName(f.name)) { continue; }
                    const base = dirOfId.get(parent)!;
                    const rel = base ? `${base}/${f.name}` : f.name;
                    const into = f.mimeType === DRIVE_FOLDER_MIME ? folderCands : isContentFile(f) ? fileCands : null;
                    if (!into) { continue; }
                    const list = into.get(rel);
                    if (list) { list.push(f); } else { into.set(rel, [f]); }
                }
            }
            const next: string[] = [];
            for (const [rel, cands] of folderCands) {
                const ids = cands.sort(byAge).map((f) => f.id);
                this.dirs.set(rel, ids);
                for (const id of ids) { if (!dirOfId.has(id)) { dirOfId.set(id, rel); next.push(id); } }
            }
            level = next;
        }
        const out: RemoteEntry[] = [];
        const taken = new Set<string>([...fileCands.keys(), ...this.dirs.keys()]);
        for (const [rel, cands] of fileCands) {
            cands.sort(byAge);
            this.files.set(rel, cands[0]);
            out.push(this.entry(rel, cands[0]));
            for (const extra of cands.slice(1)) {
                // 同じ relPath の使わないほう（2 台が同時に作って、どちらも自分が古いと見た — 検索の遅れ）。同じ中身ならゴミ箱へ、違えば
                // 名前を変えて別のファイルにする（黙って隠すと、それを作った端末の中身が次の同期で消える）
                const moved = await this.settleDuplicate(rel, cands[0], extra, taken);
                if (moved) {
                    this.files.set(moved.rel, moved.file);
                    out.push(this.entry(moved.rel, moved.file));
                } else {
                    this.extras.push(extra);
                }
            }
        }
        return out;
    }

    /** 同じ relPath の 2 つ目（古いほうが使われる）: 中身が同じならゴミ箱へ（null）、違えば `<名前> (duplicate <id>)` へ名前を変える */
    private async settleDuplicate(rel: string, keep: DriveFile, extra: DriveFile, taken: Set<string>): Promise<{ rel: string; file: DriveFile } | null> {
        try {
            if (extra.md5Checksum && keep.md5Checksum && extra.md5Checksum === keep.md5Checksum) {
                await this.api.updateMetadata(extra.id, { trashed: true }, 'id');
                return null;
            }
            const { dir, name } = splitRel(rel);
            const dot = name.lastIndexOf('.');
            const stem = dot > 0 ? name.slice(0, dot) : name, ext = dot > 0 ? name.slice(dot) : '';
            let newName = `${stem} (duplicate ${extra.id.slice(-6)})${ext}`;
            for (let n = 2; taken.has(dir ? `${dir}/${newName}` : newName); n++) { newName = `${stem} (duplicate ${extra.id.slice(-6)} ${n})${ext}`; }
            const newRel = dir ? `${dir}/${newName}` : newName;
            const renamed = await this.api.updateMetadata(extra.id, { name: newName });
            taken.add(newRel);
            return { rel: newRel, file: renamed };
        } catch (e) {
            console.warn('[fractal] Google Drive sync: could not settle a duplicate file name:', e instanceof Error ? e.message : e);
            return null;
        }
    }

    /** relDir のフォルダ（覚えていなければ名前で引く。無ければ null — 覚えない: ほかの端末がすぐ作るかもしれない） */
    private async findDir(dir: string): Promise<string[] | null> {
        const known = this.dirs.get(dir);
        if (known && known.length > 0) { return known; }
        if (dir === '') { return [this.folderId]; }
        const { dir: parentDir, name } = splitRel(dir);
        const parents = await this.findDir(parentDir);
        if (!parents) { return null; }
        const found = (await this.api.listAll(`name = ${driveQ(name)} and ${inParents(parents)} and mimeType = ${driveQ(DRIVE_FOLDER_MIME)} and trashed = false`))
            .filter((f) => f.name === name).sort(byAge);
        if (found.length === 0) { return null; }
        const ids = found.map((f) => f.id);
        this.dirs.set(dir, ids);
        return ids;
    }

    /** relDir のフォルダ（無ければ作る — 同じ時にほかの端末も作っていたら古いほうを使い、こちらが作ったもの（まだ空）はゴミ箱へ） */
    private ensureDir(dir: string): Promise<string> {
        const known = this.dirs.get(dir);
        if (known && known.length > 0) { return Promise.resolve(known[0]); }
        let p = this.making.get(dir);
        if (!p) {
            p = (async () => {
                const found = await this.findDir(dir);
                if (found) { return found[0]; }
                const { dir: parentDir, name } = splitRel(dir);
                const parentId = await this.ensureDir(parentDir);
                const made = await this.api.createFolder(name, parentId);
                const all = (await this.api.listAll(`name = ${driveQ(name)} and ${driveQ(parentId)} in parents and mimeType = ${driveQ(DRIVE_FOLDER_MIME)} and trashed = false`))
                    .filter((f) => f.name === name);
                if (!all.some((f) => f.id === made.id)) { all.push(made); }
                all.sort(byAge);
                let keep = all;
                if (all[0].id !== made.id) {
                    await this.api.updateMetadata(made.id, { trashed: true }, 'id').catch(() => undefined);
                    keep = all.filter((f) => f.id !== made.id);
                }
                const ids = keep.map((f) => f.id);
                this.dirs.set(dir, ids);
                return ids[0];
            })().finally(() => { this.making.delete(dir); });
            this.making.set(dir, p);
        }
        return p;
    }

    /** relPath の今のファイル（親のフォルダで名前を引き直す — 一覧のあとに変わっていても今の様子）。無ければ null */
    private async lookup(relPath: string): Promise<DriveFile | null> {
        const { dir, name } = splitRel(relPath);
        const parents = usableName(name) ? await this.findDir(dir) : null;
        if (!parents) {
            this.files.delete(relPath);
            return null;
        }
        const found = (await this.api.listAll(`name = ${driveQ(name)} and ${inParents(parents)} and trashed = false`))
            .filter((f) => f.name === name && isContentFile(f)).sort(byAge);
        if (found.length === 0) {
            this.files.delete(relPath);
            return null;
        }
        this.files.set(relPath, found[0]);
        return found[0];
    }

    /**
     * 一覧で見た relPath のファイルが、まだその場所（名前・フォルダ）にあってゴミ箱に入っていないなら今の様子（id で引く — 検索より新しい）。
     * 覚えていない・動いた・消えたなら名前で引き直す
     */
    private async current(relPath: string): Promise<DriveFile | null> {
        const known = this.files.get(relPath);
        if (known) {
            const f = await this.api.get(known.id);
            const { dir, name } = splitRel(relPath);
            const dirIds = this.dirs.get(dir) || [];
            if (f && !f.trashed && f.name === name && (f.parents || []).some((p) => dirIds.includes(p)) && isContentFile(f)) {
                this.files.set(relPath, f);
                return f;
            }
        }
        return this.lookup(relPath);
    }

    async stat(relPath: string): Promise<RemoteEntry | null> {
        const f = await this.lookup(relPath);
        return f ? this.entry(relPath, f) : null;
    }

    /** 一覧・stat で見た版の中身（受け取った中身の md5 が違えば、その間に変わった — 投げる: エンジンが取り直す） */
    async readBuffer(relPath: string, maxBytes: number): Promise<RemoteContent | null> {
        const f = this.files.get(relPath) || await this.lookup(relPath);
        if (!f) { return null; }
        if (driveSize(f) > maxBytes) { throw new Error(`${relPath} is larger than ${maxBytes} bytes`); }
        let got: { body: Buffer; md5: string };
        try {
            got = await this.api.downloadBuffer(f.id, maxBytes);
        } catch (e) {
            if (e instanceof DriveApiError && e.status === 404) {
                this.files.delete(relPath);
                return null;
            }
            throw e;
        }
        if (f.md5Checksum && got.md5 !== f.md5Checksum.toLowerCase()) { throw new GDriveChangedError(relPath, 'changed while receiving'); }
        return { body: got.body, revision: driveRevisionOf(f), lastModified: modifiedOf(f) };
    }

    async readToFile(relPath: string, destPath: string): Promise<RemoteFileRead | null> {
        const f = this.files.get(relPath) || await this.lookup(relPath);
        if (!f) { return null; }
        let got;
        try {
            got = await this.api.downloadToFile(f.id, destPath);
        } catch (e) {
            if (e instanceof DriveApiError && e.status === 404) {
                this.files.delete(relPath);
                return null;
            }
            throw e;
        }
        // 受け取った中身が一覧の版でない — 投げる（受け取りかけた一時ファイルは呼ぶ側 — エンジンの removeTemp — が消す）
        if (f.md5Checksum && got.md5 !== f.md5Checksum.toLowerCase()) { throw new GDriveChangedError(relPath, 'changed while receiving'); }
        return { revision: driveRevisionOf(f), lastModified: modifiedOf(f), size: got.size, sha256: got.sha256 };
    }

    async writeBuffer(relPath: string, body: Buffer, cond: RemoteWriteCondition): Promise<RemoteWritten> {
        const r = await this.write(relPath, { kind: 'buffer', body }, cond);
        return r.unverifiedSince ? { revision: driveRevisionOf(r.file), unverifiedSince: r.unverifiedSince } : { revision: driveRevisionOf(r.file) };
    }

    async writeFile(relPath: string, srcPath: string, cond: RemoteWriteCondition): Promise<RemoteFileWritten> {
        const r = await this.write(relPath, { kind: 'file', path: srcPath }, cond);
        const out: RemoteFileWritten = { revision: driveRevisionOf(r.file), sha256: r.sha256, size: r.size };
        if (r.unverifiedSince) { out.unverifiedSince = r.unverifiedSince; }
        return out;
    }

    private async write(relPath: string, source: UploadSource, cond: RemoteWriteCondition): Promise<WriteResult> {
        const { dir, name } = splitRel(relPath);
        if (!usableName(name)) { throw new Error(`Not a name Google Drive sync can use: ${relPath}`); }
        try {
            if (cond.ifRevision !== undefined) { return await this.replace(relPath, name, source, cond.ifRevision); }
            if (cond.ifAbsent) { return await this.create(relPath, dir, name, source, false); }
            // 無条件（Remote Delete & Upload）
            const cur = await this.lookup(relPath);
            if (cur) {
                const up = await this.api.updateContent(cur.id, name, source);
                this.files.set(relPath, up.file);
                return up;
            }
            return await this.create(relPath, dir, name, source, true);
        } catch (e) {
            // 送っている間に手元のファイルが縮んだ — 送らなかったことにして取り直す
            if (e instanceof UploadSourceChangedError) { throw new GDriveChangedError(relPath, 'the local file changed while sending'); }
            if (e instanceof DriveApiError && e.status === 404) {
                // 書いている間にファイル・フォルダが Drive から消えた — 覚えていた id を忘れて取り直す（フォルダは作り直す）
                this.files.delete(relPath);
                for (const k of Array.from(this.dirs.keys())) { if (k !== '' && (k === dir || k.startsWith(dir + '/'))) { this.dirs.delete(k); } }
                throw new GDriveChangedError(relPath, 'it disappeared from Google Drive while writing');
            }
            throw e;
        }
    }

    /**
     * 今の版が ifRevision のときだけ中身を置き換える（書く前と書いたあとに確かめる — 冒頭の D5）。書いたあとの確かめが終わらない（版の並びが
     * 取れない・自分の版がまだ見えない・埋もれた版を先頭に戻せない）ときは、書いたものとして unverifiedSince（確かめた版）を返す — エンジンが
     * 基準に覚え、次の同期の初めに checkWrite で確かめて、埋もれた版があれば混ぜ直す（2026-12-14 のレビュー: 前は確かめずに書いたものとする・
     * ふつうのエラーで止めるだけで、埋もれたほかの端末の版が次の同期で戻らなかった）
     */
    private async replace(relPath: string, name: string, source: UploadSource, ifRevision: string): Promise<WriteResult> {
        const cur = await this.current(relPath);
        if (!cur || driveRevisionOf(cur) !== ifRevision) { throw new GDriveChangedError(relPath, 'the revision changed before writing'); }
        const up = await this.api.updateContent(cur.id, name, source);
        this.files.set(relPath, up.file);
        const mine = up.file.headRevisionId;
        if (!mine || !cur.headRevisionId) { return up; }
        let revs: string[];
        try {
            revs = await this.api.revisionIds(cur.id);
        } catch (e) {
            console.warn('[fractal] Google Drive sync: could not read the revisions after writing; checked at the next sync:', relPath, e instanceof Error ? e.message : e);
            return { ...up, unverifiedSince: ifRevision };
        }
        const i = revs.indexOf(mine);
        if (i < 0) {
            // 版の並びにまだ自分の版が見えない（Drive の一覧の遅れ）— 書いたものとして、次の同期で確かめる（取り直しをくり返して同期を止めない）
            console.warn('[fractal] Google Drive sync: the new revision is not in the revision list yet; checked at the next sync:', relPath);
            return { ...up, unverifiedSince: ifRevision };
        }
        const before = i > 0 ? revs[i - 1] : null;
        if (before !== ifRevision) {
            // 確かめてから書くまでの間にほかの端末が書いた（その版は自分の版の下）— その版を先頭に戻してから取り直す
            if (before) {
                try {
                    await this.restoreRevision(cur.id, name, before);
                } catch (e) {
                    // 先頭に戻せなかった — 書いたものとして、次の同期でその版を混ぜ直す（ここで止めると、次の同期は先頭の自分の版だけを見る）
                    console.warn('[fractal] Google Drive sync: could not put back a revision written by another computer; merged at the next sync:', relPath, e instanceof Error ? e.message : e);
                    return { ...up, unverifiedSince: ifRevision };
                }
            }
            this.files.delete(relPath);
            throw new GDriveChangedError(relPath, 'another revision arrived while writing');
        }
        return up;
    }

    /**
     * 前の同期で確かめ終わらなかった書き込み（since = 書く直前に確かめた版・mine = 書いた版）を確かめる（SyncRemote.checkWrite）: 版の並びで
     * mine のすぐ前が since なら clean、since と mine の間にほかの版があれば buried（そのいちばん新しいもの）。並びが取れない・どちらかが
     * 見えない（まだ・もう消えた）なら unknown
     */
    async checkWrite(relPath: string, w: { since: string; mine: string }): Promise<RemoteWriteCheck> {
        const f = await this.current(relPath);
        if (!f) { return { state: 'clean' }; }   // 相手から消えた — 確かめるものが無い（エンジンの判定に任せる）
        const revs = await this.api.revisionIds(f.id);
        const i = revs.indexOf(w.mine);
        const j = revs.indexOf(w.since);
        if (i < 0 || j < 0) { return { state: 'unknown' }; }
        if (j >= i - 1) { return { state: 'clean' }; }
        return { state: 'buried', revision: revs[i - 1] };
    }

    /** ある版の中身（SyncRemote.readRevision — 埋もれた版を混ぜ直す）。無い = null */
    async readRevision(relPath: string, revision: string, maxBytes: number): Promise<Buffer | null> {
        const f = this.files.get(relPath) || await this.lookup(relPath);
        if (!f) { return null; }
        try {
            return (await this.api.downloadBuffer(f.id, maxBytes, revision)).body;
        } catch (e) {
            if (e instanceof DriveApiError && e.status === 404) { return null; }
            throw e;
        }
    }

    /** ある版の中身を destPath へ（SyncRemote.readRevisionToFile — 混ぜられないものの競合の写し）。無い = null */
    async readRevisionToFile(relPath: string, revision: string, destPath: string): Promise<RemoteFileRead | null> {
        const f = this.files.get(relPath) || await this.lookup(relPath);
        if (!f) { return null; }
        let got;
        try {
            got = await this.api.downloadToFile(f.id, destPath, revision);
        } catch (e) {
            if (e instanceof DriveApiError && e.status === 404) { return null; }
            throw e;
        }
        return { revision, lastModified: modifiedOf(f), size: got.size, sha256: got.sha256 };
    }

    /** まだ無い名前で作る（同じ時にほかの端末も作っていたら古いほうを使う — 冒頭） */
    private async create(relPath: string, dir: string, name: string, source: UploadSource, overwrite: boolean): Promise<UploadResult> {
        const parentId = await this.ensureDir(dir);
        const up = await this.api.createFile(name, parentId, source);
        const dirIds = this.dirs.get(dir) || [parentId];
        const same = (await this.api.listAll(`name = ${driveQ(name)} and ${inParents(dirIds)} and trashed = false`))
            .filter((f) => f.name === name && isContentFile(f));
        if (!same.some((f) => f.id === up.file.id)) { same.push(up.file); }
        same.sort(byAge);
        const winner = same[0];
        if (winner.id === up.file.id) {
            this.files.set(relPath, up.file);
            return up;
        }
        // ほかの端末が先に作った — こちらの写し（手元の中身と同じ）をゴミ箱へ
        await this.api.updateMetadata(up.file.id, { trashed: true }, 'id');
        this.files.set(relPath, winner);
        if (overwrite) {
            const again = await this.api.updateContent(winner.id, name, source);
            this.files.set(relPath, again.file);
            return again;
        }
        throw new GDriveChangedError(relPath, 'the same name was created elsewhere at the same time');
    }

    /** ある版の中身を先頭（新しい版）に戻す（中身は一時ファイルを通す — 大きいファイルもメモリに載せない） */
    private async restoreRevision(fileId: string, name: string, revisionId: string): Promise<void> {
        const tmp = path.join(os.tmpdir(), `fractal-gdrive-${crypto.randomBytes(8).toString('hex')}.tmp`);
        try {
            await this.api.downloadToFile(fileId, tmp, revisionId);
            await this.api.updateContent(fileId, name, { kind: 'file', path: tmp });
        } finally {
            try { fs.unlinkSync(tmp); } catch { /* もう無い */ }
        }
    }

    /** 手元で消した: Drive のゴミ箱へ（入れた直後の版が基準の版と違えば戻して 'changed'） */
    async remove(relPath: string, opts: { revision: string; size?: number; trashedTo?: string }): Promise<RemoteRemoveResult> {
        const f = this.files.get(relPath) || await this.lookup(relPath);
        if (!f) { return { removed: true }; }
        if (driveRevisionOf(f) !== opts.revision) { return { removed: false, reason: 'changed' }; }
        let after: DriveFile;
        try {
            after = await this.api.updateMetadata(f.id, { trashed: true }, 'id,headRevisionId,version,trashed');
        } catch (e) {
            if (e instanceof DriveApiError && e.status === 404) {
                this.files.delete(relPath);
                return { removed: true };
            }
            if (e instanceof DriveApiError && e.status === 403 && !e.rateLimited) { return { removed: false, reason: 'access-denied' }; }
            throw e;
        }
        if (driveRevisionOf(after) !== opts.revision) {
            // ゴミ箱へ入れる直前にほかの端末が書いた — 戻す（エンジンが取り直して手元へ写し戻す）
            await this.api.updateMetadata(f.id, { trashed: false }, 'id');
            return { removed: false, reason: 'changed' };
        }
        this.files.delete(relPath);
        return { removed: true };
    }

    /** Remote Delete & Upload: note のフォルダの中の見えるファイルを全部ゴミ箱へ（フォルダは残す — 冒頭）。入れた数 */
    async removeAll(): Promise<number> {
        await this.list();
        const targets = [...this.files.values(), ...this.extras];
        let n = 0;
        await runWithConcurrency(targets, TRASH_CONCURRENCY, async (f) => {
            try {
                await this.api.updateMetadata(f.id, { trashed: true }, 'id');
                n++;
            } catch (e) {
                if (!(e instanceof DriveApiError && e.status === 404)) { throw e; }
            }
        });
        this.files.clear();
        this.extras.length = 0;
        return n;
    }

    sameRevision(a: string, b: string): boolean {
        return a === b;
    }

    /** md5Checksum はいつもその版の中身の md5 */
    async md5IsExact(entry: RemoteEntry): Promise<boolean> {
        return entry.md5 !== undefined;
    }

    isChangedError(err: unknown): boolean {
        return err instanceof GDriveChangedError;
    }
}
