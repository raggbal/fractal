/**
 * memory-remote — unit 用のメモリの中の同期の相手（src/sync-remote.ts の SyncRemote — spec 20261214-0000-gdrive-sync D5）
 *
 * S3 でない相手でも同期の仕組み（3-way・基準・削除の止め方・競合の写し・自動同期）が同じに動くことを確かめるためのもの。Drive に似せる:
 * 版の印は中身と関係の無い番号（Drive の headRevisionId と同じく書くたびに変わる）・md5 はいつも本当の中身の md5（Drive の md5Checksum）・
 * 消すとゴミ箱へ（trashed に残る）・条件付きの書き込みは版を確かめてから書く（違えば MemoryRemoteConflict — 取り直す）。
 * ネットワークには出ない。beforeWrite で「別の場所が同時に書いた」を差し込める。
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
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
} from '../../src/sync-remote';

/** 条件付きの書き込みが断られた（版が違う・もうある） */
export class MemoryRemoteConflict extends Error {
    constructor(readonly relPath: string) {
        super(`memory remote: revision changed: ${relPath}`);
        this.name = 'MemoryRemoteConflict';
    }
}

export interface MemoryObject {
    body: Buffer;
    revision: string;
    lastModified: Date;
}

const md5 = (b: Buffer): string => crypto.createHash('md5').update(b).digest('hex');
const sha256 = (b: Buffer): string => crypto.createHash('sha256').update(b).digest('hex');

/** 相手の中身（2 台のマシンで共有する — 1 回の操作ごとに remote() で SyncRemote を作る） */
export class MemoryStore {
    readonly objects = new Map<string, MemoryObject>();
    /** 消したもの（Drive のゴミ箱） */
    readonly trashed: Array<{ relPath: string; body: Buffer; revision: string }> = [];
    /** 呼ばれた操作（名前 relPath） */
    readonly calls: string[] = [];
    /** 書く前に呼ぶ（別の場所が同時に書いたことにする） */
    beforeWrite: ((relPath: string, store: MemoryStore) => void) | null = null;
    private seq = 0;
    private clock = Date.UTC(2026, 11, 14, 1, 0, 0);

    constructor(readonly id = 'folder-1') {}

    /** 別の場所が書いた（テストから直接） */
    put(relPath: string, body: string | Buffer): MemoryObject {
        const o: MemoryObject = { body: Buffer.from(body), revision: `rev-${++this.seq}`, lastModified: new Date(this.clock += 1000) };
        this.objects.set(relPath, o);
        return o;
    }

    text(relPath: string): string | undefined {
        const o = this.objects.get(relPath);
        return o ? o.body.toString('utf8') : undefined;
    }

    keys(): string[] {
        return Array.from(this.objects.keys()).sort();
    }

    remote(): SyncRemote {
        return new MemoryRemote(this);
    }
}

class MemoryRemote implements SyncRemote {
    readonly name = 'Memory';
    readonly baseLocation: SyncBaseLocation;

    constructor(private readonly store: MemoryStore) {
        this.baseLocation = { bucket: `mem:${store.id}`, prefix: '' };
    }

    private entry(relPath: string, o: MemoryObject): RemoteEntry {
        return { relPath, revision: o.revision, size: o.body.length, lastModified: o.lastModified, md5: md5(o.body) };
    }

    private check(relPath: string, cond: RemoteWriteCondition): void {
        if (this.store.beforeWrite) { this.store.beforeWrite(relPath, this.store); }
        const cur = this.store.objects.get(relPath);
        if (cond.ifAbsent && cur) { throw new MemoryRemoteConflict(relPath); }
        if (cond.ifRevision !== undefined && (!cur || cur.revision !== cond.ifRevision)) { throw new MemoryRemoteConflict(relPath); }
    }

    async list(): Promise<RemoteEntry[]> {
        this.store.calls.push('list');
        return this.store.keys().map((k) => this.entry(k, this.store.objects.get(k)!));
    }

    async stat(relPath: string): Promise<RemoteEntry | null> {
        this.store.calls.push(`stat ${relPath}`);
        const o = this.store.objects.get(relPath);
        return o ? this.entry(relPath, o) : null;
    }

    async readBuffer(relPath: string, maxBytes: number): Promise<RemoteContent | null> {
        this.store.calls.push(`readBuffer ${relPath}`);
        const o = this.store.objects.get(relPath);
        if (!o) { return null; }
        if (o.body.length > maxBytes) { throw new Error(`larger than ${maxBytes} bytes`); }
        return { body: Buffer.from(o.body), revision: o.revision, lastModified: o.lastModified };
    }

    async readToFile(relPath: string, destPath: string): Promise<RemoteFileRead | null> {
        this.store.calls.push(`readToFile ${relPath}`);
        const o = this.store.objects.get(relPath);
        if (!o) { return null; }
        fs.writeFileSync(destPath, o.body, { flag: 'wx' });
        return { revision: o.revision, lastModified: o.lastModified, size: o.body.length, sha256: sha256(o.body) };
    }

    async writeBuffer(relPath: string, body: Buffer, cond: RemoteWriteCondition): Promise<RemoteWritten> {
        this.store.calls.push(`write ${relPath}${cond.ifRevision !== undefined ? ' ifRevision' : cond.ifAbsent ? ' ifAbsent' : ''}`);
        this.check(relPath, cond);
        return { revision: this.store.put(relPath, body).revision };
    }

    async writeFile(relPath: string, srcPath: string, cond: RemoteWriteCondition): Promise<RemoteFileWritten> {
        this.store.calls.push(`writeFile ${relPath}${cond.ifRevision !== undefined ? ' ifRevision' : cond.ifAbsent ? ' ifAbsent' : ''}`);
        this.check(relPath, cond);
        const body = fs.readFileSync(srcPath);
        return { revision: this.store.put(relPath, body).revision, sha256: sha256(body), size: body.length };
    }

    async remove(relPath: string, opts: { revision: string; size?: number; trashedTo?: string }): Promise<RemoteRemoveResult> {
        this.store.calls.push(`remove ${relPath} ${opts.revision}`);
        const cur = this.store.objects.get(relPath);
        if (!cur) { return { removed: true }; }
        if (cur.revision !== opts.revision) { return { removed: false, reason: 'changed' }; }
        this.store.objects.delete(relPath);
        this.store.trashed.push({ relPath, body: cur.body, revision: cur.revision });
        return { removed: true };
    }

    async removeAll(): Promise<number> {
        this.store.calls.push('removeAll');
        const n = this.store.objects.size;
        for (const [relPath, o] of this.store.objects) { this.store.trashed.push({ relPath, body: o.body, revision: o.revision }); }
        this.store.objects.clear();
        return n;
    }

    sameRevision(a: string, b: string): boolean {
        return a === b;
    }

    async md5IsExact(entry: RemoteEntry): Promise<boolean> {
        return entry.md5 !== undefined;
    }

    isChangedError(err: unknown): boolean {
        return err instanceof MemoryRemoteConflict;
    }
}
