# Fractal の一覧・同期の設定・リンクしたフォルダ（fractal_notes / fractal_folder）

画面の Fractal List（Fractal の一覧）・Fractal の設定の画面（同期）・ノートの Tools タブの同期先・フォルダビュー（リンクしたフォルダ）でできることを plugin から行う tool の説明（spec 20261216-0102-mcp-remaining-parity / ADR-0022）。どちらも画面と同じ正典の関数を通るので、画面で同じ操作をしたのと同じ中身になる。書き込みの決まり（`expectedHash` → `CONFLICT`・ops は全部通るか何も書かないか・`dryRun`・一番上の引数も厳しく見る）は `fractal_canvas` と同じ。

## Fractal の一覧（`<名前>.fractal`）

- 一覧はノートのフォルダの並び。JSON `{ "version": 1, "notes": ["/abs/note-a", "/abs/note-b"], "sync": { "enabled", "target", "autoSync", "s3Location"? } }`（`sync` = その Fractal の同期の設定 — 無ければ無効）。知らない欄（新しい版が足したもの）は書いても残る
- 置き場: 初回は `~/.fractal/default.fractal`（Windows は `%USERPROFILE%\.fractal`）。ほかの場所の一覧も画面の Fractal List に登録できる
- **plugin が書ける一覧は `~/.fractal` の直下の `<名前>.fractal` だけ**（ほかの場所の一覧・その下のフォルダの一覧・symlink の一覧は読むだけ — `OUTSIDE_NOTES`）。読み取り専用の一覧（mode に書き込みが無い）・壊れた一覧・この版より新しい version の一覧は書かない（`READ_ONLY` / `INVALID` — Fractal の画面も書かない）
- 読む: `fractal_list_folders` の `fractals`（`path`・`name`・`contentHash`・`notes`・`sync`・`writable`・`readOnly`・`error`・`registeredIn`）

## fractal_notes

対象は `fractal`（一覧の絶対パス — `fractal_list_folders` の `fractals[].path`）か `create`（新しい一覧の名前 — 英数字・`-`・`_` の 1〜64 字。`~/.fractal/<名前>.fractal` を作る）。`note-sync` だけなら要らない。`expectedHash` = `fractal` の `contentHash`。

| op | 欄 | 画面で同じこと |
|---|---|---|
| `add` | `note`（ノートのフォルダの絶対パス）・`before`（このノートの前に）・`position: first` | Notes の一覧の Add Existing Note Folder…（末尾）。実体のパス（大文字小文字・Unicode の書き方もディスクのとおり）で足す。もうあれば足さない（`already: true` — `before` / `position` があれば置き場だけ動かす: `moved`）。outline.note の無いフォルダは Fractal で開くと新しいノートとして始まる |
| `remove` | `note` | Remove（一覧から外すだけ。フォルダは消さない） |
| `move` | `notes`（並べ替えるノート — 1 つ以上）・`before` / `position: first`（無ければ末尾） | 一覧のドラッグ & ドロップ |
| `sync` | `enabled`・`target`（`s3` / `gdrive` — 同期先をまだ持たないノートの既定）・`autoSync`・`s3Location`（`バケット` か `バケット/フォルダ` — `""` で外す） | Fractal の設定の画面（同期）。使えない S3 の置き場所は `INVALID`（画面は書かずに捨てる） |
| `note-sync` | `note`（ノートのフォルダ）・`s3`（S3 のパス `バケット/…`）か `gdrive: null`・`expectedHash`（その outline.note の `contentHash`） | ノートの Tools タブ: S3 のパスの「保存」（Google Drive のノートは「S3 で同期する」で Drive を外してから — `s3` を渡すと Drive は外れる。Drive のファイルは消さない）/ `gdrive: null` = Google Drive の同期先を外す（S3 のパスがあればそれに戻る） |

- 足さないフォルダ（実体のパスで確かめる — 大文字小文字・NFC / NFD を変えた書き方でも同じ）: ルート・ホームとそれを含むフォルダ・`~/.fractal` の中とそれを含むフォルダ・秘密の置き場（`~/.ssh` など）の中とそれを含むフォルダ（中のすべてが同期・共有に乗るため。足すならユーザーが画面で）
- 返り値: `results`（op ごと）・`fractal`（`path`・`notes`・`sync`・`contentHash`）・`changed` / `created`・`registerHint`（作った一覧を画面の Fractal List に出すには Fractal で「Add existing .fractal…」— 登録は VS Code・デスクトップ版の中の保存場所で、plugin からは書けない）
- **新しい同期先は、この PC で一度手で同期するまで自動では同期しない**: 同期の基準は「ノートと同期先の組」ごと（`~/.fractal/sync-base` — plugin は触らない）。`note-sync` で新しいパスを書いたノート・Fractal の同期先（`sync`）で同期するノートは、画面の同期のボタン・すべて同期で一度同期してから自動同期が走る（それまで「最初の同期はボタンで」）。`note-sync` の返り値の `established` = その組をこの PC でもう同期したか。**手で同期するときも、この PC から初めて送る行き先なら、画面が送る前に行き先（`s3://…` / `マイドライブ › Fractal › …`）を出してユーザーに確かめる**（同期先を決めたのが AI でも人でも。すべて同期は当てはまるノートをまとめて 1 回聞き、断ったノートは送らずに飛ばす。相手に同じ名前のノートがあるときは、その確かめ 1 回だけ）
- しないこと（わけ）: 同期そのものの実行と Google Drive のフォルダにつなぐ（S3 / Google Drive のログインの情報は VS Code・デスクトップ版の中にあり、plugin から触れない）・ノートごとの自動同期の上書き（全体に従う / オン / オフ）と Fractal List への登録（その PC の保存場所 — VS Code の globalState・デスクトップ版の userData — は動いている間に外から書けない）。ユーザーに画面で頼む
- 上限: ops 200・一覧のノート 1 万・S3 のパス 1024 字

例:

```json
{ "fractal": "/Users/me/.fractal/default.fractal", "expectedHash": "<contentHash>",
  "ops": [ { "op": "add", "note": "/Users/me/notes/work" },
           { "op": "move", "notes": ["/Users/me/notes/work"], "position": "first" },
           { "op": "sync", "enabled": true, "target": "s3", "autoSync": true, "s3Location": "my-bucket" } ] }
```

```json
{ "ops": [ { "op": "note-sync", "note": "/Users/me/notes/work", "s3": "my-bucket/Fractal/work", "expectedHash": "<outline.note の contentHash>" } ] }
```

`fractal_list_notes` の各ノートの `sync`: `location`（ノートの同期先 — outline.note の `s3BucketPath` / `googleDriveFolder`。`fractal_get` の `sync.location` と同じ形: `{ kind: "s3", bucketPath, uri }`（空のパスは `empty: true`）/ `{ kind: "gdrive", folder }` / `{ kind: "none", googleDriveFolderCleared: true }`（Google Drive を外した）/ `null`）・`established`・`fractals`（このノートを含む一覧とその `sync`・`registered` = 画面の Fractal List に登録した一覧か）・`effective`（実効の同期先 — 画面の Fractal List に登録した一覧だけから決める。登録していない一覧の設定は画面も使わない: `note` = ノートの同期先 / `fractal` = 一覧の同期先 — 最初の手動の同期でノートに書かれる / `none` / `ambiguous` = 登録した 2 つ以上の一覧に入っている — 画面は Notes に出している一覧の設定を使う）。

## リンクしたフォルダ（folderLink の先）と fractal_folder

- リンクしたフォルダ = note のツリーに登録した folderLink（`fractal_get` の note のツリーの `type: "folderLink"`・`absPath` = リンク先）。画面ではフォルダビューで開く実フォルダ
- 対象は `noteDir`（note のフォルダ）+ `link`（folderLink の項目の id / タイトル / リンク先の絶対パス）。`expectedHash` = `noteDir` の outline.note の `contentHash`（リンクの登録が読んだときのままか）。`path`・`to`・`parent` はリンクしたフォルダからの相対パス（`a/b.md`。`""` = フォルダそのもの）か、その中の絶対パス
- **書くのはリンクしたフォルダの中だけ**。画面のフォルダビューに出るものだけを扱う: 外・`..`・symlink（途中も — たどらない）は `OUTSIDE_NOTES`、隠しファイル（`.` で始まる — 画面で「隠しファイルを表示」にしていないとき）は `INVALID`
- リンク先がリンクしてよい所でなければ、画面でリンクしてあっても書かない（`OUTSIDE_NOTES`）: note 自身・その中・それを含むフォルダ・ホームとそれを含むフォルダ・秘密の置き場（`~/.ssh` など）の中とそれを含むフォルダ・`~/.fractal`・`~/Library`・ホームの直下の隠しフォルダ（`~/.config`・`~/.claude` など）・システムのフォルダ（`/System`・`/usr` など）・ほかのノートの中・登録したノートを含むフォルダ。`fractal_tree` の `link-folder` / `relink-folder` も同じ確かめ（実体のパスで比べる — 大文字小文字・NFC / NFD を変えても抜けない）。**リンクを足すのは、どのフォルダかをユーザーに確かめてから**（リンクすると plugin がその中を書けるようになる）
- 消すのはいつも OS のゴミ箱（完全には消さない）。ゴミ箱へは全部通ってから移す — 途中で失敗したら書いたもの・消すもの・動かす元は元の所に戻る（error の `trashed: []`・`trashUndone`）。全部通ったのに OS のゴミ箱へ移せなかったものは見える所に戻して `trashFailed`（`keptAt`）で知らせる

| op | 欄 | 画面で同じこと |
|---|---|---|
| `create` | `name`・`kind`（`folder` — 既定 / `md` = `# 名前` の md。`.md` を足す）・`parent` | New Folder / New Markdown |
| `rename` | `path`・`name`（同じ階層で。同じ名前があれば断る。大文字小文字だけの付け直しも可） | 名前の付け直し |
| `move` | `path`・`to`（移す先のフォルダ） | フォルダビューの中のドラッグ。同じ名前があれば `-1` などの空いた名前。md・HTML は画像・添付・参照先ごと運び、元の資産はほかが使っていなければゴミ箱へ |
| `copy` | `path`・`to`（省くと同じ所に複製） | Duplicate / Cmd+C → Cmd+V（フォルダも中身ごと。md は資産ごと） |
| `delete` | `path`（フォルダは中身ごと） | Delete（OS のゴミ箱） |
| `import` | `path`・`parentFolder`（ツリーの仮想フォルダの id かタイトル・`"root"`）・`after`・`position: first \| last`（既定 = ルートの先頭） | フォルダビュー → ツリーのドラッグ（複製 — リンクしたフォルダの元は残る）。md は画像・📎・subpage ごと、フォルダは中身ごと、canvas は画像ごと、HTML は参照先ごと note の images/・files/ へ。秘密の置き場（鍵の名前・`.env`・`~/.ssh` など）のファイルは写さない — md・HTML・キャンバスが一緒に写すもの（画像・📎・参照先・ファイルのカード）・フォルダの中身も（書く共通の口が写す前に断る — `fractal_tree` の `import` と同じ。`INVALID`・`reason: "secret-path"`） |

- op の `expectedHash` = `path` のファイルの中身の `contentHash`（sha256 の先頭 16 桁 — 読んだ後に変わっていれば `CONFLICT`。フォルダには付けられない）
- 返り値: `results`（`created` / `moved` / `copied` = できた所の `path`・`absPath`、`import` は `itemIds`・outline.note の `contentHash`）・`changed` / `created` / `removed` / `trashed`・`html` / `htmlWarning`（運べなかった参照 — ユーザーに伝える）・`warnings`（後始末で残したもの）
- `dryRun: true` は写しの上（画像・添付は空のファイル・空のフォルダも）で同じ処理をした結果だけ。大きなフォルダ（5 万件を超える — `.git`・`node_modules`・隠しのフォルダ（「隠しファイルを表示」でないとき）は数えない）は書けない。フォルダの複製・取り込みの上限（2000 ファイル・深さ 20 — `node_modules` も数える）を超えれば dryRun でも本番でも `INVALID`（`reason: "too_many_files"` / `"too_deep"`）
- 上限: ops 100・名前 255 字・フォルダの複製 / 取り込みは画面と同じ件数・深さまで

例:

```json
{ "noteDir": "/Users/me/notes/work", "link": "docs", "expectedHash": "<outline.note の contentHash>",
  "ops": [ { "op": "create", "name": "2026" },
           { "op": "move", "path": "draft.md", "to": "2026" },
           { "op": "import", "path": "2026/draft.md", "parentFolder": "Inbox" } ] }
```

## エラーの code

`CONFLICT`（読んだ後に変わった — `expectedHash` が違う・この呼び出しが読んでから書くまでの間に画面・同期が書いた。読み直す）/ `NOT_FOUND`（無い一覧・ノート・項目）/ `OUTSIDE_NOTES`（書けない所 — `~/.fractal` の外の一覧・リンクしたフォルダの外・symlink）/ `READ_ONLY`（読み取り専用の一覧）/ `INVALID`（引数・壊れた一覧・使えない S3 のパス・隠しファイル・秘密の置き場）/ `TRASH_UNAVAILABLE`（ゴミ箱が使えない — 消さない）。どれも `error.opIndex` にどの op か。
