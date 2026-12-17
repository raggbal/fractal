/**
 * The extension's keybindings in the desktop app (spec 20261217-1248-desktop-standalone-files D7: an editor of a file
 * opened on its own takes the same keys as in VS Code — Cmd+. for the md source, …). VS Code runs package.json
 * contributes.keybindings itself (the webview forwards the keys it leaves alone); the desktop app has no such dispatcher,
 * so the shell turns them into menu items of the View menu with their accelerators — for the panel the window shows
 * (their when-clause: activeCustomEditorId / activeWebviewPanelId). On macOS the page sees a key first, so one the page
 * handles itself (Cmd+Z, Cmd+] …) stays the page's, exactly as in VS Code.
 * Read from package.json (the canon) — not a list of our own. Left out: a key the app menu has already, a chord, and the
 * commands that need something the desktop app does not have (DESKTOP_UNAVAILABLE).
 * No Electron import: unit-tested headless.
 */
import { evaluateWhen, type WhenContext } from './sidebar-contributes';

export interface EditorKeybinding {
    command: string;
    /** Electron accelerator ("Cmd+Shift+.") */
    accelerator: string;
    when?: string;
    /** the command's title (package.json contributes.commands, %key% from package.nls.json) */
    title: string;
}

/** Commands the desktop app does not offer as a key, and why (D7). */
export const DESKTOP_UNAVAILABLE: Readonly<Record<string, string>> = {
    // VS Code's text editor — the desktop app has none (host-capabilities.ts)
    'fractal.openAsText': 'no text editor',
    // the page handles Cmd+Z / Cmd+Shift+Z / Cmd+Y itself, and Edit ▸ Undo / Redo are there
    'fractal.undo': 'the page and Edit ▸ Undo',
    'fractal.redo': 'the page and Edit ▸ Redo',
};

const NAMED_KEYS: Record<string, string> = {
    enter: 'Enter',
    escape: 'Escape',
    tab: 'Tab',
    space: 'Space',
    backspace: 'Backspace',
    delete: 'Delete',
    insert: 'Insert',
    home: 'Home',
    end: 'End',
    pageup: 'PageUp',
    pagedown: 'PageDown',
    up: 'Up',
    down: 'Down',
    left: 'Left',
    right: 'Right',
    '+': 'Plus',
};

/** VS Code's key ("cmd+shift+.") → an Electron accelerator ("Cmd+Shift+."); undefined for a chord or a key it cannot say. */
export function toAccelerator(key: string): string | undefined {
    const k = key.trim().toLowerCase();
    if (!k || /\s/.test(k)) {
        return undefined; // a chord ("cmd+k cmd+s")
    }
    // the last part is the key; '+' itself may be the key ("cmd++")
    const parts = k.endsWith('++') ? [...k.slice(0, -2).split('+'), '+'] : k.split('+');
    const keyPart = parts.pop() ?? '';
    const mods: string[] = [];
    for (const m of parts) {
        if (m === 'cmd' || m === 'meta' || m === 'win') {
            mods.push('Cmd');
        } else if (m === 'ctrl') {
            mods.push('Ctrl');
        } else if (m === 'shift') {
            mods.push('Shift');
        } else if (m === 'alt' || m === 'option') {
            mods.push('Alt');
        } else {
            return undefined;
        }
    }
    let name: string | undefined;
    if (NAMED_KEYS[keyPart]) {
        name = NAMED_KEYS[keyPart];
    } else if (/^f([1-9]|1[0-9]|2[0-4])$/.test(keyPart)) {
        name = keyPart.toUpperCase();
    } else if (keyPart.length === 1 && /[a-z0-9.,/\\[\]`;'=\-]/.test(keyPart)) {
        name = keyPart.toUpperCase();
    }
    return name ? [...mods, name].join('+') : undefined;
}

/** An accelerator in one spelling (CmdOrCtrl resolved for the platform, modifiers sorted) — to tell a key the menu has. */
export function canonicalAccelerator(acc: string, platform: string): string {
    const parts = acc.split('+').map((p) => p.trim()).filter((p) => p !== '');
    const key = (parts.pop() ?? '').toUpperCase();
    const mods = parts.map((m) => {
        const x = m.toLowerCase();
        if (x === 'cmdorctrl' || x === 'commandorcontrol') {
            return platform === 'darwin' ? 'Cmd' : 'Ctrl';
        }
        if (x === 'cmd' || x === 'command' || x === 'meta' || x === 'super') {
            return 'Cmd';
        }
        if (x === 'ctrl' || x === 'control') {
            return 'Ctrl';
        }
        if (x === 'alt' || x === 'option' || x === 'altgr') {
            return 'Alt';
        }
        if (x === 'shift') {
            return 'Shift';
        }
        return m;
    });
    return [...new Set(mods)].sort().concat(key).join('+');
}

/** package.json contributes.keybindings → the ones with a key on this platform, with their command's title. */
export function readEditorKeybindings(pkg: unknown, nls: Record<string, string>, platform: string): EditorKeybinding[] {
    const contributes = (pkg as { contributes?: { keybindings?: unknown; commands?: unknown } } | undefined)?.contributes;
    const titles = new Map<string, string>();
    for (const c of Array.isArray(contributes?.commands) ? contributes!.commands : []) {
        const { command, title } = (c ?? {}) as { command?: unknown; title?: unknown };
        if (typeof command === 'string' && typeof title === 'string') {
            const m = /^%(.+)%$/.exec(title);
            titles.set(command, m ? nls[m[1]] ?? m[1] : title);
        }
    }
    const out: EditorKeybinding[] = [];
    for (const kb of Array.isArray(contributes?.keybindings) ? (contributes!.keybindings as unknown[]) : []) {
        const { command, key, mac, when } = (kb ?? {}) as { command?: unknown; key?: unknown; mac?: unknown; when?: unknown };
        if (typeof command !== 'string' || !command || command.startsWith('-')) {
            continue;
        }
        const raw = platform === 'darwin' && typeof mac === 'string' ? mac : typeof key === 'string' ? key : undefined;
        const accelerator = raw ? toAccelerator(raw) : undefined;
        if (!accelerator) {
            continue;
        }
        out.push({ command, accelerator, when: typeof when === 'string' ? when : undefined, title: titles.get(command) ?? command });
    }
    return out;
}

/** The when-clause context of the panel a window shows: a file on its own (custom editor) or another webview panel. */
export function editorKeyContext(shown: { viewType: string; customEditor: boolean } | undefined): WhenContext {
    return {
        activeCustomEditorId: shown?.customEditor ? shown.viewType : '',
        activeWebviewPanelId: shown && !shown.customEditor ? shown.viewType : '',
        editorTextFocus: false,
    };
}

/**
 * The keybindings that hold for this context — minus the keys the menu has already (`taken`, canonicalAccelerator), the
 * commands the desktop app does not offer (DESKTOP_UNAVAILABLE) and any second binding of one command to one key.
 */
export function editorKeysFor(all: readonly EditorKeybinding[], ctx: WhenContext, taken: ReadonlySet<string>, platform: string): EditorKeybinding[] {
    const seen = new Set<string>();
    const out: EditorKeybinding[] = [];
    for (const kb of all) {
        if (Object.prototype.hasOwnProperty.call(DESKTOP_UNAVAILABLE, kb.command)) {
            continue;
        }
        const canon = canonicalAccelerator(kb.accelerator, platform);
        if (taken.has(canon) || seen.has(canon) || !evaluateWhen(kb.when, ctx)) {
            continue;
        }
        seen.add(canon);
        out.push(kb);
    }
    return out;
}
