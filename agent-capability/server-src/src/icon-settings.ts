/**
 * icon-settings.ts — Fractal の設定 fractal.canvas.iconLibraries（キャンバスのアイコン集のフォルダ）を読む（spec 20261215-2337-canvas-diagram D10）
 *
 * - 読むだけ（書かない）。読む所（iconSettingsFiles）:
 *   - VS Code の仲間（Code・Code - Insiders・Cursor・Kiro・VSCodium・Antigravity — fractal_list_folders が globalStorage を探すのと同じ並び）の
 *     User/settings.json と、profile ごとの User/profiles/<id>/settings.json（profile の名前は globalStorage/storage.json の userDataProfiles から）
 *   - Remote（SSH・WSL・Dev Containers — その機械で動く VS Code の server）の Machine の設定: ~/.vscode-server/data/Machine/settings.json など
 *   - デスクトップ版（Electron — <userData>/User/settings.json。userData は既定の置き場の Fractal。FRACTAL_USER_DATA があればそれ）
 * - settings.json は JSONC（コメント・最後のカンマ）。VS Code と同じく、誤りのある所（カンマの抜け・引用符の無い値など）は飛ばして、読める所は
 *   読む（parseJsonc — 誤りは行と列だけを返す: 2026-12-16 の見直し 7 / 12。ファイルの中身は返さない — 設定には鍵・パスワードがある）
 * - 鍵は "fractal.canvas.iconLibraries"（ドット区切りの 1 つの鍵）か入れ子（{ fractal: { canvas: { iconLibraries } } } など — デスクトップ版の設定は
 *   どちらも読む）
 * - 見つかった並びを読んだ順につなぐ（同じフォルダは正典 readIconLibrarySetting が 1 つにする）。見つからない・読めない・形が違うときはわけを
 *   ファイルごとに返す（sources — 呼ぶ側が AI に伝える）
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/** VS Code の仲間（fractal-search.mjs の vscodeStatePaths と同じ並び） */
export const VSCODE_APPS = ['Code', 'Code - Insiders', 'Cursor', 'Kiro', 'VSCodium', 'Antigravity'];
/** Remote の server の置き場（ホームの下 — <dir>/data/Machine/settings.json。VS Code の仲間の並び） */
export const REMOTE_SERVER_DIRS = ['.vscode-server', '.vscode-server-insiders', '.cursor-server', '.kiro-server', '.vscodium-server', '.antigravity-server'];
/** デスクトップ版のアプリの名前（electron の app.setName — userData の既定のフォルダの名前） */
export const DESKTOP_APP = 'Fractal';
/** 読む settings.json の大きさの上限（ふつうは数 KB — 壊れた巨大なファイルで止まらない） */
const MAX_SETTINGS_BYTES = 4 * 1024 * 1024;
/** 1 つのアプリの profile を読む数の上限 */
const MAX_PROFILES = 50;

export type SettingsFileStatus = 'ok' | 'missing' | 'unreadable' | 'invalid' | 'not-set' | 'wrong-type';
export interface SettingsSource {
    app: string;
    path: string;
    status: SettingsFileStatus;
    /** そのファイルの fractal.canvas.iconLibraries の行の数（status ok のとき） */
    count?: number;
    /** わけ（中身は入れない — 行と列・大きさ・権限など） */
    error?: string;
    /** JSONC の誤りの所（行・列 — 1 から）。誤りを飛ばして読めた所は読む（VS Code と同じ） */
    jsonErrors?: Array<{ line: number; column: number; code: string }>;
}

/** OS ごとのアプリの設定の置き場（Application Support / %APPDATA% / ~/.config） */
function appDataDir(): string {
    const home = os.homedir();
    if (process.platform === 'darwin') { return path.join(home, 'Library', 'Application Support'); }
    if (process.platform === 'win32') { return process.env.APPDATA || path.join(home, 'AppData', 'Roaming'); }
    return process.env.XDG_CONFIG_HOME || path.join(home, '.config');
}

/** VS Code の仲間の profile（User/profiles/<id> — 名前は globalStorage/storage.json の userDataProfiles。読めなければ id） */
function profileFiles(app: string, userDir: string): Array<{ app: string; path: string }> {
    let ids: string[];
    try { ids = fs.readdirSync(path.join(userDir, 'profiles'), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort(); } catch { return []; }
    const names = new Map<string, string>();
    try {
        const st = fs.statSync(path.join(userDir, 'globalStorage', 'storage.json'));
        if (st.isFile() && st.size <= MAX_SETTINGS_BYTES) {
            const tree = parseJsonc(fs.readFileSync(path.join(userDir, 'globalStorage', 'storage.json'), 'utf8')).value as Record<string, unknown> | undefined;
            const list = tree && Array.isArray(tree.userDataProfiles) ? tree.userDataProfiles : [];
            for (const p of list) {
                if (p && typeof p === 'object' && typeof (p as Record<string, unknown>).location === 'string' && typeof (p as Record<string, unknown>).name === 'string') {
                    names.set(String((p as Record<string, unknown>).location), String((p as Record<string, unknown>).name));
                }
            }
        }
    } catch { /* 名前が読めなければ id */ }
    return ids.slice(0, MAX_PROFILES).map((id) => ({ app: `${app}（profile: ${names.get(id) || id}）`, path: path.join(userDir, 'profiles', id, 'settings.json') }));
}

/** 読む settings.json の並び（VS Code の仲間の User → その profile → Remote の Machine → デスクトップ版） */
export function iconSettingsFiles(): Array<{ app: string; path: string }> {
    const base = appDataDir();
    const out: Array<{ app: string; path: string }> = [];
    for (const app of VSCODE_APPS) {
        const userDir = path.join(base, app, 'User');
        out.push({ app, path: path.join(userDir, 'settings.json') });
        out.push(...profileFiles(app, userDir));
    }
    const home = os.homedir();
    for (const dir of REMOTE_SERVER_DIRS) { out.push({ app: `Remote（${dir}・Machine）`, path: path.join(home, dir, 'data', 'Machine', 'settings.json') }); }
    const userData = process.env.FRACTAL_USER_DATA ? path.resolve(process.env.FRACTAL_USER_DATA) : path.join(base, DESKTOP_APP);
    out.push({ app: 'Fractal (desktop)', path: path.join(userData, 'User', 'settings.json') });
    return out;
}

// ─── JSONC（VS Code と同じく、誤りを飛ばして読める所を読む）─────────────────────

type TokKind = '{' | '}' | '[' | ']' | ':' | ',' | 'string' | 'number' | 'literal' | 'unknown' | 'eof';
interface Tok { kind: TokKind; value?: unknown; pos: number }

/**
 * JSONC を読む（コメント // ・ブロックのコメント・最後のカンマを許す）。誤り（カンマ・コロンの抜け・引用符の無い値・閉じ忘れなど）は飛ばして、
 * 読める所の値を返す（VS Code の jsonc-parser と同じ考え — 1 つの誤りで設定全体を捨てない）。errors は誤りの所（行・列 — 中身は返さない）
 */
export function parseJsonc(text: string): { value: unknown; errors: Array<{ line: number; column: number; code: string }> } {
    const s = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
    const n = s.length;
    let i = 0;
    const errors: Array<{ line: number; column: number; code: string }> = [];
    const where = (pos: number) => {
        let line = 1, col = 1;
        for (let k = 0; k < pos && k < n; k++) { if (s.charCodeAt(k) === 10) { line++; col = 1; } else { col++; } }
        return { line, column: col };
    };
    const fail = (code: string, pos: number) => { if (errors.length < 20) { errors.push({ code, ...where(pos) }); } };
    const isDelim = (c: string) => /[\s{}[\]:,"/]/.test(c);
    const next = (): Tok => {
        for (;;) {
            while (i < n && /\s/.test(s[i])) { i++; }
            if (s[i] === '/' && s[i + 1] === '/') { while (i < n && s[i] !== '\n') { i++; } continue; }
            if (s[i] === '/' && s[i + 1] === '*') {
                const e = s.indexOf('*/', i + 2);
                if (e < 0) { fail('unterminated-comment', i); i = n; } else { i = e + 2; }
                continue;
            }
            break;
        }
        if (i >= n) { return { kind: 'eof', pos: n }; }
        const pos = i, c = s[i];
        if ('{}[]:,'.indexOf(c) >= 0) { i++; return { kind: c as TokKind, pos }; }
        if (c === '"') {
            let j = i + 1, out = '';
            while (j < n && s[j] !== '"' && s[j] !== '\n') {
                if (s[j] === '\\' && j + 1 < n) {
                    const e = s[j + 1];
                    if (e === 'u' && /^[0-9a-fA-F]{4}$/.test(s.slice(j + 2, j + 6))) { out += String.fromCharCode(parseInt(s.slice(j + 2, j + 6), 16)); j += 6; continue; }
                    out += ({ n: '\n', t: '\t', r: '\r', b: '\b', f: '\f' } as Record<string, string>)[e] ?? e;
                    j += 2;
                    continue;
                }
                out += s[j++];
            }
            if (s[j] !== '"') { fail('unterminated-string', pos); i = j; return { kind: 'string', value: out, pos }; }
            i = j + 1;
            return { kind: 'string', value: out, pos };
        }
        let j = i;
        while (j < n && !isDelim(s[j])) { j++; }
        if (j === i) { j++; }
        const word = s.slice(i, j);
        i = j;
        if (/^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/.test(word)) { return { kind: 'number', value: Number(word), pos }; }
        if (word === 'true' || word === 'false' || word === 'null') { return { kind: 'literal', value: word === 'true' ? true : (word === 'false' ? false : null), pos }; }
        return { kind: 'unknown', pos };
    };
    let tok = next();
    // 今の字句（関数で読む — take() が tok を進めるので、TypeScript の型の絞り込みを効かせない）
    const cur = (): Tok => tok;
    const take = () => { const t = tok; tok = next(); return t; };
    const startsValue = (t: Tok) => t.kind === '{' || t.kind === '[' || t.kind === 'string' || t.kind === 'number' || t.kind === 'literal';
    /** 誤りの後: 今の入れ物の次の区切り（stop のどれか）まで飛ばす（中の {} [] は丸ごと） */
    const skipUntil = (stop: TokKind[]) => {
        let depth = 0;
        while (cur().kind !== 'eof') {
            if (depth === 0 && stop.indexOf(cur().kind) >= 0) { return; }
            if (cur().kind === '{' || cur().kind === '[') { depth++; } else if ((cur().kind === '}' || cur().kind === ']') && depth > 0) { depth--; } else if (cur().kind === '}' || cur().kind === ']') { return; }
            take();
        }
    };
    const value = (): unknown => {
        if (cur().kind === '{') { return object(); }
        if (cur().kind === '[') { return array(); }
        if (cur().kind === 'string' || cur().kind === 'number' || cur().kind === 'literal') { return take().value; }
        fail('value-expected', cur().pos);
        return undefined;
    };
    const object = (): Record<string, unknown> => {
        take();   // {
        const o: Record<string, unknown> = Object.create(null);
        for (;;) {
            if (cur().kind === '}') { take(); return o; }
            if (cur().kind === 'eof') { fail('close-brace-expected', cur().pos); return o; }
            if (cur().kind === ',') { fail('property-expected', cur().pos); take(); continue; }
            if (cur().kind !== 'string') { fail('property-name-expected', cur().pos); skipUntil([',', '}']); if (cur().kind === ',') { take(); } continue; }
            const key = String(take().value);
            if (cur().kind === ':') { take(); } else { fail('colon-expected', cur().pos); }
            if (startsValue(cur())) { o[key] = value(); } else { fail('value-expected', cur().pos); skipUntil([',', '}']); }
            if (cur().kind === ',') { take(); continue; }
            if (cur().kind === '}' || cur().kind === 'eof') { continue; }
            fail('comma-expected', cur().pos);
            if (cur().kind !== 'string') { skipUntil([',', '}']); if (cur().kind === ',') { take(); } }
        }
    };
    const array = (): unknown[] => {
        take();   // [
        const a: unknown[] = [];
        for (;;) {
            if (cur().kind === ']') { take(); return a; }
            if (cur().kind === 'eof') { fail('close-bracket-expected', cur().pos); return a; }
            if (cur().kind === ',') { fail('value-expected', cur().pos); take(); continue; }
            if (startsValue(cur())) { a.push(value()); } else { fail('value-expected', cur().pos); skipUntil([',', ']']); }
            if (cur().kind === ',') { take(); continue; }
            if (cur().kind === ']' || cur().kind === 'eof') { continue; }
            fail('comma-expected', cur().pos);
            if (!startsValue(cur())) { skipUntil([',', ']']); if (cur().kind === ',') { take(); } }
        }
    };
    if (cur().kind === 'eof') { return { value: {}, errors }; }
    const v = value();
    if (cur().kind !== 'eof') { fail('end-expected', cur().pos); }
    return { value: v, errors };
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

/** JSONC の誤りの所の短い文（中身は入れない） */
function errorsText(errs: Array<{ line: number; column: number }>): string {
    return 'JSON として読めない所があります（' + errs.slice(0, 3).map((e) => `行 ${e.line}・列 ${e.column}`).join(' / ') + (errs.length > 3 ? ` ほか ${errs.length - 3} か所` : '') + '）';
}

/**
 * 設定を全部読む: raw = 見つかった行を読んだ順につないだ並び（正典 listCanvasIconLibraries / placeCanvasIcon に渡す値）・sources = ファイルごとの
 * 様子（ok / missing（無い）/ unreadable（読めない）/ invalid（読める所に鍵が無く、誤りがある）/ not-set（鍵が無い）/ wrong-type（文字の並びでない））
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
            sources.push(code === 'ENOENT' || code === 'ENOTDIR' ? { ...f, status: 'missing' } : { ...f, status: 'unreadable', error: code ? `読めません（${code}）` : '読めません' });
            continue;
        }
        const parsed = parseJsonc(text);
        const errs = parsed.errors.length ? { jsonErrors: parsed.errors } : {};
        const v = pickSetting(parsed.value);
        if (v === undefined) {
            sources.push(parsed.errors.length ? { ...f, status: 'invalid', error: errorsText(parsed.errors), ...errs } : { ...f, status: 'not-set' });
            continue;
        }
        const list = Array.isArray(v) ? v : (typeof v === 'string' ? [v] : null);
        if (!list) { sources.push({ ...f, status: 'wrong-type', error: '文字の並び（フォルダの絶対パス）ではありません', ...errs }); continue; }
        const strs = list.filter((x): x is string => typeof x === 'string');
        raw.push(...strs);
        sources.push({ ...f, status: 'ok', count: strs.length, ...(parsed.errors.length ? { error: errorsText(parsed.errors) + ' — 読める所だけ読みました', ...errs } : {}) });
    }
    return { raw, sources };
}

/** 設定が 1 つも無いときのわけ（AI に伝える文 — 設定の中身は入れない） */
export function settingsReason(sources: SettingsSource[]): string {
    const found = sources.filter((s) => s.status !== 'missing');
    if (!found.length) {
        return 'VS Code（Cursor・Kiro なども — profile ごとの設定も）・Remote の Machine の設定・デスクトップ版の settings.json が見つかりません。Fractal の設定 fractal.canvas.iconLibraries にアイコン集のフォルダを足してもらってください';
    }
    const bad = sources.filter((s) => s.status === 'invalid' || s.status === 'unreadable' || s.status === 'wrong-type');
    if (bad.length && !sources.some((s) => s.status === 'ok')) {
        return '設定のファイルが読めません: ' + bad.map((s) => `${s.path}（${s.status}${s.error ? ' — ' + s.error : ''}）`).join(' / ');
    }
    return '設定 fractal.canvas.iconLibraries にアイコン集のフォルダがありません（VS Code かデスクトップ版の設定で、AWS などのアイコン集のフォルダを足してもらってください）';
}
