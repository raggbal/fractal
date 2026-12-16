# Fractal のデータ構造リファレンス（fractal MCP の fractal_structure）

Fractal は VSCode 拡張 (`imaken.fractal`) と Electron 単体アプリ (`fractal-desktop`) の両方で動く。どちらも同じ **Notes フォルダ** を扱う。AI が Fractal のノートを追加編集／検索する際、これを読めば「どこに何があるか」が分かる。

関連 tools（fractal MCP。返り値はどれも JSON。`fractal_structure` / `fractal_summary` だけ Markdown）:
- 探す・読む: `fractal_list_folders`（Notes フォルダ）/ `fractal_list_notes`（note とツリーの項目）/ `fractal_resolve`（タイトル → 絶対パス・id・contentHash）/ `fractal_get`（.out のノード木・md の本文と H1・見出し・subpage・キャンバスの中身・ツリー）/ `fractal_search`（全文 + tags / checked。キャンバスの文字も）/ `fractal_summary`（全内容を 1 本の md に）
- 書く: `fractal_add`（ノード・page・新しい .out / md・subpage）/ `fractal_modify`（ノードの変更・ページ化 / 解除 / md との変換・別の .out / note への移動）/ `fractal_attach`（画像・添付）/ `fractal_tree`（ツリーの rename / delete / move / create-folder / duplicate / move-to-note。キャンバスも）/ `fractal_canvas`（キャンバスの中身 — 付箋・図形・線・フレーム・レイヤー・画像・新しいキャンバス — §6b）/ `fractal_diagram`（キャンバスに図を描く・並べ直す・確かめる・絵で見る — [diagram.md](diagram.md)）/ `fractal_database`（.out の Database の列・セル・選択肢・ガントチャート・DB リンク — [database.md](database.md)）
- 検査: `fractal_doctor`（読むだけ。参照切れ・孤児（UI の Cleanup と同じ判定）・ツリーの整合）
- ツリーの色・お気に入り・開閉・ノートの名前・まとめて動かす・取り込み・folderLink（`fractal_tree` の op）/ ツリー ⇄ ノード ⇄ md の付け替え・md のリンクの複製・draw.io・キャンバスの名前・In-App リンク（`fractal_attach` の op）/ 日のノート（`fractal_add` の daily）/ 使われていないファイルの掃除（`fractal_cleanup` — 既定は見せるだけ）: [references/tree.md](tree.md)
- **md の本文は直接編集してよい**（自分の Read / Edit で。Fractal の画面は入力中の外部変更を合成して取り込む）。ただし:
  - (a) **H1（タイトル）は tool で変える**: ツリーの md item は `fractal_tree` の rename、page md は page ノードの `fractal_modify` set-text（ツリー / ノードのタイトルと H1 を一緒に変える）。tree にも page にも属さない md（subpage 等）の H1 は同期先が無いので直接編集でよい
  - (b) **画像・添付・subpage は tool で足す**: `fractal_attach`（`![](images/..)` / `[📎 名前](files/..)`。HTML は参照する画像・ファイルごと — §6「HTML の添付」）・`fractal_add` の targetMd（`[[タイトル]](xxx.md)`）。実体を images/ files/ へコピーし、Fractal が添付として扱う書式で書く（手で `[名前](files/..)` と書いても Cleanup は使用中と数えるが、Fractal の添付の表示・運び方は 📎 の書式だけ）。秘密の置き場（`~/.ssh`・`~/.aws`・`~/.gnupg`・`~/.config/gcloud`・`~/.kube`・`~/Library/Keychains`・`.env` など — symlink の先も。HTML・取り込む md の中から参照したファイルも）のファイルは `fractal_attach`・`fractal_add` の md の取り込み・`fractal_canvas` の `place` のどれも写さない（`INVALID`・`reason: "secret-path"` で何も書かない — note の同期・共有に乗せない。本当に入れるならユーザーが画面から添付する）
  - (c) **`.out` / `outline.note` / `.canvas` / `outline.relations` は直接書かない**（ノード・ツリー・キャンバスの中身の操作は必ず tool。キャンバスの中身は `fractal_canvas` — §6b。Database の列・セル・選択肢・ガントチャート・DB リンクは `fractal_database` — database.md）

### MCP で書くときの決まり（spec 20261027-1700-mcp-full-ops）

1. **対象を特定してから書く**: `fractal_resolve` か `fractal_get` で絶対パス・id と `contentHash` を得る。ノード・項目・見出しは本文 / タイトルでも指定できるが、既定は**完全一致**（`match: "prefix" | "contains"` で緩める）。2 件以上に一致したら書かずに `AMBIGUOUS`（`candidates` に id・本文・パンくず）を返すので、id で指定し直すかユーザーに選んでもらう。0 件は `NOT_FOUND`（`suggestions` 付き）
2. **楽観ロック**: 書き込み系に `expectedHash`（読んだときの contentHash）を付ける。今の内容と違えば何も書かずに `CONFLICT`（`currentHash` 付き）→ 読み直してやり直す。付けないと書けるが返り値に `lock: "none"` と出る
3. **返り値で次へ**: `nodeId` / `pageId` / `itemId` / `absPath` と、変えたファイルの `changed: [{ absPath, contentHash }]`・作ったファイルの `created`・ゴミ箱へ移した `trashed` が返る。続けて書くときは `changed` の contentHash を次の expectedHash に使える（`dryRun` の返り値の hash は写しの上で書いた後の値なので使わない — 今の値は `fractal_get`）。書く tool は引数の名前も厳しく見る（綴りの違う欄 — `dryrun`・`expected_hash` など — は断る）
4. **位置**: `position` は画面と同じ。`child`（既定）= 基準ノードの子の**末尾**（基準が無ければルートの末尾）/ `first` = 子の先頭 / `after` / `before` = 兄弟。md の中は `heading`（見出しの文字 = `fractal_get` の `headings[].text`・本文の行どおりの中身（完全一致のとき）か `親 > 子` のパス）と `mdPosition: end | start`
5. **削除はゴミ箱へ**: `delete` / `unpage` / 別の note への移動は、消した・外した・動かした項目が持っていた page md・画像・添付・subpage のうち、その操作で**新たに**どこからも参照されなくなったものだけを OS のゴミ箱へ移す（前からあった孤児・同じ時にほかで増えた孤児には触らない。別の note への移動は移動先へ写した物だけ。リンク — In-App リンク・canvas のリンクカード — の先は消さない。参照の数え方は UI の Cleanup と同じ正典で、ほかの登録した note（`fractal_list_folders` の一覧）の md・.out・canvas が In-App リンク・`../<note>/…` のパスで使っているものも使用中に数える。images/・files/ が note の外を指す symlink なら、その先の実体は消さない。完全削除はしない。ゴミ箱が使えない環境では `TRASH_UNAVAILABLE` で拒否）。note のどこかが読めない（outline.note・note 直下の .out / canvas・使っている md / HTML、移行していない古い置き方、知らない種類の項目、開いたときに outline.note が空・無かったので作り直した印 `outline.note.rebuilt-…` / 読めなかった台帳の写し `outline.note.unreadable-…` がある、登録簿を読めない）ときは何も自動では消さず、理由を `autoTrashSkipped` で返す。`fractal_tree` の delete / move-to-note で元に残したものは `sourceKeptUnchecked`（数えきれなかった）・`sourceKeptOutside`（実体が note の外）・`sourceTrashFailed`（ゴミ箱へ移せなかった）・`sourceUncheckedReasons` で返る（spec 20261207-1323-cleanup-reference-safety）。`dryRun: true` なら何も書かずに、Notes フォルダの写しで同じ処理をした結果（changed / created / trashed）だけを返す
6. **書き込みは Notes フォルダ（outline.note のあるフォルダ）の中だけ**（例外は 2 つ: リンクしたフォルダの中 = `fractal_folder`・`~/.fractal` の直下の一覧 = `fractal_notes` — [references/notes.md](notes.md)）: 外を指すパス・`..`・`.out` の imageDir が外、などは `OUTSIDE_NOTES`。書き込みは tmp に書いてから rename（途中で落ちても元のファイルは壊れない。symlink は先の実体へ書く — 画面の保存と同じ。先が Notes フォルダの外の symlink — 外のファイルを指す台帳・.out・md・キャンバス — には書かずに `OUTSIDE_NOTES`）、途中で失敗したらその呼び出しが書いたものを戻す — 前からあったファイル（台帳・.out・md・キャンバス）は書く前の中身へ、作ったファイル・フォルダ（作ったキャンバス・page md・写した画像・添付）は消す（同じ時に画面・同期が作った・変えたファイルには触らない — 書いた後にほかで変わったものは戻さず、error の `rollbackFailed` にパスとわけを返す。ゴミ箱へは全部通ってから移すので、途中で失敗したら消すもの・動かす元も元の所に戻る — error の `trashed: []`・`trashUndone`）。読んでから書くまでの間に画面・同期が同じファイル（台帳・.out・md・キャンバス・outline.relations・一覧）を書いていたら、書かずに `CONFLICT`（書く直前に読み直して比べる — どの書く tool も）。秘密の置き場（`~/.ssh`・`.env` など）のファイルは、取り込み・貼り付けが一緒に運ぶもの（md の画像・添付・HTML の参照先・キャンバスのファイルのカード・フォルダの中身）も note に写さない（`INVALID`・`reason: "secret-path"`）
7. 中身の処理は拡張機能と同じ関数（src/shared の正典と webview の OutlinerModel）を通るので、tags（#tag）・taskMode の checkbox・page md の H1 同期・📎 添付リンクの書式・ファイル名の安全化は画面と同じになる

エラーは `isError: true` + `{ ok: false, error: { code, message, ... } }`。code: `CONFLICT` / `AMBIGUOUS` / `NOT_FOUND` / `OUTSIDE_NOTES` / `INVALID` / `TRASH_UNAVAILABLE` / `FAILED`。

---

## 1. 登録済み Notes フォルダの見つけ方

Fractal はユーザーが登録した複数の **Notes フォルダ** を扱う。Claude Code が「どのフォルダを対象に操作すべきか分からない」場合は以下の順で解決する。

### 1a. Electron 単体アプリ（最優先）

- **パス**: `~/Library/Application Support/fractal-desktop/config.json`
- **キー**: `notesFolders` (string[]), `lastSelectedNoteFolder` (string)
- 読み方:

```bash
cat "$HOME/Library/Application Support/fractal-desktop/config.json"
# jq が使えるなら:
jq -r '.notesFolders[]' "$HOME/Library/Application Support/fractal-desktop/config.json"
```

### 1b. VSCode 系拡張（globalState）

VSCode 互換の各 IDE（Code / Code - Insiders / Cursor / Kiro / VSCodium / Antigravity）はすべて同じ仕組みで `state.vscdb` (SQLite) の `ItemTable` に `imaken.fractal` キーで JSON を保存する。

| エディタ | state.vscdb パス |
|---------|-----------------|
| VSCode 安定版 | `~/Library/Application Support/Code/User/globalStorage/state.vscdb` |
| VSCode Insiders | `~/Library/Application Support/Code - Insiders/User/globalStorage/state.vscdb` |
| Cursor | `~/Library/Application Support/Cursor/User/globalStorage/state.vscdb` |
| Kiro | `~/Library/Application Support/Kiro/User/globalStorage/state.vscdb` |
| VSCodium | `~/Library/Application Support/VSCodium/User/globalStorage/state.vscdb` |
| Antigravity | `~/Library/Application Support/Antigravity/User/globalStorage/state.vscdb` |

Linux: `~/.config/<EditorName>/...`、Windows: `%APPDATA%/<EditorName>/...`

```bash
# notesFolders の配列を取り出す
sqlite3 "$HOME/Library/Application Support/Code/User/globalStorage/state.vscdb" \
  "SELECT value FROM ItemTable WHERE key='imaken.fractal';" \
  | jq -r '.notesFolders[]'
```

JSON の中身（例）:

```json
{
  "notesFolders": ["/Users/you/Desktop/notes", "/Users/you/Desktop/tasks"],
  "notesLastFile:/Users/you/Desktop/notes": "/Users/you/Desktop/notes/xxx.out",
  "notesPanelCollapsed:/Users/you/Desktop/notes": false,
  "notesRegistries": ["/Users/you/.fractal/default.fractal", "/Users/you/Documents/work.fractal"],
  "activeNotesRegistry": "/Users/you/.fractal/default.fractal"
}
```

Note の一覧の正は **Notes 一覧ファイル**（`<name>.fractal`。初回は `~/.fractal/default.fractal` が自動で作られる）。`notesRegistries` に登録した一覧ファイルのパス、`activeNotesRegistry` にサイドパネルの Notes Lists で選んでいるものが入る。`notesFolders` はアクティブの一覧の notes の写し。一覧ファイルの中身（JSON）:

```json
{ "version": 1, "notes": ["/Users/you/Desktop/notes", "/Users/you/Desktop/tasks"] }
```

`fractal_list_folders` は全 IDE の `notesFolders` と、登録された全一覧ファイルの `notes` を合わせて返す（source は `vscode:<IDE>:<一覧ファイル名>`）。一覧そのもの（`fractals` — 並び・その Fractal の同期の設定 `sync`）も返す。一覧と同期の設定を変えるのは `fractal_notes`（references/notes.md — 書けるのは `~/.fractal` の直下の一覧だけ）。

### 1c. ユーザーに聞く

上記で見つからないか曖昧なら、**推測せずユーザーに対象フォルダを聞く**。

---

## 2. Notes フォルダの中身（フラットレイアウト・sprint 20260707-124018 以降）

```
<notes-folder>/                     ← ユーザーが登録したフォルダ
├── outline.note                    ← フォルダ／ファイルのツリー構造 (JSON)
├── outline.relations               ← DB リンク（双方向）のつながり（JSON・無くてもよい — spec 20261211-1033）
├── <basename>.out                  ← Outliner ファイル (JSON) — basename = ファイル名 (拡張子なし)
├── <pageId>.md                     ← Page MD（ノードに紐づく本文）— note 直下フラット
├── <mdId>.md                       ← Notes-md（.out を持たない独立 md item）— 同じく直下
├── <canvasId>.canvas               ← キャンバス (JSON) — 付箋・図形・矢印・画像・リンクカードを自由に置くボード（§6b）
├── images/                         ← 全 .out / 全 md 共有の画像保存先
│   └── image_<ts>_<rand>.png
├── files/                          ← 全 .out / 全 md 共有のファイル添付保存先
│   └── <original-filename>.pdf
└── dailynotes.out                  ← 日次ノート（自動生成される特殊 .out）
```

**フラット規約**（正典: `src/shared/flat-layout.ts`）:
- page md は **note フォルダ直下**（`<note>/<pageId>.md`）。per-outliner のサブフォルダは作らない。
- 画像/添付は **共有** `<note>/images/`・`<note>/files/`（全 .out・全 md・全キャンバスで共有）。
- 移行済み .out には `pageDir: "."`, `imageDir: "./images"`, `fileDir: "./files"` のヒントが書かれる（`FLAT_OUT_HINTS`）。
- 未移行 note を fractal で開くと移行ゲートが出てフラット化を促す。

### Legacy layout（〜2026-07 移行前・後方互換で読み取りのみ）

```
<notes-folder>/
├── <basename>/                     ← 旧: Outliner 専属ディレクトリ (= pageDir)
│   ├── <pageId>.md
│   ├── images/ … files/
├── pages/                          ← さらに旧: 共有 pages dir
└── _notes_md/                      ← 旧: Notes-md 置き場（_notes_md/images 等）
```

fractal 本体の読み取りは legacy fallback を持つが、**外部ツール（clipper/ai_skills）は新フラットレイアウト前提**（hint 尊重・無ければ直下。未移行 note は本体の移行ゲートで先にフラット化すること）。

### 旧 `.note` → `outline.note` 移行

古いプロジェクトでは `<folder-name>.note` だったが、現在は `outline.note` に統一。`NotesFileManager` が起動時に自動マイグレーションする（読み書きは常に `outline.note`）。

---

## 3. `outline.note` の構造 (フォルダ／ファイルのツリー)

```json
{
  "version": 1,
  "noteTitle": "仕事ノート",
  "rootIds": ["file1-id", "md1-id", "folder1-id"],
  "items": {
    "file1-id": { "type": "file", "id": "file1-id", "title": "Daily Notes", "color": "blue" },
    "md1-id":   { "type": "file", "id": "md1-id", "title": "会議メモ", "ext": "md" },
    "folder1-id": {
      "type": "folder",
      "id": "folder1-id",
      "title": "Research",
      "childIds": ["file3-id", "file4-id"],
      "collapsed": false,
      "color": "orange"
    }
  },
  "panelWidth": 250,
  "s3BucketPath": "my-bucket/notes-backup"
}
```

- `type: "file"` の item は `ext` フィールドで種類を判別する（正典: notes-file-manager.ts `NoteTreeFile`）:
  - `ext` 省略 or `"out"` → **Outliner**。`id` = 拡張子を除いた `.out` ファイル名（実体 `<note>/<id>.out`）
  - `ext: "md"` → **独立 md item**（Notes-md）。実体 `<note>/<id>.md`
  - `ext: "canvas"` → **キャンバス**。`id` = 拡張子を除いた `.canvas` ファイル名（実体 `<note>/<id>.canvas`。§6b）
  - `ext: "file"` → ツリーに置いた添付（実体 `<note>/files/<filename>`）/ `ext: "folder"` → note の外の実フォルダへのリンク（folderLink — 中の操作は `fractal_folder`: references/notes.md）
  - それ以外の `ext`（新しい版の Fractal が足した種類）は **消さない・.out とみなさない**。Fractal は台帳に残してツリーに出さず、MCP は `type: "unknown"`（`fractal_tree` の rename / delete は断る。move はできる）。canvas を知らない古い版（1.4.2 など）は `ext: "canvas"` を台帳から外すので、同じ note を古い版で開かない
- `noteTitle`（optional）= **Note 全体の表示名**。未設定ならフォルダ名で表示（本体 `resolveNoteLabel` / clipper / skills も同規約）
- `type: "folder"` は仮想フォルダ（ディスク上のディレクトリではない）
- `color` は Tailwind palette 名（`red`/`orange`/.../`zinc`）または undefined
- その他の optional フィールド（outline.note は直接書かない — tool はこれらと知らない欄を残して書く）: `panelWidth` / `sidePanelWidth` / `sidePanelOutlineWidth` / `s3BucketPath` / `googleDriveFolder`（Google Drive の同期先 `{ id, name }`。`null` = Drive をやめた）/ `favorites`（お気に入り id 配列）/ `history`（最近開いたファイル履歴）/ `historyPanelHeight` / `historyPanelCollapsed`
- 既存 `.out` が `outline.note` に登録されていない場合は自動でフラット構造に追加される

---

## 4. `.out` ファイルの構造 (Outliner 本体)

```json
{
  "version": 1,
  "title": "My Outline",
  "pageDir": ".",
  "imageDir": "./images",
  "fileDir": "./files",
  "rootIds": ["nAAA", "nBBB"],
  "nodes": {
    "nAAA": {
      "id": "nAAA",
      "parentId": null,
      "children": ["nCCC"],
      "text": "親ノード",
      "tags": [],
      "isPage": false,
      "pageId": null,
      "collapsed": false,
      "checked": null,
      "subtext": "",
      "images": [],
      "filePath": null
    },
    "nCCC": {
      "id": "nCCC",
      "parentId": "nAAA",
      "children": [],
      "text": "MD ページ",
      "isPage": true,
      "pageId": "uuid-v4",
      "images": [],
      "filePath": null,
      "tags": [], "collapsed": false, "checked": null, "subtext": ""
    }
  }
}
```

### フィールド

| フィールド | 型 | 説明 |
|-----------|----|------|
| `title` | string | 表示タイトル（`outline.note` の `items[id].title` と同期） |
| `pageDir` | string \| undefined | Page MD の保存先。フラット移行済みは `"."`（= note 直下）。相対なら `.out` からの相対、絶対パスも可。**未指定は note 直下（外部ツールは新フラット前提。本体のみ legacy 読み取り fallback あり）** |
| `imageDir` | string \| undefined | ノード画像の保存先 (top-level)。フラット移行済みは `"./images"`（共有）。未指定は共有 `<note>/images` |
| `fileDir` | string \| undefined | ノードファイル添付の保存先 (top-level)。フラット移行済みは `"./files"`（共有）。未指定は共有 `<note>/files` |
| `rootIds` | string[] | トップレベルノード ID 列（順序付き） |
| `taskMode` / `taskScope` / `taskFilter` / `pinnedTags` / `searchFocusMode` / `mindmap` | 各種 \| undefined | 画面の設定（タスクモード・その範囲 `"all"`（無い = ルートだけ）・完了を隠す `"active"`・ピン留めのタグ・検索の Focus・マインドマップの設定 `{ layout, linkStyle, linkColor, linkWidth, siblingSpacing, levelSpacing, groups, relationships }`）。ノードの `mindmap`（`{ fill, stroke, shape, x, y }`）はマインドマップの色と形。書くのは `fractal_outliner` — [outliner.md](outliner.md) |
| `nodes` | Record<string, Node> | 全ノードの辞書 |
| `viewMode` / `gantt` | string / object \| undefined | 表示モード（`"database"` / `"mindmap"`、無ければアウトライナー。1.4.3-rc.13・rc.14 の `"gantt"` は読むときに `"database"` + ガントチャートを表示として扱い、書くときは `"database"`）とガントチャートの設定 `{ start, end, assignee, scale, show }`（開始日・終了日・担当者に使う Database Mode の列 `columns` の id。値はノードの `columnValues`。`show: true` = データベースモードの表の右にガントチャートの欄を出す — spec 20261210-1832-gantt-in-database-view）。依存関係はノードの `gantt.deps`（前のタスクのノード id の並び — spec 20261207-1301-outliner-gantt）。ガントチャートが足す列の id は `col_gantt_start` / `col_gantt_end` / `col_gantt_assignee`（欄を出したとき・欄を出した `.out` を開いたときに足す。外から列を消しても、開いている画面は作り直さず、次に欄で日付を書くときに足す）。親と子のあいだ・輪になる依存関係は予定の計算に使われない（画面では赤い破線）。親（子を持つノード）は自動か独立（spec 20261211-1109-gantt-parent-frame）: ノードの `gantt.auto: true`（自動のときだけ書く）は自動で、開始日・終了日の列は保存のたびに子の最初〜最後に書き直される（画面の保存も MCP の保存も同じ。子に日付が無ければ空・子がいなくなると印を外して最後の日付を残す）。印が無く開始日・終了日のセルの両方に値がある親は独立 — 自分の日付（枠）で、子を足す・動かす・消しても変わらない。それ以外の親は自動。`fractal_get` は各ノードに `gantt: { start?, end?, parent?, deps?, unusedDeps?, auto? }` と表のセルの値 `columnValues` を返す（日付はガントの列を割り当てた `.out` だけ。`parent: "auto"` の日付は子から計算した値、`"independent"` は自分の日付）。ガントの設定・日付・`gantt.deps`・親の状態を書くのは `fractal_database`（database.md — 画面と同じ関数）。ほかの tool はノードを足しても残す（保存の書き直しで印と自動の親の日付だけは変わる） |
| `columns`（DB リンク列） | object[] \| undefined | Database Mode の列。`type: "dblink"` の列（試験中 — 双方向、spec 20261211-1033-db-relations-two-way）は `{ id, type: "dblink", name, width, relation, side: "a" \| "b", hidden? }` で、**セルの値を持たない**（つながったノードの組は note の直下の `outline.relations` — 下の表）。A に列を作ると相手の B に逆向きの列ができ（自分自身なら同じ `.out` に 2 本）、どちらで付けても両方に出る。**`outline.relations` は手で書かない**（つなぐ・外す・列を作る・消すのは `fractal_database` — database.md。画面と同じ正典の関数だけが書く。読むのは `fractal_get` — 各ノードの `dbLinks` と `dbLinkColumns`。見つからない組は `fractal_doctor`）。ノードの id はつながりの組から指されるので、ノードを動かすときは id を保つ操作（move）を使い、消して足し直さない（その組は「見つからない組」になり、画面に出ず 30 日で消える）。`.out` を Duplicate・別の note へ移すと、写した先の列はつながりの切れた列になる（組は写さない）。古い形 `{ …, target }` + `columnValues` のセルの id（1.4.3-rc.14〜17）は Fractal で開くと新しい形へ移る（別の note へ移したときは古い形のまま残り — 自分自身を指す列は移した先を指す — 移した先で開くと移る。相手がほかの note にある列は古い形のまま読むだけ。`fractal_get` は登録した note の全部で相手を解き、解けない列は `unresolved: true`） |

### `outline.relations`（DB リンクのつながり — 手で書かない）

```jsonc
{
  "version": 1,
  "relations": {
    "<relationId>": {
      "a": { "outId": "<A の .out の id>", "columnId": "<A の列の id>" },
      "b": { "outId": "<B の .out の id>", "columnId": "<B の逆向きの列の id>" },
      "pairs": [{ "a": "<A のノード id>", "b": "<B のノード id>", "missingSince": "<ISO 8601 — 片方のノードが見つからない間だけ>" }]
    }
  }
}
```

- つながり 1 つ = 列 2 本（a 側・b 側）。組は (a, b) が鍵で、並びはつないだ順（セルの chip の順）。同じ note の中の `.out` どうしだけ
- 見つからない組（どちらかのノードが `.out` に無い）は画面に出ず、`missingSince` から 30 日で消える。Fractal の Clean Unused Files ですぐ消せる（一覧に出した組だけ。既定では選ばない）。`.out` の実体が無くても台帳（`outline.note`）にある間（同期の途中・iCloud が置き換えた等）は数えない
- 書き込みは Fractal の画面と `fractal_database` が通る正典の関数だけ（tmp + fsync + rename・字下げなしの JSON・書く直前に読み直して組の 3-way で重ねる。S3 の同期も組の集まりとして混ぜる。16MB を超える中身は書かない）。壊れて読めないファイル（中身の無いファイルも）は Fractal も書かない（DB リンクの列に「読めません」）。取り除くとその note の DB リンクが全部消えるので、直すかバックアップ・S3 の競合の写しから戻す
- 相手の `.out` が note に無い（別の note へ移した・ゴミ箱へ入れた）つながりは、残った側の列が「相手が無い」列になる（読むだけ — 列の「Remove column」でつながりごと消せる）

### ノード ID 規約

- Outliner ノード: `n` + 連番＋ランダム（例: `nmn5tqf9fj3gmne`）
- Page: `crypto.randomUUID()`

---

## 5. ノードの 4 種類（mutually exclusive）

| ノード種別 | `isPage` | `pageId` | `filePath` | `images` | 実体ファイル（フラット） |
|-----------|---------|---------|-----------|----------|-------------|
| **Plain** (普通のノード) | `false` | `null` | `null` | `[]` | なし |
| **Page** (MD 本文あり) | `true` | `"<uuid>"` | `null` | `[]` | `<note>/<pageId>.md`（直下） |
| **Image** (画像だけ) | `false` | `null` | `null` | `["<rel path>"]` | `<note>/images/image_<ts>_<rand>.<ext>`（共有） |
| **File attachment** | `false` | `null` | `"<rel path>"` | `[]` | `<note>/files/<name>`（共有） |

- `outDir` = `.out` が置かれているディレクトリ（= note フォルダ）
- **相対パスの基準**:
  - `node.images[]` と `node.filePath` → `outDir` 基準（フラットでは `images/foo.png`、`files/doc.pdf`）
  - Page MD 内の `![]()` / `[]()` → **md ファイルの場所**基準（フラットでは md も直下なので同じく `images/foo.png`）
- Legacy layout では実体が `<outDir>/<basename>/...` に居る（読み取り fallback のみ・上記 §2 参照）
- `images` は配列で複数持てる（`filePath` は 1 つだけ）
- Node を「Plain → Page」等に切り替えるときは、他フィールドを明示的に `null`/`[]` にクリアする（相互排他）

---

## 6. Page MD ファイル (`<pageId>.md`) と subpage リンク

- ページノードが参照する本文 Markdown
- **タイトル ↔ H1 は双方向同期**（v0.212 世代）: 先頭 H1 を書き換えるとツリー側の title に反映され、逆も同期される。H1 抽出は CommonMark 準拠（`# C#` の末尾 `#` はタイトルの一部・閉じ `#` は空白前置時のみ。正典 `src/shared/md-h1-utils.ts`）。md の見出しは書式（太字・リンク・コード・文字色・画像）ごと保存し、タイトル・`h1`・`headings[].text`・目次はその印を外した見出しの文字（画面の見出しの文字と同じ。正典 `markdown-link-parser.js` の `headingText`）
- 画像参照 `![alt](path)` のパスは **md ファイルの場所からの相対パス**（フラットでは `images/foo.png`）
- **subpage リンク**: `[[label]](x.md)` 形式（通常リンクと区別される Fractal 独自記法）。相対 url は `dirname(現md)` 基準で解決。**label に `]` は使えない**（パーサが最初の `]` で label を切る）— 生成時は `]`/`[` を全角 `］`/`［` に置換する（clipper / `fractal_add` の targetMd は自動でやる）
- **添付リンク**: `[📎 名前](files/名前)`（📎 で始まるリンクだけを Fractal は添付として扱う）。画像は `![](images/..)`。`fractal_attach` の targetMd はこの書式で書く
- **書式のついたリンク・コード・画像**: 太字・斜体・取り消し線の印はリンク・コード・画像の**外**に書く（`**[文字](url)**`・`` **`code`** ``・`**a [x](url) b**`。Fractal の保存もこの形）。リンクの文字の中の `**` `*` `~~` は書式にならず文字のまま出るので `[**x**](url)` とは書かない。リンクの文字の中で使えるのはコード（`` [`x`](url) ``）と文字色（`[<span style="color:#ef4444">x</span>](url)`）
- **入れ子の書式・リンクの title・` を含むコード**（Fractal の保存も同じ形）: 書式の中の書式は間に文字を挟んで書く（`**太字の中の *斜体* も**`・`*a **b** c*`）。リンク・画像の title（`[x](url "説明")`・`![a](x.png "説明")`）は残る。` を含むインラインのコードは、中の ` の列と長さの違う、いちばん短い列で囲む（`` `` `x` を使う `` ``）。中に ` と `` の両方があれば ```` ``` ```` で囲む（```` ``` a`b``c ``` ````）— CommonMark のとおり、` の列の後ろに ` がある行はコードブロックの印ではないので、段落の頭でも段落のまま（Fractal の読み取り・目次・H1 も同じ — 正典 `markdown-link-parser.js` の `codeFenceOpen`）
- **_ の印・取り消し線・コードブロックの言語**: `_斜体_`・`__太字__`・`___両方___` は Fractal の保存でも `_` のまま残る（前後が英数字だと印にならない — `a_x_b` は文字のまま）。取り消し線は `~~x~~`（`~x~` は文字のまま出る）。コードブロックの言語に `` ` `` を入れるときは `~~~` で囲む（```` ``` ```` の後ろの `` ` `` はコードブロックの印にならない）
- UI の Cleanup（Clean Unused Files）と MCP の後始末は、md のどの書き方の参照も使用中に数える（spec 20261207-1323-cleanup-reference-safety — 📎 の無いリンク・files/ の画像・リンクの中の画像・`<…>`・title・`%xx`・参照スタイル・生の HTML・In-App リンク `fractal://note/…`（id・note の名前に `(1)`・`'` があっても）・大文字小文字 / NFC・NFD の違い）。ほかの登録した note からの In-App リンク・`../<note>/…` のパスと、note の中のユーザーのフォルダ・隠しフォルダの md・HTML（候補にはしない）が使うものも数える。数えきれない note（outline.note・note 直下の .out / canvas・使っている md / HTML が読めない、移行していない古い置き方、知らない種類の項目、作り直した台帳の印・読めなかった台帳の写しがある）では何も消さない（`fractal_doctor` が INFO で理由を出す）
- md のファイル名・添付名に `[` `]` `?` `#` や対応の取れない括弧があるとリンクが壊れる（`fractal_attach` は `_` に置き換える）
- subpage は独立 md からも page md からも張れる（`fractal_summary` の md はこれを再帰的に辿る）
- テーブルはセル内改行を `<br>` で平坦化する独自正規化あり（`src/shared/markdown-import.ts` `normalizeMultiLineTableCells`）
- `fractal_add` の md 取り込みも同じ処理（正典 `importMdFilesCore`）を行う。md の画像・📎 添付・subpage と、ローカルファイルへのプレーンリンク（📎 にしてから）を Notes フォルダへ複製して書き換える（md と同じフォルダより外を指す参照は複製しない。📎 の HTML は参照する画像・ファイルごと）

### HTML の添付（spec 20261119-1746-html-asset-import）

- HTML（`.html` / `.htm`）も添付として `files/` に置かれる（md からは `[📎 名前](files/名前.html)`、ノードは `filePath`）。note の中（standalone outliner・md の添付先も同じ）の HTML は、画像を `../images/<名前>`、ほかの添付（CSS・PDF・フォント・JS・別の HTML）を同じ `files/` の `<名前>` で参照する
- `fractal_attach`（`files` に HTML）で取り込むと、HTML が参照するローカルの画像を `images/`、ほかのファイルを `files/` へコピーし、HTML（とそれがリンクする HTML・CSS）の URL をコピー先に書き換える。名前は元のまま（衝突は `-1` `-2`）。書き換えるのは URL の部分だけで、文字コードやほかのバイトは変えない。`http(s):` `data:` `mailto:` `#…` はそのまま
- コピーするのは **HTML のフォルダの中**（同じフォルダかその下）を指す参照だけ。外を指す参照（`../`・絶対パス・`file://`・外を指す symlink）はコピーせず URL もそのまま（返り値の `html.outside`）。1 つの HTML から 2000 ファイル・20 段まで（超えたら `html.truncated`）
- **HTML を作って note に入れるとき**: 作業フォルダ（Notes フォルダの外）に HTML と画像・ファイルを置き（HTML と同じフォルダかその下）、相対パスで参照してから `fractal_attach` する。画像を `data:` URL で埋め込んだ 1 ファイルの HTML でもよい。note の `files/` に HTML を直接書かない（`images/` に無い画像を指すとリンクが切れる）
- UI の Cleanup（Clean Unused Files）は、使われている HTML（とそれがリンクする HTML・CSS）が参照する画像・ファイルも使用中に数える
- linkedfd（ツリーにリンクした実フォルダ）や Export folder では、`images/` と `files/` は HTML の隣に作られる（HTML からは `images/<名前>` / `files/<名前>`）

---

## 6b. キャンバス（`.canvas`）— spec 20261201-1713-canvas / ADR-0016

付箋・テキスト・図形・矢印・フレーム・画像・リンクカードを自由に置けるボード（Miro のような）。`.out`・md に並ぶ第 3 のファイルで、Notes のツリー（`ext: "canvas"`）・Notes のタブ・VS Code の custom editor（`*.canvas`）・desktop app のどれでも開く。中身は **Fractal 独自の JSON**（拡張子は同じでも Obsidian の JSON Canvas ではない。`version` の無い JSON は「開けません」）。

```json
{
  "version": 1,
  "id": "<canvasId>",
  "title": "企画のボード",
  "items": [
    { "id": "i1", "type": "frame",  "x": -40, "y": -40, "w": 480, "h": 320, "text": "案" },
    { "id": "i2", "type": "sticky", "x": 0,   "y": 0,   "w": 160, "h": 120, "text": "付箋の文字", "color": "yellow" },
    { "id": "i3", "type": "shape",  "x": 240, "y": 0,   "w": 160, "h": 100, "text": "図形", "color": "blue", "shape": "ellipse" },
    { "id": "i4", "type": "link",   "x": 0,   "y": 200, "w": 260, "h": 104, "link": "fractal://note/<folder>/md/<mdId>" },
    { "id": "i5", "type": "image",  "x": 520, "y": 0,   "w": 240, "h": 180, "src": "images/image_<ts>_<rand>.png" }
  ],
  "edges": [
    { "id": "e1", "from": "i2", "to": "i3", "label": "理由" }
  ]
}
```

- `items[].type`: `sticky`（付箋・`color`）/ `text` / `shape`（`shape` = 形 — 下の一覧）/ `frame`（`text` = フレームの名前）/ `image`（`src`）/ `link`（リンクカード・`link`）。座標は負でもよい。**並び順が重なり順**（後ろほど手前）。ただし同じレイヤーの中では `frame` をいつもほかの item の下に描き、フレームどうしの上下はいつも自動 — 面積（`w` × `h`）の大きい方が下（入れ子は外のフレームが下・一部だけ重なるフレームは小さい方が上）・同じ面積なら並び順（spec 20261212-1730-canvas-zorder-step-frame-fill D5 と 2026-12-13 の改め 2 — 描くときだけの決まりで、`items` の並びは書き換えない。フレームには最前面へ・1 つ前へなどの重なり順の操作が無い）
- 図形の `shape`（spec 20261207-1142-canvas-shapes-uml）: 基本 `rect` / `rounded` / `ellipse` / `diamond` / `triangle` / `parallelogram` / `hexagon` / `cylinder` / `cloud` / `callout`、フローチャート `flow-process` / `flow-decision` / `flow-terminator` / `flow-data` / `flow-document` / `flow-database`、UML `uml-class` / `uml-interface` / `uml-actor` / `uml-usecase` / `uml-component` / `uml-package` / `uml-note` / `uml-lifeline`（生存線）/ `uml-activation`（実行中の箱）/ `uml-start` / `uml-end` / `uml-fork`（同期バー）。
  - クラス（`uml-class`）は `"sections": ["<名前>", "<属性>", "<操作>"]`（区画ごとの文字。属性・操作は 1 行ずつ改行で）。名前は `text` が正典（`sections[0]` は `text` と同じ — 古い版でも名前は見える）。検索は名前・属性・操作に当たる（クラスから形を変えた図形の `sections` は描かないので、検索にも当たらない — クラスに戻すと戻る）
  - 生存線（`uml-lifeline`）は上の 40px が名前の箱、その下が点線（`h` = 40 + 点線の長さ 40〜20000。範囲の外の `h` は Fractal が読むときに範囲に収める — 付いた線の端は world の同じ高さのまま、はみ出した端は点線の端へ）。線（メッセージ）は付く位置（`fromAnchor` / `toAnchor`）で点線の上の高さに付く。実行中の箱は真ん中の x が点線にそろったもの（欄は無い — 形で決まる）
- `edges`: 矢印（線）。端（始点 = `from` の側・終点 = `to` の側）は **item に付く**・**点**・**線に付く**のどれか（spec 20261207-1140-canvas-lines）:
  - 付く端: `from` / `to` = item の id。任意の `fromAnchor` / `toAnchor` = 付く位置（item の箱の中の割合 `{ "x": 0〜1, "y": 0〜1, "item": "<その端の item の id>" }` — 大きさを変えても同じ割合の場所。`item` は持ち主の印で、`from` / `to` だけが入れ替わった線（1.4.3-rc.9 の「向きを反対にする」）を Fractal が読むときに直す。無い = 中心で、中心どうしを結ぶ向きで箱の縁で切る — 今までの描き方）
  - 点の端: `from` / `to` を持たず `fromPoint` / `toPoint` = world 座標の `{ "x", "y" }`（先の空いた線・どこにも付かない自由な線）
  - 線に付く端（spec 20261211-1333-canvas-line-to-line）: `from` / `to` を持たず `fromOn` / `toOn` = `{ "edge": "<相手の線の id>", "t": 0〜1 }`（相手の線の形に沿った長さの割合）と、今の位置の点 `fromPoint` / `toPoint`（いつも一緒に書く — 古い版は点の端として読む）。位置は相手の線から決まる（相手の線が無い・自分・輪になるつながりは点として描く）。相手の線を消すとその場の点になる。ファイルのつながりには書いたときの点 `"x"` / `"y"`（`fromPoint` / `toPoint` と同じ値）も入る — 古い版が点だけを動かしたかを見分ける値（fractal_get の canvas には出ない）。version 3
  - item を消すと付いていた矢印も消える。ただし片方だけ付いていた線（もう片方が点）は、消した側の端をその場の点にして残す。同じ item を両端に持つ線は無い
  - 曲がり点（spec 20261211-1925-canvas-line-bend-points）: `points`（任意）= `[{ "x", "y" }, …]`（始点の側からの world 座標 — 直角の線なら手で決めた角）と `manual: true`（任意 — 手動）。手動の線は点を通る（直線 = 折れ線・曲線 = なめらかに通る・直角の線 = 直角に折れる）、`manual` が無ければ自動の形（`points` は覚えておくだけ）。線の端（始点・終点）に付けた線の端は `fromOn` / `toOn` に `"end": true`（相手の線のその端が動くと一緒に動く）。ファイルの `pointsEnds`（書いたときの両端と点の指紋 `hash`）は古い版での変更を読むときに見分ける値（fractal_get の canvas には出ない — Fractal と `fractal_canvas` が書く。手で書かない）。曲がり点を変えるのは `fractal_canvas` の `bend`。version 2（点の端があれば 3）
  - `route`（任意）= 線の形: `"elbow"`（自動で直角に折れる）/ `"curve"`（なめらかな曲線）。無い = 直線。`label` 任意。`fromEnd` / `toEnd`（任意・`"none"` / `"arrow"` / `"triangle"`（白抜きの三角 — 汎化）/ `"diamond"`（白抜きのひし形 — 集約）/ `"diamond-filled"`（塗りのひし形 — コンポジション））は始点・終点の矢じり — 無ければ始点なし・終点に矢じり
  - 知っている欄の知らない値（新しい版が足した値）は Fractal が消さずに残し、描くときは既定（直線・実線・中心など）で描く
  - version: 点の端・付く位置を持つ線・rc.9 が既定に直す値（図形の `shape`・線の `fromEnd` / `toEnd` / `style` / `width` で、rc.9 が知らない値 — 上の新しい形・矢じりの三角 / ひし形も）がある canvas は `"version": 3`（1.4.3-rc.9 以前は読み取り専用で開く）。`route`・クラスの区画 `sections` だけなら 2
- **レイヤー**（spec 20261207-1141-canvas-layers）: `"layers": [{ "id", "name", "visible", "locked" }]`（並び = 奥から手前・`edges` の後ろに書く）と item・線の `"layer": "<レイヤーの id>"`。`layer` の無いもの・知らない id のもの = 一番奥のレイヤー（`layers` が無ければ暗黙の 1 枚。知らない id は Fractal が書き換えずに残す）。重なり順はレイヤーの順が先で、同じレイヤーの中が `items` の並び（Fractal は `items` をレイヤーの順に並べて書く）。`visible: false` のレイヤーのものは描かず選べない、`locked: true` は描くが選べない・動かない・線をつながない。レイヤーを使った canvas は `"version": 2`（1.4.3-rc.9 は `layers`・`layer` を残したまま編集できる — 非表示・ロックは効かない）
- id は 1 枚の中で一意。表示位置（スクロール・ズーム）はファイルに入れない（画面の状態）
- `text` はプレーンテキスト（HTML として描かない）
- **リンクカード**の `link` は In-App リンク（下の形）。カードに出すタイトル・冒頭はファイルに持たず、開くたびにリンク先から引く（先が無ければ「見つかりません」と出てカードは残る）
- **画像**は note の共有 `images/` に置き、`src` は canvas からの相対パス（`images/<名前>`）
- **フレームの見た目**（spec 20261211-1911-canvas-frame-style-icon-frame）: frame の `corner: "square"`（無い = 角丸）・`color`（線と中をまとめて — 色名か `#rrggbb`。中はその色を地の色と 12% で混ぜた不透明な色 — 重なったフレームは手前の色だけが見える。spec 20261212-1730-canvas-zorder-step-frame-fill）・`stroke` / `fill`（線だけ / 中だけ — `"none"` = 線なし / 透明。`color` より先）・`lineStyle: "solid"`（無い = 破線）・`icon`（左上の角の小さなアイコン `{ "src": "images/…", "library", "path" }` — アイコンの `icon` と同じ形 + canvas からの相対パスの `src`。`images` にも出て、Clean Unused Files は使用中に数える）。無ければ今の見た目（既定と同じ値は書かない）。`corner`・`stroke`・`fill`・`lineStyle`・`icon` を持つ canvas は `"version": 2`（`color` だけなら 1。1.4.3-rc.9 は知らない欄として残す）。アイコンの右クリックの「フレームにする」は、その画像を角のアイコンにした直角・実線の 400 × 300 のフレーム（同じ id — 線は付いたまま。レイヤーはアイコンのまま、そのレイヤーの一番奥に置く）
- **アイコン**（spec 20261207-1143-canvas-icon-libraries）= アイコン集から置いた画像 `{ "type": "image", "src": "images/Arch_Amazon-EC2_64.svg", "label": "Amazon EC2", "icon": { "library": "<集のフォルダの名前 — 例 Asset-Package_07312025>", "path": "<集のフォルダからの相対パス>" } }`。`label` は絵の下に出す名前（検索に当たる）、`icon` はどの集のどのファイルから来たか（記録だけ — `library` は設定のフォルダの名前そのまま。画面の名前（AWS・Azure・同じ名前の 2 つ目の (2)）や集のフォルダの絶対パスは書かない）。実体は note の `images/` の写し（同じアイコンをもう一度置くと、同じ名前（とその空いた名前 `-1`・`-2` …）で中身が同じ写しを使い回す — 複数の item が同じ `src` を指すことがある。Clean Unused Files・削除の後始末は、最後の item が消えるまで使用中に数える）。`label`・`icon` を持つ canvas は `"version": 2`（1.4.3-rc.9 は知らない欄として残し、画像として見える）
  - **アイコン集の置き場**（spec 20261216-0347-icon-library-manager）= PC に 1 つの `~/.fractal/icon-libraries.json`: `{ "version": 1, "libraries": [{ "id", "name", "path", "source"?: { "vendor", "version", "url", "importedAt" } }], "termsAccepted"?: { "<vendor>": { "acceptedAt", "url" } } }`（並び = キャンバスのアイコンの一覧の並び・`name` = 集の見出しと検索の語。VS Code・デスクトップ版の「アイコン集の画面」— キャンバスの 図形 → アイコン の「アイコン集を足す…」「管理…」・コマンド「アイコン集を管理…」— と AI が同じものを使う。知らない欄は残す）。直接書かない — `fractal_icon_libraries` の op で: `libraries`（見る — 置き場の様子・集ごとの `status`（ok / missing / not-folder / unreadable / invalid）と `count`・各社の `page` と `terms`（`lang` の言語））/ `add-library`（`path` = フォルダの絶対パスか `~/…`・`name`? — 省くと今の決め方: AWS の asset package・Azure のフォルダは AWS・Azure、ほかはフォルダの名前。同じフォルダ・秘密の置き場は断る）/ `rename-library`（`library`・`name` — 空で今の決め方。ほかの集と同じ名前は断る）/ `remove-library`（一覧から外すだけ — フォルダ・取り込んだアイコンは消さない）/ `reorder-libraries`（`order` — 渡した集をその順で先頭に）/ `import-library`（`vendor`: `aws` | `azure` | `google-cloud` — 押したとき・頼まれたときだけ各社のページを https で取り、決まった形の zip をその会社のホストだけから（リダイレクトも）100MB まで落とし、`~/.fractal/icons/<vendor>-<版>/` に SVG・PNG だけ（1 つ 2MB まで・`..`・絶対パス・リンクは取り出さない）取り出して AWS・Azure・Google Cloud の名前で足す。版が同じか古ければ `up-to-date`（落とさない）・新しければ同じ集を取り込み直す（前の版のフォルダはゴミ箱へ）。見つからない・落とせないときは `error.page` — ユーザーにそのページで zip を落としてもらい `zip` で渡す / `zip` = 手元の zip の絶対パス）。`library` は id・名前・フォルダのパスのどれか。`vendor` の取り込みは、ユーザーが画面でその会社の利用規約に同意していること（spec 20261216-0347 D8 — 初めて「ダウンロードして取り込む」を押すと画面が「利用規約に同意して取り込む」を確かめ、会社ごとに置き場の `termsAccepted` に覚える。`libraries` の `vendors[].termsAccepted`）。まだなら何も落とさずに断る（`error.reason: "terms-not-accepted"`・`error.terms` = 規約のページ — ユーザーに画面で同意してもらう。AI は同意を書かない — `termsAccepted` を自分で書かない）。手元の `zip`（ユーザーが落としたもの）は同意を聞かない。前の設定 `fractal.canvas.iconLibraries` はもう使わない（置き場がまだ無いとき、VS Code の仲間・デスクトップ版の settings.json の行が 1 回だけ移る）。Fractal はアイコンを同梱しない — OCI（https://docs.oracle.com/en-us/iaas/Content/General/Reference/graphicsfordiagrams.htm）は PowerPoint / draw.io / Visio だけなので、使うアイコンを SVG / PNG でフォルダに保存して `add-library`（draw.io のライブラリは読まない）
  - 拾うのは下までたどった `.svg` / `.png`（1 つ 2MB まで。隠しファイル・`__MACOSX`・symlink は飛ばす）。中のフォルダが分類（`16`・`64`・`SVG`・`PNG` だけのフォルダは除く）、名前はファイル名から（`_`・`-` を空白に、末尾の大きさ `_48`・よくある接頭辞 `Arch_`・`Res_`・Azure の番号と `icon-service-` を外す）、同じ名前の大きさ違いは 1 つにまとめていちばん大きい SVG。集の見出しと検索の語は置き場の `name`（置いたアイコンの `icon.library` はフォルダの名前のまま — 名前を変えても前に置いたアイコンとの対応は崩れない）。集のフォルダは読むだけ。MCP では `fractal_diagram` の `icons`（探す — 画面のアイコンの一覧と同じ探し方）・`place-icon`（置く — 画面と同じ写し方・同じアイコンは写しを使い回す）・`diagram` のノードの `icon`（どれも上の置き場の集 — references/diagram.md）。置いたアイコンの名前の変更・フレームにするは `fractal_canvas` の `update`（`label`）・`icon-to-frame`
- **ファイルのカード** `{ "type": "file", "src": "files/<名前>", "name": "<元の名前>", "size": <バイト数> }`（実体は note の共有 `files/`。ツリーの項目ではない）。線の `style`（`dashed` / `dotted`）・`width`（`thin` / `thick`）は任意（無ければ実線・ふつう）。これらを使った canvas は `"version": 2`（使っていなければ 1 — 点の端の線は 3。知らない種類の item・欄は Fractal が消さずに残す）。`fractal_get` の `files` にファイルのカードの `src` / `name` / `size` / `absPath` / `exists`（Fractal が開くのは note の `files/` の中の実体だけ — `files/` の外を指すものは `outside: true`、`..`・絶対パスは `unsafe: true`）
- **未知の version** は読み取り専用で開き、上書きしない。**壊れた JSON** は「開けません」と出して上書きしない
- 正典は `src/shared/canvas-model.js`（作る・読む・書き出す・検索する文字）。拡張機能・webview・MCP がこれを使う
- **md の中のキャンバス**（spec 20261208-1235-canvas-as-attachment）: md の本文の `[[題]](<canvasId>.canvas)`（md のサブページ `[[題]](x.md)` と同じ形 — その md が持つキャンバス。実体は note の直下の `<canvasId>.canvas` で、ツリー（台帳）には入らない。md と一緒に動く・写る）。ふつうのリンク `[題](x.canvas)` は持たない参照。`fractal_get` は md の本文をそのまま返し、`canvases` に一覧（title / href / isSubpage / absPath / exists）。ツリーの項目ではないので `fractal_tree` では扱えない（NOT_FOUND — 中身は absPath を `fractal_get` で読む）
- **ノードのキャンバス**（同じ spec）: `.out` のノードの欄 `"canvasId": "<canvasId>"`（実体は note の直下の `<canvasId>.canvas`。ページ `isPage` / `pageId` とは別の欄で、1 つのノードにはどちらか 1 つ。ツリーには入らない）。`fractal_get` はノードの欄をそのまま返す（canvasId・canvasPath）。どこからも指されていない note の直下のキャンバスは Clean Unused Files の候補（既定では選ばない）。md・ノードも持っているのにツリーにも出ているキャンバス（古い版の足し直しなど）を `fractal_tree` で delete・move-to-note すると、本体は残してツリーからだけ外す（sourceKeptOwned）
- **持ち物の印**（同じ spec・2026-12-13 の改め）: md・ノードが持つキャンバスのファイルは top-level に `"attachment": true`（`edges` の後ろ。md・ノードのために作った・写した・ツリーから md / ノードへ移したときに Fractal が付け、ツリーへ戻す・移すときに外す）。印のあるキャンバスは、どこからも指されていなくても Fractal がツリーへ自動で足さない（md のリンクを消した・ノードから外したあとは Clean Unused Files の候補）。ツリーにあるものはそのまま（古い版が足し直した）。`fractal_doctor` は印のあるキャンバスを「台帳に無い」と言わない。`fractal_canvas` はこの欄（と知らない欄）を残したまま書く（1.4.3-rc.9〜rc.17 は知らない欄として残す。rc.7・rc.8 は version 1 のキャンバスを直して書くときに捨てる — その版で直したあとはツリーに出ることがある。rc.6 以前はキャンバスを読み書きしない）

In-App リンク（`fractal://`）の形:

| リンク先 | 形 |
|---|---|
| キャンバス | `fractal://note/{note のフォルダ名}/canvas/{canvasId}` |
| 独立 md | `fractal://note/{folder}/md/{mdId}` |
| Outliner（.out） | `fractal://note/{folder}/{outId}` |
| ノード | `fractal://note/{folder}/{outId}/{nodeId}` |
| page | `fractal://note/{folder}/{outId}/page/{pageId}` |
| ツリーの添付 | `fractal://note/{folder}/file/{fileId}` |

MCP でできること（`.canvas` を直接書かない — 中身は `fractal_canvas` で書く）:
- **読む**: `fractal_get`（path に `.canvas`）→ `canvas`（正典で読んだ上の形）・`title`・`itemCount` / `edgeCount`・`images`（`src` / `absPath` / `exists`）・`readOnly`・`contentHash`。壊れた JSON は `INVALID`
- **探す**: `fractal_search` がタイトル・付箋 / テキスト / 図形の文字・フレームの名前・アイコンの名前（`label`）・矢印のラベルに当たる（`kind: "canvas"`・`canvasPath`・`matches[].itemId` = 当たった item / 矢印の id — `fractal_get` の `canvas.items` / `edges` の id。`scope: ["canvas"]` か `ext:canvas` で絞れる）。リンクカードのタイトルは当たらない
- **書く**: `fractal_canvas`（下の「キャンバスを書く」）。図（構成図・流れ図など）は `fractal_diagram`（座標を計算しない — references/diagram.md）
- **ツリー操作**: `fractal_tree` の rename（中身の `title` も変わる）/ delete（ほかの項目が使っていない画像・ファイルのカードの実体もゴミ箱へ）/ move / duplicate・move-to-note（画像・ファイルのカードの実体も運び、同じ名前があれば空いた名前にして `src` を書き換える。リンクカードの先の文書は運ばない）
- **ノードのキャンバスの題**: `fractal_modify` の set-text でキャンバスのノードの文字を変えると、そのキャンバスの `title` も先頭の行に変わる（画面と同じ — page の H1 と同じ）

### キャンバスを書く（`fractal_canvas` — spec 20261215-1541-mcp-canvas-write / ADR-0022）

画面と同じ正典（`canvas-model.js` — 画面の 1 歩 `applyChange`・選べるか `isPickable` と、操作ごとの手順の関数: 置く `placeItem`・動かす `moveSelection`・大きさ `beginResize` / `resizeTo`・消す `removeSelection`・写す `copyFragment`・重なり順 `applyZOrder`・レイヤーへ移す `moveSelectionToLayer`・アイコンをフレームに `iconsToFrames`・レイヤーの一覧 `addLayerOnList` など・画像の大きさ `imageItemSize`・揃える `alignItems`・等間隔 `distributeItems`。どれも画面が呼ぶのと同じ関数）を通るので、画面で同じ操作をしたのと同じ中身になる（線の端の付け直し・フレームの中身・重なり順・レイヤー・`version`・持ち物の印・知らない欄を残す）。画面に合わせるのに渡すもの: レイヤーの名前（`add-layer` の `name` — 省くと英語の `Layer n`。言語は MCP に分からない）・アイコンのフレームの色（`icon-to-frame` の `color` — 省くと既定の色。画面は画像のいちばん多い色）

- **対象**: `path`（今あるキャンバス）か `create`: `"tree"` + `noteDir`（ツリーに足す — `parentFolder` / `after`、既定はルートの先頭）/ `"node"` + `note`（.out）+ `target`（そのノードの `canvasId` のキャンバス — note の直下・持ち物の印。題はノードの文字の先頭の行）/ `"md"` + `md`（md の note の直下に作り、`heading` / `mdPosition` の所に `[[題]](<canvasId>.canvas)` を入れる）。`title` = 題（既定 `Untitled`）。作ったあとに `ops` を続けて書ける
- **ops は全部通るか何も書かないか**: 1 つでも失敗（無い id・範囲外・形の違う値）すると何も書かず、`error.opIndex` にその番号。create のときは台帳（outline.note）・.out・md も書く前の中身に戻し、作ったキャンバス・写した画像・ファイルも残さない（同じ時に画面が貼った画像などには触らない）。`expectedHash` に `path` の `contentHash`（create は outline.note / .out / md の `contentHash`）— 違えば `CONFLICT`。`dryRun: true` で書かずに結果だけ（`contentHash` は返さない — 写しの上の中身の値は本番の `expectedHash` に使えない。本番は今の `contentHash` を付けて同じ ops を送る）。一番上の欄も綴りの違うもの（`dryrun`・`expected_hash` など）は断る（黙って捨てて本当に書かない）
- **上限**（超えたら `INVALID` とわけ — 何も書かない）: 座標・ずらし（`x`・`y`・`dx`・`dy`・点）は ±1000 万 world px・`w` / `h` は 100 万・文字（`text`・`label`・`attributes` / `operations`・線の `label`）は 1 つの欄 10 万字・レイヤーの名前と `title` は 1000 字・呼び出しの後の item・線は 2 万（`copy` の繰り返しなど — 前からそれより多いキャンバスは、増やさなければ書ける）
- **symlink のキャンバス**: note の中を指す symlink に書くと、画面の保存と同じく先の実体へ書く（symlink はそのまま）。note の外を指すものは `OUTSIDE_NOTES`
- **ref**: 新しい item・線・レイヤーに `ref`（英数字・`_`・`-`）を付けると、後の op から `"$名前"` で指せる（`copy` は `refs: { "元の id か $ref": "名前" }`）。返り値の `refs` に名前 → 付いた id
- **返り値**: `contentHash`（次の `expectedHash`）・`refs`・`items` / `edges` / `layers`（`added` / `changed` / `removed` の id。並びが変われば `items.reordered`）・`results`（op ごと）・`layerNotices`（非表示・ロックのレイヤーへ置いたので戻したとき）・`canvasCreated`（create のとき）
- **座標**: world px（x は右・y は下が +。`x` / `y` は item の左上 — `fractal_get` の `canvas.items` と同じ）。既定の大きさ: 付箋 160 × 120・テキスト 200 × 40・図形 160 × 100（形ごとに違う — 生存線 120 × 340 など）・フレーム 480 × 320・リンクカード 260 × 104・ファイルのカード 240 × 64・画像は元の大きさから画面と同じ決め方（長い辺が 480 より大きければ 480 に・64 より小さければ 64 に、縦横比のまま — 元の大きさは PNG・JPEG（Exif の向きも）・GIF・WebP・SVG のファイルの頭から読む。読めない形は 240 × 180）
- **色**: `red` `orange` `amber` `yellow` `lime` `green` `emerald` `teal` `cyan` `sky` `blue` `indigo` `violet` `purple` `fuchsia` `pink` `rose` `slate` `gray` `zinc`（画面のパレット）か `#rrggbb`。フレームの `stroke` / `fill` は `"none"`（線なし / 透明）も。付箋の既定は `yellow`、図形は `blue`
- **形**（`shape`）: 上の図形の一覧（`rect` … `uml-fork`）

| op | 欄 | 画面の操作 |
|---|---|---|
| `add` | `type`（`sticky` / `text` / `shape` / `frame` / `link`）・`x`・`y`・`w`?・`h`?・`text`・`color`・`shape`・`attributes` / `operations`（`uml-class` の区画）・`link`（`fractal://`）か `target`（この note の項目 — ツリーの md・.out・キャンバス・添付の id / 題 / 絶対パス、page md・md のサブページの絶対パス）・`corner` / `stroke` / `fill` / `lineStyle`（frame）・`layer`・`ref` | 置く（フレームはそのレイヤーの一番奥・実行中の箱は近くの生存線に吸い付く） |
| `place` | `path`（ローカルのファイルの絶対パス）・`x`・`y`・`w`?・`h`?・`layer`・`ref` | ファイルのパスを貼る・落とす（画像 → note の `images/`・20MB まで、ほか → `files/`・50MB まで、登録した note の md・.out → リンクカード。フォルダ・FIFO・名前と違う種類の実体の symlink・登録した note のキャンバス / ツリーの添付・秘密の置き場（`~/.ssh`・`~/.aws`・`~/.gnupg`・`~/.config/gcloud`・`~/.kube`・`~/Library/Keychains`・`.env` など — symlink の先も。`INVALID`・`reason: "secret-path"`）のファイルは置かない。台帳から外れた note の直下のキャンバスは画面と同じく戻してから写す）。画像の `w` / `h` を省くと元の大きさから画面と同じ決め方（片方だけ渡すと、もう片方はその決め方の値 — 縦横比を保つなら両方渡す） |
| `update` | `id`・`text`・`color`・`shape`・`attributes`・`operations`・`label`（アイコンの名前）・`link` / `target`・`corner`・`stroke`・`fill`・`lineStyle`・`icon: null`（角のアイコンを外す） | 文字の編集・色・形・浮くパネル |
| `move` | `ids`・`edges`（点の端を持つ線）・`dx` / `dy` か `x` / `y`（`ids` の 1 つめの左上） | 矢印キーで動かす（選んだフレームの中に収まっているもの・生存線の実行中の箱も一緒） |
| `resize` | `id`・`x`・`y`・`w`・`h` | 四隅のハンドル（生存線は付いた線の端・実行中の箱が付いたまま）。ハンドルと同じく 20 より小さくしない（元がもっと小さい形 — 同期バー・実行中の箱 — は元の大きさまで）・整数に丸める |
| `remove` | `ids`・`edges` | Delete（付いていた線も消える。片方が点の線・非表示 / ロックのレイヤーの線は点の端にして残す。画像・ファイルの実体は消さない — Clean Unused Files に任せる） |
| `order` | `ids`・`to`（`front` / `back` / `forward` / `backward`） | 重なり順（フレームは自動で下 — 動かない） |
| `copy` | `ids`・`edges`・`dx` / `dy`（既定 20）・`layer`・`refs` | コピー・貼り付け |
| `connect` | `from`（item）か `fromPoint` `{x, y}` か `fromOn` `{edge, t}`・`to`（同じ）・`fromAnchor` / `toAnchor` `{x, y}`（箱の中の割合 0〜1）・`label`・`color`・`fromEnd` / `toEnd`（`none` / `arrow` / `triangle` / `diamond` / `diamond-filled`）・`style`（`solid` / `dashed` / `dotted`）・`width`（`thin` / `normal` / `thick`）・`route`（`straight` / `elbow` / `curve`）・`layer`・`ref` | 線を引く・青丸でつなぐ |
| `update-edge` | `id`・`label`・`color`・`fromEnd`・`toEnd`・`style`・`width`・`route`（`null` = 既定に戻す） | 線の浮くパネル・右クリック |
| `set-end` | `id`・`which`（`from` / `to`）・`item`（+ `anchor`）か `point` か `on` | 線の端の丸のドラッグ |
| `bend` | `id`・`manual`・`points`（曲がり点 — 渡すと手動にする。`[]` = 点の無い形。点は整数に丸める） | 線の形（自動 / 手動）・曲がり点 |
| `reverse` | `edges` | 向きを反対に |
| `add-layer` | `name`・`above`・`ref` | 一覧の「+」（足したレイヤーがその後の op の既定のレイヤー）。`name` を省くと画面と同じ決め方の既定の名前だが英語の `Layer n`（画面は表示の言語で「レイヤー n」など — MCP には言語が分からないので、ユーザーの言語に合わせるなら `name` を渡す。レイヤーの無いキャンバスに足すと一番奥の既定のレイヤーも `Layer 1` になる — 合わせるなら `update-layer` の `name`） |
| `update-layer` | `id`（`""` = 一番奥）・`name`・`visible`・`locked`・`index`（0 = 一番奥） | 名前の変更・目・鍵・並べ替え |
| `remove-layer` | `id` | レイヤーを消す（中身は 1 つ奥へ。1 枚だけなら消せない） |
| `to-layer` | `layer`・`ids`・`edges` | レイヤーへ移す（両端とも移す item に付いた線も一緒に） |
| `icon-to-frame` | `ids`（アイコン）・`color`? | フレームにする（直角・実線・400 × 300・角にアイコン）。色を渡さなければ画面と同じくアイコンの画像のいちばん多い色（取れなければ既定の色）。`color` を渡せばその色 |
| `align` | `ids`（2 つ以上）・`edge`（`left` / `hcenter` / `right` / `top` / `vcenter` / `bottom`） | 複数を選んだときの浮くパネルの左揃え・左右中央揃え・右揃え・上揃え・上下中央揃え・下揃え。基準は `ids` 全体の範囲（左揃え = 各 item の左端を範囲の左端に — PowerPoint・draw.io と同じ）。フレームは中に収まっているものごと動き、フレームとその中身を一緒に渡したらフレームごと 1 つとして揃える（揃えるまとまりが 1 つなら何も変えない — `note`）。付いた線は付いていく。動く分は整数に丸める（真ん中にそろえたずれは 0.5px まで） |
| `distribute` | `ids`（3 つ以上）・`axis`（`horizontal` / `vertical`） | 浮くパネルの左右に等間隔・上下に等間隔。まとまり（`align` と同じ決め方）を位置の順（左端 / 上端）に並べ、両端の 2 つは動かさず、間の隙間（箱と箱のあいだ）を同じにする（整数に丸めるので隙間の違いは 1px まで）。返り値の `moved` = 動いたまとまりの先頭の id と `dx` / `dy` |

- **レイヤー**: 新しい item・線は、`layer` を省くと画面と同じ決め方（今のレイヤー — 初めは表示でロックの無いいちばん手前。`add-layer` で足した・`layer` を付けた op の後はそのレイヤー）。`layer` に非表示・ロックのレイヤーを渡すと、画面で選んで置いたときと同じく表示・ロック解除に戻す（`layerNotices`）。非表示・ロックのレイヤーの item・線も変えてよい（AI は自由に変えてよい — レイヤーの表示・ロックはそのまま。一緒に動く・消える付き物 — フレームの中身・付いた線 — は画面の手順と同じく、非表示・ロックのレイヤーのものを入れない）
- **リンクカード**の `link` は In-App リンク（`fractal://`）だけ（画面も `fractal://` だけを開く — web の URL・`file://` は付箋の `text` に書く）
- **例 — 付箋を 3 つ並べて線でつなぐ**: `ops: [{op:"add",ref:"a",type:"sticky",x:0,y:0,text:"案 A"}, {op:"add",ref:"b",type:"sticky",x:240,y:0,text:"案 B"}, {op:"add",ref:"c",type:"sticky",x:480,y:0,text:"案 C"}, {op:"connect",from:"$a",to:"$b"}, {op:"connect",from:"$b",to:"$c"}]`
- **例 — フレームで囲む**: 囲む item の箱（`x` / `y` / `w` / `h`）の外側に余白を足して `{op:"add",type:"frame",x:-40,y:-60,w:720,h:240,text:"案",layer:"<囲む item のレイヤーの id>"}`（フレームは置いたレイヤーの一番奥 = 中身の下に描かれ、中に収まった item はフレームと一緒に動く。囲む item と同じレイヤーに置く — 手前のレイヤーに置くと中の色で中身を隠す。レイヤーが 1 枚なら `layer` は要らない）
- **例 — 図形のフローチャート**: `{op:"add",ref:"s",type:"shape",shape:"flow-terminator",x:0,y:0,text:"開始"}`・`{op:"add",ref:"d",type:"shape",shape:"flow-decision",x:0,y:140,text:"条件"}`・`{op:"add",ref:"e",type:"shape",shape:"flow-process",x:0,y:300,text:"処理"}`・`{op:"connect",from:"$s",to:"$d"}`・`{op:"connect",from:"$d",to:"$e",label:"はい",route:"elbow"}`
- エラー: `CONFLICT`（読んだあとに変わった — 読み直す）/ `NOT_FOUND` / `READ_ONLY`（この版より新しい version — 書かない）/ `INVALID`（壊れたキャンバス・引数）/ `OUTSIDE_NOTES`
---

## 7. 検索の範囲（`NotesFileManager.searchFilesStreaming` と同じ方針）

検索は 1 つの Notes フォルダ内で次の層にわたる:

1. **`.out` のノード**: `text` と `subtext[:500]`
2. **ルート直下 `.md`**: 本文
3. **Page `.md`**: ただし「その `.out` の `nodes` を走査し、`pageId` を持つノードに対応する `<pageId>.md` だけ」を検索（ディレクトリ全列挙ではない）→ **未リンクページや他 outline 所有ページを混ぜないため**
4. **キャンバス `.canvas`**: タイトル・付箋 / テキスト / 図形の文字・UML のクラスの属性と操作（`sections` — 形がクラスのときだけ）・フレームの名前・アイコンの名前（画像の `label`）・矢印のラベル（どれを当てるかは正典 `canvas-model.extractSearchText`。1 行ずつ）。リンクカードのタイトル・冒頭はファイルに無いので当たらない。壊れた JSON は飛ばす
5. **添付 `files/`**: PDF / Office / テキストの中身

`ext:md` / `ext:out` / `ext:canvas` / `ext:pdf` のように先頭に書くと、その種類だけに絞れる（`.out` = out、note md・page md = md、キャンバス = canvas、添付 = 実際の拡張子）。

MD 本文の検索前に、DOM レンダ後テキストと一致させるため以下正規化:
- `![](...)` を丸ごと削除
- `[text](url)` を `text` のみに短縮
- 各行 200 文字まで

---

## 8. VSCode 拡張の設定項目（`fractal.*`）

`package.json` の `contributes.configuration`（抜粋）:

| 設定キー | デフォルト | 説明 |
|---------|-----------|------|
| `fractal.theme` | `auto` | テーマ (`light`/`dark`/`auto`) |
| `fractal.language` | `default` | UI 言語 |
| `fractal.showOpenInTextEditor` | `true` | Open in Text Editor ボタンの表示 |
| `fractal.canvas.iconLibraries` | `[]` | もう使わない（前のアイコン集のフォルダの並び — 置き場 `~/.fractal/icon-libraries.json` がまだ無いとき 1 回だけそこへ移る。§6b・`fractal_icon_libraries`） |

**画像/添付の保存先はグローバル設定では制御されない**（v0.212.0 で `fractal.imageDefaultDir` / `fileDefaultDir` / `forceRelative*` 撤廃）。保存先はフラット規約で固定（`<note>/images`・`<note>/files`）。fractal note 外の standalone md のみ、md 同フォルダの `.fractal.json` サイドカー（`{imageDir, fileDir}`）で上書き可（ADRL-0016）。`.out` 内 `pageDir` / `imageDir` / `fileDir` フィールドの per-file 上書きも引き続き有効。

Electron 側は `~/Library/Application Support/fractal-desktop/config.json` の対応キー。

---

## 9. よくあるパス解決の落とし穴

- **pageDir はフラットで note 直下共有**: 全 .out の page md が同じ `<note>/` 直下に並ぶ。ディレクトリ内 `.md` 全列挙ではなく、必ず `<nodes>.*.pageId` → `<pagesDir>/<pageId>.md` で引く（他 outline のページや Notes-md を混ぜない）
- **画像・ファイルの相対パス基準**:
  - `node.images[]` / `node.filePath` → `.out` ディレクトリ基準 (フラットでは `images/foo.png`)
  - Page MD 内 `![]()` / `[]()` → md ファイルの場所基準 (フラットでは同じく `images/foo.png`)
  - 混同すると画像表示されない/リンク切れになる（legacy note では基準 dir が異なるので注意）
- **ファイル名ユニーク化**: 画像は `image_<Date.now()>_<rand>.<ext>`、ファイル添付は元ファイル名 + 衝突時 `-1`/`-2` サフィックス
- **`.out` / md / キャンバスを VSCode/Electron で開いた状態で外部から書くとき**: MCP の書き込みは `expectedHash` で「読んでから変わっていないか」を確かめる（変わっていれば CONFLICT）。開いている画面は外部の変更を取り込むが、念のため大きな変更の前はユーザーに保存してもらう

---

## 10. Claude Code がファイル操作する時のチェックリスト

1. 対象 Notes フォルダを確定（§1 の順で解決、曖昧ならユーザーに確認）。`fractal_resolve` / `fractal_list_notes` で絶対パスを得る
2. **書き込みは JSON 手編集より fractal MCP の tool を使う**（`fractal_add` / `fractal_attach` / `fractal_modify` / `fractal_tree` / `fractal_canvas` が相互排他・ID 採番・パス規約・タイトル同期・ゴミ箱・キャンバスの線の端とレイヤーを守ってくれる）。`.out` / `outline.note` / `.canvas` は手編集しない。md の本文は直接編集してよい（H1・画像・添付・subpage は上の規約どおり tool で）
3. 書く前に `fractal_get` で contentHash を取り、`expectedHash` に付ける（CONFLICT なら読み直す）
4. 未移行の可能性がある note は先に `fractal_doctor` でプリフライト（layout WARN が出たら本体の移行ゲートでフラット化してもらう）
5. 削除・移動・ページ解除は `dryRun: true` で何が変わるか（trashed）を確かめてから
6. ノード・項目を本文 / タイトルで指定するときは完全一致が既定。AMBIGUOUS なら candidates の id を使うかユーザーに選んでもらう（推測で選ばない）

---

## 参照ソース

- `src/shared/notes-file-manager.ts` — `.out` / `outline.note` / `.canvas` I/O、検索
- `src/shared/canvas-model.js` — キャンバス（`.canvas`）の形の正典（作る・読む・書き出す・検索する文字）
- `src/shared/markdown-import.ts` — MD 取り込み、画像処理、テーブル正規化
- `src/shared/file-import.ts` — ファイル添付コピー
- `src/shared/drop-import.ts` — D&D 経路の統合
- `src/notesFolderProvider.ts` — VSCode フォルダ登録 UI（globalState 永続化）
- `electron/src/settings-manager.ts` — Electron 設定 (electron-store)
- `package.json` (`contributes.configuration`) — VSCode 設定キー定義

---

## tools を使うときの注意

- ノード ID・Page ID・item ID は tool が採番する（手書きしない）。返り値の id を次の操作に使う
- `parent` / `target` / `item` / `heading` は ID か本文 / タイトルで指定する（既定は完全一致）。見つからなければ NOT_FOUND、複数なら AMBIGUOUS で止まり、勝手に root や先頭にフォールバックしない
- `fractal_modify` の delete / unpage と `fractal_tree` の delete は、消した項目が持っていた page md・画像・添付のうち、その操作で参照されなくなったものだけを OS のゴミ箱へ移す（戻せる。数えきれない note では消さずに `autoTrashSkipped` で理由を返す）。`dryRun: true` で先に確かめられる
- `fractal_modify` の page-to-md は画面と同じく元のノードを空のノードとして残す（要らなければ delete）。md-to-page は md item をツリーから外して page にする
- ノードのサブテキスト・折りたたみ・インデント・画像・添付を外す・複製・分割 / 結合・キャンバスを外す・md を行ごとにノードへは `fractal_modify` の op、`.out` の表示モード・タスクモード・アーカイブ・ピン留めのタグ・マインドマップは `fractal_outliner`（画面と同じ正典の関数 — [outliner.md](outliner.md)）
- 別の note への移動（`fractal_modify` move + toOut / `fractal_tree` move-to-note）は page md・画像・添付・subpage を移動先へ複製してから、移動元で参照されなくなった実体を片付ける
- キャンバスの中身（付箋・図形・線・フレーム・レイヤー・画像）は `fractal_canvas` で書く（`ops` は全部通るか何も書かないか・`"$ref"` で前の op の item を指せる・非表示 / ロックのレイヤーのものも変えてよい）。読むのは `fractal_get`、探すのは `fractal_search`、改名・削除・複製・移動は `fractal_tree`（§6b）
- `.out` の Database の列・セル・選択肢・ガントチャート（日付・依存関係・親の状態・担当者・欄の設定）・DB リンクは `fractal_database` で書く（`ops` は全部通るか何も書かないか — 相手の `.out`・`outline.relations` も。詳しくは [database.md](database.md)）
- md を page として取り込むと、md 内の画像・📎 添付・ローカルファイルへのリンク・subpage は Notes フォルダへコピーされ相対パスに書き換わる（URL・anchor・存在しないファイル・md のフォルダより外の参照はそのまま）
- HTML を `fractal_attach` で添付すると、HTML のフォルダの中を指す画像・ファイルも `images/` `files/` へコピーされ URL が書き換わる（外・存在しない参照はそのまま）。返り値の `html` と `htmlWarning` をユーザーへの報告に使う
- `fractal_doctor` は書き込まない。孤児の判定は UI の Cleanup（Clean Unused Files）と同じ。修復は結果をユーザーと相談してから
- `fractal_search` はバイナリ添付の中身を検索しない（パスだけ。docx / pptx / xlsx / pdf は抽出して検索）。`outline.note` のフォルダ階層は結果に反映しない
- サーバーの実体は `agent-capability/plugin/server/server.mjs`（`npm run compile` / `node agent-capability/server-src/build.mjs` で作る bundle。SDK・zod・src/shared の正典を含む）。`agent-capability/server-src/src/server.mjs` はソースの入口で、直接は起動できない
