/**
 * vscode.ExtensionContext for the bundled extension.
 * extensionUri / extensionPath = the folder that holds out/, media/, vendor/ and package.json
 * (dev: the repo root; packaged: <Resources>/ext). Storage lives in the app's userData folder:
 *   globalState.json, workspaceState.json, globalStorage/<extensionId>/, logs/<extensionId>/,
 *   secrets.json (context.secrets — each value encrypted by the system's secure storage, spec 20261214-0000-gdrive-sync D2).
 * storageUri is undefined like VS Code without a workspace.
 */
import * as fs from 'fs';
import * as path from 'path';
import { Uri } from './uri';
import { EventEmitter } from './events';
import { ExtensionKind, ExtensionMode } from './types';
import { readJsonFileSync, writeFileAtomicSync } from './json-store';
import type { FileMemento } from './memento';
import type { SecretCipherAdapter, ShimLogger } from './adapters';

export interface ExtensionContextOptions {
    extensionRoot: string;
    userDataDir: string;
    extensionId: string;
    globalState: FileMemento;
    workspaceState: FileMemento;
    /** Encrypts context.secrets on disk (Electron safeStorage). Without it, or when unavailable: memory only. */
    secretCipher?: SecretCipherAdapter;
    log?: ShimLogger;
}

/** The secrets file name in userData (values only as ciphertext — the key names are not secret). */
export const SECRETS_FILE = 'secrets.json';

/**
 * vscode.SecretStorage of the desktop app (the same API as VS Code: get / store / delete / keys / onDidChange). With a cipher that
 * is available, values persist across restarts in <userData>/secrets.json as base64 ciphertext (0600, replaced atomically); a value
 * that cannot be decrypted (the keychain item was removed) reads as unset. Without one, values stay in memory only — a secret is
 * never written as plain text. Values and ciphertext never go to the log.
 */
class ShimSecretStorage {
    private readonly emitter = new EventEmitter<{ key: string }>();
    readonly onDidChange = this.emitter.event;
    private readonly memory = new Map<string, string>();
    /** key → base64 ciphertext (from the file) */
    private entries: Record<string, string> | null = null;
    private warnedUnavailable = false;

    constructor(private readonly filePath: string, private readonly cipher: SecretCipherAdapter | undefined, private readonly log: ShimLogger | undefined) {}

    private async canPersist(): Promise<boolean> {
        if (!this.cipher) {
            return false;
        }
        let ok = false;
        try {
            ok = await this.cipher.isAvailable();
        } catch {
            ok = false;
        }
        if (!ok && !this.warnedUnavailable) {
            this.warnedUnavailable = true;
            this.log?.warn('[vscode-shim] secrets: the system secure storage is not available; sign-ins are kept only until the app quits');
        }
        return ok;
    }

    private load(): Record<string, string> {
        if (this.entries) {
            return this.entries;
        }
        const out: Record<string, string> = Object.create(null);
        const r = readJsonFileSync(this.filePath);
        if (r.kind === 'ok' && r.value && typeof r.value === 'object' && !Array.isArray(r.value)) {
            const e = (r.value as { entries?: unknown }).entries;
            if (e && typeof e === 'object' && !Array.isArray(e)) {
                for (const [k, v] of Object.entries(e as Record<string, unknown>)) {
                    if (typeof v === 'string') {
                        out[k] = v;
                    }
                }
            }
        } else if (r.kind === 'invalid') {
            this.log?.warn(`[vscode-shim] secrets: ${this.filePath} could not be read; starting empty`);
        }
        this.entries = out;
        return out;
    }

    private save(): void {
        writeFileAtomicSync(this.filePath, JSON.stringify({ version: 1, entries: this.entries || {} }, null, 2), 0o600);
    }

    async get(key: string): Promise<string | undefined> {
        if (this.memory.has(key)) {
            return this.memory.get(key);
        }
        if (!this.cipher) {
            return undefined;
        }
        const enc = this.load()[key];
        if (enc === undefined || !(await this.canPersist())) {
            return undefined;
        }
        let out: { value: string; reencrypt?: boolean };
        try {
            out = await this.cipher.decrypt(Buffer.from(enc, 'base64'));
        } catch {
            this.log?.warn(`[vscode-shim] secrets: the stored value of ${key} could not be decrypted; treating it as unset`);
            return undefined;
        }
        // a store / delete while decrypting wins
        if (this.memory.has(key) || this.load()[key] !== enc) {
            return this.memory.get(key);
        }
        this.memory.set(key, out.value);
        if (out.reencrypt) {
            try {
                await this.persist(key, out.value);
            } catch {
                /* the old ciphertext still decrypts */
            }
        }
        return out.value;
    }

    /** Encrypts and writes one value (only while the system secure storage is available) */
    private async persist(key: string, value: string): Promise<void> {
        if (!(await this.canPersist())) {
            return;
        }
        const enc = (await this.cipher!.encrypt(value)).toString('base64');
        // a later store / delete of the same key wins
        if (this.memory.get(key) !== value) {
            return;
        }
        this.load()[key] = enc;
        this.save();
    }

    async store(key: string, value: string): Promise<void> {
        const v = String(value);
        this.memory.set(key, v);
        await this.persist(key, v);
        this.emitter.fire({ key });
    }

    async delete(key: string): Promise<void> {
        this.memory.delete(key);
        if (this.cipher) {
            const entries = this.load();
            if (key in entries) {
                delete entries[key];
                this.save();
            }
        }
        this.emitter.fire({ key });
    }

    async keys(): Promise<string[]> {
        const all = new Set(this.memory.keys());
        if (this.cipher && (await this.canPersist())) {
            for (const k of Object.keys(this.load())) {
                all.add(k);
            }
        }
        return Array.from(all);
    }
}

export interface ShimExtensionContext {
    subscriptions: Array<{ dispose(): unknown }>;
    extensionUri: Uri;
    extensionPath: string;
    asAbsolutePath(relativePath: string): string;
    globalState: FileMemento;
    workspaceState: FileMemento;
    secrets: unknown;
    globalStorageUri: Uri;
    globalStoragePath: string;
    storageUri: Uri | undefined;
    storagePath: string | undefined;
    logUri: Uri;
    logPath: string;
    extensionMode: number;
    extension: unknown;
    environmentVariableCollection: unknown;
    languageModelAccessInformation: unknown;
}

export function createExtensionContext(o: ExtensionContextOptions): ShimExtensionContext {
    const extensionPath = path.resolve(o.extensionRoot);
    const globalStoragePath = path.join(o.userDataDir, 'globalStorage', o.extensionId);
    const logPath = path.join(o.userDataDir, 'logs', o.extensionId);
    let packageJSON: unknown = {};
    try {
        packageJSON = JSON.parse(fs.readFileSync(path.join(extensionPath, 'package.json'), 'utf8'));
    } catch {
        packageJSON = {};
    }
    const secrets = new ShimSecretStorage(path.join(o.userDataDir, SECRETS_FILE), o.secretCipher, o.log);
    const extensionUri = Uri.file(extensionPath);
    return {
        subscriptions: [],
        extensionUri,
        extensionPath,
        asAbsolutePath: (relativePath: string) => path.join(extensionPath, relativePath),
        globalState: o.globalState,
        workspaceState: o.workspaceState,
        // spec 20261214-0000-gdrive-sync D2: encrypted by the system's secure storage (safeStorage) and kept across restarts;
        // memory only when it is not available (S3 / translate keep their keys in settings as before)
        secrets: {
            get: (key: string) => secrets.get(key),
            store: (key: string, value: string) => secrets.store(key, value),
            delete: (key: string) => secrets.delete(key),
            keys: () => secrets.keys(),
            onDidChange: secrets.onDidChange,
        },
        globalStorageUri: Uri.file(globalStoragePath),
        globalStoragePath,
        storageUri: undefined,
        storagePath: undefined,
        logUri: Uri.file(logPath),
        logPath,
        extensionMode: ExtensionMode.Production,
        extension: {
            id: o.extensionId,
            extensionUri,
            extensionPath,
            isActive: true,
            packageJSON,
            extensionKind: ExtensionKind.UI,
            exports: undefined,
            activate: async () => undefined,
        },
        environmentVariableCollection: {
            persistent: false,
            description: undefined,
            replace: () => undefined,
            append: () => undefined,
            prepend: () => undefined,
            get: () => undefined,
            forEach: () => undefined,
            delete: () => undefined,
            clear: () => undefined,
            getScoped: () => undefined,
        },
        languageModelAccessInformation: {
            onDidChange: new EventEmitter<void>().event,
            canSendRequest: () => undefined,
        },
    };
}
