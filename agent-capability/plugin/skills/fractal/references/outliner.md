# Outliner のノードの細かい操作・.out の設定・マインドマップ（fractal_modify・fractal_outliner）

画面（Outliner・Mindmap）でできるこれらの操作は、plugin からも同じ中身で書ける。どれも画面と同じ正典の関数（`src/webview/outliner-model.js`・
`mindmap-model.js`・`src/shared` の host の関数）を通るので、画面で同じ操作をしたのと同じ `.out` になる（spec 20261216-0102-mcp-remaining-parity）。

- 書き方の決まりは `fractal_canvas` と同じ: 読んだときの `contentHash` を `expectedHash` に（違えば `CONFLICT` — `fractal_get` で読み直す）・
  `dryRun: true` で書かずに結果だけ（`contentHash` は返さない）・失敗したら何も書かない（写した page md・画像・添付・キャンバス、
  `dailynotes.out`・台帳も元に戻す）・綴りの違う欄は断る（`INVALID`）。
- ノードは id か本文で指す（既定は完全一致。2 つ以上なら `AMBIGUOUS` の candidates の id で）。id は `fractal_get` の `.out` のノード木。
- 開いている画面（VS Code の `.out` のエディタ・Notes・Mindmap）に書いても、画面の編集も AI の書き込みも消えない（3-way で混ぜる）。表示モードを
  変えると開いている画面もそのモードに切り替わる。
- 読むのは `fractal_get`（`.out`）: `viewMode`・`taskMode`・`taskScope`・`taskFilter`・`pinnedTags`・`searchFocusMode`・`mindmap`（マインドマップの
  設定 — `layout`・線の欄・`groups`・`relationships`）、各ノードの `subtext`・`collapsed`・`images`・`filePath`・`canvasId`・`mindmap`（色 `fill`・
  形 `shape`）。

## fractal_modify — ノードの細かい操作（1 回に 1 つ）

`{ note: <.out の絶対パス>, target: <ノード>, op, expectedHash, …欄 }`。op ごとの欄だけを渡す（ほかの op の欄は `INVALID`）。

| op | 欄 | 画面の操作 | 中身 |
|---|---|---|---|
| `set-subtext` | `text`（空 `""` で消す。10 万字まで） | サブテキストの欄 | `subtext` |
| `collapse` / `expand` | — | ▶ / ▼ | `collapsed`。子の無いノードは `INVALID`（画面にボタンが出ない） |
| `indent` | — | Tab | 前の兄弟の子の末尾へ・前の兄弟を開く。前の兄弟が無ければ `INVALID` |
| `outdent` | — | Shift+Tab | 親の直後へ・**後ろの兄弟を自分の子にする**（返り値 `adoptedChildren`）。ルートのノードは `INVALID` |
| `remove-image` | `index`（0 = 先頭 — `images` の順） | 画像を選んで Delete | `images` から外す |
| `move-image` | `index` → `to`（動かした後の位置） | 画像の D&D | `images` の並び |
| `remove-file` | — | 右クリックの Remove File | `filePath` を外す（文字は残る） |
| `duplicate` | — | 右クリックの Duplicate（Cmd+C → Cmd+V と同じ） | そのノードと子孫を直後に写す。page md は新しい pageId で中身ごと・画像と添付は新しい名前で・キャンバスは新しい id で写す。同じ `.out` の DB リンクの組も新しいノードへ。折りたたみ・checkbox・サブテキスト・マインドマップの色は写らない（画面と同じ）。返り値 `nodeId`（写しの根）・`nodeIds`・`idMap` |
| `split` | `offset`（`text` の何文字目 — 0〜長さ） | 文中の Enter | 前半を残し、後半で直後の兄弟を作る（開いている子は新しい兄弟へ）。`offset: 0` は前に空のノード。今のノードに checkbox があれば新しいノードは未完了の checkbox。**「- [ ] 」「- [x] 」で始まる行は分けずにタスクにする**（返り値 `kind: "task"`）。page md の H1・キャンバスの題は変えない（変えるなら `set-text`） |
| `merge` | — | 行頭の Backspace | 前のノード（表示の順で 1 つ前 — 折りたたんだ子は飛ばす）の文字の後ろへ自分の文字を足し、子を前のノードへ移して自分を消す（`kind: "merged"`）。文字が空なら消すだけ（`"removed"`）・子があれば子を自分の位置へ上げる（`"promoted"`）。先頭のノードと、自分がページ・画像・添付・キャンバスを持つノードは `INVALID`（消すなら `delete`） |
| `remove-canvas` | — | キャンバスを外す | ノードの `canvasId` を外す |
| `paste` | `text`（md / 文字 — 100 万字・2 万行まで）・`mdSource`（任意） | 貼り付け | 行ごとにノードにする: タブ・行頭の空白 2〜4 つ = 1 段、`- ` `* ` `+ ` `1.` を外す、空の行は飛ばす。入れる所は画面と同じ（`target` の直後の兄弟。`target` が文字の空で子の無いノードなら置き換える — そのノードがページ・画像・添付・キャンバスを持つときは `INVALID`）。`mdSource` 無し = ほかのアプリの文字（URL は `[URL](URL)`）。`mdSource` あり = その md の範囲を写して貼るのと同じ — 行全体が画像・`[📎 名前](files/..)`・`[[題]](x.md)`・`[[題]](x.canvas)` の行は画像 / 添付 / ページ / キャンバスのノードになり、参照先はこの `.out` の置き場へ写す（写すのは `mdSource` のフォルダ・その `images/` `files/` の中だけ。秘密の置き場のファイルは写さない） |

外す操作（`remove-image`・`remove-file`・`remove-canvas`）は、ほかの削除と同じく、外した実体のうち新しく孤児に
なったもの（ほかのノード・md から使われていないもの）だけを OS のゴミ箱へ移す（`trashed`。画面は Clean Unused Files に任せる — `.out` の中身は同じ）。
`merge` と、空のノードを置き換える `paste` は、そのノードがページ（page md）・画像・添付・キャンバスを持つときは `INVALID`（`owns` に種類。
外れた実体を黙って消さない — 画面は残して Clean Unused Files に任せる）。続けるなら先に外す（`unpage`・`remove-image`・`remove-file`・
`remove-canvas`）か文字を付ける（`set-text` — `paste` は直後へ）。ノードごと消すなら `delete`（`dryRun` で何がゴミ箱へ行くか見られる）。

## fractal_outliner — .out の設定とマインドマップ（ops を並べる）

`{ note: <.out の絶対パス>, expectedHash, ops: [...] }`。ops は順に全部当てるか何も書かない（`error.opIndex`）。`ref` を付けると後の op から
`"$名前"` でそのグループ・関係線を指せる。返り値 `results`（op ごと）・`refs`・`settings`（書いた後の設定）・`contentHash`。上限: ops 1000・op が指すノード（`nodes`）は合わせて 2 万・
文字の欄 1000 字・ピン留めのタグ 1000 個・グループ / 関係線 1 万。

| op | 欄 | 画面の操作 | 中身 |
|---|---|---|---|
| `view-mode` | `mode`: `outliner` / `database` / `mindmap` | 表示モードの切り替え | `viewMode`（`outliner` は書かない）。ファイルに書くだけで、表の列（`database` の先頭の Outline の列）は画面が開いたときに足す。開いている画面はそのモードに切り替わる |
| `task-mode` | `on`・`scope`: `top`（ルートのノードだけ）/ `all`（全部） | タスクモードのボタン → 範囲 | ON: 範囲のノードで checkbox の無いものに未完了の checkbox・完了を隠す（`taskFilter: "active"`）。`scope` を省くと前の範囲（画面のポップアップの既定）。もう ON のときに違う `scope` は `INVALID`（ON のまま範囲は変えない — 変えるなら先に on:false。画面も OFF にしてから ON）。OFF: 覚えている範囲の checkbox を完了の印ごと外す（`top` のときは手で付けた子の checkbox は残す）。範囲は次の ON の既定として残る |
| `hide-completed` | `on` | フィルタのボタン | `taskFilter`（`on: true` = `"active"` — 完了を隠す） |
| `archive-completed` | — | 完了を Daily Notes へ | 祖先がどれも完了でない完了のノードを子孫ごと `dailynotes.out`（無ければ作ってツリーの先頭へ）の今日の 年 → 月 → 日 のノードの子の末尾へ運び、根に `#TASK #DONE` を足す（もうあれば足さない）。page md・画像・添付は Daily Notes の置き場へ（同じ置き場ならそのまま）。完了が無ければ何もしない。`dailynotes.out` そのものからは運ばない（`INVALID`） |
| `search-focus` | `on` | 検索の Tree / Focus | `searchFocusMode`（`true` = 当たったノードと子だけ） |
| `pin-tag` | `tag` | タグの右クリック「Add to Pinned Tags」/ ダイアログの Add | `#` か `@` で始まるタグはその形のまま、ほかは前後の空白を取って `#` を付ける。もうあれば足さない |
| `edit-pinned-tag` | `tag` か `index`・`text` | ダイアログの欄 | `text` を `#` 付きの形にして書く（空 `""` は外す。同じタグがあっても書く — 画面と同じ） |
| `unpin-tag` | `tag` か `index` | ダイアログの × | 外す |
| `move-pinned-tag` | `tag` か `index`・`to`（動かした後の位置） | ダイアログの D&D | 並べ替え |
| `mindmap-layout` | `layout`: `radial` / `right` / `left` / `balanced` | ツールバーのレイアウト | `mindmap.layout` |
| `node-style` | `nodes`（[id か本文]）・`fill`・`shape` | 右クリックの色・Shape | `fill`: `#ffd1d1` `#ffe8c2` `#fff7b2` `#d7f5c2` `#c2e8ff` `#e0d1ff` `#ffd1f0`（画面の 7 色）/ `null`（消す）。`shape`: `rounded` / `rectangle` / `capsule` / `none`。ノードの `mindmap.fill` / `mindmap.shape`（色を消して全部空になれば欄ごと消す）。色は子にも継がれて見える |
| `add-group` | `nodes`・`label`・`ref` | 右クリックの Create Group（+ Rename Group…） | `mindmap.groups` に `{ id, nodeIds, label, color: null }` |
| `rename-group` | `id`（か `"$ref"`）・`label`（空 `""` で名前を消す — 枠は残る） | Rename Group… | `label` |
| `remove-group` | `id` | Delete Group | 枠を消す（ノードは消さない） |
| `add-relation` | `from`・`to`（ノード — 別のノード）・`ref` | 右クリックの「Link A → B」 | `mindmap.relationships` に `{ id, fromNodeId, toNodeId, label: "", color: null }` |
| `remove-relation` | `id` | （画面ではノードを消したときに消える） | 関係線を消す |

## 例

- 「この .out をタスクモードにして、完了は隠して、#TODO をピン留め」: `fractal_get {path}` → `fractal_outliner {note:path, expectedHash, ops:[{op:"task-mode", on:true, scope:"top"}, {op:"pin-tag", tag:"TODO"}]}`
- 「終わったタスクを Daily Notes に移して」: `fractal_outliner {note, expectedHash, ops:[{op:"archive-completed"}]}`（返り値の `dailyNotesPath`・`nodeIds`）
- 「マインドマップで見せて。案 A と案 B を『候補』で囲んで、案 A から結論へ線」: `fractal_outliner {note, expectedHash, ops:[{op:"view-mode", mode:"mindmap"}, {op:"mindmap-layout", layout:"balanced"}, {op:"add-group", ref:"g", nodes:["案 A","案 B"], label:"候補"}, {op:"add-relation", from:"案 A", to:"結論"}, {op:"node-style", nodes:["結論"], fill:"#d7f5c2", shape:"capsule"}]}`
- 「このノードを 2 つに分けて」: `fractal_modify {note, target, op:"split", offset:<分ける位置>, expectedHash}`（`text` の何文字目 — `fractal_get` の `text` で数える）
- 「この 2 行を 1 行に」: 後ろのノードに `fractal_modify {note, target:<後ろのノード>, op:"merge", expectedHash}`
- 「この箇条書きを『議題』の下に入れて」: `fractal_add {note, parent:"議題", text:""}` で空の子を足し、返り値の `nodeId` に `fractal_modify {note, target:<nodeId>, op:"paste", text:"- 予算\n  - 来期\n- 人員", expectedHash:<返り値の contentHash>}`（空のノードは置き換わる）
- 「この md の『手順』の節をアウトラインにして」: md の該当範囲を読んで `fractal_modify {note, target, op:"paste", text:<その範囲>, mdSource:<md の絶対パス>, expectedHash}`（画像・📎 の行は画像 / 添付のノードになる）
- 「このノードを複製して」: `fractal_modify {note, target, op:"duplicate", expectedHash}`（page md・画像・添付も別の実体になる）
