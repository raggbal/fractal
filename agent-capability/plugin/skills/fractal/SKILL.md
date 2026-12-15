---
name: fractal
description: Fractal（VS Code 拡張のノートアプリ。Notes フォルダ・Outliner の .out・outline.note・page md・キャンバス .canvas・画像 / 添付）を読む・探す・書くときの手順と規約。ユーザーが Fractal / フラクタル / ノート / アウトライナー / .out / outline.note / note の md・ページ・キャンバス・添付に触れたら使う。構造を変える操作は fractal MCP の tool で行い、md の本文だけは直接編集してよい。
---

# Fractal を操作する

Fractal のデータはファイル（JSON の台帳 + md + 画像・添付）だが、ファイルをまたいだ決まりごとが多い（outline.note の登録・.out の親子と id・page md と node の 1:1・`images/` `files/` の置き場所・📎 の印・H1 とタイトルの同期・キャンバスの線の端・レイヤー・version）。**構造を変える操作は必ず fractal MCP の tool で行う（キャンバスの中身も — `fractal_canvas`）。** tool は拡張機能と同じコードを通るので、画面で操作したのと同じ結果になる。

データモデルの詳細は `fractal_structure` tool か [references/structure.md](references/structure.md)。最初に一度読む。Database・ガントチャート・DB リンクの書き方は [references/database.md](references/database.md)。

## 何で操作するか

| やりたいこと | 使うもの |
|---|---|
| Notes フォルダ・note を見つける | `fractal_list_folders` → `fractal_list_notes` |
| タイトルや名前から対象を特定する | `fractal_resolve`（完全一致が既定） |
| 中身を読む（.out のノード木・md の本文・H1・subpage・キャンバスの付箋や矢印・contentHash） | `fractal_get` |
| 探す（本文・タグ・チェック状態・キャンバスの文字・添付の中身） | `fractal_search` |
| 全体を 1 本の md で読む（要約・質問への回答用） | `fractal_summary` |
| ノードを足す・page を取り込む・新しい .out / md・subpage | `fractal_add` |
| ノードの本文・チェック・削除・移動・ページ化 / 解除・md との変換・別の .out / note への移動 | `fractal_modify` |
| ノードのサブテキスト・折りたたみ・インデント / アウトデント・画像を外す / 並べ替え・添付を外す・複製・分割 / 結合・キャンバスを外す・md を行ごとにノードへ | `fractal_modify` の op（[references/outliner.md](references/outliner.md)） |
| .out の表示モード・タスクモード・完了を隠す・完了を Daily Notes へ・ピン留めのタグ・検索のフォーカス・マインドマップ（レイアウト・色と形・グループ・関係線） | `fractal_outliner`（[references/outliner.md](references/outliner.md)） |
| 画像・ファイルを添付する（node / md。HTML は参照する画像・ファイルごと） | `fractal_attach` |
| ツリー（outline.note）の改名・削除・並べ替え・フォルダ・複製・別 note への移動（キャンバスも。画像ごと） | `fractal_tree` |
| ツリーの色・お気に入り・フォルダの開閉・ノートの名前・まとめて動かす・外のファイル / md / フォルダの取り込み・folderLink | `fractal_tree` の op（[references/tree.md](references/tree.md)） |
| ツリーの項目 ⇄ ノードの添付 ⇄ md のリンクの付け替え・md のリンクの複製・draw.io・キャンバスの名前・In-App リンク / 日のノート | `fractal_attach` の op / `fractal_add` の `daily`（[references/tree.md](references/tree.md)） |
| 使われていないファイルの掃除（Clean Unused Files） | `fractal_cleanup`（既定は一覧を見せるだけ — 消すのはユーザーに確かめてから渡した id だけ） |
| キャンバスの中身を書く（付箋・テキスト・図形・フレーム・リンクカード・画像 / ファイルのカード・線・重なり順・レイヤー・フレームの見た目・写す・揃える・等間隔）・新しいキャンバス（ツリー・ノード・md に） | `fractal_canvas` |
| キャンバスに図を描く・整える・確かめる・絵（PNG）で見る（構成図・流れ図・木・シーケンス図など — 並べ方・色・線は Fractal が決める。アイコン集のアイコンも） | `fractal_diagram`（手引き: [references/diagram.md](references/diagram.md)） |
| .out の Database の列・セル・選択肢・ガントチャート（日付・依存関係・親・担当者・欄）・DB リンク（列を作る・つなぐ・外す） | `fractal_database`（[references/database.md](references/database.md)） |
| Fractal の一覧（`.fractal`）にノートを足す・外す・並べ替え・一覧を作る・その Fractal の同期の設定・ノートの同期先（S3 のパス / Google Drive を外す） | `fractal_notes`（[references/notes.md](references/notes.md)） |
| リンクしたフォルダ（ツリーの folderLink の先）の中のフォルダ / md を作る・改名・移動・複製・削除・ツリーへの取り込み | `fractal_folder`（[references/notes.md](references/notes.md)） |
| キャンバスのアイコン集（AWS・Azure・Google Cloud など）を見る・足す・名前を変える・外す・並べ替える・各社から取り込む | `fractal_icon_libraries`（置き場 `~/.fractal/icon-libraries.json` — [references/structure.md](references/structure.md) §6b） |
| 整合性を確かめる（読むだけ） | `fractal_doctor` |
| **md の本文を書き換える** | **自分の Read / Edit で直接**（下の「md の本文」） |

## 基本の手順

1. **特定する**: `fractal_resolve {query, kind}` で対象（note / item / node / page / 見出し）を引く。`AMBIGUOUS` なら candidates をユーザーに見せて選んでもらう（推測で選ばない）。
2. **読む**: `fractal_get` で中身と `contentHash` を得る。
3. **書く**: 書き込み系 tool に `expectedHash: <contentHash>` を付ける。`CONFLICT` が返ったら誰か（ユーザーの画面など）が先に変えている — `fractal_get` で読み直してからやり直す。
4. **次へ**: 返り値の JSON（`nodeId` / `pageId` / `absPath` / `changed[].contentHash`）を次の操作に使う。id を自分で作らない。検索で取り直さない。
5. **削除・移動・ページ解除・ツリー操作**は、先に `dryRun: true` で何が変わるか（`changed` / `trashed`）を確かめ、必要ならユーザーに確認する。削除は OS のゴミ箱へ移る（戻せる）。

## md の本文

md の本文は普通の Markdown なので、自分の Read / Edit で直接書き換えてよい。VS Code で開いて入力中でも、Fractal は外部の変更を取り込んで合成する。ただし次は tool で行う:

- **H1 を変える**: md item なら `fractal_tree` の `rename`、page md なら `fractal_modify` の `set-text`（page ノード）。ツリーのタイトルや page ノードの本文と同期させるため。tree にも page にも属さない md（subpage など）の H1 は直接でよい。
- **画像・ファイル・subpage を足す**: `fractal_attach`（`targetMd`。`heading` / `mdPosition` で位置）/ subpage は `fractal_add` に `targetMd` を付ける。添付は `[📎 名前](files/..)`、画像は `images/` に置く決まりがあり、手で書くと画面の Cleanup に孤児と判定されて消える。
- **既存の画像・添付・subpage のリンクを消す・書き換える**: リンクだけ消すと実体が孤児になる。消すときは消したあと `fractal_doctor` で確かめ、孤児の扱いはユーザーと相談する。

## HTML を作って添付する

- **作り方**: HTML と、それが使う画像・CSS・ファイルを作業フォルダ（Notes フォルダの外）に置く。画像・ファイルは HTML と同じフォルダかその下に置き、HTML からは相対パスで参照する。画像を `data:` URL で埋め込んだ 1 ファイルの HTML でもよい。
- **入れ方**: `fractal_attach` の `files` に HTML を渡す（md なら `targetMd`、ノードなら `note`）。Fractal が参照先の画像を `images/`、ほかのファイル（CSS・PDF・フォント・別の HTML 等）を `files/` へコピーし、HTML の URL を書き換える。
- HTML のフォルダの外を指す参照（`../`・絶対パス・`file://`）は取り込まれない（URL はそのまま）。返り値の `html`（`copied` / `outside` / `missing` / `failed` / `truncated`）と `htmlWarning` を見て、取り込めなかったものがあればユーザーに伝える。
- note の中では HTML は `files/` に入り、画像は `../images/<名前>`、ほかの添付は `<名前>` で参照する。note の `files/` に HTML を自分で書かない（`images/` に無い画像を指すとリンクが切れる）。
- 画面の Cleanup は、使われている HTML が参照する画像・ファイルも使用中に数える。linkedfd（ツリーにリンクした実フォルダ）では `images/` `files/` は HTML の隣に置かれる。

## してはいけないこと

- `.out` と `outline.note` を直接書く（JSON の台帳。id・親子・登録・page の持ち主関係が壊れる）。`outline.relations`（DB リンクの組）も直接書かない — `fractal_database`
- `.canvas`（キャンバス）を直接書く（id・線の端・レイヤー・version・持ち物の印の決まりが壊れる）。中身は `fractal_canvas` で書く（画面と同じ関数を通る）
- id（node / page / item）を自分で作る
- 本文やタイトルの部分一致で勝手に対象を決める（`match: prefix | contains` を使うのは、ユーザーが曖昧な言い方を許したときだけ）
- `images/` `files/` にファイルを直接置く・消す（HTML も。`fractal_attach` で添付する）
- Notes フォルダの外に書く（tool は拒否する — 例外はリンクしたフォルダの中（`fractal_folder`）と `~/.fractal` の一覧（`fractal_notes`）だけ）
- `.fractal` の一覧・outline.note の同期先（`s3BucketPath` / `googleDriveFolder`）を直接書く（`fractal_notes` で。新しい同期先は、この PC で一度手で同期するまで自動では同期しない）

## よくある依頼の流れ

- 「〇〇の md の『結論』の下に追記」: `fractal_resolve {query:"〇〇", kind:"item"}` → `fractal_get {path}` → Edit で「## 結論」の下に追記
- 「このノードをページにして画像を添付」: `fractal_resolve {query, kind:"node"}`（`outPath` と `nodeId` が返る）→ `fractal_get {path:outPath}` → `fractal_modify {note:outPath, target:nodeId, op:"make-page", expectedHash}` → 返り値の `pageMdPath` に `fractal_attach {targetMd:pageMdPath, images:[...]}`
- 「レポートを HTML にしてこの md に添付」: 作業フォルダに `report.html` と画像（同じフォルダかその下）を書く → `fractal_resolve {query, kind:"item"}` → `fractal_get {path}` → `fractal_attach {targetMd:absPath, files:["<作業フォルダ>/report.html"], expectedHash}` → `htmlWarning` があればユーザーに伝える
- 「議事録を別の note に移動」: `fractal_resolve` で item（`itemId` と `noteDir`）と移動先の note を特定 → `fractal_tree {noteDir, item:itemId, op:"move-to-note", toNoteDir, dryRun:true}` → 確認 → `dryRun` を外して実行
- 「使っていないファイルを消して」: `fractal_cleanup {notes:[noteDir]}` で一覧 → ユーザーに見せて確かめる → `fractal_cleanup {notes:[noteDir], trash:[選んだ id]}`（OS のゴミ箱へ。md・ツリーに無いキャンバスは既定で選ばない）
- 「タスクを全部チェック済みに」: `fractal_search {checked:"false"}` → 各ノードに `fractal_modify {note:<.out の path>, target:<nodeId>, op:"check", expectedHash}`（同じ .out への連続書き込みは、前の返り値の `changed[].contentHash` を次の expectedHash に）
- 「ノートの整合性を見て」: `fractal_doctor` → findings をユーザーに説明（直すのは相談してから）
- 「タスクモードにして終わったものは Daily Notes へ」「マインドマップで案 A・案 B を囲んで」「このノードを複製・2 つに分けて」「この箇条書きをノードに」: `fractal_get {path:<.out>}` → `fractal_outliner {note, expectedHash, ops:[…]}` / `fractal_modify {note, target, op, expectedHash}`（op と例は references/outliner.md）
- 「キャンバスに付箋を 3 つ並べて線でつないで」: `fractal_resolve {query, kind:"item"}`（キャンバス）→ `fractal_get {path}`（今の items の位置・`contentHash`）→ `fractal_canvas {path, expectedHash, ops:[{op:"add",ref:"a",type:"sticky",x:0,y:0,text:"A"},{op:"add",ref:"b",type:"sticky",x:240,y:0,text:"B"},{op:"add",ref:"c",type:"sticky",x:480,y:0,text:"C"},{op:"connect",from:"$a",to:"$b"},{op:"connect",from:"$b",to:"$c"}]}`（座標は world px・左上。空いている所に置く）
- 「この付箋たちをフレームで囲んで」: `fractal_get` で囲む items の `x` / `y` / `w` / `h` と `layer` を見て、外側に少し余白を足した箱を `fractal_canvas {path, expectedHash, ops:[{op:"add",type:"frame",x,y,w,h,text:"名前",layer:"<囲む items のレイヤーの id — items に layer が無ければ "" = 一番奥>"}]}`（フレームは置いたレイヤーの一番奥に置かれ、中に収まった item はフレームと一緒に動く。囲む items と同じレイヤーに置く — `layer` を省くと今のレイヤー（いちばん手前）に置かれ、ほかのレイヤーの items をフレームの中の色で隠す。レイヤーが 1 枚なら `layer` は要らない）
- 「この md に図を描いて」: `fractal_canvas {create:"md", md, title, heading?, expectedHash: <md の contentHash>, ops:[…]}`（md に `[[題]](x.canvas)` が入り、そのキャンバスに ops を書く）
- 「レイヤーを足して」: `{op:"add-layer", name:"<ユーザーの言語の名前 — 例 レイヤー 4>"}`。`name` を省くと英語の `Layer n` になる（画面は表示の言語で名前を付けるが、MCP には言語が分からない）。レイヤーの無いキャンバスでは一番奥のレイヤーも `Layer 1` になるので、合わせるなら続けて `update-layer` で `name` を渡す
- 「このアイコンをフレームにして」: `{op:"icon-to-frame", ids:[…], color:"<アイコンの主な色 — 例 #ED7100>"}`。画面はアイコンの画像のいちばん多い色を使うが、MCP は画像を描けないので色を求めない — 同じ色にするなら `color` を渡す（渡さなければ既定の色）
- 「この付箋たちを上で揃えて」「横に等間隔に並べて」: `fractal_get` で揃える items の id を見て `fractal_canvas {path, expectedHash, ops:[{op:"align", ids:[…], edge:"top"}]}`（`edge`: `left` / `hcenter` / `right` / `top` / `vcenter` / `bottom` — 2 つから）・`{op:"distribute", ids:[…], axis:"horizontal"}`（`horizontal` / `vertical` — 3 つから。両端の 2 つは動かさず、間の隙間を同じに）。画面で複数を選んで浮くパネルのボタンを押すのと同じ（基準は ids 全体の範囲・フレームは中身ごと動き、フレームとその中身を一緒に渡したらフレームごと 1 つ・付いた線は付いていく）。座標を自分で計算して `move` するより、こちらを使う
- 「状態の列を足して選択肢を 未着手・進行中・完了 に」「このタスクを 12/20〜12/27 に」「A が終わったら B」「顧客の .out の A 社と DB リンクでつないで」: `fractal_get {path:<.out>}`（`columns`・各ノードの `columnValues` / `gantt` / `dbLinks`・`contentHash`）→ `fractal_database {path, expectedHash, ops:[…]}`（op と例は references/database.md。ガントの列がまだ無い .out に日付・依存・担当を書くときは先に `{op:"gantt",columnNames:{start:"開始日",end:"終了日",assignee:"担当者"}}` — 渡さないと列の名前が英語になる）
- 画像を `place` で置くとき、`w` / `h` を省くと画面と同じく元の大きさから決まる（長い辺が 480 より大きければ 480 に・64 より小さければ 64 に）

## エラーの code

| code | 意味 | 次にすること |
|---|---|---|
| `CONFLICT` | 読んだ後に誰かが変えた | `fractal_get` で読み直してやり直す |
| `AMBIGUOUS` | 2 件以上に一致 | candidates から選ぶ / ユーザーに聞く |
| `NOT_FOUND` | 一致なし | message を見る・名前を確かめる（`match` は勝手に緩めない） |
| `OUTSIDE_NOTES` | Notes フォルダの外 | 対象を見直す |
| `INVALID` | 引数・操作が不正（例: page ノードへの添付の append） | message に従って直す |
| `TRASH_UNAVAILABLE` | ゴミ箱が使えず削除できない | ユーザーに伝える |
| `READ_ONLY` | この版より新しい version のキャンバス（Fractal も読み取り専用） | 新しい版の Fractal で操作してもらう |
