/**
 * gdrive-layout.ts — Google Drive の置き場所（spec 20261214-0000-gdrive-sync D4 / ADR-0020）
 *
 * マイドライブの `Fractal/<ノートのフォルダ名>/`。どちらも Fractal が作ったフォルダ（drive.file の範囲 — Fractal が作ったものしか見えない）で、
 * Drive は同じ名前のフォルダを作れるので、Fractal が付けた印（appProperties の fractalRole = 'root' / 'note' — ほかのアプリには見えない）で
 * 見分ける。同じ名前・同じ印が 2 つ以上あれば、いちばん古いもの（作った時刻・同じなら id の順 — どの端末も同じものを選ぶ）を使う。
 * ノートの同期先（Drive のフォルダの id と名前）は outline.note の googleDriveFolder に持つ（note-sync-location.ts — ほかの端末にも同期で伝わる）。
 * 同じ名前のノートのフォルダがもうあって、その note の基準が無いときに「ほかの端末の同じノートか / 別のノートか（<名前>-2）」を聞くのは provider
 * の同期をはじめる道（D7 — 決まりは S3 と同じ note-sync-layout.ts）— ここは一覧・作る・名前の候補だけ。vscode 非依存。
 */
import { DriveApi, DRIVE_FOLDER_MIME, driveQ, type DriveFile } from './gdrive-api';
import { byAge } from './gdrive-sync-remote';
import { FRACTAL_ROOT_NAME } from './note-sync-layout';

// マイドライブの直下に作るフォルダの名前・使われていない名前（S3 の Fractal/ と同じ決まり — note-sync-layout.ts。ここからも出す）
export { FRACTAL_ROOT_NAME, freeNoteFolderName } from './note-sync-layout';
/** Fractal の印（appProperties のキー — 値は 'root' / 'note'） */
export const FRACTAL_ROLE_KEY = 'fractalRole';

/** Drive のノートのフォルダ（outline.note の googleDriveFolder と同じ形 + 最後に変わった時刻） */
export interface DriveNoteFolder {
    id: string;
    name: string;
    modifiedTime?: string;
}

function roleQ(role: 'root' | 'note'): string {
    return `appProperties has { key=${driveQ(FRACTAL_ROLE_KEY)} and value=${driveQ(role)} }`;
}

/** Fractal/（無ければ作る。同じ時にほかの端末も作っていたら古いほうを使い、こちらが作ったもの — まだ空 — はゴミ箱へ） */
export async function ensureFractalRoot(api: DriveApi): Promise<string> {
    const q = `name = ${driveQ(FRACTAL_ROOT_NAME)} and 'root' in parents and mimeType = ${driveQ(DRIVE_FOLDER_MIME)} and trashed = false and ${roleQ('root')}`;
    const found = (await api.listAll(q)).filter((f) => f.name === FRACTAL_ROOT_NAME).sort(byAge);
    if (found.length > 0) { return found[0].id; }
    const made = await api.createFolder(FRACTAL_ROOT_NAME, 'root', { [FRACTAL_ROLE_KEY]: 'root' });
    return settle(api, made, q, FRACTAL_ROOT_NAME);
}

/** 作ったフォルダと同じ名前・印のものがほかにもあれば古いほう（こちらのものはゴミ箱へ）。使うものの id */
async function settle(api: DriveApi, made: DriveFile, q: string, name: string): Promise<string> {
    const all = (await api.listAll(q)).filter((f) => f.name === name);
    if (!all.some((f) => f.id === made.id)) { all.push(made); }
    all.sort(byAge);
    if (all[0].id !== made.id) { await api.updateMetadata(made.id, { trashed: true }, 'id').catch(() => undefined); }
    return all[0].id;
}

/** Fractal/ の下のノートのフォルダ（名前の順。Fractal/ がまだ無ければ空 — 作らない） */
export async function listDriveNotes(api: DriveApi): Promise<DriveNoteFolder[]> {
    const rootQ = `name = ${driveQ(FRACTAL_ROOT_NAME)} and 'root' in parents and mimeType = ${driveQ(DRIVE_FOLDER_MIME)} and trashed = false and ${roleQ('root')}`;
    const roots = (await api.listAll(rootQ)).filter((f) => f.name === FRACTAL_ROOT_NAME);
    if (roots.length === 0) { return []; }
    const parents = roots.map((r) => `${driveQ(r.id)} in parents`).join(' or ');
    const notes = await api.listAll(`(${parents}) and mimeType = ${driveQ(DRIVE_FOLDER_MIME)} and trashed = false and ${roleQ('note')}`);
    // 同じ名前は古いほうだけ（同期の相手の決まりと同じ）
    const byName = new Map<string, DriveFile>();
    for (const f of notes.sort(byAge)) { if (!byName.has(f.name)) { byName.set(f.name, f); } }
    return Array.from(byName.values())
        .map((f) => ({ id: f.id, name: f.name, modifiedTime: f.modifiedTime }))
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/**
 * Fractal/<name>/ を作る（Fractal/ も無ければ作る）。同じ名前がもうあっても新しく作る — 先に聞くのは provider の同期をはじめる道（D7）。
 * 作ったあとに同じ名前・同じ印のノートのフォルダが Fractal/ の下にほかにもあれば（作る POST の返事が届かずに送り直した — Drive は 2 つ
 * 作る・2 台が同時に作った）、いちばん古いものを使い、こちらが作ったもの（まだ空）はゴミ箱へ（ensureFractalRoot と同じ — 一覧
 * listDriveNotes が出すのは古いほうなので、新しいほうへ同期するとほかの端末からは空のフォルダしか見えない: 2026-12-14 のレビュー）
 */
export async function createDriveNoteFolder(api: DriveApi, name: string): Promise<DriveNoteFolder> {
    const root = await ensureFractalRoot(api);
    const made = await api.createFolder(name, root, { [FRACTAL_ROLE_KEY]: 'note' });
    const q = `name = ${driveQ(name)} and ${driveQ(root)} in parents and mimeType = ${driveQ(DRIVE_FOLDER_MIME)} and trashed = false and ${roleQ('note')}`;
    const id = await settle(api, made, q, name);
    if (id === made.id) { return { id: made.id, name: made.name, modifiedTime: made.modifiedTime }; }
    const kept = await api.get(id, 'id,name,modifiedTime');
    return { id, name: kept?.name || name, modifiedTime: kept?.modifiedTime };
}

/** ノートのフォルダの中に見えるもの（Fractal が置いたファイル・フォルダ — drive.file）が 1 つでもあるか（1 件だけ見る — D7 の同じ名前の確かめ） */
export async function driveNoteFolderHasContent(api: DriveApi, folderId: string): Promise<boolean> {
    return api.hasAny(`${driveQ(folderId)} in parents and trashed = false`);
}

/** その id が、使えるノートのフォルダか（ある・ゴミ箱の外・Fractal の印）。outline.note に書く前に確かめる */
export async function getDriveNoteFolder(api: DriveApi, id: string): Promise<DriveNoteFolder | null> {
    const f = await api.get(id, 'id,name,mimeType,trashed,appProperties,modifiedTime');
    if (!f || f.trashed || f.mimeType !== DRIVE_FOLDER_MIME || f.appProperties?.[FRACTAL_ROLE_KEY] !== 'note') { return null; }
    return { id: f.id, name: f.name, modifiedTime: f.modifiedTime };
}
