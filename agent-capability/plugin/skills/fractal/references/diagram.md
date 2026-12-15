# 図を描く（fractal_diagram）

キャンバスに図（構成図・流れ図・木・マインドマップ・シーケンス図・時間の流れ・カードの並び・クラス図 / ER 図）を描くときは `fractal_diagram` を使う。**座標を自分で計算しない**（`fractal_canvas` の add で位置を決めて並べない・drawio や HTML の図を貼らない）。何がどうつながるかを渡すと、Fractal が並べ（ELK — 段の並べ方・直角の線・入れ子のグループ）、見た目の型で大きさ・色・線を決め、フレーム 1 つにまとめて空いた所に置く。出来たものは画面で作ったのと同じ付箋・図形・線・フレームなので、あとから画面でも `fractal_canvas` でも直せる。

## 手順（diagram → check → preview → 直す）

1. **何を描くか決める**: 図の種類（`kind`）・ノード（`nodes`）・線（`edges`）・グループ（`groups`）。ノードの文字は短く（名詞か「動詞＋目的語」— 1 行 15 字くらいまで。長い説明はノードの外に書く）。
2. **置き場所**: 今あるキャンバスなら `fractal_get` で読んだ `contentHash` を `expectedHash` に付けて `path`。新しく作るなら `create: "tree" | "node" | "md"`（`fractal_canvas` と同じ）。
3. **描く**: `fractal_diagram {op:"diagram", path, expectedHash, kind, name, nodes, edges, groups, style?, direction?}`。返り値の `ids`（node.id → item の id）・`diagram.frame`（図のフレーム）・`check`・`contentHash` を次に使う。
4. **check を見る**: 返り値の `check.issues` が 0 件なら次へ。問題があれば下の「check の問題と直し方」。
5. **絵で見る**: `fractal_diagram {op:"preview", path, frame}`（AI 用の絵 — 読むだけ。キャンバスは変えない）。
   - 範囲: `frame` に diagram の返り値の `diagram.frame`（そのフレームと上の名前だけ）。`rect: {x, y, w, h}`（world px — `frame` より先）で好きな範囲。両方省くとキャンバス全体。
   - `maxSide`: PNG の長い辺（64〜2048px — 既定 2048）。大きい図は縮めて描く（拡大はしない）。
   - 返り値: PNG の絵（image）と文字 — `width`・`height`（絵の画素）・`scale`（1 world px の画素の数。1 = 縮めていない）・`rect`（描いた範囲）・`items`・`edges`・`warnings`・`contentHash`。
   - 絵で、色の釣り合い・余白・文字の読みやすさ・線の分かりやすさ・重なりを見る。`warnings` に `scaled-down`（縮めすぎて文字が読めない）が出たら `frame` か `rect` で絞ってもう一度。`image-unreadable`・`image-unsupported` は画像を枠だけで描いた（画像の場所・形を確かめる）、`font-missing`・`cjk-font-missing` はその機械に字の書体が無い（字の形が画面と少し違う）。
6. **直す**: つなぎ方・グループ分けを変えるなら、引数を直して `diagram` で描き直す（前の図のフレームは `fractal_canvas` の remove で中身ごと消す — ids とフレームの id を渡す）。並びだけを整えるなら `tidy`。1 つの文字・色を変えるなら `fractal_canvas` の update。直したらもう一度 `check` と `preview`。

## 見た目の決まり（型）

- `style`: `standard`（標準 — 青・青緑・橙。直角・実線のフレーム）/ `soft`（やわらか — 空色・菫色・ばら色。角の丸い箱・破線のフレーム）/ `mono`（モノクロ — 灰色だけ）。1 つの図・1 つのキャンバスでは型をそろえる。
- 色は役割で選ぶ（`role`）: `primary`（主 — ふつうのノード）・`secondary`（補助 — データ・終わり・二番目のもの）・`attention`（注意 — 判断・危ない所・強調したい 1〜2 個）・`neutral`（中立 — 外のもの・人）・`group`。色の名前を直接（`color`）渡すのは役割で足りないときだけ。注意の色を多く使わない。
- 8px の格子に乗る。ノードは文字に合わせた大きさ（幅 128〜256 — それより長い文字は折り返して高さを足す）。同じ形のノードは大きさをそろえる。
- 文字の大きさは item の種類で決まる 3 段（題 = フレームの名前・本文 14px・線のラベル 12px）。字の大きさは変えられない — 大きく見せたいなら文字を短くする。
- 線は直角（並べた線の通り道を曲がり点で持つ）。線のラベルは短く（「はい」「いいえ」「HTTPS」「1 : N」）。
- グループ（`groups`）はフレームの入れ子（`parent` で 3 段くらいまで）。深さごとに色が変わる。グループの名前は枠の上に出る。

## 図の種類ごとの作り方

### 流れ図（kind: "flow" — 既定の向き down）
- `node.type`: `start` / `end`（角の丸い端）・`process`（既定）・`decision`（ひし形 — 出る線は 1 本目が下・2 本目が右・3 本目が左）・`data`・`document`・`database`・`note`。
- 戻る線（輪）もそのまま渡す（並べる部品が戻りとして扱う）。判断の線には `label`（はい / いいえ）。
```json
{"op":"diagram","kind":"flow","name":"注文の流れ","nodes":[
 {"id":"s","label":"注文を受ける","type":"start"},{"id":"q","label":"在庫はある？","type":"decision"},
 {"id":"r","label":"在庫を引き当てる"},{"id":"n","label":"入荷待ちを知らせる"},{"id":"e","label":"完了","type":"end"}],
 "edges":[{"from":"s","to":"q"},{"from":"q","to":"r","label":"はい"},{"from":"q","to":"n","label":"いいえ"},
 {"from":"r","to":"e"},{"from":"n","to":"e"}]}
```

### 構成図（kind: "architecture" — 既定の向き right）
- `node.type`: `service`（既定）・`database`（円柱）・`storage`・`queue`・`user`（人の形）・`external`（雲）・`note`。`group` に入れる（クラウド → VPC → サブネットのように `groups` の `parent` で入れ子）。
- 線は左から右へ流れる向きで渡す（利用者 → 入口 → アプリ → データ）。非同期は `type: "async"`（破線）。
- **アイコンで描く**: 登録したアイコン集（AWS・Azure・Google Cloud など — 設定 `fractal.canvas.iconLibraries`）があれば、ノードに `icon` を付けるとそのアイコン（下に名前）で描く。
  1. `fractal_diagram {op:"icons", query:"s3"}` で探す（名前・分類・集の名前・頭文字・略称 — 画面のアイコンの一覧と同じ探し方。`sqs`・`ec2`・`iam` も当たる）。`configured: false` なら `reason` をユーザーに伝える（設定にアイコン集のフォルダを足してもらう）。
  2. ノードに `icon: "s3"`（探す語 — 1 つに決まればそれ）か、`icons` が返した `{"library": …, "path": …}`（一意の指定）を付ける。`label` を省くとアイコンの名前。
  3. 1 つに決まらないと何も書かずに `AMBIGUOUS`（候補 2 つ以上）/ `NOT_FOUND` が返る — `error.nodes[].candidates` から選んだ `{library, path}` を渡し直す。
  同じアイコンは note の中の 1 つの写しを使い回す。アイコンのノードも線・グループ・check・tidy でほかのノードと同じに扱う。1 つだけ置くなら `op:"place-icon"`（`icon` と `library`・`x`・`y`）。
```json
{"op":"diagram","kind":"architecture","name":"Web アプリの構成","groups":[
 {"id":"aws","label":"AWS Cloud"},{"id":"vpc","label":"VPC","parent":"aws"},{"id":"pri","label":"Private subnet","parent":"vpc"}],
 "nodes":[{"id":"u","label":"利用者","type":"user"},{"id":"cf","icon":"cloudfront","group":"aws"},
 {"id":"alb","icon":"elastic load balancing","label":"ALB","group":"vpc"},{"id":"app","icon":"fargate","label":"App","group":"pri"},
 {"id":"db","icon":"aurora","label":"Aurora","group":"pri"}],
 "edges":[{"from":"u","to":"cf","label":"HTTPS"},{"from":"cf","to":"alb"},{"from":"alb","to":"app"},{"from":"app","to":"db","label":"SQL"}]}
```

### 木・マインドマップ（kind: "tree" — 既定 down / "mindmap" — 既定 both = 根を真ん中に左右へ）
- 親子は `node.parent`（か親 → 子の `edges`）。根は 1 つ。マインドマップは枝ごとに色が変わる。兄弟は 7 個くらいまで（多ければ中間のノードでまとめる）。
```json
{"op":"diagram","kind":"mindmap","name":"新サービス","nodes":[{"id":"r","label":"新サービス"},
 {"id":"u","label":"ユーザー","parent":"r"},{"id":"u1","label":"経理担当","parent":"u"},{"id":"v","label":"価値","parent":"r"}]}
```

### シーケンス図（kind: "sequence"）
- `nodes` = 参加者（左から順 — `type: "participant" | "actor"`）。`edges` = メッセージ（上から時間の順）: `type` は `call`（既定 — 実線）・`return`（戻り — 破線。呼んだ `call` と組になると、呼ばれた側に実行中の箱が出る）・`async`・`self`（自分へ — 小さな輪）。
```json
{"op":"diagram","kind":"sequence","name":"ログイン","nodes":[{"id":"b","label":"Browser","type":"actor"},{"id":"api","label":"API"},{"id":"db","label":"DB"}],
 "edges":[{"from":"b","to":"api","label":"POST /login"},{"from":"api","to":"db","label":"ユーザーを引く"},
 {"from":"db","to":"api","label":"user","type":"return"},{"from":"api","to":"b","label":"200","type":"return"}]}
```

### 時間の流れ（kind: "timeline" — 既定 right / down）
- `nodes` の並びの順に軸の上へ（カードは軸の両側へ交互に）。`date` は軸からカードへの線のラベル。節目は `type: "milestone"`（注意の色）。
```json
{"op":"diagram","kind":"timeline","name":"ロードマップ","nodes":[{"id":"a","label":"企画","date":"2026-01"},
 {"id":"b","label":"β 版","date":"2026-06","type":"milestone"},{"id":"c","label":"1.0","date":"2026-12"}]}
```

### カードの並び（kind: "cards"）
- 同じ大きさのカードを並べる。`groups` があれば列（ボードの列 — To do / 進行中 / 完了）。付箋にするなら `type: "note"`。
```json
{"op":"diagram","kind":"cards","name":"ボード","groups":[{"id":"todo","label":"To do"},{"id":"done","label":"完了"}],
 "nodes":[{"id":"t1","label":"ログイン画面","group":"todo"},{"id":"t2","label":"検索の高速化","group":"done"}]}
```

### クラス図・ER 図（kind: "class" — 既定 down / "er" — 既定 right）
- クラス: `attributes`・`operations` は行の並び（`"+ id: UUID"`）。`type`: `class`・`interface`・`abstract`・`enum`（名前の上に «…»）。線の `type`: `inherit`（汎化 — 子 → 親。親が上に並ぶ）・`implement`（実現 — 破線）・`compose`（コンポジション — 全体 → 部分）・`aggregate`・`depend`（依存 — 破線の矢印）・`association`（既定 — 矢じりなし）。
- ER: `type: "entity"`・`attributes` に列（`"PK id"`・`"FK user_id"`）。線の `type`: `one-to-one`・`one-to-many`・`many-to-many`（多重度をラベルに — `label` で上書きできる）。
```json
{"op":"diagram","kind":"class","name":"注文のモデル","nodes":[{"id":"e","label":"Entity","type":"abstract","attributes":["+ id: UUID"]},
 {"id":"o","label":"Order","attributes":["- total: Money"],"operations":["+ cancel(): void"]},{"id":"i","label":"OrderItem"}],
 "edges":[{"from":"o","to":"e","type":"inherit"},{"from":"o","to":"i","type":"compose","label":"1..*"}]}
```

## 整える（tidy）

- `fractal_diagram {op:"tidy", path, expectedHash, frame}`（図のフレームの中を全部）か `ids`（item の id — フレームは中身ごと）。今の文字・形・色・線のまま、並べ直し・大きさを文字に合わせ直し・格子に乗せ・線を直角の通り道にする（手で動かした位置は上書き）。
- `kind` は `auto`（既定 — 形から決める）か `flow`・`architecture`・`tree`・`mindmap`・`class`・`er`・`cards`。`direction` を省くと今の線の向き。線でつながっていない item も並ぶ（カードの並び・別のかたまり）。シーケンス図・時間の流れは `diagram` で作り直す。

## check の問題と直し方

| kind | 意味 | 直し方 |
|---|---|---|
| `overlap` | item どうし・線のラベル・フレームの名前が重なる | `tidy`。手で置いたものは `fractal_canvas` の move |
| `overflow` | 文字が箱に入らない・フレームの名前が枠より長い・item がフレームの枠をまたぐ | 文字を短く・`tidy`（大きさを合わせ直す）・グループに入れ直す |
| `edge-crossing` | 線が交わる | `tidy`・つなぎ方を変える・図を分ける（交わりが避けられない図もある — warning） |
| `edge-through-item` | 線が関係の無い item・フレームの名前を横切る | `tidy`。並びを `direction` で変える |
| `off-grid` | 8px の格子に乗っていない | `tidy` |
| `text-too-small` | 箱に比べて文字がとても小さい（大きすぎる箱） | `tidy`（文字に合わせる） |

`check.preview`（全体を絵にしたときの倍率 `scale` と字の大きさ `textPx`）に `hint` が出たら、全体の絵では文字が読めない — preview は `frame` か `rect` で見る。

## 悪い例

- ✗ `fractal_canvas` の add で座標を自分で決めて 10 個以上の箱を並べる（ずれ・重なり・線の交差が出る）→ ○ `fractal_diagram` の diagram。
- ✗ ノードに文を書く（「ユーザーがログインボタンを押すとサーバーに認証を問い合わせる」）→ ○ 「ログイン」「認証を問い合わせる」と分ける。
- ✗ 1 枚に 100 個以上のノード（読めない — 絵でも文字が潰れる）→ ○ 全体図と、グループごとの詳しい図に分ける。
- ✗ 全部のノードに別々の色（`color`）→ ○ 役割（`role`）で 2〜3 色。注意の色は強調したい 1〜2 個だけ。
- ✗ シーケンス図を流れ図（flow）で描く・構成図を木（tree）で描く → ○ 種類に合う `kind`。
- ✗ check の問題を残したまま終える・絵を見ずに終える → ○ 問題 0 件と絵で確かめてから終える。
- ✗ 描き直すときに前の図を残す（同じ図が 2 つ）→ ○ 前の図のフレームと中身を消す（`fractal_canvas` の remove）か `tidy`。
- ✗ アイコンの `icon` に長い文や存在しない名前を入れる → ○ `icons` で探してから、当たった語か `{library, path}`。

## 上限

ノード 500・線 1000・グループ 200（1 回の diagram）。200 ノードの図は 2 秒以内に並ぶ。それより大きい図は分ける。
