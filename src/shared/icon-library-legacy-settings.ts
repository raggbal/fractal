/**
 * icon-library-legacy-settings — 前の設定 fractal.canvas.iconLibraries（アイコン集のフォルダの並び）を settings.json から読む
 * （spec 20261216-0347-icon-library-manager D2 — 置き場 ~/.fractal/icon-libraries.json がまだ無いときに 1 回だけ移す、その手がかり）。
 *
 * - 読むだけ（書かない・消さない）。読む所は VS Code の仲間（Code・Code - Insiders・Cursor・Kiro・VSCodium・Antigravity — MCP の fractal_list_folders が
 *   globalStorage を探すのと同じ並び）の User/settings.json と、デスクトップ版（<userData>/User/settings.json — userData は既定の Fractal。
 *   FRACTAL_USER_DATA があればそれ — デスクトップ版の起動の決まりと同じ）。どの PC のアプリで最初に開いても、ほかのアプリの設定の集も移せる
 * - settings.json は JSONC（コメント・最後のカンマ — VS Code と同じ）。鍵は "fractal.canvas.iconLibraries"（ドット区切りの 1 つの鍵）か入れ子
 * - 見つかった並びを読んだ順につなぐ（同じフォルダは置き場の正典が 1 つにする）。ファイルごとの様子（sources）を返す — 中身（パス）は書き出さない
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/** VS Code の仲間（fractal-search.mjs の vscodeStatePaths と同じ並び） */
export const LEGACY_VSCODE_APPS = ['Code', 'Code - Insiders', 'Cursor', 'Kiro', 'VSCodium', 'Antigravity'];
/** デスクトップ版のアプリの名前（electron の app.setName — userData の既定のフォルダの名前） */
export const LEGACY_DESKTOP_APP = 'Fractal';
/** 読む settings.json の大きさの上限（ふつうは数 KB — 壊れた巨大なファイルで止まらない） */
const MAX_SETTINGS_BYTES = 4 * 1024 * 1024;

export type LegacySettingsStatus = 'ok' | 'missing' | 'unreadable' | 'invalid' | 'not-set' | 'wrong-type';
export interface LegacySettingsSource {
    app: string;
    path: string;
    status: LegacySettingsStatus;
    /** そのファイルの fractal.canvas.iconLibraries の行の数（status ok のとき） */
    count?: number;
}

/** OS ごとのアプリの設定の置き場（Application Support / %APPDATA% / ~/.config） */
function appDataDir(home: string, env: NodeJS.ProcessEnv): string {
    if (process.platform === 'darwin') { return path.join(home, 'Library', 'Application Support'); }
    if (process.platform === 'win32') { return env.APPDATA || path.join(home, 'AppData', 'Roaming'); }
    return env.XDG_CONFIG_HOME || path.join(home, '.config');
}

/** 読む settings.json の並び（VS Code の仲間 → デスクトップ版） */
export function legacyIconSettingsFiles(home: string = os.homedir(), env: NodeJS.ProcessEnv = process.env): Array<{ app: string; path: string }> {
    const base = appDataDir(home, env);
    const out = LEGACY_VSCODE_APPS.map((app) => ({ app, path: path.join(base, app, 'User', 'settings.json') }));
    const userData = env.FRACTAL_USER_DATA ? path.resolve(env.FRACTAL_USER_DATA) : path.join(base, LEGACY_DESKTOP_APP);
    out.push({ app: 'Fractal (desktop)', path: path.join(userData, 'User', 'settings.json') });
    return out;
}

/** JSONC（// と /* *\/ のコメント・最後のカンマ）を JSON.parse で読む（文字列の中はそのまま）。読めなければ例外 */
export function parseJsonc(text: string): unknown {
    const s = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
    let out = '';
    let i = 0;
    const n = s.length;
    // 1) コメントを外す（文字列の中は見ない）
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
    // 2) 最後のカンマ（, の後が空白だけで ] か }）を外す（文字列の外だけ）
    let res = '';
    let inStr = false;
    for (let k = 0; k < out.length; k++) {
        const c = out[k];
        if (inStr) {
            res += c;
            if (c === '\\') { res += out[k + 1] ?? ''; k++; } else if (c === '"') { inStr = false; }
            continue;
        }
        if (c === '"') { inStr = true; res += c; continue; }
        if (c === ',') {
            let m = k + 1;
            while (m < out.length && /\s/.test(out[m])) { m++; }
            if (out[m] === ']' || out[m] === '}') { continue; }
        }
        res += c;
    }
    return res.trim() === '' ? {} : JSON.parse(res);
}

function own(o: unknown, k: string): o is Record<string, unknown> {
    return !!o && typeof o === 'object' && !Array.isArray(o) && Object.prototype.hasOwnProperty.call(o, k);
}

/** 設定の木から fractal.canvas.iconLibraries の値（無ければ undefined — "fractal.canvas.iconLibraries" / fractal.canvas.iconLibraries の入れ子のどちらも） */
export function pickLegacyIconSetting(tree: unknown): unknown {
    if (own(tree, 'fractal.canvas.iconLibraries')) { return tree['fractal.canvas.iconLibraries']; }
    if (own(tree, 'fractal')) {
        const f = tree.fractal;
        if (own(f, 'canvas.iconLibraries')) { return f['canvas.iconLibraries']; }
        if (own(f, 'canvas') && own(f.canvas, 'iconLibraries')) { return f.canvas.iconLibraries; }
    }
    if (own(tree, 'fractal.canvas') && own(tree['fractal.canvas'], 'iconLibraries')) { return (tree['fractal.canvas'] as Record<string, unknown>).iconLibraries; }
    return undefined;
}

/**
 * 前の設定を全部読む: raw = 見つかった行（文字のもの）を読んだ順につないだ並び・sources = ファイルごとの様子（ok / missing（無い）/ unreadable（読めない・
 * 大きすぎる）/ invalid（JSONC として読めない）/ not-set（鍵が無い）/ wrong-type（文字の並びでない））
 */
export function readLegacyIconLibrarySettings(home: string = os.homedir(), env: NodeJS.ProcessEnv = process.env): { raw: string[]; sources: LegacySettingsSource[] } {
    const raw: string[] = [];
    const sources: LegacySettingsSource[] = [];
    for (const f of legacyIconSettingsFiles(home, env)) {
        let text: string;
        try {
            const st = fs.statSync(f.path);
            if (!st.isFile() || st.size > MAX_SETTINGS_BYTES) { sources.push({ ...f, status: 'unreadable' }); continue; }
            text = fs.readFileSync(f.path, 'utf8');
        } catch (e) {
            const code = (e as NodeJS.ErrnoException)?.code;
            sources.push({ ...f, status: code === 'ENOENT' || code === 'ENOTDIR' ? 'missing' : 'unreadable' });
            continue;
        }
        let tree: unknown;
        try { tree = parseJsonc(text); } catch { sources.push({ ...f, status: 'invalid' }); continue; }
        const v = pickLegacyIconSetting(tree);
        if (v === undefined) { sources.push({ ...f, status: 'not-set' }); continue; }
        const list = Array.isArray(v) ? v : (typeof v === 'string' ? [v] : null);
        if (!list) { sources.push({ ...f, status: 'wrong-type' }); continue; }
        const strs = list.filter((x): x is string => typeof x === 'string');
        raw.push(...strs);
        sources.push({ ...f, status: 'ok', count: strs.length });
    }
    return { raw, sources };
}
