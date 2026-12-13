/**
 * sync-remote.ts — 同期の相手（S3・Google Drive）の口（spec 20261214-0000-gdrive-sync D5 / ADR-0020）
 *
 * 同期のエンジン（sync-engine.ts — 3-way・基準・削除の止め方・競合の写し）と note の操作（sync-operations.ts — 同期・
 * Remote Delete & Upload・Local Delete & Download）は、相手をこの口だけで扱う（混ぜ方・基準・削除の止め方・自動同期・知らせ方を
 * S3 用と Drive 用に写さない — L-20261027-mcp-mirror-drift）。相手ごとの決まり（S3 の ETag・If-Match・`.fractal-trash/`・バージョニング、
 * Drive の版・ゴミ箱・フォルダをたどる一覧）は backend の中に閉じる（S3 = s3-sync-remote.ts）。vscode 非依存。
 *
 * - relPath = 同期する場所（S3 = バケットの prefix、Drive = `Fractal/<ノート>` のフォルダ）からの相対パス（'/' 区切り — 手元の
 *   note のフォルダからの相対パスと同じ形）。名前の確かめ（note の外を指す・この OS で使えない・同期しないもの）はエンジンがする
 * - 1 つの操作（1 回の同期・Remote Delete & Upload・Local Delete & Download）ごとに 1 つ作る（その操作の間だけ覚えるもの — S3 の
 *   バケットのバージョニングの状態など — を持ってよい）
 * - 断られた（判定のあとに相手が変わった）ら投げ、isChangedError で true を返す — エンジンが取り直して判定し直す（3 回まで）
 *
 * 相手が持つのは保管の操作だけ: 一覧（list）・1 件の様子（stat — 版の印 revision と中身の指紋 md5）・読む（readBuffer / readToFile）・
 * 条件付きで書く（writeBuffer / writeFile — ifRevision / ifAbsent。S3 = If-Match / If-None-Match、Drive = 直前の版を確かめてから）・
 * 戻せる所へ消す（remove — S3 = バージョンか .fractal-trash/、Drive = ゴミ箱）・全消し（removeAll）と、版の印と指紋の読み方（sameRevision・
 * md5IsExact）・断られたことの見分け（isChangedError）。
 * 共通の仕組み（相手は持たない）: 変わったかの判定（基準の項目・sha256・大きさと mtime の近道 — sync-engine）・同期の基準の置き場（sync-base）・
 * 種類ごとの 3-way（sync-merge）・混ぜられないものの競合の写し・同期の間に変わったファイルを飛ばす / 取り直す・「書く前に確かめて書く →
 * 断られたら取り直して混ぜ直す」のくり返し（sync-engine の runItem）・削除の止め方と止めた削除（held）・知らせの文（sync-notices）・
 * 自動同期（sync-auto）・同期 / Remote Delete & Upload / Local Delete & Download の手順（sync-operations）
 */

/** 一覧・head の 1 件 */
export interface RemoteEntry {
    /** 場所からの相対パス（'/' 区切り） */
    relPath: string;
    /**
     * 版の印（S3 = ETag を返した形のまま、Drive = headRevisionId など書くたびに変わるもの）。同期の基準（BaseEntry.etag — 欄の名前は前のまま）に
     * 入れ、次の同期で sameRevision で比べる・条件付きの書き込み（ifRevision）と削除（remove の revision）に使う
     */
    revision: string;
    /** バイト数 */
    size: number;
    /** 相手の更新の時刻（基準が無いときの newer-wins — decideSyncDirection） */
    lastModified: Date;
    /**
     * 中身の md5（16 進 32 字・小文字）が一覧・head から分かるとき。手元の md5 と同じなら同じ中身。違っても md5IsExact が true でなければ
     * 「違う」とは言えない（S3 = 1 回の PUT の形の ETag — SSE-KMS・SSE-C では同じ形でも中身の md5 でない）
     */
    md5?: string;
}

/**
 * 書くときの条件: ifRevision = 今の版がこれのときだけ（S3 = If-Match）/ ifAbsent = まだ無いときだけ（S3 = If-None-Match '*'）/
 * どちらも無い = 無条件（Remote Delete & Upload）。断られたら投げる（isChangedError が true）
 */
export interface RemoteWriteCondition {
    ifRevision?: string;
    ifAbsent?: true;
}

/** 読んだ中身（readBuffer）と、その中身の版 */
export interface RemoteContent {
    body: Buffer;
    revision: string;
    lastModified: Date;
}

/** 一時ファイルへ受け取った（readToFile）— 受け取った中身の版・大きさ・sha256（受け取りながら数える） */
export interface RemoteFileRead {
    revision: string;
    lastModified: Date;
    size: number;
    sha256: string;
}

/** 書いた（writeBuffer）。revision が空なら相手が返さなかった（エンジンが stat で取り直す） */
export interface RemoteWritten {
    revision: string;
    /**
     * 書いたあとの確かめが終わらなかった（書く前に確かめてから書く相手 — Drive: 版の並びが取れない・自分の版がまだ見えない・埋もれた版を
     * 先頭に戻せなかった）: 書く直前に確かめた版。その版と書いた版の間にほかの端末の版が入ったかが分からない。エンジンは基準の項目に覚え
     * （BaseEntry.unverified）、次の同期の初めに checkWrite で確かめる（入っていれば混ぜ直す — 2026-12-14 のレビュー）
     */
    unverifiedSince?: string;
}

/** ファイルを流して書いた（writeFile）— 送った中身の sha256・大きさ（送っている間に手元が変わっても、相手に置いた中身のもの） */
export interface RemoteFileWritten {
    revision: string;
    sha256: string;
    size: number;
    /** RemoteWritten.unverifiedSince と同じ */
    unverifiedSince?: string;
}

/**
 * 前の同期で確かめ終わらなかった書き込み（since = 書く直前に確かめた版・mine = 書いた版）の今の見立て（checkWrite）:
 * clean = 間にほかの版は無い / unknown = まだ分からない（次の同期でもう一度）/ buried = 間にほかの端末の版が入った（revision = そのいちばん
 * 新しいもの — それより前の埋もれた版の変更も含む）
 */
export type RemoteWriteCheck =
    | { state: 'clean' }
    | { state: 'unknown' }
    | { state: 'buried'; revision: string };

/**
 * remove の結果: removed = 相手から消えた（trashedTo = 写した先 — S3 のバージョニングが無いバケットの `.fractal-trash/`）。
 * 消さなかったときは理由: access-denied（権限が無い — エンジンはこの同期のほかの削除を試さない。写したあとに消すことだけ断られたら
 * trashedTo — 基準に覚え、次の同期は写し直さない）・changed（基準の版から変わった — エンジンが取り直して手元へ戻す）・
 * trash-full / too-large / copy-failed（S3 のゴミ箱へ写せない）。いずれも消さずに知らせ、同期は続ける
 */
export type RemoteRemoveResult =
    | { removed: true; trashedTo?: string }
    | { removed: false; reason: 'access-denied' | 'changed' | 'trash-full' | 'too-large' | 'copy-failed'; trashedTo?: string };

/**
 * 同期の基準の場所の印（~/.fractal/sync-base/<note のパス・bucket・prefix の sha256 の先頭 32 字>/ の鍵と base.json の bucket・prefix —
 * sync-base.ts）。S3 = バケットと prefix（今までの基準をそのまま使う）。ほかの相手は bucket を `<scheme>:` で始める（例 Drive =
 * `gdrive:<フォルダの id>`・prefix ''）— S3 のバケットの名前に ':' は使えないので重ならない
 */
export interface SyncBaseLocation {
    bucket: string;
    prefix: string;
}

/** 同期の相手 */
export interface SyncRemote {
    /** 英語の文（進捗の message・エラーの message・ログ）に入れる相手の名前（S3 = 'S3'） */
    readonly name: string;
    /** 同期の基準の場所の印 */
    readonly baseLocation: SyncBaseLocation;
    /**
     * 使う前の準備（S3 = client を作る — 設定のまちがいはここで投げる）。同期のエンジンは最初に（手元を読む前に）、Remote Delete &
     * Upload / Local Delete & Download は基準を開く前に呼ぶ。Promise を返したときだけ待つ
     */
    connect?(): void | Promise<void>;
    /**
     * 場所の中の全部（同期のゴミ箱の中は入れない。relPath は 1 件に 1 つ — 同じ relPath を 2 つ返さない。並びは相手の一覧の順のまま —
     * エンジンの処理の順になる）
     */
    list(): Promise<RemoteEntry[]>;
    /** 1 件の今の様子（head）。無ければ null */
    stat(relPath: string): Promise<RemoteEntry | null>;
    /** 中身を読む（maxBytes を超えたら投げる）。無ければ null */
    readBuffer(relPath: string, maxBytes: number): Promise<RemoteContent | null>;
    /** destPath（呼ぶ側が決めた一時ファイル — まだ無いこと）へ流して受け取る。無ければ null（destPath は作らない） */
    readToFile(relPath: string, destPath: string): Promise<RemoteFileRead | null>;
    /**
     * 中身を条件付きで書く。条件が合わなければ書かずに投げる（isChangedError が true）。書く前に確かめてから書く相手（Drive — 条件付きの
     * 書き込みが無い）は、書いたあとに、確かめと書き込みの間にほかの版が入っていたと分かったら、その版を先頭に戻してから同じように投げる
     * （エンジンが取り直して混ぜ直す — 混ぜ方は共通の仕組みのまま）。呼び出しの上限（429 など）で待って取り直すのも相手の中で、続けば
     * ほかのエラーとして投げる（同期を止めて知らせる — 自動同期は続く間 1 回）
     */
    writeBuffer(relPath: string, body: Buffer, cond: RemoteWriteCondition): Promise<RemoteWritten>;
    /** ファイルを条件付きで流して書く（大きいファイル） */
    writeFile(relPath: string, srcPath: string, cond: RemoteWriteCondition): Promise<RemoteFileWritten>;
    /**
     * 同期の削除（手元で消した — もう片方でも消す）。revision = 基準の版（今の版が違えば消さずに 'changed'）。消したものは戻せる所へ
     * （S3 = バージョンか `<prefix>.fractal-trash/<日付>/`、Drive = Drive のゴミ箱）。trashedTo = 前の同期で写した先（写し直さない）
     */
    remove(relPath: string, opts: { revision: string; size?: number; trashedTo?: string }): Promise<RemoteRemoveResult>;
    /** ユーザーが起こす全消し（Remote Delete & Upload — 同期のゴミ箱は残す）。消した数 */
    removeAll(): Promise<number>;
    /** 2 つの版の印が同じ版か（S3 = 前後の引用符・W/ を外して比べる） */
    sameRevision(a: string, b: string): boolean;
    /** entry.md5 が本当にその版の中身の md5 か（true なら md5 が違えば中身が違う）。分からなければ false */
    md5IsExact(entry: RemoteEntry): Promise<boolean>;
    /** 判定のあとに相手が変わった（条件付きの書き込み・消すことが断られた・無くなった）— 取り直して判定し直すエラーか */
    isChangedError(err: unknown): boolean;
    /**
     * 前の同期で確かめ終わらなかった書き込み（write が unverifiedSince を返した — 基準の BaseEntry.unverified）を確かめる。条件付きの書き込みが
     * ある相手（S3 — 断られる）は持たない（unverifiedSince を返さない）
     */
    checkWrite?(relPath: string, w: { since: string; mine: string }): Promise<RemoteWriteCheck>;
    /** ある版の中身（checkWrite の buried・その前の版 — 混ぜ直す）。maxBytes を超えたら投げる。無ければ null */
    readRevision?(relPath: string, revision: string, maxBytes: number): Promise<Buffer | null>;
    /** ある版の中身を destPath（呼ぶ側が決めた一時ファイル — まだ無いこと。受け取りかけたものは呼ぶ側が消す）へ（混ぜられないものの競合の写し）。無ければ null */
    readRevisionToFile?(relPath: string, revision: string, destPath: string): Promise<RemoteFileRead | null>;
}
