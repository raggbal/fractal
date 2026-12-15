/**
 * icon-settings.ts — Fractal の設定 fractal.canvas.iconLibraries（キャンバスのアイコン集のフォルダ）を読む（spec 20261215-2337-canvas-diagram D10）
 *
 * - 読むだけ（書かない）。読む所は VS Code の仲間（Code・Code - Insiders・Cursor・Kiro・VSCodium・Antigravity — fractal_list_folders が
 *   globalStorage を探すのと同じ並び・同じ置き場の User/settings.json）と、デスクトップ版（Electron — <userData>/User/settings.json。
 *   userData は既定の置き場の Fractal。FRACTAL_USER_DATA があればそれ — デスクトップ版の起動の決まりと同じ）
 * - settings.json は JSONC（コメント・最後のカンマ — VS Code と同じ）。鍵は "fractal.canvas.iconLibraries"（ドット区切りの 1 つの鍵）か入れ子
 *   （{ fractal: { canvas: { iconLibraries } } } など — デスクトップ版の設定はどちらも読む）
 * - 見つかった並びを読んだ順につなぐ（同じフォルダは正典 readIconLibrarySetting が 1 つにする）。見つからない・読めない・形が違うときはわけを
 *   ファイルごとに返す（sources — 呼ぶ側が AI に伝える）
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/** VS Code の仲間（fractal-search.mjs の vscodeStatePaths と同じ並び） */
export const VSCODE_APPS = ['Code', 'Code - Insiders', 'Cursor', 'Kiro', 'VSCodium', 'Antigravity'];
/** デスクトップ版のアプリの名前（electron の app.setName — userData の既定のフォルダの名前） */
export const DESKTOP_APP = 'Fractal';
/** 読む settings.json の大きさの上限（ふつうは数 KB — 壊れた巨大なファイルで止まらない） */
const MAX_SETTINGS_BYTES = 4 * 1024 * 1024;

export type SettingsFileStatus = 'ok' | 'missing' | 'unreadable' | 'invalid' | 'not-set' | 'wrong-type';
export interface SettingsSource {
    app: string;
    path: string;
    status: SettingsFileStatus;
    /** そのファイルの fractal.canvas.iconLibraries の行の数（status ok のとき） */
    count?: number;
    error?: string;
}

/** OS ごとのアプリの設定の置き場（Application Support / %APPDATA% / ~/.config） */
function appDataDir(): string {
    const home = os.homedir();
    if (process.platform === 'darwin') { return path.join(home, 'Library', 'Application Support'); }
    if (process.platform === 'win32') { return process.env.APPDATA || path.join(home, 'AppData', 'Roaming'); }
    return process.env.XDG_CONFIG_HOME || path.join(home, '.config');
}

/** 読む settings.json の並び（VS Code の仲間 → デスクトップ版） */
export function iconSettingsFiles(): Array<{ app: string; path: string }> {
    const base = appDataDir();
    const out = VSCODE_APPS.map((app) => ({ app, path: path.join(base, app, 'User', 'settings.json') }));
    const userData = process.env.FRACTAL_USER_DATA ? path.resolve(process.env.FRACTAL_USER_DATA) : path.join(base, DESKTOP_APP);
    out.push({ app: 'Fractal (desktop)', path: path.join(userData, 'User', 'settings.json') });
    return out;
}

/**
 * JSONC（コメント // ・ブロックのコメント・最後のカンマ）を JSON.parse で読める形にする（文字列の中はそのまま）。読めなければ例外
 */
export function parseJsonc(text: string): unknown {
    let s = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
    let out = '';
    let i = 0;
    const n = s.length;
    while (i < n) {
        const c = s[i];
        if (c === '"') {
            let j = i + 1;
            while (j < n && s[j] !== '"') { j += s[j] === '\\' ? 2 : 1; }
            out += s.slice(i, j + 1);
            i = j + 1;
            continue;
        }
        if (c === '/' && s[i + 1] === '/') { while (i < n && s[i] !== '\n') { i++; } continue; }
        if (c === '/' && s[i + 1] === '*') { const e = s.indexOf('*/', i + 2); i = e < 0 ? n : e + 2; continue; }
        out += c;
        i++;
    }
    // 最後のカンマ（, の後が空白・改行だけで ] か } — 文字列の外だけを見るため、文字列を消した写しで場所を探す）
    s = out;
    let res = '';
    let inStr = false;
    for (let k = 0; k < s.length; k++) {
        const c = s[k];
        if (inStr) {
            res += c;
            if (c === '\\') { res += s[k + 1] ?? ''; k++; } else if (c === '"') { inStr = false; }
            continue;
        }
        if (c === '"') { inStr = true; res += c; continue; }
        if (c === ',') {
            let m = k + 1;
            while (m < s.length && /\s/.test(s[m])) { m++; }
            if (s[m] === ']' || s[m] === '}') { continue; }
        }
        res += c;
    }
    return res.trim() === '' ? {} : JSON.parse(res);
}

/** 設定の木から fractal.canvas.iconLibraries の値（無ければ undefined） */
function pickSetting(obj: unknown): unknown {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) { return undefined; }
    const o = obj as Record<string, unknown>;
    if (Object.prototype.hasOwnProperty.call(o, 'fractal.canvas.iconLibraries')) { return o['fractal.canvas.iconLibraries']; }
    const f = o.fractal;
    if (f && typeof f === 'object' && !Array.isArray(f)) {
        const fo = f as Record<string, unknown>;
        if (Object.prototype.hasOwnProperty.call(fo, 'canvas.iconLibraries')) { return fo['canvas.iconLibraries']; }
        const c = fo.canvas;
        if (c && typeof c === 'object' && !Array.isArray(c) && Object.prototype.hasOwnProperty.call(c, 'iconLibraries')) { return (c as Record<string, unknown>).iconLibraries; }
    }
    const fc = o['fractal.canvas'];
    if (fc && typeof fc === 'object' && !Array.isArray(fc) && Object.prototype.hasOwnProperty.call(fc, 'iconLibraries')) { return (fc as Record<string, unknown>).iconLibraries; }
    return undefined;
}

/**
 * 設定を全部読む: raw = 見つかった行を読んだ順につないだ並び（正典 listCanvasIconLibraries / placeCanvasIcon に渡す値）・sources = ファイルごとの
 * 様子（ok / missing（無い）/ unreadable（読めない）/ invalid（JSONC として読めない）/ not-set（鍵が無い）/ wrong-type（文字の並びでない））
 */
export function readIconLibrarySettings(): { raw: string[]; sources: SettingsSource[] } {
    const raw: string[] = [];
    const sources: SettingsSource[] = [];
    for (const f of iconSettingsFiles()) {
        let text: string;
        try {
            const st = fs.statSync(f.path);
            if (!st.isFile()) { sources.push({ ...f, status: 'unreadable', error: 'ファイルではありません' }); continue; }
            if (st.size > MAX_SETTINGS_BYTES) { sources.push({ ...f, status: 'unreadable', error: `大きすぎます（${st.size} バイト）` }); continue; }
            text = fs.readFileSync(f.path, 'utf8');
        } catch (e) {
            const code = (e as NodeJS.ErrnoException)?.code;
            sources.push(code === 'ENOENT' || code === 'ENOTDIR' ? { ...f, status: 'missing' } : { ...f, status: 'unreadable', error: String((e as Error)?.message || e) });
            continue;
        }
        let tree: unknown;
        try { tree = parseJsonc(text); } catch (e) { sources.push({ ...f, status: 'invalid', error: String((e as Error)?.message || e) }); continue; }
        const v = pickSetting(tree);
        if (v === undefined) { sources.push({ ...f, status: 'not-set' }); continue; }
        const list = Array.isArray(v) ? v : (typeof v === 'string' ? [v] : null);
        if (!list) { sources.push({ ...f, status: 'wrong-type', error: '文字の並び（フォルダの絶対パス）ではありません' }); continue; }
        const strs = list.filter((x): x is string => typeof x === 'string');
        raw.push(...strs);
        sources.push({ ...f, status: 'ok', count: strs.length });
    }
    return { raw, sources };
}

/** 設定が 1 つも無いときのわけ（AI に伝える文） */
export function settingsReason(sources: SettingsSource[]): string {
    const found = sources.filter((s) => s.status !== 'missing');
    if (!found.length) {
        return 'VS Code（Cursor・Kiro なども）・デスクトップ版の settings.json が見つかりません。Fractal の設定 fractal.canvas.iconLibraries にアイコン集のフォルダを足してもらってください';
    }
    const bad = sources.filter((s) => s.status === 'invalid' || s.status === 'unreadable' || s.status === 'wrong-type');
    if (bad.length && !sources.some((s) => s.status === 'ok')) {
        return '設定のファイルが読めません: ' + bad.map((s) => `${s.path}（${s.status}${s.error ? ' — ' + s.error : ''}）`).join(' / ');
    }
    return '設定 fractal.canvas.iconLibraries にアイコン集のフォルダがありません（VS Code かデスクトップ版の設定で、AWS などのアイコン集のフォルダを足してもらってください）';
}
