/**
 * host-capabilities — what the host the extension runs in can do, for the buttons and keys of the editors of a file opened
 * on its own (spec 20261217-1248-desktop-standalone-files D7: the desktop app shows no button / item for what it cannot do).
 *
 * The decision is the host's (the provider passes the marks into the page's HTML — data-show-open-in-text-editor /
 * data-host-chat); the webview never tells the surface itself (ADRL-0008 "分岐は host 側", ADR-0015). The desktop app runs
 * the extension on the vscode shim (ADR-0013 — env.appName "Fractal", as notifyAutoSync / notifyDropWithoutPath read it): it
 * has no text editor of its own, so "Open in Text Editor" would only hand the file to another app (a .out / .canvas to none),
 * and no chat — Cmd+L selects the lines in VS Code's text editor for the chat.
 */

export interface HostCapabilities {
    /** VS Code's text editor: "Open in Text Editor" / "Open as Text", and the line selection Cmd+L makes for the chat */
    textEditor: boolean;
}

/** The marks for this host (VS Code: everything; the desktop app: no text editor, no chat). */
export function hostCapabilities(vscodeNs: { env?: { appName?: unknown } } | undefined): HostCapabilities {
    const desktop = /fractal/i.test(String(vscodeNs?.env?.appName ?? ''));
    return { textEditor: !desktop };
}
