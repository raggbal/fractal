# Database・ガントチャート・DB リンクを書く（`fractal_database`）

Outliner（`.out`）の Database Mode の列・セル・選択肢、ガントチャート（日付・依存関係・親の状態・担当者・欄の設定）、DB リンク（双方向のつながり）を書く tool。画面（VS Code の `.out` のエディタ・Notes・デスクトップ版）と**同じ正典の関数**を通るので、画面で同じ操作をしたのと同じ中身になる（spec 20261215-2351-mcp-database-gantt / ADR-0022）。`.out` と `outline.relations` は直接書かない。

読むのは `fractal_get`（`.out` の `columns`・`gantt`・`viewMode`・`taskScope`・`taskFilter`・`pinnedTags`・`searchFocusMode`・`dbLinkColumns`、各ノードの `columnValues`・`gantt`・`dbLinks`）。

## 呼び方

```jsonc
fractal_database {
  "path": "<.out の絶対パス>",
  "expectedHash": "<fractal_get の contentHash>",
  "ops": [ { "op": "...", ... }, ... ],
  "dryRun": false,          // true = 書かずに結果だけ（contentHash は返さない）
  "match": "exact"          // ノードを本文で指すときの一致（exact | prefix | contains）
}
```

- **ops は順に全部当てるか、何も書かない**: 1 つでも失敗したら、この `.out`・相手の `.out`・`outline.relations` のどれも変えない（`error.opIndex` が失敗した op の番号）。一番上の欄も綴りの違うもの（`dryrun`・`expected_hash` など）は断る
- **指し方**: ノード（`node`・`from`・`to`）= ノードの id か本文（既定は完全一致。2 つ以上に当たれば `AMBIGUOUS` — candidates の id で）。`match` は DB リンクの相手のノード（`targets`）と相手の `.out`（`target` — ツリーの項目の題）にも効く。列（`column`・`before`・`after`）= 列の id・名前（完全一致）・`"$ref"`。選択肢（`option`）= id・名前（`#タグ` の形にそろえて大文字小文字を区別せずに比べる）・`"$ref"`。名前・id が `$` で始まる列・選択肢は `$$` で書く（`"$$price"` = 名前 `$price` の列 — `"$price"` は ref）
- **ref**: `add-column`・`link-column`・`add-option` に `ref: "名前"`（英数字・`_`・`-`）を付けると、後の op から `"$名前"` で指せる。返り値の `refs` に付いた id
- **返り値**: `contentHash`（次の `expectedHash`）・`refs`・`columns`（`added` / `changed` / `removed` / `reordered`）・`results`（op ごと — `changed`・`moved`（後ろへ押したノード）・`clamped`）・`changed` / `created`（書いた・作ったファイルと contentHash — 相手の `.out`・`outline.relations` も。初めて作った `outline.relations` は `created`）
- **上限**（超えたら `INVALID`・何も書かない）: ops 1000・列の名前 200 字・文字のセル 10 万字・選択肢の名前 200 字・列の幅 1 万 px・列 500 本・1 列の選択肢 1000（前からそれより多い `.out` は増やさなければ書ける）・つなぐノード 1 回 1 万・`days` ±36600
- **開いている画面**: 画面で入力中・保存待ちの `.out` に書いても、画面の編集も AI の書き込みも消えない（画面は外の変更を 3-way で混ぜる — 列は列の id ごと、選択肢は選択肢の id ごと、セルは列ごと、選択肢のセルと依存関係は集合として。`outline.relations` は書く直前に読み直して組の集まりとして混ぜる）。同じセルを両方が別の値にしたときだけ画面の値が残る

## Database の列・セル・選択肢

列の形（`.out` の `columns`）: `{ id, type, name, width, options?, hidden? }`。`type` は `outliner`（ノードの文字 — いつも先頭・消せない）・`text`・`multiselect`（選択肢 — 値は選択肢の id の並び）・`date`（`YYYY-MM-DD`）・`datetime`（`YYYY-MM-DDTHH:MM`）・`dblink`（DB リンク — 下の節）。セルの値はノードの `columnValues[列の id]`。

| op | 欄 | 画面の操作 |
|---|---|---|
| `add-column` | `type`（text / multiselect / date / datetime）・`name`・`before` / `after`（その列の左 / 右。省くと末尾）・`ref` | 「列を追加」・列のメニューの「左に / 右に挿入」（id は `col_…`・幅 200・選択肢の列は `options: []`） |
| `update-column` | `column`・`name`・`width`（最小 120）・`hidden`（DB リンク列だけ）・`before` / `after`（並べ替え） | 「Rename column」・列の境目のドラッグ・「表示しない / 表示する」・見出しの D&D（outline の列はいつも先頭） |
| `remove-column` | `column` | 「Remove column」（値も消える）。outline の列と、ガントの欄を出している間の開始日・終了日の列は消せない。DB リンク列は `remove-link-column` |
| `set-cell` | `node`・`column`・`value`・`create` | セルに打つ・選ぶ・貼る。日付は `YYYY-MM-DD`（Date & Time は `YYYY-MM-DDTHH:MM` — 時刻を省くと 00:00）。選択肢は名前か id の並び（1 つずつが選択肢の名前 — 一覧で選ぶのと同じ。文字 1 つ — `"未着手, 進行中"` — なら画面の貼り付けと同じく空白・`,`・`、` で区切る。無い名前は `create: true` のときだけ作る — 一覧の「+ Create」）。ガントの開始日・終了日の列に書くと後ろのタスクを押し、親なら独立になる（表に打つのと同じ）。空の `value` は `clear-cell` と同じ |
| `clear-cell` | `node`・`column` | セルの Delete。自動の親のガントの日付は子から決まるので何もしない・独立の親のガントの日付を消すと自動に戻る |
| `add-option` | `column`・`label`・`ref` | 一覧の「+ Create」。名前は `#タグ` の形（空白は `-`）。色は作った順に red → orange → yellow → green → blue → purple → pink → zinc。同じ名前があればそれ（`existed: true`） |
| `update-option` | `column`・`option`・`label`・`color` | 名前・色を変える（画面には口が無い — 形は作るときと同じ決まり。同じ名前が別にあれば断る） |
| `remove-option` | `column`・`option` | 一覧の 🗑（どのセルからも外れる） |

outline の列（ノードの文字）は `fractal_modify` の `set-text`、行（ノード）を足す・消す・動かすのは `fractal_add` / `fractal_modify`。

## ガントチャート

**ガントの列（開始日・終了日・担当者）がまだ無い `.out` に日付・依存関係・担当者を書くとき・欄を出すときは、先に `{op:"gantt",columnNames:{start:"開始日",end:"終了日",assignee:"担当者"}}`（ユーザーの言語の名前）を置く。** 画面は表示の言語の名前で列を足すが、MCP は言語が分からないので、渡さなければ英語（Start date / End date / Assignee）になる。

設定は `.out` の `gantt`（`fractal_get` は `{ show, scale, start, end, assignee }` — 欄が使っている今ある列の id。欄を出していて列をまだ割り当てていなければ、画面と同じ決め方 — 前に足した列・同じ名前（7 つの表示の言語の「開始日」「Start date」など）の列 — で使う列）。開始日・終了日・担当者はふつうの列（`col_gantt_start` / `col_gantt_end` / `col_gantt_assignee` — 欄を出したときに足す。同じ名前の列があればそれを使う）。依存関係は後ろのノードの `gantt.deps`、自動の親の印は `gantt.auto`。

| op | 欄 | 画面の操作 |
|---|---|---|
| `gantt` | `show`・`scale`（day / week / month）・`start` / `end`（Date / Date & Time の列）・`assignee`（選択肢の列か `null` = なし）・`columnNames: { start, end, assignee }` | 「ガントチャートを表示」（出すと列を足す）・目盛り・「使う列」（開始と終了に同じ列を選ぶと入れ替える）。新しく足す列の名前は既定は英語（Start date / End date / Assignee）— 画面は表示の言語なので、ユーザーの言語に合わせるなら `columnNames` を渡す |
| `set-dates` | `node`・`start` / `end`（省いた方は今のまま）か `days`（ずらす日数） | バーを引く・動かす・伸ばす。`start` / `end`: 葉はその日付、親は枠（独立になる — 端のドラッグと同じ。今のバーと同じなら変えない）。Date & Time の列は時刻も（`YYYY-MM-DDTHH:MM` — 省くと今の時刻のまま・無ければ 00:00。予定の計算は日の単位）。`days`: 葉は長さを保って、親は日付のある子孫と一緒に動かす（真ん中のドラッグと同じ — 前のタスクの終わりより前へは行かない: `clamped`）。どちらも後ろのタスクを重ならないように押す（前へは戻さない） |
| `clear-dates` | `node` | 「日付を消す」（葉 — 依存関係は残る）。独立の親は自動に戻る（子に合わせる）。自動の親は消す日付が無い（`INVALID`） |
| `parent-mode` | `node`・`mode` | `auto` = 子に合わせる・`independent` = この日付で独立させる（子に日付があるとき）・`widen` = 枠を子に合わせて広げる（⚠ — 前のタスクの終わりより前へは広げない）・`align-start` / `align-end` = 子の開始日 / 終了日を親に合わせる |
| `add-dep` | `from`・`to` | 依存関係をつなぐ（`from` が終わったら `to` を始める）。輪になる・親と子（祖先と子孫）は断る（`INVALID`・`reason: cycle / family`）。つないだ時点で重なっていたら後ろを押す |
| `remove-dep` | `from`・`to` | 依存関係を外す（使っていないもの — 赤い破線 — も） |
| `assign` | `node`・`assignees`（名前の並び — `[]` で外す。文字 1 つなら `set-cell` と同じく区切る）・`create` | 担当者の列のセル（選択肢）。担当者の列が「なし」なら断る |

- 親（子を持つノード）は自動（`parent: "auto"` — 子の最初〜最後。保存のたびに子から書き直す — 画面の保存も MCP も同じ）か独立（`"independent"` — 自分の日付 = 枠）。`fractal_get` の各ノードの `gantt` は `{ start, end, parent, deps, unusedDeps, auto }`（`unusedDeps` = 予定の計算に使っていない依存関係 — 親と子のあいだ `family`・輪の上 `cycle`。画面では赤い破線）
- ガントの列がまだ無い `.out` で日付・依存関係・担当者を書くと、欄を出したとき（画面でバーをつないだときも）と同じ列 — 開始日・終了日・担当者 — ができる（名前は上の `columnNames` — 無ければ英語。欄は出さない — 出すのは `gantt` の `show: true`）
- データベースモードかどうか（`viewMode`）は読むだけ（書くのは次の回）。`show: true` の欄はデータベースモードで開いたときに出る

## DB リンク（双方向のつながり）

DB リンク列は `{ id, type: "dblink", name, width, relation, side: "a" | "b", hidden? }` で、セルの値を持たない。つながったノードの組は note の直下の `outline.relations`（手で書かない — 書くのは Fractal の画面と `fractal_database` が通る正典の関数だけ）。つなげるのは同じ note の直下の `.out` どうし。

| op | 欄 | 画面の操作 |
|---|---|---|
| `link-column` | `name`・`target`（同じ note の `.out` — ツリーの項目の id / 題 / 絶対パス。自分自身もよい）・`before` / `after`・`ref` | 「列を追加」の DB リンク。相手の `.out` に逆向きの列（同じ名前・最初から表示）ができ、自分自身なら同じ `.out` に行きと帰りの 2 列 |
| `link` / `unlink` | `column`・`node`・`targets`（相手の `.out` のノードの id か本文の並び） | セルの一覧で相手を選ぶ / chip の ×（書くのは `outline.relations` だけ） |
| `set-cell` / `clear-cell` | `column` が DB リンク列なら `value` = 相手のノードの並び | 貼り付け（並びのとおりにする — 見つからない組は外さない）/ Delete（全部外す） |
| `remove-link-column` | `column` | 「Remove column」: つながりのある列・相手の `.out` が無い列はつながりごと（組の全部と相手の逆向きの列も）。つながりの切れた列・古い形の列はこの列だけ |

- 書けるのはつながりのある列だけ。古い形（1.4.3-rc.14〜17 の `{ …, target }`）の列は Fractal で `.out` を開くと新しい形へ移る — 移すまでは読むだけ（`INVALID`）。相手の `.out` が note に無い列・つながりの切れた列（写した・移した `.out`）も読むだけ
- `outline.relations` が壊れて読めない間は DB リンクを書かない（画面も「読めません」）
- ノードの id は組から指されるので、ノードを動かすときは `fractal_modify` の `move`（消して足し直さない — 見つからない組になる）。書いたあと `fractal_doctor` で見つからない組を確かめられる

## 例

- 「状態の列を足して、選択肢を 未着手・進行中・完了 に」:
  `{op:"add-column",ref:"st",type:"multiselect",name:"状態"}`, `{op:"add-option",column:"$st",label:"未着手"}`, `{op:"add-option",column:"$st",label:"進行中"}`, `{op:"add-option",column:"$st",label:"完了"}`, `{op:"set-cell",node:"設計",column:"$st",value:["進行中"]}`
- 「このタスクを 12/20〜12/27 に」「A が終わったら B」:
  `{op:"gantt",show:true,columnNames:{start:"開始日",end:"終了日",assignee:"担当者"}}`, `{op:"set-dates",node:"設計",start:"2026-12-20",end:"2026-12-27"}`, `{op:"add-dep",from:"設計",to:"実装"}`（実装が重なれば後ろへ押される — `results[].moved`）
- 「フェーズ 1 を子ごと 1 週間後ろへ」: `{op:"set-dates",node:"フェーズ 1",days:7}`
- 「顧客の .out の A 社と DB リンクでつないで」:
  `{op:"link-column",ref:"cu",name:"顧客",target:"顧客"}`, `{op:"link",column:"$cu",node:"案件 A",targets:["A 社"]}`

## エラーの code

`CONFLICT`（読んだ後に変わった — `fractal_get` で読み直す）/ `NOT_FOUND`（列・ノード・選択肢・相手が無い）/ `AMBIGUOUS`（本文・名前が 2 つ以上に当たる）/ `INVALID`（引数・画面でもできない操作 — 輪になる依存関係・消せない列・古い形の DB リンク列への書き込みなど）/ `OUTSIDE_NOTES` / `FAILED`（書けなかった。書いたものは記録から戻す — 書いた後にほかで変わったなどで戻せなかったファイルは `error.rollbackFailed` にパスとわけ）。
