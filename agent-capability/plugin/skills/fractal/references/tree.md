# ツリー・付け替え・md のリンク・日のノート・掃除（fractal MCP）

spec 20261216-0102-mcp-remaining-parity。画面の Notes のツリー・D&D の付け替え・md のリンクの右クリック・Daily Notes・Clean Unused Files でできることを、
plugin（MCP）でも同じ中身でできる。どれも画面と同じ正典の関数を通る（ADR-0022 — 画面で同じ操作をしたのと同じ台帳・.out・md・実体になる）。

## 書くときの決まり（どの op も同じ — fractal_canvas と同じ）

- **全部通るか何も書かないか**: 途中で失敗したら、その呼び出しが書いたもの（台帳・.out・md・写した画像 / 添付・作ったファイル）を元に戻す
- **expectedHash**: 読んだときの contentHash（`fractal_get`）。違えば何も書かずに `CONFLICT` → 読み直してやり直す。
  ツリーの op は outline.note、`relink` は元の入れ物（outline.note / .out / md）に `expectedHash`・先の入れ物に `targetExpectedHash`、
  md の op（duplicate-link・drawio・canvas-title・inapp-link の targetMd）は md、`daily` は dailynotes.out（まだ無ければ outline.note）
- **dryRun: true** で書かずに結果だけ（`daily` を除く）。**引数は strict**（綴りの違う欄・その op で使わない欄 — 下の表の引数と `noteDir`・`match`・`dryRun`・`expectedHash` のほか — ・from / to の中の知らない欄は断る）
- **上限**: items・paths は 2000 個・名前（ノートの名前・キャンバスの題）は 1000 字・daily の text は 10 万字・cleanup の trash は 2000 個
- 秘密の置き場（`~/.ssh`・`~/.aws`・`.env` など — symlink の先も・取り込む md の中から指したものも）は写さない・リンクしない（`INVALID`・`reason: "secret-path"`）

## fractal_tree（ツリー）

| op | 引数 | 画面の操作 |
|---|---|---|
| `set-color` | `item`・`color`（red orange amber yellow lime green emerald teal cyan sky blue indigo violet purple fuchsia pink rose slate gray zinc / `null` か `"none"` = 外す） | 右クリックの Set Color |
| `set-favorite` | `item`・`favorite`（true = 足す / false = 外す — .out / md / キャンバス / 添付） | ☆ Add to Favorites / ★ Unfavorite |
| `set-collapsed` | `item`（仮想フォルダ）・`collapsed`（true = 閉じる / false = 開く） | フォルダの ▶ / ▼ |
| `set-note-title` | `title`（`""` = 外してフォルダ名に戻す） | ツリーの上のノートの名前 |
| `move-items` | `items`（並び）・`parentFolder` / `after` / `position` | 複数選択の D&D（順を保って 1 回で。選んだフォルダの中のものはフォルダと動く。自分の中へは断る） |
| `import` | `paths`（外のファイル・md・フォルダの絶対パス）・`parentFolder` / `after` / `position`（既定 = ルートの先頭） | ツリーへの D&D（md は画像・📎・subpage ごと、フォルダは中身ごと — 2000 ファイル・深さ 20 まで、.canvas はキャンバス、ほかは添付） |
| `link-folder` | `folderPath`（note の外の実フォルダ）・`parentFolder` | New link folder（ノートのフォルダ自身・親・中・もうリンクしたものは断る） |
| `relink-folder` | `item`（folderLink）・`folderPath` | Re-link |

今と同じ値なら書かない（`unchanged: true`）。返り値に `changed`（contentHash）。

## fractal_attach の op（付け替え・md のリンク）

`relink` — 画面の D&D と同じく所有を移す（元からは外れる。実体は動かさない。別の note は写す）:

| from ＼ to | `{ tree, parentFolder?, after?, position? }` | `{ note, parent?, position? }`（.out のノード） | `{ md, heading?, mdPosition? }` |
|---|---|---|---|
| `{ noteDir, item }`（ツリーの md / 添付 / キャンバス） | — （`fractal_tree` の move） | md = page のノード・添付 = 📎 のノード・キャンバス = キャンバスのノード | `[[題]](x.md)`・`[📎 名前](files/…)`・`[[題]](x.canvas)` |
| `{ note, node, asset? }`（ノードのページ・📎・キャンバス） | ツリーの項目（添付が全部外れた子の無いノードは消える — バレットの D&D と同じ） | — （`fractal_modify` の move） | subpage・📎・キャンバスのリンク |
| `{ md, href }`（md の subpage・📎・キャンバスのリンク） | ツリーの項目（元の md からリンクを外す） | page / 📎 / キャンバスのノード | ほかの md へ |

ノードの `position`: `child`（既定 = 子の末尾）/ `first`（子の先頭）/ `after` / `before`（兄弟）。ノードの添付が 2 つ以上なら `asset` で選ぶ。

- `duplicate-link`（`targetMd`・`href`）: md のリンクの Duplicate — 実体ごと写し、複製のリンクを画面の editor と同じ所に入れる（同じ正典 `MarkdownLinkParser.insertDuplicateLink`）:
  箇条書きは同じ深さの次の項目（番号付きは次の番号にして後ろを送る・チェックボックスは付けない）・段落の行と見出しはその行の直後・引用と表の中は文書の末尾。同じ href が 2 つ以上なら最初のもの
- `drawio`（`targetMd`・`heading` / `mdPosition`）: md の files/ に draw.io のひな形（diagram.drawio.svg — 空いた名前）を作って `![…](files/…)`
- `canvas-title`（`targetMd`・`href`・`title`）: md のキャンバスのカード `[[名前]](x.canvas)` の名前とキャンバスの題を `title` に
- `inapp-link`（`from: { noteDir, item }` か `{ note, node, asset?: "page" }`）: Copy In-App Link と同じ `[題](fractal://…)` を返す。`targetMd` があればその md に入れる

## fractal_add の daily（日のノート）

`{ daily: true, notesDir, date?: "YYYY-MM-DD"（省略 = 今日 — この機械の時刻）, text?, position? }` — 画面の Daily Notes と同じ:
無ければ dailynotes.out を作ってツリーの先頭に、年 → 月 → 日のノードを無いものだけ先頭に足す（同じ日はもう一度足さない）。
`text` があれば日のノードの子に足す（#tag は tags に。`position`: `child` = 子の末尾（既定）/ `first` = 子の先頭 — `after` / `before` は日のノードの兄弟になるので断る）。返り値 `{ absPath, date, dayNodeId, fileCreated, dayCreated, nodeId? }`。

## fractal_cleanup（Clean Unused Files）

- 既定（`trash` なし）は**一覧を見せるだけ**（何も消さない）: note ごとに `candidates`（`id`・`type`: orphan-md / orphan-canvas / orphan-image / orphan-file・`relPath`・`sizeBytes`・`selectedByDefault`）と
  `danglingPairs`（DB リンクの見つからない組 — `id`・`relId`・`count`）。数え方は画面と同じ正典（ほかの登録した note からの In-App リンク・`../` のパスも使用中に数える）
- 読めない所がある note（outline.note・.out・canvas・md が読めない・知らない種類・古い置き方）は候補を出さず `skipped` に理由（消さない）
- **消すのはユーザーに一覧を見せて確かめてから**: `trash` に id を渡す（md・ツリーに無いキャンバスはユーザーのものかもしれない — `selectedByDefault: false`）。
  消す直前に数え直し、今の候補に無い id が 1 つでもあれば何も消さずに `INVALID`（`unknownIds` — 見せ直す。id はファイルの大きさと更新時刻も見るので、一覧の後に書き換わった・同じ名前の別のファイルができたものも INVALID）。選ばなかった md が使う画像などは残す（`kept`）。
  消すのはいつも OS のゴミ箱（完全には消さない。ゴミ箱が無ければ `TRASH_UNAVAILABLE`）。`dryRun: true` は消すはずのものだけを返す
- 開いている Fractal の画面で切り取り / コピー中のノードの page・画像・添付と、VS Code のエディタで保存していない文書は、画面が note の外の印（`~/.fractal/in-use/<pid>.json`）に書いたものを数える（返り値 `inUse`）。保存していない文書がある note は数えない（`unsaved`）。読めない印があれば、どの note も数えない
- `notes` を省くと登録した note の全部（画面の All Notes）。画面の保存待ち（打ってから数秒）は数えられないので、画面で保存・貼り付けが済んでから

## 読む側（fractal_get / fractal_list_notes）

note のツリーの各項目に `color`・`favorite`・`collapsed`（フォルダ）。note に `noteTitle`・`noteTitleSet`（false = フォルダ名で出している）・`favorites`（画面の Favorites と同じ並び）・
`sync`（同期先 — `{ kind: "s3", bucketPath }` / `{ kind: "gdrive", folder: { id, name } }` / `{ kind: "none", googleDriveFolderCleared: true }`（Drive をやめて S3 も無い）/ `null`（決めていない）。読むだけ）。

## 例

- 「会議メモを赤にしてお気に入りに」: `fractal_get {path: noteDir}`（contentHash）→ `fractal_tree {noteDir, op:"set-color", item:"会議メモ", color:"red", expectedHash}` → 返り値の `changed[0].contentHash` で `{op:"set-favorite", item:"会議メモ", favorite:true}`
- 「ダウンロードの spec.md を資料フォルダに取り込んで」: `fractal_tree {noteDir, op:"import", paths:["/Users/me/Downloads/spec.md"], parentFolder:"資料"}`
- 「議事録をこのノードの下へ」: `fractal_attach {op:"relink", from:{noteDir, item:"議事録"}, to:{note:"/…/work.out", parent:"<nodeId>", position:"child"}}`
- 「md の 📎 spec.pdf をツリーへ出して」: `fractal_attach {op:"relink", from:{md:"/…/a.md", href:"files/spec.pdf"}, to:{tree:noteDir}}`
- 「今日の日記に一行」: `fractal_add {daily:true, notesDir, text:"今日のメモ"}`
- 「使っていないファイルを掃除」: `fractal_cleanup {notes:[noteDir]}` → 一覧をユーザーに見せて確かめる → `fractal_cleanup {notes:[noteDir], trash:["file-…", "dblink-…"]}`
