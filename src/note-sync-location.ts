/**
 * note-sync-location.ts — note の同期先（outline.note に保存したもの）を読む（spec 20261214-0000-gdrive-sync D4 / ADR-0020）
 *
 * 1 つの note の同期先は S3 か Google Drive のどちらか 1 つ: outline.note の googleDriveFolder（{ id, name } — Drive のフォルダ）があれば
 * Drive、無ければ s3BucketPath（S3 のバケットのパス）。googleDriveFolder: null は「Drive をはっきりやめた」（S3 に戻した・同期をやめた）。
 * 同期先の文字列（自動同期の host.bucketPath・同期の基準の場所の印）は、Drive = `gdrive:<フォルダの id>`、S3 = バケットのパスのまま（S3 の
 * バケットの名前に ':' は使えないので重ならない）。vscode 非依存。
 */
import * as fs from 'fs';
import * as path from 'path';
import { GDRIVE_LOCATION_PREFIX } from './gdrive-sync-remote';
import { writeFileAtomicSync } from './shared/atomic-write';

/** outline.note の googleDriveFolder（Drive のフォルダの id と名前 — D4。ほかの端末にも同期で伝わる） */
export interface NoteDriveFolder {
    id: string;
    name: string;
}

export type NoteSyncLocation =
    | { kind: 's3'; bucketPath: string }
    | { kind: 'gdrive'; folder: NoteDriveFolder };

/** googleDriveFolder の値として使えるもの（id が文字列）か */
export function asNoteDriveFolder(v: unknown): NoteDriveFolder | null {
    if (!v || typeof v !== 'object' || Array.isArray(v)) { return null; }
    const o = v as Record<string, unknown>;
    if (typeof o.id !== 'string' || !o.id.trim() || /[\s'"\\]/.test(o.id)) { return null; }
    return { id: o.id.trim(), name: typeof o.name === 'string' ? o.name : '' };
}

function readLedger(notePath: string): Record<string, unknown> | null {
    let raw: unknown;
    try {
        raw = JSON.parse(fs.readFileSync(path.join(notePath, 'outline.note'), 'utf8'));
    } catch {
        return null;
    }
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : null;
}

/** 構造（outline.note を読んだもの）の同期先。どちらのキーも無い = null（分からない） */
export function syncLocationOfStructure(s: Record<string, unknown> | null | undefined): NoteSyncLocation | null {
    if (!s) { return null; }
    const drive = asNoteDriveFolder(s.googleDriveFolder);
    if (drive) { return { kind: 'gdrive', folder: drive }; }
    if (typeof s.s3BucketPath === 'string') { return { kind: 's3', bucketPath: s.s3BucketPath.trim() }; }
    return null;
}

/** note の同期先（outline.note が読めない・どちらのキーも無い = null） */
export function readNoteSyncLocation(notePath: string): NoteSyncLocation | null {
    return syncLocationOfStructure(readLedger(notePath));
}

/** 同期先の文字列（Drive = gdrive:<id>、S3 = バケットのパス — 空なら ''） */
export function syncLocationString(loc: NoteSyncLocation): string {
    return loc.kind === 'gdrive' ? GDRIVE_LOCATION_PREFIX + loc.folder.id : loc.bucketPath;
}

/** 同期先の文字列が Drive のものならフォルダの id */
export function parseGDriveLocation(location: string): string | null {
    const s = String(location || '').trim();
    if (!s.startsWith(GDRIVE_LOCATION_PREFIX)) { return null; }
    const id = s.slice(GDRIVE_LOCATION_PREFIX.length);
    return id && !/[\s'"\\/]/.test(id) ? id : null;
}

/**
 * 自動の掃除（sync-base の pruneSyncBases の readBucketPath）が見る「その note の同期先」: Drive のフォルダがあれば gdrive:<id>（消さない）、
 * 無ければ s3BucketPath（'' = はっきり空にした — この note の基準を消す）。outline.note が読めない・s3BucketPath のキーが無い = null
 * （分からない — 消さない）。googleDriveFolder: null（Drive をやめて S3 に切り替えた）だけでは消さない — S3 のパスは Tools タブの入力欄で
 * 保存せずに同期していることがあり（ADR-0017: s3BucketPath のキーが無い基準は消さない）、Drive に戻したときに Drive の基準も要る
 * （保存したパスと違う場所の基準と同じ扱い。2026-12-14 のレビュー: 前は '' を返して、この note の S3 と Drive の基準をどちらも消していた）
 */
export function readNoteSyncLocationForPrune(notePath: string): string | null {
    const s = readLedger(notePath);
    if (!s) { return null; }
    const loc = syncLocationOfStructure(s);
    return loc ? syncLocationString(loc) : null;
}

/**
 * 開いていない note の同期先だけを outline.note に書く（spec 20261214-1335-sync-global-defaults の 2 回目のレビュー 6: NotesFileManager の読み込み
 * — loadStructure → saveStructure — は、目次に無い .out を足す・移すなどで台帳を書き直す）。ほかの欄は触らない（読んだ JSON の同期先の欄だけ
 * 変える — S3 にするときは Drive のフォルダを外す: 1 つの note の同期先は 1 つ）。書き方は NotesFileManager と同じ（2 つの空白の JSON を
 * tmp + rename — atomic-write）。今と同じなら書かない。outline.note が無い・読めなければ書かずに throw（作り直さない）
 */
export function writeNoteSyncLocation(notePath: string, loc: NoteSyncLocation): void {
    const file = path.join(notePath, 'outline.note');
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { throw new Error('outline.note is not an object'); }
    const o = raw as Record<string, unknown>;
    let changed = false;
    if (loc.kind === 's3') {
        if (o.s3BucketPath !== loc.bucketPath) { o.s3BucketPath = loc.bucketPath; changed = true; }
        if (asNoteDriveFolder(o.googleDriveFolder)) { o.googleDriveFolder = null; changed = true; }
    } else {
        const cur = asNoteDriveFolder(o.googleDriveFolder);
        if (!cur || cur.id !== loc.folder.id || cur.name !== loc.folder.name) { o.googleDriveFolder = { id: loc.folder.id, name: loc.folder.name }; changed = true; }
    }
    if (changed) { writeFileAtomicSync(file, JSON.stringify(o, null, 2)); }
}

/**
 * 開いていない note の Google Drive の同期先を外す（spec 20261216-0102-mcp-remaining-parity D4 — 画面の「S3 で同期する」の確かめの後の
 * gdriveUnlink → NotesFileManager.saveGoogleDriveFolder(null) と同じ欄: googleDriveFolder: null。Drive のファイルは消さない・S3 のパス
 * s3BucketPath はそのまま — 同期先はそれに戻る）。ほかの欄は触らない。書き方は writeNoteSyncLocation と同じ（今 Drive のフォルダが無ければ
 * 書かない）。outline.note が無い・読めなければ書かずに throw。返り値 = 書いたか
 */
export function unlinkNoteDriveFolder(notePath: string): boolean {
    const file = path.join(notePath, 'outline.note');
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { throw new Error('outline.note is not an object'); }
    const o = raw as Record<string, unknown>;
    if (!asNoteDriveFolder(o.googleDriveFolder)) { return false; }
    o.googleDriveFolder = null;
    writeFileAtomicSync(file, JSON.stringify(o, null, 2));
    return true;
}
