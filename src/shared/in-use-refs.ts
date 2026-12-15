/**
 * in-use-refs.ts — 開いている Fractal の画面のメモリの中にしか無い「使っているもの」を、note の外の小さなファイルに書き出す / 読む
 * （vscode に依存しない — 拡張機能・デスクトップ版・MCP の fractal_cleanup が同じ関数を通る）。
 *
 * spec 20261216-0102-mcp-remaining-parity D5（見直し 3 回目 b の 1）: 画面で切り取り / コピー中のノードの page・画像・添付・キャンバス（貼るまで
 * .out に無い — OutlinerClipboardStore）と、VS Code のエディタで保存していない note の文書は、その process のメモリの中にしか無い。画面の
 * Clean Unused Files はそれを数えるが、ほかの process（MCP の fractal_cleanup・別のウィンドウの Clean Unused Files）は数えられず、切り取り中の
 * ノードの画像を「使われていない」としてゴミ箱へ移していた。画面（process ごと）がここへ書き、数える側が読む。
 *
 * - 置き場: ~/.fractal/in-use/<pid>.json（Windows は %USERPROFILE%\.fractal\in-use — 一覧 .fractal・同期の基準 sync-base と同じ ~/.fractal）。
 *   process ごとに 1 つ（切り取り中のノードは process に 1 つ — VS Code のウィンドウ・デスクトップ版ごと。note をまたぐのでパスで持つ）
 * - 中身: { version: 1, pid, updatedAt, clipboard: [{ absPath, from }], unsaved: [absPath] } — 使っているファイルのパスだけ（本文は書かない）
 * - 書く: 切り取り / コピーのたび・保存していない文書の組が変わったとき（同じなら書かない・両方とも空なら消す）。終わるときに消す。
 *   落ちて残った印（その pid の process が無い）は、読む側が数えない・次に書く process が片付ける
 * - 読む: 生きている process の印だけ（自分の印は除ける — 自分のメモリを直に数える）。読めない印（壊れた JSON・知らない形）は unreadable —
 *   数える側は、何が使われているか分からないので消さない（掃除の正典 notes-cleanup-run の unsavedDocsUnder に渡して、その note を数えない）
 * - 書けない・読めないときは画面の操作を止めない（console に出すだけ）
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/** 使っているもの（掃除の正典 notes-cleanup-run の clipboardRefs・unsavedDocsUnder と同じ形） */
export interface InUseState {
    clipboard: Array<{ absPath: string; from: string }>;
    unsaved: string[];
}

/** 読んだ結果（生きている process の印を合わせたもの） */
export interface InUseRead extends InUseState {
    /** 読めなかった印のファイル（生きている process のもの — その process が何を使っているか分からない） */
    unreadable: string[];
    /** 数えた印の数（生きている process） */
    writers: number;
}

interface InUseFile {
    version: 1;
    pid: number;
    updatedAt: string;
    clipboard: Array<{ absPath: string; from: string }>;
    unsaved: string[];
}

const FILE_RE = /^(\d+)\.json$/;

/** 印の置き場（mac / Linux は ~/.fractal/in-use、Windows は %USERPROFILE%\.fractal\in-use） */
export function inUseRefsDir(home: string = os.homedir()): string {
    return path.join(home, '.fractal', 'in-use');
}

/** その pid の process が生きているか（EPERM = ほかのユーザーの process — 生きている） */
export function processAlive(pid: number): boolean {
    if (!Number.isInteger(pid) || pid <= 0) { return false; }
    try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException)?.code === 'EPERM'; }
}

/** 印のファイルを消す（Fractal が書いた印だけ — 空になった・終わった・落ちた process の印・書きかけの一時ファイル。無ければ何もしない） */
function removeMark(p: string): void {
    try { fs.unlinkSync(p); } catch { /* 無い・ほかの process が先に消した */ }
}

function normalizeState(s: InUseState): InUseState {
    const seen = new Set<string>();
    const clipboard: InUseState['clipboard'] = [];
    for (const r of s.clipboard || []) {
        if (!r || typeof r.absPath !== 'string' || !r.absPath) { continue; }
        const abs = path.resolve(r.absPath);
        if (seen.has(abs)) { continue; }
        seen.add(abs);
        clipboard.push({ absPath: abs, from: String(r.from || 'outliner clipboard') });
    }
    const unsaved = Array.from(new Set((s.unsaved || []).filter((p) => typeof p === 'string' && p).map((p) => path.resolve(p)))).sort();
    return { clipboard, unsaved };
}

/**
 * この process の印を書く（clipboard も unsaved も空なら消す）。tmp に書いて rename（読む側が半端なファイルを読まない）。
 * 前に書いた中身と同じなら書かない。ほかの死んだ process の印を片付ける
 */
export function writeInUseRefs(state: InUseState, opts?: { dir?: string; pid?: number }): void {
    const dir = opts?.dir ?? inUseRefsDir();
    const pid = opts?.pid ?? process.pid;
    const file = path.join(dir, `${pid}.json`);
    const s = normalizeState(state);
    try {
        if (s.clipboard.length === 0 && s.unsaved.length === 0) {
            if (fs.existsSync(file)) { removeMark(file); }
            return;
        }
        // 自分だけが読み書きする（中身は note のファイルのパス — ほかのユーザーに見せない）
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        const body: InUseFile = { version: 1, pid, updatedAt: new Date().toISOString(), clipboard: s.clipboard, unsaved: s.unsaved };
        const tmp = path.join(dir, `.${pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`);
        try {
            fs.writeFileSync(tmp, JSON.stringify(body, null, 2), { encoding: 'utf8', mode: 0o600 });
            fs.renameSync(tmp, file);
        } catch (e) {
            removeMark(tmp);
            throw e;
        }
        // 落ちて残った印（その process が無い）を片付ける
        for (const name of fs.readdirSync(dir)) {
            const m = FILE_RE.exec(name);
            if (!m || Number(m[1]) === pid || processAlive(Number(m[1]))) { continue; }
            removeMark(path.join(dir, name));
        }
    } catch (e) {
        console.warn('[Fractal] could not write the in-use marks (~/.fractal/in-use):', e);
    }
}

/** この process の印を消す（終わるとき） */
export function removeInUseRefs(opts?: { dir?: string; pid?: number }): void {
    const dir = opts?.dir ?? inUseRefsDir();
    removeMark(path.join(dir, `${opts?.pid ?? process.pid}.json`));
}

/** 生きている process の印を読んで合わせる（excludePid = 自分 — 自分のメモリは直に数える） */
export function readInUseRefs(opts?: { dir?: string; excludePid?: number }): InUseRead {
    const dir = opts?.dir ?? inUseRefsDir();
    const out: InUseRead = { clipboard: [], unsaved: [], unreadable: [], writers: 0 };
    let names: string[];
    try { names = fs.readdirSync(dir); } catch { return out; }   // 無い = どの画面も印を書いていない
    const seen = new Set<string>();
    const unsaved = new Set<string>();
    for (const name of names.sort()) {
        const m = FILE_RE.exec(name);
        if (!m) { continue; }
        const pid = Number(m[1]);
        if (pid === opts?.excludePid || !processAlive(pid)) { continue; }
        const file = path.join(dir, name);
        let data: InUseFile;
        try {
            data = JSON.parse(fs.readFileSync(file, 'utf8'));
            if (!data || data.version !== 1 || !Array.isArray(data.clipboard) || !Array.isArray(data.unsaved)) { throw new Error('unknown shape'); }
        } catch {
            out.unreadable.push(file);
            continue;
        }
        out.writers++;
        for (const r of data.clipboard) {
            if (!r || typeof r.absPath !== 'string') { continue; }
            const abs = path.resolve(r.absPath);
            if (seen.has(abs)) { continue; }
            seen.add(abs);
            out.clipboard.push({ absPath: abs, from: `${String(r.from || 'outliner clipboard')} — Fractal pid ${pid}` });
        }
        for (const p of data.unsaved) { if (typeof p === 'string' && p) { unsaved.add(path.resolve(p)); } }
    }
    out.unsaved = Array.from(unsaved).sort();
    return out;
}

/** noteDir の中のパスだけ（保存していない文書 — 掃除の正典の unsavedDocsUnder の形） */
export function pathsUnder(noteDir: string, paths: readonly string[]): string[] {
    const root = path.resolve(noteDir);
    const prefix = root.endsWith(path.sep) ? root : root + path.sep;
    return paths.filter((p) => p === root || p.startsWith(prefix));
}

/**
 * 掃除の正典（notes-cleanup-run）に渡す、ほかの process の印の側（clipboardRefs・unsavedDocsUnder）。読めない印があれば、どの note も
 * 「保存していない文書がある」として数えない（その process が何を使っているか分からない — 消さない）
 */
export function inUseCleanupDeps(read: () => InUseRead): {
    clipboardRefs: () => Array<{ absPath: string; from: string }>;
    unsavedDocsUnder: (noteDir: string) => string[];
} {
    return {
        clipboardRefs: () => read().clipboard,
        unsavedDocsUnder: (noteDir: string) => {
            const r = read();
            return r.unreadable.length ? [...r.unreadable] : pathsUnder(noteDir, r.unsaved);
        },
    };
}

/**
 * この process の印を書き続ける（拡張機能の activate で 1 つ）: publish() を呼ぶたびに collect() を読み、前に書いたのと違えば書く（debounce — 打つたびの
 * 文書の変更の知らせで何度も書かない）。dispose() で印を消す
 */
export function createInUsePublisher(collect: () => InUseState, opts?: { dir?: string; pid?: number; debounceMs?: number }): { publish(): void; flush(): void; dispose(): void } {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let last = '';
    let disposed = false;
    const flush = () => {
        if (timer) { clearTimeout(timer); timer = null; }
        if (disposed) { return; }
        let s: InUseState;
        try { s = normalizeState(collect()); } catch (e) { console.warn('[Fractal] collecting the in-use marks failed:', e); return; }
        const key = JSON.stringify(s);
        if (key === last) { return; }
        last = key;
        writeInUseRefs(s, opts);
    };
    return {
        publish: () => {
            if (disposed) { return; }
            if (timer) { clearTimeout(timer); }
            timer = setTimeout(flush, opts?.debounceMs ?? 300);
        },
        flush,
        dispose: () => {
            if (timer) { clearTimeout(timer); timer = null; }
            disposed = true;
            if (last) { removeInUseRefs(opts); }
        },
    };
}
