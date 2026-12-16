# 図を描く（fractal_diagram）

キャンバスに図（構成図・流れ図・木・マインドマップ・シーケンス図・時間の流れ・カードの並び・クラス図 / ER 図）を描くときは `fractal_diagram` を使う。**座標を自分で計算しない**（`fractal_canvas` の add で位置を決めて並べない・drawio や HTML の図を貼らない）。何がどうつながるかを渡すと、Fractal が並べ（ELK — 段の並べ方・直角の線・入れ子のグループ）、見た目の型で大きさ・色・線を決め、フレーム 1 つにまとめて空いた所に置く。出来たものは画面で作ったのと同じ付箋・図形・線・フレームなので、あとから画面でも `fractal_canvas` でも直せる。

## 手順（diagram → check → preview → 直す）

1. **何を描くか決める**: 図の種類（`kind`）・ノード（`nodes`）・線（`edges`）・グループ（`groups`）。ノードの文字は短く（名詞か「動詞＋目的語」— 1 行 15 字くらいまで。長い説明はノードの外に書く）。ノード・グループの `id` は英数字と `_ . : -`（頭の `__` は Fractal が使うので使えない）。
   - op ごとに使う引数だけを渡す（ほかの op の引数 — tidy の `x`・`style`、preview の `dryRun`、diagram の `frame` など — を渡すと何もせずに `INVALID` と、その op の引数の一覧が返る）。
2. **置き場所**: 今あるキャンバスなら `fractal_get` で読んだ `contentHash` を `expectedHash` に付けて `path`。新しく作るなら `create: "tree" | "node" | "md"`（`fractal_canvas` と同じ）。
3. **描く**: `fractal_diagram {op:"diagram", path, expectedHash, kind, name, nodes, edges, groups, style?, direction?}`。返り値の `ids`（node.id → item の id）・`groups`（グループの id → フレームの id）・`groupIcons`（アイコンフレームにしたグループ — 下の「アイコンフレーム」）・`edgeIds`・`diagram.frame`（図のフレーム）・`diagram.direction`（並べた向き）・`check`・`contentHash` を次に使う（増えた item・線は数だけ — `items.added`。軸の点・実行中の箱など ids に無いものは `items.extra`）。
   - 並べるのは Fractal の中（読んでから書くまでの間に画面で保存・同期された中身は上書きせず `CONFLICT` — 読み直してやり直す）。線の多い図・大きな図で並べるのに 20 秒を超えると止めて `INVALID`（`reason: "layout-timeout"` — 図を分ける）。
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
- 線は直角（並べた線の通り道を曲がり点で持つ）。同じ辺に入る線は辺に沿って分かれる（ひし形・雲・人の形は頂点・真ん中の 1 か所）。線のラベルは短く（「はい」「いいえ」「HTTPS」「1 : N」 — ラベルは線の長さの真ん中に出る）。
- グループ（`groups`）はフレームの入れ子（`parent` で 3 段くらいまで）。深さごとに色が変わる。グループの名前は枠の上に出る（改行は空白にして 1 行）。
- **アイコンフレーム**（グループの角のアイコン）: グループのフレームの左上の角の中に小さなアイコン（32 × 32）を置き、直角・実線・アイコンのいちばん多い色で塗る（画面のアイコンの右クリック「フレームにする」と同じ形）。中身はアイコンの下から並ぶ（アイコンに重ならない — `tidy` でも）。
  - ノードのどれかが `icon`（アイコン集のアイコン）を使う図では、`icon` を渡さなくても、グループの名前に合うアイコンが置き場のどの集（AWS・Azure・Google Cloud・自分で足した集）にでもあれば自動で付く（図の種類は問わない。ノードに `icon` の無い図 — 図形だけ — には付けない）。例: `AWS Cloud`・`VPC`・`Private subnet`・`Public subnet`・`Region`・`AWS Account`・`Auto Scaling group`・`オンプレミス`・`データセンター`（AWS のグループのアイコン）、`Resource group`・`Subscription`・`Management group`・`Virtual network`・`Subnet`・`Network security group`（Azure）。
  - 名前の比べ方: 名前の（…）の中は見ない（`VPC（IGW・NAT なし）` = VPC）。頭の会社の名前（Amazon・AWS・Azure・Microsoft・Google Cloud・Google）は無くても同じ（`Azure Virtual Network` = `Virtual Networks`）。英語の単数と複数は同じ（`Resource group` = `Resource Groups`）。名前の後ろの略語も別名（`Virtual private cloud VPC` = `VPC`）。日本語の別名（`リソースグループ`・`サブスクリプション`・`管理グループ`・`仮想ネットワーク`・`サブネット`・`プライベートサブネット`・`パブリックサブネット`・`リージョン`・`ネットワークセキュリティグループ`・`オンプレミス`・`データセンター`・`クラウド`・`アカウント`）。後ろの短い印（`Private subnet A`・`Subnet 1a`）・アドレスの範囲（`VPC 10.0.0.0/16`）・前の語（`本番 VPC`・`東京リージョン`）は付いてよい。後ろにほかの語が続く名前（`VPC エンドポイント` — その名前のアイコンがあればそれ）・`… Dark` のアイコン・ほかの会社の名前のアイコン（`Azure Cloud`・`Google Cloud` に AWS の AWS Cloud）は付けない。
  - いくつかのアイコンが当たるときは (1) ノードのアイコンにいちばん多く使った集 (2) グループのアイコンの分類（AWS の Architecture Group Icons）(3) 名前がぴったり同じもの（別名より先）(4) 置き場の並びで先の集、の順で 1 つ（AWS の図の `Private subnet` は AWS の Private subnet・Azure の図なら Azure の Subnet）。決められなければ付けない（断らない — 今までのフレーム）。
  - 自分で選ぶなら `group.icon` に探す語（`"private subnet"`）か `icons` が返した `{"library": …, "path": …}`（`node.icon` と同じ決め方 — 1 つに決まらなければ何も書かずに `AMBIGUOUS` / `NOT_FOUND` と `error.groups[].candidates`）。ほかの図の種類（flow・cards など）でも渡せば付く（自動は architecture だけ）。
  - 付けないなら `group.icon: false`（名前が当たっても今までのフレーム）。
  - 色は `color` / `role` を渡せばそれ、無ければアイコンのいちばん多い色（画面の「フレームにする」と同じ数え方 — 白・灰色に近い色は除く: `AWS Cloud`・`Corporate data center` のアイコンは灰色に近いので型のグループの色のまま）。`style: "mono"` は灰色のまま（角のアイコンだけ色つき）。
  - 返り値の `groupIcons`（グループの id → `name`・`library`・`path`・`auto`（名前から自動で付いた）・`iconColor`（アイコンの色 — `null` = 型のグループの色））で、どのグループにどのアイコンが付いたかが分かる。違うアイコンが付いたら `group.icon` で選び直すか `false`。
- 線の `from`・`to` にはグループの `id` も書ける（グループのフレームの辺に付く — 横向きは辺の真ん中あたり、縦向きはフレームの名前を避けた所。中のノードどうしの線とは離して引く）。グループ → 自分の中のノードの線は流れの入る辺の枠（右向きなら左・下向きなら上）から、中のノード → 自分のグループの線は流れの出る辺の枠へ、まっすぐ引く。

## 図の種類ごとの作り方

### 流れ図（kind: "flow" — 既定の向き down）
- `node.type`: `start` / `end`（角の丸い端）・`process`（既定）・`decision`（ひし形 — 長い問いは語の切れ目〔「購入から｜30日以内？」〕で 2 行に折って幅を抑える。決まった所で折るなら label に改行を入れる）・`data`・`document`・`database`・`note`。
- 判断の枝の出る辺は Fractal が子の位置から決める（主の枝は流れの向きの辺 — 下向きなら下、ほかの枝は子のいる側の横の辺。横から出した線がほかの線と交わるなら主の辺へ戻す）。どの枝がどの辺から出るかを指定する引数は無い。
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
- `direction` を省くと、右向き・下向きの両方と並べ方の設定をいくつか試し、問題（重なり・はみ出し・線が item を横切る・交差・遠回り）の少ないものを使う（同じなら右向き。右向きがとても細長いときは下向き）。使った向きは返り値の `diagram.direction`。
- **アイコンで描く**: 登録したアイコン集（AWS・Azure・Google Cloud など — PC に 1 つの置き場 `~/.fractal/icon-libraries.json`。画面のアイコンの一覧と同じもの。見る・足す・各社から取り込むのは `fractal_icon_libraries`）があれば、ノードに `icon` を付けるとそのアイコン（下に名前）で描く。
  1. `fractal_diagram {op:"icons", query:"s3"}` で探す（名前・分類・集の名前・頭文字・略称 — 画面のアイコンの一覧と同じ探し方。`sqs`・`ec2`・`iam` も当たる）。`configured: false` なら `reason` をユーザーに伝える（アイコン集を足す — フォルダなら `fractal_icon_libraries` の `add-library`、AWS・Azure・Google Cloud なら `import-library` — ユーザーがアイコン集の画面でその会社の利用規約に同意していなければ断られるので、そのときは画面の「ダウンロードして取り込む」で同意してもらう。ユーザーはキャンバスの 図形 › アイコン の「アイコン集を足す…」からも足せる）。
  2. ノードに `icon: "s3"`（探す語）か、`icons` が返した `{"library": …, "path": …}`（一意の指定 — `library` は `icons` の `library` か `libraryName`（AWS など）。`path` だけでも 1 つの集にしか無ければ当たる）を付ける。探す語に 2 つ以上当たったら、語そのものと同じ名前（名前・配布元の名前を外した名前・略称 — `s3` → Amazon Simple Storage Service。Amazon Simple Storage Service Bucket などより短い）のうち、いちばん短い名前のものを使う。`label` を省くとアイコンの名前（長い名前は 2 行に折る）。
  3. 1 つに決まらないと何も書かずに `AMBIGUOUS`（候補 2 つ以上）/ `NOT_FOUND` が返る — `error.nodes[].candidates` から選んだ `{library, path}` を渡し直す。
  同じアイコンは note の中の 1 つの写しを使い回す。アイコンのノードも線・グループ・check・tidy でほかのノードと同じに扱う。1 つだけ置くなら `op:"place-icon"`（`icon` と `library`・`x`・`y`）。
- **グループはアイコンフレームになる**: ノードに `icon` を付けた図では、`AWS Cloud`・`VPC`・`Private subnet` などの名前のグループは、合うアイコンがアイコン集にあれば角のアイコンつきのフレームになる（上の「見た目の決まり」のアイコンフレーム — 渡さなくてよい。付けないなら `icon: false`）。下の例の 3 つのグループも AWS の集があればそうなる。
```json
{"op":"diagram","kind":"architecture","name":"Web アプリの構成","groups":[
 {"id":"aws","label":"AWS Cloud"},{"id":"vpc","label":"VPC","parent":"aws"},{"id":"pri","label":"Private subnet","parent":"vpc"}],
 "nodes":[{"id":"u","label":"利用者","type":"user"},{"id":"cf","icon":"cloudfront","group":"aws"},
 {"id":"alb","icon":"elastic load balancing","label":"ALB","group":"vpc"},{"id":"app","icon":"fargate","label":"App","group":"pri"},
 {"id":"db","icon":"aurora","label":"Aurora","group":"pri"},{"id":"s3","icon":"s3","label":"静的ファイル","group":"aws"}],
 "edges":[{"from":"u","to":"cf","label":"HTTPS"},{"from":"cf","to":"alb"},{"from":"cf","to":"s3"},{"from":"alb","to":"app"},{"from":"app","to":"db","label":"SQL"}]}
```

### 木・マインドマップ（kind: "tree" — 既定 down / "mindmap" — 既定 both = 根を真ん中に左右へ）
- 親子は `node.parent`（か親 → 子の `edges`）。根は 1 つ。マインドマップは枝ごとに色が変わる。兄弟は 7 個くらいまで（多ければ中間のノードでまとめる）。
```json
{"op":"diagram","kind":"mindmap","name":"新サービス","nodes":[{"id":"r","label":"新サービス"},
 {"id":"u","label":"ユーザー","parent":"r"},{"id":"u1","label":"経理担当","parent":"u"},{"id":"v","label":"価値","parent":"r"}]}
```

### シーケンス図（kind: "sequence"）
- `nodes` = 参加者（左から順 — `type: "participant" | "actor"`）。`edges` = メッセージ（上から時間の順）: `type` は `call`（既定 — 実線・塗った矢じり）・`return`（戻り — 破線。呼んだ `call` と組になると、呼ばれた側に実行中の箱が出る）・`async`（非同期 — 白抜きの矢じり）・`self`（自分へ — 小さな輪。行き先の実行中の箱は外の箱より広く、入れ子に見える）。
- メッセージは 1 つの図に約 415 本まで（生存線の長さの上限 — それより多いと `INVALID`。場面ごとの図に分ける）。
```json
{"op":"diagram","kind":"sequence","name":"ログイン","nodes":[{"id":"b","label":"Browser","type":"actor"},{"id":"api","label":"API"},{"id":"db","label":"DB"}],
 "edges":[{"from":"b","to":"api","label":"POST /login"},{"from":"api","to":"db","label":"ユーザーを引く"},
 {"from":"db","to":"api","label":"user","type":"return"},{"from":"api","to":"b","label":"200","type":"return"}]}
```

### 時間の流れ（kind: "timeline" — 既定 right / down）
- `nodes` の並びの順に軸の上へ（カードは軸の両側へ交互に）。`date` は軸からカードへの線のラベル。節目は `type: "milestone"`（注意の色）。並べ直すときは `tidy` でなく `diagram` で作り直す（tidy は時間の流れを断る）。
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
- ER: `type: "entity"`・`attributes` に列（`"PK id"`・`"FK user_id"` — キーを先に）。列は上下 2 つの区画に半分ずつ並ぶ（キャンバスのクラスの形は区画が同じ高さ — 空の区画を作らない）。線の `type`: `one-to-one`・`one-to-many`・`many-to-many`（多重度をラベルに — `label` で上書きできる）。
```json
{"op":"diagram","kind":"class","name":"注文のモデル","nodes":[{"id":"e","label":"Entity","type":"abstract","attributes":["+ id: UUID"]},
 {"id":"o","label":"Order","attributes":["- total: Money"],"operations":["+ cancel(): void"]},{"id":"i","label":"OrderItem"}],
 "edges":[{"from":"o","to":"e","type":"inherit"},{"from":"o","to":"i","type":"compose","label":"1..*"}]}
```

## 整える（tidy）

- `fractal_diagram {op:"tidy", path, expectedHash, frame}`（図のフレームの中を全部）か `ids`（item の id — フレームは中身ごと）。今の文字・形・色・線のまま、並べ直し・大きさを文字に合わせ直し・格子に乗せ・線を直角の通り道にする（手で動かした位置は上書き）。
- 角のアイコンを持つフレーム（アイコンフレーム — 図の外枠も）は、中身をアイコンの下に並べる（フレームの見た目は変えない）。
- `kind` は `auto`（既定 — 形から決める）か `flow`・`architecture`・`tree`・`mindmap`・`class`・`er`・`cards`。`direction` を省くと今の線の向き。線でつながっていない item も並ぶ（カードの並び・別のかたまり）。端が点の線（片方が item に付かない線）は、付いた item と一緒に動く。開始・終了・同期バー（名前を箱の外に描く形）は大きさを変えない。シーケンス図・時間の流れは断る — `diagram` で作り直す。
- 並べ直している間にキャンバスが変われば（画面の保存・同期）書かずに `CONFLICT` — もう一度 tidy。

## check の問題と直し方

| kind | 意味 | 直し方 |
|---|---|---|
| `overlap` | item どうし・線のラベル・フレームの名前が重なる（線のラベルがフレームの名前を隠すのも） | `tidy`。手で置いたものは `fractal_canvas` の move |
| `overflow` | 文字が箱に入らない・フレームの名前が枠より長い・item がフレームの枠をまたぐ | 文字を短く・`tidy`（大きさを合わせ直す）・グループに入れ直す |
| `edge-crossing` | 線が交わる | `tidy`・つなぎ方を変える・図を分ける（交わりが避けられない図もある — warning） |
| `edge-through-item` | 線が関係の無い item・フレームの名前を横切る | `tidy`。並びを `direction` で変える |
| `edge-detour` | 線が図を大きく回り込む（端の間の長さの 2 倍 + 480 より長い — どの線か分かりにくい） | `direction` を変える・グループの分け方を変える・図を分ける（warning） |
| `off-grid` | 8px の格子に乗っていない | `tidy` |
| `text-too-small` | 箱に比べて文字がとても小さい（大きすぎる箱） | `tidy`（文字に合わせる） |

`check.preview`（全体を絵にしたときの倍率 `scale` と字の大きさ `textPx`）に `hint` が出たら、全体の絵では文字が読めない — preview は `frame` か `rect` で見る。
`check.ok` は、問題が 0 件で、見るものがあって全部見たときだけ `true`（フレームが非表示のレイヤーにある・`ids` に無い id があると `false` と `reason`・`notChecked` — 非表示のレイヤーのものは画面に描かれないので見ない）。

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

ノード 500・線 1000・グループ 200（1 回の diagram）。並べる時間（2026-12-16 に MCP で測った — 読む・並べる・置く・書く・check まで）: 戻る線の少ない流れ図は 200 ノード・線 400 本で 0.3 秒・500 ノード・線 500 本で 1 秒ほど、構成図は 200 ノード・線 300 本で 0.5 秒ほど。戻る線（輪）の多い密な図は時間がかかり（150 ノード・線 500 本で 20 秒を超える）、20 秒で止めて `INVALID`（`reason: "layout-timeout"`）。読める図にするには 1 枚 50 ノードくらいまでに分ける。
