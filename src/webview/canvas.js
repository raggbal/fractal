// canvas — キャンバス（.canvas）の webview 本体（spec 20261201-1713-canvas）
//
// 依存: window.CanvasModel（src/shared/canvas-model.js — item / edge の正典）、
//       window.CanvasMerge（src/shared/canvas-merge.js — 3-way の正典。window.ExternalMerge を使う — 無ければ外の変更は読み直す）、
//       window.CanvasRender（canvas-render.js）、window.NOTES_COLOR_PALETTE（任意）。
//
// 使い方: FractalCanvas.init({ container, host, content, messages, imageBaseUri, initialView, newCanvasDefaults })
//   host（hostBridge）に期待するメソッド・受け取るメッセージは README 相当として下の HOST BRIDGE を参照。
//
// ── HOST BRIDGE（webview → host）──
//   host.saveCanvas(jsonText, baseHash)               編集のたび（debounce 300ms）。readOnly では呼ばない。
//                                                     baseHash = 元にした中身（最後に読んだ / 送った中身）の CanvasModel.hashText。
//                                                     host はこれと今の中身が違えば（外が先に書いた）正典 CanvasMerge.mergeCanvasText で
//                                                     混ぜて書き、混ぜた中身を updateData で返す（外の変更を消さない — spec 20261215-1541-
//                                                     mcp-canvas-write D4。混ぜられないときだけ書かずに読み直させる）
//   host.resolveCanvasLinks(urls[])                   リンクカードのタイトル・冒頭を引く
//   host.openLink(url)                                ダブルクリック（既存 openLink — {type:'openLink', href}）。fractal:// だけ（D2）
//   host.openLinkInNewTab(url)                        Cmd/Ctrl+クリック（無ければ openLink）。fractal:// だけ
//   host.saveCanvasImage(requestId, dataUrl, fileName, opts?) 画像の貼り付け・D&D・ツールバー。opts.asFile = 画像でないファイル
//                                                     （round2 D1: host が note の files/ へ写してファイルのカードの src を返す）
//   host.resolveCanvasPastePaths(requestId, paths[])  貼った / 落としたファイルパスを In-App リンク・画像・ファイルへ（D8・round2 D1）
//   host.openCanvasFile(src)                          ファイルのカードのダブルクリック（round2 D3 — host が files/ の中か確かめて開く）
//   host.openCanvasFileInNewTab(src)                  ファイルのカードの「新しいタブで開く」（spec 20261211-0047-canvas-sidepanel-open D1 — Notes =
//                                                     webview の中のタブ・VS Code 単体 = VS Code のタブ。無い host には出さない）
//   host.openLinkInSidePanel(url)                     リンクカード（md・page・ビューアで見られるツリーの添付）の「サイドパネルで開く」・Cmd/Ctrl+/
//   host.openCanvasFileInSidePanel(src)               ファイルのカード（ビューアで見られるもの）の「サイドパネルで開く」・Cmd/Ctrl+/（D1 / D2 —
//                                                     サイドパネルは Notes にだけある: この 2 つの口が無い host = VS Code 単体では出さない）
//   host.resolveCanvasFiles(srcs[])                   ファイルのカードの実体があるか（無ければ「見つかりません」）
//   host.requestCanvasLinkCandidates(requestId)       「リンクを置く」のポップアップの候補（round2 D5 — 絞る・置くのは canvas）
//   host.requestCanvasIcons(requestId)                図形の一覧の「アイコン」の一覧（spec 20261207-1143-canvas-icon-libraries — 絞るのは canvas）
//   host.requestCanvasIconThumbs(requestId, items[])  描いた見本の画像（items = [{ library, path }] — host が読んで data URL で返す）
//   host.placeCanvasIcon(requestId, library, path)    選んだアイコンを images/ へ写す（host が集・一覧にあるかを確かめる）
//   host.openCanvasIconManager()                      アイコン集の画面を開く（アイコンの一覧の「アイコン集を足す…」「管理…」— spec 20261216-0347-icon-library-manager D6）
//   host.requestCanvasExportImages(requestId, srcs[]) 選んだものの書き出しに埋め込む画像（spec 20261208-1211-canvas-selection-image D6 —
//                                                     host が canvas のフォルダの中の実体を読んで data URL で返す）
//   host.exportCanvasImage(requestId, { mode, png, svg?, name })  選んだもの・全体の画像（D2 / D4: mode 'copy' = PNG を OS のクリップボードへ —
//                                                     webview のクリップボードで写せなかったときだけ・'save' = host の保存の画面で PNG / SVG を
//                                                     選んで書く。svg は保存のときだけ。spec 20261213-2155-canvas-export-whole D4: 'pdf' = svg
//                                                     だけ — 根の width / height が 1 ページの大きさ。host が md の PDF と同じエンジンで PDF にして
//                                                     保存の画面で選んだ所に書く）
//   host.setCanvasViewState(view)                     表示位置（任意。ファイルには入れない — D1）
//   host.onMessage(handler)                           host → webview の受け口
// ── host → webview（handler に渡る msg.type）──
//   'updateData'               { content, baseHash? }        外の変更（自分が送った内容と同じなら無視）。baseHash = host がその前に持っていた
//                              中身の指紋 — 画面の編集と 3-way で混ぜる基準（spec 20261215-1541-mcp-canvas-write D4 — 入力中・ドラッグ中・
//                              保存待ちは画面を書き換えずに待ち、送る中身にだけ重ねる。undo の履歴は消さない — D5。下の「外の変更の取り込み」）
//   'canvasLinksResolved'      { results:[{url,title,excerpt,kind,missing,viewer?}] }（viewer = ツリーの添付を Fractal のビューアで見られる —
//                              「サイドパネルで開く」を出す。拡張子の表は host の viewer-target だけ）
//   'canvasRefreshLinks'       {}                            リンク先が変わったかもしれない → 引き直す（ファイルのカードの実体も）
//   'canvasImageSaved'         { requestId, src } | { requestId, error }（asFile のときは { requestId, asFile, src, name, size }）
//   'canvasPastePathsResolved' { requestId, results:[{ path, link|null, imageSrc?, imageError?, fileSrc?, fileName?, fileSize?, fileError? }] }
//                              link = md・.out の In-App リンク / imageSrc = 画像のファイルを images/ へ写した先（item.src）/
//                              fileSrc = 画像でないファイルを files/ へ写した先（ファイルのカード — round2 D1）/
//                              imageError・fileError = 写せなかった（その行は置かずに知らせる）/ どれも無い = 文字の付箋
//   'canvasFilesResolved'      { results:[{ src, missing, size?, viewer? }] }  ファイルのカードの実体（resolveCanvasFiles の返事。viewer は
//                              canvasLinksResolved と同じ）
//   'canvasInsertLinks'        { urls[], clientX?, clientY? }  ツリーの D&D・右クリック「リンクを置く」・ツリーのコピーの貼り付け（round2 D11）
//   'canvasImageBaseUri'       { uri }
//   'canvasUndo' / 'canvasRedo' {}                            host の undo / redo（VS Code の Edit メニュー等）→ canvas の undo / redo
//   'canvasLinkCandidates'     { requestId, candidates:[{ url, title, kind, sub, context }] }  「リンクを置く」の候補（round2 D5。
//                              sub = .out の page・md のサブページ —「サブページも含める」を外すと出さない）
//   'canvasIcons'              { requestId, libraries:[{ key, name, configured, status, count, truncated, capped }],
//                              icons:[{ lib, path, name, category, ext }], omittedLibraries }  アイコン集の一覧（spec 20261207-1143 D1 / D4 —
//                              status 'ok' 以外 = 使えない集（理由ごとに知らせる）・capped = 合計の上限で一部だけ・omittedLibraries = 集の
//                              数の上限で読まなかった集の数）
//   'canvasIconThumbs'         { requestId, thumbs:[{ library, path, url, deferred? }] }  見本の画像（url = data URL の SVG / PNG・'' = 出せない。
//                              deferred = 返事の大きさの上限のために今回は読まなかった — 覚えずに頼み直す）
//   'canvasIconPlaced'         { requestId, src, label, icon:{ library, path } } | { requestId, error }  写した先（label・icon つきの画像で置く）
//   'canvasIconsChanged'       {}  アイコン集の並び（置き場 ~/.fractal/icon-libraries.json）が変わった（アイコンの一覧を出していれば頼み直す）
//   'canvasExportImages'       { requestId, images:[{ src, dataUrl } | { src, error }] }  書き出しに埋め込む画像（読めないものは枠だけ）
//   'canvasImageExported'      { requestId, mode, ok, error?, fileName? }  コピー・保存の結果（error 'clipboard' = 写せない → 保存を勧める・
//                              'cancelled' = 保存の画面でやめた — 知らせない・'exists' = 拡張子を足した名前 fileName のファイルがある — 書かない・
//                              'browser' = PDF を作る Chrome / Edge が無い・'pdf-failed' = PDF ができなかった・'pdf-timeout' = 時間内に
//                              作れなかった（spec 20261213-2155-canvas-export-whole D10）・'busy' = このキャンバスの PDF をまだ作っている（D11））
//
// 選んだものを画像に（spec 20261208-1211-canvas-selection-image）: 選んだものの上の右クリック・線のメニュー・浮くパネルの「…」の
//   「画像としてコピー」「画像として保存…」。選んだ item と、選んだものどうしをつなぐ線・選んだ線（非表示・ロックのレイヤーの線は
//   入れない — copySelection と同じ）を、白地・明るいテーマ・選んだ印なしで、まわりに 16px・2 倍の PNG（長い辺は 8192px まで — 超えたら
//   倍率を下げて知らせる）に。描き方は CanvasRender.exportSvg（画面の DOM → 純粋な SVG — D5）。コピーはまず webview のクリップボード
//   （navigator.clipboard.write — 画面のある手元の機械。remote の窓でも）、写せなければ host の道具（D4）。読み取り専用では出さない（D9）
// キャンバス全体を書き出す（spec 20261213-2155-canvas-export-whole）: ツールバーの右の「書き出し」のメニュー（画像としてコピー・画像として
//   保存…・PDF として保存… — D1。メニューは右クリックのメニューと同じ口 openContextMenu: ↑↓・Enter・Esc。何も選んでいなくても範囲はいつも
//   全体・読み取り専用でも使える・見えているレイヤーに何も無ければ押せない）。範囲は見えているレイヤーの item と画面に描いている線の全部
//   （非表示のレイヤーは入れない — ロックのレイヤーは見えているので入れる）を囲む箱 + 16px（D2 — wholeExportTargets）。描き方・倍率・縮め方・
//   コピー / 保存の道は選んだ所の画像と同じ（startExportJob → buildExportImage — D3）。PDF は 1 倍の SVG（根の width / height = 1 ページの
//   大きさ — 長い辺は 200 インチまで: 超えたらページを縮めて知らせる — D6。影は filter でなく半透明の path — D9）を host へ（D4 — md の PDF と
//   同じエンジン）。メニューをマウスで開いたら、閉じた後の focus は root（選んだまま打つ最初のキーが受け口に入る）・キーで開いたらボタンへ
//
// 右クリック（round2 D4 / D5）: 線の上 = 線のメニュー（矢印・向き・線の種類・太さ・色・ラベル・削除）、ほか = 置くものの横のメニュー。
//   何も無い所（spec 20261208-1213-canvas-empty-context-insert D1 / D2）: 右クリックした所に、浮くパネルと同じ見た目の横のボタン（付箋・
//   テキスト・四角・丸・ひし形・図形…・フレーム・線・画像・ファイル・リンクを置く… — フレームと線は 2026-12-16 ユーザー依頼）。選ぶと右クリックした所を真ん中にして今のレイヤーに置いて選ぶ
//   （付箋・テキストはそのまま文字の入力・1 回の undo。図形… = 図形の一覧で選ぶ形 / 画像・ファイル = 選ぶ画面 / リンク = リンクのポップアップ
//   の後に同じ所へ）。←→・Home / End・Enter・Esc でも選べ、出ている間のキーはメニューだけが受ける（openCanvasMenu — 右クリックの
//   メニューと同じ口: openContextMenu の bar）。レイヤーが 2 枚からの item の上は今までどおり「リンクを置く…」+「レイヤーへ移す」
// フレームの中の何も無い所（spec 20261211-0014-canvas-frame-click-select）: 枠の中はポインタを受けない（canvas.css — 中・下の item に
//   当たる）ので、何も無い所に当たった点がフレームの中かを world の箱で引く（frameAtWorld — 入れ子は内側・重なり順によらない。非表示・
//   ロックのレイヤーのフレームは数えない — D2）。そこを押すのは、そのフレームを押したのと同じ（D1 の改め — 図形と同じ・選んでいなくても:
//   pressItem）: 動かさずに（ドラッグのしきい値の中で）離せばそのフレームを選び、そのままドラッグすれば選んで中に収まっているものごと
//   動かす（正典 movingItemIds・1 回の undo）。Shift は item と同じ（足す・選んでいるものは動かさずに離したら外す・ドラッグは横だけ / 縦だけ — 線が
//   付いていれば線をまっすぐに: spec 20261208-1204-canvas-shift-straighten）。Option（Alt）を押していれば枠の中も何も無い所と同じ:
//   ドラッグはフレームの中の範囲選択（押した所を囲むフレームは選ばない — 中のものだけ。Shift も押せば足す）・クリックは外す。右クリックは、選んで
//   いるフレームの中 = そのフレーム（選んだもの）の縦のメニュー、選んでいないフレームの中 = 今までどおり置くものの横のメニュー（選ばない
//   — フレームの中へ置ける。D3）。ダブルクリックは今までどおり付箋を作る（名前を書くのは名前のダブルクリック）
// キー（round2 D7）: 矢印 = 10px（Shift 50px — 押し続けは 1 回の undo）/ Cmd+矢印（Windows・Linux は Ctrl）= その向きに足す候補
//   （Cmd を押したまま 2 つの矢印 = 斜め）/ Option+矢印 = その向きのいちばん近い item / Tab・Shift+Tab = 次・前の item /
//   Enter = 文字を書く / Esc = 書くのをやめて選んだまま。ポップアップ・メニューが出ている間のキーはそれだけが受ける。
// 選んだまま書き始める（spec 20261208-1200-canvas-type-to-edit）: 文字を持つもの（付箋・テキスト・図形 — クラスは名前の区画・フレームの
//   名前）を 1 つだけ選んでいて、修飾キー（Cmd / Ctrl / Alt）の無い文字のキー = 書き始めて末尾に足す。スペース（パン）・Delete /
//   Backspace・Enter・L（線を引くモード — IME を通らないキー。IME が受けた L はほかの文字と同じく変換）は今までどおり。その間の focus は
//   root の shadow の中の見えない受け口（contenteditable — 編集できない所に focus があると IME が働かない）。日本語の変換は受け口で
//   始まり、確定した文字を item の末尾へ足す（変換の途中で focus を動かすと IME が変換をやめて最初の文字が消える — syncTypeReceiver）。
// キー: canvas が処理したショートカット（undo / redo / 全選択 / ズーム / 削除・矢印）は外へ流さない（stopPropagation）。
//   VS Code の webview は keydown を workbench に転送し、custom editor の 'undo' が TextDocument を戻す（二重の undo）。
//   Notes では document の受け口（md editor の global shortcut 等）が隠れた面に効くのを防ぐ。
// つなぐハンドル（round2 D12 / D13）: 選んだ 1 つの item の上下左右に 4 つ。ドラッグ = item の上で離すとつなぐ・何も無い所で離すと
//   候補。クリックだけ = その向きに足す候補を青丸の横に出す（選ぶと Cmd+矢印と同じ置き方 — openDirectionMenu / placeInDirection）。
// 浮くパネル（round2 D14）: 選んだものの上（上に余地が無ければ下）に、選んだものでできる操作だけを並べる（updateFloatPanel）。
//   操作はヘッダーの toolbar・線のメニューと同じ関数。押しても focus は canvas のまま（続けて Delete・Cmd+Z・矢印が効く）。
// カードを開く（spec 20261211-0047-canvas-sidepanel-open）: リンクカード = 開く・新しいタブで開く（md・page・ビューアで見られるツリーの
//   添付はサイドパネルで開くも）、ファイルのカード = 開く・新しいタブで開く（ビューアで見られるものはサイドパネルで開くも）。浮くパネルと
//   カードの右クリック（選んでいなくても縦のメニュー — openMenuEntries。読み取り専用でも開く操作だけのメニュー）が同じ操作。Cmd/Ctrl+/ =
//   選んだ 1 つのカードをサイドパネルで開く（開けないカード・サイドパネルの無い面では処理しない — キーは外へ通す。押し続けた repeat では
//   開き直さない）。新しいタブ・サイドパネルで開いても canvas は今のタブに残る
// 線（spec 20261207-1140-canvas-lines）: 線の端は item に付く（付く位置つき）か点（正典 CanvasModel）。
//   - 青丸のドラッグは今のまま（item の上で離す = 中心どうしでつなぐ・何も無い所 = 候補）。候補に「線だけ」（先の空いた線 — D3）
//   - ツールバーの「線」・L キー = 線を引くモード（setLineMode — どこからでもドラッグで引く。始点・終点が item の上なら付く —
//     中心の近くは中心・ほかは離した所の割合 = CanvasModel.anchorAt。引いた線を選ぶ。Esc・L・ツールバーでやめる — D4）。
//     線にならないもの（揺れの短い線・item から自分の中の点へ — degenerateLine）・ミニマップの上 / viewport の外で離したもの
//     （inCanvasArea）は引かない。モードの間は端の丸を出さない（前の線の端から続けて引ける）
//   - 線を 1 本選ぶと両端に丸（CanvasRender.renderSelectionOverlay）。丸のドラッグで付け直し（item の上で離す）・引きはがし
//     （何も無い所で離す）— 1 回の undo（D5）。押した所から画面で EDGE_END_DRAG_THRESHOLD 動くまでは変えない（動き始めたら端は押した所から
//     動いた分だけ — 少しだけずらせる: 2026-12-17）・元の item のすぐ外で離したら付いたまま・もう片方の端の item の上では変えない（edgeEndPreview）。点の端を持つ線は線ごとドラッグ・
//     矢印キーで動かせ、範囲選択で全体が入ると選ぶ
//   - 線の形（直線・折れ線・曲線）は浮くパネルと右クリックで選ぶ（D6）
// 線を線につなぐ（spec 20261211-1333-canvas-line-to-line — 形・決め直しは正典 CanvasModel の「── 線に付く端 ──」）:
//   - 線を引くモードの始点・終点・端の丸・青丸から引く線の終点は、item の上でも元の item のすぐ外でもなく、別の線（見えていて選べる
//     レイヤーの線）に画面で LINE_SNAP_PX 近づくとその線に付く（いちばん近い所 — 相手の線を強調し、付く所に丸: markConnectTarget。
//     動かしている端の丸は吸い付いている間は出さない。D2 / D6。青丸は離すとすぐ付く — 候補は出さない: connectLineTarget）。Shift なら角度を
//     そろえた向きの直線が相手の線と交わる所（近くに無ければ付けない — 角度が先）、Option（Alt）なら線には付かない（押した・離したときも
//     置き直す — refreshShiftDrag。キーは止めない）。端を動かしている線と、それに（間を挟んでも）付いている線には付けない（輪 — lineDependents）
//   - 操作の前後で線に付いた端を決め直す（D3 — change・動かす / 大きさを変える / 端の丸のドラッグの途中・矢印キー: 正典 settleLineEnds）。
//     付いた線を動かす（ドラッグ・矢印キー）と付いた端は相手の線に沿って滑る（D4 — settleLineEnds の slide。ドラッグを始めたときから）
//   - 相手の線を消すと付いていた端はその場の点（D5 — 正典 removeEdges / removeItems）。コピー・切り取り・貼り付けはつながりも写す
//     （相手の線も写すときだけ — 正典 extractFragment / pasteFragment）。つないだ所には印を出さない（D6）
// 線の曲がり点（spec 20261211-1925-canvas-line-bend-points — 形・欄は正典 CanvasModel の「── 曲がり点 ──」）:
//   - 浮くパネル・右クリックの「形（自動 / 手動）」（setEdgeBendMode — 1 回の undo）。手動の線を 1 本選ぶと、曲がり点の白い丸と区間の真ん中の
//     青い点（CanvasRender.renderEdgeBendHandles）: 直線・曲線は青い点のドラッグで点を足す・白い丸で動かす・ダブルクリック / 右クリックの「点を
//     消す」で消す・「形を元に戻す」で全部消す、直角の線は青い点のドラッグで区間を平行に動かす（startBendDrag — 離すまで写し・Esc でやめる・
//     Shift で 0°・45°・90°・1 回の undo）。両端が同じだけ動く操作では点も一緒に動く（正典 settleLineEnds の bends — change・動かす・矢印キー）
//   - 線の端（始点・終点）の近く（LINE_SNAP_PX）で線に付けた端は端に付けた印（end — lineTargetAt。相手の線のその端に付いていく: D6）
// レイヤー（spec 20261207-1141-canvas-layers — 形は正典 CanvasModel の「── レイヤー ──」）:
//   - 右の一覧（ツールバーの「レイヤー」で開け閉め — renderLayersPanel）: 足す・名前を変える（ダブルクリック / F2 — その場の入力欄）・
//     ドラッグで並べ替え（Alt+↑↓ でも。上ほど手前）・消す（中身は 1 つ奥へ — 1 枚だけなら消せない）・非表示・ロック。どれも 1 回の undo
//   - 今選んでいるレイヤー（S.activeLayer — ファイルには入れない）: 新しく置くもの（この 1 歩で増えた item・線 — change の
//     正典 adoptNewIntoLayer。どの置き方でも）はそこへ。そのレイヤーが非表示・ロックになったら（目・鍵・undo・外の変更）、行き先は表示で
//     ロックの無いいちばん手前へ移る（activeLayerIndex）。一覧で非表示・ロックのレイヤーをわざわざ選んだとき（と、使えるレイヤーが 1 枚も
//     無いとき）だけ、置くときに表示・ロック解除に戻して、したことを知らせる
//   - 右クリック（item・線）と浮くパネルの「レイヤーへ移す」（レイヤーが 2 枚から。両端とも移す item に付いた線も一緒に）
//   - 非表示: 描かない・当たらない（canvas-render）。ロック: 描くがポインタを受けない（canvas.css — 下の item・何も無い所に当たる）。
//     どちらも選ぶ・動かす・つなぐのどれにも入らない（範囲選択・Cmd+A・Tab・Option+矢印・フレームと一緒に動かす・線の端 — canPick）。
//     ロックの item が上に描かれている所では、作る・文字を書く・つなぐをしない（lockedCoverAt — 押して下のものを選ぶ・動かすのは
//     そのまま）。選んでいたものは外す（pruneSelection）。検索から開いたもの（focusItem）が非表示のレイヤーにあれば表示に戻す（D4 —
//     読み取り専用ではこの画面の中だけ: setViewLayerVisible）。item を消しても、付いていた非表示・ロックの線は点の端にして残し
//     （deleteSelection）、写す（Cmd+C / X）ときは非表示・ロックの線を入れない（copySelection）
//   - 重なり: レイヤーごとに z-index の帯（CanvasRender.LAYER_Z_BAND）— 線はレイヤーごとの svg（edgeGroups）
// 図形（spec 20261207-1142-canvas-shapes-uml — 形の一覧は正典 CanvasModel.SHAPE_GROUPS、描き方は CanvasRender.shapeGeometry）:
//   - 左の図形の一覧（ツールバーの「図形」で開け閉め — renderShapesPanel）: 分類ごと・検索欄。押すと画面の真ん中に、ドラッグで落とした所に置く
//   - つなぐ候補の「図形…」: 一覧で選んだ形を候補の所に置いて元からつなぐ（1 回の undo — startShapePick）
//   - 浮くパネルの「形」は分類つきで全部の形。始点 / 終点の矢じりは なし・矢印・白抜きの三角・白抜きのひし形・塗りのひし形
//     （浮くパネルは選択肢・右クリックは「…の矢じりの形…」— openEdgeHeadMenu）
//   - クラスは 3 つの区画（名前 / 属性 / 操作）を別々に書く（startEdit の section — Tab / Shift+Tab で次 / 前の区画）
//   - 生存線: 下の端のハンドルで点線の長さ（付いた線の端は world の同じ高さ — CanvasModel.resizeLifeline）。線は離した高さに付く
//     （lifelineAnchors・CanvasModel.anchorAt）。実行中の箱は点線に吸い付き（snapActivation — 生存線より奥なら手前へ）、生存線と一緒に
//     動き（正典 movingItemIds）、生存線の幅を変えても点線の上に残る（resizeLifeline）。点線に付いた箱の大きさを変えても真ん中は点線（S.drag.lineOf）。
//     生存線で見えているのは名前の箱と点線（画面で LIFELINE_HIT_PX）だけ — 線の端・候補・ロックの覆いの判定は itemCoversPoint、点線の
//     当たる所の下の実行中の箱は押せる・つなげる（itemElAt）
// アイコン（spec 20261207-1143-canvas-icon-libraries — 集を拾う・名前・写すのは host の正典 canvas-icon-libraries）:
//   - 図形の一覧の「アイコン」のタブ: 集ごと・分類ごとの見本と検索欄（集が 2 つからは集を選ぶ欄）。見つからない集は「フォルダが見つかりません」
//   - 押す・ドラッグ・つなぐ候補の「図形…」から選ぶと、host が note の images/ に写した画像を label（下に出す名前）・icon 付きで置く
//   - アイコンも青丸・線・浮くパネル（名前を変える・最前面 / 最背面・削除）。名前はダブルクリック・Enter で書く（startEdit — 選んだまま
//     打って書き始めるのは今までどおり付箋・テキスト・図形・フレームだけ）

(function () {
    'use strict';

    var M = window.CanvasModel;
    var R = window.CanvasRender;

    var MIN_SCALE = 0.1;
    var MAX_SCALE = 4;
    var SAVE_DEBOUNCE_MS = 300;
    var UNDO_LIMIT = 200;
    /**
     * spec 20261215-1541-mcp-canvas-write D4: 外の変更を取り込み待ちにしている間、入力・ドラッグ・保存待ちが終わったかを見直す間隔（終わる所 —
     * 離した・決めた・保存した — でもすぐ見る。どこかの終わりを拾いそこねても、これより遅れずに出す）
     */
    var EXTERNAL_RETRY_MS = 120;
    /** 外の変更の基準を引くために覚える、host と最近やり取りした中身の数（送った・受けた中身 — 正典 CanvasMerge.createRecentTexts） */
    var EXTERNAL_RECENT_TEXTS = 8;
    var DRAG_THRESHOLD = 3;
    /**
     * spec 20261208-1204-canvas-shift-straighten D4: Shift で押した item・線は、画面でこれだけ動いて初めてドラッグにする（Shift+クリックの
     * 押した手の揺れで動かさない — Shift のドラッグは線をそろえる所へ吸い付くので、3px の揺れでも大きく飛ぶ。動かさずに離せば今までの
     * Shift+クリック: 選んでいるものは外し、選んでいないものは足す）
     */
    var SHIFT_DRAG_THRESHOLD = 8;
    /**
     * spec 20261207-1140-canvas-lines D5: 端の丸は、押した所から画面でこれだけ動いて初めてドラッグにする（押しただけの揺れで付き方を変えない）。
     * 動き始めたら、端は押した所から動いた分だけ動く（edgeEndPreview — 2026-12-17 ユーザー指摘: 前は 8px 動くまで変えず、超えたらポインタの所へ
     * 飛んだので、付いた所を少しだけずらせなかった）
     */
    var EDGE_END_DRAG_THRESHOLD = 3;
    /** D5: 端の丸を、元の端が付いていた item の箱のすぐ外（画面でこれだけ以内）で離したら、その item に付けたまま（縁に丸めた割合） */
    var EDGE_END_STICK = 8;
    /**
     * spec 20261211-1333-canvas-line-to-line D2: 線を引く・端の丸を動かす端が、別の線にこれだけ（画面の px — 倍率によらない。item のすぐ外で
     * 付いたままにする EDGE_END_STICK と同じ近さ）近づいたら、その線に付く（いちばん近い所。Shift なら角度をそろえた向きの直線と交わる所が
     * これだけ近ければ）
     */
    var LINE_SNAP_PX = 8;
    /** D6: 線に付く所の小さな丸の半径（画面の px） */
    var LINE_SNAP_DOT_PX = 4;
    /** D4 / D5: これより短い線（画面の px — 押して離したときの揺れの線・矢じりの粒）は引かない・付け替えない */
    var MIN_LINE_PX = 6;
    var MAX_IMAGE_BYTES = 20 * 1024 * 1024;
    /** ファイルのカードの実体 1 つの上限（round2 D9: ツリーの添付の取り込みと同じ 50MB — notes-file-panel.js の MAX_ATTACH_BYTES・host の CANVAS_MAX_FILE_BYTES） */
    var MAX_FILE_BYTES = 50 * 1024 * 1024;
    var CLIP_MARKER = 'fractal-canvas-clip:';
    /** cut / paste のイベントが来ないとき（system clipboard を使えない環境）に中のクリップボードで続けるまでの時間 */
    var CLIPBOARD_FALLBACK_MS = 120;
    /**
     * fallback で貼った後に遅れて来た paste を、その Cmd+V の往復の返事とみなす時間（VS Code の往復が fallback より遅いとき）。
     * 同じ中身なら捨て（二重に貼らない）、別の中身（画像・別の文字）なら fallback の貼り付けを取り消してその中身を貼る（onPaste）
     */
    var LATE_PASTE_WINDOW_MS = 2000;
    /** 画像のファイルのパスを写した画像の元の大きさを読むのを待つ上限（過ぎたら既定の大きさで置く） */
    var IMAGE_MEASURE_TIMEOUT_MS = 3000;
    var IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || '');
    /** 編集中（付箋・ラベル）に Cmd / Ctrl と組み合わせても編集欄が持つキー（文字の undo・コピー・カーソル移動） */
    var EDIT_OWNED_MOD_KEYS = { z: 1, y: 1, a: 1, c: 1, v: 1, x: 1, arrowleft: 1, arrowright: 1, arrowup: 1, arrowdown: 1, backspace: 1, delete: 1, home: 1, end: 1 };
    /** 文字を書ける item の種類（Enter・ダブルクリック・選んだまま打つ — startEdit / typeTarget。フレームは名前・クラスは区画） */
    var TEXT_ITEM_TYPES = ['sticky', 'text', 'shape', 'frame'];
    /**
     * 選んだまま書き始める受け口（spec 20261208-1200-canvas-type-to-edit — buildTypeReceiver）を入れる root の shadow root（container → shadow）。
     * 同じ container で init し直しても attachShadow は 2 度できないので、最初のものを使い回す
     */
    var TYPE_RECEIVER_SHADOWS = typeof WeakMap === 'function' ? new WeakMap() : null;
    /** 矢印キーの向き（round2 D7） */
    var ARROW_DIRS = { ArrowLeft: { dx: -1, dy: 0 }, ArrowRight: { dx: 1, dy: 0 }, ArrowUp: { dx: 0, dy: -1 }, ArrowDown: { dx: 0, dy: 1 } };
    /** 矢印キーで動かす幅（round2 D7: 10px・Shift で 50px） */
    var KEY_STEP = 10;
    var KEY_STEP_SHIFT = 50;
    /** Cmd+矢印で足すものと元の item の間（round2 D8。重なればさらに先へ） */
    var PLACE_GAP = 60;
    /** Cmd を押したまま 2 つ目の矢印をこの時間のうちに押すと斜め（round2 D7） */
    var DIAGONAL_MS = 150;
    /**
     * macOS で押したままの矢印とみなす、最後の押し続けの repeat からの時間。macOS は Cmd を押している間に離したキーの keyup が
     * 来ないので、keyup の有無では「押したまま」を決められない — 押し続けていれば repeat がこれより短い間隔で来る（キーのリピートの
     * 速さ 15〜180ms）。離した後の最初の keydown だけ（repeat の前）は押したままとみなさない（間を空けて押した 2 つ目は向きを変えるだけ）
     */
    var ARROW_REPEAT_GAP_MS = 200;
    /** 「リンクを置く」のポップアップに一度に描く行の数（候補が数千件でも描くのを待たせない。残りは検索で絞る — round2 D5） */
    var LINK_PICKER_MAX_ROWS = 200;
    /** 受け取る候補の上限（host の CANVAS_MAX_LINK_CANDIDATES と同じ） */
    var LINK_CANDIDATES_MAX = 5000;
    /** つなぐハンドルの辺（CanvasRender.CONNECT_SIDES）→ クリックで足す向き（round2 D13 — Cmd+矢印の向きと同じ形） */
    var HANDLE_DIRS = { top: { dx: 0, dy: -1 }, right: { dx: 1, dy: 0 }, bottom: { dx: 0, dy: 1 }, left: { dx: -1, dy: 0 } };
    /**
     * 何も無い所の右クリックの横のメニューの並び（spec 20261208-1213-canvas-empty-context-insert D1 — 群の間に区切り。kind はつなぐ候補の
     * connectChoices の kind）
     */
    // 2026-12-16 ユーザー依頼: フレームと線も（フレーム = ツールバーの「フレーム」と同じ・線 = 右クリックした所を真ん中にした横の線 — placeFreeLine）
    var INSERT_MENU_GROUPS = [['sticky', 'text'], ['rect', 'ellipse', 'diamond', 'shapes'], ['frame', 'line'], ['image', 'file', 'link']];
    /** 右クリックの「線」で置く線の長さ（world） */
    var NEW_LINE_LENGTH = 160;

    // 浮くパネル（round2 D14）
    /**
     * 揃える・等間隔（2026-12-15 ユーザー依頼 — 複数を選んだとき）: 浮くパネルの操作 id → 正典 CanvasModel.alignItems の edge（左揃え・左右中央揃え・
     * 右揃え・上揃え・上下中央揃え・下揃え）/ distributeItems の axis（左右に等間隔・上下に等間隔）。一覧は正典の ALIGN_EDGES / DISTRIBUTE_AXES
     * （MCP の align / distribute も同じ）。item のどの種類にも出す（線には無い — 線も選んでいれば出さない — FLOAT_OPS_BY_KIND の後で足す）。
     * 揃えるまとまり（正典 arrangeUnits — フレームとその中身は 1 つ）が 2 つから・等間隔は 3 つから（floatPanelOpIds）
     */
    var ALIGN_FLOAT_OPS = {};
    M.ALIGN_EDGES.forEach(function (edge) { ALIGN_FLOAT_OPS['align-' + edge] = edge; });
    var DISTRIBUTE_FLOAT_OPS = {};
    M.DISTRIBUTE_AXES.forEach(function (axis) { DISTRIBUTE_FLOAT_OPS['distribute-' + axis] = axis; });
    /**
     * 種類ごとにパネルに出す操作（spec D14 の一覧）。知らない種類（新しい版が足したもの）は重なり順と削除だけ
     * （round2 D2: 中身は変えない）。複数を選んだら、選んだもの全部にできる操作だけ（floatPanelOpIds）
     */
    // spec 20261208-1211-canvas-selection-image D1: どの種類にも「…」（more — 画像としてコピー・画像として保存…）
    // spec 20261212-1730-canvas-zorder-step-frame-fill D3: 重なり順（最前面へ・1 つ前へ・1 つ後ろへ・最背面へ — Z_OPS）はフレームでない種類の item に
    // （リンクカード・ファイルのカードにも。線は線の並びなので無し）。2026-12-13 の改め 2: フレームには出さない（フレームの上下はいつも自動 — 入れ子は
    // 外が下・一部だけ重なるフレームは小さい方が上・いつもフレームでない item の下: 正典 CanvasModel.paintOrderedItems）。フレームとほかの item を
    // 一緒に選んでいるときも出さない（全部にできる操作だけ — ヘッダーの toolbar とキーはほかの item に効く: zOrderTargetIds）
    var FLOAT_OPS_BY_KIND = {
        sticky: ['color', 'front', 'forward', 'backward', 'back', 'layer', 'delete', 'more'],
        // spec 20261207-1142-canvas-shapes-uml D6: 「形」は 1 つのボタン — 押すと分類つきで全部の形（四角・丸・ひし形だけの 3 つのボタンの代わり）
        shape: ['shape', 'color', 'front', 'forward', 'backward', 'back', 'layer', 'delete', 'more'],
        text: ['front', 'forward', 'backward', 'back', 'layer', 'delete', 'more'],
        image: ['front', 'forward', 'backward', 'back', 'layer', 'delete', 'more'],
        // spec 20261207-1143-canvas-icon-libraries D6: アイコン（名前つきの画像）は名前・最前面 / 最背面・削除（floatPanelOpIds の kind 'icon'）
        // spec 20261211-1911-canvas-frame-style-icon-frame D4: アイコンを「フレームにする」
        icon: ['rename', 'to-frame', 'front', 'forward', 'backward', 'back', 'layer', 'delete', 'more'],
        // spec 20261211-1911-canvas-frame-style-icon-frame D2: フレームの角・色（まとめて・線・中）・線の種類、D5: アイコンを外す（角のアイコンが
        // あるときだけ — floatPanelOpIds）
        frame: ['frame-corner', 'frame-color', 'frame-line', 'rename', 'frame-unicon', 'layer', 'delete', 'more'],
        // spec 20261211-0047-canvas-sidepanel-open D1: サイドパネルで開く（md・page・ビューアで見られる添付のリンクカード / ビューアで見られる
        // ファイルのカード — sidePanelTarget）・ファイルのカードの新しいタブ（canOpenInNewTab）
        link: ['open', 'open-tab', 'open-side', 'front', 'forward', 'backward', 'back', 'layer', 'delete', 'more'],
        file: ['open', 'open-tab', 'open-side', 'front', 'forward', 'backward', 'back', 'layer', 'delete', 'more'],
        unknown: ['front', 'forward', 'backward', 'back', 'layer', 'delete', 'more'],
        // spec 20261207-1140-canvas-lines D6: 線の形（直線・折れ線・曲線）も。spec 20261211-1925-canvas-line-bend-points D2: 形の決め方（自動 / 手動）も
        edge: ['edge-start-arrow', 'edge-end-arrow', 'edge-reverse', 'edge-route', 'edge-bend', 'edge-style', 'edge-width', 'edge-color', 'edge-label', 'layer', 'delete', 'more']
    };
    // 揃える・等間隔は item のどの種類にも（線 edge には無い）
    ['sticky', 'shape', 'text', 'image', 'icon', 'frame', 'link', 'file', 'unknown'].forEach(function (kind) {
        FLOAT_OPS_BY_KIND[kind] = FLOAT_OPS_BY_KIND[kind].concat(Object.keys(ALIGN_FLOAT_OPS), Object.keys(DISTRIBUTE_FLOAT_OPS));
    });
    /**
     * パネルの並び（群の間に区切り）。選んだものでできる操作だけをこの順に出す。'layer' = レイヤーへ移す（spec 20261207-1141-canvas-layers
     * D3 — どの種類にも。レイヤーが 2 枚からだけ出す — floatPanelOpIds）。揃える・等間隔（2026-12-15）は重なり順の前
     */
    var FLOAT_GROUPS = [
        ['shape'],
        ['color'],
        ['frame-corner', 'frame-color', 'frame-line'],   // spec 20261211-1911-canvas-frame-style-icon-frame D2
        ['edge-start-arrow', 'edge-end-arrow', 'edge-reverse'],
        ['edge-route', 'edge-bend', 'edge-style', 'edge-width', 'edge-color'],
        ['edge-label'],
        ['rename', 'to-frame', 'frame-unicon'],            // D4 フレームにする・D5 アイコンを外す
        ['open', 'open-tab', 'open-side'],
        Object.keys(ALIGN_FLOAT_OPS),                      // 2026-12-15: 左揃え・左右中央揃え・右揃え・上揃え・上下中央揃え・下揃え
        Object.keys(DISTRIBUTE_FLOAT_OPS),                 // 2026-12-15: 左右に等間隔・上下に等間隔
        ['front', 'forward', 'backward', 'back', 'layer'], // spec 20261212-1730 D3: 1 つ前へ / 1 つ後ろへは最前面 / 最背面の間
        ['delete'],
        ['more']
    ];
    /**
     * spec 20261212-1730-canvas-zorder-step-frame-fill D3: 重なり順の操作（ヘッダーの toolbar・浮くパネル・右クリック・キーで同じ並び・同じ関数 — runZOrder。
     * 一覧は正典 CanvasModel.Z_ORDER_OPS — MCP の order も同じ）
     */
    var Z_OPS = M.Z_ORDER_OPS;
    /** 1 つだけを選んでいるときの操作（名前・開く・ラベルは 1 つのもの — 複数を選んだら出さない） */
    var FLOAT_SINGLE_OPS = { rename: 1, open: 1, 'open-tab': 1, 'open-side': 1, 'edge-label': 1 };
    /** 中身を変えない操作（読み取り専用の canvas でも出す — リンクカード・ファイルのカードを開く） */
    var FLOAT_READONLY_OPS = { open: 1, 'open-tab': 1, 'open-side': 1 };
    /** カードを開く操作（spec 20261211-0047-canvas-sidepanel-open D1 — 右クリックの縦のメニューにも浮くパネルと同じ並びで出す: openMenuEntries） */
    var OPEN_OPS = ['open', 'open-tab', 'open-side'];
    /**
     * 押すと選択肢（色・線の形・線の種類・太さ・線の色・移す先のレイヤー）を出すボタン。spec 20261207-1142-canvas-shapes-uml: 図形の形
     * （D6 — 分類つきで全部）・始点 / 終点の矢じりの形（D5 — なし・矢印・白抜きの三角・白抜きのひし形・塗りのひし形）も
     */
    var FLOAT_POPOVERS = { color: 1, 'edge-route': 1, 'edge-style': 1, 'edge-width': 1, 'edge-color': 1, layer: 1, shape: 1, 'edge-start-arrow': 1, 'edge-end-arrow': 1, more: 1,
        // spec 20261211-1911-canvas-frame-style-icon-frame D2: フレームの角（角丸 / 直角）・色（まとめて・線・中）・線の種類（破線 / 実線）
        'frame-corner': 1, 'frame-color': 1, 'frame-line': 1 };
    // spec 20261211-1925-canvas-line-bend-points D2: 線の形の決め方（自動 / 手動）も選択肢
    FLOAT_POPOVERS['edge-bend'] = 1;
    /**
     * spec 20261211-1911-canvas-frame-style-icon-frame D2: フレームの色の選択肢の 3 つ（まとめて = color・線 = stroke・中 = fill）。どれにも付箋と
     * 同じ色（spec 20261212-1730-canvas-zorder-step-frame-fill D4: 付箋の色の選択肢と同じパレットの全部 — NOTES_COLOR_PALETTE の 20 色・同じ並び:
     * CanvasRender.palette — frameColorGroups）を出す（透明は線と中だけ）
     */
    var FRAME_COLOR_PARTS = ['color', 'stroke', 'fill'];
    /**
     * D4: 「フレームにする」でアイコンの画像（host が読んで data URL で返す — canvasExportImages。webview は画像の画素を読めない: 別 origin）と
     * いちばん多い色を待つ上限（過ぎたら・読めなければ既定の色で作る）
     */
    var ICON_FRAME_COLOR_TIMEOUT_MS = 3000;
    /** 選んだものを画像に（spec 20261208-1211-canvas-selection-image）: まわりの余白（world px）・倍率・長い辺の上限（px）・画像を待つ時間 */
    var EXPORT_PAD = 16;
    var EXPORT_SCALE = 2;
    var EXPORT_MAX_SIDE = 8192;
    var EXPORT_IMAGES_TIMEOUT_MS = 15000;
    /**
     * spec 20261213-2155-canvas-export-whole D6: PDF の 1 ページの長い辺の上限（CSS px — 200 インチ = 14400pt。PDF の読み手の多くが開ける上限 —
     * host の pdf-export-core の SVG_PDF_MAX_SIDE_PX と同じ値: 同じことを test/unit/canvas-selection-image-host.spec.ts の CEW-AC-3 が確かめる）。
     * 超える絵はページを縮める（SVG のままなので粗くならない — 知らせる）
     */
    var EXPORT_PDF_MAX_SIDE = 19200;
    /** PDF が作れなかった知らせ（Chrome / Edge が無い — 設定の案内つき・作れない・時間切れ）を出しておく時間（読んで直す — D12） */
    var EXPORT_ERROR_NOTICE_MS = 12000;
    /** webview のクリップボードへ書くのを待つ時間（終わらなければ host の道具に回す） */
    var EXPORT_CLIPBOARD_TIMEOUT_MS = 8000;
    /** host から受ける埋め込み画像の data URL の形（base64 の文字だけ — SVG に属性のまま入れる） */
    var EXPORT_DATA_URL_RE = /^data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/]*={0,2}$/i;
    /** 図形の一覧からドラッグして置くとき、押した所から画面でこれだけ動いたらドラッグ（それまではクリック — 画面の真ん中に置く） */
    var PALETTE_DRAG_THRESHOLD = 4;
    /**
     * D4: アイコンの一覧に一度に描く見本の数（数千件でも描くのを待たせない — 残りは検索欄・集で絞る。「リンクを置く」の
     * LINK_PICKER_MAX_ROWS と同じ考え方）
     */
    var ICON_PANEL_MAX_TILES = 240;
    /** 受け取るアイコンの上限（host の ICON_MAX_TOTAL と同じ） */
    var ICONS_MAX = 20000;
    /**
     * 覚えておく見本の画像の上限（data URL の文字数の合計・件数 — 古く使ったものから捨てる。描く見本 240 × よくあるアイコン 5〜50KB の
     * 数回分。捨てた見本は次に描いたときに頼み直す）
     */
    var ICON_THUMB_CACHE_MAX_CHARS = 24 * 1024 * 1024;
    var ICON_THUMB_CACHE_MAX_ITEMS = 4000;
    /**
     * 実行中の箱を動かして離したとき、生存線の点線に吸い付く距離（画面の px — spec 20261207-1142-canvas-shapes-uml D4。正典 CanvasModel.ACTIVATION_SNAP_PX —
     * 画面は倍率で割る: activationSnapTol）
     */
    var ACTIVATION_SNAP_PX = M.ACTIVATION_SNAP_PX;
    /**
     * 生存線の点線の当たる所の幅（画面の px — 倍率によらず一定。canvas.css の .canvas-lifeline-hit と同じ値）。生存線で見えている所の判定
     * （itemCoversPoint — 線の端・候補・ロックの覆い）もこの幅
     */
    var LIFELINE_HIT_PX = 16;
    /** 線の形（CanvasModel.EDGE_ROUTES）の icon（ICONS のキー — 浮くパネル・右クリックのメニュー） */
    var ROUTE_ICONS = { straight: 'routeStraight', elbow: 'routeElbow', curve: 'routeCurve' };
    /** 選んだものとパネルの間（画面の px）。1 つの item を選んでいる = 上下の青丸（枠から 16px 外・半径 7px）を隠さない間 */
    var FLOAT_PANEL_GAP_HANDLES = 30;
    var FLOAT_PANEL_GAP = 10;
    /** パネルと viewport の縁の間（画面の px） */
    var FLOAT_PANEL_MARGIN = 8;
    /** 矢印のラベル（線の真ん中の 6px 上に 12px の文字）の上端の、線の真ん中からの高さ（world px） */
    var EDGE_LABEL_RISE = 20;

    var S = null; // 状態（init で作る）

    function msg(key, fallback) {
        return (S && S.messages && S.messages[key]) || fallback;
    }

    function el(tag, cls, attrs) {
        var e = document.createElement(tag);
        if (cls) { e.className = cls; }
        if (attrs) { for (var k in attrs) { e.setAttribute(k, attrs[k]); } }
        return e;
    }

    /**
     * icon（Lucide の outline と同じ描き方: 24 の枠・線 2・丸い端。線の太さは CSS で 1.75 — docs/design/modern-2026.md §5.5）。
     * [tag, attrs] の並び。canvas-icon-fill は「選んだもの」を薄く塗る（重なり順の icon で、動くのがどちらの四角かを示す）
     */
    var ICONS = {
        // 重なり順: 重なった四角。塗った方（= 選んだもの）が手前 / 奥（⤒ ⤓ の上下の矢印は「上へ・下へ」に見えるので使わない）。spec
        // 20261212-1730-canvas-zorder-step-frame-fill D3: 最前面 / 最背面 = 3 枚（ほかの 2 枚の上 / 下 — 全部を越える。Lucide の bring-to-front /
        // send-to-back）、1 つ前へ / 1 つ後ろへ = 2 枚（1 枚だけを越える — 今までの最前面 / 最背面の icon）
        front: [
            ['path', { d: 'M4 10a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2' }],
            ['path', { d: 'M14 20a2 2 0 0 0 2 2h4a2 2 0 0 0 2-2v-4a2 2 0 0 0-2-2' }],
            ['rect', { x: '8', y: '8', width: '8', height: '8', rx: '2', 'class': 'canvas-icon-fill' }]
        ],
        forward: [
            ['path', { d: 'M10 14H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v5' }],
            ['rect', { x: '10', y: '10', width: '11', height: '11', rx: '2', 'class': 'canvas-icon-fill' }]
        ],
        backward: [
            ['path', { d: 'M10 14H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v5h-2a2 2 0 0 0-2 2z', 'class': 'canvas-icon-fill canvas-icon-nostroke' }],
            ['path', { d: 'M10 14H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v5' }],
            ['rect', { x: '10', y: '10', width: '11', height: '11', rx: '2' }]
        ],
        back: [
            ['path', { d: 'M10 7h5a2 2 0 0 1 2 2v5h-1a2 2 0 0 0-2 2v1H9a2 2 0 0 1-2-2v-5h1a2 2 0 0 0 2-2z', 'class': 'canvas-icon-fill canvas-icon-nostroke' }],
            ['path', { d: 'M10 7h5a2 2 0 0 1 2 2v5' }],
            ['path', { d: 'M14 17H9a2 2 0 0 1-2-2v-5' }],
            ['rect', { x: '2', y: '2', width: '8', height: '8', rx: '2' }],
            ['rect', { x: '14', y: '14', width: '8', height: '8', rx: '2' }]
        ],
        // 矢印の端: 始点（左）/ 終点（右）の矢じり・向きを反対に（Lucide arrow-left-right）
        startArrow: [['path', { d: 'M4 12h16' }], ['path', { d: 'M9 7l-5 5 5 5' }]],
        endArrow: [['path', { d: 'M4 12h16' }], ['path', { d: 'M15 7l5 5-5 5' }]],
        reverse: [['path', { d: 'M8 3 4 7l4 4' }], ['path', { d: 'M4 7h16' }], ['path', { d: 'm16 21 4-4-4-4' }], ['path', { d: 'M20 17H4' }]],
        // つなぐ先の候補（Lucide sticky-note / type / square / circle / diamond）。spec 20261208-1213-canvas-empty-context-insert D3: 付箋は
        // 付箋の既定の黄色で塗り（canvas.css の .canvas-icon-sticky — token --fr-color-canvas-sticky）、右下の角を折った形（Lucide sticky-note を
        // 上下に返したもの。折った所は線の色を薄く重ねる）— 枠だけの四角（rect）と見分ける。ツールバー・つなぐ候補・右クリックのメニューで同じ
        sticky: [['path', { d: 'M15.5 21H5a2 2 0 0 1-2-2V5c0-1.1.9-2 2-2h14a2 2 0 0 1 2 2v10.5L15.5 21Z', 'class': 'canvas-icon-sticky' }],
            ['path', { d: 'M15 21v-4a2 2 0 0 1 2-2h4', 'class': 'canvas-icon-sticky-fold' }]],
        text: [['path', { d: 'M4 7V4h16v3' }], ['path', { d: 'M9 20h6' }], ['path', { d: 'M12 4v16' }]],
        rect: [['rect', { x: '3', y: '3', width: '18', height: '18', rx: '2' }]],
        ellipse: [['circle', { cx: '12', cy: '12', r: '10' }]],
        diamond: [['path', { d: 'M2.7 10.3a2.41 2.41 0 0 0 0 3.41l7.59 7.59a2.41 2.41 0 0 0 3.41 0l7.59-7.59a2.41 2.41 0 0 0 0-3.41l-7.59-7.59a2.41 2.41 0 0 0-3.41 0Z' }]],
        // round2 D6: つなぐ先の「リンクを置く」「画像」「ファイル」（Lucide link / image / paperclip）
        link: [['path', { d: 'M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71' }], ['path', { d: 'M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71' }]],
        image: [['rect', { x: '3', y: '3', width: '18', height: '18', rx: '2' }], ['circle', { cx: '9', cy: '9', r: '2' }], ['path', { d: 'm21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21' }]],
        file: [['path', { d: 'm21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48' }]],
        // round2 D4: 線の種類（実線・破線・点線の 3 本）・ラベル・削除
        lineStyle: [['path', { d: 'M3 6h18' }], ['path', { d: 'M3 12h4' }], ['path', { d: 'M10 12h4' }], ['path', { d: 'M17 12h4' }],
            ['path', { d: 'M3 18h.01' }], ['path', { d: 'M8 18h.01' }], ['path', { d: 'M13 18h.01' }], ['path', { d: 'M18 18h.01' }]],
        label: [['path', { d: 'M12 20h9' }], ['path', { d: 'M16.38 3.62a1 1 0 0 1 3 3L7.37 18.64a2 2 0 0 1-.86.5l-2.87.84a.5.5 0 0 1-.62-.62l.84-2.87a2 2 0 0 1 .5-.86Z' }]],
        trash: [['path', { d: 'M3 6h18' }], ['path', { d: 'M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6' }], ['path', { d: 'M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2' }]],
        // round2 D14: 浮くパネルの線の太さ（細い → 太い の 3 本 — 線ごとの太さが CSS の 1.75 より強い）・開く（Lucide arrow-up-right）・
        // 新しいタブで開く（Lucide app-window）
        lineWidth: [['path', { d: 'M3 5h18', 'stroke-width': '1' }], ['path', { d: 'M3 12h18', 'stroke-width': '2' }], ['path', { d: 'M3 19h18', 'stroke-width': '3.5' }]],
        open: [['path', { d: 'M7 7h10v10' }], ['path', { d: 'M7 17 17 7' }]],
        openTab: [['rect', { x: '2', y: '4', width: '20', height: '16', rx: '2' }], ['path', { d: 'M10 4v4' }], ['path', { d: 'M2 8h20' }], ['path', { d: 'M6 4v4' }]],
        // spec 20261211-0047-canvas-sidepanel-open D1: サイドパネルで開く（Lucide panel-right — 右のサイドパネル）
        openSide: [['rect', { x: '3', y: '3', width: '18', height: '18', rx: '2' }], ['path', { d: 'M15 3v18' }]],
        // spec 20261207-1140-canvas-lines: ツールバーの「線」（両端に点のある線）・候補の「線だけ」（先の空いた線）・線の形（直線・折れ線・曲線）
        lineTool: [['circle', { cx: '5', cy: '19', r: '2' }], ['path', { d: 'm6.5 17.5 11-11' }], ['circle', { cx: '19', cy: '5', r: '2' }]],
        // フレーム（Lucide square-dashed — 点線の四角。ツールバー・右クリックのメニューで同じ icon）
        frame: [['path', { d: 'M5 3a2 2 0 0 0-2 2' }], ['path', { d: 'M19 3a2 2 0 0 1 2 2' }], ['path', { d: 'M21 19a2 2 0 0 1-2 2' }], ['path', { d: 'M5 21a2 2 0 0 1-2-2' }],
            ['path', { d: 'M9 3h1' }], ['path', { d: 'M9 21h1' }], ['path', { d: 'M14 3h1' }], ['path', { d: 'M14 21h1' }], ['path', { d: 'M3 9v1' }], ['path', { d: 'M21 9v1' }],
            ['path', { d: 'M3 14v1' }], ['path', { d: 'M21 14v1' }]],
        line: [['path', { d: 'M4 20 15.5 8.5' }], ['circle', { cx: '18', cy: '6', r: '3' }]],
        routeStraight: [['path', { d: 'M4 20 20 4' }]],
        routeElbow: [['path', { d: 'M4 19h8V5h8' }]],
        routeCurve: [['path', { d: 'M4 19c9 0 7-14 16-14' }]],
        // spec 20261211-1925-canvas-line-bend-points D2: 線の形の決め方 — 自動（ひとりでに引く線と小さな A）・手動（曲がり点の丸を持つ線）
        bendAuto: [['path', { d: 'M3 19c7 0 6-12 14-12' }], ['path', { d: 'M15 21l3-7 3 7' }], ['path', { d: 'M16.2 18.5h3.6' }]],
        bendManual: [['path', { d: 'M4 20 11 8l9-3' }], ['circle', { cx: '11', cy: '8', r: '2.5', 'class': 'canvas-icon-fill' }]],
        // spec 20261207-1141-canvas-layers: レイヤー（Lucide layers）・表示 / 非表示（eye / eye-off）・ロック（lock / lock-open）・足す（plus）・
        // 閉じる（x）
        layers: [['path', { d: 'M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z' }],
            ['path', { d: 'm22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65' }], ['path', { d: 'm22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65' }]],
        eye: [['path', { d: 'M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0' }], ['circle', { cx: '12', cy: '12', r: '3' }]],
        eyeOff: [['path', { d: 'M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49' }],
            ['path', { d: 'M14.084 14.158a3 3 0 0 1-4.242-4.242' }],
            ['path', { d: 'M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143' }], ['path', { d: 'm2 2 20 20' }]],
        lock: [['rect', { x: '3', y: '11', width: '18', height: '11', rx: '2', ry: '2' }], ['path', { d: 'M7 11V7a5 5 0 0 1 10 0v4' }]],
        lockOpen: [['rect', { x: '3', y: '11', width: '18', height: '11', rx: '2', ry: '2' }], ['path', { d: 'M7 11V7a5 5 0 0 1 9.9-1' }]],
        plus: [['path', { d: 'M5 12h14' }], ['path', { d: 'M12 5v14' }]],
        close: [['path', { d: 'M18 6 6 18' }], ['path', { d: 'm6 6 12 12' }]],
        // spec 20261207-1142-canvas-shapes-uml D2: 図形の一覧（ツールバーの開け閉め・つなぐ候補の「図形…」— Lucide shapes）
        shapes: [['path', { d: 'M8.3 10a.7.7 0 0 1-.626-1.079L11.4 3a.7.7 0 0 1 1.198-.043L16.3 8.9a.7.7 0 0 1-.572 1.1Z' }],
            ['rect', { x: '3', y: '14', width: '7', height: '7', rx: '1' }], ['circle', { cx: '17.5', cy: '17.5', r: '3.5' }]],
        // spec 20261208-1211-canvas-selection-image: 画像としてコピー（Lucide copy）・画像として保存（download）・浮くパネルの「…」（ellipsis）
        copyImage: [['rect', { x: '8', y: '8', width: '14', height: '14', rx: '2', ry: '2' }], ['path', { d: 'M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2' }]],
        saveImage: [['path', { d: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4' }], ['path', { d: 'm7 10 5 5 5-5' }], ['path', { d: 'M12 15V3' }]],
        more: [['circle', { cx: '12', cy: '12', r: '1' }], ['circle', { cx: '19', cy: '12', r: '1' }], ['circle', { cx: '5', cy: '12', r: '1' }]],
        // spec 20261213-2155-canvas-export-whole D1: ツールバーの「書き出し」（Lucide share — 箱から上へ出る矢印）・「PDF として保存…」（Lucide file-text）
        exportMenu: [['path', { d: 'M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8' }], ['path', { d: 'm16 6-4-4-4 4' }], ['path', { d: 'M12 2v13' }]],
        pdf: [['path', { d: 'M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z' }], ['path', { d: 'M14 2v4a2 2 0 0 0 2 2h4' }],
            ['path', { d: 'M10 9H8' }], ['path', { d: 'M16 13H8' }], ['path', { d: 'M16 17H8' }]],
        // spec 20261211-1911-canvas-frame-style-icon-frame: フレームの角（角丸 / 直角の四角）・アイコンを外す（Lucide image-off）・フレームにする
        // （四角の枠と、左上の角の小さな塗った四角 — 角のアイコンの形）・色の「元に戻す」（Lucide rotate-ccw）
        cornerRound: [['rect', { x: '4', y: '4', width: '16', height: '16', rx: '5' }]],
        cornerSquare: [['path', { d: 'M4 4h16v16H4z' }]],
        unicon: [['path', { d: 'M2 2l20 20' }], ['path', { d: 'M10.41 10.41a2 2 0 1 1-2.83-2.83' }], ['path', { d: 'M13.5 13.5 6 21' }], ['path', { d: 'M18 12l3 3' }],
            ['path', { d: 'M3.59 3.59A1.99 1.99 0 0 0 3 5v14a2 2 0 0 0 2 2h14c.55 0 1.05-.22 1.41-.59' }], ['path', { d: 'M21 15V5a2 2 0 0 0-2-2H9' }]],
        toFrame: [['path', { d: 'M3 3h18v18H3z' }], ['path', { d: 'M3 3h7v7H3z', 'class': 'canvas-icon-fill' }]],
        colorReset: [['path', { d: 'M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8' }], ['path', { d: 'M3 3v5h5' }]],
        // 2026-12-15: 揃える（浮くパネル — Lucide align-start-vertical / align-center-vertical / align-end-vertical / align-start-horizontal /
        // align-center-horizontal / align-end-horizontal: そろえる辺・真ん中の線と、長さの違う 2 つの箱）・等間隔（Lucide align-horizontal-space-around /
        // align-vertical-space-around: 両側の線と、間の箱）
        alignLeft: [['rect', { x: '6', y: '14', width: '9', height: '6', rx: '2' }], ['rect', { x: '6', y: '4', width: '16', height: '6', rx: '2' }], ['path', { d: 'M2 2v20' }]],
        alignHCenter: [['path', { d: 'M12 2v20' }], ['path', { d: 'M8 10H4a2 2 0 0 1-2-2V6c0-1.1.9-2 2-2h4' }], ['path', { d: 'M16 10h4a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2h-4' }],
            ['path', { d: 'M8 20H7a2 2 0 0 1-2-2v-2c0-1.1.9-2 2-2h1' }], ['path', { d: 'M16 14h1a2 2 0 0 1 2 2v2a2 2 0 0 1-2 2h-1' }]],
        alignRight: [['rect', { x: '2', y: '4', width: '16', height: '6', rx: '2' }], ['rect', { x: '9', y: '14', width: '9', height: '6', rx: '2' }], ['path', { d: 'M22 22V2' }]],
        alignTop: [['rect', { x: '4', y: '6', width: '6', height: '16', rx: '2' }], ['rect', { x: '14', y: '6', width: '6', height: '9', rx: '2' }], ['path', { d: 'M22 2H2' }]],
        alignVCenter: [['path', { d: 'M2 12h20' }], ['path', { d: 'M10 16v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-4' }], ['path', { d: 'M10 8V4a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v4' }],
            ['path', { d: 'M20 16v1a2 2 0 0 1-2 2h-2a2 2 0 0 1-2-2v-1' }], ['path', { d: 'M14 8V7c0-1.1.9-2 2-2h2a2 2 0 0 1 2 2v1' }]],
        alignBottom: [['rect', { x: '4', y: '2', width: '6', height: '16', rx: '2' }], ['rect', { x: '14', y: '9', width: '6', height: '9', rx: '2' }], ['path', { d: 'M22 22H2' }]],
        distributeH: [['rect', { x: '9', y: '7', width: '6', height: '10', rx: '2' }], ['path', { d: 'M4 22V2' }], ['path', { d: 'M20 22V2' }]],
        distributeV: [['rect', { x: '7', y: '9', width: '10', height: '6', rx: '2' }], ['path', { d: 'M22 20H2' }], ['path', { d: 'M22 4H2' }]],
        // 右クリックの「色…」（Lucide palette）
        palette: [['circle', { cx: '13.5', cy: '6.5', r: '.5' }], ['circle', { cx: '17.5', cy: '10.5', r: '.5' }], ['circle', { cx: '8.5', cy: '7.5', r: '.5' }],
            ['circle', { cx: '6.5', cy: '12.5', r: '.5' }],
            ['path', { d: 'M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.93 0 1.65-.75 1.65-1.69 0-.44-.18-.84-.44-1.13-.29-.29-.44-.65-.44-1.13a1.64 1.64 0 0 1 1.67-1.67h2c3.05 0 5.55-2.5 5.55-5.55C21.97 6.01 17.46 2 12 2z' }]]
    };

    function iconEl(name) {
        var svg = R.svgEl('svg', {
            'class': 'canvas-icon canvas-icon--' + name, viewBox: '0 0 24 24', width: '16', height: '16', fill: 'none',
            stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
            'aria-hidden': 'true', focusable: 'false'
        });
        (ICONS[name] || []).forEach(function (p) { svg.appendChild(R.svgEl(p[0], p[1])); });
        return svg;
    }

    // ── DOM の組み立て ──

    function buildDom(container) {
        container.classList.add('canvas-root');
        container.setAttribute('tabindex', '0');
        while (container.firstChild) { container.removeChild(container.firstChild); }

        var toolbar = el('div', 'canvas-toolbar', { role: 'toolbar' });
        function btn(action, label, title, extra) {
            var b = el('button', 'canvas-tool-btn', { type: 'button', 'data-canvas-action': action, title: title });
            if (extra) { for (var k in extra) { b.setAttribute(k, extra[k]); } }
            b.textContent = label;
            toolbar.appendChild(b);
            return b;
        }
        /** icon のボタン（名前は title と aria-label — 文字の glyph が無いので読み上げにも名前を渡す） */
        function iconBtn(action, iconName, title, extra) {
            var b = btn(action, '', title, extra);
            b.classList.add('canvas-tool-btn--icon');
            b.setAttribute('aria-label', title);
            b.appendChild(iconEl(iconName));
            return b;
        }
        function sep() { toolbar.appendChild(el('span', 'canvas-tool-sep')); }
        // spec 20261207-1142-canvas-shapes-uml D2: 左の図形の一覧の開け閉め（押した状態 = 開いている。読み取り専用では置けないので押せない）。
        // ツールバーの一番左（2026-12-13 ユーザー依頼 — 開く一覧が左にあるので、その真上に）
        iconBtn('shapes', 'shapes', msg('canvasShapes', 'Shapes'), { 'data-edit': '1', 'aria-pressed': 'false' });
        // spec 20261208-1213-canvas-empty-context-insert D3: 付箋・テキスト・四角・丸・ひし形はつなぐ候補・右クリックのメニューと同じ icon
        // （ICONS — 付箋は黄色の塗りと折った角、四角は枠だけ。▢ と □ の文字では見分けがつかなかった）
        iconBtn('add-sticky', 'sticky', msg('canvasAddSticky', 'Sticky note'), { 'data-edit': '1' });
        iconBtn('add-text', 'text', msg('canvasAddText', 'Text'), { 'data-edit': '1' });
        iconBtn('add-shape', 'rect', msg('canvasAddRect', 'Rectangle'), { 'data-shape': 'rect', 'data-edit': '1' });
        iconBtn('add-shape', 'ellipse', msg('canvasAddEllipse', 'Ellipse'), { 'data-shape': 'ellipse', 'data-edit': '1' });
        iconBtn('add-shape', 'diamond', msg('canvasAddDiamond', 'Diamond'), { 'data-shape': 'diamond', 'data-edit': '1' });
        iconBtn('add-frame', 'frame', msg('canvasAddFrame', 'Frame'), { 'data-edit': '1' });
        btn('add-image', '🖼', msg('canvasAddImage', 'Image'), { 'data-edit': '1' });
        btn('add-file', '📎', msg('canvasAddFile', 'File'), { 'data-edit': '1' });
        // spec 20261207-1140-canvas-lines D4: 線を引くモード（L キーでも。押した状態 = aria-pressed）
        iconBtn('line-tool', 'lineTool', msg('canvasLineTool', 'Line (L)'), { 'data-edit': '1', 'aria-pressed': 'false' });
        sep();
        var colorBtn = btn('color', '●', msg('canvasColor', 'Color'), { 'data-edit': '1' });
        // 選んだ item の重なり順（選んでいない・もう一番手前 / 奥なら押せない — updateToolbar）。spec 20261212-1730-canvas-zorder-step-frame-fill D3:
        // 1 つ前へ / 1 つ後ろへ（重なっているものを越えられなければ押せない）。2026-12-13 の改め 2: フレームだけを選んでいるときは出さない
        Z_OPS.forEach(function (op) { var v = zOrderView(op); iconBtn(op, v.icon, v.label, { 'data-edit': '1' }); });
        btn('delete', '✕', msg('canvasDelete', 'Delete'), { 'data-edit': '1' });
        sep();
        // 選んだ矢印の始点・終点の矢じり（押した状態 = aria-pressed）と向き（矢印を選んでいないと押せない）
        iconBtn('edge-start-arrow', 'startArrow', msg('canvasEdgeStartArrow', 'Arrowhead at start'), { 'data-edit': '1', 'aria-pressed': 'false' });
        iconBtn('edge-end-arrow', 'endArrow', msg('canvasEdgeEndArrow', 'Arrowhead at end'), { 'data-edit': '1', 'aria-pressed': 'false' });
        iconBtn('edge-reverse', 'reverse', msg('canvasEdgeReverse', 'Reverse direction'), { 'data-edit': '1' });
        // round2 D4: 選んだ矢印の線の種類・太さ（押すと選択肢 — 矢印を選んでいないと押せない）
        iconBtn('edge-style', 'lineStyle', msg('canvasEdgeLineStyle', 'Line style'), { 'data-edit': '1', 'aria-haspopup': 'true', 'aria-expanded': 'false' });
        sep();
        btn('undo', '↶', msg('canvasUndo', 'Undo'), { 'data-edit': '1' });
        btn('redo', '↷', msg('canvasRedo', 'Redo'), { 'data-edit': '1' });
        sep();
        // spec 20261207-1141-canvas-layers D2: 右のレイヤーの一覧の開け閉め（押した状態 = 開いている。読み取り専用でも見られる）
        iconBtn('layers', 'layers', msg('canvasLayers', 'Layers'), { 'aria-pressed': 'false' });
        btn('zoom-out', '−', msg('canvasZoomOut', 'Zoom out'));
        var zoomLabel = btn('zoom-reset', '100%', msg('canvasZoomReset', 'Reset zoom'));
        zoomLabel.classList.add('canvas-zoom-label');
        btn('zoom-in', '+', msg('canvasZoomIn', 'Zoom in'));
        btn('fit', '⤢', msg('canvasFit', 'Fit to screen'));
        sep();
        // spec 20261213-2155-canvas-export-whole D1: 書き出し（キャンバス全体を画像としてコピー・画像として保存…・PDF として保存… のメニュー —
        // openExportMenu）。読み取り専用でも押せる（data-edit を付けない — 書き出すだけ）。見えているレイヤーに何も無いと押せない（updateToolbar）
        var exportBtn = iconBtn('export', 'exportMenu', msg('canvasExport', 'Export'), { 'aria-haspopup': 'menu', 'aria-expanded': 'false' });

        var palettePop = el('div', 'canvas-color-popover');
        palettePop.hidden = true;
        R.palette().forEach(function (p) {
            var sw = el('button', 'canvas-color-swatch', { type: 'button', 'data-color': p.name, title: p.name });
            sw.style.background = p.hex;
            palettePop.appendChild(sw);
        });
        toolbar.appendChild(palettePop);

        // round2 D4: 線の種類・太さの選択肢（ツールバーの「線の種類」— 右クリックのメニューと同じ選択肢）
        var edgeStylePop = el('div', 'canvas-edge-style-popover', { role: 'group', 'aria-label': msg('canvasEdgeLineStyle', 'Line style') });
        edgeStylePop.hidden = true;
        edgeStrokeChoices().forEach(function (o) {
            var b = el('button', 'canvas-edge-style-option', {
                type: 'button', 'data-edge-key': o.key, 'data-edge-value': o.value, title: o.label, 'aria-label': o.label, 'aria-pressed': 'false'
            });
            b.appendChild(strokePreview(o.key, o.value));
            edgeStylePop.appendChild(b);
        });
        toolbar.appendChild(edgeStylePop);

        var fileInput = el('input', 'canvas-file-input', { type: 'file', accept: 'image/*', multiple: '' });
        fileInput.hidden = true;
        toolbar.appendChild(fileInput);
        // 「ファイル」ボタンの選択（round2 D1 — どんなファイルでも。画像は今までどおり画像の item、ほかはファイルのカード）
        var anyFileInput = el('input', 'canvas-any-file-input', { type: 'file', multiple: '' });
        anyFileInput.hidden = true;
        toolbar.appendChild(anyFileInput);

        var banner = el('div', 'canvas-banner');
        banner.hidden = true;
        var notice = el('div', 'canvas-notice');
        notice.hidden = true;

        var viewport = el('div', 'canvas-viewport');
        var world = el('div', 'canvas-world');
        var itemsLayer = el('div', 'canvas-items');
        var svg = R.svgEl('svg', { 'class': 'canvas-edges', width: '1', height: '1' });
        var defs = R.svgEl('defs');
        var marker = R.svgEl('marker', { id: 'canvas-arrow', viewBox: '0 0 10 10', refX: '9', refY: '5', markerWidth: '8', markerHeight: '8', orient: 'auto-start-reverse' });
        marker.appendChild(R.svgEl('path', { d: 'M0,0 L10,5 L0,10 z', 'class': 'canvas-arrow-head' }));
        defs.appendChild(marker);
        svg.appendChild(defs);
        var edgesGroup = R.svgEl('g', { 'class': 'canvas-edges-group' });
        svg.appendChild(edgesGroup);
        // 仮の線はどのレイヤーの item よりも手前の svg に（spec 20261207-1141-canvas-layers — 線の svg はレイヤーごと: edgeGroups）
        var guides = R.svgEl('svg', { 'class': 'canvas-guides', width: '1', height: '1' });
        var tempLine = R.svgEl('path', { 'class': 'canvas-edge-temp', d: '' });
        guides.appendChild(tempLine);
        // spec 20261208-1204-canvas-shift-straighten D1: Shift で動かして線が縦（v — x をそろえた）/ 横（h — y をそろえた）に吸い付いている
        // 間の補助線（showSnapGuides）
        var snapGuideV = R.svgEl('line', { 'class': 'canvas-snap-guide canvas-snap-guide--v', display: 'none' });
        var snapGuideH = R.svgEl('line', { 'class': 'canvas-snap-guide canvas-snap-guide--h', display: 'none' });
        guides.appendChild(snapGuideV);
        guides.appendChild(snapGuideH);
        // spec 20261211-1333-canvas-line-to-line D2 / D6: 線の端を別の線に近づけている間、付く所に出す小さな丸（markConnectTarget）
        var lineSnapDot = R.svgEl('circle', { 'class': 'canvas-line-snap-dot', r: String(LINE_SNAP_DOT_PX), display: 'none' });
        guides.appendChild(lineSnapDot);
        var overlay = el('div', 'canvas-overlay');
        world.appendChild(itemsLayer);
        world.appendChild(svg);
        world.appendChild(guides);
        world.appendChild(overlay);
        viewport.appendChild(world);
        var rubber = el('div', 'canvas-rubber');
        rubber.hidden = true;
        viewport.appendChild(rubber);

        // spec 20261207-1141-canvas-layers D2: 右のレイヤーの一覧（開け閉め — ツールバーの「レイヤー」・一覧の ×）。行は renderLayersPanel
        var layersPanel = el('div', 'canvas-layers', { role: 'region', 'aria-label': msg('canvasLayers', 'Layers') });
        layersPanel.hidden = true;
        var layersHeader = el('div', 'canvas-layers-header');
        var layersTitle = el('span', 'canvas-layers-title');
        layersTitle.textContent = msg('canvasLayers', 'Layers');
        layersHeader.appendChild(layersTitle);
        [['add', 'plus', msg('canvasLayerAdd', 'Add layer')], ['close', 'close', msg('canvasLayersClose', 'Close the layer list')]].forEach(function (x) {
            var hb = el('button', 'canvas-layers-btn canvas-layers-btn--' + x[0], { type: 'button', 'data-layer-action': x[0], title: x[2], 'aria-label': x[2] });
            hb.appendChild(iconEl(x[1]));
            layersHeader.appendChild(hb);
        });
        var layersList = el('ul', 'canvas-layers-list', { 'aria-label': msg('canvasLayers', 'Layers') });
        var layersDrop = el('div', 'canvas-layers-drop');
        layersDrop.hidden = true;
        layersPanel.appendChild(layersHeader);
        layersPanel.appendChild(layersList);
        layersPanel.appendChild(layersDrop);
        // spec 20261207-1142-canvas-shapes-uml D2: 左の図形の一覧（分類ごと・検索欄。開け閉め — ツールバーの「図形」・一覧の ×）。
        // 見本のボタンは buildShapesPanel（分類・形の並びは正典 CanvasModel.SHAPE_GROUPS）
        var shapesPanel = el('div', 'canvas-shapes', { role: 'region', 'aria-label': msg('canvasShapes', 'Shapes') });
        shapesPanel.hidden = true;
        var body = el('div', 'canvas-body');
        body.appendChild(shapesPanel);
        body.appendChild(viewport);
        body.appendChild(layersPanel);

        var minimap = el('div', 'canvas-minimap');
        var miniCanvas = el('canvas', 'canvas-minimap-canvas', { width: '180', height: '120' });
        minimap.appendChild(miniCanvas);

        // round2 D14: 浮くパネル（選んだものでできる操作だけ — updateFloatPanel）。ヘッダーの toolbar の次に置く（Tab の順で
        // ヘッダーの toolbar の後）。中の選択肢（色・線の種類・太さ・線の色）はパネルの子（floatPop — 押しても focus を取らない範囲）
        var floatPanel = el('div', 'canvas-float-panel', {
            role: 'toolbar', 'aria-label': msg('canvasFloatPanelLabel', 'Selection actions'), 'aria-orientation': 'horizontal'
        });
        floatPanel.hidden = true;
        var floatPop = el('div', 'canvas-float-pop', { role: 'group' });
        floatPop.hidden = true;
        floatPanel.appendChild(floatPop);

        container.appendChild(toolbar);
        container.appendChild(floatPanel);
        container.appendChild(banner);
        container.appendChild(body);
        container.appendChild(minimap);
        container.appendChild(notice);
        // spec 20261208-1200-canvas-type-to-edit: 選んだまま書き始める受け口（root の shadow の中 — 作れなければ null: 文字のキーで書き始めるのは
        // root の keydown のまま。IME は働かない）
        var typeRx = buildTypeReceiver(container);

        return {
            typeReceiver: typeRx ? typeRx.el : null, typeShadow: typeRx ? typeRx.shadow : null,
            root: container, toolbar: toolbar, colorBtn: colorBtn, exportBtn: exportBtn, palettePop: palettePop, fileInput: fileInput, anyFileInput: anyFileInput,
            edgeStylePop: edgeStylePop, zoomLabel: zoomLabel, banner: banner, notice: notice, viewport: viewport, world: world,
            itemsLayer: itemsLayer, svg: svg, edgesGroup: edgesGroup, tempLine: tempLine, guides: guides, overlay: overlay,
            snapGuideV: snapGuideV, snapGuideH: snapGuideH, lineSnapDot: lineSnapDot,
            rubber: rubber, minimap: minimap, miniCanvas: miniCanvas, floatPanel: floatPanel, floatPop: floatPop,
            // レイヤー（spec 20261207-1141-canvas-layers）: 一覧・行の入れ物・並べ替えの線・線のレイヤーごとの svg（0 = buildDom の svg）
            layersPanel: layersPanel, layersList: layersList, layersDrop: layersDrop, edgeLayers: [{ svg: svg, group: edgesGroup }],
            // 図形の一覧（spec 20261207-1142-canvas-shapes-uml D2 — 中身は buildShapesPanel）
            shapesPanel: shapesPanel
        };
    }

    /**
     * 選んだまま書き始める受け口（spec 20261208-1200-canvas-type-to-edit D1）: root の shadow root の中の見えない div。書き始める相手
     * （typeTarget）を選んでいる間はここに focus を置く（syncTypeReceiver で contenteditable にする — 編集できない所に focus があると IME が
     * 働かず、ローマ字がそのまま来る）。shadow の中なので document.activeElement・キーや clipboard のイベントの target は root のまま
     * （今までの「root に focus」の判定・Tab・onCopy / onPaste はそのまま）。root の子は slot で今までどおり描く。shadow root を作れない
     * container（別の shadow を持つ等）は null
     */
    function buildTypeReceiver(container) {
        if (!TYPE_RECEIVER_SHADOWS || typeof container.attachShadow !== 'function') { return null; }
        var shadow = TYPE_RECEIVER_SHADOWS.get(container);
        if (!shadow) {
            try { shadow = container.attachShadow({ mode: 'open' }); } catch (e) { return null; }
            shadow.appendChild(document.createElement('slot'));
            TYPE_RECEIVER_SHADOWS.set(container, shadow);
        }
        // 前の init の受け口（listener は destroy で外した）は残さない
        var olds = shadow.querySelectorAll('.canvas-type-receiver');
        for (var i = 0; i < olds.length; i++) { olds[i].parentNode.removeChild(olds[i]); }
        var r = el('div', 'canvas-type-receiver', {
            tabindex: '-1', spellcheck: 'false', autocapitalize: 'off', 'aria-label': msg('canvasTypeToEdit', 'Type to add text to the selected item')
        });
        // 見えない・押せない（document の CSS は shadow の中に効かないので style で）。変換の間だけ見せる（showTypeComposition）
        var st = r.style;
        st.position = 'absolute';
        st.left = '0px';
        st.top = '0px';
        st.zIndex = '2147483000';
        st.minWidth = '1px';
        st.minHeight = '1em';
        st.margin = '0';
        st.padding = '0';
        st.border = '0';
        st.outline = 'none';
        st.background = 'transparent';
        st.whiteSpace = 'pre-wrap';
        st.overflowWrap = 'anywhere';
        st.opacity = '0';
        st.pointerEvents = 'none';
        st.caretColor = 'transparent';
        st.userSelect = 'text';
        st.webkitUserSelect = 'text';
        shadow.appendChild(r);
        return { shadow: shadow, el: r };
    }

    // ── 読み込み ──

    /** content（文字列 / オブジェクト）を読み、doc / readOnly / loadError を決める */
    function load(content) {
        var res;
        // 空のファイル・id の無い中身はファイル名（host が渡す newCanvasDefaults）を id にする（In-App リンクの canvasId と揃える）
        if (content !== null && typeof content === 'object') {
            res = M.fromObject(content, S.newCanvasDefaults);
        } else {
            res = M.parseCanvas(content, S.newCanvasDefaults);
        }
        S.loadError = res.ok ? (res.error || null) : (res.error || 'invalid-json');
        S.readOnly = !!res.readOnly;
        S.doc = res.canvas && Array.isArray(res.canvas.items) ? res.canvas : (res.canvas ? { version: res.canvas.version, items: [], edges: [] } : { version: M.CURRENT_VERSION, items: [], edges: [] });
        if (!Array.isArray(S.doc.edges)) { S.doc.edges = []; }
        // spec 20261207-1141-canvas-layers D4: 読み取り専用のレイヤーの表示 / 非表示はこの画面の中だけ（読み直しても続ける。書ける canvas に
        // なったら忘れる — ファイルの表示 / 非表示に従う）
        S.viewLayersOwned = false;
        if (S.readOnly) { applyViewVisibility(); } else { S.viewShown = {}; }
        // 外から渡された内容（＝ファイルの今の中身）。同じ内容は送らない（echo 防止）
        S.lastSentText = typeof content === 'string' ? content : null;
        if (!S.readOnly && S.lastSentText === null) { S.lastSentText = M.serializeCanvas(S.doc); }
        rememberText(S.lastSentText);   // 外の変更の基準（spec 20261215-1541-mcp-canvas-write D4 — host が baseHash で指す）
        // 画面の中身が host の中身（lastSentText）とそろっているときの snapshot（外の変更をそのまま読んでよいか — applyExternal）
        S.syncedDoc = !S.readOnly && M.isWritable(S.doc) ? M.serializeCanvas(S.doc) : null;
        var keep = {};
        Object.keys(S.selected).forEach(function (id) { if (M.findItem(S.doc, id)) { keep[id] = true; } });
        S.selected = keep;
        // 残っている線も選んだまま（外の変更を取り込んでも選んだ線を外さない — D4。初めて開いたときは何も選んでいない）
        var keepEdges = {};
        Object.keys(S.selectedEdges).forEach(function (id) { if (M.findEdge(S.doc, id)) { keepEdges[id] = true; } });
        S.selectedEdges = keepEdges;
        if (S.readOnly) { setLineMode(false); }   // 読み取り専用では線を引かない（D4）
        updateBanner();
    }

    function updateBanner() {
        var b = S.dom.banner;
        S.dom.root.classList.toggle('canvas-root--readonly', S.readOnly);
        if (S.loadError === 'invalid-json' || S.loadError === 'invalid-shape') {
            b.textContent = msg('canvasCannotOpen', 'This canvas cannot be opened.');
            b.hidden = false;
            b.setAttribute('data-kind', 'error');
        } else if (S.loadError === 'unknown-version') {
            b.textContent = msg('canvasReadOnlyVersion', 'This canvas was made by a newer version. It is shown read-only.');
            b.hidden = false;
            b.setAttribute('data-kind', 'readonly');
        } else {
            b.textContent = '';
            b.hidden = true;
            b.removeAttribute('data-kind');
        }
    }

    // ── 描画 ──

    function ctx() {
        return {
            linkInfo: S.linkInfo, fileInfo: S.fileInfo, messages: S.messages, imageBaseUri: S.imageBaseUri,
            selected: S.selected, selectedEdges: S.selectedEdges, readOnly: S.readOnly,
            editingId: S.editing && S.editing.kind === 'item' ? S.editing.id : null,
            editingEdgeId: S.editing && S.editing.kind === 'edge' ? S.editing.id : null,
            // 線を引くモード（spec 20261207-1140-canvas-lines D4）の間は線の端の丸を出さない（前の線の端から続けて引ける）
            lineMode: !!S.lineMode,
            // spec 20261211-1925-canvas-line-bend-points D3: 曲がり点の丸の出し方（画面で短すぎる区間の青い点は出さない — 倍率）
            viewScale: S.view ? S.view.scale : 1
        };
    }

    function render() {
        pruneSelection();   // 非表示・ロックのレイヤーへ移った・消えたものは選ばない（spec 20261207-1141-canvas-layers D4 / D5）
        var c = ctx();
        R.renderItems(S.dom.itemsLayer, S.doc, c, S.itemCache);
        drawEdges(S.doc, c);
        R.renderSelectionOverlay(S.dom.overlay, S.doc, c);
        applyLayerStacking();
        renderLayersPanel();
        renderShapesPanel();
        applyView();
        updateToolbar();
        requestLinkResolution();
        requestFileResolution();
        syncTypeReceiver();   // 選んだまま書き始める受け口（spec 20261208-1200-canvas-type-to-edit）を選んだもの・読み取り専用に合わせる
    }

    /** 線を描く（レイヤーごとの svg へ — spec 20261207-1141-canvas-layers D6。doc = 描く中身 — 端の丸を動かしている間は写し） */
    function drawEdges(doc, c) {
        R.renderEdges(edgeGroups(M.layerInfo(doc).list.length), doc, c || ctx());
    }

    /**
     * 線のレイヤーごとの g（n 枚 — 0 = 一番奥 = buildDom の svg）。足りなければ svg を足し、多ければ外す（外した svg の線は次の
     * renderEdges が残った g へ移す）。svg の z-index はそのレイヤーの帯の上（(k + 1) × LAYER_Z_BAND — 1 枚なら CSS の 100000 のまま）
     */
    function edgeGroups(n) {
        var list = S.dom.edgeLayers;
        while (list.length < n) {
            var svg = R.svgEl('svg', { 'class': 'canvas-edges canvas-edges--layer', width: '1', height: '1' });
            var g = R.svgEl('g', { 'class': 'canvas-edges-group' });
            svg.appendChild(g);
            S.dom.world.insertBefore(svg, S.dom.guides);
            list.push({ svg: svg, group: g });
        }
        while (list.length > Math.max(1, n)) {
            var x = list.pop();
            if (x.svg.parentNode) { x.svg.parentNode.removeChild(x.svg); }
        }
        list.forEach(function (x, k) { x.svg.style.zIndex = n > 1 ? String((k + 1) * R.LAYER_Z_BAND) : ''; });
        return list.map(function (x) { return x.group; });
    }

    /**
     * レイヤーが 2 枚からは、仮の線・選択の枠・ラベルの編集欄をいちばん手前のレイヤーの帯より上へ（1 枚なら CSS の z-index のまま —
     * 今までと同じ）
     */
    function applyLayerStacking() {
        var n = M.layerInfo(S.doc).list.length;
        var top = n > 1 ? n * R.LAYER_Z_BAND : 0;
        S.dom.guides.style.zIndex = top ? String(top + 1) : '';
        S.dom.overlay.style.zIndex = top ? String(top + 1) : '';
        var ed = S.editing && S.editing.kind === 'edge' ? S.editing.el : null;
        if (ed) { ed.style.zIndex = top ? String(top + 2) : ''; }
    }

    /** 動かしている最中: 位置だけ反映（文字・色は触らない。重なりは renderItems が決めたまま — entry.z） */
    function renderPositions(ids) {
        for (var i = 0; i < S.doc.items.length; i++) {
            var it = S.doc.items[i];
            if (ids && !ids[it.id]) { continue; }
            var entry = S.itemCache[it.id];
            if (entry) { R.placeItem(entry.el, it, entry.z); }
        }
        var c = ctx();
        drawEdges(S.doc, c);
        R.renderSelectionOverlay(S.dom.overlay, S.doc, c);
        scheduleMinimap();
    }

    function renderSelectionClasses() {
        Object.keys(S.itemCache).forEach(function (id) {
            S.itemCache[id].el.classList.toggle('canvas-item--selected', !!S.selected[id]);
        });
        var c = ctx();
        drawEdges(S.doc, c);
        R.renderSelectionOverlay(S.dom.overlay, S.doc, c);
        updateToolbar();
        updateFloatPanel();
        syncTypeReceiver();
    }

    /** 表示位置・倍率を反映する。浮くパネルも付いていく（render もここを通る — 中身・状態もここで出し直す） */
    function applyView() {
        var v = S.view;
        S.dom.world.style.transform = 'translate(' + v.x + 'px,' + v.y + 'px) scale(' + v.scale + ')';
        S.dom.root.style.setProperty('--canvas-inv-scale', String(1 / v.scale));
        S.dom.zoomLabel.textContent = Math.round(v.scale * 100) + '%';
        if (S.snapGuides) { showSnapGuides(S.snapGuides); }   // 補助線は見えている所の端から端まで（spec 20261208-1204-canvas-shift-straighten D1）
        // 選んだまま変換している途中（spec 20261208-1200-canvas-type-to-edit D1）: 変換中の文字を item の文字の末尾へ置き直す（パン・ズームで
        // item が動く — 位置と、倍率に合わせた字の大きさ。受け口は root の座標なので world と一緒には動かない）
        var tc = S.typeComposing && S.typeComposing.id ? M.findItem(S.doc, S.typeComposing.id) : null;
        if (tc) { showTypeComposition(tc); }
        // spec 20261211-1925-canvas-line-bend-points D3: 手動の線の区間の青い点は、画面で短い区間には出さない（倍率で決まる — canvas-render.js の
        // BEND_MID_MIN_PX）。倍率が変わったら（ホイール・ピンチ・ボタンのズーム）丸を出し直す（ドラッグの間は写しで描いているので出し直さない。
        // 2026-12-11 レビュー: ズームしても前の倍率のまま — 縮小で短い区間の点が残り、拡大で出るはずの点が出なかった）
        if (S.viewScaleSeen !== undefined && S.viewScaleSeen !== v.scale && !S.drag && manualEdgeSelected()) { R.renderSelectionOverlay(S.dom.overlay, S.doc, ctx()); }
        S.viewScaleSeen = v.scale;
        scheduleMinimap();
        scheduleViewSave();
        updateFloatPanel();
    }

    /** 手動の線（曲がり点の丸を出す線 — 正典 CanvasModel.isManualEdge）を 1 本だけ選んでいるか（item は選んでいない） */
    function manualEdgeSelected() {
        var eids = Object.keys(S.selectedEdges || {});
        if (eids.length !== 1 || Object.keys(S.selected || {}).length) { return false; }
        var e = M.findEdge(S.doc, eids[0]);
        return !!e && M.isManualEdge(e);
    }

    function updateToolbar() {
        var tb = S.dom.toolbar;
        // focus を持っていたボタンが押せなくなったら root へ戻す（下の終わり）
        var focused = tb.contains(document.activeElement) ? document.activeElement : null;
        var btns = tb.querySelectorAll('[data-edit]');
        for (var i = 0; i < btns.length; i++) { btns[i].disabled = S.readOnly; }
        var undoB = tb.querySelector('[data-canvas-action="undo"]');
        var redoB = tb.querySelector('[data-canvas-action="redo"]');
        if (undoB) { undoB.disabled = S.readOnly || !S.undo.length; }
        if (redoB) { redoB.disabled = S.readOnly || !S.redo.length; }
        var sel = selectedItems();
        var colorable = sel.some(function (it) { return it.type === 'sticky' || it.type === 'shape'; });
        S.dom.colorBtn.disabled = S.readOnly || !colorable;
        var ids = sel.map(function (it) { return it.id; });
        var edges = selectedEdgeList();
        // 重なり順は item だけ（矢印はいつも item の上）。もう一番手前 / 奥・越える item が無い（1 つ前へ / 後ろへ — spec 20261212-1730 D3）なら
        // 押しても何も変わらないので押せなくする。2026-12-13 の改め 2: フレームには重なり順が無い — フレームだけを選んでいるときはボタンを出さない
        // （押せないのでなく隠す — 浮くパネル・右クリックと同じくフレームには見せない）。フレームとほかの item を一緒に選んでいれば出して、ほかの
        // item に効く（zOrderTargetIds）。何も選んでいない・線だけは今までどおり出して押せない
        var zIds = zOrderTargetIds(sel), zHidden = sel.length > 0 && !zIds.length;
        Z_OPS.forEach(function (op) {
            setToolHidden(op, zHidden);
            setToolDisabled(op, S.readOnly || !zOrderChanges(op, zIds));
        });
        setToolDisabled('delete', S.readOnly || (!ids.length && !edges.length));
        // 矢印の端: 選んだ矢印が全部その端に矢じりを持つ = 押した状態（一部だけ = mixed）
        ['edge-start-arrow', 'edge-end-arrow', 'edge-reverse', 'edge-style'].forEach(function (a) { setToolDisabled(a, S.readOnly || !edges.length); });
        setToolPressed('edge-start-arrow', edgeEndPressed(edges, 'fromEnd'));
        setToolPressed('edge-end-arrow', edgeEndPressed(edges, 'toEnd'));
        // 線の種類・太さ（round2 D4）: 選んだ矢印が全部その値 = 押した状態（一部だけ = mixed）
        var opts = S.dom.edgeStylePop.querySelectorAll('.canvas-edge-style-option');
        for (var j = 0; j < opts.length; j++) {
            opts[j].setAttribute('aria-pressed', edgeStrokeState(edges, opts[j].getAttribute('data-edge-key'), opts[j].getAttribute('data-edge-value')));
        }
        if (S.readOnly || !edges.length) { showEdgeStylePop(false); }
        if (!colorable) { S.dom.palettePop.hidden = true; }
        setToolPressed('line-tool', S.lineMode ? 'true' : 'false');
        // spec 20261213-2155-canvas-export-whole D1: 書き出しは読み取り専用でも押せる。見えているレイヤーに何も無い（書き出すものが無い）と押せない
        setToolDisabled('export', !canExportWhole());
        // 押したボタン（または focus のあったボタン）が押せなくなった・隠れた（もう一番手前・消した・戻す履歴が無い・矢印の選択が外れた・フレームだけを
        // 選んだ）: focus が body に落ちると Delete・Cmd+Z が canvas に届かないので root へ戻す（編集に入ったときは編集欄のまま）
        if (focused && (focused.disabled || focused.hidden) && !S.editing) { S.dom.root.focus({ preventScroll: true }); }
    }

    function toolBtn(action) { return S.dom.toolbar.querySelector('[data-canvas-action="' + action + '"]'); }
    function setToolDisabled(action, disabled) { var b = toolBtn(action); if (b) { b.disabled = !!disabled; } }
    /** ボタンを出す / 隠す（隠したボタンは canvas.css の .canvas-tool-btn[hidden] — icon のボタンの display: inline-flex より先） */
    function setToolHidden(action, hidden) { var b = toolBtn(action); if (b) { b.hidden = !!hidden; } }
    function setToolPressed(action, state) { var b = toolBtn(action); if (b) { b.setAttribute('aria-pressed', state); } }

    /**
     * 選んだ矢印の key（fromEnd / toEnd）の端: 全部が矢じりを持つ 'true'・一部 'mixed'・無い 'false'（正典 CanvasModel.edgeEnds で読む。
     * 矢じりの形 — 矢印・三角・ひし形 — はどれも「矢じりを持つ」— spec 20261207-1142-canvas-shapes-uml D5）
     */
    function edgeEndPressed(edges, key) {
        var on = edges.filter(function (e) { return M.edgeEnds(e)[key] !== 'none'; }).length;
        return edges.length && on === edges.length ? 'true' : (on ? 'mixed' : 'false');
    }

    /** 選んだ矢印の key の端が全部 kind（矢じりの形）'true'・一部 'mixed'・無い 'false'（D5 — 浮くパネル・右クリックの矢じりの形） */
    function edgeEndKindState(edges, key, kind) {
        return pressedState(edges, function (e) { return M.edgeEnds(e)[key] === kind; });
    }

    /** 矢じりの形の名前（i18n — 正典 CanvasModel.EDGE_ENDS） */
    function edgeHeadLabel(kind) {
        if (kind === 'none') { return msg('canvasEdgeHeadNone', 'None'); }
        if (kind === 'arrow') { return msg('canvasEdgeHeadArrow', 'Arrow'); }
        if (kind === 'triangle') { return msg('canvasEdgeHeadTriangle', 'Hollow triangle (generalization)'); }
        if (kind === 'diamond') { return msg('canvasEdgeHeadDiamond', 'Hollow diamond (aggregation)'); }
        if (kind === 'diamond-filled') { return msg('canvasEdgeHeadDiamondFilled', 'Filled diamond (composition)'); }
        return String(kind);
    }

    var _miniRaf = 0;
    function scheduleMinimap() {
        if (_miniRaf) { return; }
        var raf = window.requestAnimationFrame || function (f) { return setTimeout(f, 16); };
        _miniRaf = raf(function () {
            _miniRaf = 0;
            if (!S) { return; }
            S.miniTransform = R.renderMinimap(S.dom.miniCanvas, S.doc, visibleWorldRect());
        });
    }

    var _viewSaveTimer = 0;
    function scheduleViewSave() {
        if (!S.host || typeof S.host.setCanvasViewState !== 'function') { return; }
        clearTimeout(_viewSaveTimer);
        _viewSaveTimer = setTimeout(function () {
            if (S) { S.host.setCanvasViewState({ x: S.view.x, y: S.view.y, scale: S.view.scale }); }
        }, 300);
    }

    // ── 座標 ──

    function viewportRect() { return S.dom.viewport.getBoundingClientRect(); }

    function toWorld(clientX, clientY) {
        var r = viewportRect();
        return { x: (clientX - r.left - S.view.x) / S.view.scale, y: (clientY - r.top - S.view.y) / S.view.scale };
    }

    /** world 座標の点の画面の位置（toWorld の逆） */
    function toClient(p) {
        var r = viewportRect();
        return { x: r.left + S.view.x + p.x * S.view.scale, y: r.top + S.view.y + p.y * S.view.scale };
    }

    /**
     * world の矩形（{x,y,w,h}）が viewport に収まるよう、いちばん少なく画面を動かす（倍率は変えない。縁から 40px あける。
     * viewport より大きければ真ん中に）。キーボードで足した・選んだ item を見える所に出す（round2 D7 / D8）
     */
    function ensureWorldRectVisible(rect) {
        var r = viewportRect();
        if (!rect || !r.width || !r.height) { return; }
        var s = S.view.scale, m = 40;
        var l = rect.x * s + S.view.x, t = rect.y * s + S.view.y, rt = l + rect.w * s, b = t + rect.h * s;
        var dx = 0, dy = 0;
        if (rt - l > r.width - 2 * m) { dx = r.width / 2 - (l + rt) / 2; }
        else if (l < m) { dx = m - l; }
        else if (rt > r.width - m) { dx = r.width - m - rt; }
        if (b - t > r.height - 2 * m) { dy = r.height / 2 - (t + b) / 2; }
        else if (t < m) { dy = m - t; }
        else if (b > r.height - m) { dy = r.height - m - b; }
        if (!dx && !dy) { return; }
        S.view.x += dx;
        S.view.y += dy;
        applyView();
    }

    function visibleWorldRect() {
        var r = viewportRect();
        return { x: -S.view.x / S.view.scale, y: -S.view.y / S.view.scale, w: (r.width || 1) / S.view.scale, h: (r.height || 1) / S.view.scale };
    }

    function viewCenterWorld() {
        var v = visibleWorldRect();
        return { x: v.x + v.w / 2, y: v.y + v.h / 2 };
    }

    function clampScale(s) { return Math.max(MIN_SCALE, Math.min(MAX_SCALE, s)); }

    /** 画面上の (sx, sy)（viewport 内の座標）を固定して倍率を変える */
    function zoomAt(newScale, sx, sy) {
        var s0 = S.view.scale;
        var s1 = clampScale(newScale);
        var wx = (sx - S.view.x) / s0, wy = (sy - S.view.y) / s0;
        S.view.scale = s1;
        S.view.x = sx - wx * s1;
        S.view.y = sy - wy * s1;
        applyView();
    }

    function zoomCenter(newScale) {
        var r = viewportRect();
        zoomAt(newScale, r.width / 2, r.height / 2);
    }

    /**
     * item と、点の端を持つ線（item の外へ出る — spec 20261207-1140-canvas-lines）の外接矩形。非表示のレイヤーのものは入れない
     * （spec 20261207-1141-canvas-layers — 見えているものに合わせる）。何も無ければ null
     */
    function contentBounds() {
        var info = M.layerInfo(S.doc);
        var b = M.getBounds(S.doc, S.doc.items.filter(function (it) { return !M.layerOf(info, it).hidden; }).map(function (it) { return it.id; }));
        var geoms = null;
        S.doc.edges.forEach(function (e) {
            if (!M.edgeHasFreeEnd(e)) { return; }
            if (!geoms) { geoms = R.edgeGeometries(S.doc); }
            var eb = geoms[e.id] ? M.edgeBounds(geoms[e.id]) : null;
            if (!eb) { return; }
            if (!b) { b = { minX: eb.minX, minY: eb.minY, maxX: eb.maxX, maxY: eb.maxY }; return; }
            b.minX = Math.min(b.minX, eb.minX); b.minY = Math.min(b.minY, eb.minY);
            b.maxX = Math.max(b.maxX, eb.maxX); b.maxY = Math.max(b.maxY, eb.maxY);
        });
        return b;
    }

    function fitToScreen() {
        var b = contentBounds();
        var r = viewportRect();
        if (!b || !r.width || !r.height) { S.view = { x: 0, y: 0, scale: 1 }; applyView(); return; }
        var pad = 40;
        var s = clampScale(Math.min(1, Math.min((r.width - pad * 2) / Math.max(1, b.maxX - b.minX), (r.height - pad * 2) / Math.max(1, b.maxY - b.minY))));
        S.view.scale = s;
        S.view.x = (r.width - (b.maxX - b.minX) * s) / 2 - b.minX * s;
        S.view.y = (r.height - (b.maxY - b.minY) * s) / 2 - b.minY * s;
        applyView();
    }

    function centerOn(wx, wy) {
        var r = viewportRect();
        S.view.x = r.width / 2 - wx * S.view.scale;
        S.view.y = r.height / 2 - wy * S.view.scale;
        applyView();
    }

    // ── 変更・undo / redo・保存 ──

    function snapshot() { return M.serializeCanvas(S.doc); }

    /**
     * fn で doc を変える。変わったら undo に積み、描画し、保存を予約する。
     * spec 20261207-1141-canvas-layers D3: この 1 歩で増えた item・線（置く・貼る・つなぐ・線を引く — どの置き方でも）は今選んでいる
     * レイヤーへ入れる（同じ 1 回の undo — 正典 adoptNewIntoLayer。表示・ロック解除に戻したら知らせる — noticeAdoptedLayer）。
     * spec 20261211-1333-canvas-line-to-line D3: 線に付いた端は、この 1 歩の前と後の相手の線の両端で決め直す（正典 settleLineEnds — どの操作でも。
     * この 1 歩が決めた端はそのまま）。
     * spec 20261215-1541-mcp-canvas-write D1: 1 歩の中身（今のレイヤーへ入れる・線の端の決め直し）は正典 CanvasModel.applyChange（MCP の
     * fractal_canvas と同じ関数。今選んでいるレイヤーの状態は S の activeLayer / activeLayerChosen）
     */
    function change(fn) {
        if (S.readOnly) { return false; }
        var before = snapshot();
        var step = M.applyChange(S.doc, fn, S);
        var r = step.value;
        if (step.adopted) { noticeAdoptedLayer(step.adopted); }
        var after = snapshot();
        if (before === after) { render(); return r; }
        pushUndo(before);
        render();
        scheduleSave();
        return r;
    }

    /**
     * この 1 歩で増えたもの（置く・貼る・つなぐ・線を引く）を入れたレイヤー（正典 adoptNewIntoLayer の返り値 adopted — spec 20261207-1141-canvas-layers
     * D3）を、非表示・ロックから表示・ロック解除に戻したときだけ知らせる（置いたものが見えない・選べないままにしない — したことだけを）
     */
    function noticeAdoptedLayer(adopted) {
        var ly = adopted.layer;
        if (!adopted.shown && !adopted.unlocked) { return; }
        var nm = layerDisplayName(ly, adopted.index);   // 名前は文字のまま（$ の置き換えをしない — 関数で渡す）。表示は textContent（showNotice）
        var text = ly.hidden && ly.locked
            ? msg('canvasLayerShownForNew', 'The layer “{name}” was shown and unlocked so that you can see what you placed.')
            : (ly.hidden ? msg('canvasLayerShownOnlyForNew', 'The layer “{name}” was shown so that you can see what you placed.')
                : msg('canvasLayerUnlockedForNew', 'The layer “{name}” was unlocked so that you can select what you placed.'));
        showNotice(text.replace('{name}', function () { return nm; }));
    }

    function pushUndo(before) {
        pushHistory(S.undo, before);
        S.redo = [];
    }

    // ── undo / redo の 1 歩（spec 20261215-1541-mcp-canvas-write D5）──
    //   1 歩 = { before: その 1 歩の前の中身, after: 後の中身 | null }（どちらも snapshot — 正典 serializeCanvas）。after = null は「まだ一番上で、
    //   この 1 歩のあとに外の変更を取り込んでいない」— 今の中身が後（矢印キーの押し続け・色の選び方の続きもその 1 歩のうち）。次の 1 歩を積む・
    //   外の変更を取り込む（sealHistory）ときに決める。undo / redo はその 1 歩で変えた所だけを今の中身から戻す: 後のまま（外の変更を取り込んで
    //   いない）なら前の中身そのもの（今までと同じ）、取り込んだなら正典 CanvasMerge.mergeCanvasText(後, 今, 前, keepOurs) — 外の変更は戻さない
    //   （その 1 歩のあとに外が同じ所を変えていたら外の値のまま・写しは作らない — 戻せなかった所の数はログへ）。
    //   外の変更を取り込んでも履歴は消さない（前は読み直すたびに消していた）。redo の 1 歩も同じ形（before = undo の前・after = undo の後）

    /** stack の一番上の 1 歩の後の中身を決める（まだ決めていなければ — text = 今の中身） */
    function sealTop(stack, text) {
        var t = stack[stack.length - 1];
        if (t && t.after === null) { t.after = text; }
    }

    /** stack に 1 歩（before = その前の中身）を積む。一つ前の 1 歩の後はこの 1 歩の前（外の変更を取り込んでいなければ） */
    function pushHistory(stack, before) {
        sealTop(stack, before);
        stack.push({ before: before, after: null });
        if (stack.length > UNDO_LIMIT) { stack.shift(); }
    }

    /**
     * 一番上の 1 歩の前の中身（続けて同じ 1 歩にしてよいか — 矢印キーの押し続け・色の選び方の続き・貼り付けの取り消し）。外の変更を取り込んだ後の
     * 1 歩は続けない（null — 続けると、取り込んだ後の変更までその 1 歩の外にこぼれる）
     */
    function undoTop() {
        var t = S.undo[S.undo.length - 1];
        return t && t.after === null ? t.before : null;
    }

    /** 外の変更を取り込む前: undo・redo の一番上の 1 歩の後を今の中身に決める（取り込んだ変更をその 1 歩に数えない） */
    function sealHistory(cur) {
        var text = typeof cur === 'string' ? cur : snapshot();
        sealTop(S.undo, text);
        sealTop(S.redo, text);
    }

    /** 1 歩を今の中身（cur）から戻した中身（前の中身 / 3-way — 上の説明）。混ぜられなければ前の中身（今までと同じ） */
    function stepBackText(step, cur) {
        if (step.after === null || step.after === cur) { return step.before; }
        // 今の中身を ours に、その 1 歩の前（redo は後）を theirs に（2026-12-15 レビュー: 前の中身を ours にすると、その 1 歩のあとに外が同じ所を
        // 変えたとき — 動かした item を外がさらに動かした・消した item を外が書き換えて残した — 外の値が消えた）。同じ所を外も変えていたら今の中身を
        // 取り、写し・つないだ文字は作らない（keepOurs — 戻せなかった所の数をログへ）
        var r = mergeCanvasTexts(step.after, cur, step.before, { keepOurs: true });
        if (!r) {
            console.error('[Canvas] undo / redo: could not merge the step with the current content — nothing was changed');
            return cur;
        }
        if (r.conflicts) { console.log('[Canvas] undo / redo: kept the outside change where it changed the same place as the step — conflicts:', r.conflicts); }
        return r.text;
    }

    function restore(text) {
        var res = M.parseCanvas(text);
        if (!res.ok || res.readOnly) { return; }
        S.doc = res.canvas;
        var keep = {};
        Object.keys(S.selected).forEach(function (id) { if (M.findItem(S.doc, id)) { keep[id] = true; } });
        S.selected = keep;
        // 残っている矢印は選んだまま（矢じりの付け外しを戻しても、ツールバーにその矢印の状態が出る）
        var keepEdges = {};
        Object.keys(S.selectedEdges).forEach(function (id) { if (M.findEdge(S.doc, id)) { keepEdges[id] = true; } });
        S.selectedEdges = keepEdges;
    }

    function undo() {
        if (S.readOnly || !S.undo.length) { return; }
        closePopups();
        cancelEdit();
        var step = S.undo.pop();
        var cur = snapshot();
        pushHistory(S.redo, cur);
        restore(stepBackText(step, cur));
        render();
        scheduleSave();
    }

    function redo() {
        if (S.readOnly || !S.redo.length) { return; }
        closePopups();
        cancelEdit();
        var step = S.redo.pop();
        var cur = snapshot();
        pushHistory(S.undo, cur);
        restore(stepBackText(step, cur));
        render();
        scheduleSave();
    }

    function scheduleSave() {
        if (S.readOnly) { return; }
        clearTimeout(S.saveTimer);
        S.saveTimer = setTimeout(flushSave, SAVE_DEBOUNCE_MS);
    }

    function flushSave() {
        if (!S) { return; }
        clearTimeout(S.saveTimer);
        S.saveTimer = 0;
        if (S.readOnly || !M.isWritable(S.doc)) { return; }
        var text = M.serializeCanvas(S.doc);
        // 元にした中身（最後に読んだ / 送った中身 — host が今持っている中身）の指紋も送る。host は今の中身と違えば（外が先に書いた）正典で
        // 混ぜて書く（外の変更を消さない — spec 20261215-1541-mcp-canvas-write D4）
        var baseText = S.lastSentText;
        var q = S.extQueue;
        if (q) {
            // 取り込みを待っている外の変更（入力中・ドラッグ中・保存待ちに来た — D4）: 画面は書き換えず、送る中身にだけ重ねる（md の editor.js の
            // _syncToHost と同じ考え方）。送ったら、待っている取り込みの基準は今の画面（送った中身 = 今の画面 + 外の変更）
            var m = mergeCanvasTexts(q.base, text, q.content);
            if (m) {
                q.base = text;
                if (sameCanvasTexts(m.text, q.content)) { scheduleExternalApply(0); return; }   // 画面の変更は外の中身にもう入っている
                q.content = m.text;
                // 送る中身の画面にとっての基準は今の画面（host がこの中身を元にした返事をくれたときに読み替える — screenBaseOf。2026-12-15 レビュー）
                setScreenBase(m.text, text, 'sent');
                text = m.text;
            } else {
                // 混ぜられない（起きないはず）: 画面の基準のまま送る — host が外の変更と混ぜる（今の画面で外の変更を上書きしない）
                baseText = q.base;
            }
        }
        if (text === S.lastSentText) { scheduleExternalApply(0); return; }
        var baseHash = typeof baseText === 'string' ? M.hashText(baseText) : null;
        S.lastSentText = text;
        rememberText(text);
        // 送った中身が画面の中身そのものなら、画面は host とそろった（外の変更を重ねて送ったときは、取り込むまでそろっていない）
        S.syncedDoc = q ? null : text;
        if (S.host && typeof S.host.saveCanvas === 'function') { S.host.saveCanvas(text, baseHash); }
        scheduleExternalApply(0);
    }

    /**
     * 編集中の文字を doc に入れて、今すぐ保存する（編集は続ける）。編集中に外へ渡すキー（Cmd+W 等）の前・
     * window の blur・pagehide で呼ぶ（編集欄の blur を待たずに閉じられても、書いた文字を残す — D6）
     */
    function saveEditingTextNow() {
        if (!S) { return; }
        var ed = S.editing;
        if (ed && !S.readOnly && M.isWritable(S.doc)) {
            var text = editedText(ed.el);
            var before = snapshot();
            if (applyEditedText(ed, text) && snapshot() !== before) { pushUndo(before); }
        }
        flushSave();
    }

    // ── 選択 ──

    function selectedIds() { return Object.keys(S.selected); }

    function selectedItems() {
        return S.doc.items.filter(function (it) { return S.selected[it.id]; });
    }

    /** 選んだ矢印（doc.edges の並び順） */
    function selectedEdgeList() {
        return S.doc.edges.filter(function (e) { return S.selectedEdges[e.id]; });
    }

    /** 選んだ線のうち点の端を持つもの（線ごと動かす・矢印キーで動かす — spec 20261207-1140-canvas-lines） */
    function selectedFreeEdgeIds() {
        return selectedEdgeList().filter(function (e) { return M.edgeHasFreeEnd(e); }).map(function (e) { return e.id; });
    }

    /** 選ぶ（非表示・ロックのレイヤーのものは選ばない — spec 20261207-1141-canvas-layers D4 / D5） */
    function setSelection(ids, edgeIds) {
        var info = M.layerInfo(S.doc), items = idMap(S.doc.items), edges = idMap(S.doc.edges);
        S.selected = {};
        (ids || []).forEach(function (id) { var it = items[id]; if (!it || canPick(info, it)) { S.selected[id] = true; } });
        S.selectedEdges = {};
        (edgeIds || []).forEach(function (id) { var e = edges[id]; if (!e || canPick(info, e)) { S.selectedEdges[id] = true; } });
        renderSelectionClasses();
    }

    /** id → item / 線（list の中で） */
    function idMap(list) {
        var m = Object.create(null);
        (list || []).forEach(function (o) { if (o) { m[o.id] = o; } });
        return m;
    }

    // ── レイヤー（spec 20261207-1141-canvas-layers）の状態 ──

    /**
     * obj（item / 線）を選べる・動かせる・つなげるか: そのレイヤーが表示でロックなし（D4 / D5。info = M.layerInfo(S.doc)）。
     * 正典 CanvasModel.isPickable（spec 20261215-1541-mcp-canvas-write D1 — MCP の fractal_canvas も同じ決まりで LOCKED を返す）
     */
    function canPick(info, obj) {
        return M.isPickable(info, obj);
    }

    /** 選べる item（canPick）を重なり順（レイヤーの順が先 — 正典 layerOrderedItems）で — Tab・Option+矢印 */
    function pickableItems() {
        var info = M.layerInfo(S.doc);
        return M.layerOrderedItems(S.doc).filter(function (it) { return !!it && canPick(info, it); });
    }

    /**
     * ids（item の id / isEdge なら線の id）のうち、選べるもの（canPick — 範囲選択・フレームと一緒に動かすもの）。正典 CanvasModel.pickableIds
     * （spec 20261215-1541-mcp-canvas-write D1）
     */
    function pickableIds(ids, isEdge) {
        return M.pickableIds(S.doc, ids, isEdge);
    }

    /** 選んでいるもののうち、無くなった・非表示 / ロックのレイヤーにあるものを外す（render の前 — 一覧の操作・undo・外の変更の後も） */
    function pruneSelection() {
        var sel = Object.keys(S.selected), sele = Object.keys(S.selectedEdges);
        if (!sel.length && !sele.length) { return; }
        var info = M.layerInfo(S.doc), items = idMap(S.doc.items), edges = idMap(S.doc.edges);
        sel.forEach(function (id) { var it = items[id]; if (!it || !canPick(info, it)) { delete S.selected[id]; } });
        sele.forEach(function (id) { var e = edges[id]; if (!e || !canPick(info, e)) { delete S.selectedEdges[id]; } });
    }

    /**
     * 今選んでいるレイヤーの info.list の位置（新しく置くものの行き先 — D3）。S.activeLayer が無い（初め・消した・undo で無くなった・
     * 外の変更）とき、また選んだ後に非表示・ロックになった（目・鍵のボタン・undo・外の変更）ときは、表示でロックの無いいちばん手前の
     * レイヤー（無ければいちばん手前）にして覚える — 隠した・ロックしたレイヤーへ、関係の無い置き方（ダブルクリック・貼り付けなど）で
     * 置いて表示・ロック解除に戻さない。一覧で非表示・ロックのレイヤーをわざわざ選んだとき（S.activeLayerChosen）だけは、そのレイヤーの
     * まま（置くときに表示・ロック解除に戻して知らせる — 正典 adoptNewIntoLayer・noticeAdoptedLayer）。
     * 正典 CanvasModel.activeLayerIndex（spec 20261215-1541-mcp-canvas-write D1 — 状態は S の activeLayer / activeLayerChosen）
     */
    function activeLayerIndex(info) {
        return M.activeLayerIndex(info, S);
    }

    /** 線 e の which（'from' | 'to'）の端が付いている item の id（点の端・無い端は '' — 正典 CanvasModel.attachedItemId） */
    function attachedId(e, which) {
        return M.attachedItemId(e, which);
    }

    /**
     * 画面の点 (cx, cy) に、layerIndex（当たったもののレイヤーの info.list の位置 — 何も無い所は -1）より手前のレイヤーのロックの item が
     * 描かれていれば、その item（無ければ null）。ロックの item はポインタを受けない（canvas.css）ので、押した点はその下の item・線・
     * 何も無い所に当たるが、見えているのはロックの item — 作る（ダブルクリックの付箋）・文字を書く・つなぐ（青丸・線を引く・端の丸）は
     * そこで止める（spec 20261207-1141-canvas-layers D5。押して選ぶ・動かすのは下のもののまま — Figma と同じ）。箱で当たりを見る
     * （フレームは名前のラベルと左上の角のアイコンだけ — 透明のフレームの枠の中は透けて見え、いつも当たらない。角のアイコンはフレームの一部: spec
     * 20261211-1911-canvas-frame-style-icon-frame D3。当たったものがあれば、中の色が不透明なフレーム（spec 20261212-1730-canvas-zorder-step-frame-fill
     * D1 — 2026-12-13 の改めから既定の色のフレームも）は枠の中も — 下のものは見えない: frameOpaque。何も無い所（-1）では枠の中は入れ物の中の空いた所のまま — ロックした背景のフレームの中にも
     * ダブルクリックで付箋を作れる。生存線は名前の箱と点線だけ — itemCoversPoint）。非表示のレイヤーのものは描かないので数えない
     */
    function lockedCoverAt(cx, cy, layerIndex) {
        var info = M.layerInfo(S.doc);
        if (!info.list.some(function (l, k) { return l.locked && !l.hidden && k > layerIndex; })) { return null; }
        var w = toWorld(cx, cy);
        for (var i = 0; i < S.doc.items.length; i++) {
            var it = S.doc.items[i];
            if (!it) { continue; }
            var li = M.layerIndexOf(info, it), l = info.list[li];
            if (!l.locked || l.hidden || li <= layerIndex) { continue; }
            if (it.type === 'frame') {
                if (layerIndex >= 0 && frameOpaque(it) && pointInBox(it, w.x, w.y)) { return it; }
                var entry = S.itemCache[it.id];
                var parts = entry ? entry.el.querySelectorAll('.canvas-frame-label, .canvas-frame-badge') : [];
                for (var j = 0; j < parts.length; j++) {
                    var r = parts[j].getBoundingClientRect();
                    if (r.width && cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom) { return it; }
                }
                continue;
            }
            // 生存線は名前の箱と点線の当たる所だけが見えている（spec 20261207-1142-canvas-shapes-uml D4 — itemCoversPoint）
            if (itemCoversPoint(it, w.x, w.y, 0)) { return it; }
        }
        return null;
    }

    /**
     * world の点 (wx, wy) が item の見えている所にあるか（pad = 周りに足す world の幅）。線の端（線にならない線・端の丸の付いたまま）・
     * つなぐ候補を出すか・ロックの覆いの判定に使う。生存線（spec 20261207-1142-canvas-shapes-uml D4）は名前の箱と点線（画面で
     * LIFELINE_HIT_PX の幅 — canvas.css の .canvas-lifeline-hit）だけ — 箱の中の何も無い所（点線の横）は見えていない。ほかは箱
     */
    function itemCoversPoint(it, wx, wy, pad) {
        pad = pad || 0;
        if (M.isLifeline(it)) {
            var head = Math.min(M.LIFELINE_HEAD, it.h), half = LIFELINE_HIT_PX / 2 / S.view.scale + pad;
            if (wx >= it.x - pad && wx <= it.x + it.w + pad && wy >= it.y - pad && wy <= it.y + head) { return true; }
            return Math.abs(wx - (it.x + it.w / 2)) <= half && wy >= it.y + head && wy <= it.y + it.h + pad;
        }
        return wx >= it.x - pad && wx <= it.x + it.w + pad && wy >= it.y - pad && wy <= it.y + it.h + pad;
    }

    /** 当たったもの（item / 線 — 無ければ null）のレイヤーの位置（lockedCoverAt の layerIndex — 何も無い所は -1） */
    function hitLayerIndex(obj) {
        return obj ? M.layerIndexOf(M.layerInfo(S.doc), obj) : -1;
    }

    /**
     * レイヤーの既定の名前の形（表示の言語 — 「レイヤー {n}」）。決め方は正典 CanvasModel の defaultLayerName・nextLayerName・layerDisplayName（spec
     * 20261215-1541-mcp-canvas-write D1 — MCP の add-layer も同じ関数。MCP は言語が分からないので英語の形）
     */
    function layerNameTemplate() {
        return msg('canvasLayerDefaultName', M.LAYER_NAME_TEMPLATE);
    }

    /** 一覧・メニューに出すレイヤーの名前（名前が空なら「レイヤー n」— n = 奥からの順） */
    function layerDisplayName(l, index) {
        return M.layerDisplayName(l, index, layerNameTemplate());
    }

    /** item の中心（world 座標）。位置の欄が数でなければ null（未知の version の中身など） */
    function itemCenter(it) {
        var x = Number(it && it.x), y = Number(it && it.y), w = Number(it && it.w), h = Number(it && it.h);
        if (!isFinite(x) || !isFinite(y)) { return null; }
        return { x: x + (isFinite(w) ? w : 0) / 2, y: y + (isFinite(h) ? h : 0) / 2 };
    }

    /**
     * 検索の結果から開いたとき（Notes の notesJumpToNode → updateData の focusItemId）: item を選んで viewport の真ん中に出す。
     * id が矢印なら矢印を選び、線の真ん中（ラベルを描く所 — CanvasRender.edgeMidpoint）を真ん中に出す。倍率は変えない。
     * 見つからなければ何もしないで false
     */
    function focusItem(id) {
        if (id === undefined || id === null || id === '') { return false; }
        var key = String(id);
        var center = null;
        var it = M.findItem(S.doc, key);
        var e = it ? null : M.findEdge(S.doc, key);
        if (!it && !e) { return false; }
        if (S.editing) { commitEdit(); }
        // spec 20261207-1141-canvas-layers D4: 非表示のレイヤーにあれば、そのレイヤーを表示に戻す（1 回の undo。読み取り専用 — 新しい版の
        // canvas — ではファイルを変えずにこの画面の中だけ）。ロックのレイヤーのものは見える所に出すだけ（選ばない — D5）
        var ly = M.layerOf(M.layerInfo(S.doc), it || e);
        if (ly.hidden && !ly.implicit) {
            if (S.readOnly) { setViewLayerVisible(ly, true); } else { change(function () { M.setLayerVisible(S.doc, ly.id, true); }); }
            ly = M.layerOf(M.layerInfo(S.doc), it || e);
        }
        var pick = !ly.hidden && !ly.locked;
        if (it) {
            setSelection(pick ? [key] : [], []);
            center = itemCenter(it);
        } else {
            setSelection([], pick ? [key] : []);
            var mid = R.edgeMidpoint(S.doc, e);
            center = mid && isFinite(mid.x) && isFinite(mid.y) ? mid : null;
        }
        if (center) { centerOn(center.x, center.y); }
        // キー操作（Delete・矢印・Cmd+C）が選んだ item に効くように root へ（画面は動かさない）
        try { S.dom.root.focus({ preventScroll: true }); } catch (err) { S.dom.root.focus(); }
        return true;
    }

    // ── item を足す ──

    /**
     * type の item を world（無ければ見えている所の真ん中）を真ん中にして置く（1 回の undo）。置く 1 歩の中身は正典 CanvasModel.placeItem（spec
     * 20261215-1541-mcp-canvas-write D1 — MCP の add も同じ関数）: フレームは並びの一番奥（round2 から — placeAtBack。重なり順の操作の sendToBack は
     * フレームを動かさない: spec 20261212-1730 2026-12-13 の改め 2）、実行中の箱は近くの生存線の点線に吸い付く（D4 — 同じ 1 回の undo）。今のレイヤーへは
     * change（applyChange）。置いたものを選ぶ
     */
    function placeNewItem(type, props, world) {
        props = props || {};
        var d = M.defaultSize(type, props);   // 図形は形ごとの大きさ（spec 20261207-1142-canvas-shapes-uml）
        var w = props.w || d.w, h = props.h || d.h;
        var c = world || viewCenterWorld();
        props.x = Math.round(c.x - w / 2);
        props.y = Math.round(c.y - h / 2);
        var it = change(function () { return M.placeItem(S.doc, type, props, { snapTol: activationSnapTol() }); });
        if (it) { setSelection([it.id]); }
        return it;
    }

    function addLinkCards(urls, world) {
        if (S.readOnly || !urls || !urls.length) { return []; }
        var d = M.DEFAULTS.link;
        var base = world || viewCenterWorld();
        var gap = 20, cols = Math.min(3, urls.length);
        var x0 = base.x - (cols * d.w + (cols - 1) * gap) / 2;
        var ids = change(function () {
            return urls.map(function (u, i) {
                var it = M.addItem(S.doc, 'link', {
                    link: u,
                    x: Math.round(x0 + (i % 3) * (d.w + gap)),
                    y: Math.round(base.y - d.h / 2 + Math.floor(i / 3) * (d.h + gap))
                });
                return it.id;
            });
        }) || [];
        setSelection(ids);
        return ids;
    }

    // ── リンクカードの解決 ──

    var _linkReqQueued = false;
    function requestLinkResolution() {
        if (_linkReqQueued) { return; }
        _linkReqQueued = true;
        Promise.resolve().then(function () {
            _linkReqQueued = false;
            if (!S) { return; }
            var need = M.listLinks(S.doc).filter(function (u) { return !S.linkInfo[u] && !S.linkPending[u]; });
            if (!need.length || !S.host || typeof S.host.resolveCanvasLinks !== 'function') { return; }
            need.forEach(function (u) { S.linkPending[u] = true; });
            S.host.resolveCanvasLinks(need);
        });
    }

    function onLinksResolved(results) {
        (results || []).forEach(function (r) {
            if (!r || !r.url) { return; }
            delete S.linkPending[r.url];
            S.linkInfo[r.url] = {
                title: r.title ? String(r.title) : '',
                excerpt: r.excerpt ? String(r.excerpt) : '',
                kind: r.kind ? String(r.kind) : '',
                missing: !!r.missing,
                viewer: r.viewer === true   // ツリーの添付を Fractal のビューアで見られる（サイドパネルで開く — sidePanelTarget）
            };
        });
        render();
    }

    /**
     * リンクカードの先を開く。fractal://（In-App リンク）だけを host に渡す（D2）。
     * ファイルや貼った clip の link は何でも入り得る（file:///…/Tool.app など）— host の openExternal に流さない
     */
    function openLink(url, newTab) {
        if (!url || !S.host || !FRACTAL_LINK_RE.test(String(url))) { return; }
        if (newTab && typeof S.host.openLinkInNewTab === 'function') { S.host.openLinkInNewTab(url); return; }
        if (typeof S.host.openLink === 'function') { S.host.openLink(url); }
    }

    // ── ファイルのカード（spec 20261207-0011-canvas-round2 D1 / D3）──

    /** ファイルのカードの実体があるかを host に聞く（無ければ「見つかりません」— リンクカードの引き直しと同じ時に） */
    var _fileReqQueued = false;
    function requestFileResolution() {
        if (_fileReqQueued) { return; }
        _fileReqQueued = true;
        Promise.resolve().then(function () {
            _fileReqQueued = false;
            if (!S) { return; }
            var need = M.listFileSrcs(S.doc).filter(function (s) { return !S.fileInfo[s] && !S.filePending[s]; });
            if (!need.length || !S.host || typeof S.host.resolveCanvasFiles !== 'function') { return; }
            need.forEach(function (s) { S.filePending[s] = true; });
            S.host.resolveCanvasFiles(need);
        });
    }

    function onFilesResolved(results) {
        (results || []).forEach(function (r) {
            if (!r || typeof r.src !== 'string') { return; }
            delete S.filePending[r.src];
            // viewer = Fractal のビューアで見られる（サイドパネルで開く — sidePanelTarget。spec 20261211-0047-canvas-sidepanel-open D1）
            S.fileInfo[r.src] = { missing: !!r.missing, size: typeof r.size === 'number' ? r.size : undefined, viewer: r.viewer === true };
        });
        render();
    }

    /**
     * ファイルのカードを開く（ダブルクリック — D3）。開くかどうか（src が note の files/ の中か・実体があるか）は host が決め、
     * ツリーの添付と同じ開き方（Fractal のビューア / それ以外は OS の既定）で開く。webview は src を渡すだけ
     */
    function openFileCard(it) {
        if (!it || !it.src || !S.host || typeof S.host.openCanvasFile !== 'function') { return; }
        S.host.openCanvasFile(String(it.src));
    }

    // ── カードを新しいタブ・サイドパネルで開く（spec 20261211-0047-canvas-sidepanel-open）──

    /**
     * D1: 「新しいタブで開く」を出すカードか。リンクカード = いつも（無い host は openLink — 今までと同じ）、ファイルのカード = host に口が
     * あるときだけ（Notes = webview の中のタブ・VS Code 単体 = VS Code のタブ。ビューアで見られないものは host が OS の既定で開く）
     */
    function canOpenInNewTab(it) {
        if (!it) { return false; }
        if (it.type === 'file') { return !!S.host && typeof S.host.openCanvasFileInNewTab === 'function'; }
        return it.type === 'link';
    }

    /** ファイルのカードを新しいタブで開く（D1 — host が files/ の中か確かめて開く。webview は src を渡すだけ） */
    function openFileCardInNewTab(it) {
        if (!it || !it.src || !canOpenInNewTab(it)) { return; }
        S.host.openCanvasFileInNewTab(String(it.src));
    }

    /**
     * D1 / D2: サイドパネルで開けるカードか — md・page のリンクカード・Fractal のビューアで見られるツリーの添付のリンクカード・ファイルの
     * カード（見られるかは host が引いた viewer — 拡張子の表は host の viewer-target だけ。リンクの kind が分かるまでは出さない）。
     * サイドパネルの無い面（host にサイドパネルの口が無い — VS Code 単体の canvas）では false。見つからないカードも出す（押せば host が知らせる）
     */
    function sidePanelTarget(it) {
        if (!it || !S.host) { return false; }
        if (it.type === 'link') {
            if (typeof S.host.openLinkInSidePanel !== 'function' || !FRACTAL_LINK_RE.test(String(it.link || ''))) { return false; }
            var info = S.linkInfo[it.link];
            return !!info && (info.kind === 'md' || info.kind === 'page' || (info.kind === 'file' && info.viewer === true));
        }
        if (it.type === 'file') {
            var fi = it.src ? S.fileInfo[it.src] : null;
            return typeof S.host.openCanvasFileInSidePanel === 'function' && !!fi && fi.viewer === true;
        }
        return false;
    }

    /** サイドパネルで開く（D1 / D2 — host が実体を引いて開く。canvas は今のタブのまま）。開けないカードは何もしない（false） */
    function openInSidePanel(it) {
        if (!sidePanelTarget(it)) { return false; }
        if (it.type === 'link') { S.host.openLinkInSidePanel(String(it.link)); }
        else { S.host.openCanvasFileInSidePanel(String(it.src)); }
        return true;
    }

    /** D2: Cmd/Ctrl+/（Windows・Linux は Ctrl — Shift は付けない: Cmd+Shift+/ はショートカットの一覧） */
    function isSidePanelKey(e) {
        // e.key だけで見る（md のアクションパレットの Cmd+/ と同じ — 位置の e.code 'Slash' は配列によって別の字: ドイツ語の配列では '-' = 縮小）
        return (IS_MAC ? e.metaKey : e.ctrlKey) && !e.shiftKey && !e.altKey && e.key === '/';
    }

    /** D2: 選んでいるのがカード 1 つだけ（線は選んでいない）で、サイドパネルで開けるならそのカード（ほかは null） */
    function sidePanelSelection() {
        var ids = selectedIds();
        if (ids.length !== 1 || Object.keys(S.selectedEdges).length) { return null; }
        var it = M.findItem(S.doc, ids[0]);
        return sidePanelTarget(it) ? it : null;
    }

    /** D2: 選んでいるカードをサイドパネルで開く（sidePanelSelection）。開いたら true（キーを止める） */
    function openSelectionInSidePanel() {
        return openInSidePanel(sidePanelSelection());
    }

    // ── 文字の編集 ──

    function textElOf(id) {
        var entry = S.itemCache[id];
        return entry ? entry.el.querySelector('.canvas-item-text') : null;
    }

    /**
     * 文字を書き始める。section = クラスの区画（spec 20261207-1142-canvas-shapes-uml D3 — 0 = 名前・1 = 属性・2 = 操作。クラスでなければ
     * 使わない）。区画ごとに書く（Enter = 改行・Cmd+Enter / Esc で決める・Tab / Shift+Tab で次 / 前の区画 — onKeyDown）。この版が書けない
     * 区画（新しい版の形の区画 — 正典 CanvasModel.isEditableClassSection。空に見える）では書き始めない（書くと中身が黙って消える）。
     * 書き始めたら true
     */
    function startEdit(id, section) {
        if (S.readOnly) { return false; }
        var it = M.findItem(S.doc, id);
        if (!isTextEditable(it)) { return false; }
        var sec = M.isClassShape(it) ? Math.max(0, Math.min(2, Math.floor(Number(section) || 0))) : null;
        if (sec !== null && !M.isEditableClassSection(it, sec)) { return false; }
        cancelEdit();
        var entry = S.itemCache[id];
        var t = sec !== null && entry ? entry.el.querySelector('.canvas-class-section[data-section="' + sec + '"]') : textElOf(id);
        if (!t) { return false; }
        S.editing = { kind: 'item', id: id, el: t, section: sec };
        S.dom.overlay.textContent = '';
        S.itemCache[id].el.classList.add('canvas-item--editing');
        makeEditable(t);
        placeCaretAtEnd(t);
        updateFloatPanel();   // 書いている間は浮くパネルを隠す（ハンドルと同じ — 書き終えた render で戻る）
        return true;   // 書き始めた（選んだまま打った文字を足す — typeIntoItem）
    }

    /**
     * 文字を書ける item か（startEdit — Enter・ダブルクリック・浮くパネルの「名前を変える」）: 付箋・テキスト・図形・フレーム（TEXT_ITEM_TYPES）と、
     * アイコンの名前（spec 20261207-1143-canvas-icon-libraries D6 — label が文字か無いもの。知らない形の label は書かない）。選んだまま打って
     * 書き始めるのは TEXT_ITEM_TYPES だけ（typeTarget — 画像はキーを外へ通す: spec 20261208-1200-canvas-type-to-edit D2）
     */
    function isTextEditable(it) {
        if (!it) { return false; }
        if (TEXT_ITEM_TYPES.indexOf(it.type) >= 0) { return true; }
        return M.isIconImage(it) && (it.label === undefined || typeof it.label === 'string');
    }

    function makeEditable(t) {
        t.setAttribute('contenteditable', 'plaintext-only');
        if (t.contentEditable !== 'plaintext-only') { t.setAttribute('contenteditable', 'true'); }
        t.setAttribute('spellcheck', 'false');
        t.addEventListener('blur', onEditBlur);
        t.focus();
    }

    function placeCaretAtEnd(t) {
        try {
            var range = document.createRange();
            range.selectNodeContents(t);
            range.collapse(false);
            var sel = window.getSelection();
            sel.removeAllRanges();
            sel.addRange(range);
        } catch (e) { /* noop */ }
    }

    function onEditBlur() { if (S) { commitEdit(); } }

    /** 編集中の文字（プレーンテキスト）。末尾の 1 改行はブラウザが足すので落とす */
    function editedText(t) {
        var s = t.innerText !== undefined ? t.innerText : t.textContent;
        return String(s || '').replace(/\r\n?/g, '\n').replace(/\n$/, '');
    }

    function endEditDom() {
        var ed = S.editing;
        S.editing = null;
        if (!ed) { return null; }
        ed.el.removeEventListener('blur', onEditBlur);
        ed.el.removeAttribute('contenteditable');
        if (ed.kind === 'item' && S.itemCache[ed.id]) {
            S.itemCache[ed.id].el.classList.remove('canvas-item--editing');
            S.itemCache[ed.id].sig = null; // 次の描画で textContent から作り直す
        }
        if (ed.kind === 'edge' && ed.el.parentNode) { ed.el.parentNode.removeChild(ed.el); }
        scheduleExternalApply(0);   // 書いている間に来た外の変更を出す（決めた文字の保存の後 — spec 20261215-1541-mcp-canvas-write D4）
        return ed;
    }

    /**
     * 書いた文字を doc に入れる（item の文字・クラスの区画 — spec 20261207-1142-canvas-shapes-uml D3・線のラベル）。commitEdit・
     * saveEditingTextNow・destroy の共通（同じ書き方を 3 か所に持たない）。変えたら true
     */
    function applyEditedText(ed, text) {
        if (ed.kind === 'item') {
            if (ed.section) {
                var it = M.findItem(S.doc, ed.id);
                if (!it || M.classSections(it)[ed.section] === text) { return false; }
                return !!M.setClassSection(S.doc, ed.id, ed.section, text);
            }
            var cur = M.findItem(S.doc, ed.id);
            if (!cur) { return false; }
            // アイコンは下に出す名前（label — spec 20261207-1143-canvas-icon-libraries D6）。ほかは text
            var key = cur.type === 'image' ? 'label' : 'text';
            if ((typeof cur[key] === 'string' ? cur[key] : '') === text) { return false; }
            var patch = {};
            patch[key] = text;
            M.updateItem(S.doc, ed.id, patch);
            return true;
        }
        var e = M.findEdge(S.doc, ed.id);
        if (!e || (e.label || '') === text) { return false; }
        M.updateEdge(S.doc, ed.id, { label: text });
        return true;
    }

    function commitEdit() {
        if (!S.editing) { return; }
        var ed = S.editing;
        var text = editedText(ed.el);
        endEditDom();
        change(function () { applyEditedText(ed, text); });
        // 別の面（ツリーなど）へ focus が移ったときは奪い返さない
        var ae = document.activeElement;
        if (!ae || ae === document.body || S.dom.root.contains(ae)) { S.dom.root.focus({ preventScroll: true }); }
    }

    function cancelEdit() {
        if (!S.editing) { return; }
        endEditDom();
        render();
    }

    function startEdgeEdit(edgeId) {
        if (S.readOnly) { return; }
        var e = M.findEdge(S.doc, edgeId);
        if (!e) { return; }
        cancelEdit();
        var mid = R.edgeMidpoint(S.doc, e);
        if (!mid) { return; }
        var box = el('div', 'canvas-edge-editor');
        box.style.left = mid.x + 'px';
        box.style.top = mid.y + 'px';
        box.textContent = e.label || '';
        S.dom.world.appendChild(box);
        S.editing = { kind: 'edge', id: edgeId, el: box };
        render();
        makeEditable(box);
        placeCaretAtEnd(box);
    }

    // ── 選んだまま書き始める（spec 20261208-1200-canvas-type-to-edit）──

    /**
     * 選んだまま打つと書き始める相手（D1 / D2）: 1 つだけ選んだ（線も選んでいない）、文字を書ける item（付箋・テキスト・図形・フレーム —
     * TEXT_ITEM_TYPES）で、選べるレイヤーにあるもの（非表示・ロックは選べない — canPick）。読み取り専用・書いている間・線を引くモードの
     * 間は null（リンクカード・画像・ファイルのカード・2 つ以上を選んでいるときも — キーは外へ通す）
     */
    function typeTarget() {
        if (!S || S.readOnly || S.editing || S.lineMode) { return null; }
        var ids = selectedIds();
        if (ids.length !== 1 || Object.keys(S.selectedEdges).length) { return null; }
        var it = M.findItem(S.doc, ids[0]);
        if (!it || TEXT_ITEM_TYPES.indexOf(it.type) < 0 || !canPick(M.layerInfo(S.doc), it)) { return null; }
        return it;
    }

    /** 受け口に focus があるか（document.activeElement は root のまま — shadow の中は shadow root で見る） */
    function typeReceiverFocused() {
        return !!(S && S.dom.typeReceiver && S.dom.typeShadow.activeElement === S.dom.typeReceiver);
    }

    /**
     * 受け口の focus を選んだものに合わせる（D1）。canvas の面（root か受け口）に focus があるときだけ動かす — ツールバー・パネル・外の面
     * （ツリーなど）の focus は奪わない。書き始める相手がある = 受け口（編集できる要素なので IME が働き、最初のキーから変換が受け口で
     * 始まる）、無い = root（IME を働かせない — L・スペースなどのキーは今までどおり来る）。変換の途中は動かさない（focus を動かすと IME が
     * 変換をやめて、打ち始めた文字が消える — 書き始めるのは確定した後: onTypeCompositionEnd）
     */
    function syncTypeReceiver() {
        var rc = S && S.dom.typeReceiver;
        if (!rc || S.typeComposing) { return; }
        var it = typeTarget();
        if (!it) {
            if (typeReceiverFocused()) { S.dom.root.focus({ preventScroll: true }); }
            if (rc.hasAttribute('contenteditable')) { rc.removeAttribute('contenteditable'); }
            return;
        }
        if (document.activeElement !== S.dom.root) { return; }
        placeTypeReceiver(it);
        if (typeReceiverFocused()) { return; }
        if (rc.getAttribute('contenteditable') !== 'true') { rc.setAttribute('contenteditable', 'true'); }
        if (rc.firstChild) { rc.textContent = ''; }
        try { rc.focus({ preventScroll: true }); } catch (e) { rc.focus(); }
    }

    /**
     * 受け口を書き始める相手の文字の末尾へ置く（IME の候補の窓・変換中の文字がそこに出る）。root の見えている中に収める（外にあると
     * 変換の間にブラウザが root をスクロールして見せようとする）
     */
    function placeTypeReceiver(it) {
        var rc = S.dom.typeReceiver, t = it ? textElOf(it.id) : null;
        if (!rc || !t) { return; }
        var p = textEndPoint(t);
        var root = S.dom.root, rr = root.getBoundingClientRect();
        var w = root.clientWidth, h = root.clientHeight;
        var x = Math.max(0, Math.min(p.x - rr.left - root.clientLeft, w - 2));
        var y = Math.max(0, Math.min(p.y - rr.top - root.clientTop, h - p.h));
        rc.style.left = x + 'px';
        rc.style.top = y + 'px';
        rc.style.maxWidth = Math.max(2, w - x) + 'px';
    }

    /** 文字の要素 t の末尾（カーソルを置く所）の画面の位置 { x, y = 行の上, h = 行の高さ }。空なら書き始めの所（左・真ん中・右の揃え） */
    function textEndPoint(t) {
        var cs = window.getComputedStyle(t), sc = S.view.scale;
        var lh = parseFloat(cs.lineHeight);
        var h = (isFinite(lh) ? lh : (parseFloat(cs.fontSize) || 14) * 1.4) * sc;
        var node = t.lastChild;
        while (node && node.nodeType !== 3) { node = node.lastChild; }
        if (node && node.data.length) {
            try {
                var r = document.createRange();
                r.setStart(node, node.data.length - 1);
                r.setEnd(node, node.data.length);
                var rects = r.getClientRects();
                var b = rects.length ? rects[rects.length - 1] : null;
                if (b && (b.width || b.height)) { return { x: b.right, y: b.top + b.height / 2 - h / 2, h: h }; }
            } catch (e) { /* 下の書き始めの所 */ }
        }
        var eb = t.getBoundingClientRect(), align = cs.textAlign;
        var x = align === 'center' ? eb.left + eb.width / 2
            : (align === 'right' || align === 'end') ? eb.right - (parseFloat(cs.paddingRight) || 0) * sc
                : eb.left + (parseFloat(cs.paddingLeft) || 0) * sc;
        return { x: x, y: eb.top + (parseFloat(cs.paddingTop) || 0) * sc, h: h };
    }

    /** 変換の間だけ受け口を見せる（書き始める相手の文字と同じ字・大きさ — 変換中の文字が今の文字の末尾に続いて見える。D1） */
    function showTypeComposition(it) {
        var rc = S.dom.typeReceiver, t = textElOf(it.id);
        if (t) {
            var cs = window.getComputedStyle(t), sc = S.view.scale, lh = parseFloat(cs.lineHeight);
            rc.style.fontFamily = cs.fontFamily;
            rc.style.fontWeight = cs.fontWeight;
            rc.style.fontStyle = cs.fontStyle;
            rc.style.fontSize = ((parseFloat(cs.fontSize) || 14) * sc) + 'px';
            rc.style.lineHeight = isFinite(lh) ? (lh * sc) + 'px' : 'normal';
            rc.style.color = cs.color;
        }
        placeTypeReceiver(it);
        rc.style.opacity = '1';
        rc.style.caretColor = '';
    }

    function hideTypeComposition() {
        var rc = S.dom.typeReceiver;
        rc.style.opacity = '0';
        rc.style.caretColor = 'transparent';
    }

    /** item（id）に書き始めて（カーソルは末尾）text を足す（D1 — 打った文字・確定した変換）。書き始められなければ false */
    function typeIntoItem(id, text) {
        if (!startEdit(id)) { return false; }
        var ed = S.editing, done = false;
        try { done = document.execCommand('insertText', false, text); } catch (e) { done = false; }
        if (!done && S.editing === ed) {
            ed.el.appendChild(document.createTextNode(text));
            placeCaretAtEnd(ed.el);
        }
        return true;
    }

    /**
     * 書き始めずに item の文字の末尾へ text を足す（1 回の undo）。変換の途中でほかを押した（focus が外へ移る）・相手が変わったとき —
     * 確定した文字を失わない。クラスは名前の区画（= text）。足せる相手でなければ（canAppendTypedText）何もしない
     */
    function appendTypedText(id, text) {
        var it = M.findItem(S.doc, id);
        if (!it || S.readOnly || !canAppendTypedText(it)) { return; }
        change(function () { applyEditedText({ kind: 'item', id: id, section: null }, (it.text || '') + text); });
    }

    /**
     * 選んだまま打った・変換していた文字を、書き始めずに末尾へ足せる item か（appendTypedText・destroy）: 文字を書ける種類で、選べる
     * レイヤーにある（変換の途中でロック・非表示になったレイヤーの item には書かない — 一覧の鍵・目・undo。ロックのレイヤーは書けない —
     * spec 20261207-1141-canvas-layers D5）。読み取り専用は呼ぶ側で見る
     */
    function canAppendTypedText(it) {
        return !!it && TEXT_ITEM_TYPES.indexOf(it.type) >= 0 && canPick(M.layerInfo(S.doc), it);
    }

    /**
     * 受け口の変換をやめて、変換中の文字を捨てる（外の変更で読み直すとき — 書いている途中の文字を捨てるのと同じ: onHostMessage の
     * updateData）。受け口から focus を外して IME の変換を終わらせる（確定は onTypeCompositionEnd が捨てる — typeComposing が null）。
     * 外す先の無い blur（onTypeReceiverBlur は受け口に戻さない — 変換が確実に終わる）の後で root へ。書き始める相手を選んでいれば
     * 受け口に戻る（onRootFocus・読み直した後の render の syncTypeReceiver — 新しい変換はそこから）
     */
    function discardTypeComposition() {
        if (!S.typeComposing) { return; }
        S.typeComposing = null;
        var rc = S.dom.typeReceiver;
        if (!rc) { return; }
        hideTypeComposition();
        if (typeReceiverFocused()) {
            rc.blur();
            S.dom.root.focus({ preventScroll: true });
        }
        if (rc.firstChild) { rc.textContent = ''; }
    }

    /** 押した keydown が Cmd / Ctrl / Alt と一緒か（AltGr で打つ文字 — Windows・Linux の Ctrl+Alt — は除く） */
    function hasShortcutMod(e) {
        if (e.metaKey) { return true; }
        return !!((e.ctrlKey || e.altKey) && !(e.getModifierState && e.getModifierState('AltGraph')));
    }

    /** 文字のキー（D1）: 1 文字（スペース・制御文字を除く）で、Cmd / Ctrl / Alt を押していない */
    function isTypedCharKey(e) {
        var k = e.key;
        if (typeof k !== 'string' || k === ' ' || hasShortcutMod(e)) { return false; }
        if (k.length === 2) { return /^[\uD800-\uDBFF][\uDC00-\uDFFF]$/.test(k); }
        return k.length === 1 && k.charCodeAt(0) >= 0x20 && k.charCodeAt(0) !== 0x7f;
    }

    /** root に focus が来た（押した・Tab・root.focus()。受け口から来たときは来ない — onTypeReceiverBlur）: 相手を選んでいれば受け口へ */
    function onRootFocus() { if (S) { syncTypeReceiver(); } }

    /**
     * 受け口から focus が root（自分の host）へ移る（canvas の面を押した・root.focus()）: 書き始める相手を選んでいれば受け口に戻す（blur の
     * 中で focus し直すと root への移動は止まる）。ほかへ移るとき（ツールバー・パネル・書き始めた item・外の面）はそのまま
     */
    function onTypeReceiverBlur(e) {
        if (!S || e.relatedTarget !== S.dom.root || S.typeComposing || !typeTarget()) { return; }
        var rc = S.dom.typeReceiver;
        try { rc.focus({ preventScroll: true }); } catch (err) { rc.focus(); }
    }

    /** 受け口で変換が始まった（D1）: 書き始める相手を覚え、変換中の文字をその文字の末尾に見せる（focus は動かさない） */
    function onTypeCompositionStart() {
        var it = typeTarget();
        S.typeComposing = { id: it ? it.id : null, interrupted: false };
        if (it) { showTypeComposition(it); }
    }

    /**
     * 受け口の変換が確定した・やめた（D1）: 確定した文字で書き始める（カーソルは末尾 — 続けて打てる）。変換の途中でほかを押した
     * （interrupted — focus が外へ移る途中）・相手が変わったときは、書き始めずに末尾へ足すだけ（打った文字を失わない）。
     * 受け口の中身は確定の処理が終わってから空にする（outliner の受け口と同じ）
     */
    function onTypeCompositionEnd(e) {
        var c = S.typeComposing, rc = S.dom.typeReceiver;
        S.typeComposing = null;
        hideTypeComposition();
        setTimeout(function () { if (S && S.dom.typeReceiver === rc && !S.typeComposing) { rc.textContent = ''; } }, 0);
        var data = e && e.data ? String(e.data) : '';
        if (data && c && c.id) {
            var it = typeTarget();
            if (!c.interrupted && it && it.id === c.id && typeReceiverFocused() && typeIntoItem(c.id, data)) { return; }
            appendTypedText(c.id, data);
        }
        syncTypeReceiver();
    }

    /**
     * 受け口に文字が入る経路（D1）: 変換（insertCompositionText — 止められない）のほかは受け口に入れない。keydown で扱わなかった文字の入力
     * （絵文字の一覧・音声入力など）は書き始めて末尾に足す。Cmd / Ctrl / Alt と一緒に押したキーの文字（Option+文字）・空白だけ（スペースは
     * パン — IME が先に受けて全角の空白を入れる環境）は何もしない（D1 / D2）
     */
    function onTypeBeforeInput(e) {
        var t = e.inputType || '';
        if (t === 'insertCompositionText' || S.typeComposing) { return; }
        e.preventDefault();
        if ((t === 'insertText' || t === 'insertReplacementText') && e.data && !/^\s+$/.test(e.data) && !S.typeKeyMod) {
            var it = typeTarget();
            if (it) { typeIntoItem(it.id, String(e.data)); }
        }
    }

    /** 止められなかった入力で受け口に文字が残ったら消す（変換の間を除く） */
    function onTypeInput() {
        var rc = S.dom.typeReceiver;
        if (!S.typeComposing && rc.firstChild) { rc.textContent = ''; }
    }

    // ── 消す・並べ替え・色 ──

    /**
     * 選んだものを消す（Delete・Cmd+X・浮くパネル — 1 回の undo）。spec 20261207-1141-canvas-layers D4 / D5: 消す item に付いた非表示・
     * ロックのレイヤーの線は消さず、消す item に付いていた端をその場の点にして残す（見えない・選べない線を黙って消さない。ロックの線は
     * 動かない — 正典 removeSelection → removeItems の keepEdgeIds。点の端なので version 3）。残した本数を知らせる
     */
    function deleteSelection() {
        var ids = selectedIds(), eids = Object.keys(S.selectedEdges);
        if (!ids.length && !eids.length) { return; }
        // 消す 1 歩の中身は正典 CanvasModel.removeSelection（spec 20261215-1541-mcp-canvas-write D1 — MCP の remove も同じ関数）
        var r = change(function () { return M.removeSelection(S.doc, ids, eids); });
        var kept = r && r.kept ? r.kept : [];
        setSelection([]);
        if (kept.length) {
            showNotice(msg('canvasLayerEdgesKept', '{count} line(s) on hidden or locked layers were kept and detached from what you deleted.').replace('{count}', String(kept.length)));
        }
    }

    function setColor(color) {
        var ids = selectedItems().filter(function (it) { return it.type === 'sticky' || it.type === 'shape'; }).map(function (it) { return it.id; });
        if (!ids.length) { return; }
        change(function () { ids.forEach(function (id) { M.updateItem(S.doc, id, { color: color }); }); });
    }

    // ── 重なり順（最前面へ・1 つ前へ・1 つ後ろへ・最背面へ — spec 20261212-1730-canvas-zorder-step-frame-fill D2 / D3）──
    //   ヘッダーの toolbar・浮くパネル・右クリック・キー（Cmd（Ctrl）+] / [ = 1 つ前へ / 後ろへ、+Shift で最前面 / 最背面 — zOrderKey）の共通
    //   （Z_OPS の並び）。選んだ item に効き（線の並びは変えない）、どれも正典 CanvasModel の関数で 1 回の undo。重なり順はレイヤーの中だけ。
    //   何も変わらないとき（もう一番手前 / 奥・重なっている item を越えられない）は undo を積まない（change）・ボタンは押せない（zOrderChanges）。
    //   見た目で決める（D5 — 2026-12-12 レビュー）: 同じレイヤーではフレームがいつもフレームでない item の下（正典 paintOrderedItems）なので、組の
    //   違う item（フレームと付箋など）とは並びを変えても上下が変わらない — 数えない。2026-12-13 の改め 2: フレームには重なり順の操作が無い（フレームの
    //   上下はいつも自動 — 入れ子は外が下・一部だけ重なるフレームは小さい方が上）。浮くパネル・右クリックはフレームに出さず（FLOAT_OPS_BY_KIND）、
    //   ヘッダーの toolbar はフレームだけを選んでいると隠し、キーはフレームだけなら外へ通す。フレームとほかの item を一緒に選んでいれば、ほかの item
    //   だけが動く（zOrderTargetIds — 正典の関数もフレームを動かさない）

    /**
     * 重なり順の操作が効く選んだ item の id（items = 選んだ item — 省けば今の選択。フレームは除く — 2026-12-13 の改め 2。正典 CanvasModel.zOrderTargetIds —
     * spec 20261215-1541-mcp-canvas-write D1: MCP の order も同じ関数）
     */
    function zOrderTargetIds(items) {
        return M.zOrderTargetIds(S.doc, (items || selectedItems()).map(function (it) { return it.id; }));
    }

    /**
     * 重なり順のキー（zOrderKey）を canvas が受けるか: 書ける canvas で、フレームでない item を選んでいるとき（そのときだけキーを止める —
     * L-20261202-key-routing-across-panes。何も選んでいない・線だけ・フレームだけ・読み取り専用では外へ通す）
     */
    function zOrderKeyHandled() {
        return !S.readOnly && zOrderTargetIds().length > 0;
    }

    /** 操作の名前（i18n）と icon */
    function zOrderView(op) {
        if (op === 'front') { return { icon: 'front', label: msg('canvasBringToFront', 'Bring to front') }; }
        if (op === 'forward') { return { icon: 'forward', label: msg('canvasBringForward', 'Bring forward') }; }
        if (op === 'backward') { return { icon: 'backward', label: msg('canvasSendBackward', 'Send backward') }; }
        return { icon: 'back', label: msg('canvasSendToBack', 'Send to back') };
    }

    /**
     * ids の item に op をすると見た目の重なりが変わるか（もう一番手前 / 奥・越える item が無ければ false — 押せない。D5: 同じ描く重なりの組の中で。
     * 正典 CanvasModel.zOrderChanges）
     */
    function zOrderChanges(op, ids) {
        return M.zOrderChanges(S.doc, op, ids);
    }

    /**
     * 選んだ item（フレームは除く — zOrderTargetIds）に op（1 回の undo。見た目が何も変わらなければ何もしない — 並びも変えず undo も積まない:
     * zOrderChanges。D5 で上下の変わらない組の違う item の後ろへ並びだけ動かして、何も起きない undo を作らない）。1 歩の中身は正典
     * CanvasModel.applyZOrder（MCP の order も同じ関数）
     */
    function runZOrder(op) {
        if (!S || S.readOnly || Z_OPS.indexOf(op) < 0) { return; }
        var ids = zOrderTargetIds();
        if (!ids.length || !zOrderChanges(op, ids)) { return; }
        change(function () { M.applyZOrder(S.doc, op, ids); });
    }

    // ── 揃える・等間隔（2026-12-15 ユーザー依頼 — 複数を選んだときの浮くパネル）──
    //   左揃え・左右中央揃え・右揃え・上揃え・上下中央揃え・下揃え（正典 CanvasModel.alignItems）と左右に等間隔・上下に等間隔（distributeItems）。
    //   基準は選んだもの全体の範囲（PowerPoint・draw.io と同じ）。選んだ item（選べるものだけ — 非表示・ロックのレイヤーのものは選べない）を揃える
    //   まとまり（正典 arrangeUnits — フレームは中身ごと・フレームとその中身を一緒に選んだらフレームごと 1 つ）ごとに動かし、線は付いていく（動かすのと
    //   同じ決め直し）。等間隔は両端の 2 つを動かさず、間の隙間を同じに（並びは位置の順）。どれも 1 回の undo（change — 何も変わらなければ積まない）。
    //   MCP の fractal_canvas の align / distribute も同じ関数。選んだものはそのまま（浮くパネルは動いた範囲の上へ）

    /** 選んだものを edge（正典 ALIGN_EDGES）に揃える（浮くパネル — まとまりが 2 つから） */
    function alignSelection(edge) {
        if (!S || S.readOnly || M.ALIGN_EDGES.indexOf(edge) < 0) { return; }
        var ids = selectedIds();
        if (ids.length < M.ALIGN_MIN_UNITS) { return; }
        change(function () { return M.alignItems(S.doc, ids, edge); });
    }

    /** 選んだものを axis（正典 DISTRIBUTE_AXES）の向きに等間隔にする（浮くパネル — まとまりが 3 つから） */
    function distributeSelection(axis) {
        if (!S || S.readOnly || M.DISTRIBUTE_AXES.indexOf(axis) < 0) { return; }
        var ids = selectedIds();
        if (ids.length < M.DISTRIBUTE_MIN_UNITS) { return; }
        change(function () { return M.distributeItems(S.doc, ids, axis); });
    }

    /** item を動かしている（押してから離すまで）・大きさを変えている途中か（離したときに動かす前の中身を 1 回の undo に積む — finishDirectChange） */
    function directDragActive() {
        return !!(S && S.drag && (S.drag.mode === 'move' || S.drag.mode === 'resize'));
    }

    /**
     * 中身を変えるキーか（directDragActive の間は止めて何もしない — onKeyDown）。重なり順のキーは canvas が受けるときだけ（zOrderKeyHandled —
     * フレームだけを動かしている途中は、いつもと同じく外へ通す: 2026-12-13 の改め 2）
     */
    function keyChangesDoc(e) {
        var k = e.key;
        if ((e.metaKey || e.ctrlKey) && /^[zZyYxXvV]$/.test(k)) { return true; }
        if (zOrderKey(e)) { return zOrderKeyHandled(); }
        return k === 'Delete' || k === 'Backspace' || k === 'Enter' || !!ARROW_DIRS[k] || isTypedCharKey(e);
    }

    /**
     * キーの重なり順（D3 — ほかのお絵かきのソフトと同じ）: Cmd（Windows・Linux は Ctrl）+] = 1 つ前へ・+[ = 1 つ後ろへ・+Shift+] = 最前面へ・
     * +Shift+[ = 最背面へ。字（e.key — JIS の配列でも [ ] の字のキー）で見る（Shift を押した字の { } も）。ほかの修飾キー（Option / Alt・mac の
     * Ctrl・Windows の Win）と一緒なら null
     */
    function zOrderKey(e) {
        if (!(IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) || e.altKey) { return null; }
        var k = e.key;
        if (k === ']' || k === '}') { return e.shiftKey ? 'front' : 'forward'; }
        if (k === '[' || k === '{') { return e.shiftKey ? 'back' : 'backward'; }
        return null;
    }

    /** 選んだ図形の形を変える（round2 D14 の浮くパネル — 四角・丸・ひし形。正典 updateItem が知っている形だけ書く。1 回の undo） */
    function setShapeKind(shape) {
        var ids = selectedItems().filter(function (it) { return it.type === 'shape'; }).map(function (it) { return it.id; });
        if (!ids.length || M.SHAPES.indexOf(shape) < 0) { return; }
        change(function () { ids.forEach(function (id) { M.updateItem(S.doc, id, { shape: shape }); }); });
    }

    // ── フレームの見た目（spec 20261211-1911-canvas-frame-style-icon-frame D2 / D5）──
    //   浮くパネル・右クリックのメニューの「角」（角丸 / 直角）「色」（まとめて・線・中）「線の種類」（破線 / 実線）「アイコンを外す」の共通。選んだ
    //   フレームの全部に効き、どれも 1 回の undo（正典 CanvasModel.setFrameStyle）。色は付箋と同じパレットの 20 色（spec 20261212-1730 D4 — CanvasRender.palette）・
    //   透明（線と中だけ）・ほかの色…（OS の色の選び方 — openFrameColorPicker。選んでいる途中も 1 回の undo）・元に戻す（その欄を消す）。今の値に印
    //   （選んだフレームの一部だけ = mixed）

    /** 選んだフレーム（doc の並び） */
    function selectedFrames() { return selectedItems().filter(function (it) { return it.type === 'frame'; }); }

    /** 選んだフレームの見た目の欄を patch で変える（1 回の undo — 正典 setFrameStyle。選んだものにフレームが無い・読み取り専用なら何もしない） */
    function setSelectedFrameStyle(patch) {
        var ids = selectedFrames().map(function (it) { return it.id; });
        if (S.readOnly || !ids.length) { return; }
        change(function () { M.setFrameStyle(S.doc, ids, patch); });
    }

    /** 角（key 'corner' — 角丸 / 直角）・線の種類（'lineStyle' — 破線 / 実線）の選択肢 { value, label, icon?, preview?, pressed }（今の値 — 正典 frameStyle — に印） */
    function frameShapeChoices(key) {
        var frames = selectedFrames();
        var list = key === 'corner'
            ? [{ value: 'round', label: msg('canvasFrameCornerRound', 'Rounded'), icon: 'cornerRound' }, { value: 'square', label: msg('canvasFrameCornerSquare', 'Square'), icon: 'cornerSquare' }]
            : [{ value: 'dashed', label: msg('canvasEdgeStyleDashed', 'Dashed'), preview: ['style', 'dashed'] }, { value: 'solid', label: msg('canvasEdgeStyleSolid', 'Solid'), preview: ['style', 'solid'] }];
        return list.map(function (o) {
            o.pressed = pressedState(frames, function (it) { return M.frameStyle(it)[key] === o.value; });
            return o;
        });
    }

    /** 色の欄（color = まとめて・stroke = 線・fill = 中）の名前 */
    function frameColorPartLabel(part) {
        if (part === 'stroke') { return msg('canvasFrameColorStroke', 'Line'); }
        if (part === 'fill') { return msg('canvasFrameColorFill', 'Fill'); }
        return msg('canvasFrameColorAll', 'Line and fill');
    }

    /** 自分で選んだ色の欄の値か（#rrggbb — ほかの色… で選んだもの） */
    function isCustomFrameColor(v) { return typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v); }

    /**
     * 色の選択肢（浮くパネル・右クリックの色のメニューの共通）: 欄ごとに { part, label, options: [{ value: 欄 + ':' + 値, kind: 'swatch' | 'none' |
     * 'other' | 'reset', name?, label, hex?, pressed }] }。値 = 色の名前・'none'（透明 — 線と中だけ）・'#other'（ほかの色…）・''（元に戻す）。
     * 印 = その欄の値（欄が無い = 元に戻す・#rrggbb = ほかの色… — 見本はその色）
     */
    function frameColorGroups() {
        var frames = selectedFrames();
        return FRAME_COLOR_PARTS.map(function (part) {
            // spec 20261212-1730-canvas-zorder-step-frame-fill D4: 付箋と同じパレットの全部（20 色・同じ並び — 付箋の色の選択肢と同じ floatPopChoices の color）
            var opts = R.palette().map(function (p) {
                return { value: part + ':' + p.name, kind: 'swatch', name: p.name, label: p.name, hex: p.hex, pressed: pressedState(frames, function (it) { return it[part] === p.name; }) };
            });
            if (part !== 'color') {
                opts.push({ value: part + ':none', kind: 'none', label: msg('canvasFrameColorNone', 'Transparent'), pressed: pressedState(frames, function (it) { return it[part] === 'none'; }) });
            }
            var custom = frames.length && isCustomFrameColor(frames[0][part]) ? frames[0][part] : null;
            opts.push({ value: part + ':#other', kind: 'other', label: msg('canvasFrameColorOther', 'Other color…'), hex: custom,
                pressed: pressedState(frames, function (it) { return isCustomFrameColor(it[part]); }) });
            opts.push({ value: part + ':', kind: 'reset', label: msg('canvasFrameColorReset', 'Reset'), pressed: pressedState(frames, function (it) { return it[part] === undefined; }) });
            return { part: part, label: frameColorPartLabel(part), options: opts };
        });
    }

    /** 浮くパネルの「色」の選択肢（見出し 3 つ + 10 列 — 20 色の 2 行の次に透明・ほかの色…・元に戻す。まとめてには透明の所の空き。名前は「欄: 色」） */
    function frameColorChoices() {
        var out = [];
        frameColorGroups().forEach(function (g) {
            out.push({ header: g.label });
            g.options.forEach(function (o) {
                if (o.kind === 'other' && g.part === 'color') { out.push({ spacer: true }); }
                var c = { value: o.value, label: g.label + ': ' + o.label, pressed: o.pressed };
                if (o.kind === 'swatch') { c.swatch = o.hex; } else { c.swatch = o.hex || null; c.swatchKind = o.kind; }
                if (o.kind === 'reset') { c.icon = 'colorReset'; }
                out.push(c);
            });
        });
        return out;
    }

    /**
     * 色の選択肢を選んだ（value = 欄 + ':' + 値 — frameColorGroups）: 色・透明・元に戻すは選んだフレームの全部に（1 回の undo）、ほかの色… は
     * OS の色の選び方を anchor（開いたボタンの要素・右クリックした所 { x, y }）の所に開く
     */
    function chooseFrameColor(value, anchor) {
        var m = /^(color|stroke|fill):(.*)$/.exec(String(value || ''));
        if (!m) { return; }
        if (m[2] === '#other') { openFrameColorPicker(m[1], anchor); return; }
        var patch = {};
        patch[m[1]] = m[2] === '' ? null : m[2];
        setSelectedFrameStyle(patch);
    }

    /**
     * D2「ほかの色…」: OS の色の選び方（input type=color — showPicker、無ければ click）を、今選んでいるフレームの part の欄に開く。選んでいる途中の
     * 色も描き（input）、決めた色（change）で終わる — どれも 1 回の undo（applyPickedFrameColor）。始めの色はその欄の色（無ければ描いている線 /
     * 中の色・既定なら青）
     */
    function openFrameColorPicker(part, anchor) {
        var frames = selectedFrames();
        if (!S || S.readOnly || !frames.length || FRAME_COLOR_PARTS.indexOf(part) < 0) { return; }
        var input = S.dom.frameColorInput;
        if (!input) {
            input = S.dom.frameColorInput = el('input', 'canvas-frame-color-input', { type: 'color', tabindex: '-1', 'aria-hidden': 'true' });
            S.dom.root.appendChild(input);
            on(input, 'input', function () { applyPickedFrameColor(input.value, false); });
            on(input, 'change', function () {
                applyPickedFrameColor(input.value, true);
                // 決めた後のキー（Delete・Cmd+Z・矢印）は canvas に（見えない入力に focus を残さない）
                if (S && document.activeElement === input) { S.dom.root.focus({ preventScroll: true }); }
            });
        }
        var st = M.frameStyle(frames[0]), cur = frames[0][part];
        var drawn = R.frameColorHex(part === 'fill' ? st.fill : st.stroke, frames[0]);   // 描いている色（パレットに無い色名は color — D1）
        var start = isCustomFrameColor(cur) ? cur : (R.colorHex(cur) || (drawn !== 'none' ? drawn : '') || '');
        input.value = /^#[0-9a-f]{6}$/i.test(start) ? start.toLowerCase() : '#3b82f6';
        // 色の選び方は入力の所に出る — 開いたボタンの下・右クリックした所
        var rr = S.dom.root.getBoundingClientRect(), ab = anchor && typeof anchor.getBoundingClientRect === 'function' ? anchor.getBoundingClientRect() : null;
        var x = ab ? ab.left : (anchor && typeof anchor.x === 'number' ? anchor.x : rr.left + rr.width / 2);
        var y = ab ? ab.bottom : (anchor && typeof anchor.y === 'number' ? anchor.y : rr.top + rr.height / 2);
        input.style.left = Math.round(x - rr.left) + 'px';
        input.style.top = Math.round(y - rr.top) + 'px';
        S.framePick = { part: part, ids: frames.map(function (it) { return it.id; }), top: null };
        try { if (typeof input.showPicker === 'function') { input.showPicker(); return; } } catch (e) { /* 開けない — 下の click */ }
        try { input.click(); } catch (e2) { /* 開けない */ }
    }

    /**
     * 「ほかの色…」で選んでいる途中（p = S.framePick）が今も続いているか: 選んでいるフレームが開いたときと同じで（選び直したら終わり — OS の色の
     * 選び方は閉じるまで開いたままなので、そのあとの色を開いたときのフレームに塗らない）、積んだ undo（p.top）が履歴の一番上のまま（undo / redo・
     * ほかの操作で履歴が進んだら終わり — 戻した色を、決めたとき（change）にもう一度塗らない）
     */
    function framePickAlive(p) {
        var now = selectedFrames().map(function (it) { return String(it.id); }).sort().join('\n');
        if (now !== p.ids.map(String).sort().join('\n')) { return false; }
        return !p.top || undoTop() === p.top;
    }

    /**
     * OS の色の選び方で選んだ色を、開いたときに選んでいたフレームの欄に書く（正典 setFrameStyle — #rrggbb）。選んでいる途中（input）は続けて
     * 同じ 1 回の undo（最初の 1 つだけ積む — 矢印キーの押し続けと同じ: S.undo の一番上が積んだ中身のうち）、決めた（change）で終わる。
     * 開いた後に読み取り専用になった・フレームが無くなったら何もしない。選び直した・履歴が進んだ（framePickAlive）ら塗らずに終わる（closePopups —
     * undo / redo・外の変更 — でも終わる）
     */
    function applyPickedFrameColor(value, done) {
        var p = S && S.framePick;
        if (!p) { return; }
        if (done) { S.framePick = null; }
        if (!framePickAlive(p)) { S.framePick = null; return; }
        var hex = String(value || '').toLowerCase();
        if (S.readOnly || !/^#[0-9a-f]{6}$/.test(hex)) { return; }
        var ids = p.ids.filter(function (id) { var it = M.findItem(S.doc, id); return !!it && it.type === 'frame'; });
        if (!ids.length) { return; }
        var patch = {};
        patch[p.part] = hex;
        if (p.top && undoTop() === p.top) {
            if (M.setFrameStyle(S.doc, ids, patch)) { render(); scheduleSave(); }
            return;
        }
        var before = snapshot();
        M.setFrameStyle(S.doc, ids, patch);
        if (snapshot() === before) { return; }
        pushUndo(before);
        p.top = before;
        render();
        scheduleSave();
    }

    /**
     * 右クリックの縦のメニューの、選んだものの見た目の項目（浮くパネルと同じ判定・同じ関数 — floatPanelOpIds）: フレーム = 角（角丸 / 直角）・
     * 線の種類（破線 / 実線）・色…（まとめて・線・中のメニュー — openFrameColorMenu）・アイコンを外す、アイコン = フレームにする（D4）
     */
    function styleMenuEntries(clientX, clientY) {
        var items = selectedItems(), ops = floatPanelOpIds(items, selectedEdgeList()), out = [];
        var has = function (id) { return ops.indexOf(id) >= 0; };
        if (has('frame-corner')) {
            out.push({ header: msg('canvasFrameCorner', 'Corners') });
            frameShapeChoices('corner').forEach(function (o) {
                out.push({ id: 'frame-corner-' + o.value, role: 'menuitemradio', checked: o.pressed, icon: o.icon, label: o.label, action: function () { setSelectedFrameStyle({ corner: o.value }); } });
            });
        }
        if (has('frame-line')) {
            out.push({ header: msg('canvasEdgeLineStyle', 'Line style') });
            frameShapeChoices('lineStyle').forEach(function (o) {
                out.push({ id: 'frame-line-' + o.value, role: 'menuitemradio', checked: o.pressed, preview: o.preview, label: o.label, action: function () { setSelectedFrameStyle({ lineStyle: o.value }); } });
            });
        }
        if (has('frame-color')) {
            if (out.length) { out.push({ sep: true }); }
            out.push({ id: 'frame-color', icon: 'palette', label: msg('canvasFrameColorMenu', 'Color…'), action: function () { openFrameColorMenu(clientX, clientY); } });
        }
        if (has('frame-unicon')) { out.push({ id: 'frame-unicon', icon: 'unicon', label: msg('canvasFrameRemoveIcon', 'Remove icon'), action: function () { setSelectedFrameStyle({ icon: null }); } }); }
        if (has('to-frame')) {
            out.push({ id: 'to-frame', icon: 'toFrame', label: msg('canvasIconToFrame', 'Make into a frame'), action: function () { convertIconsToFrames(items.map(function (it) { return it.id; })); } });
        }
        return out;
    }

    /**
     * 右クリックの「色…」: 同じ所に色のメニュー（まとめて・線・中の見出しと、色の丸の行 — 浮くパネルの色と同じ選択肢: frameColorGroups）。
     * キー・外のクリックで閉じるのは右クリックのメニューと同じ（openContextMenu）
     */
    function openFrameColorMenu(clientX, clientY) {
        if (S.readOnly || !selectedFrames().length) { return; }
        var entries = [];
        frameColorGroups().forEach(function (g) {
            var row = g.options.map(function (o) {
                var en = { id: 'frame-' + g.part + '-' + (o.kind === 'swatch' ? o.name : o.kind), role: 'menuitemradio', checked: o.pressed, label: g.label + ': ' + o.label };
                if (o.kind === 'swatch') { en.swatch = o.hex; } else { en.swatch = o.hex || null; en.swatchKind = o.kind; }
                if (o.kind === 'reset') { en.swatchIcon = 'colorReset'; }
                en.action = o.kind === 'other'
                    ? function () { openFrameColorPicker(g.part, { x: clientX, y: clientY }); }
                    : function () { chooseFrameColor(o.value, null); };
                return en;
            });
            entries.push({ header: g.label }, { row: row, label: g.label });
        });
        openContextMenu('frame-color', msg('canvasColor', 'Color'), entries, clientX, clientY);
    }

    // ── アイコンをフレームにする（spec 20261211-1911-canvas-frame-style-icon-frame D4）──
    //   右クリック・浮くパネルの「フレームにする」: アイコンの画像を host に読んでもらい（canvasExportImages — webview は画像の画素を読めない）、いちばん
    //   多い色（白・透明・灰色に近い色を除く — CanvasRender.imageDominantColor）を求めてから、選んだアイコンの全部を 1 回の undo でフレームにする（正典
    //   CanvasModel.iconToFrame — 直角・実線・角のアイコン・400 × 300・同じ id / 並び / レイヤー）。色が取れなければ・読めなければ・待ちきれなければ
    //   既定の色（color を書かない）。待っている間に消えた・アイコンでなくなったものはしない

    /** ids のうちアイコン（名前つきの画像）を、いちばん多い色を求めてからフレームにする（1 回の undo） */
    function convertIconsToFrames(ids) {
        if (!S || S.readOnly) { return; }
        var icons = (ids || []).map(function (id) { return M.findItem(S.doc, id); }).filter(function (it) { return M.isIconImage(it); });
        if (!icons.length) { return; }
        var job = { id: 'ifr' + (++S.reqSeq), ids: icons.map(function (it) { return it.id; }), timer: 0, done: false };
        var srcs = [];
        icons.forEach(function (it) { if (typeof it.src === 'string' && R.resolveImageSrc(it.src, '') && srcs.indexOf(it.src) < 0) { srcs.push(it.src); } });
        if (!srcs.length || !S.host || typeof S.host.requestCanvasExportImages !== 'function') { finishIconFrames(job, {}); return; }
        var st = S;
        S.iconFrameJobs[job.id] = job;
        job.timer = setTimeout(function () { if (S === st) { finishIconFrames(job, {}); } }, ICON_FRAME_COLOR_TIMEOUT_MS);
        S.host.requestCanvasExportImages(job.id, srcs);
    }

    /**
     * host が読んだアイコンの画像（canvasExportImages の返事 — 「フレームにする」の頼みのものだけ。true = この返事を受けた）: 画像ごとのいちばん多い色を
     * 求めて（読めない画像は無し）からフレームにする
     */
    function onIconFrameImages(m) {
        var job = m && S.iconFrameJobs[m.requestId];
        if (!job) { return false; }
        var st = S, colors = {}, pending = 0;
        (Array.isArray(m.images) ? m.images : []).forEach(function (r) {
            if (!r || typeof r.src !== 'string' || typeof r.dataUrl !== 'string' || !EXPORT_DATA_URL_RE.test(r.dataUrl)) { return; }
            pending++;
            R.imageDominantColor(r.dataUrl).then(function (hex) { colors[r.src] = hex || null; }, function () { colors[r.src] = null; }).then(function () {
                if (--pending === 0 && S === st) { finishIconFrames(job, colors); }
            });
        });
        if (!pending) { finishIconFrames(job, colors); }
        return true;
    }

    /** 「フレームにする」を終える（colors = src → #rrggbb | null）。1 回だけ（返事と待ちきれないときの両方から来る） */
    function finishIconFrames(job, colors) {
        if (job.done) { return; }
        job.done = true;
        clearTimeout(job.timer);
        delete S.iconFrameJobs[job.id];
        if (S.readOnly) { return; }
        // spec 20261212-1730-canvas-zorder-step-frame-fill D4: 作ったフレームはそのレイヤーの一番奥（正典 iconToFrame）。手前のアイコンから順に
        // 変えると、変えたフレームどうしは元のアイコンの並びのまま（VPC の上に subnet）。1 歩の中身は正典 CanvasModel.iconsToFrames（spec
        // 20261215-1541-mcp-canvas-write D1 — MCP の icon-to-frame も同じ関数。色は画像のいちばん多い色 — 選ぶ並びは頼んだときのまま）
        var made = change(function () {
            return M.iconsToFrames(S.doc, job.ids, function (it) { return colors && typeof it.src === 'string' ? colors[it.src] : null; });
        }) || [];
        if (made.length) { setSelection(made, []); }
    }

    // ── 矢印の端・向き ──

    /**
     * 選んだ矢印の key（fromEnd / toEnd）の矢じりを付け外しする。全部に付いていれば外し、それ以外は矢じりの無いものに矢印を付ける
     * （三角・ひし形の矢じりはそのまま — spec 20261207-1142-canvas-shapes-uml D5）。1 回の undo
     */
    function toggleEdgeEnd(key) {
        var edges = selectedEdgeList();
        if (!edges.length) { return; }
        var off = edgeEndPressed(edges, key) === 'true';
        change(function () {
            edges.forEach(function (e) {
                if (!off && M.edgeEnds(e)[key] !== 'none') { return; }
                var patch = {}; patch[key] = off ? 'none' : 'arrow'; M.updateEdge(S.doc, e.id, patch);
            });
        });
    }

    /** 選んだ矢印の key（fromEnd / toEnd）の矢じりの形を kind にする（D5 — 正典 CanvasModel.EDGE_ENDS の値だけ。1 回の undo） */
    function setEdgeEndKind(key, kind) {
        var edges = selectedEdgeList();
        if (!edges.length || M.EDGE_ENDS.indexOf(kind) < 0) { return; }
        change(function () { edges.forEach(function (e) { var patch = {}; patch[key] = kind; M.updateEdge(S.doc, e.id, patch); }); });
    }

    /** 選んだ矢印の向きを反対にする（from と to を入れ替える — 正典 CanvasModel.reverseEdges。1 回の undo） */
    function reverseSelectedEdges() {
        var ids = selectedEdgeList().map(function (e) { return e.id; });
        if (!ids.length) { return; }
        change(function () { M.reverseEdges(S.doc, ids); });
    }

    // ── 線の種類・太さ・色（round2 D4 — 右クリックのメニューとツールバーの「線の種類」の共通）──

    /** 線の種類・太さの選択肢（値の並びは正典 CanvasModel.EDGE_STYLES / EDGE_WIDTHS） */
    function edgeStrokeChoices() {
        var labels = {
            solid: msg('canvasEdgeStyleSolid', 'Solid'), dashed: msg('canvasEdgeStyleDashed', 'Dashed'), dotted: msg('canvasEdgeStyleDotted', 'Dotted'),
            thin: msg('canvasEdgeWidthThin', 'Thin'), normal: msg('canvasEdgeWidthNormal', 'Normal'), thick: msg('canvasEdgeWidthThick', 'Thick')
        };
        return M.EDGE_STYLES.map(function (v) { return { key: 'style', value: v, label: labels[v] || v }; })
            .concat(M.EDGE_WIDTHS.map(function (v) { return { key: 'width', value: v, label: labels[v] || v }; }));
    }

    /** 選んだ矢印の線の key（style / width）が全部 value = 'true'・一部 'mixed'・無い 'false'（正典 CanvasModel.edgeStroke で読む） */
    function edgeStrokeState(edges, key, value) {
        var on = edges.filter(function (e) { return M.edgeStroke(e)[key] === value; }).length;
        return edges.length && on === edges.length ? 'true' : (on ? 'mixed' : 'false');
    }

    /** 選んだ矢印の色が全部 color（null = 既定の色 — 欄が無い）= 'true'・一部 'mixed'・無い 'false' */
    function edgeColorState(edges, color) {
        var on = edges.filter(function (e) { return (e.color || null) === color; }).length;
        return edges.length && on === edges.length ? 'true' : (on ? 'mixed' : 'false');
    }

    /** 選んだ矢印の線の種類・太さを変える（1 回の undo。既定でない値を使うと version 2 — 正典 updateEdge） */
    function setEdgeStroke(key, value) {
        var edges = selectedEdgeList();
        if (!edges.length) { return; }
        change(function () { edges.forEach(function (e) { var p = {}; p[key] = value; M.updateEdge(S.doc, e.id, p); }); });
    }

    /** 線の形の選択肢（spec 20261207-1140-canvas-lines D6 — 値の並びは正典 CanvasModel.EDGE_ROUTES） */
    function edgeRouteChoices() {
        var labels = {
            straight: msg('canvasEdgeRouteStraight', 'Straight'), elbow: msg('canvasEdgeRouteElbow', 'Elbow'), curve: msg('canvasEdgeRouteCurve', 'Curved')
        };
        return M.EDGE_ROUTES.map(function (v) { return { value: v, label: labels[v] || v, icon: ROUTE_ICONS[v] }; });
    }

    /** 選んだ線の形が全部 value = 'true'・一部 'mixed'・無い 'false'（正典 CanvasModel.edgeRoute で読む — 知らない値は直線） */
    function edgeRouteState(edges, value) {
        var on = edges.filter(function (e) { return M.edgeRoute(e) === value; }).length;
        return edges.length && on === edges.length ? 'true' : (on ? 'mixed' : 'false');
    }

    /** 選んだ線の形を変える（1 回の undo。折れ線・曲線は version 2 — 正典 updateEdge） */
    function setEdgeRoute(value) {
        var edges = selectedEdgeList();
        if (!edges.length || M.EDGE_ROUTES.indexOf(value) < 0) { return; }
        change(function () { edges.forEach(function (e) { M.updateEdge(S.doc, e.id, { route: value }); }); });
    }

    // ── 線の形の決め方・曲がり点（spec 20261211-1925-canvas-line-bend-points — 形・点の欄は正典 CanvasModel の「── 曲がり点 ──」）──

    /** 形の決め方の選択肢（D2: 自動 / 手動 — 浮くパネル・右クリック） */
    function edgeBendChoices() {
        return [
            { value: 'auto', label: msg('canvasEdgeBendAuto', 'Automatic'), icon: 'bendAuto' },
            { value: 'manual', label: msg('canvasEdgeBendManual', 'Manual'), icon: 'bendManual' }
        ];
    }

    /** 選んだ線が全部 手動（manual = true）/ 自動 = 'true'・一部 'mixed'・無い 'false'（正典 CanvasModel.isManualEdge で読む） */
    function edgeBendState(edges, manual) {
        return pressedState(edges, function (e) { return M.isManualEdge(e) === manual; });
    }

    /**
     * D2: 選んだ線を手動 / 自動にする（1 回の undo）。手動にしたとき覚えた点が無ければ今の自動の形から点を作り、あれば戻す。自動に戻しても
     * 点は覚えたまま（正典 setEdgesManual — 選んだ線をまとめて 1 回で。自動にするのは手動で描いている線だけ — 知らない値の manual は変えない）
     */
    function setEdgeBendMode(manual) {
        var edges = selectedEdgeList().filter(function (e) { return manual || M.isManualEdge(e); });
        if (!edges.length) { return; }
        change(function () { M.setEdgesManual(S.doc, edges.map(function (e) { return e.id; }), !!manual); });
    }

    /** D3:「形を元に戻す」— 選んだ手動の線の曲がり点を全部消す（手動のまま — 点の無い形。1 回の undo） */
    function resetEdgeBends() {
        var edges = selectedEdgeList().filter(function (e) { return M.isManualEdge(e); });
        if (!edges.length) { return; }
        change(function () { edges.forEach(function (e) { M.setEdgePoints(S.doc, e.id, []); }); });
    }

    /** 線のメニュー（openEdgeMenu）の形の決め方の項目: 見出し・自動 / 手動の radio・「形を元に戻す」（選んだ線に曲がり点のある手動の線があるとき） */
    function edgeBendMenuEntries(edges) {
        var out = [{ header: msg('canvasEdgeBendMode', 'Shape (automatic / manual)') }];
        edgeBendChoices().forEach(function (o) {
            out.push({
                id: 'edge-bend-' + o.value, role: 'menuitemradio', checked: edgeBendState(edges, o.value === 'manual'), icon: o.icon,
                label: o.label, action: function () { setEdgeBendMode(o.value === 'manual'); }
            });
        });
        if (edges.some(function (e) { return M.isManualEdge(e) && Array.isArray(e.points) && e.points.length; })) {
            out.push({ id: 'edge-bend-reset', icon: 'bendAuto', label: msg('canvasEdgeBendReset', 'Reset shape'), action: resetEdgeBends });
        }
        return out;
    }

    /** D3: 線 id の曲がり点 index を消す（白い丸のダブルクリック・右クリックの「点を消す」— 1 回の undo） */
    function deleteBendPoint(id, index) {
        var e = M.findEdge(S.doc, id), pts = e && M.isManualEdge(e) && Array.isArray(e.points) ? e.points : null;
        if (S.readOnly || !pts || !(index >= 0 && index < pts.length)) { return; }
        var next = pts.filter(function (p, i) { return i !== index; });
        change(function () { M.setEdgePoints(S.doc, id, next); });
    }

    /**
     * D3: 曲がり点の白い丸の右クリック — その線を選び、「点を消す」「形を元に戻す」のメニュー（キー・閉じ方は線のメニューと同じ — openContextMenu）
     */
    function openBendPointMenu(edgeId, index, clientX, clientY) {
        if (!M.findEdge(S.doc, edgeId)) { return; }
        if (!S.selectedEdges[edgeId] || selectedEdgeList().length !== 1) { setSelection([], [edgeId]); }
        openContextMenu('edge-bend', msg('canvasEdgeBendMenuLabel', 'Bend point'), [
            { id: 'edge-bend-delete', icon: 'trash', label: msg('canvasEdgeBendDelete', 'Delete point'), action: function () { deleteBendPoint(edgeId, index); } },
            { id: 'edge-bend-reset', icon: 'bendAuto', label: msg('canvasEdgeBendReset', 'Reset shape'), action: resetEdgeBends }
        ], clientX, clientY);
    }

    /** 選んだ矢印の色（パレットの名前。null = 既定の色 — 欄を消す）。1 回の undo */
    function setEdgeColor(color) {
        var edges = selectedEdgeList();
        if (!edges.length) { return; }
        change(function () { edges.forEach(function (e) { M.updateEdge(S.doc, e.id, { color: color || null }); }); });
    }

    /** 選んだ矢印だけを消す（線のメニューの「削除」— 選んでいる item は消さない）。1 回の undo（正典 CanvasModel.removeSelection の線だけ — MCP の remove の edges と同じ） */
    function deleteSelectedEdges() {
        var eids = Object.keys(S.selectedEdges);
        if (!eids.length) { return; }
        change(function () { M.removeSelection(S.doc, [], eids); });
        setSelection(selectedIds(), []);
    }

    /** 線の種類・太さの見本（本物の線と同じ間隔・太さの比 — canvas.css の .canvas-edge[data-style] / [data-width]） */
    function strokePreview(key, value) {
        var svg = R.svgEl('svg', { 'class': 'canvas-stroke-preview', viewBox: '0 0 28 8', width: '28', height: '8', 'aria-hidden': 'true', focusable: 'false' });
        var w = key === 'width' ? ({ thin: 1, normal: 2, thick: 4 }[value] || 2) : 2;
        var line = R.svgEl('path', { d: 'M2 4H26', fill: 'none', stroke: 'currentColor', 'stroke-width': String(w) });
        if (key === 'style' && value === 'dashed') { line.setAttribute('stroke-dasharray', '6 4'); }
        if (key === 'style' && value === 'dotted') { line.setAttribute('stroke-dasharray', '0 5'); line.setAttribute('stroke-linecap', 'round'); }
        svg.appendChild(line);
        return svg;
    }

    /** ツールバーの「線の種類」の選択肢を出す（ボタンの下）/ 隠す */
    function showEdgeStylePop(show) {
        var pop = S.dom.edgeStylePop, b = toolBtn('edge-style');
        if (!pop) { return; }
        if (show && b) { pop.style.left = b.offsetLeft + 'px'; }
        pop.hidden = !show;
        if (b) { b.setAttribute('aria-expanded', show ? 'true' : 'false'); }
    }

    // ── コピー・貼り付け ──

    /**
     * 選んだ item と線を中のクリップボードに写す（消さない — 切り取りの削除は cut イベントの後: onCut）。選んだ線の、写さない item に
     * 付いた端はその場の点にする（spec 20261207-1140-canvas-lines — 正典 extractFragment）。両端とも選んだ item に付いた線のうち、
     * 非表示・ロックのレイヤーの線は写さない（選べない・見えないものを貼り付けで今のレイヤーに出さない — spec 20261207-1141-canvas-layers D4 / D5）。
     * 断片は正典 CanvasModel.copyFragment（spec 20261215-1541-mcp-canvas-write D1 — MCP の copy も同じ関数）
     */
    function copySelection() {
        var ids = selectedIds(), eids = Object.keys(S.selectedEdges);
        if (!ids.length && !eids.length) { return null; }
        var frag = M.copyFragment(S.doc, ids, eids);
        if (!frag.items.length && !frag.edges.length) { return null; }
        S.clipboard = { fragment: frag, text: CLIP_MARKER + JSON.stringify(frag), pasteCount: 0 };
        return S.clipboard;
    }

    /** 中のクリップボードの断片を貼る（1 回の undo）。貼った item の id を返す（out.edges に貼った線の id）。貼ったものを選ぶ */
    function pasteInternal(fragment, out) {
        var hasItems = !!(fragment && fragment.items && fragment.items.length), hasEdges = !!(fragment && fragment.edges && fragment.edges.length);
        if (S.readOnly || (!hasItems && !hasEdges)) { return []; }
        S.clipboard = S.clipboard || { fragment: fragment, pasteCount: 0 };
        S.clipboard.pasteCount = (S.clipboard.pasteCount || 0) + 1;
        var off = M.PASTE_OFFSET * S.clipboard.pasteCount;   // 20 × 貼った回数（MCP の copy の既定のずらしも同じ — 正典 PASTE_OFFSET）
        var pasted = {};
        var ids = change(function () { return M.pasteFragment(S.doc, fragment, off, off, pasted); }) || [];
        var eids = (pasted.edges || []).filter(function (id) { return !!M.findEdge(S.doc, id); });
        if (out) { out.edges = eids; }
        // 線だけを貼ったら線を選ぶ（item と一緒なら item — 今までどおり。点の端の線は item と一緒に動かせるよう一緒に選ぶ）
        setSelection(ids, eids.filter(function (id) { return !ids.length || M.edgeHasFreeEnd(M.findEdge(S.doc, id)); }));
        return ids;
    }

    /**
     * Cmd+V の fallback（paste イベントが CLIPBOARD_FALLBACK_MS のうちに来なかった）: 中のクリップボードを貼り、その 1 歩を覚える
     * （before = change が undo に積んだ貼る前の中身・after = 貼った直後の中身）。遅れて別の中身の paste が届いたら
     * revertFallbackPaste で取り消す
     */
    function pasteFallback() {
        var clip = S.clipboard;
        var countBefore = clip.pasteCount || 0;
        var out = {};
        var ids = pasteInternal(clip.fragment, out);
        if (!ids.length && !(out.edges && out.edges.length)) { return; }
        S.pasteFallback = {
            at: Date.now(), ids: ids, edgeIds: out.edges || [], clip: clip, pasteCountBefore: countBefore,
            before: undoTop(), after: snapshot()
        };
    }

    /**
     * fallback で貼った中のクリップボードを取り消す（遅れて届いた paste が別の中身だったとき — その中身を貼る前に呼ぶ。両方を残さない）。
     * fallback の貼り付けが今も最後の 1 歩（undo の一番上が貼る前の中身・doc が貼った直後のまま）なら、その 1 歩を履歴ごと外す
     * （redo にも積まない — 貼るつもりのなかった中身）。そうでなければ（その後に動かした・外の変更で読み直した など）、
     * 貼った item のうち残っているものを消す（1 回の undo）
     */
    function revertFallbackPaste(fb) {
        if (!fb || S.readOnly) { return; }
        cancelInteraction();
        if (fb.before !== null && undoTop() === fb.before && snapshot() === fb.after) {
            S.undo.pop();
            S.redo = [];
            restore(fb.before);
            render();
            scheduleSave();
        } else {
            var left = fb.ids.filter(function (id) { return !!M.findItem(S.doc, id); });
            var leftEdges = (fb.edgeIds || []).filter(function (id) { return !!M.findEdge(S.doc, id); });
            if (left.length || leftEdges.length) {
                change(function () {
                    if (leftEdges.length) { M.removeEdges(S.doc, leftEdges); }
                    if (left.length) { M.removeItems(S.doc, left); }
                });
                setSelection(selectedIds().filter(function (id) { return !!M.findItem(S.doc, id); }),
                    Object.keys(S.selectedEdges).filter(function (id) { return !!M.findEdge(S.doc, id); }));
            }
        }
        // 次の Cmd+V のずらし幅も貼る前に戻す（同じクリップボードのまま）
        if (S.clipboard === fb.clip) { fb.clip.pasteCount = fb.pasteCountBefore; }
    }

    var FRACTAL_LINK_RE = /^fractal:\/\/\S+$/;
    /**
     * Fractal の「In-App リンクをコピー」の形（`[タイトル](fractal://…)`）と `<fractal://…>` を URL だけにする。
     * タイトルは捨てる（カードの表示は開くたびに元から引く — D2）。URL は encodeURIComponent 済みで空白を含まないので
     * 最後の `)` までを URL とする（id に `(` `)` があっても切れない）
     */
    function linkLineToUrl(line) {
        var m = /^\[[^\]]*\]\((fractal:\/\/\S+)\)$/.exec(line) || /^<(fractal:\/\/[^>\s]+)>$/.exec(line);
        return m ? m[1] : line;
    }
    /** ファイルパスに見えるか（絶対パス / file:// / ~ / Windows のドライブ） */
    function looksLikePath(line) {
        return /^file:\/\//i.test(line) || /^\//.test(line) || /^~[\/\\]/.test(line) || /^[a-zA-Z]:[\\\/]/.test(line) || /^\\\\/.test(line);
    }

    /**
     * 貼った文字を置く（D8）: 行ごとに fractal://（`[タイトル](fractal://…)` も）はそのままカード、パスは host で In-App リンク・
     * 画像（images/ へ写す）へ。それ以外（普通の文字・混ざった文字）は付箋 1 枚にする。
     */
    function pasteText(text, world) {
        if (S.readOnly) { return; }
        var raw = String(text || '');
        if (raw.indexOf(CLIP_MARKER) === 0) {
            try { pasteInternal(JSON.parse(raw.slice(CLIP_MARKER.length))); } catch (e) { /* noop */ }
            return;
        }
        var lines = raw.split(/\r?\n/).map(function (l) { return linkLineToUrl(l.trim()); }).filter(function (l) { return l; });
        if (!lines.length) { return; }
        var allLinkish = lines.every(function (l) { return FRACTAL_LINK_RE.test(l) || looksLikePath(l); });
        if (!allLinkish) {
            placeNewItem('sticky', { text: raw.replace(/\r\n?/g, '\n').replace(/\n+$/, '') }, world);
            return;
        }
        var paths = lines.filter(function (l) { return !FRACTAL_LINK_RE.test(l); });
        if (!paths.length) { addLinkCards(lines, world); return; }
        if (!S.host || typeof S.host.resolveCanvasPastePaths !== 'function') {
            finishPaste(lines, lines.map(function (l) { return FRACTAL_LINK_RE.test(l) ? { link: l } : null; }), world);
            return;
        }
        var reqId = 'p' + (++S.reqSeq);
        S.pasteRequests[reqId] = { lines: lines, world: world || viewCenterWorld() };
        S.host.resolveCanvasPastePaths(reqId, paths);
    }

    /**
     * 貼った行を置く。results[j] = lines[j] の置き方: { link }（リンクカード）/ { image: { src, nw, nh } }（画像）/
     * { file: { src, name, size } }（ファイルのカード — round2 D1）/ { skip: true }（写せなかった画像・ファイル — 置かない）/
     * null（文字の付箋に回す）。
     * 並べ方: リンクカード（3 列）→ その下に画像（3 枚ずつの行）→ その下にファイルのカード（3 列）→ その下に残りの文字の付箋 1 枚。
     * どれも base.x を真ん中に揃える
     */
    function finishPaste(lines, results, world) {
        var urls = [], pics = [], files = [], rest = [];
        lines.forEach(function (l, j) {
            var r = results[j];
            if (r && r.link) { urls.push(r.link); }
            else if (r && r.image) { pics.push(r.image); }
            else if (r && r.file) { files.push(r.file); }
            else if (!(r && r.skip)) { rest.push(l); }
        });
        var base = world || viewCenterWorld();
        var gap = 20;
        var rows = Math.ceil(urls.length / 3);
        var ids = urls.length ? addLinkCards(urls, base) : [];
        // 次の段の上端（リンクカードの下。リンクカードが無ければ null = 最初の段の真ん中を base.y に）
        var top = urls.length ? base.y - M.DEFAULTS.link.h / 2 + rows * (M.DEFAULTS.link.h + gap) : null;
        if (pics.length) {
            var placed = addImageItems(pics, base, top);
            ids = ids.concat(placed.ids);
            top = placed.bottom + gap;
        }
        if (files.length) {
            var placedFiles = addFileCards(files, base, top);
            ids = ids.concat(placedFiles.ids);
            top = placedFiles.bottom + gap;
        }
        if (rest.length) {
            var y = (pics.length || files.length) ? top + M.DEFAULTS.sticky.h / 2 : base.y + (urls.length ? rows * (M.DEFAULTS.link.h + gap) : 0);
            var st = placeNewItem('sticky', { text: rest.join('\n') }, { x: base.x, y: y });
            if (st) { ids.push(st.id); }
        }
        if (ids.length) { setSelection(ids); }
    }

    /**
     * host の返事（貼ったパス → In-App リンク / 画像 — D8）。行と結果は path（host は受け取った文字のまま返す）で突き合わせる
     * （同じパスが 2 行あれば、結果も届いた順に 1 つずつ）。画像は元の大きさを読んでから置く（画像の貼り付けと同じ大きさの決め方）
     */
    function onPastePathsResolved(m) {
        var req = S.pasteRequests[m.requestId];
        if (!req) { return; }
        delete S.pasteRequests[m.requestId];
        var byPath = Object.create(null);
        (Array.isArray(m.results) ? m.results : []).forEach(function (r) {
            if (r && typeof r.path === 'string') { (byPath[r.path] = byPath[r.path] || []).push(r); }
        });
        var pics = [], tooLarge = false, failed = false, fileTooLarge = false, fileFailed = false;
        var results = req.lines.map(function (l) {
            if (FRACTAL_LINK_RE.test(l)) { return { link: l }; }
            var r = byPath[l] && byPath[l].length ? byPath[l].shift() : null;
            if (!r) { return null; }
            if (typeof r.link === 'string' && FRACTAL_LINK_RE.test(r.link)) { return { link: r.link }; }
            if (typeof r.imageSrc === 'string' && r.imageSrc) {
                var p = { src: r.imageSrc, nw: 0, nh: 0 };
                pics.push(p);
                return { image: p };
            }
            if (r.imageError) {
                // 写せなかった画像（大きすぎる・読めない・書けない・canvas が note に無い）は置かない — 画像の貼り付けと同じく知らせるだけ
                if (r.imageError === 'too-large') { tooLarge = true; } else { failed = true; }
                return { skip: true };
            }
            // 画像でないファイル（round2 D1）: host が note の files/ へ写した → ファイルのカード。写せなかったものは置かずに知らせる（D9）
            if (typeof r.fileSrc === 'string' && r.fileSrc) {
                return { file: { src: r.fileSrc, name: typeof r.fileName === 'string' ? r.fileName : '', size: r.fileSize } };
            }
            if (r.fileError) {
                if (r.fileError === 'too-large') { fileTooLarge = true; } else { fileFailed = true; }
                return { skip: true };
            }
            return null;
        });
        if (tooLarge) { showNotice(msg('canvasImageTooLarge', 'The image is too large.')); }
        else if (failed) { showNotice(msg('canvasImageSaveFailed', 'Could not save the image.')); }
        else if (fileTooLarge) { showNotice(msg('canvasFileTooLarge', 'The file is too large (max 50 MB).')); }
        else if (fileFailed) { showNotice(msg('canvasFileSaveFailed', 'Could not save the file.')); }
        measureImages(pics, function () { finishPaste(req.lines, results, req.world); });
    }

    /**
     * 写した画像の元の大きさ（p.nw / p.nh）を imageBaseUri + src から読み、読み終えたら done。読めない・IMAGE_MEASURE_TIMEOUT_MS を
     * 過ぎたものは 0（既定の大きさ）。待つ間に canvas が閉じた・ほかの canvas に変わったら done を呼ばない（別の canvas に置かない）
     */
    function measureImages(pics, done) {
        var st = S, left = pics.length, finished = false, timer = 0;
        function finish() {
            if (finished) { return; }
            finished = true;
            clearTimeout(timer);
            if (S && S === st) { done(); }
        }
        if (!left) { finish(); return; }
        timer = setTimeout(finish, IMAGE_MEASURE_TIMEOUT_MS);
        pics.forEach(function (p) {
            var url = R.resolveImageSrc(p.src, S.imageBaseUri);
            if (!url) { if (--left === 0) { finish(); } return; }
            var img = new Image();
            img.onload = function () { p.nw = img.naturalWidth; p.nh = img.naturalHeight; if (--left === 0) { finish(); } };
            img.onerror = function () { if (--left === 0) { finish(); } };
            img.src = url;
        });
    }

    /**
     * 画像の item を並べて置く（1 回の undo）。pics: [{ src, nw, nh }]。3 枚ずつの行にし、行は base.x を真ん中に揃える。
     * top = 最初の行の上端（null なら最初の行の真ん中を base.y に — 1 枚なら base が画像の真ん中）。@returns { ids, bottom }
     */
    function addImageItems(pics, base, top) {
        var gap = 20, cols = 3;
        var sized = pics.map(function (p) { var s = imageItemSize(p.nw, p.nh); return { src: p.src, w: s.w, h: s.h }; });
        var rows = [];
        for (var i = 0; i < sized.length; i += cols) { rows.push(sized.slice(i, i + cols)); }
        var rowH = function (row) { return Math.max.apply(null, row.map(function (p) { return p.h; })); };
        var y = (top === null || top === undefined) ? base.y - rowH(rows[0]) / 2 : top;
        var ids = change(function () {
            var out = [];
            rows.forEach(function (row) {
                var x = base.x - (row.reduce(function (a, p) { return a + p.w; }, 0) + gap * (row.length - 1)) / 2;
                row.forEach(function (p) {
                    out.push(M.addItem(S.doc, 'image', { src: p.src, w: p.w, h: p.h, x: Math.round(x), y: Math.round(y) }).id);
                    x += p.w + gap;
                });
                y += rowH(row) + gap;
            });
            return out;
        }) || [];
        return { ids: ids, bottom: y - gap };
    }

    /**
     * ファイルのカードを並べて置く（1 回の undo — round2 D1）。files: [{ src, name, size }]。3 列の行にし、行は base.x を真ん中に揃える。
     * top = 最初の行の上端（null なら最初の行の真ん中を base.y に）。@returns { ids, bottom }
     */
    function addFileCards(files, base, top) {
        var d = M.DEFAULTS.file, gap = 20, cols = Math.min(3, files.length);
        var x0 = base.x - (cols * d.w + (cols - 1) * gap) / 2;
        var y0 = (top === null || top === undefined) ? base.y - d.h / 2 : top;
        var rows = Math.ceil(files.length / 3);
        var ids = change(function () {
            return files.map(function (f, i) {
                return M.addItem(S.doc, 'file', {
                    src: f.src, name: f.name, size: f.size,
                    x: Math.round(x0 + (i % 3) * (d.w + gap)), y: Math.round(y0 + Math.floor(i / 3) * (d.h + gap))
                }).id;
            });
        }) || [];
        return { ids: ids, bottom: y0 + rows * (d.h + gap) - gap };
    }

    // ── 画像 ──

    /**
     * connect = つなぐ候補の「画像」から選んだとき（round2 D6）の置き方（connectTarget の形）: 最初の 1 枚をそこに置いて元からつなぐ
     */
    function handleImageFiles(files, world, connect) {
        if (S.readOnly) { return; }
        var list = Array.prototype.filter.call(files || [], function (f) { return f && /^image\//.test(f.type || ''); });
        var base = world || (connect && connect.world) || viewCenterWorld();
        list.forEach(function (f, i) {
            if (f.size > MAX_IMAGE_BYTES) {
                showNotice(msg('canvasImageTooLarge', 'The image is too large.'));
                return;
            }
            var reader = new FileReader();
            var link = i === 0 ? connect : null;
            reader.onload = function () {
                var dataUrl = String(reader.result || '');
                var img = new Image();
                img.onload = function () { sendImage(dataUrl, f.name || '', img.naturalWidth, img.naturalHeight, { x: base.x + i * 24, y: base.y + i * 24 }, link); };
                img.onerror = function () { sendImage(dataUrl, f.name || '', 0, 0, { x: base.x + i * 24, y: base.y + i * 24 }, link); };
                img.src = dataUrl;
            };
            reader.readAsDataURL(f);
        });
    }

    /**
     * 画像の item の大きさ（元の大きさ nw × nh — 読み込んだ画像の naturalWidth / naturalHeight から）: 正典 CanvasModel.imageItemSize（大きい画像は
     * 長い辺を 480 に、小さすぎる画像は長い辺を 64 に — 縦横比は保つ。分からなければ既定の大きさ）。貼った画像（data）と画像のファイルのパスの共通。
     * spec 20261215-1541-mcp-canvas-write D1: MCP の place も同じ関数（画像のファイルの頭から読んだ大きさを渡す）
     */
    function imageItemSize(nw, nh) {
        return M.imageItemSize(nw, nh);
    }

    function sendImage(dataUrl, fileName, nw, nh, world, connect) {
        if (!S.host || typeof S.host.saveCanvasImage !== 'function') { return; }
        var size = imageItemSize(nw, nh);
        var reqId = 'img' + (++S.reqSeq);
        S.imageRequests[reqId] = { world: world, w: size.w, h: size.h, connect: connect || null };
        S.host.saveCanvasImage(reqId, dataUrl, fileName);
    }

    function onImageSaved(m) {
        var req = S.imageRequests[m.requestId];
        if (!req) { return; }
        delete S.imageRequests[m.requestId];
        if (req.asFile) {
            // ファイルのカード（round2 D1）: host が note の files/ へ写した先・名前・大きさ。写せなかったら置かずに知らせる（D9）
            if (!m.src || m.error) {
                showNotice(m.error === 'too-large' ? msg('canvasFileTooLarge', 'The file is too large (max 50 MB).') : msg('canvasFileSaveFailed', 'Could not save the file.'));
                return;
            }
            var fprops = { src: String(m.src), name: typeof m.name === 'string' && m.name ? m.name : req.name, size: typeof m.size === 'number' ? m.size : req.size };
            // round2 D6: つなぐ候補の「ファイル」から選んだもの — その所に置いて元からつなぐ（1 回の undo）
            if (req.connect) { createConnected(req.connect, 'file', fprops); return; }
            placeNewItem('file', fprops, req.world);
            return;
        }
        if (!m.src || m.error) {
            showNotice(msg('canvasImageSaveFailed', 'Could not save the image.'));
            return;
        }
        if (req.connect) { createConnected(req.connect, 'image', { src: String(m.src), w: req.w, h: req.h }); return; }
        placeNewItem('image', { src: String(m.src), w: req.w, h: req.h }, req.world);
    }

    /** 画像の type のファイルか（画像は今までどおり画像の item — round2 D1。ほかはファイルのカード） */
    function isImageFile(f) { return !!f && /^image\//.test(f.type || ''); }

    /**
     * 選んだ・貼った・落としたファイルを置く: 画像は画像の item、ほかはファイルのカード（間隔をずらして並べる）。
     * connect = つなぐ候補の「ファイル」から選んだときの置き方（最初の 1 つをそこに置いて元からつなぐ — round2 D6）
     */
    function handlePickedFiles(files, world, connect) {
        var list = Array.prototype.slice.call(files || []).filter(function (f) { return !!f; });
        var images = list.filter(isImageFile), others = list.filter(function (f) { return !isImageFile(f); });
        if (images.length) { handleImageFiles(images, world, connect); }
        if (others.length) { handleOtherFiles(others, world, images.length, images.length ? null : connect); }
    }

    /**
     * 画像でないファイルを note の files/ へ写してファイルのカードにする（round2 D1 — 保存は host。中身を data URL で渡す）。
     * MAX_FILE_BYTES（ツリーの添付の取り込みと同じ）を超えるものは置かずに知らせる（D9）。startIndex = 並べる位置の続き
     */
    function handleOtherFiles(files, world, startIndex, connect) {
        if (S.readOnly) { return; }
        var st = S;
        var base = world || (connect && connect.world) || viewCenterWorld();
        Array.prototype.forEach.call(files || [], function (f, j) {
            var i = (startIndex || 0) + j;
            if (f.size > MAX_FILE_BYTES) {
                showNotice(msg('canvasFileTooLarge', 'The file is too large (max 50 MB).'));
                return;
            }
            var reader = new FileReader();
            reader.onload = function () {
                if (S !== st) { return; }   // 読む間に canvas を閉じた・ほかの canvas に変わった（別の canvas に置かない）
                sendFile(String(reader.result || ''), f.name || '', f.size, { x: base.x + i * 24, y: base.y + i * 24 }, j === 0 ? connect : null);
            };
            // フォルダ（Finder から落としたフォルダは中身の読めない File になる）・読めないファイル
            reader.onerror = function () { if (S === st) { showNotice(msg('canvasFileSaveFailed', 'Could not save the file.')); } };
            reader.readAsDataURL(f);
        });
    }

    function sendFile(dataUrl, fileName, size, world, connect) {
        if (!S.host || typeof S.host.saveCanvasImage !== 'function') { return; }
        var reqId = 'file' + (++S.reqSeq);
        S.imageRequests[reqId] = { world: world, asFile: true, name: fileName, size: size, connect: connect || null };
        S.host.saveCanvasImage(reqId, dataUrl, fileName, { asFile: true });
    }

    var _noticeTimer = 0;
    /** 知らせを出す（ms の後に消す — 既定 4 秒。読んで直すことのある長い知らせは長く: EXPORT_ERROR_NOTICE_MS） */
    function showNotice(text, ms) {
        var n = S.dom.notice;
        n.textContent = text;
        n.hidden = false;
        clearTimeout(_noticeTimer);
        _noticeTimer = setTimeout(function () { n.hidden = true; }, ms > 0 ? ms : 4000);
    }

    // ── つなぐ先の候補（矢印のハンドルを何もない所で離したとき — Miro / FigJam と同じ）──
    //   選ぶとそこ（離した所が真ん中）に既定の大きさ・色（CanvasModel.DEFAULTS）で作り、元の item から矢印を引く（1 回の undo）。
    //   Esc・外のクリック・ホイールでは何も作らない。読み取り専用ではハンドルが出ないので開かない
    //   round2 D6:「リンクを置く…」「画像」「ファイル」も（選ぶ画面 — リンクのポップアップ・ファイルの選択 — の後に、同じ所に置いてつなぐ）。
    //   round2 D7 / D8: Cmd+矢印の候補も同じ（mode 'dir' — 元から dir の向きに PLACE_GAP あけて置く。mode 'drop' = 離した所が真ん中）

    /**
     * 候補。drop = 青丸を何も無い所で離したとき（mode 'drop'）: 最後に「線だけ」（離した所で先の空いた線 — spec 20261207-1140-canvas-lines
     * D3）。Cmd+矢印・青丸のクリック（mode 'dir'）は離した所が無いので出さない
     */
    function connectChoices(drop) {
        var list = [
            { kind: 'sticky', type: 'sticky', label: msg('canvasAddSticky', 'Sticky note') },
            { kind: 'text', type: 'text', label: msg('canvasAddText', 'Text') },
            { kind: 'rect', type: 'shape', shape: 'rect', label: msg('canvasAddRect', 'Rectangle') },
            { kind: 'ellipse', type: 'shape', shape: 'ellipse', label: msg('canvasAddEllipse', 'Ellipse') },
            { kind: 'diamond', type: 'shape', shape: 'diamond', label: msg('canvasAddDiamond', 'Diamond') },
            // spec 20261207-1142-canvas-shapes-uml D2: 図形の一覧から選んで置いてつなぐ（選ぶ形 — startShapePick）
            { kind: 'shapes', label: msg('canvasShapeMore', 'Shapes…') },
            { kind: 'link', label: msg('canvasPlaceLink', 'Place link…') },
            { kind: 'image', label: msg('canvasAddImage', 'Image') },
            { kind: 'file', label: msg('canvasAddFile', 'File') }
        ];
        if (drop) { list.push({ kind: 'line', label: msg('canvasLineOnly', 'Line only') }); }
        return list;
    }

    function inClientRect(r, x, y) { return !!r && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom; }

    /**
     * 画面の点 (cx, cy) が、canvas を描いている所（viewport の中で、ミニマップの上ではない — ツールバー・ミニマップの下の world は
     * 見えない）か。そこで離した青丸・線・端の丸だけが作る・変える（候補 — connectMenuAllowedAt・線を引く — finishLineDrag・
     * 端の丸 — edgeEndPreview。spec 20261207-1140-canvas-lines）
     */
    function inCanvasArea(cx, cy) {
        return inClientRect(viewportRect(), cx, cy) && !inClientRect(S.dom.minimap.getBoundingClientRect(), cx, cy);
    }

    /**
     * 矢印のハンドルを (cx, cy) で離したときに候補を出すか: 動かした（ハンドルのクリックだけではない）・viewport の中
     * （ツールバー・ミニマップの上ではない — inCanvasArea）・元の item の上ではない（見えている所 — 生存線の点線の横の何も無い所は
     * 何も無い所: itemCoversPoint）
     */
    function connectMenuAllowedAt(d, cx, cy) {
        if (S.readOnly) { return false; }
        if (!d.moved && Math.abs(cx - d.sx) < DRAG_THRESHOLD && Math.abs(cy - d.sy) < DRAG_THRESHOLD) { return false; }
        var from = M.findItem(S.doc, d.from);
        if (!from) { return false; }
        if (!inCanvasArea(cx, cy)) { return false; }
        var w = toWorld(cx, cy);
        return !itemCoversPoint(from, w.x, w.y, 0);
    }

    /** 仮の線（矢印を引いている途中・候補を出している間）: 元の item の中心から world の点 p へ */
    function drawTempLine(from, p) {
        S.dom.tempLine.setAttribute('d', 'M' + (from.x + from.w / 2) + ',' + (from.y + from.h / 2) + ' L' + p.x + ',' + p.y);
    }

    /** 仮の線（線を引くモードで引いている途中 — spec 20261207-1140-canvas-lines D4）: world の点 a から b へ */
    function drawTempSegment(a, b) {
        S.dom.tempLine.setAttribute('d', 'M' + a.x + ',' + a.y + ' L' + b.x + ',' + b.y);
    }

    /**
     * つなぐ先の候補を出す。opts.dir があれば Cmd+矢印の候補（mode 'dir' — (clientX, clientY) は置く所の真ん中。置く所は選んだときに
     * 種類の大きさで決め直す）、無ければ矢印のハンドルを離した所（mode 'drop' — そこが真ん中）。
     * opts.anchor = { rect, side }（青丸のクリック — round2 D13）なら候補はその青丸（client の矩形）の side の側に出す（置き方は mode 'dir'）
     */
    function openConnectMenu(fromId, clientX, clientY, opts) {
        closeConnectMenu(false);
        closeContextMenu(false);
        closeLinkPicker(false);
        var from = M.findItem(S.doc, fromId);
        if (S.readOnly || !from) { S.dom.tempLine.setAttribute('d', ''); return; }
        var world = toWorld(clientX, clientY);
        drawTempLine(from, world);
        var choices = connectChoices(!(opts && opts.dir));
        var menu = el('div', 'canvas-connect-menu', { role: 'menu', 'aria-label': msg('canvasConnectMenuLabel', 'Create and connect here') });
        var items = choices.map(function (c, i) {
            var b = el('button', 'canvas-connect-menu-item', { type: 'button', role: 'menuitem', tabindex: '-1', 'data-connect-kind': c.kind });
            b.appendChild(iconEl(c.kind));
            var label = el('span', 'canvas-connect-menu-label');
            label.textContent = c.label;
            b.appendChild(label);
            b.addEventListener('click', function (ev) { ev.preventDefault(); chooseConnect(c); });
            b.addEventListener('pointermove', function () { if (S && S.connectMenu && S.connectMenu.index !== i) { focusConnectMenuItem(i); } });
            menu.appendChild(b);
            return b;
        });
        S.dom.root.appendChild(menu);
        var dir = opts && opts.dir ? { dx: opts.dir.dx, dy: opts.dir.dy } : null;
        var anchor = opts && opts.anchor && opts.anchor.rect ? opts.anchor : null;
        S.connectMenu = {
            from: fromId, world: world, el: menu, items: items, choices: choices, index: 0,
            mode: dir ? 'dir' : 'drop', dir: dir, clientX: clientX, clientY: clientY, anchor: anchor,
            // Cmd+矢印: 最後に押した矢印とその時刻（2 つ目の矢印で斜めにするか — retargetDirectionMenu）
            lastArrow: (opts && opts.arrowKey) || null, lastArrowAt: Date.now()
        };
        // 青丸のクリック: 青丸の横（その向きの側）。ほか: 離した所（置く所）の右下（はみ出すなら左・上へ返す）
        if (anchor) { placePopupBeside(menu, anchor.rect, anchor.side); } else { placePopup(menu, clientX, clientY); }
        focusConnectMenuItem(0);
        updateFloatPanel();   // 候補が出ている間は浮くパネルを隠す（round2 D14）
    }

    /**
     * ポップアップ・メニューを a（client の矩形 — 青丸）の side（'top' | 'right' | 'bottom' | 'left'）の側に出し、もう一方の軸は a の
     * 真ん中にそろえる。その側に入らなければ反対の側へ返し、root の中に収める（round2 D13: 青丸のクリックの候補・リンクのポップアップ）
     */
    function placePopupBeside(node, a, side) {
        var rr = S.dom.root.getBoundingClientRect();
        var gap = 8, edge = 4, mw = node.offsetWidth, mh = node.offsetHeight;
        var l = a.left - rr.left, t = a.top - rr.top, r = a.right - rr.left, b = a.bottom - rr.top;
        var x, y;
        if (side === 'left' || side === 'right') {
            x = side === 'right' ? r + gap : l - gap - mw;
            if (side === 'right' && x + mw > rr.width - edge) { x = l - gap - mw; }
            else if (side === 'left' && x < edge) { x = r + gap; }
            y = (t + b) / 2 - mh / 2;
        } else {
            y = side === 'bottom' ? b + gap : t - gap - mh;
            if (side === 'bottom' && y + mh > rr.height - edge) { y = t - gap - mh; }
            else if (side === 'top' && y < edge) { y = b + gap; }
            x = (l + r) / 2 - mw / 2;
        }
        node.style.left = Math.round(Math.max(edge, Math.min(x, rr.width - edge - mw))) + 'px';
        node.style.top = Math.round(Math.max(edge, Math.min(y, rr.height - edge - mh))) + 'px';
    }

    /** ポップアップ・メニューを画面の (clientX, clientY) の右下に出す（root からはみ出すなら左・上へ返す） */
    function placePopup(node, clientX, clientY) {
        var rr = S.dom.root.getBoundingClientRect();
        if (typeof clientX !== 'number' || typeof clientY !== 'number') {
            clientX = rr.left + rr.width / 2 - node.offsetWidth / 2;
            clientY = rr.top + rr.height / 3;
        }
        var gap = 8, mw = node.offsetWidth, mh = node.offsetHeight;
        var x = clientX - rr.left + gap, y = clientY - rr.top + gap;
        if (x + mw > rr.width - 4) { x = clientX - rr.left - gap - mw; }
        if (y + mh > rr.height - 4) { y = clientY - rr.top - gap - mh; }
        node.style.left = Math.max(4, x) + 'px';
        node.style.top = Math.max(4, y) + 'px';
    }

    /**
     * Cmd+矢印（round2 D7）: 選んだ item（fromId）から dir の向きに足すものの候補を、置く所（付箋の大きさで決めた所 — D8）に出す。
     * 置く所が見えていなければ見える所まで画面を動かす。出せたら true。
     * anchor = { rect, side }（青丸のクリック — round2 D13）: 候補は押した青丸の横に出し、画面は動かさない（選んだら作ったものが
     * 見える所まで動かす — createConnected）。置き方・仮の線・選んだ後はどれも Cmd+矢印と同じ（mode 'dir'）
     */
    function openDirectionMenu(fromId, dir, arrowKey, anchor) {
        var from = M.findItem(S.doc, fromId);
        if (S.readOnly || !from) { return false; }
        var spot = directionSpot(from, dir);
        if (!anchor) { ensureWorldRectVisible(spot); }
        var c = toClient({ x: spot.x + spot.w / 2, y: spot.y + spot.h / 2 });
        openConnectMenu(fromId, c.x, c.y, { dir: dir, arrowKey: arrowKey, anchor: anchor || null });
        return !!S.connectMenu;
    }

    /** dir の向きに付箋の既定の大きさで置くときの矩形（Cmd+矢印の候補を出す所・仮の線の先） */
    function directionSpot(from, dir) {
        var d = M.DEFAULTS.sticky;
        var p = placeInDirection(from, dir, d.w, d.h);
        return { x: p.x, y: p.y, w: d.w, h: d.h };
    }

    /** 2 つの矢印キーが直交するか（→ と ↓ など） */
    function isPerpendicular(a, b) {
        var p = ARROW_DIRS[a], q = ARROW_DIRS[b];
        return !!p && !!q && (p.dx !== 0) !== (q.dx !== 0);
    }

    /**
     * その矢印キーを押したままか。Windows・Linux は keyup が来ていないこと。macOS は keyup が来ないことがあるので、keyup が来ていなくて
     * 押し続けの repeat が ARROW_REPEAT_GAP_MS のうちに来ていること（ARROW_REPEAT_GAP_MS の注）
     */
    function arrowHeld(key) {
        if (!S.arrowsDown[key]) { return false; }
        return IS_MAC ? Date.now() - (S.arrowRepeatAt[key] || 0) <= ARROW_REPEAT_GAP_MS : true;
    }

    /**
     * Cmd+矢印の候補が出ている間の Cmd+矢印: 向きを変える。前の矢印と直交し、DIAGONAL_MS のうちに押した（または前の矢印を押したまま）
     * なら斜め（round2 D7）。置く所・仮の線・候補の位置を出し直す（選んでいる候補はそのまま）
     */
    function retargetDirectionMenu(key) {
        var m = S.connectMenu;
        var from = m && M.findItem(S.doc, m.from);
        if (!from) { closeConnectMenu(); return; }
        var now = Date.now(), d = ARROW_DIRS[key], prev = m.lastArrow;
        var dir = { dx: d.dx, dy: d.dy };
        if (prev && isPerpendicular(prev, key) && (now - m.lastArrowAt <= DIAGONAL_MS || arrowHeld(prev))) {
            dir = { dx: d.dx + ARROW_DIRS[prev].dx, dy: d.dy + ARROW_DIRS[prev].dy };
        }
        m.lastArrow = key;
        m.lastArrowAt = now;
        m.dir = dir;
        var spot = directionSpot(from, dir);
        ensureWorldRectVisible(spot);
        m.world = { x: spot.x + spot.w / 2, y: spot.y + spot.h / 2 };
        var c = toClient(m.world);
        m.clientX = c.x;
        m.clientY = c.y;
        m.anchor = null;   // 青丸のクリックで出した候補も、向きを変えたら置く所の横へ（Cmd+矢印と同じ — round2 D13）
        drawTempLine(from, m.world);
        placePopup(m.el, c.x, c.y);
    }

    function focusConnectMenuItem(i) {
        var m = S.connectMenu;
        if (!m || !m.items[i]) { return; }
        m.index = i;
        m.items.forEach(function (b, j) { b.setAttribute('tabindex', j === i ? '0' : '-1'); });
        try { m.items[i].focus({ preventScroll: true }); } catch (err) { m.items[i].focus(); }
    }

    /** 候補を閉じる（何も作らない）。restoreFocus !== false なら、候補にあった focus を root へ戻す */
    function closeConnectMenu(restoreFocus) {
        var m = S && S.connectMenu;
        if (!m) { return; }
        S.connectMenu = null;
        var hadFocus = m.el.contains(document.activeElement);
        if (m.el.parentNode) { m.el.parentNode.removeChild(m.el); }
        S.dom.tempLine.setAttribute('d', '');
        if (restoreFocus !== false && hadFocus) { S.dom.root.focus({ preventScroll: true }); }
        updateFloatPanel();
    }

    /**
     * 候補を選んだ: 離した所（Cmd+矢印なら元からその向き）に作り、元の item から矢印を引く（1 回の change = 1 回の undo）。付箋・テキストは
     * 文字の編集に入る。「リンクを置く…」はリンクのポップアップ、「画像」「ファイル」はファイルの選択の後に同じ所へ置いてつなぐ（round2 D6）
     */
    function chooseConnect(c) {
        var m = S && S.connectMenu;
        if (!m || !c) { return; }
        var t = connectTarget(m);
        closeConnectMenu(false);
        if (c.kind === 'line') { createDanglingLine(t); return; }
        if (c.kind === 'shapes') { startShapePick(t); return; }
        if (c.kind === 'link') { openLinkPicker(t); return; }
        if (c.kind === 'image' || c.kind === 'file') { pickFilesFor(t, c.kind); return; }
        var props = {};
        if (c.shape) { props.shape = c.shape; }
        createConnected(t, c.type, props);
    }

    /**
     * 候補の置き方（リンクのポップアップ・ファイルの選択の後も同じ所に置く — 写しを持つ）。anchor = 青丸のクリックで出した候補の青丸
     * （リンクのポップアップも同じ青丸の横に出す — round2 D13。置く所は画面の外かもしれない）
     */
    function connectTarget(m) {
        return {
            mode: m.mode, from: m.from, world: { x: m.world.x, y: m.world.y },
            dir: m.dir ? { dx: m.dir.dx, dy: m.dir.dy } : null, clientX: m.clientX, clientY: m.clientY,
            anchor: m.anchor ? { rect: m.anchor.rect, side: m.anchor.side } : null
        };
    }

    /**
     * 元の item（t.from）から矢印でつないで type の item を置く（1 回の change = 1 回の undo — round2 D6）。t.mode 'drop' = t.world が真ん中、
     * 'dir' = 元から t.dir の向きに PLACE_GAP あけて（重なればさらに先へ — D8）。新しいものを選び（見える所まで画面を動かす）、
     * 付箋・テキストはそのまま文字の入力に入る（D8）。元が無くなっていれば何も置かない（null）
     */
    function createConnected(t, type, props) {
        var d = M.defaultSize(type, props);   // 図形は形ごとの大きさ（spec 20261207-1142-canvas-shapes-uml）
        var w = props.w || d.w, h = props.h || d.h;
        var created = change(function () {
            var from = M.findItem(S.doc, t.from);
            if (!from) { return null; }
            var pos = t.mode === 'dir' && t.dir ? placeInDirection(from, t.dir, w, h)
                : { x: Math.round(t.world.x - w / 2), y: Math.round(t.world.y - h / 2) };
            // 置くのは正典 CanvasModel.placeItem（D4: 実行中の箱は近くの生存線の点線に吸い付く — spec 20261215-1541-mcp-canvas-write D1）
            var it = M.placeItem(S.doc, type, Object.assign({}, props, { x: pos.x, y: pos.y }), { snapTol: activationSnapTol() });
            M.addEdge(S.doc, from.id, it.id, lifelineAnchors(from, it, t.mode === 'drop' ? t.world : null));
            return it;
        });
        if (!created) { S.dom.root.focus({ preventScroll: true }); return null; }
        setSelection([created.id]);
        ensureWorldRectVisible(created);
        if (type === 'sticky' || type === 'text') { startEdit(created.id); } else { S.dom.root.focus({ preventScroll: true }); }
        return created;
    }

    /**
     * 青丸でつなぐ線の端の付く位置（spec 20261207-1142-canvas-shapes-uml D4: メッセージは生存線の離した高さに付く）: 先が生存線なら離した所
     * （at — world）に、元が生存線なら離した高さの点線の上に付ける（横のメッセージ）。ほかの端は今までどおり中心（欄を書かない）。
     * to が無い（候補の「線だけ」— createDanglingLine）なら元の端だけ。addEdge の props（fromAnchor / toAnchor）を返す
     */
    function lifelineAnchors(from, to, at) {
        var props = {};
        if (!at) { return props; }
        if (M.isLifeline(to)) { props.toAnchor = M.anchorAt(to, at.x, at.y); }
        if (M.isLifeline(from) && at.y >= from.y + Math.min(M.LIFELINE_HEAD, from.h) && at.y <= from.y + from.h) {
            props.fromAnchor = M.anchorAt(from, from.x + from.w / 2, at.y);
        }
        return props;
    }

    /**
     * 候補の「線だけ」（spec 20261207-1140-canvas-lines D3）: 元の item（中心 — 青丸のドラッグと同じ付き方）から、離した所（t.world）で
     * 先の空いた線を引く（1 回の undo）。元が生存線なら離した高さの点線から（UML の lost メッセージ — ほかの候補と同じ: lifelineAnchors —
     * spec 20261207-1142-canvas-shapes-uml D4）。引いた線を選ぶ。元が無くなっていれば何もしない
     */
    function createDanglingLine(t) {
        var edge = change(function () {
            var from = M.findItem(S.doc, t.from);
            if (!from) { return null; }
            var props = lifelineAnchors(from, null, t.world);
            props.toPoint = { x: Math.round(t.world.x), y: Math.round(t.world.y) };
            return M.addEdge(S.doc, t.from, null, props);
        });
        if (edge) { setSelection([], [edge.id]); }
        S.dom.root.focus({ preventScroll: true });
        return edge;
    }

    /**
     * round2 D8: 元の item（from）から dir（{dx,dy} — それぞれ -1 / 0 / 1）の向きに PLACE_GAP あけた w × h の置き場所（左上）。
     * 向きの無い軸は元の真ん中に揃える。ほかの item（フレームは中に置くものなので除く）に重なれば、重なったものの向こうへ PLACE_GAP あけて
     * さらに先へ（何度でも — 置き場所が空くまで。100 回で打ち切る）
     */
    function placeInDirection(from, dir, w, h) {
        var x = dir.dx > 0 ? from.x + from.w + PLACE_GAP : (dir.dx < 0 ? from.x - PLACE_GAP - w : from.x + (from.w - w) / 2);
        var y = dir.dy > 0 ? from.y + from.h + PLACE_GAP : (dir.dy < 0 ? from.y - PLACE_GAP - h : from.y + (from.h - h) / 2);
        // 見えている item だけをよける（非表示のレイヤーのもの — 画面では空いている所 — には重ねてよい。spec 20261207-1141-canvas-layers）
        var info = M.layerInfo(S.doc);
        var shown = S.doc.items.filter(function (it) { return !M.layerOf(info, it).hidden; });
        for (var n = 0; n < 100; n++) {
            var hits = shown.filter(function (it) {
                return it.type !== 'frame' && it.x < x + w && it.x + it.w > x && it.y < y + h && it.y + it.h > y;
            });
            if (!hits.length) { break; }
            if (dir.dx > 0) { x = Math.max.apply(null, hits.map(function (it) { return it.x + it.w; })) + PLACE_GAP; }
            else if (dir.dx < 0) { x = Math.min.apply(null, hits.map(function (it) { return it.x; })) - PLACE_GAP - w; }
            if (dir.dy > 0) { y = Math.max.apply(null, hits.map(function (it) { return it.y + it.h; })) + PLACE_GAP; }
            else if (dir.dy < 0) { y = Math.min.apply(null, hits.map(function (it) { return it.y; })) - PLACE_GAP - h; }
        }
        return { x: Math.round(x), y: Math.round(y) };
    }

    /**
     * つなぐ候補の「画像」「ファイル」（round2 D6）: ファイルを選ぶ画面を開く。選んだ 1 つは保存の返事（onImageSaved）で t の所に置いて
     * 元からつなぐ（createConnected）。選ばずに閉じたら何もしない（takePendingPick）。右クリックの横のメニューの「画像」「ファイル」
     * （t.mode 'point' — spec 20261208-1213-canvas-empty-context-insert D2）は右クリックした所に置くだけ（つながない — pickedPlacement）
     */
    function pickFilesFor(t, kind) {
        var input = kind === 'image' ? S.dom.fileInput : S.dom.anyFileInput;
        S.pendingPick = { target: t, input: input };
        // つなぐのは 1 つ（置いたものと線で 1 回の undo）。右クリックした所に置くのはツールバーと同じく何個でも（2 つ目からは少しずつずらす）
        input.multiple = t.mode === 'point';
        input.value = '';
        S.dom.root.focus({ preventScroll: true });
        input.click();
    }

    /** ファイルを選ぶ画面の結果（change / cancel）: つなぐ候補・右クリックのメニューから開いたものなら置き方を返す（無ければ null）。複数選べる形に戻す */
    function takePendingPick(input) {
        var p = S.pendingPick;
        S.pendingPick = null;
        input.multiple = true;
        return p && p.input === input ? p.target : null;
    }

    /**
     * 選んだファイルの置き方（takePendingPick の結果 → handleImageFiles / handlePickedFiles の world と connect）: 右クリックの横のメニュー
     * から開いた（mode 'point'）= 右クリックした所を真ん中に置くだけ、つなぐ候補から開いた = 元からつなぐ、どちらでもない（ツールバー）=
     * 画面の真ん中
     */
    function pickedPlacement(t) {
        if (t && t.mode === 'point' && t.world) { return { world: { x: t.world.x, y: t.world.y }, connect: null }; }
        return { world: null, connect: t || null };
    }

    /**
     * 候補が出ている間のキー。true = 候補が処理した（矢印・Tab・Home / End で選ぶ候補を動かす、Enter / Space で選ぶ、Esc で閉じる。
     * ほかの文字・Delete などは候補が持つ — 選んでいる元の item を消さない）。false = 候補を閉じたので、いつもどおり処理する
     * （Cmd / Ctrl のショートカット・Ctrl+Tab・F キー）
     */
    function onConnectMenuKey(e) {
        var m = S.connectMenu;
        if (e.isComposing || e.keyCode === 229) { e.stopPropagation(); return true; }
        var k = e.key, n = m.items.length;
        // 修飾キーだけ（Cmd+Z の Cmd を押したところ）では閉じない
        if (k === 'Shift' || k === 'Control' || k === 'Alt' || k === 'Meta') { return true; }
        var appMod = IS_MAC ? e.metaKey : e.ctrlKey;
        // round2 D7: Cmd+矢印で出した候補への Cmd+矢印は向きを変える（2 つ目の矢印で斜め — 押し続けの repeat は何もしない）。
        // 矢印のハンドルから出した候補は閉じて、いつもどおり（選んでいる item から Cmd+矢印の候補を出す）
        if (appMod && ARROW_DIRS[k] && !e.altKey && m.mode === 'dir') {
            consumeKey(e);
            if (!e.repeat) { retargetDirectionMenu(k); }
            return true;
        }
        if (appMod || (e.ctrlKey && k === 'Tab') || /^F\d{1,2}$/.test(k)) { closeConnectMenu(); return false; }
        consumeKey(e);
        if (k === 'ArrowDown' || k === 'ArrowRight' || (k === 'Tab' && !e.shiftKey)) { focusConnectMenuItem((m.index + 1) % n); }
        else if (k === 'ArrowUp' || k === 'ArrowLeft' || k === 'Tab') { focusConnectMenuItem((m.index + n - 1) % n); }
        else if (k === 'Home' || k === 'PageUp') { focusConnectMenuItem(0); }
        else if (k === 'End' || k === 'PageDown') { focusConnectMenuItem(n - 1); }
        else if (k === 'Enter' || k === ' ') { chooseConnect(m.choices[m.index]); }
        else if (k === 'Escape') { closeConnectMenu(); }
        return true;
    }

    // ── 「リンクを置く」のポップアップ（round2 D5）──
    //   候補は host（requestCanvasLinkCandidates → canvasLinkCandidates）。webview は文字の一致だけで絞る（数千件でも 100ms 以内 —
    //   描くのは LINK_PICKER_MAX_ROWS 行まで。残りは検索で絞る）。「サブページも含める」（最初 ON）を外すと .out の page・md の
    //   サブページを出さない。↑↓ で選び Enter・クリックで置く（右クリックした所 / つなぐ候補の所 — 元からつなぐ）。Esc・外のクリックで閉じる。
    //   開いている間のキーはポップアップだけが受ける（canvas の削除・移動・undo に流さない）

    var _pickerSeq = 0;

    /** t = 置き方: { mode: 'point', world, clientX, clientY }（右クリックした所）/ connectTarget の形（元からつなぐ） */
    function openLinkPicker(t) {
        closeLinkPicker(false);
        closeContextMenu(false);
        if (S.readOnly || !t) { return; }
        var listId = 'canvas-link-picker-list-' + (++_pickerSeq);
        var label = msg('canvasLinkPickerLabel', 'Place link');
        var box = el('div', 'canvas-link-picker', { role: 'dialog', 'aria-label': label });
        var search = el('input', 'canvas-link-picker-search', {
            type: 'text', role: 'combobox', 'aria-autocomplete': 'list', 'aria-expanded': 'true', 'aria-controls': listId,
            'aria-label': msg('canvasLinkPickerSearch', 'Search by name'), placeholder: msg('canvasLinkPickerSearch', 'Search by name'),
            autocomplete: 'off', spellcheck: 'false'
        });
        var subLabel = el('label', 'canvas-link-picker-sub');
        var sub = el('input', 'canvas-link-picker-sub-input', { type: 'checkbox' });
        sub.checked = true;
        var subText = el('span');
        subText.textContent = msg('canvasLinkPickerIncludeSub', 'Include subpages');
        subLabel.appendChild(sub);
        subLabel.appendChild(subText);
        var list = el('div', 'canvas-link-picker-list', { role: 'listbox', id: listId, 'aria-label': label });
        var status = el('div', 'canvas-link-picker-status', { role: 'status' });
        box.appendChild(search);
        box.appendChild(subLabel);
        box.appendChild(list);
        box.appendChild(status);
        S.dom.root.appendChild(box);
        var reqId = 'lc' + (++S.reqSeq);
        S.linkPicker = { el: box, search: search, sub: sub, list: list, status: status, target: t, requestId: reqId, candidates: null, shown: [], index: 0, listId: listId };
        // 元からつなぐときは置く所までの仮の線（選ぶまで — つなぐ先の候補と同じ）
        var from = t.from ? M.findItem(S.doc, t.from) : null;
        if (from && t.world) { drawTempLine(from, t.world); }
        search.addEventListener('input', function () { renderLinkPicker(true); });
        sub.addEventListener('change', function () { renderLinkPicker(true); });
        // 行を押しても focus は検索欄のまま（続けて ↑↓・文字で選べる）
        list.addEventListener('mousedown', function (ev) { ev.preventDefault(); });
        list.addEventListener('click', function (ev) {
            var row = ev.target && ev.target.closest ? ev.target.closest('.canvas-link-picker-item') : null;
            var p = S && S.linkPicker;
            if (!row || !p) { return; }
            chooseLinkCandidate(p.shown[Number(row.getAttribute('data-index'))]);
        });
        list.addEventListener('pointermove', function (ev) {
            var row = ev.target && ev.target.closest ? ev.target.closest('.canvas-link-picker-item') : null;
            var p = S && S.linkPicker;
            if (!row || !p) { return; }
            var i = Number(row.getAttribute('data-index'));
            if (i !== p.index) { p.index = i; updateLinkPickerActive(false); }
        });
        renderLinkPicker(true);
        // 青丸のクリックの候補から開いた（round2 D13）: 同じ青丸の横。ほか: 右クリックした所・置く所の右下
        if (t.anchor && t.anchor.rect) { placePopupBeside(box, t.anchor.rect, t.anchor.side); } else { placePopup(box, t.clientX, t.clientY); }
        search.focus({ preventScroll: true });
        updateFloatPanel();   // 出ている間は浮くパネルを隠す（round2 D14）
        if (S.host && typeof S.host.requestCanvasLinkCandidates === 'function') { S.host.requestCanvasLinkCandidates(reqId); }
        else { onLinkCandidates({ requestId: reqId, candidates: [] }); }
    }

    /** ポップアップを閉じる（何も置かない）。restoreFocus !== false なら、ポップアップにあった focus を root へ戻す */
    function closeLinkPicker(restoreFocus) {
        var p = S && S.linkPicker;
        if (!p) { return; }
        S.linkPicker = null;
        var hadFocus = p.el.contains(document.activeElement);
        if (p.el.parentNode) { p.el.parentNode.removeChild(p.el); }
        if (p.target && p.target.from) { S.dom.tempLine.setAttribute('d', ''); }
        if (restoreFocus !== false && hadFocus) { S.dom.root.focus({ preventScroll: true }); }
        updateFloatPanel();
    }

    /** host の候補（canvasLinkCandidates）。開いているポップアップの頼みへの返事だけを受ける。fractal:// でないものは捨てる */
    function onLinkCandidates(m) {
        var p = S.linkPicker;
        if (!p || !m || m.requestId !== p.requestId) { return; }
        var raw = Array.isArray(m.candidates) ? m.candidates.slice(0, LINK_CANDIDATES_MAX) : [];
        p.candidates = raw.filter(function (c) { return c && typeof c.url === 'string' && FRACTAL_LINK_RE.test(c.url); }).map(function (c) {
            var title = typeof c.title === 'string' ? c.title : '';
            var context = typeof c.context === 'string' ? c.context : '';
            return { url: c.url, title: title, context: context, kind: typeof c.kind === 'string' ? c.kind : '', sub: c.sub === true, hay: searchKey(title + '\n' + context) };
        });
        renderLinkPicker(true);
    }

    /** 文字の一致に使う形（全角・半角をそろえ、大文字小文字を区別しない） */
    function searchKey(s) {
        var t = String(s || '');
        try { t = t.normalize('NFKC'); } catch (e) { /* noop */ }
        return t.toLowerCase();
    }

    /** 検索の語（空白で区切る）が全部、名前か親の名前に含まれ、「サブページも含める」を外したときはサブページでないもの */
    function filterLinkCandidates(list, query, includeSub) {
        var terms = searchKey(query).split(/\s+/).filter(function (x) { return !!x; });
        return list.filter(function (c) {
            if (c.sub && !includeSub) { return false; }
            for (var i = 0; i < terms.length; i++) { if (c.hay.indexOf(terms[i]) < 0) { return false; } }
            return true;
        });
    }

    function candidateKindLabel(kind) {
        if (kind === 'md') { return msg('canvasLinkKindMd', 'Markdown'); }
        if (kind === 'out') { return msg('canvasLinkKindOut', 'Outliner'); }
        if (kind === 'canvas') { return msg('canvasLinkKindCanvas', 'Canvas'); }
        if (kind === 'file') { return msg('canvasLinkKindFile', 'File'); }
        if (kind === 'page') { return msg('canvasLinkKindPage', 'Page'); }
        if (kind === 'subpage') { return msg('canvasLinkKindSubpage', 'Subpage'); }
        return msg('canvasLinkKindLink', 'Link');
    }

    /** 候補の行を描き直す（resetIndex = 選んでいる行を先頭へ — 検索の文字・「サブページも含める」を変えたとき）。名前は textContent */
    function renderLinkPicker(resetIndex) {
        var p = S.linkPicker;
        if (!p) { return; }
        var list = p.list;
        while (list.firstChild) { list.removeChild(list.firstChild); }
        if (!p.candidates) {
            p.shown = [];
            p.status.textContent = msg('canvasLinkPickerLoading', 'Loading…');
            p.search.removeAttribute('aria-activedescendant');
            return;
        }
        p.shown = filterLinkCandidates(p.candidates, p.search.value, p.sub.checked);
        var n = Math.min(p.shown.length, LINK_PICKER_MAX_ROWS);
        if (resetIndex || p.index >= n) { p.index = 0; }
        var frag = document.createDocumentFragment();
        for (var i = 0; i < n; i++) {
            var c = p.shown[i];
            var row = el('div', 'canvas-link-picker-item' + (c.sub ? ' canvas-link-picker-item--sub' : ''), {
                role: 'option', id: p.listId + '-' + i, 'data-index': String(i), 'data-kind': c.kind, 'aria-selected': 'false'
            });
            var kind = el('span', 'canvas-link-picker-kind');
            kind.textContent = candidateKindLabel(c.kind);
            var title = el('span', 'canvas-link-picker-title');
            title.textContent = c.title || c.url;
            row.appendChild(kind);
            row.appendChild(title);
            if (c.context) {
                var context = el('span', 'canvas-link-picker-context');
                context.textContent = c.context;
                row.appendChild(context);
            }
            frag.appendChild(row);
        }
        list.appendChild(frag);
        list.scrollTop = 0;
        if (!p.candidates.length) { p.status.textContent = msg('canvasLinkPickerEmpty', 'Nothing in this note can be placed.'); }
        else if (!p.shown.length) { p.status.textContent = msg('canvasLinkPickerNoMatch', 'No matches'); }
        else if (p.shown.length > n) { p.status.textContent = msg('canvasLinkPickerMore', '{count} more — type to narrow the list.').replace('{count}', String(p.shown.length - n)); }
        else { p.status.textContent = ''; }
        updateLinkPickerActive(true);
    }

    /** 選んでいる行の印（aria-selected・aria-activedescendant）。scroll なら行が見える所まで一覧を動かす（一覧の中だけ — 画面は動かさない） */
    function updateLinkPickerActive(scroll) {
        var p = S.linkPicker;
        var rows = p.list.children;
        for (var i = 0; i < rows.length; i++) {
            rows[i].setAttribute('aria-selected', i === p.index ? 'true' : 'false');
            rows[i].classList.toggle('canvas-link-picker-item--active', i === p.index);
        }
        var act = rows[p.index];
        if (!act) { p.search.removeAttribute('aria-activedescendant'); return; }
        p.search.setAttribute('aria-activedescendant', act.id);
        if (scroll) {
            var top = act.offsetTop, bottom = top + act.offsetHeight;
            if (top < p.list.scrollTop) { p.list.scrollTop = top; }
            else if (bottom > p.list.scrollTop + p.list.clientHeight) { p.list.scrollTop = bottom - p.list.clientHeight; }
        }
    }

    /** 候補を選んだ: 右クリックした所に置く / 元から矢印でつないで置く（1 回の undo）。置いたものを選ぶ */
    function chooseLinkCandidate(c) {
        var p = S && S.linkPicker;
        if (!p || !c || !FRACTAL_LINK_RE.test(String(c.url))) { return; }
        var t = p.target;
        closeLinkPicker(false);
        if (t.mode === 'point') {
            addLinkCards([c.url], t.world);
            S.dom.root.focus({ preventScroll: true });
            return;
        }
        createConnected(t, 'link', { link: c.url });
    }

    /**
     * ポップアップが出ている間のキー（いつも true — ほかへは回さない）: ↑↓（PageUp / PageDown は 10 行）で選ぶ、Enter で置く、Esc で閉じる、
     * Tab で検索欄と「サブページも含める」を行き来する。文字の入力・カーソル移動・文字の undo / コピー・Space（チェックの切り替え）は
     * 検索欄・チェックのもの（外 — VS Code の転送・Notes の document — にも流さない）。アプリのショートカット（Cmd+W・Cmd+Shift+P・
     * Ctrl+Tab・F1 など）は外へ通す。IME の変換中（確定の Enter・取り消しの Esc）は検索欄のもの
     */
    function onLinkPickerKey(e) {
        var p = S.linkPicker;
        if (e.isComposing || e.keyCode === 229) { e.stopPropagation(); return true; }
        var k = e.key;
        var n = Math.min(p.shown.length, LINK_PICKER_MAX_ROWS);
        if (k === 'Escape') { consumeKey(e); closeLinkPicker(); return true; }
        if (k === 'ArrowDown' || k === 'ArrowUp') {
            consumeKey(e);
            if (n) { p.index = k === 'ArrowDown' ? (p.index + 1) % n : (p.index + n - 1) % n; updateLinkPickerActive(true); }
            return true;
        }
        if ((k === 'PageDown' || k === 'PageUp') && !e.metaKey && !e.ctrlKey) {
            consumeKey(e);
            if (n) { p.index = Math.max(0, Math.min(n - 1, p.index + (k === 'PageDown' ? 10 : -10))); updateLinkPickerActive(true); }
            return true;
        }
        if (k === 'Enter') {
            consumeKey(e);
            if (n) { chooseLinkCandidate(p.shown[p.index]); }
            return true;
        }
        if (k === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
            consumeKey(e);
            (document.activeElement === p.search ? p.sub : p.search).focus({ preventScroll: true });
            return true;
        }
        var appMod = IS_MAC ? e.metaKey : e.ctrlKey;
        var key = String(k || '').toLowerCase();
        var passToApp = (appMod && !EDIT_OWNED_MOD_KEYS[key]) || (e.ctrlKey && key === 'tab') || /^f\d{1,2}$/.test(key);
        if (!passToApp) { e.stopPropagation(); }
        return true;
    }

    // ── 右クリックのメニュー（round2 D4: 線のメニュー / D5:「リンクを置く…」）──
    //   §7.6 の menu の形（つなぐ先の候補と同じ見た目）。開いている間のキーはメニューだけが受ける（↑↓ ←→・Tab・Home / End で選ぶ、
    //   Enter / Space で決める、Esc で閉じる）。外のクリック・ホイールで閉じる。選ぶと閉じて、その操作を 1 回の undo で

    /**
     * entries: { id, label, action, role?: 'menuitemcheckbox' | 'menuitemradio', checked?: 'true' | 'false' | 'mixed', icon?, preview?: [key, value],
     *   swatch?: hex | null（色の見本 — null = 既定の色）, danger? } / { header: 文字 } / { sep: true } / { row: [entry…], label }（横に並べる）
     * opts.bar（spec 20261208-1213-canvas-empty-context-insert D1）: 横のボタンの並び — 浮くパネルと同じ見た目・同じボタン（floatButton の
     *   icon だけ・名前は aria-label と tooltip）、{ sep: true } は群の区切り。選ぶ・キー・外のクリック / ホイール / undo で閉じるのは縦の
     *   メニューと同じ（S.ctxMenu）。entries は { id, label, icon, action } と { sep: true } だけ
     * opts.anchor（spec 20261213-2155-canvas-export-whole D1 — ツールバーの「書き出し」）: メニューを開いたボタン。メニューはその下に出し
     *   （placePopupBeside）、開いている間はボタンの aria-expanded を true にする。閉じたら false に戻す。そのボタンを押しても外を押したとして
     *   閉じない（click で閉じる — onToolbarClick）。opts.byKey = キーで開いた: メニューにあった focus は閉じたら（Esc・選んだ後）そのボタンへ
     *   戻す（キーボードで続けてもう一度開ける・ツールバーを回れる）。マウスで開いたら root へ（右クリックのメニューと同じ — 選んだまま打つ
     *   最初のキーが受け口に入って IME を通る: onRootFocus → syncTypeReceiver。onToolbarClick の図形・フレームと同じ決まり）
     */
    function openContextMenu(kind, label, entries, clientX, clientY, opts) {
        closeContextMenu(false);
        var bar = !!(opts && opts.bar);
        var anchor = opts && opts.anchor ? opts.anchor : null;
        var byKey = !!(opts && opts.byKey);
        var menu = el('div', 'canvas-context-menu' + (bar ? ' canvas-context-menu--bar' : ''), { role: 'menu', 'aria-label': label, 'data-menu-kind': kind });
        if (bar) {
            menu.setAttribute('aria-orientation', 'horizontal');
            // 浮くパネルと同じく、押しても focus は動かさない（区切り・余白を押しても focus がメニューの外 — canvas の受け口 — へ出ない。
            // 選ぶのは click）。既定の右クリックのメニューは出さない
            menu.addEventListener('mousedown', function (ev) { ev.preventDefault(); });
            menu.addEventListener('contextmenu', function (ev) { ev.preventDefault(); ev.stopPropagation(); });
        }
        var buttons = [], actions = [];
        function addButton(parent, en) {
            if (bar) {
                var fb = floatButton({ id: en.id, label: en.label, icon: en.icon }, 'data-canvas-menu');
                fb.setAttribute('role', 'menuitem');
                return addItem(parent, fb, en);
            }
            var isSwatch = en.swatch !== undefined;
            var b = el('button', 'canvas-context-menu-item' + (isSwatch ? ' canvas-context-menu-swatch' : '') + (en.danger ? ' canvas-context-menu-item--danger' : ''), {
                type: 'button', role: en.role || 'menuitem', tabindex: '-1', 'data-canvas-menu': en.id
            });
            if (en.checked !== undefined) { b.setAttribute('aria-checked', en.checked); }
            // 押しても何も変わらない項目（spec 20261212-1730-canvas-zorder-step-frame-fill D3 — もう一番手前の「1 つ前へ」など）: 並べたまま押せない
            // （aria-disabled — キーで止まれるが決めても何もしない・閉じない: runContextMenuItem）
            if (en.disabled) { b.setAttribute('aria-disabled', 'true'); }
            if (isSwatch) {
                b.setAttribute('aria-label', en.label);
                b.setAttribute('title', en.label);
                // swatchKind = 色の見本でない丸（透明・ほかの色…・元に戻す — spec 20261211-1911-canvas-frame-style-icon-frame D2。canvas.css の .canvas-swatch--*）
                if (en.swatch) { b.style.background = en.swatch; } else if (!en.swatchKind) { b.classList.add('canvas-context-menu-swatch--default'); }
                if (en.swatchKind) { b.classList.add('canvas-swatch--' + en.swatchKind); }
                if (en.swatchIcon) { b.appendChild(iconEl(en.swatchIcon)); }
            } else {
                if (en.icon) { b.appendChild(iconEl(en.icon)); }
                else if (en.headIcon) { b.appendChild(R.headIconSvg(en.headIcon[0], en.headIcon[1])); }   // 矢じりの形（spec 20261207-1142 D5）
                else if (en.preview) { b.appendChild(strokePreview(en.preview[0], en.preview[1])); }
                var t = el('span', 'canvas-context-menu-label');
                t.textContent = en.label;
                b.appendChild(t);
            }
            addItem(parent, b, en);
        }
        /** 項目のボタン b を並べ、押す・ポインタで選ぶ（focus はポインタに付いて動く）を付ける（縦のメニューと bar の共通） */
        function addItem(parent, b, en) {
            var i = buttons.length;
            b.addEventListener('click', function (ev) { ev.preventDefault(); runContextMenuItem(i); });
            b.addEventListener('pointermove', function () { if (S && S.ctxMenu && S.ctxMenu.index !== i) { focusContextMenuItem(i); } });
            parent.appendChild(b);
            buttons.push(b);
            actions.push(en.disabled ? null : en.action);
        }
        entries.forEach(function (en) {
            if (en.sep) {
                // bar は浮くパネルと同じ群の区切り（読み上げない）
                menu.appendChild(bar ? el('span', 'canvas-float-sep', { 'aria-hidden': 'true' }) : el('div', 'canvas-context-menu-sep', { role: 'separator' }));
                return;
            }
            if (en.header) {
                var h = el('div', 'canvas-context-menu-header', { role: 'presentation' });
                h.textContent = en.header;
                menu.appendChild(h);
                return;
            }
            if (en.row) {
                var row = el('div', 'canvas-context-menu-row', { role: 'group', 'aria-label': en.label || '' });
                en.row.forEach(function (x) { addButton(row, x); });
                menu.appendChild(row);
                return;
            }
            addButton(menu, en);
        });
        S.dom.root.appendChild(menu);
        S.ctxMenu = { kind: kind, el: menu, items: buttons, actions: actions, index: 0, anchor: anchor, byKey: byKey };
        if (anchor) {
            placePopupBeside(menu, anchor.getBoundingClientRect(), 'bottom');
            anchor.setAttribute('aria-expanded', 'true');
        } else {
            placePopup(menu, clientX, clientY);
        }
        focusContextMenuItem(0);
        updateFloatPanel();   // メニューが出ている間は浮くパネルを隠す（同じ操作が 2 か所に重ならない — round2 D14）
    }

    function focusContextMenuItem(i) {
        var m = S.ctxMenu;
        if (!m || !m.items[i]) { return; }
        m.index = i;
        m.items.forEach(function (b, j) { b.setAttribute('tabindex', j === i ? '0' : '-1'); });
        try { m.items[i].focus({ preventScroll: true }); } catch (err) { m.items[i].focus(); }
    }

    /**
     * メニューを閉じる（何もしない）。restoreFocus !== false なら、メニューにあった focus を root へ戻す（ボタンからキーで開いたメニュー —
     * opts.anchor・opts.byKey — は、そのボタンが押せる間はボタンへ）
     */
    function closeContextMenu(restoreFocus) {
        var m = S && S.ctxMenu;
        if (!m) { return; }
        S.ctxMenu = null;
        var hadFocus = m.el.contains(document.activeElement);
        if (m.el.parentNode) { m.el.parentNode.removeChild(m.el); }
        if (m.anchor) { m.anchor.setAttribute('aria-expanded', 'false'); }
        if (restoreFocus !== false && hadFocus) {
            var back = m.anchor && m.byKey && !m.anchor.disabled && !m.anchor.hidden && S.dom.root.contains(m.anchor) ? m.anchor : S.dom.root;
            back.focus({ preventScroll: true });
        }
        updateFloatPanel();
    }

    /** メニューの i 番目を決める: 閉じてから操作する（操作が focus を動かす — ラベルの編集欄・リンクのポップアップ） */
    function runContextMenuItem(i) {
        var m = S && S.ctxMenu;
        if (!m || typeof m.actions[i] !== 'function') { return; }
        var fn = m.actions[i];
        closeContextMenu(true);
        fn();
    }

    /** メニューが出ている間のキー（onConnectMenuKey と同じ決まり）。false = メニューを閉じたので、いつもどおり処理する */
    function onContextMenuKey(e) {
        var m = S.ctxMenu;
        if (e.isComposing || e.keyCode === 229) { e.stopPropagation(); return true; }
        var k = e.key, n = m.items.length;
        if (k === 'Shift' || k === 'Control' || k === 'Alt' || k === 'Meta') { return true; }
        var appMod = IS_MAC ? e.metaKey : e.ctrlKey;
        if (appMod || (e.ctrlKey && k === 'Tab') || /^F\d{1,2}$/.test(k)) { closeContextMenu(); return false; }
        consumeKey(e);
        if (k === 'ArrowDown' || k === 'ArrowRight' || (k === 'Tab' && !e.shiftKey)) { focusContextMenuItem((m.index + 1) % n); }
        else if (k === 'ArrowUp' || k === 'ArrowLeft' || k === 'Tab') { focusContextMenuItem((m.index + n - 1) % n); }
        else if (k === 'Home' || k === 'PageUp') { focusContextMenuItem(0); }
        else if (k === 'End' || k === 'PageDown') { focusContextMenuItem(n - 1); }
        else if (k === 'Enter' || k === ' ') { runContextMenuItem(m.index); }
        else if (k === 'Escape') { closeContextMenu(); }
        return true;
    }

    /** 線の右クリック（round2 D4）: その線を選び（選んでいる線の 1 本なら、その選択のまま全部に効く）、線のメニューを出す */
    function openEdgeMenu(edgeId, clientX, clientY) {
        if (!M.findEdge(S.doc, edgeId)) { return; }
        if (!S.selectedEdges[edgeId]) { setSelection([], [edgeId]); }
        var edges = selectedEdgeList();
        var entries = [
            { id: 'edge-start-arrow', role: 'menuitemcheckbox', checked: edgeEndPressed(edges, 'fromEnd'), icon: 'startArrow',
                label: msg('canvasEdgeStartArrow', 'Arrowhead at start'), action: function () { toggleEdgeEnd('fromEnd'); } },
            { id: 'edge-end-arrow', role: 'menuitemcheckbox', checked: edgeEndPressed(edges, 'toEnd'), icon: 'endArrow',
                label: msg('canvasEdgeEndArrow', 'Arrowhead at end'), action: function () { toggleEdgeEnd('toEnd'); } },
            // spec 20261207-1142-canvas-shapes-uml D5: 矢じりの形（なし・矢印・白抜きの三角・白抜きのひし形・塗りのひし形）を選ぶメニューへ
            { id: 'edge-start-head', headIcon: [edges[0] ? M.edgeEnds(edges[0]).fromEnd : 'none', 'from'], label: msg('canvasEdgeStartHead', 'Arrowhead shape at start…'),
                action: function () { openEdgeHeadMenu('fromEnd', clientX, clientY); } },
            { id: 'edge-end-head', headIcon: [edges[0] ? M.edgeEnds(edges[0]).toEnd : 'arrow', 'to'], label: msg('canvasEdgeEndHead', 'Arrowhead shape at end…'),
                action: function () { openEdgeHeadMenu('toEnd', clientX, clientY); } },
            { id: 'edge-reverse', icon: 'reverse', label: msg('canvasEdgeReverse', 'Reverse direction'), action: reverseSelectedEdges },
            { sep: true },
            // spec 20261207-1140-canvas-lines D6: 線の形（直線・折れ線・曲線）
            { header: msg('canvasEdgeRoute', 'Line shape') }
        ];
        edgeRouteChoices().forEach(function (o) {
            entries.push({
                id: 'edge-route-' + o.value, role: 'menuitemradio', checked: edgeRouteState(edges, o.value), icon: o.icon,
                label: o.label, action: function () { setEdgeRoute(o.value); }
            });
        });
        // spec 20261211-1925-canvas-line-bend-points D2 / D3: 形の決め方（自動 / 手動）と「形を元に戻す」（手動の線の曲がり点を全部消す — 手動のまま）
        edgeBendMenuEntries(edges).forEach(function (en) { entries.push(en); });
        entries.push({ header: msg('canvasEdgeLineStyle', 'Line style') });
        edgeStrokeChoices().forEach(function (o) {
            if (o.key === 'width' && o.value === M.EDGE_WIDTHS[0]) { entries.push({ header: msg('canvasEdgeWidth', 'Width') }); }
            entries.push({
                id: 'edge-' + o.key + '-' + o.value, role: 'menuitemradio', checked: edgeStrokeState(edges, o.key, o.value), preview: [o.key, o.value],
                label: o.label, action: function () { setEdgeStroke(o.key, o.value); }
            });
        });
        var colors = [{
            id: 'edge-color-default', role: 'menuitemradio', swatch: null, checked: edgeColorState(edges, null),
            label: msg('canvasEdgeColorDefault', 'Default color'), action: function () { setEdgeColor(null); }
        }];
        R.palette().forEach(function (p) {
            colors.push({
                id: 'edge-color-' + p.name, role: 'menuitemradio', swatch: p.hex, checked: edgeColorState(edges, p.name),
                label: p.name, action: function () { setEdgeColor(p.name); }
            });
        });
        entries.push({ sep: true }, { header: msg('canvasColor', 'Color') }, { row: colors, label: msg('canvasColor', 'Color') });
        // spec 20261207-1141-canvas-layers D3: レイヤーへ移す（レイヤーが 2 枚から）
        layerMenuEntries(selectedItems(), edges).forEach(function (en) { entries.push(en); });
        // spec 20261208-1211-canvas-selection-image D1: 選んだもの（この線を含む）を画像に（削除は最後のまま）
        var shots = exportImageChoices();
        if (shots.length) { entries.push({ sep: true }); shots.forEach(function (c) { entries.push(c); }); }
        entries.push({ sep: true },
            { id: 'edge-edit-label', icon: 'label', label: msg('canvasEdgeEditLabel', 'Edit label'), action: function () { startEdgeEdit(edgeId); } },
            { id: 'edge-delete', icon: 'trash', danger: true, label: msg('canvasDelete', 'Delete'), action: deleteSelectedEdges });
        openContextMenu('edge', msg('canvasEdgeMenuLabel', 'Arrow'), entries, clientX, clientY);
    }

    /**
     * 線のメニューの「始点 / 終点の矢じりの形…」（spec 20261207-1142-canvas-shapes-uml D5）: 同じ所に矢じりの形のメニューを出す
     * （正典 CanvasModel.EDGE_ENDS の並び — 今の形にチェック。選んだ線の全部に効く・1 回の undo）。キーは線のメニューと同じ
     */
    function openEdgeHeadMenu(key, clientX, clientY) {
        var edges = selectedEdgeList();
        if (!edges.length) { return; }
        var title = key === 'fromEnd' ? msg('canvasEdgeStartArrow', 'Arrowhead at start') : msg('canvasEdgeEndArrow', 'Arrowhead at end');
        var entries = [{ header: title }];
        M.EDGE_ENDS.forEach(function (kind) {
            entries.push({
                id: 'edge-head-' + kind, role: 'menuitemradio', checked: edgeEndKindState(edges, key, kind),
                headIcon: [kind, key === 'fromEnd' ? 'from' : 'to'], label: edgeHeadLabel(kind), action: function () { setEdgeEndKind(key, kind); }
            });
        });
        openContextMenu('edge-head', title, entries, clientX, clientY);
    }

    /**
     * 何も無い所・item の右クリック。itemId（右クリックした item）があり、レイヤーが 2 枚からは、その item を選び（選んでいるものの 1 つなら
     * 選んだまま）今までどおり縦のメニュー:「リンクを置く…」（選ぶとその点に置くポップアップ — round2 D5）+「レイヤーへ移す」（spec
     * 20261207-1141-canvas-layers D3 — 選んだもの全部に効く）。ほか（何も無い所と、レイヤーが 1 枚の item の上 — 今までも何も無い所と同じ
     * メニューで、選ばない）は置くものの横のメニュー（spec 20261208-1213-canvas-empty-context-insert D1 — insertMenuEntries）。
     * spec 20261208-1211-canvas-selection-image D1: 縦のメニューには「画像としてコピー」「画像として保存…」も入り、選んでいる item の上の
     * 右クリックはレイヤーが 1 枚でも縦のメニュー（選んでいない item の上は今までどおり横のメニュー・選ばない）。
     * spec 20261211-0047-canvas-sidepanel-open D1: リンクカード・ファイルのカードの上は、選んでいなくても（レイヤーが 1 枚でも）そのカードを
     * 選んで縦のメニュー — 先頭に浮くパネルと同じ開く操作（開く・新しいタブで開く・サイドパネルで開く — openMenuEntries）
     */
    function openCanvasMenu(clientX, clientY, itemId) {
        var world = toWorld(clientX, clientY);
        var target = { mode: 'point', world: world, clientX: clientX, clientY: clientY };
        // spec 20261208-1211-canvas-selection-image D1: 選んでいる item の上の右クリックは、レイヤーが 1 枚でも縦のメニュー（選んだものを画像に）
        var onSelected = !!(itemId && S.selected[itemId]);
        var hit = itemId ? M.findItem(S.doc, itemId) : null;
        var isCard = !!(hit && (hit.type === 'link' || hit.type === 'file'));
        // spec 20261211-1911-canvas-frame-style-icon-frame D2 / D4: フレーム（名前・角のアイコン — 枠の中の何も無い所は今までどおり）・アイコンの上も、
        // 選んでいなくてもそれを選んで縦のメニュー（見た目の項目・フレームにする — カードと同じ）
        var styled = !!(hit && (hit.type === 'frame' || M.isIconImage(hit)));
        if (hit && (M.layerInfo(S.doc).list.length > 1 || onSelected || isCard || styled)) {
            if (!S.selected[itemId]) { setSelection([itemId], []); }
            var entries = openMenuEntries();
            var looks = styleMenuEntries(clientX, clientY);
            if (looks.length) {
                if (entries.length) { entries.push({ sep: true }); }
                entries = entries.concat(looks);
            }
            if (entries.length) { entries.push({ sep: true }); }
            entries.push({ id: 'place-link', icon: 'link', label: msg('canvasPlaceLink', 'Place link…'), action: function () { openLinkPicker(target); } });
            var shots = exportImageChoices();
            if (shots.length) { entries.push({ sep: true }); shots.forEach(function (c) { entries.push(c); }); }
            // spec 20261212-1730-canvas-zorder-step-frame-fill D3: 重なり順（最前面へ・1 つ前へ・1 つ後ろへ・最背面へ）— レイヤーへ移すの前
            var zs = zOrderMenuEntries();
            if (zs.length) { entries.push({ sep: true }); zs.forEach(function (en) { entries.push(en); }); }
            layerMenuEntries(selectedItems(), selectedEdgeList()).forEach(function (en) { entries.push(en); });
            openContextMenu('item', msg('canvasMenuLabel', 'Canvas'), entries, clientX, clientY);
            return;
        }
        openContextMenu('canvas', msg('canvasInsertMenuLabel', 'Place here'), insertMenuEntries(target), clientX, clientY, { bar: true });
    }

    /**
     * spec 20261211-0047-canvas-sidepanel-open D1: 右クリックの縦のメニューの開く操作 — 今の選択で浮くパネルに出す開く操作（floatPanelOpIds の
     * OPEN_OPS — 同じ判定・同じ名前・同じ関数 runFloatOp。1 つのカードを選んでいるときだけ）
     */
    function openMenuEntries() {
        var items = selectedItems(), edges = selectedEdgeList();
        return floatPanelOpIds(items, edges).filter(function (id) { return OPEN_OPS.indexOf(id) >= 0; }).map(function (id) {
            var v = floatOpView(id, items, edges);
            return { id: id, icon: v.icon, label: v.label, action: function () { runFloatOp(id); } };
        });
    }

    /**
     * spec 20261212-1730-canvas-zorder-step-frame-fill D3: 右クリックの縦のメニューの重なり順（最前面へ・1 つ前へ・1 つ後ろへ・最背面へ）— 今の選択で
     * 浮くパネルに出す重なり順の操作（floatPanelOpIds の Z_OPS — 同じ判定・同じ名前・同じ icon・同じ関数 runFloatOp）。押しても何も変わらない
     * もの（もう一番手前・越える item が無い）は押せない項目（disabled）のまま並べる。フレームを選んでいれば出さない（浮くパネルと同じ — 2026-12-13 の
     * 改め 2）
     */
    function zOrderMenuEntries() {
        var items = selectedItems(), edges = selectedEdgeList();
        return floatPanelOpIds(items, edges).filter(function (id) { return Z_OPS.indexOf(id) >= 0; }).map(function (id) {
            var v = floatOpView(id, items, edges);
            return { id: id, icon: v.icon, label: v.label, disabled: !!v.disabled, action: function () { runFloatOp(id); } };
        });
    }

    /**
     * 何も無い所の右クリックの横のメニューの項目（D1: 付箋・テキスト | 四角・丸・ひし形・図形… | 画像・ファイル・リンクを置く… — 群は
     * INSERT_MENU_GROUPS。名前・icon・置く種類はつなぐ候補と同じ正典 connectChoices）。t = 置き方 { mode: 'point', world = 右クリックした所
     * （置くものの真ん中）, clientX / clientY = 右クリックした画面の点（リンクのポップアップを出す所）}
     */
    function insertMenuEntries(t) {
        var byKind = {};
        connectChoices(false).forEach(function (c) { byKind[c.kind] = c; });
        // フレーム・線はつなぐ候補には無い（右クリックの横のメニューだけ — 2026-12-16 ユーザー依頼）
        byKind.frame = { kind: 'frame', type: 'frame', label: msg('canvasAddFrame', 'Frame') };
        byKind.line = { kind: 'line', label: msg('canvasAddLine', 'Line'), icon: 'lineTool' };
        var out = [];
        INSERT_MENU_GROUPS.forEach(function (g, gi) {
            if (gi) { out.push({ sep: true }); }
            g.forEach(function (kind) {
                var c = byKind[kind];
                // リンクは右クリックの「リンクを置く…」と同じ id（縦のメニュー・round2 D5 と同じ操作）
                out.push({ id: kind === 'link' ? 'place-link' : 'insert-' + kind, icon: c.icon || kind, label: c.label, action: function () { chooseInsert(c, t); } });
            });
        });
        return out;
    }

    /**
     * 横のメニューで選んだ（D2）: t.world（右クリックした所）を真ん中にして今のレイヤーに置き（change の正典 adoptNewIntoLayer）、置いた
     * ものを選ぶ（1 回の undo — placeNewItem）。付箋・テキストはそのまま文字の入力（つなぐ候補と同じ — createConnected）。図形… = 図形の一覧で
     * 選ぶ形（startShapePick の mode 'point' — 選んだ形を同じ所に）、画像・ファイル = 選ぶ画面の後に同じ所へ（pickFilesFor）、リンクを
     * 置く… = リンクのポップアップ（openLinkPicker）。線を引くモードはやめる（ツールバーで置くときと同じ）
     */
    function chooseInsert(c, t) {
        if (!S || S.readOnly || !c || !t) { return; }
        setLineMode(false);
        if (c.kind === 'shapes') { startShapePick(t); return; }
        if (c.kind === 'link') { openLinkPicker(t); return; }
        if (c.kind === 'image' || c.kind === 'file') { pickFilesFor(t, c.kind); return; }
        if (c.kind === 'line') { placeFreeLine(t.world); S.dom.root.focus({ preventScroll: true }); return; }
        var created = placeNewItem(c.type, c.kind === 'frame' ? { text: msg('canvasFrameDefaultName', 'Frame') } : c.shape ? { shape: c.shape } : {}, t.world);
        if (created && (c.type === 'sticky' || c.type === 'text')) { startEdit(created.id); return; }
        S.dom.root.focus({ preventScroll: true });   // 続けて Delete・矢印・Cmd+Z が置いたものに効く
    }

    /**
     * 右クリックの「線」（2026-12-16 ユーザー依頼）: world（右クリックした所）を真ん中にした横の線（NEW_LINE_LENGTH — 両端は何にも付かない点。端の丸を
     * ドラッグして item・線に付ける）を今のレイヤーに置いて選ぶ（1 回の undo — 線を引くモードの線と同じ正典 addEdge・同じ既定の矢じり）
     */
    function placeFreeLine(world) {
        var c = world || viewCenterWorld();
        var x = Math.round(c.x), y = Math.round(c.y), half = NEW_LINE_LENGTH / 2;
        var edge = change(function () { return M.addEdge(S.doc, null, null, { fromPoint: { x: x - half, y: y }, toPoint: { x: x + half, y: y } }); });
        if (edge) { setSelection([], [edge.id]); }
        return edge;
    }

    // ── レイヤーへ移す（spec 20261207-1141-canvas-layers D3 — 右クリック・浮くパネル）──

    /**
     * 移す先の選択肢（上ほど手前 — 一覧と同じ並び）: { id, label, pressed }。pressed = 選んだもの（items・edges）が全部そのレイヤー 'true'・
     * 一部 'mixed'・無い 'false'
     */
    function layerChoices(items, edges) {
        var info = M.layerInfo(S.doc), objs = items.concat(edges), out = [];
        for (var i = info.list.length - 1; i >= 0; i--) {
            var l = info.list[i];
            out.push({ id: l.id, label: layerDisplayName(l, i), pressed: pressedState(objs, function (o) { return M.layerIndexOf(info, o) === i; }) });
        }
        return out;
    }

    /** 右クリックのメニューの「レイヤーへ移す」の項目（区切り・見出し・レイヤーごとの radio）。レイヤーが 1 枚なら無し */
    function layerMenuEntries(items, edges) {
        if (M.layerInfo(S.doc).list.length < 2 || (!items.length && !edges.length)) { return []; }
        var out = [{ sep: true }, { header: msg('canvasMoveToLayer', 'Move to layer') }];
        layerChoices(items, edges).forEach(function (o, k) {
            out.push({ id: 'layer-move-' + k, role: 'menuitemradio', checked: o.pressed, icon: 'layers', label: o.label,
                action: function () { moveSelectionToLayer(o.id); } });
        });
        return out;
    }

    /**
     * 選んだ item・線をレイヤーへ移す（1 回の undo。item は移した先の一番手前へ・フレームは一番奥へ・もうそのレイヤーにあるものは
     * そのまま — 正典 moveToLayer）。両端とも移す item に付いた線も一緒に移す（範囲選択・Cmd+A は付いた線を選ばない — コピーの
     * extractFragment と同じ決まり。非表示・ロックのレイヤーの線は動かさない）。非表示・ロックのレイヤーへ移したものは選ばない
     * （render の pruneSelection）。1 歩の中身は正典 CanvasModel.moveSelectionToLayer（spec 20261215-1541-mcp-canvas-write D1 — MCP の to-layer も同じ関数）
     */
    function moveSelectionToLayer(layerId) {
        var ids = selectedIds(), eids = Object.keys(S.selectedEdges);
        if (S.readOnly || (!ids.length && !eids.length) || typeof layerId !== 'string') { return; }
        change(function () { M.moveSelectionToLayer(S.doc, ids, eids, layerId); });
        renderSelectionClasses();
    }

    /**
     * viewport の右クリック: 線の上 = 線のメニュー、ほか = 置くものの横のメニュー（レイヤーが 2 枚からの item の上は「リンクを置く…」+
     * 「レイヤーへ移す」— openCanvasMenu。選んでいるフレームの中の何も無い所はそのフレームの上と同じ — spec 20261211-0014-canvas-frame-click-select）。
     * 文字の編集中（付箋・ラベルの編集欄）は既定のメニュー（コピー・貼り付け）のまま。読み取り専用では出さない（既定のメニュー — spec
     * 20261208-1213-canvas-empty-context-insert D2）
     */
    function onContextMenu(e) {
        var t = e.target;
        if (t && t.closest && t.closest('[contenteditable]:not([contenteditable="false"]), textarea, input')) { return; }
        if (S.readOnly) {
            // spec 20261211-0047-canvas-sidepanel-open D1: 読み取り専用でも、カード（リンク・ファイル）の上の右クリックはそのカードだけを選んで
            // 開く操作（浮くパネルと同じ — openMenuEntries）だけの縦のメニュー。中身を変える操作（リンクを置く・レイヤー）や画像は出さない（浮く
            // パネルの FLOAT_READONLY_OPS と同じ）。ほか（何も無い所・線・ほかの item）は今までどおり既定のメニュー
            // spec 20261212-1730-canvas-zorder-step-frame-fill D5: 手前の不透明なフレームに隠れたカードは押せない（visibleItemEl）
            var roEl = (t && t.closest && t.closest('.canvas-edge')) ? null : visibleItemEl(itemElAt(t, e.clientX, e.clientY, null), e.clientX, e.clientY);
            var roIt = roEl ? M.findItem(S.doc, roEl.getAttribute('data-id')) : null;
            if (!roIt || (roIt.type !== 'link' && roIt.type !== 'file')) { return; }
            e.preventDefault();
            e.stopPropagation();
            if (selectedIds().length !== 1 || !S.selected[roIt.id] || Object.keys(S.selectedEdges).length) { setSelection([roIt.id], []); }
            var roEntries = openMenuEntries();
            if (roEntries.length) { openContextMenu('item', msg('canvasMenuLabel', 'Canvas'), roEntries, e.clientX, e.clientY); }
            return;
        }
        e.preventDefault();
        e.stopPropagation();
        closeConnectMenu();
        closeLinkPicker(false);
        S.dom.palettePop.hidden = true;
        showEdgeStylePop(false);
        // spec 20261211-1925-canvas-line-bend-points D3: 曲がり点の白い丸 = 「点を消す」「形を元に戻す」のメニュー・区間の青い点 = その線のメニュー
        var bpm = t && t.closest ? t.closest('.canvas-edge-bend, .canvas-edge-bend-mid') : null;
        if (bpm) {
            if (bpm.classList.contains('canvas-edge-bend')) { openBendPointMenu(bpm.getAttribute('data-edge-id'), Number(bpm.getAttribute('data-index')), e.clientX, e.clientY); }
            else { openEdgeMenu(bpm.getAttribute('data-edge-id'), e.clientX, e.clientY); }
            return;
        }
        var eg = t && t.closest ? t.closest('.canvas-edge') : null;
        // spec 20261207-1143-canvas-icon-libraries D6: アイコンの名前の上を通る線より名前（アイコンのメニュー）
        var labelItemEl = eg ? visibleItemEl(iconLabelElUnderEdge(e.clientX, e.clientY), e.clientX, e.clientY) : null;
        // spec 20261212-1730-canvas-zorder-step-frame-fill D5（2026-12-12 レビュー）: 手前の不透明なフレームに隠れた線・item のメニューは出さない
        // （そこはそのフレームの中の何も無い所 — 選んでいればそのフレームのメニュー）
        eg = visibleEdgeEl(eg, e.clientX, e.clientY);
        if (eg && !labelItemEl) { openEdgeMenu(eg.getAttribute('data-edge-id'), e.clientX, e.clientY); return; }
        // item の右クリック（ロックのレイヤーの item はポインタを受けない — 下の item・何も無い所になる。生存線の点線の下の実行中の箱も）
        var itemEl = labelItemEl || visibleItemEl(itemElAt(t, e.clientX, e.clientY, null), e.clientX, e.clientY);
        // spec 20261211-0014-canvas-frame-click-select D3: 選んでいるフレームの中の何も無い所 = そのフレーム（選んだもの）の右クリック（縦の
        // メニュー — 押せばフレームを動かすのと同じく、フレームの上として扱う）。選んでいないフレームの中は今までどおり何も無い所（置くものの
        // 横のメニュー・選ばない — フレームの中へ置ける。クリックで選んでから右クリックすればフレームのメニュー）
        var cw = itemEl ? null : toWorld(e.clientX, e.clientY);
        var selFrame = cw ? frameAtWorld(cw.x, cw.y, true) : null;
        openCanvasMenu(e.clientX, e.clientY, itemEl ? itemEl.getAttribute('data-id') : (selFrame ? String(selFrame.id) : null));
    }

    /** 出ている候補・メニュー・ポップアップを全部閉じる（何も作らない — undo / redo・外の変更・ホイール） */
    function closePopups() {
        closeConnectMenu();
        closeContextMenu();
        closeLinkPicker();
        closeFloatPop(false);
        cancelShapePick(false);   // 図形の一覧の「選ぶ形」も（元の item が無くなっているかもしれない — spec 20261207-1142-canvas-shapes-uml）
        if (S.dom.edgeStylePop) { showEdgeStylePop(false); }
        // フレームの「ほかの色…」で選んでいる途中も終わる（OS の色の選び方は閉じられない — そのあとの色・決めた色は塗らない。undo で戻した色を
        // 決めたときにもう一度塗らない — spec 20261211-1911-canvas-frame-style-icon-frame D2）
        S.framePick = null;
    }

    // ── 選んだものを画像に（spec 20261208-1211-canvas-selection-image）──
    //   右クリックの縦のメニュー・線のメニュー・浮くパネルの「…」から。流れ: 書き出すもの（exportTargets）→ 埋め込む画像を host に頼む
    //   （requestCanvasExportImages — 無ければすぐ）→ 書き出しの見た目（withExportLook）で CanvasRender.exportSvg → PNG（2 倍・長い辺は
    //   EXPORT_MAX_SIDE まで）→ コピーはまず webview のクリップボード（writeImageToClipboard）、写せなければ・保存は host へ（exportCanvasImage）
    //   → 結果を知らせる（exportResultNotice — webview で写せたとき・host の返事 onImageExported で同じ文言）。作っている間は次を受けない

    /** メニューの項目（右クリックの縦のメニュー・線のメニュー・浮くパネルの「…」の選択肢で同じ） */
    function exportImageChoices() {
        if (!canExportImage()) { return []; }
        return [
            { id: 'copy-image', icon: 'copyImage', label: msg('canvasCopyAsImage', 'Copy as image'), action: function () { exportSelectionImage('copy'); } },
            { id: 'save-image', icon: 'saveImage', label: msg('canvasSaveAsImage', 'Save as image…'), action: function () { exportSelectionImage('save'); } }
        ];
    }

    /**
     * 書き出すもの（D1）: 選んだ item（canPick — 非表示・ロックのレイヤーのものは選べない）と、両端とも選んだ item に付いた線・選んだ線
     * （どちらも非表示・ロックのレイヤーの線は入れない — copySelection と同じ決まり）
     */
    function exportTargets() {
        var info = M.layerInfo(S.doc), inSel = Object.create(null);
        var items = S.doc.items.filter(function (it) { return !!it && !!S.selected[it.id] && canPick(info, it); });
        items.forEach(function (it) { inSel[it.id] = true; });
        var edges = S.doc.edges.filter(function (e) {
            if (!e || !canPick(info, e)) { return false; }
            if (S.selectedEdges[e.id]) { return true; }
            var f = attachedId(e, 'from'), t = attachedId(e, 'to');
            return !!(f && t && inSel[f] && inSel[t]);
        });
        return { items: items, edges: edges };
    }

    /** 画像にできるか（読み取り専用では出さない — D9。host に口が無い面でも出さない） */
    function canExportImage() {
        return !!(S && !S.readOnly && S.host && typeof S.host.exportCanvasImage === 'function');
    }

    /** 選んだものを画像にする（mode 'copy' | 'save'）。画像にできない・作っている途中・書き出すものが無いときは何もしない */
    function exportSelectionImage(mode) {
        if (!canExportImage() || S.exportJob) { return; }
        var t = exportTargets();
        if (!t.items.length && !t.edges.length) { return; }
        startExportJob(mode, t, false);
    }

    // ── キャンバス全体を書き出す（spec 20261213-2155-canvas-export-whole）──
    //   ツールバーの「書き出し」のメニュー（openExportMenu — 画像としてコピー・画像として保存…・PDF として保存…）から。範囲は見えているレイヤーの
    //   全部（wholeExportTargets — 選んでいるかによらない）。あとは選んだ所の画像と同じ道（startExportJob → buildExportImage — 描き方・倍率・
    //   縮め方・コピー / 保存）。PDF は画像にせず SVG を host へ（buildExportImage の mode 'pdf'）

    /**
     * 全体の書き出しに入れるか（D2）: item = 見えているレイヤーのもの（ロックのレイヤーは見えているので入れる）・線 = 見えているレイヤーの、画面に
     * 描いている線（端が無くて描けない線は画面にも無い — renderEdges の覚え）。非表示のレイヤーのものは入れない
     */
    function wholeExportFilters() {
        var info = M.layerInfo(S.doc), g0 = S.dom.edgeLayers[0] && S.dom.edgeLayers[0].group;
        return {
            item: function (it) { return !!it && !M.layerOf(info, it).hidden && !!S.itemCache[it.id]; },
            edge: function (e) { return !!e && !M.layerOf(info, e).hidden && !!R.edgeElementOf(g0, e.id); }
        };
    }

    /** 全体の書き出しの範囲（D2 — 選んでいるかによらない。重なりの順は exportSvg が正典の順に並べ直す） */
    function wholeExportTargets() {
        var f = wholeExportFilters();
        return { items: S.doc.items.filter(f.item), edges: S.doc.edges.filter(f.edge) };
    }

    /**
     * 全体を書き出せるか（D1: 読み取り専用でも — 書き出すだけ。host に口が無い面・見えているレイヤーに描くものが無いときは押せない — ツールバーを
     * 出し直すたびに見るので、描くものを 1 つ見つけたらそこでやめる）
     */
    function canExportWhole() {
        if (!S || !S.doc || !S.host || typeof S.host.exportCanvasImage !== 'function') { return false; }
        var f = wholeExportFilters();
        return S.doc.items.some(f.item) || S.doc.edges.some(f.edge);
    }

    /**
     * ツールバーの「書き出し」のメニュー（D1）。右クリックのメニューと同じ口（openContextMenu — ↑↓・Enter・Esc。出ている間のキーはメニューだけが
     * 受ける）で、ボタンの下に出す。もう開いていれば閉じる（ボタンの 2 度押し）。書き出すものが無ければ開かない。byKey = キーで開いた（閉じた後の
     * focus はボタン）— マウスで開いた・マウスの 2 度押しで閉じたら root（選んだまま打つ最初のキーが受け口に入る — openContextMenu の opts.byKey）
     */
    function openExportMenu(btn, byKey) {
        if (S.ctxMenu && S.ctxMenu.kind === 'export') {
            closeContextMenu();
            if (!byKey && !S.editing) { S.dom.root.focus({ preventScroll: true }); }
            return;
        }
        if (!canExportWhole()) { return; }
        closePopups();
        S.dom.palettePop.hidden = true;   // ツールバーの色の選択肢も（ほかのポップアップと重ねない）
        openContextMenu('export', msg('canvasExport', 'Export'), [
            { id: 'export-copy-image', icon: 'copyImage', label: msg('canvasCopyAsImage', 'Copy as image'), action: function () { exportWholeCanvas('copy'); } },
            { id: 'export-save-image', icon: 'saveImage', label: msg('canvasSaveAsImage', 'Save as image…'), action: function () { exportWholeCanvas('save'); } },
            { id: 'export-save-pdf', icon: 'pdf', label: msg('canvasSaveAsPdf', 'Save as PDF…'), action: function () { exportWholeCanvas('pdf'); } }
        ], 0, 0, { anchor: btn, byKey: !!byKey });
    }

    /**
     * 「書き出し」のボタンの上のキー（D1 — キーで操作できる）: Enter・Space・↓ = メニューを開く（最初の項目に focus — そこからは ↑↓・Enter・Esc）。
     * ヘッダーの toolbar のキーは canvas の受け口（onKeyDown）にも届く — 開くキーはここで止める（Enter が選んだ item の文字を書き始めない・
     * Space がパンにならない・↓ が選んだものを動かさない）。ほかのキーは今までどおり（L-20261202-key-routing-across-panes: 処理したものだけ止める）
     */
    function onExportButtonKey(e) {
        var k = e.key;
        if (e.isComposing || e.keyCode === 229 || e.metaKey || e.ctrlKey || e.altKey) { return; }
        if (k !== 'Enter' && k !== ' ' && k !== 'ArrowDown') { return; }
        consumeKey(e);
        var b = S && S.dom.exportBtn;
        if (e.repeat || !b || b.disabled) { return; }
        if (S.editing) { commitEdit(); }
        if (!(S.ctxMenu && S.ctxMenu.kind === 'export')) { openExportMenu(b, true); }
    }

    /** キャンバス全体を書き出す（mode 'copy' | 'save' | 'pdf' — D3 / D4）。書き出すものが無い・作っている途中なら何もしない */
    function exportWholeCanvas(mode) {
        if (!canExportWhole() || S.exportJob) { return; }
        startExportJob(mode, wholeExportTargets(), true);
    }

    /**
     * 書き出しを始める（選んだ所の画像と全体の書き出しの共通 — spec 20261213-2155-canvas-export-whole D3: 同じ道）: 埋め込む画像を host に頼み
     * （無ければすぐ）、そろったら buildExportImage。t = { items, edges }・mode 'copy' | 'save' | 'pdf'・whole = 全体（知らせの文言）
     */
    function startExportJob(mode, t, whole) {
        var st = S, job = {
            id: 'img' + (++S.reqSeq), mode: mode === 'save' || mode === 'pdf' ? mode : 'copy', whole: !!whole,
            ids: t.items.map(function (it) { return it.id; }), eids: t.edges.map(function (e) { return e.id; }), timer: 0
        };
        S.exportJob = job;
        showNotice(job.mode === 'pdf' ? msg('canvasPdfExporting', 'Creating the PDF…') : msg('canvasImageExporting', 'Creating the image…'));
        var srcs = [], seen = Object.create(null);
        var embed = function (src) {
            if (typeof src === 'string' && !seen[src] && R.resolveImageSrc(src, '')) { seen[src] = true; srcs.push(src); }
        };
        t.items.forEach(function (it) {
            if (it.type === 'image') { embed(it.src); }
            // spec 20261211-1911-canvas-frame-style-icon-frame D5: フレームの角のアイコンも埋め込む（書き出しの img の data-canvas-src — canvas-render の exportImg）
            var fic = it.type === 'frame' ? M.frameStyle(it).icon : null;
            if (fic) { embed(fic.src); }
        });
        if (!srcs.length || typeof S.host.requestCanvasExportImages !== 'function') {
            setTimeout(function () { if (S === st && S.exportJob === job) { buildExportImage(job, {}); } }, 0);   // 知らせを先に描く
            return;
        }
        job.timer = setTimeout(function () {
            if (S === st && S.exportJob === job) { job.timedOut = true; buildExportImage(job, {}); }
        }, EXPORT_IMAGES_TIMEOUT_MS);
        S.host.requestCanvasExportImages(job.id, srcs);
    }

    /** host が読んだ埋め込み画像（canvasExportImages）。形の違う data URL は使わない（読めない画像と同じく枠だけ） */
    function onExportImages(m) {
        var job = S.exportJob;
        if (!job || !m || m.requestId !== job.id || job.building) { return; }
        clearTimeout(job.timer);
        var data = Object.create(null);
        (Array.isArray(m.images) ? m.images : []).forEach(function (r) {
            if (r && typeof r.src === 'string' && typeof r.dataUrl === 'string' && EXPORT_DATA_URL_RE.test(r.dataUrl)) { data[r.src] = r.dataUrl; }
        });
        buildExportImage(job, data);
    }

    /**
     * 書き出しの見た目で fn を呼ぶ（D2 / D5）: root を明るいテーマ（data-fr-theme="light"）にし、地の色（--fr-color-bg-canvas — 白抜きの
     * 矢じり・ラベルの縁取り）を白に、選んだ印（item の枠・線の青）を外す。fn の中で計算済みの見た目を読み、同じ task の中で全部戻す
     * （画面には出ない — 描くのは次のフレーム）
     */
    function withExportLook(ids, eids, fn) {
        var root = document.documentElement, back = [], croot = S.dom.root;
        var theme = root.getAttribute('data-fr-theme');
        var bg = root.style.getPropertyValue('--fr-color-bg-canvas'), bgPri = root.style.getPropertyPriority('--fr-color-bg-canvas');
        var drop = function (el, cls) { if (el && el.classList.contains(cls)) { el.classList.remove(cls); back.push([el, cls]); } };
        var g0 = S.dom.edgeLayers[0] && S.dom.edgeLayers[0].group;
        // 読む間は色の transition を止める（canvas-root--exporting — canvas.css）: transition のある要素は、替えた直後の計算済みの値が前の値
        // （暗いテーマの色・選んだ印）のままになる
        croot.classList.add('canvas-root--exporting');
        ids.forEach(function (id) { var e = S.itemCache[id]; if (e) { drop(e.el, 'canvas-item--selected'); drop(e.el, 'canvas-item--connect-target'); } });
        eids.forEach(function (id) { drop(R.edgeElementOf(g0, id), 'canvas-edge--selected'); });
        root.setAttribute('data-fr-theme', 'light');
        root.style.setProperty('--fr-color-bg-canvas', R.EXPORT_BG);
        try {
            return fn();
        } finally {
            if (theme === null) { root.removeAttribute('data-fr-theme'); } else { root.setAttribute('data-fr-theme', theme); }
            if (bg) { root.style.setProperty('--fr-color-bg-canvas', bg, bgPri); } else { root.style.removeProperty('--fr-color-bg-canvas'); }
            back.forEach(function (b) { b[0].classList.add(b[1]); });
            // 戻した見た目を transition を止めたまま確定させてから外す（先に外すと、明るい色から元の色への transition が走って画面がちらつく）
            void croot.offsetWidth;
            croot.classList.remove('canvas-root--exporting');
        }
    }

    /** 書き出しをやめる（作っている途中の印を外す。知らせは text があれば出す） */
    function endExportJob(job, text) {
        if (S && S.exportJob === job) { S.exportJob = null; }
        clearTimeout(job.timer);
        if (text) { showNotice(text); }
    }

    /**
     * SVG → PNG（2 倍。長い辺が EXPORT_MAX_SIDE を超えるなら倍率を下げる — D1 のエッジケース）→ host へ。spec 20261213-2155-canvas-export-whole
     * D4: mode 'pdf' は画像にせず SVG のまま host へ（sendPdfToHost）
     */
    function buildExportImage(job, data) {
        var st = S;
        job.building = true;
        var part = null, missing = 0;
        try {
            var frame = '';
            part = withExportLook(job.ids, job.eids, function () {
                frame = getComputedStyle(document.documentElement).getPropertyValue('--fr-color-border-strong');
                var g0 = S.dom.edgeLayers[0] && S.dom.edgeLayers[0].group;
                return R.exportSvg({
                    doc: S.doc, itemIds: job.ids, edgeIds: job.eids, world: S.dom.world, scale: S.view.scale, pad: EXPORT_PAD,
                    itemEl: function (id) { var e = S.itemCache[id]; return e ? e.el : null; },
                    edgeEl: function (id) { return R.edgeElementOf(g0, id); },
                    imageHref: function (src) { return data[src] || null; },
                    frameColor: frame,
                    // spec 20261213-2155-canvas-export-whole D9: PDF の影は filter でなく半透明の path（Chromium の印刷は filter を画像にする）
                    shadows: job.mode === 'pdf' ? 'paths' : 'filter'
                });
            });
            missing = part ? part.missingImages : 0;
        } catch (e) {
            console.error('[Canvas] export image failed:', e);
            part = null;
        }
        if (!part) {
            endExportJob(job, job.mode === 'pdf' ? msg('canvasPdfExportFailed', 'Could not create the PDF.') : msg('canvasImageExportFailed', 'Could not create the image.'));
            return;
        }
        if (job.mode === 'pdf') { sendPdfToHost(job, part, missing); return; }
        var side = Math.max(part.width, part.height);
        var scale = side * EXPORT_SCALE > EXPORT_MAX_SIDE ? EXPORT_MAX_SIDE / side : EXPORT_SCALE;
        var pw = Math.max(1, Math.min(EXPORT_MAX_SIDE, Math.round(part.width * scale))), ph = Math.max(1, Math.min(EXPORT_MAX_SIDE, Math.round(part.height * scale)));
        // 縮めたか（知らせる）と、知らせる倍率（0 にしない — exportScaleLabel）は別に持つ
        job.scaledDown = scale < EXPORT_SCALE;
        job.scaled = job.scaledDown ? exportScaleLabel(scale) : 0;
        job.missing = missing;
        var info = { mode: job.mode, whole: job.whole, scaledDown: job.scaledDown, scaled: job.scaled, missing: job.missing };
        var failed = function (err) {
            console.error('[Canvas] rasterize failed:', err);
            if (S === st) { endExportJob(job, msg('canvasImageExportFailed', 'Could not create the image.')); }
        };
        /** host へ（コピーは webview のクリップボードで写せなかったときだけ — 保存は保存の画面） */
        var sendToHost = function (blob) {
            return R.blobToDataUrl(blob).then(function (png) {
                if (S !== st || S.exportJob !== job) { return; }
                var payload = { mode: job.mode, png: png, name: String((S.doc && S.doc.title) || '') };
                if (job.mode === 'save') { payload.svg = R.exportSvgString(part, part.width, part.height); }
                S.exportSent = S.exportSent || {};
                S.exportSent[job.id] = info;
                endExportJob(job, '');
                S.host.exportCanvasImage(job.id, payload);
            });
        };
        R.rasterizeSvgBlob(R.exportSvgString(part, pw, ph), pw, ph).then(function (blob) {
            if (S !== st || S.exportJob !== job) { return; }
            if (job.mode !== 'copy') { return sendToHost(blob); }
            // コピー: まず webview のクリップボード（画面のある手元の機械 — remote の窓でも手元に写る）。写せなければ host の道具へ
            return writeImageToClipboard(blob).then(function (ok) {
                if (S !== st || S.exportJob !== job) { return; }
                if (!ok) { return sendToHost(blob); }
                endExportJob(job, '');
                showNotice(exportResultNotice({ ok: true }, info));
            });
        }).then(null, failed);
    }

    /**
     * spec 20261213-2155-canvas-export-whole D4: PDF は画像にしない — 1 倍の SVG（保存の SVG と同じ部品。根の width / height = 1 ページの大きさ
     * — CSS px）を host へ（host が md の PDF と同じエンジンで PDF にして、保存の画面で選んだ所に書く）。長い辺が EXPORT_PDF_MAX_SIDE（200 インチ）
     * を超える絵はページを縮める（viewBox はそのまま — 中身は縮むだけで粗くならない）— 結果と一緒に知らせる
     */
    function sendPdfToHost(job, part, missing) {
        var side = Math.max(part.width, part.height), k = side > EXPORT_PDF_MAX_SIDE ? EXPORT_PDF_MAX_SIDE / side : 1;
        var svg = R.exportSvgString(part, Math.min(EXPORT_PDF_MAX_SIDE, part.width * k), Math.min(EXPORT_PDF_MAX_SIDE, part.height * k));
        S.exportSent = S.exportSent || {};
        S.exportSent[job.id] = { mode: 'pdf', whole: job.whole, scaledDown: k < 1, scaled: k < 1 ? exportScaleLabel(k) : 0, missing: missing };
        endExportJob(job, '');
        S.host.exportCanvasImage(job.id, { mode: 'pdf', svg: svg, name: String((S.doc && S.doc.title) || '') });
    }

    /** 縮めた倍率の知らせの数（小数 2 桁で切り捨て。それで 0 になる — 0.01 倍より小さい — ときは有効数字 2 桁） */
    function exportScaleLabel(scale) {
        var v = Math.floor(scale * 100) / 100;
        return v > 0 ? v : Number(scale.toPrecision(2));
    }

    /**
     * PNG（Blob）を webview のクリップボードへ（navigator.clipboard.write）。写せたら true。API が無い・断られた（窓に focus が無い など）・
     * EXPORT_CLIPBOARD_TIMEOUT_MS で終わらないときは false（呼ぶ側が host の道具に回す）
     */
    function writeImageToClipboard(blob) {
        return new Promise(function (resolve) {
            var done = false, timer = 0;
            var finish = function (ok) { if (!done) { done = true; clearTimeout(timer); resolve(ok); } };
            try {
                var cb = navigator.clipboard;
                if (!cb || typeof cb.write !== 'function' || typeof ClipboardItem !== 'function') { finish(false); return; }
                timer = setTimeout(function () { finish(false); }, EXPORT_CLIPBOARD_TIMEOUT_MS);
                cb.write([new ClipboardItem({ 'image/png': blob })]).then(function () { finish(true); }, function (e) {
                    console.warn('[Canvas] webview clipboard write failed — falling back to the host:', e && e.message ? e.message : e);
                    finish(false);
                });
            } catch (e) {
                finish(false);
            }
        });
    }

    /**
     * 書き出しの結果の知らせ（m = { ok, error?, fileName? } — host の canvasImageExported・webview のクリップボードで写せた）: コピーした・保存した・
     * 写せない（保存を勧める）・同じ名前のファイルがある・保存できない。縮めた（PNG だけ — 保存した SVG は 1 倍のベクターのまま）・枠だけにしたも。
     * やめた（cancelled）は '' — 何も出さない。PDF（spec 20261213-2155-canvas-export-whole D4）は pdfResultNotice
     */
    function exportResultNotice(m, sent) {
        if (!m.ok && m.error === 'cancelled') { return ''; }
        if (sent.mode === 'pdf') { return pdfResultNotice(m, sent); }
        var name = function () { return String(m.fileName || ''); };
        var parts = [];
        if (m.ok) {
            var svgSaved = sent.mode === 'save' && /\.svg$/i.test(String(m.fileName || ''));
            parts.push(sent.mode === 'save'
                ? msg('canvasImageSavedAs', 'Saved the image ({name}).').replace('{name}', name)
                : msg('canvasImageCopied', 'Copied as an image.'));
            // 全体の書き出し（spec 20261213-2155-canvas-export-whole D2）は「キャンバスが大きいので」— 選んだ所は今までどおり
            var scaledText = sent.whole
                ? msg('canvasWholeScaledDown', 'The canvas is large, so it was exported at {scale}× (up to 8192 px on the long side).')
                : msg('canvasImageScaledDown', 'The selection is large, so it was exported at {scale}× (up to 8192 px on the long side).');
            if (sent.scaledDown && !svgSaved) { parts.push(scaledText.replace('{scale}', String(sent.scaled))); }
            if (sent.missing) { parts.push(msg('canvasImageSomeMissing', '{count} image(s) could not be read and are shown as empty frames.').replace('{count}', String(sent.missing))); }
        } else if (sent.mode === 'copy' && m.error === 'clipboard') {
            parts.push(msg('canvasImageCopyFailed', 'Could not write the image to the clipboard. Use “Save as image…” to save it instead.'));
        } else if (sent.mode === 'save' && m.error === 'exists' && m.fileName) {
            // 拡張子を足した名前のファイルがもうある（保存の画面が上書きを確かめていない名前 — 上書きしない）
            parts.push(msg('canvasImageSaveExists', 'A file with the same name ({name}) already exists, so the image was not saved. Save it with a different name.').replace('{name}', name));
        } else {
            parts.push(sent.mode === 'save' ? msg('canvasImageSaveFailed', 'Could not save the image.') : msg('canvasImageExportFailed', 'Could not create the image.'));
        }
        return parts.join(' ');
    }

    /**
     * 「PDF として保存…」の結果の知らせ（spec 20261213-2155-canvas-export-whole D4 — host の canvasImageExported）: 保存した（ページを縮めた・
     * 読めない画像を枠だけにしたも）・PDF を作る Chrome / Edge が無い（設定 fractal.pdfBrowserPath の案内 — md の PDF と同じ）・時間内に作れない
     * （画像として保存を勧める — D10）・同じキャンバスの PDF をまだ作っている（D11）・同じ名前のファイルがある・書けない・作れない
     */
    function pdfResultNotice(m, sent) {
        var name = function () { return String(m.fileName || ''); };
        var parts = [];
        if (m.ok) {
            parts.push(msg('canvasPdfSavedAs', 'Saved the PDF ({name}).').replace('{name}', name));
            if (sent.scaledDown) { parts.push(msg('canvasPdfScaledDown', 'The canvas is large, so the PDF page was made {scale}× as large (up to 200 inches on the long side). The drawing stays sharp when zoomed.').replace('{scale}', String(sent.scaled))); }
            if (sent.missing) { parts.push(msg('canvasImageSomeMissing', '{count} image(s) could not be read and are shown as empty frames.').replace('{count}', String(sent.missing))); }
        } else if (m.error === 'browser') {
            parts.push(msg('canvasPdfBrowserNotFound', 'Saving as PDF requires Google Chrome or Microsoft Edge. Install one, or set "fractal.pdfBrowserPath".'));
        } else if (m.error === 'pdf-timeout') {
            parts.push(msg('canvasPdfTimedOut', 'The canvas is too large to make a PDF in time. Use “Save as image…” instead.'));
        } else if (m.error === 'busy') {
            parts.push(msg('canvasPdfBusy', 'A PDF of this canvas is still being made. Try again when it is done.'));
        } else if (m.error === 'exists' && m.fileName) {
            parts.push(msg('canvasPdfSaveExists', 'A file with the same name ({name}) already exists, so the PDF was not saved. Save it with a different name.').replace('{name}', name));
        } else if (m.error === 'write-failed') {
            parts.push(msg('canvasPdfSaveFailed', 'Could not save the PDF.'));
        } else {
            parts.push(msg('canvasPdfExportFailed', 'Could not create the PDF.'));
        }
        return parts.join(' ');
    }

    /**
     * 結果の知らせを出しておく時間: PDF が作れなかった（Chrome / Edge が無い・作れない・時間切れ — 読んで直す: 設定の案内・画像として保存）は
     * EXPORT_ERROR_NOTICE_MS（D12）。ほかは既定（showNotice）
     */
    function exportNoticeMs(m, sent) {
        if (sent.mode !== 'pdf' || m.ok) { return 0; }
        return m.error === 'browser' || m.error === 'pdf-timeout' || m.error === 'pdf-failed' ? EXPORT_ERROR_NOTICE_MS : 0;
    }

    /** host の結果（canvasImageExported）を知らせる（exportResultNotice。やめたら知らせを消す） */
    function onImageExported(m) {
        var sent = S.exportSent && m ? S.exportSent[m.requestId] : null;
        if (!sent) { return; }
        delete S.exportSent[m.requestId];
        var text = exportResultNotice(m, sent);
        if (!text) { S.dom.notice.hidden = true; return; }
        showNotice(text, exportNoticeMs(m, sent));
    }

    // ── 浮くパネル（round2 D14）──
    //   選んだものの上（上に余地が無ければ下）に浮く、選んだものでできる操作だけのパネル（FLOAT_OPS_BY_KIND — 複数を選んだら全部に
    //   できるものだけ）。操作はヘッダーの toolbar・線のメニューと同じ関数（setColor・runZOrder・deleteSelection・
    //   toggleEdgeEnd・setEdgeStroke・setEdgeColor・startEdit・startEdgeEdit・openLink・openFileCard）。ヘッダーの toolbar はそのまま。
    //   - パン・ズーム・ホイールに付いていく（applyView のたびに出し直す）。選んだものが画面の外なら出さない
    //   - 動かす・大きさを変える・範囲選択・矢印を引く・文字を書く間と、つなぐ候補・リンクのポップアップ・右クリックのメニューが
    //     出ている間は隠す（floatPanelBlocked）
    //   - 押しても focus は canvas のまま（mousedown を止める — 続けて Delete・Cmd+Z・矢印が canvas に効く）。キーボードでは
    //     ヘッダーの toolbar から Tab で入り（role=toolbar・Tab の止まる所は 1 つ）、←→ で動き、Enter / Space で押し、↓ で選択肢を開き、
    //     Esc で canvas に戻る。どのボタンも名前（aria-label）と tooltip（title）を持つ
    //   - 文字は i18n の名前だけ（選んだものの文字・名前は入れない — textContent / 属性だけ）

    /** 浮くパネルを隠す間か: 文字を書いている・候補 / メニュー / ポップアップが出ている・動かしている（パンは付いていく） */
    function floatPanelBlocked() {
        // 図形の一覧で形を選んでいる間（つなぐ候補の「図形…」— spec 20261207-1142-canvas-shapes-uml D2）も隠す
        if (S.editing || S.connectMenu || S.linkPicker || S.ctxMenu || S.shapePick) { return true; }
        var d = S.drag;
        if (!d) { return false; }
        if (d.mode === 'move') { return !!d.started; }      // 押しただけ（クリック）では隠さない
        // 青丸のクリック（D13）・線を引く・端の丸・曲がり点（spec 20261211-1925-canvas-line-bend-points D3）も同じ
        if (d.mode === 'connect' || d.mode === 'line' || d.mode === 'edge-end' || d.mode === 'bend') { return !!d.moved; }
        return d.mode !== 'pan';                            // 大きさの変更・範囲選択
    }

    /** list のうち pred を満たすもの: 全部 'true'・一部 'mixed'・無い 'false'（押した状態 — ヘッダーの toolbar の edgeEndPressed と同じ形） */
    function pressedState(list, pred) {
        var on = list.filter(pred).length;
        return list.length && on === list.length ? 'true' : (on ? 'mixed' : 'false');
    }

    function isColorable(it) { return it.type === 'sticky' || it.type === 'shape'; }

    /** 選んだもの（items・edges）でできる操作の id（FLOAT_GROUPS の並び）。複数なら全部にできるもの、読み取り専用は中身を変えないもの */
    function floatPanelOpIds(items, edges) {
        // アイコン（名前つきの画像 — spec 20261207-1143-canvas-icon-libraries D6）は kind 'icon'（名前を変えられる）
        var kinds = items.map(function (it) { return M.isKnownItemType(it.type) ? (M.isIconImage(it) ? 'icon' : it.type) : 'unknown'; });
        if (edges.length) { kinds.push('edge'); }
        if (!kinds.length) { return []; }
        var single = items.length + edges.length === 1;
        var layered = M.layerInfo(S.doc).list.length > 1;
        // 揃える・等間隔（2026-12-15）: 揃えるまとまりの数（正典 arrangeUnits — フレームとその中身は 1 つ。線も選んでいれば出さないので数えない）。
        // その操作を見るときに 1 回だけ数える
        var units = -1;
        var unitCount = function () {
            if (units < 0) { units = edges.length || items.length < M.ALIGN_MIN_UNITS ? 0 : M.arrangeUnits(S.doc, items.map(function (it) { return it.id; })).length; }
            return units;
        };
        var out = [];
        FLOAT_GROUPS.forEach(function (g) {
            g.forEach(function (id) {
                if (FLOAT_SINGLE_OPS[id] && !single) { return; }
                if (S.readOnly && !FLOAT_READONLY_OPS[id]) { return; }
                if (id === 'layer' && !layered) { return; }   // レイヤーへ移す = レイヤーが 2 枚から（spec 20261207-1141-canvas-layers D3）
                // 揃えるのはまとまりが 2 つから・等間隔は 3 つから（選んでいるのが 1 つ — フレームとその中身だけ — なら出さない）
                if (ALIGN_FLOAT_OPS[id] && unitCount() < M.ALIGN_MIN_UNITS) { return; }
                if (DISTRIBUTE_FLOAT_OPS[id] && unitCount() < M.DISTRIBUTE_MIN_UNITS) { return; }
                if (id === 'more' && !canExportImage()) { return; }   // 画像に（spec 20261208-1211-canvas-selection-image D9）
                // spec 20261211-0047-canvas-sidepanel-open D1: 新しいタブ（ファイルのカードは host に口があるときだけ）・サイドパネル（開けるカード
                // だけ — Notes の md・page・ビューアで見られる添付）。どちらも 1 つだけ選んでいるとき（FLOAT_SINGLE_OPS）
                if (id === 'open-tab' && !canOpenInNewTab(items[0])) { return; }
                if (id === 'open-side' && !sidePanelTarget(items[0])) { return; }
                // spec 20261211-1911-canvas-frame-style-icon-frame D5: アイコンを外す = 角のアイコン（知っている形 — 描いているもの）のあるフレームを選んでいるとき
                if (id === 'frame-unicon' && !items.some(function (it) { return !!M.frameStyle(it).icon; })) { return; }
                if (kinds.every(function (k) { return FLOAT_OPS_BY_KIND[k].indexOf(id) >= 0; })) { out.push(id); }
            });
        });
        return out;
    }

    /** 操作 id のボタンの見え方（名前・icon・押した状態・押せるか・色の見本）。状態は選んだもの全部から（ヘッダーの toolbar と同じ判定） */
    function floatOpView(id, items, edges) {
        var v = { id: id };
        switch (id) {
            case 'shape': {
                // spec 20261207-1142-canvas-shapes-uml D6: 今の形の見本（選んだ図形の形が混ざっていれば最初の図形の形）。押すと分類つきで全部の形
                var first = items.filter(function (it) { return it.type === 'shape'; })[0];
                v.shapeIcon = first && M.SHAPES.indexOf(first.shape) >= 0 ? first.shape : 'rect';
                v.label = msg('canvasShapeKind', 'Shape');
                v.popover = true;
                break;
            }
            case 'color': {
                var colored = items.filter(isColorable)[0];
                v.label = msg('canvasColor', 'Color');
                v.popover = true;
                v.swatch = (colored && R.colorHex(colored.color)) || '';
                break;
            }
            // spec 20261212-1730-canvas-zorder-step-frame-fill D3: 最前面へ・1 つ前へ・1 つ後ろへ・最背面へ（ヘッダーの toolbar と同じ名前・icon・判定）
            case 'front': case 'forward': case 'backward': case 'back': {
                var zv = zOrderView(id);
                v.icon = zv.icon; v.label = zv.label;
                v.disabled = !zOrderChanges(id, zOrderTargetIds(items));
                break;
            }
            case 'delete': v.icon = 'trash'; v.label = msg('canvasDelete', 'Delete'); v.danger = true; break;
            case 'rename': v.icon = 'label'; v.label = msg('canvasRenameFrame', 'Rename'); break;
            // spec 20261211-1911-canvas-frame-style-icon-frame D2: フレームの角（今の角の見本 — 選んだフレームで混ざっていれば最初のフレーム）・色（今の
            // 線の色の丸 — 線なしなら中の色・どちらも既定なら既定の色）・線の種類。D5: アイコンを外す。D4: アイコンの「フレームにする」
            case 'frame-corner': {
                var fc = items.filter(function (it) { return it.type === 'frame'; })[0];
                v.icon = fc && M.frameStyle(fc).corner === 'square' ? 'cornerSquare' : 'cornerRound';
                v.label = msg('canvasFrameCorner', 'Corners'); v.popover = true;
                break;
            }
            case 'frame-color': {
                var ff = items.filter(function (it) { return it.type === 'frame'; })[0], fs = M.frameStyle(ff);
                // 描いている色（パレットに無い色名は color の色 — canvas-render の frameColorHex。'none' は色の丸にしない）
                var fsh = R.frameColorHex(fs.stroke, ff), ffh = R.frameColorHex(fs.fill, ff);
                v.label = msg('canvasColor', 'Color'); v.popover = true;
                v.swatch = (fsh !== 'none' && fsh) || (ffh !== 'none' && ffh) || '';
                break;
            }
            case 'frame-line': v.icon = 'lineStyle'; v.label = msg('canvasEdgeLineStyle', 'Line style'); v.popover = true; break;
            case 'frame-unicon': v.icon = 'unicon'; v.label = msg('canvasFrameRemoveIcon', 'Remove icon'); break;
            case 'to-frame': v.icon = 'toFrame'; v.label = msg('canvasIconToFrame', 'Make into a frame'); break;
            case 'open': v.icon = 'open'; v.label = msg('canvasOpen', 'Open'); break;
            case 'open-tab': v.icon = 'openTab'; v.label = msg('canvasOpenInNewTab', 'Open in new tab'); break;
            // spec 20261211-0047-canvas-sidepanel-open D1 / D2: サイドパネルで開く（Cmd/Ctrl+/ と同じ）
            case 'open-side': v.icon = 'openSide'; v.label = msg('canvasOpenInSidePanel', 'Open in side panel'); break;
            // spec 20261207-1142-canvas-shapes-uml D5: 始点 / 終点の矢じりの形（押すと なし・矢印・白抜きの三角・白抜きのひし形・塗りのひし形）。
            // 見本は今の形（選んだ線で混ざっていれば最初の線の形）
            case 'edge-start-arrow':
                v.headIcon = [edges[0] ? M.edgeEnds(edges[0]).fromEnd : 'none', 'from'];
                v.label = msg('canvasEdgeStartArrow', 'Arrowhead at start'); v.popover = true;
                break;
            case 'edge-end-arrow':
                v.headIcon = [edges[0] ? M.edgeEnds(edges[0]).toEnd : 'arrow', 'to'];
                v.label = msg('canvasEdgeEndArrow', 'Arrowhead at end'); v.popover = true;
                break;
            case 'edge-reverse': v.icon = 'reverse'; v.label = msg('canvasEdgeReverse', 'Reverse direction'); break;
            case 'edge-route':
                // 今の形の icon（選んだ線が混ざっていれば最初の線の形 — 選ぶと選択肢に押した状態が出る）
                v.icon = ROUTE_ICONS[edges[0] ? M.edgeRoute(edges[0]) : 'straight'] || 'routeStraight';
                v.label = msg('canvasEdgeRoute', 'Line shape'); v.popover = true;
                break;
            case 'edge-bend':
                // spec 20261211-1925-canvas-line-bend-points D2: 形の決め方（自動 / 手動）— 今の決め方の icon（混ざっていれば最初の線）
                v.icon = edges[0] && M.isManualEdge(edges[0]) ? 'bendManual' : 'bendAuto';
                v.label = msg('canvasEdgeBendMode', 'Shape (automatic / manual)'); v.popover = true;
                break;
            case 'edge-style': v.icon = 'lineStyle'; v.label = msg('canvasEdgeLineStyle', 'Line style'); v.popover = true; break;
            case 'edge-width': v.icon = 'lineWidth'; v.label = msg('canvasEdgeWidth', 'Width'); v.popover = true; break;
            case 'edge-color':
                v.label = msg('canvasColor', 'Color'); v.popover = true;
                v.swatch = (edges[0] && R.colorHex(edges[0].color)) || '';   // '' = 既定の色（線の色の丸）
                break;
            case 'edge-label': v.icon = 'label'; v.label = msg('canvasEdgeEditLabel', 'Edit label'); break;
            // spec 20261207-1141-canvas-layers D3: レイヤーへ移す（選択肢 = レイヤーの名前 — floatPopChoices）
            case 'layer': v.icon = 'layers'; v.label = msg('canvasMoveToLayer', 'Move to layer'); v.popover = true; break;
            // spec 20261208-1211-canvas-selection-image D1: 「…」（押すと 画像としてコピー・画像として保存…）
            case 'more': v.icon = 'more'; v.label = msg('canvasMoreActions', 'More actions'); v.popover = true; break;
            // 2026-12-15: 揃える・等間隔（正典 alignItems / distributeItems — alignSelection / distributeSelection）
            case 'align-left': v.icon = 'alignLeft'; v.label = msg('canvasAlignLeft', 'Align left'); break;
            case 'align-hcenter': v.icon = 'alignHCenter'; v.label = msg('canvasAlignHCenter', 'Align center'); break;
            case 'align-right': v.icon = 'alignRight'; v.label = msg('canvasAlignRight', 'Align right'); break;
            case 'align-top': v.icon = 'alignTop'; v.label = msg('canvasAlignTop', 'Align top'); break;
            case 'align-vcenter': v.icon = 'alignVCenter'; v.label = msg('canvasAlignVCenter', 'Align middle'); break;
            case 'align-bottom': v.icon = 'alignBottom'; v.label = msg('canvasAlignBottom', 'Align bottom'); break;
            case 'distribute-horizontal': v.icon = 'distributeH'; v.label = msg('canvasDistributeHorizontal', 'Distribute horizontally'); break;
            case 'distribute-vertical': v.icon = 'distributeV'; v.label = msg('canvasDistributeVertical', 'Distribute vertically'); break;
        }
        return v;
    }

    /** 浮くパネルを今の選択に合わせる（中身・状態・位置。隠す間・できる操作が無い・画面の外なら隠す） */
    function updateFloatPanel() {
        if (!S || !S.dom || !S.dom.floatPanel) { return; }
        var items = selectedItems(), edges = selectedEdgeList();
        var ids = floatPanelBlocked() ? [] : floatPanelOpIds(items, edges);
        if (!ids.length) { hideFloatPanel(); return; }
        var views = ids.map(function (id) { return floatOpView(id, items, edges); });
        // 選んだもの・操作・状態が変わったときだけ作り直す（パン・ズームは位置だけ）
        var sig = (S.readOnly ? 'r' : 'w') + '#' + items.map(function (it) { return it.id; }).join(',') + '#' +
            edges.map(function (e) { return e.id; }).join(',') + '#' +
            views.map(function (v) {
                return [v.id, v.pressed || '', v.disabled ? 1 : 0, v.swatch || '', v.icon || '', v.shapeIcon || '', v.headIcon ? v.headIcon.join('/') : ''].join(':');
            }).join('|');
        if (sig !== S.floatSig) { buildFloatPanel(views, sig); }
        S.dom.floatPanel.hidden = false;
        if (!positionFloatPanel(items, edges)) { hideFloatPanel(); }
    }

    /** 隠す。パネルに focus があったら canvas（root）へ（body に落ちると Delete・Cmd+Z が canvas に届かない） */
    function hideFloatPanel() {
        var panel = S.dom.floatPanel;
        closeFloatPop(false);
        if (panel.hidden) { return; }
        var hadFocus = panel.contains(document.activeElement);
        panel.hidden = true;
        if (hadFocus) { S.dom.root.focus({ preventScroll: true }); }
    }

    /** パネルのボタンを作り直す（群の間に区切り）。focus のあったボタン（選択肢の中ならそのボタン）は作り直した同じ操作へ */
    function buildFloatPanel(views, sig) {
        var panel = S.dom.floatPanel, pop = S.dom.floatPop;
        var ae = document.activeElement;
        var focusOp = null;
        if (ae && panel.contains(ae)) { focusOp = pop.contains(ae) ? (S.floatPop ? S.floatPop.op : null) : ae.getAttribute('data-float-op'); }
        closeFloatPop(false);
        while (panel.firstChild && panel.firstChild !== pop) { panel.removeChild(panel.firstChild); }
        var byId = {};
        views.forEach(function (v) { byId[v.id] = v; });
        var first = true;
        FLOAT_GROUPS.forEach(function (g) {
            var group = g.filter(function (id) { return byId[id]; });
            if (!group.length) { return; }
            if (!first) { panel.insertBefore(el('span', 'canvas-float-sep', { 'aria-hidden': 'true' }), pop); }
            first = false;
            group.forEach(function (id) { panel.insertBefore(floatButton(byId[id]), pop); });
        });
        S.floatSig = sig;
        // Tab の止まる所（roving tabindex）: focus のあった操作・前に止まっていた操作（押せなくなったら隣の押せるボタン）、無ければ最初
        var stop = nearestFloatButton(focusOp || S.floatRoving) || floatPanelButtons()[0] || null;
        setFloatRoving(stop);
        if (focusOp) {
            // キーボードで押したボタンが押せなくなった（もう一番手前 など）: 隣の押せるボタンへ（パネルの中で続けられる）。無ければ root
            if (stop) { stop.focus({ preventScroll: true }); } else { S.dom.root.focus({ preventScroll: true }); }
        }
    }

    /** op のボタン。押せなければ並びの次（無ければ前）の押せるボタン。op のボタンが無ければ null */
    function nearestFloatButton(op) {
        var all = Array.prototype.slice.call(S.dom.floatPanel.querySelectorAll('.canvas-float-btn'));
        var i = -1;
        for (var j = 0; j < all.length; j++) { if (all[j].getAttribute('data-float-op') === op) { i = j; break; } }
        if (i < 0) { return null; }
        for (var a = i; a < all.length; a++) { if (!all[a].disabled) { return all[a]; } }
        for (var b = i - 1; b >= 0; b--) { if (!all[b].disabled) { return all[b]; } }
        return null;
    }

    /**
     * 1 つのボタン（名前は aria-label と title — 文字の glyph が無いので読み上げにも tooltip にも名前を渡す）。idAttr = v.id を入れる属性
     * （既定は data-float-op。右クリックの横のメニュー — openContextMenu の bar — は data-canvas-menu）
     */
    function floatButton(v, idAttr) {
        var attrs = { type: 'button', tabindex: '-1' };
        attrs[idAttr || 'data-float-op'] = v.id;
        attrs.title = v.label;
        attrs['aria-label'] = v.label;
        var b = el('button', 'canvas-float-btn' + (v.danger ? ' canvas-float-btn--danger' : ''), attrs);
        if (v.pressed !== undefined) { b.setAttribute('aria-pressed', v.pressed); }
        if (v.popover) { b.setAttribute('aria-haspopup', 'true'); b.setAttribute('aria-expanded', 'false'); }
        if (v.disabled) { b.disabled = true; }
        if (v.shapeIcon) {
            b.appendChild(R.shapeIconSvg(v.shapeIcon, 16));   // 今の図形の形（spec 20261207-1142-canvas-shapes-uml D6）
        } else if (v.headIcon) {
            b.appendChild(R.headIconSvg(v.headIcon[0], v.headIcon[1]));   // 今の矢じりの形（D5）
        } else if (v.icon) {
            b.appendChild(iconEl(v.icon));
        } else {
            // 色のボタン: 今の色の丸（色は検査した hex だけ — CanvasRender.colorHex。'' = 既定の色）
            var dot = el('span', 'canvas-float-dot' + (v.swatch ? '' : ' canvas-float-dot--default'), { 'aria-hidden': 'true' });
            if (v.swatch) { dot.style.background = v.swatch; }
            b.appendChild(dot);
        }
        return b;
    }

    /** 押せるパネルのボタン（並び順。選択肢の中は入れない） */
    function floatPanelButtons() {
        return Array.prototype.filter.call(S.dom.floatPanel.querySelectorAll('.canvas-float-btn'), function (b) { return !b.disabled; });
    }

    function floatPanelButton(op) {
        var list = S.dom.floatPanel.querySelectorAll('.canvas-float-btn');
        for (var i = 0; i < list.length; i++) { if (list[i].getAttribute('data-float-op') === op) { return list[i]; } }
        return null;
    }

    /** Tab の止まる所を b にする（ほかは tabindex -1） */
    function setFloatRoving(b) {
        var list = S.dom.floatPanel.querySelectorAll('.canvas-float-btn');
        for (var i = 0; i < list.length; i++) { list[i].setAttribute('tabindex', list[i] === b ? '0' : '-1'); }
        S.floatRoving = b ? b.getAttribute('data-float-op') : null;
    }

    /**
     * 選んだもの（items・edges）の画面の上の外接矩形（client 座標）。矢印は線の両端と真ん中（曲線の頂点）・ラベル、フレームは枠の上の
     * 名前も入れる（名前の上に出す）。無ければ null
     */
    function selectionClientRect(items, edges) {
        var b = null;
        function add(x, y) {
            if (!isFinite(x) || !isFinite(y)) { return; }
            if (!b) { b = { minX: x, minY: y, maxX: x, maxY: y }; return; }
            b.minX = Math.min(b.minX, x); b.maxX = Math.max(b.maxX, x);
            b.minY = Math.min(b.minY, y); b.maxY = Math.max(b.maxY, y);
        }
        items.forEach(function (it) {
            var x = Number(it.x), y = Number(it.y);
            add(x, y);
            add(x + Number(it.w), y + Number(it.h));
        });
        if (edges.length) {
            var geoms = R.edgeGeometries(S.doc);
            edges.forEach(function (e) {
                var g = geoms[e.id];
                if (!g) { return; }
                // 線の形の全体（折れ線の曲がる所・曲線の膨らみも — spec 20261207-1140-canvas-lines D6）
                var eb = M.edgeBounds(g);
                if (eb) { add(eb.minX, eb.minY); add(eb.maxX, eb.maxY); }
                add(g.x1, g.y1);
                add(g.x2, g.y2);
                add(g.mx, g.my);
                if (e.label) { add(g.mx, g.my - EDGE_LABEL_RISE); }
            });
        }
        if (!b) { return null; }
        var tl = toClient({ x: b.minX, y: b.minY }), br = toClient({ x: b.maxX, y: b.maxY });
        var r = { left: tl.x, top: tl.y, right: br.x, bottom: br.y };
        items.forEach(function (it) {
            var entry = it.type === 'frame' ? S.itemCache[it.id] : null;
            var lab = entry ? entry.el.querySelector('.canvas-frame-label') : null;
            var lr = lab ? lab.getBoundingClientRect() : null;
            if (lr && (lr.width || lr.height)) {
                r.left = Math.min(r.left, lr.left); r.top = Math.min(r.top, lr.top);
                r.right = Math.max(r.right, lr.right); r.bottom = Math.max(r.bottom, lr.bottom);
            }
        });
        return r;
    }

    /**
     * パネルを選んだものの上（viewport の上に余地が無ければ下、どちらにも無ければ viewport の上の端）に、選んだものの真ん中に
     * そろえて出す（viewport の中に収める）。1 つの item を選んでいるときは上下の青丸を隠さない間をあける。選んだものが画面の外なら false
     */
    function positionFloatPanel(items, edges) {
        var panel = S.dom.floatPanel;
        var r = selectionClientRect(items, edges);
        var vr = viewportRect();
        if (!r || !vr.width || !vr.height || r.right < vr.left || r.left > vr.right || r.bottom < vr.top || r.top > vr.bottom) { return false; }
        var rr = S.dom.root.getBoundingClientRect();
        var m = FLOAT_PANEL_MARGIN;
        // 狭い面（Notes の側のパネルなど）では viewport の幅で折り返す（ヘッダーの toolbar と同じ — 右のボタンが切れない。canvas.css の flex-wrap。
        // 2026-12-15: 揃える・等間隔で複数を選んだときのボタンが増えた）
        panel.style.maxWidth = Math.max(0, Math.floor(vr.width - 2 * m)) + 'px';
        var pw = panel.offsetWidth, ph = panel.offsetHeight;
        var gap = items.length === 1 && !S.readOnly ? FLOAT_PANEL_GAP_HANDLES : FLOAT_PANEL_GAP;
        var side = 'above', top = r.top - gap - ph;
        if (top < vr.top + m) {
            if (r.bottom + gap + ph <= vr.bottom - m) { side = 'below'; top = r.bottom + gap; }
            else { side = 'inside'; top = vr.top + m; }
        }
        var left = Math.max(vr.left + m, Math.min((r.left + r.right) / 2 - pw / 2, vr.right - m - pw));
        panel.style.left = Math.round(left - rr.left) + 'px';
        panel.style.top = Math.round(top - rr.top) + 'px';
        panel.setAttribute('data-side', side);
        positionFloatPop();
        return true;
    }

    /** パネルのボタンを押した（マウス = focus は canvas のまま・キーボード = e.detail 0 — focus はパネルの中） */
    function onFloatPanelClick(e) {
        if (!S) { return; }
        var viaKey = e.detail === 0;
        var t = e.target;
        var opt = t && t.closest ? t.closest('.canvas-float-option') : null;
        if (opt && S.floatPop) {
            var popOp = S.floatPop.op, value = opt.getAttribute('data-float-value');
            S.dom.palettePop.hidden = true;
            showEdgeStylePop(false);
            applyFloatPopValue(popOp, value);
            closeFloatPop(viaKey);
            settleFocusAfterFloatOp();
            return;
        }
        var b = t && t.closest ? t.closest('.canvas-float-btn') : null;
        if (!b || b.disabled) { return; }
        var id = b.getAttribute('data-float-op');
        S.dom.palettePop.hidden = true;
        showEdgeStylePop(false);
        if (FLOAT_POPOVERS[id]) {
            openFloatPop(id, b, viaKey);
            settleFocusAfterFloatOp();
            return;
        }
        closeFloatPop(false);
        runFloatOp(id);
        settleFocusAfterFloatOp();
    }

    /**
     * パネルの操作を走らせる（ヘッダーの toolbar・線のメニュー・ダブルクリックと同じ関数）。今の選択でできない操作（古いパネル）は何もしない。
     * どれも 1 回の undo（中身を変えるもの — change）
     */
    function runFloatOp(id) {
        var items = selectedItems(), edges = selectedEdgeList();
        if (floatPanelOpIds(items, edges).indexOf(id) < 0) { return; }
        var one = items[0];
        switch (id) {
            case 'front': case 'forward': case 'backward': case 'back': runZOrder(id); break;   // spec 20261212-1730 D2 / D3
            case 'delete': deleteSelection(); break;
            case 'rename': startEdit(one.id); break;   // フレーム・アイコンの名前（ダブルクリックと同じ編集）
            case 'open': if (one.type === 'link') { openLink(one.link, false); } else if (one.type === 'file') { openFileCard(one); } break;
            case 'open-tab': if (one.type === 'link') { openLink(one.link, true); } else if (one.type === 'file') { openFileCardInNewTab(one); } break;
            case 'open-side': openInSidePanel(one); break;   // spec 20261211-0047-canvas-sidepanel-open D1
            case 'edge-reverse': reverseSelectedEdges(); break;
            case 'edge-label': startEdgeEdit(edges[0].id); break;
            case 'frame-unicon': setSelectedFrameStyle({ icon: null }); break;   // spec 20261211-1911-canvas-frame-style-icon-frame D5
            case 'to-frame': convertIconsToFrames(items.map(function (it) { return it.id; })); break;   // D4
            default:
                // 2026-12-15: 揃える・等間隔（1 回の undo）
                if (ALIGN_FLOAT_OPS[id]) { alignSelection(ALIGN_FLOAT_OPS[id]); }
                else if (DISTRIBUTE_FLOAT_OPS[id]) { distributeSelection(DISTRIBUTE_FLOAT_OPS[id]); }
        }
    }

    /** 選択肢を選んだ: 色（付箋・図形）・線の色・線の形・線の種類・太さ（線のメニュー・ヘッダーの toolbar と同じ関数。1 回の undo） */
    function applyFloatPopValue(op, value) {
        if (floatPanelOpIds(selectedItems(), selectedEdgeList()).indexOf(op) < 0) { return; }
        if (op === 'color') { setColor(value); }
        else if (op === 'edge-color') { setEdgeColor(value || null); }
        else if (op === 'edge-route') { setEdgeRoute(value); }
        else if (op === 'edge-bend') { setEdgeBendMode(value === 'manual'); }   // spec 20261211-1925-canvas-line-bend-points D2
        else if (op === 'edge-style') { setEdgeStroke('style', value); }
        else if (op === 'edge-width') { setEdgeStroke('width', value); }
        else if (op === 'layer') { moveSelectionToLayer(value); }
        else if (op === 'shape') { setShapeKind(value); }                    // spec 20261207-1142-canvas-shapes-uml D6
        // spec 20261211-1911-canvas-frame-style-icon-frame D2: フレームの角・線の種類・色（値は「欄:色」— frameColorChoices）
        else if (op === 'frame-corner') { setSelectedFrameStyle({ corner: value }); }
        else if (op === 'frame-line') { setSelectedFrameStyle({ lineStyle: value }); }
        else if (op === 'frame-color') { chooseFrameColor(value, floatPanelButton('frame-color')); }
        else if (op === 'edge-start-arrow') { setEdgeEndKind('fromEnd', value); }   // D5
        else if (op === 'edge-end-arrow') { setEdgeEndKind('toEnd', value); }
        else if (op === 'more' && (value === 'copy-image' || value === 'save-image')) {
            exportSelectionImage(value === 'save-image' ? 'save' : 'copy');   // spec 20261208-1211-canvas-selection-image D1
        }
    }

    /**
     * 押した後の focus: canvas の中（root・ヘッダー・パネル）にあればそのまま、ほか（body・外の面）なら root へ（続けて Delete・
     * Cmd+Z・矢印が効く）。文字の編集・ポップアップに入ったときはそちらのまま
     */
    function settleFocusAfterFloatOp() {
        if (!S || S.editing || S.connectMenu || S.linkPicker || S.ctxMenu) { return; }
        var ae = document.activeElement;
        if (ae && ae !== document.body && S.dom.root.contains(ae)) { return; }
        S.dom.root.focus({ preventScroll: true });
    }

    /** 選択肢（色・線の種類・太さ・線の色）の中身。押した状態は選んだもの全部から（線のメニューと同じ判定） */
    function floatPopChoices(op) {
        var items = selectedItems(), edges = selectedEdgeList();
        if (op === 'color') {
            var colorable = items.filter(isColorable);
            return R.palette().map(function (p) {
                return { value: p.name, label: p.name, swatch: p.hex, pressed: pressedState(colorable, function (it) { return it.color === p.name; }) };
            });
        }
        // spec 20261211-1911-canvas-frame-style-icon-frame D2: フレームの角（角丸 / 直角）・線の種類（破線 / 実線）・色（まとめて・線・中 — frameColorChoices）
        if (op === 'frame-corner' || op === 'frame-line') {
            return frameShapeChoices(op === 'frame-corner' ? 'corner' : 'lineStyle').map(function (o) {
                return { value: o.value, label: o.label, icon: o.icon, preview: o.preview, pressed: o.pressed };
            });
        }
        if (op === 'frame-color') { return frameColorChoices(); }
        if (op === 'edge-color') {
            return [{ value: '', label: msg('canvasEdgeColorDefault', 'Default color'), swatch: '', pressed: edgeColorState(edges, null) }]
                .concat(R.palette().map(function (p) { return { value: p.name, label: p.name, swatch: p.hex, pressed: edgeColorState(edges, p.name) }; }));
        }
        if (op === 'edge-route') {
            return edgeRouteChoices().map(function (o) { return { value: o.value, label: o.label, icon: o.icon, pressed: edgeRouteState(edges, o.value) }; });
        }
        if (op === 'edge-bend') {
            // spec 20261211-1925-canvas-line-bend-points D2: 自動 / 手動（押した状態は選んだ線の全部から）
            return edgeBendChoices().map(function (o) { return { value: o.value, label: o.label, icon: o.icon, pressed: edgeBendState(edges, o.value === 'manual') }; });
        }
        if (op === 'layer') {
            // 移す先のレイヤー（上ほど手前 — 一覧と同じ並び）。名前は文字のまま（text — textContent）
            return layerChoices(items, edges).map(function (o) { return { value: o.id, label: o.label, text: o.label, pressed: o.pressed }; });
        }
        if (op === 'more') {
            // spec 20261208-1211-canvas-selection-image D1: 選んだものを画像に（押すと実行する操作 — 切り替えではないので押した状態 pressed を持たない）
            return exportImageChoices().map(function (c) { return { value: c.id, label: c.label, text: c.label, icon: c.icon }; });
        }
        if (op === 'shape') {
            // spec 20261207-1142-canvas-shapes-uml D6: 分類の見出し + 形の見本（正典 CanvasModel.SHAPE_GROUPS の並び）
            var shapes = items.filter(function (it) { return it.type === 'shape'; });
            var outS = [];
            M.SHAPE_GROUPS.forEach(function (g) {
                outS.push({ header: shapeGroupLabel(g.id) });
                g.shapes.forEach(function (s) {
                    outS.push({ value: s, label: shapeLabel(s), shapeIcon: s, pressed: pressedState(shapes, function (it) { return it.shape === s; }) });
                });
            });
            return outS;
        }
        if (op === 'edge-start-arrow' || op === 'edge-end-arrow') {
            // D5: 矢じりの形（正典 CanvasModel.EDGE_ENDS の並び — なし・矢印・白抜きの三角・白抜きのひし形・塗りのひし形）
            var hk = op === 'edge-start-arrow' ? 'fromEnd' : 'toEnd';
            return M.EDGE_ENDS.map(function (kind) {
                return { value: kind, label: edgeHeadLabel(kind), headIcon: [kind, hk === 'fromEnd' ? 'from' : 'to'], pressed: edgeEndKindState(edges, hk, kind) };
            });
        }
        var key = op === 'edge-style' ? 'style' : 'width';
        return edgeStrokeChoices().filter(function (o) { return o.key === key; }).map(function (o) {
            return { value: o.value, label: o.label, preview: [o.key, o.value], pressed: edgeStrokeState(edges, o.key, o.value) };
        });
    }

    /** 選択肢を出す（同じボタンをもう一度押したら閉じる）。キーボードで開いたら今の値（無ければ最初）に focus */
    function openFloatPop(op, trigger, viaKey) {
        var was = S.floatPop ? S.floatPop.op : null;
        closeFloatPop(false);
        if (was === op) {
            if (viaKey) { trigger.focus({ preventScroll: true }); }
            return;
        }
        var pop = S.dom.floatPop;
        // spec 20261211-1911-canvas-frame-style-icon-frame D2: フレームの色（3 つの見出し + 10 列 — spec 20261212-1730 D4）・角 / 線の種類（線の種類と同じ並び）
        var frameKind = op === 'frame-color' ? 'canvas-float-pop--frame-colors' : (op === 'frame-corner' || op === 'frame-line' ? 'canvas-float-pop--strokes' : null);
        pop.className = 'canvas-float-pop ' + (frameKind || (op === 'layer' ? 'canvas-float-pop--layers' : op === 'more' ? 'canvas-float-pop--layers canvas-float-pop--more'
            : (op === 'shape' ? 'canvas-float-pop--shapes'
                : (op === 'edge-start-arrow' || op === 'edge-end-arrow' ? 'canvas-float-pop--heads'
                    : (op === 'edge-style' || op === 'edge-width' || op === 'edge-route' || op === 'edge-bend' ? 'canvas-float-pop--strokes' : 'canvas-float-pop--colors')))));
        pop.setAttribute('aria-label', trigger.getAttribute('aria-label') || '');
        pop.setAttribute('data-float-pop', op);
        floatPopChoices(op).forEach(function (c) {
            if (c.header !== undefined) {
                // 分類の見出し（図形の形 — spec 20261207-1142-canvas-shapes-uml D6。押せない — ←→ は見本の間だけを動く）
                var hd = el('div', 'canvas-float-pop-header', { role: 'presentation' });
                hd.textContent = c.header;
                pop.appendChild(hd);
                return;
            }
            // 列をそろえる空き（フレームの「まとめて」には透明が無い — 押せない・←→ で止まらない）
            if (c.spacer) { pop.appendChild(el('span', 'canvas-float-pop-spacer', { 'aria-hidden': 'true' })); return; }
            var swatch = c.swatch !== undefined;
            var attrs = { type: 'button', tabindex: '-1', 'data-float-value': c.value, title: c.label, 'aria-label': c.label };
            // 押した状態は切り替えの選択肢だけ（実行する操作 — 「…」の画像に — は持たない。el は undefined も文字にするので入れない）
            if (c.pressed !== undefined) { attrs['aria-pressed'] = c.pressed; }
            // swatchKind = 色の見本でない丸（透明・ほかの色…・元に戻す — spec 20261211-1911-canvas-frame-style-icon-frame D2。canvas.css の .canvas-swatch--*）
            var b = el('button', 'canvas-float-option' + (swatch ? ' canvas-float-swatch' + (c.swatch || c.swatchKind ? '' : ' canvas-float-swatch--default') : '') +
                (c.swatchKind ? ' canvas-swatch--' + c.swatchKind : '') + (c.text !== undefined ? ' canvas-float-option--text' : ''), attrs);
            if (swatch && c.swatch) { b.style.background = c.swatch; }
            if (c.preview) { b.appendChild(strokePreview(c.preview[0], c.preview[1])); }
            if (c.icon) { b.appendChild(iconEl(c.icon)); }   // 線の形（spec 20261207-1140-canvas-lines D6）
            if (c.shapeIcon) { b.appendChild(R.shapeIconSvg(c.shapeIcon, 18)); }   // 図形の形（spec 20261207-1142-canvas-shapes-uml D6）
            if (c.headIcon) { b.appendChild(R.headIconSvg(c.headIcon[0], c.headIcon[1])); }   // 矢じりの形（D5）
            if (c.text !== undefined) {
                // レイヤーの名前（spec 20261207-1141-canvas-layers D3 — ファイルの中身から来る文字なので textContent）
                var tx = el('span', 'canvas-float-option-text');
                tx.textContent = c.text;
                b.appendChild(tx);
            }
            pop.appendChild(b);
        });
        S.floatPop = { op: op };
        trigger.setAttribute('aria-expanded', 'true');
        pop.hidden = false;
        positionFloatPop();
        if (viaKey) { focusFloatPopCurrent(); }
    }

    /** 選択肢の今の値（押した状態 — 無ければ最初）に focus */
    function focusFloatPopCurrent() {
        var opts = floatPopOptions();
        var cur = opts.filter(function (b) { return b.getAttribute('aria-pressed') === 'true'; })[0] || opts[0];
        if (cur) { cur.focus({ preventScroll: true }); }
    }

    /** 選択肢を閉じる。focusTrigger（キーボード）・選択肢に focus があったなら、開いたボタンへ戻す（ボタンが無ければ root） */
    function closeFloatPop(focusTrigger) {
        var p = S && S.floatPop;
        if (!p) { return; }
        S.floatPop = null;
        var pop = S.dom.floatPop;
        var hadFocus = pop.contains(document.activeElement);
        pop.hidden = true;
        while (pop.firstChild) { pop.removeChild(pop.firstChild); }
        var trig = floatPanelButton(p.op);
        if (trig) { trig.setAttribute('aria-expanded', 'false'); }
        if ((focusTrigger || hadFocus) && trig && !trig.disabled && !S.dom.floatPanel.hidden) {
            trig.focus({ preventScroll: true });
            setFloatRoving(trig);
        } else if (hadFocus) {
            S.dom.root.focus({ preventScroll: true });
        }
    }

    function floatPopOptions() {
        return Array.prototype.slice.call(S.dom.floatPop.querySelectorAll('.canvas-float-option'));
    }

    /**
     * 選択肢をパネルの、選んだものから離れる側（パネルが上なら上・下なら下 — viewport に入らなければ反対の側）に、開いたボタンの
     * 真ん中にそろえて出す（viewport の中に収める）
     */
    function positionFloatPop() {
        var p = S.floatPop;
        var panel = S.dom.floatPanel, pop = S.dom.floatPop;
        var trig = p ? floatPanelButton(p.op) : null;
        if (!trig || panel.hidden) { return; }
        var pr = panel.getBoundingClientRect(), tr = trig.getBoundingClientRect(), vr = viewportRect();
        var pw = pop.offsetWidth, ph = pop.offsetHeight, gap = 6, m = FLOAT_PANEL_MARGIN;
        var aboveTop = pr.top - gap - ph, belowTop = pr.bottom + gap;
        var up = panel.getAttribute('data-side') !== 'below';
        if (up && aboveTop < vr.top + m && belowTop + ph <= vr.bottom - m) { up = false; }
        else if (!up && belowTop + ph > vr.bottom - m && aboveTop >= vr.top + m) { up = true; }
        var left = Math.max(vr.left + m, Math.min(tr.left + tr.width / 2 - pw / 2, vr.right - m - pw));
        pop.style.left = Math.round(left - pr.left - panel.clientLeft) + 'px';
        pop.style.top = Math.round((up ? aboveTop : belowTop) - pr.top - panel.clientTop) + 'px';
        pop.setAttribute('data-side', up ? 'above' : 'below');
    }

    /**
     * パネル（と選択肢）の中のキー。←→（選択肢の中は ↑↓ も）・Home / End で動く、↓ / ↑ で選択肢を開く、Esc で選択肢を閉じる /
     * canvas に戻る、Tab は Tab の順のまま（選択肢の中は閉じてボタンへ）、Enter / Space はボタンの押下（canvas の「文字を書く」・パンに
     * しない）。ほか（Delete・Cmd+Z・Cmd+矢印など）は canvas のショートカットのまま（root の onKeyDown）。IME の変換中は何もしない
     */
    function onFloatPanelKey(e) {
        if (!S || e.isComposing || e.keyCode === 229) { return; }
        var k = e.key;
        var inPop = !!(S.floatPop && S.dom.floatPop.contains(e.target));
        if (k === 'Escape') {
            consumeKey(e);
            if (S.floatPop) { closeFloatPop(true); } else { S.dom.root.focus({ preventScroll: true }); }
            return;
        }
        if (k === 'Tab') {
            if (inPop) { consumeKey(e); closeFloatPop(true); }
            return;
        }
        if (e.metaKey || e.ctrlKey || e.altKey) { return; }
        var step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[k];
        if (step !== undefined) {
            consumeKey(e);
            if (!inPop && (k === 'ArrowDown' || k === 'ArrowUp')) {
                // 選択肢を持つボタンの ↓ / ↑ は選択肢を開く（menu button と同じ）。ほかのボタンでは何もしない（選んだものを動かさない）
                var op = e.target && e.target.getAttribute ? e.target.getAttribute('data-float-op') : null;
                if (op && FLOAT_POPOVERS[op]) {
                    if (S.floatPop && S.floatPop.op === op) { focusFloatPopCurrent(); } else { openFloatPop(op, e.target, true); }
                }
                return;
            }
            moveFloatFocus(inPop, step, null);
            return;
        }
        if (k === 'Home' || k === 'End') { consumeKey(e); moveFloatFocus(inPop, 0, k === 'Home' ? 'first' : 'last'); return; }
        if (k === 'Enter' || k === ' ') { e.stopPropagation(); }
    }

    /** パネル（inPop = 選択肢）の中で focus を step 動かす（端から端へ回る）/ to = 'first' | 'last' */
    function moveFloatFocus(inPop, step, to) {
        var list = inPop ? floatPopOptions() : floatPanelButtons();
        if (!list.length) { return; }
        var i = list.indexOf(document.activeElement);
        var next = to === 'first' ? list[0] : (to === 'last' ? list[list.length - 1] : list[((i < 0 ? 0 : i + step) + list.length) % list.length]);
        next.focus({ preventScroll: true });
        if (!inPop) { setFloatRoving(next); }
    }

    // ── レイヤーの一覧（spec 20261207-1141-canvas-layers D2）──
    //   右に開け閉めする一覧（上ほど手前）。行 = 非表示・ロックの切り替え・名前（押す = 今選んでいるレイヤー・ダブルクリック / F2 = 名前を
    //   変える・ドラッグ = 並べ替え）・消す。変える操作はどれも 1 回の undo（layerOp — 暗黙の既定のレイヤーは先に 1 枚にする）。
    //   押しても focus は動かさない（浮くパネルと同じ — 続けて Delete・Cmd+Z が canvas に効く）。キーボードでは Tab で入り、↑↓ で行を
    //   動き、Alt+↑↓ で並べ替え、Delete で消し、F2 で名前、Esc で canvas に戻る（onLayersPanelKey）。名前は文字のまま（textContent）

    /** 一覧を開く / 閉じる（一覧に focus があって閉じたら、ツールバーの「レイヤー」へ戻す） */
    function setLayersPanelOpen(open) {
        if (!S) { return; }
        open = !!open;
        if (open === !!S.layersOpen) { return; }
        if (!open && S.layerRename) { commitLayerRename(); }
        if (!open) { endLayerDrag(); }
        var hadFocus = S.dom.layersPanel.contains(document.activeElement);
        S.layersOpen = open;
        renderLayersPanel();
        scheduleMinimap();
        updateFloatPanel();
        if (hadFocus && !open) {
            var tb = toolBtn('layers');
            (tb || S.dom.root).focus({ preventScroll: true });
        }
    }

    /**
     * 一覧を今の中身に合わせる（render のたび）。行の形（レイヤー・名前・非表示・ロック・読み取り専用）が変わったときだけ作り直し、
     * 今選んでいるレイヤーだけが変わったときは印だけ変える（ダブルクリックの間に行を作り直さない）。名前を書いている間は作り直さない。
     * 作り直す前に一覧の中にあった focus は、同じレイヤーの同じボタンへ（消したレイヤーなら同じ位置の行へ）
     */
    function renderLayersPanel() {
        var lp = S.dom.layersPanel;
        lp.hidden = !S.layersOpen;
        S.dom.root.classList.toggle('canvas-root--layers-open', !!S.layersOpen);
        setToolPressed('layers', S.layersOpen ? 'true' : 'false');
        var addB = lp.querySelector('[data-layer-action="add"]');
        if (addB) { addB.disabled = !!S.readOnly; }   // 読み取り専用では足せない（表示 / 非表示の切り替えだけ）
        if (!S.layersOpen || S.layerRename) { return; }
        var info = M.layerInfo(S.doc), ai = activeLayerIndex(info);
        var sig = JSON.stringify([S.readOnly, info.list.map(function (l, i) { return [l.id, layerDisplayName(l, i), l.hidden, l.locked]; })]);
        var list = S.dom.layersList;
        if (sig !== S.layersSig) {
            var ae = document.activeElement, keep = null;
            if (ae && list.contains(ae)) {
                var fr = ae.closest('.canvas-layer-row');
                keep = { id: fr ? fr.getAttribute('data-layer-id') : null, pos: fr ? Array.prototype.indexOf.call(list.children, fr) : 0,
                    action: ae.getAttribute('data-layer-action') || 'select' };
            }
            S.layersSig = sig;
            while (list.firstChild) { list.removeChild(list.firstChild); }
            for (var i = info.list.length - 1; i >= 0; i--) { list.appendChild(buildLayerRow(info.list[i], i, info.list.length)); }
            if (keep) { restoreLayerFocus(keep); }
        }
        Array.prototype.forEach.call(list.children, function (row) {
            var on = Number(row.getAttribute('data-layer-index')) === ai;
            row.classList.toggle('canvas-layer-row--active', on);
            var nb = row.querySelector('.canvas-layer-name');
            if (nb) { if (on) { nb.setAttribute('aria-current', 'true'); } else { nb.removeAttribute('aria-current'); } }
        });
    }

    /** 1 枚の行（i = 奥からの位置・n = 枚数）。ボタンの名前は i18n、レイヤーの名前は textContent */
    function buildLayerRow(l, i, n) {
        var ro = S.readOnly;
        var row = el('li', 'canvas-layer-row' + (l.hidden ? ' canvas-layer-row--hidden' : '') + (l.locked ? ' canvas-layer-row--locked' : ''), {
            'data-layer-id': l.id, 'data-layer-index': String(i)
        });
        function rowBtn(action, cls, label, icon, pressed) {
            var b = el('button', 'canvas-layers-btn ' + cls, { type: 'button', 'data-layer-action': action, title: label, 'aria-label': label });
            if (pressed !== undefined) { b.setAttribute('aria-pressed', pressed ? 'true' : 'false'); }
            b.appendChild(iconEl(icon));
            // 読み取り専用でも表示 / 非表示だけは切り替えられる（この画面の中だけ — ファイルは変えない: setViewLayerVisible。D4）
            b.disabled = ro && !(action === 'visible' && !l.implicit);
            return b;
        }
        row.appendChild(rowBtn('visible', 'canvas-layer-visible', msg('canvasLayerHide', 'Hide'), l.hidden ? 'eyeOff' : 'eye', l.hidden));
        row.appendChild(rowBtn('lock', 'canvas-layer-lock', msg('canvasLayerLock', 'Lock'), l.locked ? 'lock' : 'lockOpen', l.locked));
        var name = el('button', 'canvas-layer-name', {
            type: 'button', 'data-layer-action': 'select',
            title: msg('canvasLayerRowHint', 'Click to place new items on this layer, double-click to rename, drag to reorder')
        });
        name.textContent = layerDisplayName(l, i);
        name.disabled = ro;
        row.appendChild(name);
        var del = rowBtn('delete', 'canvas-layer-delete', msg('canvasLayerDelete', 'Delete layer'), 'trash');
        del.disabled = ro || n < 2;   // 1 枚だけのレイヤーは消せない
        row.appendChild(del);
        return row;
    }

    /** 作り直した一覧で focus を戻す（同じレイヤーの同じボタン・無ければ同じ位置の行の名前） */
    function restoreLayerFocus(keep) {
        var rows = S.dom.layersList.children;
        if (!rows.length) { S.dom.root.focus({ preventScroll: true }); return; }
        var row = null;
        for (var i = 0; i < rows.length; i++) { if (rows[i].getAttribute('data-layer-id') === keep.id) { row = rows[i]; break; } }
        if (!row) { row = rows[Math.max(0, Math.min(rows.length - 1, keep.pos))]; }
        var b = row.querySelector('[data-layer-action="' + keep.action + '"]');
        if (!b || b.disabled) { b = row.querySelector('.canvas-layer-name'); }
        if (b) { b.focus({ preventScroll: true }); }
    }

    function layerRowEl(id) {
        var rows = S.dom.layersList.children;
        for (var i = 0; i < rows.length; i++) { if (rows[i].getAttribute('data-layer-id') === id) { return rows[i]; } }
        return null;
    }

    /** id のレイヤー（layerInfo の list の 1 枚 — '' = 暗黙の既定のレイヤー / 一番奥）と位置。無ければ null */
    function infoLayer(info, id) {
        var i = id === '' ? 0 : info.index[id];
        return i === undefined ? null : { layer: info.list[i], index: i };
    }

    /**
     * レイヤーを変える操作（1 回の undo）: fn は正典 CanvasModel の一覧の操作（addLayerOnList・setLayerVisibleOnList・removeLayerOnList… — 暗黙の既定の
     * レイヤーを先に 1 枚にしてから: layerListChange。そのとき今選んでいるレイヤーが暗黙の既定のレイヤーなら、その 1 枚にする。spec
     * 20261215-1541-mcp-canvas-write D1 — MCP の add-layer / update-layer / remove-layer も同じ関数）。読み取り専用では何もしない（null）
     */
    function layerOp(fn) {
        if (S.readOnly) { return null; }
        if (S.editing) { commitEdit(); }
        return change(fn);
    }

    /**
     * 今選んでいるレイヤーにする（新しく置くものの行き先 — D3。ファイルは変えない）。非表示・ロックのレイヤーをわざわざ選んだら、そのまま
     * にする（置くときに表示・ロック解除に戻して知らせる — activeLayerIndex / 正典 adoptNewIntoLayer）。正典 CanvasModel.chooseActiveLayer
     * （MCP の op の layer も同じ関数）
     */
    function setActiveLayer(id) {
        if (!M.chooseActiveLayer(M.layerInfo(S.doc), S, id)) { return; }
        renderLayersPanel();
    }

    /** レイヤーを足す（今選んでいるレイヤーのすぐ手前に「レイヤー n」— 足したレイヤーを選ぶ。正典 CanvasModel.addLayerOnList） */
    function addLayerFromPanel() {
        layerOp(function () { return M.addLayerOnList(S.doc, S, { template: layerNameTemplate() }); });
    }

    /**
     * 表示 / 非表示を切り替える（1 回の undo）。今選んでいるレイヤーを非表示にしたら、新しく置くものの行き先は表示でロックの無い
     * いちばん手前のレイヤーへ移る（activeLayerIndex — 隠したレイヤーを関係の無い置き方で表示に戻さない）。
     * 読み取り専用（新しい版の canvas）では、ファイルを変えずにこの画面の中だけで切り替える（setViewLayerVisible — D4）。
     * 1 歩の中身は正典 CanvasModel.setLayerVisibleOnList（わざわざ選んだ印は、書いている文字を決める前に外す — releaseChosenLayer。今までの順）
     */
    function toggleLayerVisible(id) {
        var x = infoLayer(M.layerInfo(S.doc), id);
        if (!x) { return; }
        if (S.readOnly) { setViewLayerVisible(x.layer, x.layer.hidden); return; }
        M.releaseChosenLayer(S.doc, S, id);
        layerOp(function () { return M.setLayerVisibleOnList(S.doc, S, id, x.layer.hidden, layerNameTemplate()); });
    }

    /**
     * ロックを切り替える（1 回の undo）。今選んでいるレイヤーをロックしたら、行き先は表示でロックの無いいちばん手前へ（toggleLayerVisible と同じ —
     * 正典 CanvasModel.setLayerLockedOnList）
     */
    function toggleLayerLocked(id) {
        var x = infoLayer(M.layerInfo(S.doc), id);
        if (!x) { return; }
        M.releaseChosenLayer(S.doc, S, id);
        layerOp(function () { return M.setLayerLockedOnList(S.doc, S, id, !x.layer.locked, layerNameTemplate()); });
    }

    /**
     * 読み取り専用（新しい版の canvas — 書けない）のレイヤーの表示 / 非表示を、ファイルを変えずにこの画面の中だけで変える（D4: 一覧の目・
     * 検索から開いたもの）。S.viewShown に覚え、読み直しても続ける（applyViewVisibility）
     */
    function setViewLayerVisible(l, visible) {
        if (!S.readOnly || !l || l.implicit) { return; }
        S.viewShown[l.id] = !!visible;
        applyViewVisibility();
        render();
    }

    /**
     * 読み取り専用の中身の layers に、この画面の中だけの表示 / 非表示（S.viewShown）を当てる。中身（呼び手が渡したオブジェクトのことも
     * ある）は書き換えない — layers の配列と 1 枚ずつを写してから変える（書けない canvas なので保存されない）
     */
    function applyViewVisibility() {
        var ls = S.doc && Array.isArray(S.doc.layers) ? S.doc.layers : null;
        if (!S.readOnly || !ls || !Object.keys(S.viewShown).length) { return; }
        if (!S.viewLayersOwned) {
            S.doc = Object.assign({}, S.doc, { layers: ls.map(function (l) { return l && typeof l === 'object' && !Array.isArray(l) ? Object.assign({}, l) : l; }) });
            S.viewLayersOwned = true;
        }
        S.doc.layers.forEach(function (l) {
            if (l && typeof l === 'object' && typeof l.id === 'string' && Object.prototype.hasOwnProperty.call(S.viewShown, l.id)) { l.visible = S.viewShown[l.id]; }
        });
    }

    /**
     * レイヤーを消す（中身は 1 つ奥のレイヤーへ — 正典 removeLayer。1 枚だけなら消さない）。今選んでいたら中身の行き先を選ぶ（正典
     * CanvasModel.removeLayerOnList — MCP の remove-layer も同じ関数）。消したら true（消せないときは何もしない — キーは外へ通す: onLayersPanelKey）
     */
    function deleteLayer(id) {
        var info = M.layerInfo(S.doc);
        if (S.readOnly || info.list.length < 2 || !infoLayer(info, id)) { return false; }
        layerOp(function () { return M.removeLayerOnList(S.doc, S, id, layerNameTemplate()); });
        return true;
    }

    /**
     * 1 つ手前（delta = +1）/ 奥（-1）へ（Alt+↑↓）。focus は動かしたレイヤーの名前のまま（作り直した行 — renderLayersPanel）。
     * 動かしたら true（いちばん上 / 下で動かせないときは何もしない — キーは外へ通す）。正典 CanvasModel.moveLayerOnList
     */
    function moveLayerBy(id, delta) {
        var info = M.layerInfo(S.doc), x = infoLayer(info, id);
        if (S.readOnly || !x) { return false; }
        var to = x.index + delta;
        if (to < 0 || to >= info.list.length) { return false; }
        layerOp(function () { return M.moveLayerOnList(S.doc, S, id, to, layerNameTemplate()); });
        return true;
    }

    /** ドラッグで落とした所（gap = 一覧の行の間の位置 — 0 = いちばん上の行の上、n = いちばん下の行の下）へ並べ替える（正典 CanvasModel.moveLayerOnList） */
    function moveLayerToGap(id, gap) {
        var info = M.layerInfo(S.doc), x = infoLayer(info, id), n = info.list.length;
        if (!x) { return; }
        var cur = n - 1 - x.index;
        var pos = gap > cur ? gap - 1 : gap;
        var to = n - 1 - pos;
        if (to !== x.index) { layerOp(function () { return M.moveLayerOnList(S.doc, S, id, to, layerNameTemplate()); }); }
    }

    // 名前を変える（その場の入力欄 — Enter で決める・Esc でやめる・外へ focus が出たら決める。IME の変換中は何もしない）

    function isLayerNameInput(t) { return !!(t && t.classList && t.classList.contains('canvas-layer-name-input')); }

    /** 名前を書き始める（その場の入力欄）。書き始めたら true（読み取り専用・書いている途中・無いレイヤーなら何もしない） */
    function startLayerRename(id) {
        if (S.readOnly || S.layerRename) { return false; }
        var info = M.layerInfo(S.doc), x = infoLayer(info, id), row = layerRowEl(id);
        if (!x || !row) { return false; }
        if (S.editing) { commitEdit(); }
        var nameBtn = row.querySelector('.canvas-layer-name');
        var input = el('input', 'canvas-layer-name-input', {
            type: 'text', 'aria-label': msg('canvasLayerName', 'Layer name'), spellcheck: 'false', autocomplete: 'off'
        });
        input.value = layerDisplayName(x.layer, x.index);
        if (nameBtn) { nameBtn.hidden = true; }
        row.insertBefore(input, nameBtn ? nameBtn.nextSibling : null);
        S.layerRename = { id: id, input: input, original: input.value };
        input.addEventListener('blur', onLayerRenameBlur);
        input.focus({ preventScroll: true });
        input.select();
        return true;
    }

    function onLayerRenameBlur() { if (S && S.layerRename) { commitLayerRename(); } }

    /** 名前を決める（前後の空白は除く。空・同じ名前なら変えない）。入力欄に focus があったら、そのレイヤーの名前のボタンへ */
    function commitLayerRename() {
        var r = S.layerRename;
        if (!r) { return; }
        endLayerRename(r);
        var name = String(r.input.value || '').trim();
        if (name && name !== r.original) { layerOp(function () { return M.renameLayerOnList(S.doc, S, r.id, name, layerNameTemplate()); }); } else { renderLayersPanel(); }
    }

    function cancelLayerRename() {
        var r = S.layerRename;
        if (!r) { return; }
        endLayerRename(r);
        renderLayersPanel();
    }

    function endLayerRename(r) {
        S.layerRename = null;
        r.input.removeEventListener('blur', onLayerRenameBlur);
        S.layersSig = null;   // 行を作り直す（入力欄を外す — focus は renderLayersPanel が同じ行の名前へ戻す）
    }

    // 押す・ダブルクリック・キー

    function onLayersPanelClick(e) {
        if (!S) { return; }
        if (S.suppressLayerClick) { S.suppressLayerClick = false; return; }
        var b = e.target && e.target.closest ? e.target.closest('[data-layer-action]') : null;
        if (!b || b.disabled || !S.dom.layersPanel.contains(b)) { return; }
        var a = b.getAttribute('data-layer-action');
        var row = b.closest('.canvas-layer-row'), id = row ? row.getAttribute('data-layer-id') : null;
        var viaKey = e.detail === 0;
        // 名前を書いている間に別のボタンを押した（押しても focus が動かないので入力欄の blur は来ない）: 先に名前を決める
        if (S.layerRename) { commitLayerRename(); }
        if (a === 'close') { setLayersPanelOpen(false); if (!viaKey) { settleFocusAfterFloatOp(); } return; }
        if (a === 'add') { addLayerFromPanel(); }
        else if (a === 'select') { setActiveLayer(id); }
        else if (a === 'visible') { toggleLayerVisible(id); }
        else if (a === 'lock') { toggleLayerLocked(id); }
        else if (a === 'delete') { deleteLayer(id); }
        if (!viaKey) { settleFocusAfterFloatOp(); }   // マウス: focus は canvas のまま（外にあれば root へ）
    }

    function onLayersPanelDblClick(e) {
        var nb = e.target && e.target.closest ? e.target.closest('.canvas-layer-name') : null;
        var row = nb ? nb.closest('.canvas-layer-row') : null;
        if (row) { e.preventDefault(); startLayerRename(row.getAttribute('data-layer-id')); }
    }

    /**
     * 一覧の中のキー。名前の入力欄: Enter で決める・Esc でやめる、文字の入力・カーソル移動・文字の undo / コピーは入力欄のもの（canvas にも
     * 外にも流さない）、アプリのショートカット（Cmd+W・Ctrl+Tab・F1 など）は名前を決めてから外へ通す。IME の変換中は入力欄のもの
     * （L-20261202-ime-composition-ends-edit）。ボタンの上: Enter / Space = 押す、↑↓ = 隣の行、Alt+↑↓ = 並べ替え（↑ = 手前）、
     * ←→ = 行の中のボタン、Delete = そのレイヤーを消す、F2 = 名前を変える、Esc = canvas へ。Cmd / Ctrl の付くキーは canvas の
     * undo / redo・外のショートカットのまま（onKeyDown）。ほかのキーは処理しない（外へ通す — L-20261202-key-routing-across-panes）
     */
    function onLayersPanelKey(e) {
        if (!S) { return; }
        var t = e.target, k = e.key, r = S.layerRename;
        if (r && t === r.input) {
            // 修飾キーだけ（Cmd+A の Cmd を押したところ）・IME の変換中は入力欄のもの（決めない・外へ流さない）
            if (e.isComposing || e.keyCode === 229 || k === 'Shift' || k === 'Control' || k === 'Alt' || k === 'Meta') { e.stopPropagation(); return; }
            if (k === 'Enter') { consumeKey(e); commitLayerRename(); return; }
            if (k === 'Escape') { consumeKey(e); cancelLayerRename(); return; }
            var appMod = IS_MAC ? e.metaKey : e.ctrlKey, key = String(k || '').toLowerCase();
            var passToApp = (appMod && !EDIT_OWNED_MOD_KEYS[key]) || (e.ctrlKey && key === 'tab') || /^f\d{1,2}$/.test(key);
            if (!passToApp) { e.stopPropagation(); return; }
            commitLayerRename();   // 閉じる・切り替えるショートカットの前に、書いた名前を残す
            return;
        }
        if (e.isComposing || e.keyCode === 229 || e.metaKey || e.ctrlKey) { return; }
        var row = t && t.closest ? t.closest('.canvas-layer-row') : null;
        var id = row ? row.getAttribute('data-layer-id') : null;
        if (k === 'Escape') { consumeKey(e); S.dom.root.focus({ preventScroll: true }); return; }
        if (k === 'Enter' || k === ' ') { e.stopPropagation(); return; }   // ボタンの押下のまま（canvas の「文字を書く」・パンにしない）
        // 次のキーは、した（名前を書き始めた・消した・並べ替えた・focus が動いた）ときだけ止める。できないとき（読み取り専用・1 枚だけの
        // Delete・いちばん上 / 下の行の ↑↓ / Alt+↑↓・ヘッダーのボタンの ↑↓・ボタンが 1 つの行の ←→）は何もしない — キーは外へ通す
        // （L-20261202-key-routing-across-panes）
        if (k === 'F2' && row && !e.altKey && !e.shiftKey) { if (startLayerRename(id)) { consumeKey(e); } return; }
        if ((k === 'Delete' || k === 'Backspace') && row && !e.altKey && !e.shiftKey) { if (deleteLayer(id)) { consumeKey(e); } return; }
        if ((k === 'ArrowUp' || k === 'ArrowDown') && !e.shiftKey) {
            if (!row) { return; }
            if (e.altKey) { if (moveLayerBy(id, k === 'ArrowUp' ? 1 : -1)) { consumeKey(e); } return; }
            var next = k === 'ArrowUp' ? row.previousElementSibling : row.nextElementSibling;
            var action = t.getAttribute('data-layer-action') || 'select';
            var nb = next ? (next.querySelector('[data-layer-action="' + action + '"]:not(:disabled)') || next.querySelector('.canvas-layer-name')) : null;
            if (focusLayerButton(nb)) { consumeKey(e); }
            return;
        }
        if ((k === 'ArrowLeft' || k === 'ArrowRight') && !e.altKey && !e.shiftKey) {
            var box = row || t.closest('.canvas-layers-header');
            var bs = box ? Array.prototype.filter.call(box.querySelectorAll('button'), function (x) { return !x.disabled && !x.hidden; }) : [];
            var j = bs.indexOf(t);
            var to = bs.length && j >= 0 ? bs[(j + (k === 'ArrowRight' ? 1 : -1) + bs.length) % bs.length] : null;
            if (to && to !== t && focusLayerButton(to)) { consumeKey(e); }
        }
    }

    /** 一覧のボタンへ focus を移す（押せないボタンには移らない）。移ったら true */
    function focusLayerButton(b) {
        if (!b || b.disabled) { return false; }
        b.focus({ preventScroll: true });
        return document.activeElement === b;
    }

    // 並べ替えのドラッグ（行の名前を押して上下へ — 落とす所に線。DRAG_THRESHOLD 動くまではクリック）

    function onLayersPanelPointerDown(e) {
        if (!S || e.button !== 0 || S.readOnly || S.layerRename) { return; }
        var nb = e.target && e.target.closest ? e.target.closest('.canvas-layer-name') : null;
        var row = nb ? nb.closest('.canvas-layer-row') : null;
        if (!row || S.dom.layersList.children.length < 2) { return; }
        S.layerDrag = { id: row.getAttribute('data-layer-id'), sy: e.clientY, moved: false, gap: null };
    }

    function onLayerDragMove(e) {
        var d = S && S.layerDrag;
        if (!d) { return; }
        if (!d.moved) {
            if (Math.abs(e.clientY - d.sy) < DRAG_THRESHOLD) { return; }
            d.moved = true;
            S.dom.layersPanel.classList.add('canvas-layers--dragging');
        }
        var rows = S.dom.layersList.children, pr = S.dom.layersPanel.getBoundingClientRect();
        var gap = rows.length, y = null;
        for (var i = 0; i < rows.length; i++) {
            var rr = rows[i].getBoundingClientRect();
            if (e.clientY < rr.top + rr.height / 2) { gap = i; y = rr.top; break; }
        }
        if (y === null && rows.length) { y = rows[rows.length - 1].getBoundingClientRect().bottom; }
        d.gap = gap;
        var line = S.dom.layersDrop;
        line.style.top = Math.round((y || 0) - pr.top) + 'px';
        line.hidden = false;
    }

    function onLayerDragUp(e) {
        var d = S && S.layerDrag;
        if (!d) { return; }
        endLayerDrag();
        if (!d.moved || e.type !== 'pointerup' || d.gap === null) { return; }
        // 離した後の click を「選ぶ」にしない（click が一覧の外に出たときは次の task で忘れる）
        S.suppressLayerClick = true;
        setTimeout(function () { if (S) { S.suppressLayerClick = false; } }, 0);
        moveLayerToGap(d.id, d.gap);
    }

    function endLayerDrag() {
        if (!S || !S.dom) { return; }
        S.layerDrag = null;
        if (S.dom.layersDrop) { S.dom.layersDrop.hidden = true; }
        if (S.dom.layersPanel) { S.dom.layersPanel.classList.remove('canvas-layers--dragging'); }
    }

    // ── 図形の一覧（spec 20261207-1142-canvas-shapes-uml D2）──
    //   左に開け閉めする一覧（分類ごと — 正典 CanvasModel.SHAPE_GROUPS・検索欄）。見本を押すと画面の真ん中に、ドラッグすると落とした所に置く
    //   （1 回の undo）。つなぐ候補の「図形…」から開いたとき（選ぶ形 — S.shapePick）は、選んだ形を候補の所に置いて元からつなぐ
    //   （createConnected — 1 回の undo）。押しても focus は canvas のまま（検索欄を除く — レイヤーの一覧と同じ）。キーボードでは検索欄で
    //   文字を打って絞り、↓ で見本へ、矢印で動き、Enter で置き、Esc で canvas に戻る（選ぶ形のときはやめる）。IME の変換中は何もしない

    /** 形の名前（i18n）。知らない形はその値のまま */
    function shapeLabel(shape) {
        var t = shapeLabels();
        return Object.prototype.hasOwnProperty.call(t, shape) ? t[shape] : String(shape);
    }

    /** 形 → 名前（i18n の表 — 正典 CanvasModel.SHAPES の全部。キーは msg に文字のまま渡す — canvas の i18n の単体テスト（test/unit/canvas-i18n）が数える。
     *  ファイル名を「i18n」+「.」の形で書かない — webview-i18n-coverage が i18n.<key> の読み出しと数える） */
    function shapeLabels() {
        return {
            rect: msg('canvasAddRect', 'Rectangle'),
            rounded: msg('canvasShapeRounded', 'Rounded rectangle'),
            ellipse: msg('canvasAddEllipse', 'Ellipse'),
            diamond: msg('canvasAddDiamond', 'Diamond'),
            triangle: msg('canvasShapeTriangle', 'Triangle'),
            parallelogram: msg('canvasShapeParallelogram', 'Parallelogram'),
            hexagon: msg('canvasShapeHexagon', 'Hexagon'),
            cylinder: msg('canvasShapeCylinder', 'Cylinder'),
            cloud: msg('canvasShapeCloud', 'Cloud'),
            callout: msg('canvasShapeCallout', 'Callout'),
            'flow-process': msg('canvasShapeFlowProcess', 'Process'),
            'flow-decision': msg('canvasShapeFlowDecision', 'Decision'),
            'flow-terminator': msg('canvasShapeFlowTerminator', 'Terminator'),
            'flow-data': msg('canvasShapeFlowData', 'Data'),
            'flow-document': msg('canvasShapeFlowDocument', 'Document'),
            'flow-database': msg('canvasShapeFlowDatabase', 'Database'),
            'uml-class': msg('canvasShapeUmlClass', 'Class'),
            'uml-interface': msg('canvasShapeUmlInterface', 'Interface'),
            'uml-actor': msg('canvasShapeUmlActor', 'Actor'),
            'uml-usecase': msg('canvasShapeUmlUsecase', 'Use case'),
            'uml-component': msg('canvasShapeUmlComponent', 'Component'),
            'uml-package': msg('canvasShapeUmlPackage', 'Package'),
            'uml-note': msg('canvasShapeUmlNote', 'Note'),
            'uml-lifeline': msg('canvasShapeUmlLifeline', 'Lifeline'),
            'uml-activation': msg('canvasShapeUmlActivation', 'Activation'),
            'uml-start': msg('canvasShapeUmlStart', 'Initial node'),
            'uml-end': msg('canvasShapeUmlEnd', 'Final node'),
            'uml-fork': msg('canvasShapeUmlFork', 'Fork / join bar')
        };
    }

    /** 分類の名前（i18n — 正典 CanvasModel.SHAPE_GROUPS の id） */
    function shapeGroupLabel(id) {
        if (id === 'basic') { return msg('canvasShapeGroupBasic', 'Basic'); }
        if (id === 'flowchart') { return msg('canvasShapeGroupFlowchart', 'Flowchart'); }
        if (id === 'uml') { return msg('canvasShapeGroupUml', 'UML'); }
        return String(id);
    }

    /**
     * 一覧の中身を作る（init で 1 度 — 見出し（図形 / アイコンのタブ — spec 20261207-1143-canvas-icon-libraries D4）・選ぶ形の案内・検索欄・
     * アイコン集を選ぶ欄・分類ごとの見本・アイコンの一覧の入れ物）。名前は textContent
     */
    function buildShapesPanel() {
        var p = S.dom.shapesPanel;
        var header = el('div', 'canvas-shapes-header');
        // D4: 図形 / アイコンのタブ（見出しの所。← → で × との間を動き Enter / Space で切り替える — onShapesPanelKey）
        var tabs = el('div', 'canvas-palette-tabs', { role: 'tablist', 'aria-label': msg('canvasShapes', 'Shapes') });
        [['shapes', msg('canvasShapes', 'Shapes')], ['icons', msg('canvasIcons', 'Icons')]].forEach(function (x) {
            var tb = el('button', 'canvas-palette-tab', { type: 'button', role: 'tab', 'data-palette-tab': x[0], 'aria-selected': 'false', tabindex: '-1' });
            tb.textContent = x[1];
            tabs.appendChild(tb);
        });
        header.appendChild(tabs);
        var closeLabel = msg('canvasShapesClose', 'Close the shape list');
        var cb = el('button', 'canvas-layers-btn canvas-shapes-close', { type: 'button', 'data-shapes-action': 'close', title: closeLabel, 'aria-label': closeLabel });
        cb.appendChild(iconEl('close'));
        header.appendChild(cb);
        var pick = el('div', 'canvas-shapes-pick', { role: 'status' });
        pick.hidden = true;
        var searchLabel = msg('canvasShapesSearch', 'Search shapes');
        var search = el('input', 'canvas-shapes-search', {
            type: 'text', 'aria-label': searchLabel, placeholder: searchLabel, autocomplete: 'off', spellcheck: 'false'
        });
        var list = el('div', 'canvas-shapes-list');
        M.SHAPE_GROUPS.forEach(function (g) {
            var sec = el('section', 'canvas-shapes-group', { 'data-group': g.id, 'aria-label': shapeGroupLabel(g.id) });
            var gt = el('div', 'canvas-shapes-group-title');
            gt.textContent = shapeGroupLabel(g.id);
            var grid = el('div', 'canvas-shapes-grid');
            g.shapes.forEach(function (shape) {
                var label = shapeLabel(shape);
                var tile = el('button', 'canvas-shape-tile', { type: 'button', 'data-shape': shape, title: label, 'aria-label': label, tabindex: '-1' });
                tile.appendChild(R.shapeIconSvg(shape, 28));
                var tl = el('span', 'canvas-shape-tile-label');
                tl.textContent = label;
                tile.appendChild(tl);
                tile.__searchKey = searchKey(label + '\n' + shapeGroupLabel(g.id) + '\n' + shape.replace(/-/g, ' '));
                grid.appendChild(tile);
            });
            sec.appendChild(gt);
            sec.appendChild(grid);
            list.appendChild(sec);
        });
        var empty = el('div', 'canvas-shapes-empty', { role: 'status' });
        empty.textContent = msg('canvasShapesNoMatch', 'No shapes match');
        empty.hidden = true;
        list.appendChild(empty);
        // spec 20261207-1143-canvas-icon-libraries D4: アイコン集を選ぶ欄（集が 2 つから）とアイコンの一覧（中身は renderIconsList）
        var libSelect = el('select', 'canvas-icons-library', { 'aria-label': msg('canvasIconsLibrary', 'Icon library') });
        libSelect.hidden = true;
        var iconsList = el('div', 'canvas-icons-list');
        iconsList.hidden = true;
        p.appendChild(header);
        p.appendChild(pick);
        p.appendChild(search);
        p.appendChild(libSelect);
        p.appendChild(list);
        p.appendChild(iconsList);
        S.dom.shapesSearch = search;
        S.dom.shapesList = list;
        S.dom.shapesPick = pick;
        S.dom.shapesEmpty = empty;
        S.dom.paletteTabs = tabs;
        S.dom.iconsLibrary = libSelect;
        S.dom.iconsList = iconsList;
        search.addEventListener('input', filterPalette);
        libSelect.addEventListener('change', function () { if (S) { S.iconLibrary = libSelect.value; renderIconsList(); } });
        syncPaletteTabs();
        setPaletteHeaderStop(cb);
        filterShapesPanel();   // Tab の止まる見本（roving tabindex — 最初の見本）を決める
    }

    /** 見本の Tab の止まる所を t にする（ほかは tabindex -1 — Tab は検索欄 → 見本 1 つ → 一覧の外。見本の間は矢印キー） */
    function setShapeRoving(t) {
        shapeTiles(false).forEach(function (b) { b.setAttribute('tabindex', b === t ? '0' : '-1'); });
        S.shapeRoving = t ? paletteTileKey(t) : null;
    }

    /**
     * 見本の印（図形 = 形の値・アイコン = 'icon:' + 集の key + 改行 + path — spec 20261207-1143-canvas-icon-libraries。一覧の番号は使わない:
     * 一覧を頼み直して並びが変わっても同じアイコンを指す）
     */
    function paletteTileKey(b) {
        var shape = b.getAttribute('data-shape');
        return shape !== null ? shape : 'icon:' + b.getAttribute('data-icon-key');
    }

    /** 今のタブの見本（並び順。hidden = 検索で外れたもの。アイコンは描いた見本 — renderIconsList） */
    function shapeTiles(visibleOnly) {
        var icons = S.paletteTab === 'icons';
        var all = Array.prototype.slice.call((icons ? S.dom.iconsList : S.dom.shapesList).querySelectorAll(icons ? '.canvas-icon-tile' : '.canvas-shape-tile'));
        return visibleOnly ? all.filter(function (b) { return !b.hidden; }) : all;
    }

    /**
     * 見本の ↑↓（dir = 1 が下）: 画面で次の行（上端が次に近い行 — 分類ごとの 3 列の並びの境目・検索で絞った後も見えている並びのまま）の
     * うち、横の真ん中がいちばん近い見本。無ければ null（↑ なら呼ぶ側が検索欄へ）
     */
    function tileInNextRow(tiles, tile, dir) {
        var r0 = tile.getBoundingClientRect(), cx = r0.left + r0.width / 2;
        var rects = tiles.map(function (b) { return b.getBoundingClientRect(); });
        var rowTop = null;
        rects.forEach(function (r) {
            if (!(dir > 0 ? r.top > r0.top + 1 : r.top < r0.top - 1)) { return; }
            if (rowTop === null || (dir > 0 ? r.top < rowTop : r.top > rowTop)) { rowTop = r.top; }
        });
        if (rowTop === null) { return null; }
        var best = null, bestD = Infinity;
        rects.forEach(function (r, j) {
            if (Math.abs(r.top - rowTop) > 1) { return; }
            var dd = Math.abs(r.left + r.width / 2 - cx);
            if (dd < bestD) { best = tiles[j]; bestD = dd; }
        });
        return best;
    }

    /**
     * 一覧の中の Tab の止まる所（並び順: 見出し（× — ← → で図形 / アイコンのタブへ動いたらそのタブ）→ 検索欄 → アイコン集を選ぶ欄（出ていれば）→
     * 見本 1 つ — roving tabindex）。選ぶ形の間の Tab はこの中を回る
     */
    function shapesPanelFocusables() {
        var head = paletteHeaderStop();
        var tile = shapeTiles(true).filter(function (b) { return b.getAttribute('tabindex') === '0'; })[0] || null;
        var lib = S.dom.iconsLibrary && !S.dom.iconsLibrary.hidden ? S.dom.iconsLibrary : null;
        return [head, S.dom.shapesSearch, lib, tile].filter(function (n) { return !!n && !n.disabled; });
    }

    /** 見出しの Tab の止まる所（図形 / アイコンのタブ・× のうち tabindex 0 のもの — setPaletteHeaderStop。無ければ ×） */
    function paletteHeaderStop() {
        var close = S.dom.shapesPanel.querySelector('[data-shapes-action="close"]');
        return headerButtons().filter(function (b) { return b.getAttribute('tabindex') === '0'; })[0] || close;
    }

    /** 見出しのボタン（並び順: 図形のタブ・アイコンのタブ・× — ← → で動く） */
    function headerButtons() {
        return Array.prototype.slice.call(S.dom.shapesPanel.querySelectorAll('.canvas-palette-tab, [data-shapes-action="close"]'));
    }

    /** 見出しの Tab の止まる所を b にする（ほかは tabindex -1） */
    function setPaletteHeaderStop(b) {
        headerButtons().forEach(function (x) { x.setAttribute('tabindex', x === b ? '0' : '-1'); });
    }

    // ── アイコン（spec 20261207-1143-canvas-icon-libraries D2〜D6）──
    //   図形の一覧の「アイコン」のタブ。一覧は host（requestCanvasIcons → canvasIcons — 置き場 ~/.fractal/icon-libraries.json の集を host が拾って
    //   覚えたもの）。webview は文字の一致だけで絞り（数千件でも 100ms 以内 — 描くのは ICON_PANEL_MAX_TILES まで。残りは検索・集で絞る）、
    //   集・分類ごとに見本を並べる。見本を押す・ドラッグする・つなぐ候補の「図形…」から選ぶと、host が note の images/ へ写した画像を
    //   label（名前）・icon（どの集のどのファイルから来たか）つきの画像の item として置く（placeCanvasIcon → canvasIconPlaced — 1 回の undo）。
    //   見本の画像は <img>（SVG の中の script は動かない — D5）

    /** 検索欄の文字が変わった: 今のタブの一覧を絞る */
    function filterPalette() {
        if (!S) { return; }
        if (S.paletteTab === 'icons') { renderIconsList(); } else { filterShapesPanel(); }
    }

    /** タブを切り替える（アイコンのタブを出すたびに host に一覧を頼む — host が覚えているので、設定・フォルダを変えたら次に出したときに入る） */
    function setPaletteTab(tab) {
        if (!S || (tab !== 'shapes' && tab !== 'icons')) { return; }
        S.paletteTab = tab;
        syncPaletteTabs();
        if (tab === 'icons') { requestIcons(); renderIconsList(); } else { filterShapesPanel(); }
    }

    /** タブの押した状態・一覧の出し分け・検索欄の名前 */
    function syncPaletteTabs() {
        var icons = S.paletteTab === 'icons';
        Array.prototype.forEach.call(S.dom.paletteTabs.querySelectorAll('.canvas-palette-tab'), function (b) {
            b.setAttribute('aria-selected', b.getAttribute('data-palette-tab') === S.paletteTab ? 'true' : 'false');
        });
        S.dom.shapesList.hidden = icons;
        S.dom.iconsList.hidden = !icons;
        S.dom.iconsLibrary.hidden = !icons || S.dom.iconsLibrary.options.length < 3;   // 「すべて」+ 集が 2 つから
        var label = icons ? msg('canvasIconsSearch', 'Search icons') : msg('canvasShapesSearch', 'Search shapes');
        S.dom.shapesSearch.setAttribute('aria-label', label);
        S.dom.shapesSearch.setAttribute('placeholder', label);
    }

    /** host にアイコンの一覧を頼む（返事は canvasIcons — onCanvasIcons。前の一覧は返事が来るまでそのまま出す） */
    function requestIcons() {
        if (!S.host || typeof S.host.requestCanvasIcons !== 'function') {
            if (!S.icons) { S.icons = { libraries: [], icons: [], byKey: Object.create(null), omitted: 0 }; }
            return;
        }
        var reqId = 'ic' + (++S.reqSeq);
        S.iconsRequestId = reqId;
        S.host.requestCanvasIcons(reqId);
    }

    function strOf(v) { return typeof v === 'string' ? v : ''; }

    /** 設定のアイコン集が変わった（host の canvasIconsChanged）: アイコンの一覧を出していれば頼み直す（出していなければ次に出したときに頼む） */
    function onIconsChanged() {
        if (S.shapesOpen && S.paletteTab === 'icons') { requestIcons(); }
    }

    /**
     * host のアイコンの一覧（canvasIcons）。今の頼みへの返事だけを受ける。見本の印（集の key + 改行 + path — byKey）と検索に使う形（名前・分類・
     * 集の名前・頭文字と略称 — 正典 CanvasModel.iconSearchText: MCP の fractal_diagram の icons・node.icon と同じ探し方）を作っておく。出せなかった
     * 見本の覚えは捨てる（一時的に読めなかっただけかもしれない — 次に描いたときに頼み直す）
     */
    function onCanvasIcons(m) {
        if (!m || m.requestId !== S.iconsRequestId) { return; }
        S.iconsRequestId = null;
        var libs = (Array.isArray(m.libraries) ? m.libraries : []).map(function (l) {
            l = l && typeof l === 'object' ? l : {};
            return {
                key: strOf(l.key), name: strOf(l.name) || strOf(l.configured), configured: strOf(l.configured),
                status: strOf(l.status), count: Number(l.count) || 0, truncated: l.truncated === true, capped: l.capped === true
            };
        });
        var icons = [], byKey = Object.create(null);
        (Array.isArray(m.icons) ? m.icons.slice(0, ICONS_MAX) : []).forEach(function (ic) {
            if (!ic || typeof ic !== 'object' || typeof ic.path !== 'string' || !ic.path || !libs[ic.lib]) { return; }
            var key = libs[ic.lib].key + '\n' + ic.path;
            if (byKey[key]) { return; }
            var name = strOf(ic.name) || ic.path, category = strOf(ic.category);
            var entry = {
                lib: ic.lib, path: ic.path, name: name, category: category, ext: ic.ext === 'png' ? 'png' : 'svg',
                key: key,   // 見本の印（見本の画像の覚え・ドラッグ・Tab の止まる所 — 一覧の番号は使わない）
                hay: M.iconSearchText(name, category, libs[ic.lib].name)
            };
            byKey[key] = entry;
            icons.push(entry);
        });
        S.icons = { libraries: libs, icons: icons, byKey: byKey, omitted: Math.max(0, Math.floor(Number(m.omittedLibraries) || 0)) };
        forgetFailedIconThumbs();
        if (S.iconLibrary && !libs.some(function (l) { return l.key === S.iconLibrary && l.status === 'ok' && l.count > 0; })) { S.iconLibrary = ''; }
        buildIconLibrarySelect();
        syncPaletteTabs();
        if (S.paletteTab === 'icons') { renderIconsList(); }
    }

    // 見本の画像の覚え（S.iconThumbs — 印 → data URL。'' = 出せない。Map の並び = 古く使った順 — ICON_THUMB_CACHE_MAX_* を超えたら古いものから捨てる）

    function iconThumbGet(key) {
        if (!S.iconThumbs.has(key)) { return undefined; }
        var v = S.iconThumbs.get(key);
        S.iconThumbs.delete(key);
        S.iconThumbs.set(key, v);
        return v;
    }

    function iconThumbPut(key, url) {
        if (S.iconThumbs.has(key)) { S.iconThumbChars -= S.iconThumbs.get(key).length; S.iconThumbs.delete(key); }
        S.iconThumbs.set(key, url);
        S.iconThumbChars += url.length;
        while (S.iconThumbs.size > 1 && (S.iconThumbChars > ICON_THUMB_CACHE_MAX_CHARS || S.iconThumbs.size > ICON_THUMB_CACHE_MAX_ITEMS)) {
            var oldest = S.iconThumbs.keys().next().value;
            S.iconThumbChars -= S.iconThumbs.get(oldest).length;
            S.iconThumbs.delete(oldest);
        }
    }

    /** 出せなかった見本の覚え（''）を捨てる（一覧を頼み直したとき — 読めるようになっていれば次に描いたときに入る） */
    function forgetFailedIconThumbs() {
        var failed = [];
        S.iconThumbs.forEach(function (v, k) { if (!v) { failed.push(k); } });
        failed.forEach(function (k) { S.iconThumbs.delete(k); });
    }

    /** アイコン集を選ぶ欄の中身（「すべて」+ アイコンのある集）。今選んでいる集を選んだまま */
    function buildIconLibrarySelect() {
        var sel = S.dom.iconsLibrary;
        while (sel.firstChild) { sel.removeChild(sel.firstChild); }
        var all = el('option', null, { value: '' });
        all.textContent = msg('canvasIconsAllLibraries', 'All icon libraries');
        sel.appendChild(all);
        (S.icons ? S.icons.libraries : []).forEach(function (l) {
            if (l.status !== 'ok' || !l.count) { return; }
            var o = el('option', null, { value: l.key });
            o.textContent = l.name + ' (' + l.count + ')';
            sel.appendChild(o);
        });
        sel.value = S.iconLibrary || '';
    }

    /** 一覧の中の知らせの行（読み込み中・集が使えない・空・一部だけ・設定の案内）。text は textContent */
    function iconsNote(text, kind, title) {
        var n = el('div', 'canvas-icons-note' + (kind ? ' canvas-icons-note--' + kind : ''), { role: 'status' });
        n.textContent = text;
        if (title) { n.setAttribute('title', title); }
        return n;
    }

    /**
     * 集の知らせ { text, kind }（無ければ null）: 使えない集は理由ごと（絶対パスでない・無い・フォルダでない・読めない — kind 'missing'）、
     * 合計の上限（host の ICON_MAX_TOTAL — 前の集で使い切った）で一部だけ / 1 つも出していない集（capped）、空の集、その集の上限で一部だけ
     * 読んだ集（truncated）の順に 1 つ
     */
    function iconLibraryNotice(l) {
        if (l.status !== 'ok') {
            var why = l.status === 'invalid' ? msg('canvasIconsLibraryInvalid', 'Write an absolute path, or a path starting with ~/')
                : l.status === 'not-folder' ? msg('canvasIconsLibraryNotFolder', 'Not a folder')
                    : l.status === 'unreadable' ? msg('canvasIconsLibraryUnreadable', 'Cannot read the folder (no permission, or the drive is not responding)')
                        : msg('canvasIconsLibraryMissing', 'Folder not found');
            return { text: why, kind: 'missing' };
        }
        if (l.capped) {
            return {
                text: l.count ? msg('canvasIconsLibraryCapped', 'Too many icons in all — only some of this library are shown (remove other libraries to see all)')
                    : msg('canvasIconsLibraryCappedNone', 'Too many icons in all — this library is not shown (remove other libraries to see it)'),
                kind: 'capped'
            };
        }
        if (!l.count) { return { text: msg('canvasIconsLibraryEmpty', 'No SVG or PNG icons in this folder'), kind: 'empty' }; }
        if (l.truncated) { return { text: msg('canvasIconsLibraryTruncated', 'Too many files — only part of this folder was read'), kind: 'truncated' }; }
        return null;
    }

    /**
     * アイコンの一覧を描き直す（検索欄の文字・選んだ集で絞る — 語を空白で区切り、全部が名前・分類・集の名前・頭文字と略称に含まれるもの）。上に
     * 集の知らせ（iconLibraryNotice — ほかの集は使える。集が多すぎて読まなかった集の数も）、見本は集・分類ごと。ICON_PANEL_MAX_TILES を
     * 超えた分は「ほかに N 件」。spec 20261216-0347-icon-library-manager D6: 集が無ければ案内と「アイコン集を足す…」、あれば一覧の上に「管理…」
     * （どちらもアイコン集の画面を開く — host の openCanvasIconManager）
     */
    function renderIconsList() {
        var box = S.dom.iconsList;
        while (box.firstChild) { box.removeChild(box.firstChild); }
        var data = S.icons;
        if (!data) {
            box.appendChild(iconsNote(msg('canvasLinkPickerLoading', 'Loading…'), 'loading'));
            setShapeRoving(null);
            return;
        }
        var libs = data.libraries;
        var canManage = !!(S.host && typeof S.host.openCanvasIconManager === 'function');
        if (libs.length && canManage) {
            var bar = el('div', 'canvas-icons-actions');
            var mb = el('button', 'canvas-icons-manage', { type: 'button', 'data-icons-action': 'manage' });
            mb.textContent = msg('canvasIconsManage', 'Manage…');
            bar.appendChild(mb);
            box.appendChild(bar);
        }
        libs.forEach(function (l) {
            var note = iconLibraryNotice(l);
            if (!note) { return; }
            box.appendChild(iconsNote(l.name + ' — ' + note.text, note.kind, l.configured || l.key));
        });
        if (data.omitted > 0) {
            box.appendChild(iconsNote(msg('canvasIconsLibrariesOmitted', 'Too many icon libraries — only the first {max} were read ({count} not read).')
                .replace('{max}', String(libs.length)).replace('{count}', String(data.omitted)), 'omitted'));
        }
        if (!libs.length) {
            box.appendChild(iconsNote(msg('canvasIconsNone', 'No icon libraries yet. Add a folder of SVG / PNG icons, or download the AWS, Azure or Google Cloud icons.'), 'none'));
            if (canManage) {
                var ab = el('button', 'canvas-icons-add', { type: 'button', 'data-icons-action': 'manage' });
                ab.textContent = msg('canvasIconsAddLibrary', 'Add Icon Library…');
                box.appendChild(ab);
            }
        }
        var terms = M.iconSearchTerms(S.dom.shapesSearch.value);
        var shown = [];
        for (var i = 0; i < data.icons.length; i++) {
            var ic = data.icons[i];
            if (S.iconLibrary && libs[ic.lib].key !== S.iconLibrary) { continue; }
            if (M.iconMatches(ic.hay, terms)) { shown.push(i); }
        }
        var n = Math.min(shown.length, ICON_PANEL_MAX_TILES);
        var several = !S.iconLibrary && libs.filter(function (l) { return l.status === 'ok' && l.count > 0; }).length > 1;
        var frag = document.createDocumentFragment();
        var groupKey = null, grid = null;
        for (var k = 0; k < n; k++) {
            var idx = shown[k], icon = data.icons[idx], lib = libs[icon.lib];
            var gk = icon.lib + '\n' + icon.category;
            if (gk !== groupKey) {
                groupKey = gk;
                var titleText = [several || !icon.category ? lib.name : '', icon.category].filter(function (x) { return !!x; }).join(' · ');
                var sec = el('section', 'canvas-shapes-group canvas-icons-group', { 'aria-label': titleText });
                var gt = el('div', 'canvas-shapes-group-title');
                gt.textContent = titleText;
                grid = el('div', 'canvas-shapes-grid');
                sec.appendChild(gt);
                sec.appendChild(grid);
                frag.appendChild(sec);
            }
            grid.appendChild(iconTile(icon));
        }
        box.appendChild(frag);
        if (data.icons.length && !shown.length) {
            box.appendChild(iconsNote(msg('canvasIconsNoMatch', 'No icons match'), 'nomatch'));
        } else if (shown.length > n) {
            box.appendChild(iconsNote(msg('canvasLinkPickerMore', '{count} more — type to narrow the list.').replace('{count}', String(shown.length - n)), 'more'));
        }
        var vis = shapeTiles(true);
        setShapeRoving(vis.filter(function (b) { return paletteTileKey(b) === S.shapeRoving; })[0] || vis[0] || null);
        requestIconThumbs(shown.slice(0, n).map(function (i) { return data.icons[i].key; }));
    }

    /**
     * 見本（印 keys）のうち、まだ見本の画像の無いもの（覚えていない・頼んでいない）を host に頼む（requestCanvasIconThumbs → canvasIconThumbs —
     * onIconThumbs。host が集の一覧にあるファイルを読んで data URL で返す — 集のフォルダを webview に読ませない）
     */
    function requestIconThumbs(keys) {
        if (!S.host || typeof S.host.requestCanvasIconThumbs !== 'function' || !S.icons) { return; }
        var items = [], asked = [];
        keys.forEach(function (key) {
            var icon = S.icons.byKey[key], lib = icon ? S.icons.libraries[icon.lib] : null;
            if (!icon || !lib || S.iconThumbs.has(key) || S.iconThumbsPending[key]) { return; }
            S.iconThumbsPending[key] = true;
            items.push({ library: lib.key, path: icon.path });
            asked.push(key);
        });
        if (!items.length) { return; }
        var reqId = 'it' + (++S.reqSeq);
        S.iconThumbRequests[reqId] = asked;
        S.host.requestCanvasIconThumbs(reqId, items);
    }

    /**
     * host の見本の画像（canvasIconThumbs）: 覚えて、描いている見本に入れる。data URL の SVG / PNG だけ（ほかは名前だけの見本のまま —
     * 出せないと覚える）。deferred（返事の大きさの上限のために今回は読まなかった）は覚えず、この返事で読めたものがあれば（進んだ）描いている
     * 見本の分をすぐ頼み直す（読むたびに 1 つ以上進むので必ず終わる）
     */
    function onIconThumbs(m) {
        var list = m && Array.isArray(m.thumbs) ? m.thumbs : [];
        // この頼みで頼んだものは、返事に無くても（host が読めなかった）頼み直せるようにする（次に描いたとき）
        (S.iconThumbRequests[m && m.requestId] || []).forEach(function (k) { delete S.iconThumbsPending[k]; });
        if (m) { delete S.iconThumbRequests[m.requestId]; }
        var got = Object.create(null), later = [], answered = 0;
        list.forEach(function (t) {
            if (!t || typeof t.library !== 'string' || typeof t.path !== 'string') { return; }
            var key = t.library + '\n' + t.path, url = strOf(t.url);
            delete S.iconThumbsPending[key];
            if (t.deferred === true && !url) { later.push(key); return; }
            answered++;
            url = /^data:image\/(svg\+xml|png);base64,/.test(url) ? url : '';
            iconThumbPut(key, url);
            if (url) { got[key] = url; }
        });
        if (!S.icons) { return; }
        var drawn = Object.create(null);
        Array.prototype.forEach.call(S.dom.iconsList.querySelectorAll('.canvas-icon-tile'), function (b) {
            var key = b.getAttribute('data-icon-key'), img = b.querySelector('img'), url = got[key];
            drawn[key] = true;
            if (img && url && img.getAttribute('src') !== url) { img.src = url; }
        });
        if (answered && later.length && S.shapesOpen && S.paletteTab === 'icons') {
            requestIconThumbs(later.filter(function (k) { return drawn[k]; }));
        }
    }

    /** アイコンの見本。名前は textContent・属性だけ（印は data-icon-key）。画像は <img>（見本の画像を覚えていれば — 無ければ host に頼む: requestIconThumbs） */
    function iconTile(icon) {
        var label = icon.name || icon.path;
        var tile = el('button', 'canvas-icon-tile', {
            type: 'button', 'data-icon-key': icon.key, title: icon.category ? label + '\n' + icon.category : label, 'aria-label': label, tabindex: '-1'
        });
        var img = el('img', 'canvas-icon-thumb', { alt: '', draggable: 'false', decoding: 'async' });
        var thumb = iconThumbGet(icon.key);
        if (thumb) { img.src = thumb; }
        tile.appendChild(img);
        var tl = el('span', 'canvas-shape-tile-label');
        tl.textContent = label;
        tile.appendChild(tl);
        return tile;
    }

    /** 描いている見本の要素（印 key）。無ければ null */
    function iconTileEl(key) {
        var tiles = S.dom.iconsList.querySelectorAll('.canvas-icon-tile');
        for (var i = 0; i < tiles.length; i++) { if (tiles[i].getAttribute('data-icon-key') === key) { return tiles[i]; } }
        return null;
    }

    /**
     * 置くアイコンの大きさ: 長い辺を 64 に（縦横比は一覧の見本の画像の元の大きさ — 読めていなければ正方形）。決め方は正典 CanvasModel.iconItemSize
     *（MCP の fractal_diagram の place-icon と同じ — spec 20261215-2337-canvas-diagram D10）
     */
    function iconItemSize(key) {
        var tile = iconTileEl(key), img = tile ? tile.querySelector('img') : null;
        return M.iconItemSize(img ? img.naturalWidth : 0, img ? img.naturalHeight : 0);
    }

    /**
     * アイコンを選んだ（D2 — key = 見本の印: 集の key + 改行 + path）: 今の一覧から引き直し（一覧を頼み直して並びが変わっても同じアイコン。
     * 無くなっていれば置かずに知らせる — 別のアイコンを置かない）、host に写させて（placeCanvasIcon — 返事の canvasIconPlaced で置く:
     * onIconPlaced）、world（落とした所）か画面の真ん中（図形と同じく少しずらす）に置く。選ぶ形（つなぐ候補の「図形…」— S.shapePick）なら
     * 候補の所に置いて元からつなぐ（落とした所ならそこに置いてつなぐ。右クリックの横のメニューからは右クリックした所に置くだけ）。選ぶ形の
     * ために開いた一覧は閉じる
     */
    function chooseIcon(key, world) {
        if (!S || S.readOnly || !S.icons || !S.host || typeof S.host.placeCanvasIcon !== 'function') { return null; }
        var icon = S.icons.byKey[String(key)] || null;
        var lib = icon ? S.icons.libraries[icon.lib] : null;
        if (!icon || !lib) { showNotice(msg('canvasIconPlaceFailed', 'Could not place the icon.')); return null; }
        var size = iconItemSize(icon.key);
        var req = { world: world || null, connect: null, w: size.w, h: size.h };
        var p = S.shapePick;
        if (p) {
            endShapePick();
            var t = p.target;
            if (t.mode === 'point') { req.world = world || t.world; }
            else { req.connect = world ? { mode: 'drop', from: t.from, world: { x: world.x, y: world.y }, dir: null } : t; }
            if (p.opened) { setShapesPanelOpen(false); }
        } else {
            setLineMode(false);
            if (!req.world) {
                var n = S.doc.items.length % 5, c = viewCenterWorld();
                req.world = { x: c.x + n * 16, y: c.y + n * 16 };
            }
        }
        var reqId = 'icon' + (++S.reqSeq);
        S.iconRequests[reqId] = req;
        S.host.placeCanvasIcon(reqId, lib.key, icon.path);
        return reqId;
    }

    /** 見本を選んだ（押した・ドラッグで落とした・Enter）: 図形なら置く、アイコンなら host に写させて置く */
    function choosePaletteTile(tile, world) {
        if (tile.classList.contains('canvas-icon-tile')) { return chooseIcon(tile.getAttribute('data-icon-key'), world); }
        return chooseShape(tile.getAttribute('data-shape'), world);
    }

    /**
     * host がアイコンを写した（canvasIconPlaced）: その頼みの所に label・icon つきの画像を置く（1 回の undo）／元からつないで置く。
     * 写せなかったら置かずに知らせる。頼みの後に読み取り専用になった・canvas を閉じた（頼みが無い）なら何もしない
     */
    function onIconPlaced(m) {
        var req = m && S.iconRequests[m.requestId];
        if (!req) { return; }
        delete S.iconRequests[m.requestId];
        if (!m.src || m.error) {
            showNotice(m.error === 'too-large' ? msg('canvasIconTooLarge', 'The icon is too large (max 2 MB).') : msg('canvasIconPlaceFailed', 'Could not place the icon.'));
            return;
        }
        if (S.readOnly) { return; }
        var props = { src: String(m.src), w: req.w, h: req.h };
        if (typeof m.label === 'string') { props.label = m.label; }
        if (m.icon && typeof m.icon === 'object' && !Array.isArray(m.icon)) {
            props.icon = { library: strOf(m.icon.library), path: strOf(m.icon.path) };
        }
        if (req.connect) { createConnected(req.connect, 'image', props); return; }
        placeNewItem('image', props, req.world);
    }

    /** target がツールバーの「図形」（一覧の開け閉め）の中か */
    function isShapesToolButton(target) {
        var b = toolBtn('shapes');
        return !!b && !!target && b.contains(target);
    }

    /** 検索欄の文字で見本を絞る（語を空白で区切り、全部が名前・分類・英語の名前に含まれるもの）。空の分類は隠す */
    function filterShapesPanel() {
        var terms = searchKey(S.dom.shapesSearch.value).split(/\s+/).filter(function (x) { return !!x; });
        var shown = 0;
        Array.prototype.forEach.call(S.dom.shapesList.querySelectorAll('.canvas-shapes-group'), function (sec) {
            var n = 0;
            Array.prototype.forEach.call(sec.querySelectorAll('.canvas-shape-tile'), function (b) {
                var ok = terms.every(function (t) { return b.__searchKey.indexOf(t) >= 0; });
                b.hidden = !ok;
                if (ok) { n++; }
            });
            sec.hidden = !n;
            shown += n;
        });
        S.dom.shapesEmpty.hidden = shown > 0;
        // Tab の止まる見本: 前の見本が見えていればそのまま、無ければ最初の見えている見本（アイコンのタブを出しているときは見本の印を触らない）
        if (S.paletteTab === 'icons') { return; }
        var vis = shapeTiles(true);
        setShapeRoving(vis.filter(function (b) { return paletteTileKey(b) === S.shapeRoving; })[0] || vis[0] || null);
    }

    /** 検索欄を空にして全部の形（アイコンのタブなら全部のアイコン）を出す */
    function clearShapesSearch() {
        if (!S.dom.shapesSearch || !S.dom.shapesSearch.value) { return; }
        S.dom.shapesSearch.value = '';
        filterShapesPanel();
        if (S.paletteTab === 'icons') { renderIconsList(); }
    }

    /** 一覧の開け閉め・選ぶ形の案内・押せるか（render のたび — 作り直さない） */
    function renderShapesPanel() {
        var p = S.dom.shapesPanel;
        if (!p) { return; }
        var open = !!S.shapesOpen && !S.readOnly;
        // 開け閉めで viewport の幅が変わる（一覧の幅だけ）— ミニマップの「見えている範囲」の枠・クリックの変換も描き直す（レイヤーの一覧と同じ）
        if (p.hidden !== !open) { p.hidden = !open; scheduleMinimap(); }
        setToolPressed('shapes', open ? 'true' : 'false');
        var picking = !!S.shapePick;
        p.classList.toggle('canvas-shapes--picking', picking);
        S.dom.shapesPick.hidden = !picking;
        // 右クリックの横のメニューの「図形…」（spec 20261208-1213-canvas-empty-context-insert D2 — mode 'point'）は置くだけ（つながない）
        var placeOnly = picking && S.shapePick.target && S.shapePick.target.mode === 'point';
        S.dom.shapesPick.textContent = !picking ? ''
            : (placeOnly ? msg('canvasShapesPickPlaceHint', 'Choose a shape to place (Esc to cancel)')
                : msg('canvasShapesPickHint', 'Choose a shape to place and connect (Esc to cancel)'));
    }

    /** 一覧を開く / 閉じる。閉じるときは選ぶ形をやめ、一覧に focus があればツールバーの「図形」へ（読み取り専用では開かない） */
    function setShapesPanelOpen(open) {
        if (!S) { return; }
        open = !!open && !S.readOnly;
        if (!open && S.shapePick) { endShapePick(); }   // 閉じたら選ぶ形もやめる（何も置かない）
        if (open === !!S.shapesOpen) { renderShapesPanel(); return; }
        var hadFocus = S.dom.shapesPanel.contains(document.activeElement);
        S.shapesOpen = open;
        if (!open) { endPaletteDrag(); } else { clearShapesSearch(); }   // 開くたびに全部の形から（前の検索の文字で形を隠さない）
        if (open && S.paletteTab === 'icons') { requestIcons(); }        // アイコンのタブで開いた: 一覧を頼み直す（設定・フォルダの変更を入れる）
        renderShapesPanel();
        updateFloatPanel();
        if (hadFocus && !open) { (toolBtn('shapes') || S.dom.root).focus({ preventScroll: true }); }
    }

    /**
     * 見本を選んだ: 選ぶ形（つなぐ候補の「図形…」）なら候補の所に置いて元からつなぐ（world = 落とした所なら、そこに置いてつなぐ）。
     * ほかは world（落とした所）か画面の真ん中（ツールバーの図形と同じく、重ならないよう少しずらす）に置いて選ぶ（1 回の undo）
     */
    function chooseShape(shape, world) {
        if (S.readOnly || M.SHAPES.indexOf(shape) < 0) { return null; }
        if (S.shapePick) { return finishShapePick(shape, world); }
        setLineMode(false);
        var at = world;
        if (!at) {
            var n = S.doc.items.length % 5, c = viewCenterWorld();
            at = { x: c.x + n * 16, y: c.y + n * 16 };
        }
        return placeNewItem('shape', { shape: shape }, at);
    }

    /**
     * つなぐ候補の「図形…」（D2）: 一覧を開いて（閉じていれば — 選んだら閉じる）選ぶ形にする。候補の所までの仮の線を出したまま。
     * 検索欄に focus（文字で絞って ↓・Enter で選べる）。Esc・一覧の外を押す・閉じる・undo で何もせずにやめる（cancelShapePick）。
     * 右クリックの横のメニューの「図形…」（t.mode 'point' — spec 20261208-1213-canvas-empty-context-insert D2）も同じ（元が無いので仮の線は無い・
     * 選んだ形は右クリックした所に置くだけ — finishShapePick）
     */
    function startShapePick(t) {
        if (S.readOnly || !t) { return; }
        var opened = !S.shapesOpen;
        S.shapePick = { target: t, opened: opened };
        S.shapesOpen = true;
        clearShapesSearch();   // 選ぶ形は全部の形から（前の検索の文字で形を隠さない）
        if (opened && S.paletteTab === 'icons') { requestIcons(); }   // アイコンのタブで開いた（アイコンからも選べる — spec 20261207-1143）
        renderShapesPanel();
        var from = t.from ? M.findItem(S.doc, t.from) : null;
        if (from && t.world) { drawTempLine(from, t.world); }
        S.dom.shapesSearch.focus({ preventScroll: true });
        updateFloatPanel();
    }

    /** 選ぶ形の状態を外す（仮の線も消す。一覧の開け閉めは呼ぶ側） */
    function endShapePick() {
        if (!S.shapePick) { return; }
        S.shapePick = null;
        S.dom.tempLine.setAttribute('d', '');
        renderShapesPanel();
        updateFloatPanel();
    }

    /**
     * 選ぶ形で形を選んだ: 候補の所（world = 落とした所ならそこ）に置いて元からつなぐ（1 回の undo）。右クリックの横のメニューから
     * （mode 'point'）は右クリックした所（落とした所ならそこ）を真ん中に置いて選ぶだけ（1 回の undo — placeNewItem）。選ぶ形のために開いた
     * 一覧は閉じる
     */
    function finishShapePick(shape, world) {
        var p = S.shapePick;
        endShapePick();
        var t = p.target, created;
        if (t.mode === 'point') {
            created = placeNewItem('shape', { shape: shape }, world || t.world);
            S.dom.root.focus({ preventScroll: true });   // 続けて Delete・矢印・Cmd+Z が置いたものに効く（つなぐ候補と同じ）
        } else {
            if (world) { t = { mode: 'drop', from: t.from, world: { x: world.x, y: world.y }, dir: null }; }
            created = createConnected(t, 'shape', { shape: shape });
        }
        if (p.opened) { setShapesPanelOpen(false); }
        return created;
    }

    /** 選ぶ形をやめる（何も置かない）。選ぶ形のために開いた一覧は閉じる。restoreFocus !== false なら root へ */
    function cancelShapePick(restoreFocus) {
        var p = S && S.shapePick;
        if (!p) { return; }
        endShapePick();
        if (p.opened) { S.shapesOpen = false; renderShapesPanel(); }
        if (restoreFocus !== false) { S.dom.root.focus({ preventScroll: true }); }
    }

    function onShapesPanelClick(e) {
        if (!S) { return; }
        if (S.suppressShapeClick) { S.suppressShapeClick = false; return; }
        var t = e.target && e.target.closest ? e.target : null;
        if (!t) { return; }
        if (t.closest('[data-shapes-action="close"]')) {
            // 一覧の中にあった focus（キーボードで × を押した・検索欄）はツールバーの「図形」へ（setShapesPanelOpen と同じ。選ぶ形のために
            // 開いた一覧は cancelShapePick が先に閉じるので、ここで戻す — 隠れた × に focus を残さない）
            var hadFocus = S.dom.shapesPanel.contains(document.activeElement);
            if (S.shapePick) { cancelShapePick(false); }
            setShapesPanelOpen(false);
            if (hadFocus) { (toolBtn('shapes') || S.dom.root).focus({ preventScroll: true }); }
            if (e.detail !== 0) { settleFocusAfterFloatOp(); }
            return;
        }
        // spec 20261207-1143-canvas-icon-libraries D4: 図形 / アイコンのタブ・アイコンの一覧の「アイコン集を足す…」「管理…」（spec 20261216-0347-icon-library-manager D6）
        var tabBtn = t.closest('.canvas-palette-tab');
        if (tabBtn && S.dom.shapesPanel.contains(tabBtn)) {
            setPaletteTab(tabBtn.getAttribute('data-palette-tab'));
            if (e.detail === 0) { setPaletteHeaderStop(tabBtn); }   // キーボードで押した: 見出しの Tab の止まる所をそのタブに
            return;
        }
        if (t.closest('[data-icons-action="manage"]')) {
            if (S.host && typeof S.host.openCanvasIconManager === 'function') { S.host.openCanvasIconManager(); }
            return;
        }
        var tile = t.closest('.canvas-shape-tile, .canvas-icon-tile');
        if (!tile || tile.disabled || !S.dom.shapesPanel.contains(tile)) { return; }
        var viaKey = e.detail === 0;
        choosePaletteTile(tile, null);
        // マウス: focus は canvas のまま（押しても focus を取らない）。キーボード: 置いたものを続けて矢印・Delete で扱えるよう root へ。
        // 一覧を開いたツールバーの「図形」などツールバーに focus が残っているときも root へ（ボタンに残すと、選んだまま打つ最初のキーが IME を
        // 通らずローマ字のまま入る — root に来れば受け口へ: syncTypeReceiver。spec 20261208-1200-canvas-type-to-edit D1）
        var ae = document.activeElement;
        if (viaKey || !S.dom.root.contains(ae) || ae === document.body || S.dom.toolbar.contains(ae)) { S.dom.root.focus({ preventScroll: true }); }
    }

    // 見本のドラッグ（押して PALETTE_DRAG_THRESHOLD 動いたら — 落とした所に置く。viewport の外・ミニマップの上で離したら置かない）

    function onShapesPanelPointerDown(e) {
        if (!S || e.button !== 0 || S.readOnly) { return; }
        var tile = e.target && e.target.closest ? e.target.closest('.canvas-shape-tile, .canvas-icon-tile') : null;
        if (!tile || tile.disabled) { return; }
        endPaletteDrag();   // 前のドラッグが離されずに終わっていたら（window の外で離した など）見本を残さない
        // アイコンの見本（spec 20261207-1143-canvas-icon-libraries D4）は icon = 見本の印（集の key + path — ドラッグの間に一覧が届いて並びが
        // 変わっても同じアイコン。落とした所に host が写した画像を置く）
        var isIcon = tile.classList.contains('canvas-icon-tile');
        S.paletteDrag = {
            shape: isIcon ? null : tile.getAttribute('data-shape'), icon: isIcon ? tile.getAttribute('data-icon-key') : null,
            sx: e.clientX, sy: e.clientY, moved: false, ghost: null, canceled: false
        };
    }

    /**
     * ツールバーの「付箋」「テキスト」「四角」「丸」「ひし形」「フレーム」もドラッグで置ける（2026-12-16 ユーザー依頼 — 図形の一覧の見本と同じ道:
     * 押して PALETTE_DRAG_THRESHOLD 動いたら見本の枠を出し、落とした所を真ん中にして置く。押しただけは今までどおり click で画面の真ん中に）。
     * ボタン → 置くもの（type・props — click と同じ: onToolbarClick）。ほかのボタンは null
     */
    function toolbarDragItem(b) {
        var a = b && b.getAttribute('data-canvas-action');
        if (a === 'add-sticky') { return { type: 'sticky', props: {} }; }
        if (a === 'add-text') { return { type: 'text', props: {} }; }
        if (a === 'add-shape') { return { type: 'shape', props: { shape: b.getAttribute('data-shape') || 'rect' } }; }
        if (a === 'add-frame') { return { type: 'frame', props: { text: msg('canvasFrameDefaultName', 'Frame') } }; }
        return null;
    }

    function onToolbarPointerDown(e) {
        if (!S || e.button !== 0 || S.readOnly) { return; }
        var b = e.target && e.target.closest ? e.target.closest('[data-canvas-action]') : null;
        var item = b && !b.disabled && S.dom.toolbar.contains(b) ? toolbarDragItem(b) : null;
        if (!item) { return; }
        endPaletteDrag();   // 前のドラッグが離されずに終わっていたら見本を残さない
        S.paletteDrag = { item: item, sx: e.clientX, sy: e.clientY, moved: false, ghost: null, canceled: false };
    }

    /** ツールバーのボタンから落とした: world を真ん中にして置いて選ぶ（click と同じ — 付箋・テキストはそのまま文字の入力。線を引くモードはやめる） */
    function placeToolbarItem(item, world) {
        if (S.editing) { commitEdit(); }
        setLineMode(false);
        var props = {};
        Object.keys(item.props).forEach(function (k) { props[k] = item.props[k]; });
        var it = placeNewItem(item.type, props, world);
        if (it && (item.type === 'sticky' || item.type === 'text')) { startEdit(it.id); return; }
        S.dom.root.focus({ preventScroll: true });
    }

    /** ドラッグの途中の Esc: 置かずにやめる（離すまで覚えておき、離した後の click も「置く」にしない — onPaletteDragUp） */
    function cancelPaletteDrag() {
        var d = S && S.paletteDrag;
        if (!d || d.canceled) { return false; }
        d.canceled = true;
        if (d.ghost && d.ghost.parentNode) { d.ghost.parentNode.removeChild(d.ghost); }
        d.ghost = null;
        return true;
    }

    function onPaletteDragMove(e) {
        var d = S && S.paletteDrag;
        if (!d || d.canceled) { return; }
        if (!d.moved) {
            if (Math.abs(e.clientX - d.sx) < PALETTE_DRAG_THRESHOLD && Math.abs(e.clientY - d.sy) < PALETTE_DRAG_THRESHOLD) { return; }
            d.moved = true;
            var size = d.item ? M.defaultSize(d.item.type, d.item.props) : d.icon !== null && d.icon !== undefined ? iconItemSize(d.icon) : M.defaultSize('shape', { shape: d.shape });
            d.ghost = el('div', 'canvas-shape-ghost');
            d.ghost.style.width = Math.round(size.w * S.view.scale) + 'px';
            d.ghost.style.height = Math.round(size.h * S.view.scale) + 'px';
            S.dom.root.appendChild(d.ghost);
        }
        var rr = S.dom.root.getBoundingClientRect();
        d.ghost.style.left = Math.round(e.clientX - rr.left) + 'px';
        d.ghost.style.top = Math.round(e.clientY - rr.top) + 'px';
        d.ghost.hidden = !inCanvasArea(e.clientX, e.clientY);   // 置けない所（一覧・ツールバー・ミニマップの上）では出さない
    }

    function onPaletteDragUp(e) {
        var d = S && S.paletteDrag;
        if (!d) { return; }
        endPaletteDrag();
        if (!d.moved && !d.canceled) { return; }   // クリック — click で置く（onShapesPanelClick・onToolbarClick）
        // 離した後の click（見本・ツールバーのボタンの上で離したとき）を「置く」にしない
        var flag = d.item ? 'suppressToolbarClick' : 'suppressShapeClick';
        S[flag] = true;
        setTimeout(function () { if (S) { S[flag] = false; } }, 0);
        if (d.canceled || e.type !== 'pointerup' || !inCanvasArea(e.clientX, e.clientY)) { return; }
        if (d.item) { placeToolbarItem(d.item, toWorld(e.clientX, e.clientY)); return; }
        if (d.icon !== null && d.icon !== undefined) { chooseIcon(d.icon, toWorld(e.clientX, e.clientY)); }
        else { chooseShape(d.shape, toWorld(e.clientX, e.clientY)); }
        S.dom.root.focus({ preventScroll: true });
    }

    function endPaletteDrag() {
        var d = S && S.paletteDrag;
        if (!d) { return; }
        S.paletteDrag = null;
        if (d.ghost && d.ghost.parentNode) { d.ghost.parentNode.removeChild(d.ghost); }
    }

    /**
     * 一覧の中のキー。検索欄: ↓ / Enter = 最初の見本へ（選ぶだけ — 置かない）、Esc = 選ぶ形をやめる / canvas へ。文字の入力・カーソル移動・
     * 文字の undo / コピーは検索欄のもの（canvas にも外にも流さない）、アプリのショートカット（Cmd+W・Ctrl+Tab・F1 など）は外へ通す。
     * 見本の上: ←→ = 前 / 次、↑↓ = 画面で上 / 下の行のいちばん近い見本（tileInNextRow — いちばん上の行の ↑ は検索欄）、Home / End、
     * Enter / Space = 置く（ボタンの押下）、Esc = 検索欄と同じ。選ぶ形の間の Tab は一覧の中を回る（shapesPanelFocusables）。
     * 処理しないキーは外へ通す（L-20261202-key-routing-across-panes）。IME の変換中は何もしない（L-20261202-ime-composition-ends-edit）
     */
    function onShapesPanelKey(e) {
        if (!S) { return; }
        var t = e.target, k = e.key;
        if (e.isComposing || e.keyCode === 229) { e.stopPropagation(); return; }
        if (k === 'Escape') {
            consumeKey(e);
            if (cancelPaletteDrag()) { return; }   // 見本をドラッグしている途中: ドラッグだけをやめる
            if (S.shapePick) { cancelShapePick(); } else { S.dom.root.focus({ preventScroll: true }); }
            return;
        }
        // 選ぶ形の間（つなぐ候補の「図形…」— つなぐ候補・リンクのポップアップと同じく、選ぶかやめるまでの所）: Tab / Shift+Tab は一覧の
        // 中を回る（× → 検索欄 → 見本 → × …）。一覧の外へ focus を出さない（body に出ると Esc が届かず、仮の線と「選ぶ形」が残る）
        if (k === 'Tab' && S.shapePick && !e.metaKey && !e.ctrlKey && !e.altKey) {
            var ring = shapesPanelFocusables(), at = ring.indexOf(t);
            if (!ring.length) { return; }
            consumeKey(e);
            var ni = at < 0 ? (e.shiftKey ? ring.length - 1 : 0) : (at + (e.shiftKey ? ring.length - 1 : 1)) % ring.length;
            ring[ni].focus({ preventScroll: true });
            return;
        }
        if (t === S.dom.shapesSearch) {
            if (k === 'ArrowDown' && !e.altKey && !e.metaKey && !e.ctrlKey) {
                var first = shapeTiles(true)[0];
                if (first) { consumeKey(e); setShapeRoving(first); first.focus({ preventScroll: true }); } else { e.stopPropagation(); }
                return;
            }
            // Enter は最初の見本を選ぶだけ（青い枠 — ↓ と同じ）。置くのは選んだ見本の上の Enter（選んでいない見本を黙って置かない —
            // 2026-12-11 ユーザー指摘: 打って Enter で一番上のアイコンが置かれていた）
            if (k === 'Enter') {
                consumeKey(e);
                var top = shapeTiles(true)[0];
                if (top) { setShapeRoving(top); top.focus({ preventScroll: true }); }
                return;
            }
            var appMod = IS_MAC ? e.metaKey : e.ctrlKey, key = String(k || '').toLowerCase();
            var passToApp = (appMod && !EDIT_OWNED_MOD_KEYS[key]) || (e.ctrlKey && key === 'tab') || /^f\d{1,2}$/.test(key) || k === 'Tab';
            if (!passToApp) { e.stopPropagation(); }
            return;
        }
        // spec 20261207-1143-canvas-icon-libraries D4: アイコン集を選ぶ欄のキー（↑↓ で選ぶ・Enter / Space で開く — 欄のもの。canvas に流さない）
        if (t === S.dom.iconsLibrary) {
            if (!(e.metaKey || e.ctrlKey) && k !== 'Tab') { e.stopPropagation(); }
            return;
        }
        // 見出し（図形 / アイコンのタブ・×）: ← → で動く（Home / End で端へ）。Enter / Space はボタンの押下のまま（タブの切り替え・閉じる）
        var headBtn = t && t.closest ? t.closest('.canvas-palette-tab, [data-shapes-action="close"]') : null;
        if (headBtn && S.dom.shapesPanel.contains(headBtn) && !e.metaKey && !e.ctrlKey && !e.altKey) {
            if (k === 'Enter' || k === ' ') { e.stopPropagation(); return; }
            var hb = headerButtons(), hi = hb.indexOf(headBtn), hn = null;
            if (k === 'ArrowRight') { hn = hb[hi + 1]; }
            else if (k === 'ArrowLeft') { hn = hb[hi - 1]; }
            else if (k === 'Home') { hn = hb[0]; }
            else if (k === 'End') { hn = hb[hb.length - 1]; }
            else { return; }
            if (hn && hn !== headBtn) { consumeKey(e); setPaletteHeaderStop(hn); hn.focus({ preventScroll: true }); } else { e.stopPropagation(); }
            return;
        }
        var tile = t && t.closest ? t.closest('.canvas-shape-tile, .canvas-icon-tile') : null;
        if (!tile || e.metaKey || e.ctrlKey || e.altKey) { return; }
        if (k === 'Enter' || k === ' ') { e.stopPropagation(); return; }   // ボタンの押下（click）のまま — canvas の「文字を書く」・パンにしない
        var tiles = shapeTiles(true), i = tiles.indexOf(tile), next = null;
        if (k === 'ArrowRight') { next = tiles[i + 1]; }
        else if (k === 'ArrowLeft') { next = tiles[i - 1]; }
        else if (k === 'ArrowDown') { next = tileInNextRow(tiles, tile, 1); }
        else if (k === 'ArrowUp') { next = tileInNextRow(tiles, tile, -1) || S.dom.shapesSearch; }
        else if (k === 'Home') { next = tiles[0]; }
        else if (k === 'End') { next = tiles[tiles.length - 1]; }
        else { return; }
        if (next && next !== tile) {
            consumeKey(e);
            if (next !== S.dom.shapesSearch) { setShapeRoving(next); }
            next.focus({ preventScroll: true });
            if (next.scrollIntoView) { next.scrollIntoView({ block: 'nearest' }); }
        }
    }

    // ── ポインタ操作 ──

    function itemElFrom(target) {
        var n = target && target.closest ? target.closest('.canvas-item') : null;
        return n && S.dom.itemsLayer.contains(n) ? n : null;
    }

    /**
     * 画面の点 (cx, cy) で当たった target の item の要素（itemElFrom）。生存線の点線の当たる所（.canvas-lifeline-hit）に当たったときは、
     * その下に描かれている実行中の箱（点線の上に置くもの — 生存線が手前の並び・手前のレイヤーにあっても）を当たったものにする
     * （押す・ダブルクリック・右クリック・つなぐ先 — spec 20261207-1142-canvas-shapes-uml D4）。skipId の item・非表示 / ロックの item は飛ばす
     */
    /**
     * 線（item より手前に描く .canvas-edges）の当たる所を押した点 (cx, cy) で、線のすぐ下がアイコンの名前（.canvas-icon-label — 空でないもの）なら
     * そのアイコンの要素（spec 20261207-1143-canvas-icon-libraries D6 — 名前の上を通る線より名前が先: 押す・ダブルクリックで書く・右クリック）。
     * 線の下がほかのもの・何も無い所なら null（今までどおり線）。ロック・非表示のレイヤーのアイコンは数えない
     */
    function iconLabelElUnderEdge(cx, cy) {
        if (!document.elementsFromPoint) { return null; }
        var list = document.elementsFromPoint(cx, cy);
        for (var i = 0; i < list.length; i++) {
            var x = list[i];
            if (!x.closest || x.closest('.canvas-edges')) { continue; }
            var lab = x.closest('.canvas-icon-label');
            var n = lab && lab.textContent ? itemElFrom(lab) : null;
            return n && !n.classList.contains('canvas-item--locked') && !n.classList.contains('canvas-item--hidden') ? n : null;
        }
        return null;
    }

    function itemElAt(target, cx, cy, skipId) {
        var n = itemElFrom(target);
        if (!n || !target.closest('.canvas-lifeline-hit') || !document.elementsFromPoint) { return n; }
        var list = document.elementsFromPoint(cx, cy);
        for (var i = 0; i < list.length; i++) {
            var m = itemElFrom(list[i]), mid = m ? m.getAttribute('data-id') : null;
            if (!m || m === n || mid === skipId || m.classList.contains('canvas-item--locked') || m.classList.contains('canvas-item--hidden')) { continue; }
            if (M.isActivation(M.findItem(S.doc, mid))) { return m; }
        }
        return n;
    }

    /**
     * spec 20261211-0014-canvas-frame-click-select D2: world の点 (wx, wy) を中に含む（縁も）フレームのうち、そこに見えているいちばん内側のもの
     * （無ければ null）。フレームの枠の中はポインタを受けない（canvas.css — 中・下の item に当たる）ので、何も無い所に当たった点からここで引く。
     * 非表示・ロックのレイヤーのフレームは数えない（canPick — spec 20261207-1141-canvas-layers D4 / D5。外側に選べるフレームがあればそれ）。
     * 見えている = 手前に描いた中の色の不透明なフレームに覆われていない（spec 20261212-1730-canvas-zorder-step-frame-fill D5 — 2026-12-12 レビュー:
     * visibleFramesAtWorld）。いちばん内側 = ほかの候補をすっぽり含まないもの。内側どうし（一部だけ重なる・同じ箱）は手前に描かれている方（描く
     * 重なりの順 — 正典 CanvasModel.paintOrderedItems: 同じレイヤーでは入れ子の内のフレームが外の上・一部だけ重なるフレームは小さい方が上・同じ面積は
     * 並びの順）。onlySelected = 選んでいるフレームだけから
     * （覆うのは選んでいないフレームでも — その点で見えていない選んだフレームは返さない）
     */
    function frameAtWorld(wx, wy, onlySelected) {
        var hits = visibleFramesAtWorld(wx, wy);
        if (onlySelected) { hits = hits.filter(function (f) { return !!S.selected[f.id]; }); }
        var inner = hits.filter(function (f) {
            return !hits.some(function (g) { return g !== f && rectWithin(g, f) && !rectWithin(f, g); });
        });
        return inner.length ? inner[inner.length - 1] : null;
    }

    /**
     * world の点 (wx, wy) を中に含む（縁も）選べるフレーム（canPick）のうち、その点で見えているもの（描く重なりの順 — 奥から手前）: 手前に描いた
     * 中の色の不透明なフレーム（frameOpaque）より奥のものは、その点では見えない（D5）
     */
    function visibleFramesAtWorld(wx, wy) {
        var info = M.layerInfo(S.doc), hits = [];
        M.paintOrderedItems(S.doc).forEach(function (f) {
            if (!f || f.type !== 'frame' || !canPick(info, f) || !pointInBox(f, wx, wy)) { return; }
            if (frameOpaque(f)) { hits = []; }
            hits.push(f);
        });
        return hits;
    }

    /**
     * world の点 (wx, wy) を中に含む（縁も）フレームの全部（入れ子なら外側も・手前のフレームに覆われていても。描く重なりの順 — paintOrderedItems）。
     * 非表示・ロックのレイヤーのフレームは数えない（canPick）。onlySelected = 選んでいるフレームだけ。Option で押したフレームの中の範囲選択
     * （押した所を囲むフレームは選ばない — onPointerDown の within）
     */
    function framesAtWorld(wx, wy, onlySelected) {
        var info = M.layerInfo(S.doc), hits = [];
        M.paintOrderedItems(S.doc).forEach(function (f) {
            if (!f || f.type !== 'frame' || (onlySelected && !S.selected[f.id]) || !canPick(info, f)) { return; }
            if (pointInBox(f, wx, wy)) { hits.push(f); }
        });
        return hits;
    }

    /** world の点 (wx, wy) が item の箱の中か（縁も） */
    function pointInBox(it, wx, wy) {
        return wx >= it.x && wx <= it.x + it.w && wy >= it.y && wy <= it.y + it.h;
    }

    /**
     * D1 / D5: フレームの中の色が不透明か。2026-12-13 の改め（D1）: 色（パレットの名前・#rrggbb）も、色を選んでいない既定の色（欄が無い・パレットに
     * 無い名前 — 既定の薄い灰色を地の色と混ぜた不透明な色: canvas.css）も不透明。下が見えるのは透明（fill: 'none'）だけ。読み方は描くのと同じ
     * （正典 frameStyle → CanvasRender.frameColorHex）
     */
    function frameOpaque(f) {
        if (!f || f.type !== 'frame') { return false; }
        return R.frameColorHex(M.frameStyle(f).fill, f) !== 'none';
    }

    /**
     * D5（2026-12-12 レビュー）: 当たったもの obj（item / isEdge なら線）が、world の点 w で、それより手前に描いた中の色の不透明な選べるフレームに
     * 覆われているか（見えていない）。フレームの枠の中はポインタを受けない（canvas.css）ので、DOM の当たりは不透明な中の色の下にも届く — 手前の
     * レイヤーのフレームの下の、奥のレイヤーの item・線と、手前のフレームに隠れたフレームの名前・角のアイコン（同じレイヤーのフレームでない item は
     * いつもフレームの上 — paintOrderedItems）。ロックのレイヤーのフレームは数えない（ロックの item と同じく押すと下に当たる — 文字を書く・つなぐ
     * のは lockedCoverAt が止める）。線はそのレイヤーの item の上・手前のレイヤーの item の下に描く（canvas.js の edgeGroups）
     */
    function coveredByOpaqueFrame(obj, isEdge, w) {
        if (!obj || !w) { return false; }
        var info = M.layerInfo(S.doc), any = false;
        S.doc.items.forEach(function (f) {
            if (!any && f && f !== obj && f.type === 'frame' && canPick(info, f) && pointInBox(f, w.x, w.y) && frameOpaque(f)) { any = true; }
        });
        if (!any) { return false; }
        var order = M.paintOrderedItems(S.doc), objLayer = isEdge ? M.layerIndexOf(info, obj) : -1;
        for (var i = order.length - 1; i >= 0; i--) {
            var f = order[i];
            if (isEdge ? M.layerIndexOf(info, f) <= objLayer : f === obj) { return false; }
            if (f.type === 'frame' && canPick(info, f) && pointInBox(f, w.x, w.y) && frameOpaque(f)) { return true; }
        }
        return false;
    }

    /** D5: 当たった item の要素 n が画面の点 (cx, cy) で手前の不透明なフレームに覆われていれば null（見えていない — そこはそのフレームの中の何も無い所） */
    function visibleItemEl(n, cx, cy) {
        return n && coveredByOpaqueFrame(M.findItem(S.doc, n.getAttribute('data-id')), false, toWorld(cx, cy)) ? null : n;
    }

    /** D5: 当たった線の要素 eg（g.canvas-edge）が画面の点 (cx, cy) で手前の不透明なフレームに覆われていれば null */
    function visibleEdgeEl(eg, cx, cy) {
        return eg && coveredByOpaqueFrame(M.findEdge(S.doc, eg.getAttribute('data-edge-id')), true, toWorld(cx, cy)) ? null : eg;
    }

    /** world の箱 a（{ x, y, w, h }）が箱 b の中に収まっているか（縁も — 同じ箱どうしは互いに収まる） */
    function rectWithin(a, b) {
        return a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h;
    }

    function onPointerDown(e) {
        if (S.editing && S.editing.el.contains(e.target)) { return; }
        if (S.editing) { commitEdit(); }
        S.dom.palettePop.hidden = true;
        showEdgeStylePop(false);
        S.dom.root.focus({ preventScroll: true });

        if (e.button === 1 || (e.button === 0 && S.spaceDown)) {
            e.preventDefault();
            S.drag = { mode: 'pan', sx: e.clientX, sy: e.clientY, vx: S.view.x, vy: S.view.y };
            S.dom.root.classList.add('canvas-root--panning');
            capture(e);
            return;
        }
        if (e.button !== 0) { return; }
        var t = e.target;
        // 押したものが上で描き直されて外れた（root.focus() で受け口の変換が確定して item の文字が足された — onTypeCompositionEnd・書いていた
        // 文字を決めた — commitEdit。spec 20261208-1200-canvas-type-to-edit）: 同じ点で当たったものを引き直す（外れた要素の closest は何も
        // 返さず、選んでいる item を押したのに何も無い所の範囲選択になって選択が外れる）
        if (t && t.isConnected === false && document.elementFromPoint) { t = document.elementFromPoint(e.clientX, e.clientY) || t; }

        // spec 20261211-1925-canvas-line-bend-points D3: 手動の線の曲がり点の白い丸・区間の真ん中の青い点（線を引くモードの間は出さない）
        var bhd = !S.lineMode && t.closest && t.closest('.canvas-edge-bend, .canvas-edge-bend-mid');
        if (bhd && !S.readOnly && startBendDrag(e, bhd)) { capture(e); return; }

        // spec 20261207-1140-canvas-lines D5: 選んだ線の端の丸 — 付け直し・引きはがし。線を引くモードの間は丸を出さない（押しても
        // 下の線を引く — 前の線の端から続けて引ける）。押した時の線の端（画面の位置）を覚える — そこへ戻して離したら変えない
        var ehd = !S.lineMode && t.closest && t.closest('.canvas-edge-handle');
        var hid = ehd ? ehd.getAttribute('data-edge-id') : null;
        if (ehd && !S.readOnly && M.findEdge(S.doc, hid)) {
            e.preventDefault();
            var hwhich = ehd.getAttribute('data-end') === 'from' ? 'from' : 'to';
            var hgeo = R.edgeGeometries(S.doc)[hid];
            var hend = hgeo ? toClient(hwhich === 'from' ? { x: hgeo.x1, y: hgeo.y1 } : { x: hgeo.x2, y: hgeo.y2 }) : { x: e.clientX, y: e.clientY };
            // spec 20261211-1333-canvas-line-to-line: 吸い付く先の線（押した時の形 — 動かす間 doc は変わらない）。この線とこの線に付いている線
            // （間を挟んでも）には付けない（輪 — D2）。線に付いた端は押した時から決め直す（D3 — 動かしている端に付いた線も付いていく）
            S.drag = { mode: 'edge-end', id: hid, which: hwhich, sx: e.clientX, sy: e.clientY, ex: hend.x, ey: hend.y, moved: false,
                snap: lineSnapCache(), exclude: M.lineDependents(S.doc, hid), lineBase: M.captureLineEnds(S.doc) };
            capture(e);
            return;
        }
        // D4: 線を引くモード — どこから押しても線を引き始める（item の上なら付く。spec 20261211-1333-canvas-line-to-line D2: 線の近くなら
        // 始点もその線に付く — Option を押していれば付かない）
        if (S.lineMode && !S.readOnly) {
            e.preventDefault();
            var lsnap = lineSnapCache();
            S.drag = { mode: 'line', sx: e.clientX, sy: e.clientY, moved: false, snap: lsnap,
                start: lineEndAt(e.clientX, e.clientY, null, undefined, null, { alt: e.altKey, cache: lsnap }) };
            capture(e);
            return;
        }

        // spec 20261207-1142-canvas-shapes-uml D4: 生存線の下の端の長さのハンドル — 上下へドラッグで点線の長さ（付いた線の端は world の
        // 同じ高さのまま — 正典 resizeLifeline）。1 回の undo
        var llh = t.closest && t.closest('.canvas-lifeline-handle');
        var llit = llh && !S.readOnly ? M.findItem(S.doc, llh.getAttribute('data-id')) : null;
        if (llit && M.isLifeline(llit)) {
            e.preventDefault();
            // 始めた所（付いた線の端の高さ・一緒に動く実行中の箱・線に付いた端 — spec 20261211-1333-canvas-line-to-line D3: 大きさを変えるたびに
            // ここから）は正典 CanvasModel.beginResize（spec 20261215-1541-mcp-canvas-write D1 — 変える中身は resizeTo。MCP の resize も同じ関数）
            S.drag = Object.assign({ mode: 'resize', dir: 's', sx: e.clientX, sy: e.clientY, before: snapshot() }, M.beginResize(S.doc, llit.id));
            capture(e);
            updateFloatPanel();
            return;
        }
        var rh = t.closest && t.closest('.canvas-resize-handle');
        if (rh && !S.readOnly) {
            var rid = selectedIds()[0];
            var rit = M.findItem(S.doc, rid);
            if (rit) {
                e.preventDefault();
                // 生存線は大きさを変えても付いた線の端を world の同じ高さに・付いている実行中の箱を点線の上に（spec 20261207-1142-canvas-shapes-uml D4）、
                // 点線に付いた実行中の箱は、大きさを変える間も真ん中を点線の上に（幅は左右に同じだけ — 生存線から外れない）— 正典 beginResize / resizeTo
                S.drag = Object.assign({ mode: 'resize', dir: rh.getAttribute('data-dir'), sx: e.clientX, sy: e.clientY, before: snapshot() }, M.beginResize(S.doc, rid));
                capture(e);
                updateFloatPanel();   // 大きさを変えている間は浮くパネルを隠す（round2 D14）
                return;
            }
        }
        var ch = t.closest && t.closest('.canvas-connect-handle');
        if (ch && !S.readOnly) {
            e.preventDefault();
            // round2 D12 / D13: どの辺の青丸か（クリックだけならその向きに足す候補を、この青丸の横に出す — onPointerUp）
            var hr = ch.getBoundingClientRect();
            // spec 20261211-1333-canvas-line-to-line D2: 青丸から引く線も、別の線の近くで離すとその線に付く（吸い付く先の線は押した時の形）
            S.drag = { mode: 'connect', from: ch.getAttribute('data-id'), side: ch.getAttribute('data-side') || 'right',
                handleRect: { left: hr.left, top: hr.top, right: hr.right, bottom: hr.bottom },
                sx: e.clientX, sy: e.clientY, moved: false, snap: lineSnapCache() };
            capture(e);
            return;
        }
        var eg = t.closest && t.closest('.canvas-edge');
        // spec 20261207-1143-canvas-icon-libraries D6: 線の当たる所がアイコンの名前の上を通っていたら、アイコンを押したことにする
        var labelItemEl = eg ? visibleItemEl(iconLabelElUnderEdge(e.clientX, e.clientY), e.clientX, e.clientY) : null;
        if (labelItemEl) { eg = null; }
        // spec 20261212-1730-canvas-zorder-step-frame-fill D5（2026-12-12 レビュー）: 手前の不透明なフレームに隠れた線・item は押せない（そこは
        // そのフレームの中の何も無い所 — 下の frameAtWorld。見えない付箋を選んで動かさない）
        eg = visibleEdgeEl(eg, e.clientX, e.clientY);
        if (eg) {
            var eid = eg.getAttribute('data-edge-id');
            var collapse = null, shiftOffEdge = null;
            if (e.shiftKey) {
                // spec 20261208-1204-canvas-shift-straighten D4: 選んでいる線を Shift で押した — 動かせるもの（点の端を持つ線・item）を選んで
                // いれば離すまで外さない（画面で SHIFT_DRAG_THRESHOLD 動かしたら Shift のドラッグ・それより少ない揺れで離したら外す — onPointerUp。
                // Shift+クリックは今までどおり）
                if (S.selectedEdges[eid] && !S.readOnly && (selectedFreeEdgeIds().length || selectedIds().length)) { shiftOffEdge = eid; }
                else if (S.selectedEdges[eid]) { delete S.selectedEdges[eid]; } else { S.selectedEdges[eid] = true; }
                if (!shiftOffEdge) { renderSelectionClasses(); }
                if (!S.selectedEdges[eid]) { return; }
            } else if (!S.selectedEdges[eid]) {
                setSelection([], [eid]);
            } else {
                collapse = eid;   // 選んでいる線を押した: 動かさずに離したら、その線だけを選ぶ（今までどおり）
            }
            // spec 20261207-1140-canvas-lines: 点の端を持つ線は線ごと動かせる（一緒に選んだ item も）。動かすものが無ければ今までどおり
            if (!S.readOnly && (selectedFreeEdgeIds().length || selectedIds().length)) {
                e.preventDefault();
                startMoveDrag(e, { clickEdge: collapse, shiftOffEdge: shiftOffEdge });
                capture(e);
            } else if (collapse) {
                setSelection([], [collapse]);
            }
            return;
        }
        var itemEl = labelItemEl || visibleItemEl(itemElAt(t, e.clientX, e.clientY, null), e.clientX, e.clientY);   // 生存線の点線の下の実行中の箱も選べる（D4）
        if (itemEl) {
            var id = itemEl.getAttribute('data-id');
            var it = M.findItem(S.doc, id);
            if (!it) { return; }
            if ((e.metaKey || e.ctrlKey) && it.type === 'link') {
                e.preventDefault();
                openLink(it.link, true);
                return;
            }
            pressItem(e, String(id));
            return;
        }
        e.preventDefault();
        var w = toWorld(e.clientX, e.clientY);
        // spec 20261211-0014-canvas-frame-click-select D1 の改め / D2: フレームの中の何も無い所（枠の中はポインタを受けない — 中・下の item・
        // 線に当たらなかった点）は、そこのいちばん内側のフレーム（frameAtWorld — 非表示・ロックのレイヤーのものは数えない）を押したのと
        // 同じ（図形と同じ — 選んでいなくても: クリック = 選ぶ・ドラッグ = 選んで中に収まっているものごと動かす・Shift は足す / 横だけ・縦だけ）。
        // Option（Alt）を押していたら、フレームの中も何も無い所と同じ（下の範囲選択 — ドラッグはフレームの中の範囲選択・クリックは外す）
        var frameHit = e.altKey ? null : frameAtWorld(w.x, w.y, false);
        if (frameHit) {
            pressItem(e, String(frameHit.id));
            return;
        }
        // 空いた所・Option で押したフレームの中: 範囲選択（点の端を持つ線も、全体が入れば選ぶ — spec 20261207-1140-canvas-lines）。押した所を
        // 囲むフレーム（入れ子なら外側も — framesAtWorld）は選ばない: Option のフレームの中の範囲選択は中のものだけを選ぶ（範囲の枠はいつも
        // 囲むフレームに掛かる — 選べばフレームごと動き・消える。ほかの範囲選択では空 — フレームの中なら上でフレームを押したことにしている）
        var baseEdges = {}, within = {};
        if (e.shiftKey) { selectedFreeEdgeIds().forEach(function (bid) { baseEdges[bid] = true; }); }
        framesAtWorld(w.x, w.y, false).forEach(function (f) { within[f.id] = true; });
        S.drag = { mode: 'rubber', sx: e.clientX, sy: e.clientY, wx: w.x, wy: w.y, additive: e.shiftKey,
            base: e.shiftKey ? Object.assign({}, S.selected) : {}, baseEdges: baseEdges, geoms: null, within: within };
        // 範囲選択の間は浮くパネルを隠す（round2 D14 — 離したときに出す: onPointerUp）
        if (!e.shiftKey) { setSelection([]); } else { updateFloatPanel(); }
        capture(e);
    }

    /**
     * item（id — 文字列）を押した（onPointerDown）: 選んで、動かす drag を始める（ドラッグのしきい値を越えたら選んだものを動かす — 選んだ
     * フレームは中に収まっているものごと: 正典 beginDragMove → movingItemIds。1 回の undo）。フレームの中の何も無い所を押したときも、そのフレームでここ（spec
     * 20261211-0014-canvas-frame-click-select D1 の改め — 図形と同じ）
     *  - Shift なし: 選んでいなければそれだけを選ぶ。選んでいれば選んだまま（両端とも item に付いた線の選択は外す・点の端を持つ線は選んだまま
     *    — 一緒に動かす: spec 20261207-1140-canvas-lines）
     *  - Shift（spec 20261208-1204-canvas-shift-straighten D4）: 選んでいないものは足す。選んでいるものは離すまで外さない（画面で
     *    SHIFT_DRAG_THRESHOLD 動かしたら選んだもの全部を Shift のドラッグで — D1 / D2、それより少ない揺れで離したら外す — onPointerUp の
     *    shiftOff。選んでいないものを足すときの揺れでも動かさない）
     *  - 読み取り専用: 選ぶだけ（Shift で選んでいるものはすぐ外す）
     * 押した item = Shift で線をまっすぐにそろえる item（startMoveDrag の primary — D1。選んだほかのものは一緒に動く）
     */
    function pressItem(e, id) {
        var shiftOff = null;
        if (e.shiftKey) {
            if (S.selected[id] && S.readOnly) { delete S.selected[id]; renderSelectionClasses(); return; }
            if (S.selected[id]) { shiftOff = id; } else {
                S.selected[id] = true;
                renderSelectionClasses();
            }
        } else if (!S.selected[id]) {
            setSelection([id]);
        } else if (Object.keys(S.selectedEdges).length) {
            var keepFree = {};
            selectedFreeEdgeIds().forEach(function (fid) { keepFree[fid] = true; });
            S.selectedEdges = keepFree;
            renderSelectionClasses();
        }
        e.preventDefault();
        if (S.readOnly) { return; }
        startMoveDrag(e, { primary: id, shiftOff: shiftOff });
        capture(e);
    }

    /**
     * 実行中の箱を生存線の点線に吸い付ける近さ（world px — 画面で ACTIVATION_SNAP_PX 以内: 倍率で割る）。吸い付け方は正典
     * CanvasModel.snapActivation（D4 — 非表示・ロックのレイヤーの生存線には付けない。箱は点線の上に描く: 同じレイヤーで生存線より奥にあれば
     * 手前へ出す。別のレイヤーの生存線の下の箱は itemElAt が当たったものにする）。置く（placeItem）・動かすドラッグ（dragMoveTo）に渡す
     */
    function activationSnapTol() {
        return ACTIVATION_SNAP_PX / S.view.scale;
    }

    /**
     * 動かす drag を始める（item・線の点の端は押した時の位置から — 線の点は edgeBase。1 回の undo は動かし終えたとき — finishDirectChange）。
     * extra: primary = 押した item（Shift で線をまっすぐにそろえる item — spec 20261208-1204-canvas-shift-straighten D1）、clickEdge・
     * shiftOff / shiftOffEdge = 動かさずに離したときの選び方（onPointerUp）。動かすもの・始めた所は正典 CanvasModel.beginDragMove（spec
     * 20261215-1541-mcp-canvas-write D1 — 動かす中身は dragMoveTo。MCP の move は矢印キーと同じ moveSelection）: 動かす item は選んだもの + 選んだ
     * フレームの中に収まっているもの（非表示・ロックのレイヤーのものはフレームと一緒にも動かさない — spec 20261207-1141-canvas-layers D4 / D5）・
     * 生存線は点線の上の実行中の箱と一緒に（spec 20261207-1142-canvas-shapes-uml D4 — 線の端は付く位置のまま付いていく）、動かす線は選んだ線の
     * うち点の端を持つもの + 選んだフレームの中の自由な線（spec 20261207-1140-canvas-lines — 動くのは点の端だけ）、実行中の箱 1 つだけなら snapAct
     */
    function startMoveDrag(e, extra) {
        S.drag = Object.assign({
            mode: 'move', sx: e.clientX, sy: e.clientY, started: false,
            primary: null, links: null, lockAxis: null,
            // Shift で押した: 押した手の揺れ（Shift+クリック）をドラッグにしない（SHIFT_DRAG_THRESHOLD — spec 20261208-1204-canvas-shift-straighten D4）
            threshold: e.shiftKey ? SHIFT_DRAG_THRESHOLD : DRAG_THRESHOLD
        }, M.beginDragMove(S.doc, selectedIds(), Object.keys(S.selectedEdges)), extra || {});
    }

    // ── Shift でまっすぐにする（spec 20261208-1204-canvas-shift-straighten）──

    /** 45° ごとの向き（D3 — 0°・45°・90°…。画面の下向きが y の正） */
    var ANGLE_DIRS = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];

    /** 浮動小数の端数のごみ（0.1 + 0.2 の類）を落とす（小数 6 桁に丸めて 1e-10 も変わらないときだけ — そろえた位置はそのまま） */
    function cleanNum(v) {
        var r = Math.round(v * 1e6) / 1e6;
        return Math.abs(r - v) < 1e-10 ? r : v;
    }

    /**
     * D1: Shift で動かす item（押したもの — d.primary）に付いた線のうち、もう片方の端が動かないもの（一緒に動く item・線ごと動く線・
     * 自分へのループ・描かない線 — 非表示のレイヤー — は数えない）。端の基準の点（正典 CanvasModel.edgeEndRefs — 付く位置・中心・生存線の
     * 点線の上・点）を、primary の側は item の左上からのずれ（動かしても変わらない）、相手の側は world の点で持つ。相手の側は見えている端の
     * 区間の向こうの点（正典 edgeEndNeighbor — 手動の線は隣の曲がり点: spec 20261211-1925-canvas-line-bend-points D3。ほかはもう片方の端）。
     * 最初に Shift で動かしたときに 1 度だけ求める
     */
    function straightenLinks(d) {
        if (d.links) { return d.links; }
        var links = [];
        var p = d.primary && d.orig[d.primary] ? M.findItem(S.doc, d.primary) : null;
        if (p) {
            var pid = String(p.id), moving = {}, movingEdges = {};
            d.ids.forEach(function (id) { moving[id] = true; });
            (d.edgeIds || []).forEach(function (id) { movingEdges[id] = true; });
            var geoms = R.edgeGeometries(S.doc);
            S.doc.edges.forEach(function (e) {
                if (!e || !geoms[e.id] || movingEdges[e.id]) { return; }
                var f = attachedId(e, 'from'), t = attachedId(e, 'to');
                if ((f === pid) === (t === pid)) { return; }   // 付いていない・自分へのループ
                var other = f === pid ? t : f;
                if (other && moving[other]) { return; }       // 相手も一緒に動く（線の向きは変わらない）
                var refs = M.edgeEndRefs(S.doc, e);
                var mine = f === pid ? refs.from : refs.to, theirs = M.edgeEndNeighbor(S.doc, e, f === pid ? 'from' : 'to');
                if (mine && theirs) { links.push({ ox: mine.x - p.x, oy: mine.y - p.y, qx: theirs.x, qy: theirs.y }); }
            });
        }
        d.links = links;
        return links;
    }

    /**
     * D1 / D2: Shift で動かすときに動かす分（world）。dx, dy = ポインタのままの分（world の 1px に丸めた — 今までの動かし方）、mdx, mdy =
     * 画面のポインタの動き。
     *  - primary に付いた線がある（straightenLinks）: primary をその線が水平 / 垂直になる所へ。線ごとに、ポインタのままの位置での向きに近い
     *    ほう（横に近い = y・縦に近い = x をそろえる）。縦・横それぞれで、いちばん少なく動かす線にそろえる（相手が複数なら x と y を別々に）。
     *    そろえた位置は端数もそのまま（線をちょうどまっすぐに — 折れ線は曲がりが無くなる）。一緒に動くものは同じだけ
     *  - 無い: 横だけ / 縦だけ（Shift で動かし始めたときの向き — d.lockAxis。Shift を離すまで変えない）
     * @returns {{ dx, dy, guides: { x, y } | null }} guides = 補助線（そろえた縦の線の x・横の線の y — world。そろえない向きは null）
     */
    function shiftMoveDelta(d, dx, dy, mdx, mdy) {
        var links = straightenLinks(d);
        if (!links.length) {
            if (!d.lockAxis) { d.lockAxis = Math.abs(mdx) >= Math.abs(mdy) ? 'x' : 'y'; }
            return d.lockAxis === 'x' ? { dx: dx, dy: 0, guides: null } : { dx: 0, dy: dy, guides: null };
        }
        var o = d.orig[d.primary], px = o.x + dx, py = o.y + dy, bx = null, by = null;
        links.forEach(function (l) {
            var vx = l.qx - (px + l.ox), vy = l.qy - (py + l.oy);
            if (Math.abs(vx) >= Math.abs(vy)) {
                if (!by || Math.abs(vy) < Math.abs(by.c)) { by = { c: vy, l: l }; }
            } else if (!bx || Math.abs(vx) < Math.abs(bx.c)) { bx = { c: vx, l: l }; }
        });
        return {
            dx: bx ? cleanNum(bx.l.qx - bx.l.ox - o.x) : dx,
            dy: by ? cleanNum(by.l.qy - by.l.oy - o.y) : dy,
            guides: { x: bx ? bx.l.qx : null, y: by ? by.l.qy : null }
        };
    }

    /**
     * D3: world の点 w を、ref（もう片方の端の基準の点 — world）から見て 0°・45°・90°…（45° ごと）のいちばん近い向きの上へ写した点。
     * 水平 / 垂直は ref と同じ y / x（端数もそのまま — ちょうどまっすぐ）で、もう一方は world の 1px に丸める。斜めは横と縦に同じだけ
     * （1px に丸めた長さ）。ref が無ければ null
     */
    function snapAngleWorld(ref, w) {
        if (!ref || !w) { return null; }
        var vx = w.x - ref.x, vy = w.y - ref.y;
        var u = ANGLE_DIRS[((Math.round(Math.atan2(vy, vx) / (Math.PI / 4)) % 8) + 8) % 8];
        if (!u[1]) { return { x: Math.round(w.x), y: cleanNum(ref.y) }; }
        if (!u[0]) { return { x: cleanNum(ref.x), y: Math.round(w.y) }; }
        var t = Math.round((vx * u[0] + vy * u[1]) / 2);
        return { x: cleanNum(ref.x + u[0] * t), y: cleanNum(ref.y + u[1] * t) };
    }

    /**
     * 線を引くモードの今の端（D3）: Shift なら始点の基準の点から見た角度を 0°・45°・90°… に吸い付けた点（その点で離したのと同じ — 付く先・
     * 線にならない・外）。{ cx, cy（画面）, at（world — 吸い付けたときだけ。lineEndAt の at） }
     */
    function lineDragPoint(d, cx, cy, shift) {
        var at = shift ? snapAngleWorld(lineEndRef(d.start), toWorld(cx, cy)) : null;
        if (!at) { return { cx: cx, cy: cy, at: null }; }
        var c = toClient(at);
        return { cx: c.x, cy: c.y, at: at };
    }

    /**
     * D1: Shift で吸い付いている間の補助線（g = { x: そろえた縦の線の x, y: そろえた横の線の y } — world。null・両方 null なら消す）。
     * 見えている所の端から端まで（倍率によらず画面で 1px の破線 — canvas.css）。パン・ズームしたら引き直す（applyView）
     */
    function showSnapGuides(g) {
        var on = !!g && (g.x !== null || g.y !== null);
        S.snapGuides = on ? { x: g.x, y: g.y } : null;
        var v = on ? visibleWorldRect() : null;
        setGuideLine(S.dom.snapGuideV, on && g.x !== null ? [g.x, v.y, g.x, v.y + v.h] : null);
        setGuideLine(S.dom.snapGuideH, on && g.y !== null ? [v.x, g.y, v.x + v.w, g.y] : null);
    }

    function setGuideLine(node, c) {
        if (!node) { return; }
        if (!c) { if (node.getAttribute('display') !== 'none') { node.setAttribute('display', 'none'); } return; }
        node.setAttribute('x1', String(c[0]));
        node.setAttribute('y1', String(c[1]));
        node.setAttribute('x2', String(c[2]));
        node.setAttribute('y2', String(c[3]));
        node.removeAttribute('display');
    }

    /**
     * Shift を押した・離した（D1〜D3）: 動かしている・線を引いている・端の丸を動かしている途中なら、最後のポインタの位置で置き直す（マウスを
     * 動かさなくても吸い付く・戻る）。キーは止めない（修飾キーだけ — 外へ通す。L-20261202-key-routing-across-panes）
     */
    function refreshShiftDrag(shift, alt) {
        var d = S.drag;
        // spec 20261211-1925-canvas-line-bend-points D3: 曲がり点のドラッグも（Shift で 0°・45°・90° にそろえる）
        if (!d || typeof d.lastX !== 'number' || (d.mode !== 'move' && d.mode !== 'line' && d.mode !== 'edge-end' && d.mode !== 'connect' && d.mode !== 'bend')) { return; }
        // alt = Option（spec 20261211-1333-canvas-line-to-line D2 — 押している間は線に吸い付かない。押した・離したときも置き直す。青丸の
        // ドラッグも — Shift は青丸では効かない）
        onPointerMove({ clientX: d.lastX, clientY: d.lastY, shiftKey: !!shift, altKey: !!alt });
    }

    /**
     * 線を引くモード・端の丸の、画面の点 (cx, cy) の線の端（spec 20261207-1140-canvas-lines D2 / D4 / D5）: item の上なら付く端
     * （中心の近くは中心・ほかは離した所の割合 — 正典 CanvasModel.anchorAt）、無ければその場の点。exceptId（もう片方の端の item）の上は
     * 点（自分へのループは作らない — 呼ぶ側が「線にならない」として引かない・変えない: degenerateLine）。stickId（端の丸の、元の端が
     * 付いていた item）の箱のすぐ外（画面で EDGE_END_STICK 以内）で、ほかの item の上でもなければ、その item に付く（割合は縁に丸める —
     * 縁に沿って動かした端が、縁の内か外かで付いたり外れたりしない）。el = 付く item の要素（印を付ける）。
     * at = (cx, cy) の world の点（Shift で角度を吸い付けた点 — spec 20261208-1204-canvas-shift-straighten D3。点の端は 1px に丸めずにこの点）。
     * spec 20261211-1333-canvas-line-to-line D2: item の上でも元の item のすぐ外でもなく、別の線の近くなら、その線に付く端（{ on: { edge, t },
     * point: 付く所, line: lineTargetAt の返り値 — 強調と丸 }）。opts = { alt（Option — 線に吸い付かない）, exclude（付けない線 — 輪）,
     * ray（Shift: { ref } — もう片方の端の基準の点から at の向きの直線と線の交わる所）, cache（lineSnapCache） }。opts が無ければ線には付けない
     */
    function lineEndAt(cx, cy, exceptId, stickId, at, opts) {
        var w = at || toWorld(cx, cy);
        var n = connectTargetAt(cx, cy, null);
        var it = n ? M.findItem(S.doc, n.getAttribute('data-id')) : null;
        if (it && it.id !== exceptId) { return { item: it.id, anchor: M.anchorAt(it, w.x, w.y), point: null, el: n }; }
        if (!it && stickId && stickId !== exceptId) {
            var st = M.findItem(S.doc, stickId), pad = EDGE_END_STICK / S.view.scale;
            // 非表示・ロックのレイヤーの item には付けたままにしない（線はそこへ付け直せない — spec 20261207-1141-canvas-layers D5）。上に
            // ロックの item が描かれている所でも付けない（見えているのはロックの item — connectTargetAt と同じ）。すぐ外 = 見えている所の
            // すぐ外（生存線は名前の箱と点線 — 点線の横の何も無い所で離せば引きはがせる: itemCoversPoint）
            if (st && canPick(M.layerInfo(S.doc), st) && itemCoversPoint(st, w.x, w.y, pad) && !lockedCoverAt(cx, cy, hitLayerIndex(st)) &&
                !coveredByOpaqueFrame(st, false, w)) {   // 手前の不透明なフレームに隠れた所でも（spec 20261212-1730 D5）
                return { item: st.id, anchor: M.anchorAt(st, w.x, w.y), point: null, el: S.itemCache[st.id] ? S.itemCache[st.id].el : null };
            }
        }
        // item の上（もう片方の端の item — 線にならない）では線に付けない（図形が先）
        var hit = !it && opts && !opts.alt ? lineTargetAt(w, opts) : null;
        // spec 20261211-1925-canvas-line-bend-points D6: 相手の線の端に付けた端は end（相手の線のその端が動けば一緒に動く — 正典 settleLineEnds）
        if (hit) { return { item: null, anchor: null, point: { x: hit.x, y: hit.y }, on: hit.end ? { edge: hit.edge, t: hit.t, end: true } : { edge: hit.edge, t: hit.t }, el: null, line: hit }; }
        return { item: null, anchor: null, point: at ? { x: at.x, y: at.y } : { x: Math.round(w.x), y: Math.round(w.y) }, el: null };
    }

    /**
     * spec 20261211-1333-canvas-line-to-line D2: 吸い付く先の候補の線（線を引く・端の丸のドラッグを始めたときに 1 度 — その間 doc は変わらない）:
     * 見えていて選べるレイヤーの線（canPick — 非表示のレイヤーの線は形が無い・ロックのレイヤーの線は選べない）の形と範囲
     */
    function lineSnapCache() {
        var geoms = R.edgeGeometries(S.doc), info = M.layerInfo(S.doc), list = [];
        S.doc.edges.forEach(function (e) {
            var g = e ? geoms[e.id] : null;
            if (!g || !canPick(info, e)) { return; }
            list.push({ id: String(e.id), geo: g, bounds: M.edgeBounds(g), layerIndex: M.layerIndexOf(info, e) });
        });
        return { list: list };
    }

    /**
     * spec 20261211-1333-canvas-line-to-line D2: world の点 w の近くの線に付く所 { edge, t, x, y, dist }（無ければ null）。候補は opts.cache
     * （lineSnapCache — 無ければ今の doc から）のうち opts.exclude（端を動かしている線と、それに — 間を挟んでも — 付いている線: 付けると輪に
     * なる）でないもの。いちばん近い所が画面で LINE_SNAP_PX 以内の、いちばん近い線（形の上のいちばん近い所 — 正典 CanvasModel.edgeShapeNearest）。
     * opts.ray（Shift — { ref }: もう片方の端の基準の点。w = 角度をそろえた点）: ref から w の向きの半直線と線の交わる所（edgeShapeRayHits）の
     * うち、w から画面で LINE_SNAP_PX 以内のもの（無ければ付けない — 角度が先）。付く所の上にロックの item が描かれていれば付けない（lockedCoverAt）
     */
    function lineTargetAt(w, opts) {
        var cache = opts.cache || lineSnapCache(), tol = LINE_SNAP_PX / S.view.scale, best = null;
        var ref = opts.ray && opts.ray.ref ? opts.ray.ref : null, ux = ref ? w.x - ref.x : 0, uy = ref ? w.y - ref.y : 0;
        if (ref && !(ux * ux + uy * uy > 1e-12)) { return null; }
        cache.list.forEach(function (c) {
            if (opts.exclude && opts.exclude[c.id]) { return; }
            var b = c.bounds;
            if (!b || w.x < b.minX - tol || w.x > b.maxX + tol || w.y < b.minY - tol || w.y > b.maxY + tol) { return; }
            var h = null;
            if (ref) {
                // spec 20261211-1925-canvas-line-bend-points D6: Shift は角度が先（丸めない）— 交わる所がちょうど相手の線の端なら端に付けた端
                M.edgeShapeRayHits(c.geo, ref.x, ref.y, ux, uy).forEach(function (r) {
                    var dd = Math.sqrt((r.x - w.x) * (r.x - w.x) + (r.y - w.y) * (r.y - w.y));
                    if (dd <= tol && (!h || dd < h.dist)) { h = { t: r.t, x: r.x, y: r.y, dist: dd, end: r.t === 0 || r.t === 1 }; }
                });
            } else {
                var q = M.edgeShapeNearest(c.geo, w.x, w.y);
                if (q && q.dist <= tol) { h = q; }
                // spec 20261211-1925-canvas-line-bend-points D6（spec 20261211-1333-canvas-line-to-line の問い (a)）: 相手の線の端（始点・終点）の近く
                // （画面で LINE_SNAP_PX 以内）なら、その端に付ける（t を 0 / 1 に丸め、端に付けた印 — 相手の線のその端が動けば一緒に動く）
                [[0, c.geo.x1, c.geo.y1], [1, c.geo.x2, c.geo.y2]].forEach(function (k) {
                    var de = Math.sqrt((k[1] - w.x) * (k[1] - w.x) + (k[2] - w.y) * (k[2] - w.y));
                    if (de <= tol && (!h || !h.end || de < h.dist)) { h = { t: k[0], x: k[1], y: k[2], dist: de, end: true }; }
                });
            }
            if (h && (!best || h.dist < best.dist)) { best = { edge: c.id, t: h.t, x: h.x, y: h.y, dist: h.dist, layerIndex: c.layerIndex, end: !!h.end }; }
        });
        if (!best) { return null; }
        var sc = toClient(best);
        // spec 20261212-1730-canvas-zorder-step-frame-fill D5: 手前の不透明なフレームに隠れた所の線にも付けない（見えていない）
        if (coveredByOpaqueFrame(M.findEdge(S.doc, best.edge), true, { x: best.x, y: best.y })) { return null; }
        return lockedCoverAt(sc.x, sc.y, best.layerIndex) ? null : best;
    }

    /** 形（正典 CanvasModel.edgePathPoints — 曲線は 16 に分ける）の長さ（world） */
    function lineLength(geo) {
        var pts = M.edgePathPoints(geo, 16), len = 0;
        for (var i = 0; i + 1 < pts.length; i++) { len += Math.sqrt(Math.pow(pts[i + 1].x - pts[i].x, 2) + Math.pow(pts[i + 1].y - pts[i].y, 2)); }
        return len;
    }

    /**
     * 線にならない線か（spec 20261207-1140-canvas-lines D4 / D5 — 線を引くモードで引かない・端の丸で付け替えない。押して離しただけの
     * クリックとして扱う）: 形が無い・長さが画面で MIN_LINE_PX 未満（揺れの線・矢じりの粒）・片方の端が付いた item の箱の中にもう片方の
     * 点の端がある（item から自分の中の点への線 — 中心向きなら長さ 0 になり、矢じりだけが item の上に残る。もう片方の端の item の上で
     * 離した端もこれ — 自分へのループは作らない）。e = doc の中の item を指す線（doc に入っていなくてもよい）
     */
    function degenerateLine(doc, e) {
        var geo = M.edgeGeometry(doc, e);
        if (!geo || lineLength(geo) < MIN_LINE_PX / S.view.scale) { return true; }
        return pointEndInsideOther(doc, e, 'from') || pointEndInsideOther(doc, e, 'to');
    }

    /**
     * 線 e の which の端が点で、もう片方の端が付いた item の見えている所（箱の中・縁を含む — 生存線は名前の箱と点線だけ: itemCoversPoint。
     * 点線から横へ出る短い線 — UML の lost / found のメッセージ — は線になる）にあるか
     */
    function pointEndInsideOther(doc, e, which) {
        if (!M.isPointEnd(e, which)) { return false; }
        var oid = e[which === 'from' ? 'to' : 'from'];
        var it = oid !== undefined && oid !== null && oid !== '' ? M.findItem(doc, String(oid)) : null;
        var p = e[which + 'Point'];
        return !!it && itemCoversPoint(it, p.x, p.y, 0);
    }

    /** 線の端の world の基準の点（付く位置・中心・点 — 仮の線の始まり） */
    function lineEndRef(end) {
        if (end.point) { return end.point; }
        var it = M.findItem(S.doc, end.item);
        if (!it) { return { x: 0, y: 0 }; }
        return end.anchor ? { x: it.x + end.anchor.x * it.w, y: it.y + end.anchor.y * it.h } : { x: it.x + it.w / 2, y: it.y + it.h / 2 };
    }

    /**
     * 端の丸のドラッグ（D5）: 今の点 (cx, cy) で離したときの線を、doc を変えずに写しで作る（離すまでの見た目・離したときの付け替え）。
     * 端は押した所から動いた分だけ動く（丸のどこを押したかのずれを持ち越す — 2026-12-17 ユーザー指摘: 前は押した所・元の端から 8px 離れるまで
     * 変えず、超えるとポインタの所へ飛んだ）。次のときは変えない（change: false — 元の端のまま）: 押した所へ戻した・viewport の外・ミニマップの上
     * （inCanvasArea）・線にならない（もう片方の端の item の上・その箱の中の点・短すぎる — degenerateLine）。元の端が付いていた item のすぐ外で離したら、その item に付いたまま（lineEndAt の stickId）。
     * shift（spec 20261208-1204-canvas-shift-straighten D3）: もう片方の端の基準の点（手動の線は隣の曲がり点 — 見えている端の区間の向こう: 正典
     * edgeEndNeighbor・spec 20261211-1925-canvas-line-bend-points D3）から見た角度を 0°・45°・90°… に吸い付けた点で離したのと同じ（押しただけの
     * 揺れはポインタのままで見る）。
     * spec 20261211-1333-canvas-line-to-line D2: 別の線の近く（Option を押していなければ）ならその線に付く（Shift なら角度をそろえた向きの
     * 直線と交わる所 — lineEndAt の opts）。この線と、この線に付いている線（間を挟んでも — d.exclude）には付けない（輪）。動かしている端に
     * 付いた線の端も付いていく（D3 — 押した時から決め直す: d.lineBase。写しの中で）
     * @returns {{ doc, end, change } | null} doc = 線だけ写して付け替えた中身（変えないときは S.doc）・end = lineEndAt の返り値
     */
    function edgeEndPreview(d, cx, cy, shift, alt) {
        var e = M.findEdge(S.doc, d.id);
        if (!e) { return null; }
        var keep = { doc: S.doc, end: null, change: false };
        var mdx = cx - d.sx, mdy = cy - d.sy;
        if (Math.abs(mdx) < 0.5 && Math.abs(mdy) < 0.5) { return keep; }   // 押した所へ戻した
        cx = d.ex + mdx;
        cy = d.ey + mdy;
        var ref = shift ? M.edgeEndNeighbor(S.doc, e, d.which) : null;
        var at = shift ? snapAngleWorld(ref, toWorld(cx, cy)) : null;
        if (at) { var ac = toClient(at); cx = ac.x; cy = ac.y; }
        if (!inCanvasArea(cx, cy)) { return keep; }
        var idOf = function (w) { var v = e[w]; return M.isPointEnd(e, w) || v === undefined || v === null || v === '' ? null : String(v); };
        var end = lineEndAt(cx, cy, idOf(d.which === 'from' ? 'to' : 'from'), idOf(d.which), at,
            { alt: !!alt, exclude: d.exclude, ray: at ? { ref: ref } : null, cache: d.snap });
        // 写し: この線と、線に付く端を持つ線（決め直すと割合が変わる・外れる — この線に付いた線だけでなく、束のずらしが変わった線に間を挟んで
        // 付いた線も）を写す（ほかは doc のまま — 描くだけ。離すまで S.doc を変えない — 2026-12-11 レビュー: 写さない線の割合を undo の外で
        // 書き換えていた）
        var tmp = { version: S.doc.version, id: S.doc.id, items: S.doc.items, layers: S.doc.layers,
            // 曲がり点を持つ線も写す（spec 20261211-1925-canvas-line-bend-points D4 — 決め直しが点を書くかもしれない）
            edges: S.doc.edges.map(function (x) { return x && (x.id === d.id || x.fromOn !== undefined || x.toOn !== undefined || Array.isArray(x.points)) ? M.clone(x) : x; }) };
        var ne = M.setEdgeEnd(tmp, d.id, d.which, end.on ? { on: end.on } : end.item ? { item: end.item, anchor: end.anchor } : { point: end.point });
        if (!ne || degenerateLine(tmp, ne)) { return keep; }
        if (d.lineBase) { var kp = {}; kp[d.id] = {}; kp[d.id][d.which] = true; M.settleLineEnds(tmp, d.lineBase, { restart: true, keep: kp }); }
        return { doc: tmp, end: end, change: true };
    }

    // setPointerCapture は使わない（capture すると click / dblclick の target が viewport に
    // 付け替わり、item のダブルクリックが「空いた所」に見える）。move / up は window で受ける
    function capture() { /* noop */ }

    function onPointerMove(e) {
        var d = S.drag;
        if (!d) { return; }
        if (d.mode === 'pan') {
            S.view.x = d.vx + (e.clientX - d.sx);
            S.view.y = d.vy + (e.clientY - d.sy);
            applyView();
        } else if (d.mode === 'move') {
            d.lastX = e.clientX;   // Shift を押した・離したときに置き直す所（refreshShiftDrag）
            d.lastY = e.clientY;
            var mdx = e.clientX - d.sx, mdy = e.clientY - d.sy;
            if (!d.started) {
                if (Math.abs(mdx) < d.threshold && Math.abs(mdy) < d.threshold) { return; }
                d.started = true;
                d.before = snapshot();
                // spec 20261211-1333-canvas-line-to-line D3 / D4: 動かし始めたときの線に付いた端（動かすたびにここから決め直す — 積もらない）
                d.lineBase = M.captureLineEnds(S.doc);
                updateFloatPanel();   // 動かしている間は浮くパネルを隠す（round2 D14 — 離した render で戻る）
            }
            var dx = Math.round(mdx / S.view.scale), dy = Math.round(mdy / S.view.scale), guides = null;
            // spec 20261208-1204-canvas-shift-straighten D1 / D2: Shift を押している間は、押した item の線が水平 / 垂直になる所へ（線が無ければ
            // 横だけ / 縦だけ）。離すとポインタのまま（今までどおり）
            if (e.shiftKey) {
                var sm = shiftMoveDelta(d, dx, dy, mdx, mdy);
                dx = sm.dx;
                dy = sm.dy;
                guides = sm.guides;
            } else {
                d.lockAxis = null;
            }
            // 正典 CanvasModel.dragMoveTo（spec 20261215-1541-mcp-canvas-write D1）: item は押した時の位置から、実行中の箱 1 つだけなら点線に吸い付く
            // （D4 — 離した所がそのまま置く所）。線の点の端（spec 20261207-1140-canvas-lines: 線ごと動かす）も押した時の位置から（Shift で吸い付けた
            // 端数の分も積もらない）。spec 20261211-1333-canvas-line-to-line: 動かした線の線に付いた端は相手の線に沿って滑り（D4）、ほかの線に付いた端は
            // 相手の線の両端の動きで決め直す（D3）— どちらも動かし始めたときから
            var moved = M.dragMoveTo(S.doc, d, dx, dy, { snapTol: activationSnapTol() });
            if (d.snapAct) {
                // 生存線の点線に吸い付いて横へずれたら、縦にそろえた補助線は出さない（そろっていない）
                var sa = guides && guides.x !== null ? M.findItem(S.doc, d.snapAct) : null;
                if (sa && d.orig[sa.id] && sa.x !== d.orig[sa.id].x + dx) { guides.x = null; }
            }
            renderPositions(moved);
            showSnapGuides(guides);
        } else if (d.mode === 'resize') {
            var rdx = (e.clientX - d.sx) / S.view.scale, rdy = (e.clientY - d.sy) / S.view.scale;
            // ハンドルの箱は正典 CanvasModel.dragResizeBox（動かす辺だけ・最小の大きさ 20 — 小さい形（同期バー・実行中の箱 — spec 20261207-1142-canvas-shapes-uml）
            // は今の大きさより小さくしない範囲で（20px に跳ねない）・整数に丸める。MCP の resize も同じ最小の大きさと丸め — fitResizeBox）
            var box = M.dragResizeBox(d.orig, d.dir, rdx, rdy);
            var one = {}; one[d.id] = true;
            // 正典 CanvasModel.resizeTo（spec 20261215-1541-mcp-canvas-write D1 — MCP の resize も同じ関数）: 生存線（D4）は点線の長さを 40〜20000px に
            // （上の端を動かすときは下の端をそのまま — keepBottom）、付いた線の端は world の同じ高さ・付いている実行中の箱は新しい点線の上（幅を変えて
            // 点線の x が動いても付いたまま）。点線に付いた実行中の箱（D4）は真ん中の x を点線のまま（幅は左右に同じだけ — 横にぶれても生存線から
            // 外れない。幅が変わらない間は x も元のまま）。spec 20261211-1333-canvas-line-to-line D3: 大きさを変えた item に付いた線の端が動いた — その線に
            // 付いた端を決め直す（変え始めたときから）
            M.resizeTo(S.doc, d, box, { keepBottom: d.dir.indexOf('n') >= 0 });
            if (d.ends) { (d.acts || []).forEach(function (aid) { one[aid] = true; }); }
            renderPositions(one);
        } else if (d.mode === 'connect') {
            var from = M.findItem(S.doc, d.from);
            if (!from) { return; }
            if (!d.moved && (Math.abs(e.clientX - d.sx) >= DRAG_THRESHOLD || Math.abs(e.clientY - d.sy) >= DRAG_THRESHOLD)) {
                d.moved = true;
                updateFloatPanel();   // 矢印を引いている間は浮くパネルを隠す（round2 D14）
            }
            d.lastX = e.clientX;   // Option を押した・離したときに置き直す所（refreshShiftDrag）
            d.lastY = e.clientY;
            // ミニマップの下・viewport の外の item（見えない）には印を付けない・つながない（inCanvasArea — 線を引く・端の丸と同じ）
            var cin = inCanvasArea(e.clientX, e.clientY), cit = cin ? connectTargetAt(e.clientX, e.clientY, d.from) : null;
            // spec 20261211-1333-canvas-line-to-line D2: item の上でなければ、別の線の近く（Option を押していなければ）ならその線に付く（強調と丸。
            // 仮の線もその所まで — connectLineTarget）
            var clt = cin && !cit ? connectLineTarget(d, from, e.clientX, e.clientY, e.altKey) : null;
            drawTempLine(from, clt ? { x: clt.x, y: clt.y } : toWorld(e.clientX, e.clientY));
            markConnectTarget(cit, clt);
        } else if (d.mode === 'line' || d.mode === 'edge-end') {
            // spec 20261207-1140-canvas-lines D4 / D5: 線を引く・端の丸を動かす（離す所の item に印 — その item に付く）。端の丸は押した所から
            // 画面で EDGE_END_DRAG_THRESHOLD 離れるまでは何もしない（押しただけの揺れ・縁の上の丸を掴んだ手元で付き方を変えない）
            d.lastX = e.clientX;   // Shift を押した・離したときに引き直す所（refreshShiftDrag）
            d.lastY = e.clientY;
            if (!d.moved) {
                var ddx = e.clientX - d.sx, ddy = e.clientY - d.sy;
                if (d.mode === 'edge-end' ? Math.sqrt(ddx * ddx + ddy * ddy) < EDGE_END_DRAG_THRESHOLD
                    : (Math.abs(ddx) < DRAG_THRESHOLD && Math.abs(ddy) < DRAG_THRESHOLD)) { return; }
                d.moved = true;
                updateFloatPanel();   // 引いている間は浮くパネルを隠す（round2 D14）
            }
            if (d.mode === 'line') {
                // spec 20261208-1204-canvas-shift-straighten D3: Shift なら始点から見た角度を 0°・45°・90°… に（lineDragPoint）
                var lp = lineDragPoint(d, e.clientX, e.clientY, e.shiftKey);
                // viewport の外・ミニマップの上では引かない（離しても作らない — finishLineDrag）: 仮の線と印を消す
                if (!inCanvasArea(lp.cx, lp.cy)) { S.dom.tempLine.setAttribute('d', ''); markConnectTarget(null); return; }
                // spec 20261211-1333-canvas-line-to-line D2: 別の線の近くならその線に付く（強調と丸。仮の線もその所まで）
                var en = lineDragEnd(d, lp, e.altKey);
                drawTempSegment(lineEndRef(d.start), en.on ? en.point : (lp.at || toWorld(e.clientX, e.clientY)));
                markConnectTarget(en.el, en.line);
            } else {
                // 離したときの形（変えないときは今の形 — edgeEndPreview。Shift なら角度を吸い付けた形 — D3）
                var pv = edgeEndPreview(d, e.clientX, e.clientY, e.shiftKey, e.altKey);
                if (!pv) { return; }
                var pc = ctx();
                drawEdges(pv.doc, pc);
                // spec 20261211-1333-canvas-line-to-line D2 / D6: 線に付く所の丸を隠さない — 動かしている端の丸は、線に吸い付いている間は出さない
                // （丸の上に重なる — 2026-12-11 レビュー）
                if (pv.change && pv.end && pv.end.line) { pc.hideEdgeEnd = { id: d.id, which: d.which }; }
                R.renderSelectionOverlay(S.dom.overlay, pv.doc, pc);
                markConnectTarget(pv.change ? pv.end.el : null, pv.change ? pv.end.line : null);
            }
        } else if (d.mode === 'bend') {
            // spec 20261211-1925-canvas-line-bend-points D3: 曲がり点・区間のドラッグ — 押した所から DRAG_THRESHOLD 動くまでは何もしない。
            // 離すまでは写しで描く（区間の青い点は出さない — 動かしている形に合わせて離した後に出し直す）
            d.lastX = e.clientX;   // Shift を押した・離したときに置き直す所（refreshShiftDrag）
            d.lastY = e.clientY;
            if (!d.moved) {
                if (Math.abs(e.clientX - d.sx) < DRAG_THRESHOLD && Math.abs(e.clientY - d.sy) < DRAG_THRESHOLD) { return; }
                d.moved = true;
                updateFloatPanel();   // 動かしている間は浮くパネルを隠す（round2 D14）
            }
            var bdoc = bendPreviewDoc(d, e.clientX, e.clientY, e.shiftKey);
            if (!bdoc) { return; }
            var bc = ctx();
            bc.hideBendMids = true;
            drawEdges(bdoc, bc);
            R.renderSelectionOverlay(S.dom.overlay, bdoc, bc);
        } else if (d.mode === 'rubber') {
            var r = viewportRect();
            var x1 = Math.min(d.sx, e.clientX) - r.left, y1 = Math.min(d.sy, e.clientY) - r.top;
            var rb = S.dom.rubber;
            rb.hidden = false;
            rb.style.left = x1 + 'px';
            rb.style.top = y1 + 'px';
            rb.style.width = Math.abs(e.clientX - d.sx) + 'px';
            rb.style.height = Math.abs(e.clientY - d.sy) + 'px';
            var w2 = toWorld(e.clientX, e.clientY);
            var rect = { x: d.wx, y: d.wy, w: w2.x - d.wx, h: w2.y - d.wy };
            // 非表示・ロックのレイヤーのものは入れない（spec 20261207-1141-canvas-layers D4 / D5 — pickableIds）。押した所を囲むフレームも
            // 入れない（Option で押したフレームの中の範囲選択 — spec 20261211-0014-canvas-frame-click-select D1 の改め: d.within）
            var hit = pickableIds(M.itemsInRect(S.doc, rect, false), false).filter(function (id) { return !(d.within && d.within[id]); });
            S.selected = Object.assign({}, d.base);
            hit.forEach(function (id) { S.selected[id] = true; });
            // 点の端を持つ線は全体が入ると選ぶ（両端とも item に付いた線は今までどおり選ばない）。形は範囲選択の間変わらない — 1 度だけ求める
            // （見えている線の形 — 非表示のレイヤーの線は形が無いので入らない）
            if (!d.geoms) { d.geoms = R.edgeGeometries(S.doc); }
            S.selectedEdges = Object.assign({}, d.baseEdges || {});
            pickableIds(M.freeEdgesInRect(S.doc, rect, d.geoms), true).forEach(function (id) { S.selectedEdges[id] = true; });
            renderSelectionClasses();
        }
    }

    /**
     * 画面の点 (cx, cy) でつなぐ先の item の要素（青丸・線を引く・端の丸 — 印もこれに付ける）。fromId の item は飛ばす。無ければ null。
     * 非表示・ロックのレイヤーの item はつなぐ先にしない。その上にロックの item が描かれている所（ロックの item はポインタを受けないので
     * 下の item に当たる）もつながない — 見えているのはロックの item（線の端は点になる。spec 20261207-1141-canvas-layers D5 — lockedCoverAt）。
     * 手前の不透明なフレームに隠れた item にもつながない（spec 20261212-1730-canvas-zorder-step-frame-fill D5 — visibleItemEl）
     */
    function connectTargetAt(cx, cy, fromId) {
        var list = document.elementsFromPoint ? document.elementsFromPoint(cx, cy) : [document.elementFromPoint(cx, cy)];
        for (var i = 0; i < list.length; i++) {
            var n = itemElFrom(list[i]);
            // 非表示・ロックのレイヤーの item（ポインタも受けないが、念のため印でも見る）
            if (n && n.getAttribute('data-id') !== fromId && !n.classList.contains('canvas-item--locked') && !n.classList.contains('canvas-item--hidden')) {
                // 生存線の点線の当たる所の下の実行中の箱（メッセージは箱に付ける — spec 20261207-1142-canvas-shapes-uml D4）
                n = itemElAt(list[i], cx, cy, fromId);
                return lockedCoverAt(cx, cy, hitLayerIndex(M.findItem(S.doc, n.getAttribute('data-id')))) ? null : visibleItemEl(n, cx, cy);
            }
        }
        return null;
    }

    /**
     * つなぐ先の印: n = 付く item の要素（無ければ null）。line = 付く線の所（spec 20261211-1333-canvas-line-to-line D2 / D6 — lineTargetAt の
     * { edge, x, y }）: その線を強調し、付く所に小さな丸（近づけている間だけ — つないだ所に印は残さない）。どちらも null で消す
     */
    function markConnectTarget(n, line) {
        var prev = S.dom.itemsLayer.querySelectorAll('.canvas-item--connect-target');
        for (var i = 0; i < prev.length; i++) { if (prev[i] !== n) { prev[i].classList.remove('canvas-item--connect-target'); } }
        if (n) { n.classList.add('canvas-item--connect-target'); }
        var g0 = S.dom.edgeLayers[0] && S.dom.edgeLayers[0].group;
        var gEl = line ? R.edgeElementOf(g0, line.edge) : null;
        var prevE = S.dom.world.querySelectorAll('.canvas-edge--connect-target');
        for (var j = 0; j < prevE.length; j++) { if (prevE[j] !== gEl) { prevE[j].classList.remove('canvas-edge--connect-target'); } }
        if (gEl) { gEl.classList.add('canvas-edge--connect-target'); }
        var dot = S.dom.lineSnapDot;
        if (!dot) { return; }
        if (!line) { if (dot.getAttribute('display') !== 'none') { dot.setAttribute('display', 'none'); } return; }
        dot.setAttribute('cx', String(line.x));
        dot.setAttribute('cy', String(line.y));
        dot.setAttribute('r', String(LINE_SNAP_DOT_PX / S.view.scale));
        dot.removeAttribute('display');
    }

    function onPointerUp(e) {
        var d = S.drag;
        S.drag = null;
        S.dom.root.classList.remove('canvas-root--panning');
        if (S.snapGuides) { showSnapGuides(null); }   // Shift で吸い付いていた補助線を消す（spec 20261208-1204-canvas-shift-straighten D1）
        if (!d) { return; }
        if (d.mode === 'move' && d.started) {
            finishDirectChange(d.before);
        } else if (d.mode === 'move' && d.clickEdge) {
            setSelection([], [d.clickEdge]);   // 選んでいる線を押して動かさずに離した: その線だけを選ぶ（今までのクリック）
        } else if (d.mode === 'move' && (d.shiftOff || d.shiftOffEdge)) {
            // 選んでいたものを Shift で押して動かさずに離した: それを外す（今までの Shift+クリック — spec 20261208-1204-canvas-shift-straighten D4）
            if (d.shiftOff) { delete S.selected[d.shiftOff]; }
            if (d.shiftOffEdge) { delete S.selectedEdges[d.shiftOffEdge]; }
            renderSelectionClasses();
        } else if (d.mode === 'line') {
            finishLineDrag(d, e);
        } else if (d.mode === 'edge-end') {
            finishEdgeEndDrag(d, e);
        } else if (d.mode === 'bend') {
            finishBendDrag(d, e);   // spec 20261211-1925-canvas-line-bend-points D3（1 回の undo）
        } else if (d.mode === 'resize') {
            finishDirectChange(d.before);
        } else if (d.mode === 'connect') {
            S.dom.tempLine.setAttribute('d', '');
            markConnectTarget(null);
            var clicked = !d.moved && Math.abs(e.clientX - d.sx) < DRAG_THRESHOLD && Math.abs(e.clientY - d.sy) < DRAG_THRESHOLD;
            if (clicked) {
                // round2 D13: 青丸をクリックしただけ — その向きに足すものの候補を青丸の横に出す（選ぶと Cmd+矢印と同じ置き方・つなぎ方。
                // 青丸の下に別の item があってもつながない。pointercancel では出さない）
                if (e.type === 'pointerup' && HANDLE_DIRS[d.side]) {
                    openDirectionMenu(d.from, HANDLE_DIRS[d.side], null, { rect: d.handleRect, side: d.side });
                }
            } else {
                var target = inCanvasArea(e.clientX, e.clientY) ? connectTargetAt(e.clientX, e.clientY, d.from) : null;
                var fromIt = M.findItem(S.doc, d.from);
                // spec 20261211-1333-canvas-line-to-line D2: item の上でなく線の近くで離した — その線に付けて引く（item の上で離したときと同じく
                // 候補は出さない。1 回の undo。Option を押していれば線には付けない — 今までどおり候補）
                var lineHit = !target && fromIt && e.type === 'pointerup' && inCanvasArea(e.clientX, e.clientY) ? connectLineTarget(d, fromIt, e.clientX, e.clientY, e.altKey) : null;
                if (target) {
                    var to = target.getAttribute('data-id'), at = toWorld(e.clientX, e.clientY);
                    // 生存線へは離した高さに付く（spec 20261207-1142-canvas-shapes-uml D4 — ほかは今までどおり中心どうし）
                    var edge = change(function () { return M.addEdge(S.doc, d.from, to, lifelineAnchors(M.findItem(S.doc, d.from), M.findItem(S.doc, to), at)); });
                    if (edge) { setSelection([], [edge.id]); }
                } else if (lineHit) {
                    var lineEdge = change(function () {
                        var lf = M.findItem(S.doc, d.from);
                        if (!lf) { return null; }
                        // 元が生存線なら付く所の高さの点線から（候補の「線だけ」と同じ — lifelineAnchors）
                        var lprops = lifelineAnchors(lf, null, { x: lineHit.x, y: lineHit.y });
                        lprops.toOn = lineHit.end ? { edge: lineHit.edge, t: lineHit.t, end: true } : { edge: lineHit.edge, t: lineHit.t };   // D6 の端の印も
                        lprops.toPoint = { x: lineHit.x, y: lineHit.y };
                        return M.addEdge(S.doc, d.from, null, lprops);
                    });
                    if (lineEdge) { setSelection([], [lineEdge.id]); }
                } else if (e.type === 'pointerup' && connectMenuAllowedAt(d, e.clientX, e.clientY)) {
                    // 何もない所で離した: そこに作るものの候補を出す（選ぶまで何も作らない。仮の線は出したまま）
                    openConnectMenu(d.from, e.clientX, e.clientY);
                }
            }
        } else if (d.mode === 'rubber') {
            S.dom.rubber.hidden = true;
            updateToolbar();
        }
        updateFloatPanel();   // ドラッグ・範囲選択の後に浮くパネルを戻す（round2 D14）
        scheduleExternalApply(0);   // 動かしている間に来た外の変更を出す（保存待ちならその後 — spec 20261215-1541-mcp-canvas-write D4）
    }

    /**
     * 線を引くモードで離した（spec 20261207-1140-canvas-lines D4）: 押した所から離した所へ線を引く（1 回の undo）。始点・終点が item の
     * 上なら付く（lineEndAt）。動かしていない（クリック）・pointercancel・viewport の外 / ミニマップの上で離した（inCanvasArea — 見えない
     * 所に端を作らない）・線にならない（短すぎる揺れの線・item から自分の箱の中の点へ — degenerateLine。クリックと同じ）ときは引かない。
     * 引いた線を選ぶ（モードは続く）
     */
    function finishLineDrag(d, e) {
        S.dom.tempLine.setAttribute('d', '');
        markConnectTarget(null);
        if (!d.moved || e.type !== 'pointerup') { return; }
        // spec 20261208-1204-canvas-shift-straighten D3: Shift で離したら、始点から見た角度を 0°・45°・90°… に吸い付けた点で離したのと同じ
        var lp = lineDragPoint(d, e.clientX, e.clientY, e.shiftKey);
        if (!inCanvasArea(lp.cx, lp.cy)) { return; }
        // spec 20261211-1333-canvas-line-to-line D2: 始点・終点が線の近くならその線に付く（fromOn / toOn — 正典 CanvasModel.addEdge が点も書く）
        var st = d.start, en = lineDragEnd(d, lp, e.altKey);
        var props = { fromAnchor: st.anchor, fromPoint: st.point, fromOn: st.on || null, toAnchor: en.anchor, toPoint: en.point, toOn: en.on || null };
        if (degenerateLine(S.doc, M.createEdge(st.item, en.item, props))) { return; }
        var edge = change(function () { return M.addEdge(S.doc, st.item, en.item, props); });
        if (edge) { setSelection([], [edge.id]); }
    }

    /**
     * 線を引くモードの今の終点（lineEndAt — 始点の item には付けない。spec 20261211-1333-canvas-line-to-line D2: 線の近くならその線に — Shift
     * なら始点から角度をそろえた向きの直線が線と交わる所・Option なら線には付けない）。lp = lineDragPoint
     */
    function lineDragEnd(d, lp, alt) {
        return lineEndAt(lp.cx, lp.cy, d.start.item, undefined, lp.at, { alt: !!alt, ray: lp.at ? { ref: lineEndRef(d.start) } : null, cache: d.snap });
    }

    /**
     * 青丸のドラッグ（'connect'）の線に付く所（spec 20261211-1333-canvas-line-to-line D2 — 線を引くモード・端の丸と同じ lineTargetAt）: 画面の点
     * (cx, cy) の近くの線に付く所 { edge, t, x, y } か null。Option を押している・付く所が元の item の見えている所の上（item から自分の中への
     * 線になる — degenerateLine と同じ）なら付けない。item の上かは呼ぶ側が先に見る（図形が先）
     */
    function connectLineTarget(d, from, cx, cy, alt) {
        if (alt || !from) { return null; }
        var hit = lineTargetAt(toWorld(cx, cy), { cache: d.snap });
        return hit && !itemCoversPoint(from, hit.x, hit.y, 0) ? hit : null;
    }

    /**
     * 端の丸を離した（D5）: item の上なら付け直し（離した所の割合 — 中心の近くは中心）、何も無い所なら引きはがし（その場の点）。
     * 1 回の undo。線は選んだまま。変えないとき（押しただけ・元の所・外・もう片方の端の item の上など — edgeEndPreview の change: false）は
     * 描き直すだけ
     */
    function finishEdgeEndDrag(d, e) {
        markConnectTarget(null);
        if (!d.moved || e.type !== 'pointerup') { render(); return; }
        // Shift = 角度を吸い付けた点（spec 20261208-1204-canvas-shift-straighten D3）・線の近く = その線に（spec 20261211-1333-canvas-line-to-line D2）
        var pv = edgeEndPreview(d, e.clientX, e.clientY, e.shiftKey, e.altKey);
        if (!pv || !pv.change) { render(); return; }
        change(function () {
            var en = pv.end;
            return M.setEdgeEnd(S.doc, d.id, d.which, en.on ? { on: en.on } : en.item ? { item: en.item, anchor: en.anchor } : { point: en.point });
        });
    }

    // ── 曲がり点のドラッグ（spec 20261211-1925-canvas-line-bend-points D3 — 形は正典 CanvasModel.setEdgePoints / elbowSegmentPoints）──
    //   白い丸 = その点を動かす（'move'）・直線 / 曲線の青い点 = そこに点を足して動かす（'insert'）・直角の線の青い点 = その区間を平行に動かす
    //   （'segment' — 隣の区間が伸び縮みする。端に付いた区間は端の近くに段を足す）。離すまでは写しで描くだけ（S.doc を変えない — Esc で
    //   元のまま）、離すと 1 回の操作・1 回の undo（change — 線に付いた線は割合のまま形に付いていく）。Shift = 動かす点を隣の点（端は端の
    //   基準の点 — 正典 edgeEndRefs）から 0°・45°・90° にそろえる（近いほうの隣 — snapAngleWorld）。押しただけ（DRAG_THRESHOLD 未満）は何も
    //   変えず描き直さない（ダブルクリックの 2 回目が同じ丸に当たる — onDblClick で点を消す）

    /** 白い丸・青い点（el）を押した: 曲がり点のドラッグを始める（手動の線でなければ false — いつもどおり） */
    function startBendDrag(e, el) {
        var id = el.getAttribute('data-edge-id'), ed = id !== null ? M.findEdge(S.doc, id) : null;
        if (!ed || !M.isManualEdge(ed)) { return false; }
        var geo = R.edgeGeometries(S.doc)[ed.id];
        if (!geo) { return false; }
        e.preventDefault();
        var mid = el.classList.contains('canvas-edge-bend-mid');
        var kind = !mid ? 'move' : (M.edgeRoute(ed) === 'elbow' ? 'segment' : 'insert');
        var refs = M.edgeEndRefs(S.doc, ed);
        S.drag = {
            mode: 'bend', id: String(ed.id), kind: kind, index: Number(el.getAttribute('data-index')), sx: e.clientX, sy: e.clientY, moved: false,
            start: toWorld(e.clientX, e.clientY),
            // 点の写し（この版が知らない欄も — 正典 setEdgePoints が残す。動かす点は x・y だけ変える: bendDragPoints）
            points: (Array.isArray(ed.points) ? ed.points : []).map(function (p) { var o = M.clone(p); o.x = Number(p.x); o.y = Number(p.y); return o; }),
            path: geo.kind === 'poly' && Array.isArray(geo.pts) ? geo.pts.map(function (p) { return { x: p.x, y: p.y }; }) : [{ x: geo.x1, y: geo.y1 }, { x: geo.x2, y: geo.y2 }],
            ends: { from: refs.from || { x: geo.x1, y: geo.y1 }, to: refs.to || { x: geo.x2, y: geo.y2 } }
        };
        return true;
    }

    /** 曲がり点のドラッグの今の点の並び（画面の点 (cx, cy) で離したときの points — 区間が無ければ null） */
    function bendDragPoints(d, cx, cy, shift) {
        var w = toWorld(cx, cy);
        if (d.kind === 'segment') { return M.elbowSegmentPoints(d.path, d.index, Math.round(w.x - d.start.x), Math.round(w.y - d.start.y)); }
        var pts = d.points.slice(), n = pts.length;
        if (!(d.index >= 0 && (d.kind === 'insert' ? d.index <= n : d.index < n))) { return null; }
        // 「端・点…・端」の並び（0 = 始点の側の端・n + 1 = 終点の側の端）。足す点は区間 index（index と index + 1 の間）、動かす点は index + 1 番目
        var node = function (k) { return k <= 0 ? d.ends.from : (k > n ? d.ends.to : pts[k - 1]); };
        var prev = node(d.index), next = node(d.index + (d.kind === 'insert' ? 1 : 2));
        var p = M.roundPoint(w);   // 整数の点（正典 — MCP の bend の点も同じ丸め）
        if (shift) {
            var a = snapAngleWorld(prev, w), b = snapAngleWorld(next, w);
            var da = a ? Math.hypot(a.x - w.x, a.y - w.y) : Infinity, db = b ? Math.hypot(b.x - w.x, b.y - w.y) : Infinity;
            if (a || b) { p = da <= db ? a : b; }
        }
        if (d.kind === 'insert') { pts.splice(d.index, 0, p); } else { pts[d.index] = Object.assign({}, pts[d.index], p); }
        return pts;
    }

    /**
     * 離すまでの見た目: 線だけ写して点を変えた中身（S.doc は変えない）。区間が無ければ null。直角の線の区間を区間に沿ってだけ動かしている間
     * （形は変わらない — 正典 elbowSegmentPoints が null）は今の中身のまま
     */
    function bendPreviewDoc(d, cx, cy, shift) {
        var pts = bendDragPoints(d, cx, cy, shift);
        if (!pts) { return d.kind === 'segment' ? S.doc : null; }
        var tmp = { version: S.doc.version, id: S.doc.id, items: S.doc.items, layers: S.doc.layers,
            edges: S.doc.edges.map(function (x) { return x && String(x.id) === d.id ? M.clone(x) : x; }) };
        return M.setEdgePoints(tmp, d.id, pts) ? tmp : null;
    }

    /**
     * 曲がり点を離した: 動かしていれば 1 回の操作で点を変える（1 回の undo）。押しただけ・pointercancel・直角の線の区間を区間に沿ってだけ動かした
     * （形が変わらない — 2026-12-11 レビュー: 角を焼き込む・同じ点を足す 1 歩を積んでいた）ときは何も変えない
     */
    function finishBendDrag(d, e) {
        if (!d.moved) { return; }   // 押しただけ — 描き直さない（ダブルクリックの 2 回目が同じ丸に当たる）
        if (e.type !== 'pointerup') { render(); return; }
        var pts = bendDragPoints(d, e.clientX, e.clientY, e.shiftKey);
        if (!pts) { render(); return; }
        change(function () { return M.setEdgePoints(S.doc, d.id, pts); });
    }

    /**
     * 線を引くモード（spec 20261207-1140-canvas-lines D4 — ツールバーの「線」・L キー）を切り替える。読み取り専用では入らない。
     * やめるときに引いている途中の線は捨てる。モードの間は選んだ線の端の丸を出さない（入る・やめるときに出し直す — ctx().lineMode）
     */
    function setLineMode(on) {
        if (!S) { return; }
        on = !!on && !S.readOnly;
        if (!!S.lineMode === on) { return; }
        S.lineMode = on;
        if (S.dom && S.dom.root) { S.dom.root.classList.toggle('canvas-root--line-mode', on); }
        if (S.drag && (S.drag.mode === 'line' || (on && S.drag.mode === 'edge-end'))) {
            S.drag = null;
            S.dom.tempLine.setAttribute('d', '');
            markConnectTarget(null);
            drawEdges(S.doc);
        }
        if (S.dom && S.dom.overlay && S.doc) { R.renderSelectionOverlay(S.dom.overlay, S.doc, ctx()); }
        if (S.dom && S.dom.toolbar) { setToolPressed('line-tool', on ? 'true' : 'false'); }
        // モードの間は選んだまま書き始めない（受け口から root へ — 文字のキーは今までどおり。spec 20261208-1200-canvas-type-to-edit）
        if (S.dom && S.doc) { syncTypeReceiver(); }
    }

    /** ドラッグ中に直接書き換えた doc を 1 回の undo にまとめる */
    function finishDirectChange(before) {
        if (!before) { return; }
        var after = snapshot();
        if (after !== before) { pushUndo(before); scheduleSave(); }
        render();
    }

    function onDblClick(e) {
        if (S.editing && S.editing.el.contains(e.target)) { return; }
        // spec 20261211-1925-canvas-line-bend-points D3: 曲がり点の白い丸のダブルクリック = その点を消す（1 回の undo）。区間の青い点は何もしない
        var bpEl = e.target && e.target.closest ? e.target.closest('.canvas-edge-bend, .canvas-edge-bend-mid') : null;
        if (bpEl) {
            if (bpEl.classList.contains('canvas-edge-bend')) { deleteBendPoint(bpEl.getAttribute('data-edge-id'), Number(bpEl.getAttribute('data-index'))); }
            return;
        }
        // spec 20261211-1911-canvas-frame-style-icon-frame D3: フレームの角のアイコンは押してもフレームを選ぶだけ（ダブルクリックでも名前を書かない・
        // 付箋を作らない — 名前を書くのは名前のダブルクリック）
        if (e.target.closest && e.target.closest('.canvas-frame-badge')) { return; }
        var eg = e.target.closest && e.target.closest('.canvas-edge');
        // spec 20261207-1143-canvas-icon-libraries D6: アイコンの名前の上を通る線より名前（ダブルクリックで名前を書く）
        var labelItemEl = eg ? visibleItemEl(iconLabelElUnderEdge(e.clientX, e.clientY), e.clientX, e.clientY) : null;
        if (labelItemEl) { eg = null; }
        // spec 20261212-1730-canvas-zorder-step-frame-fill D5（2026-12-12 レビュー）: 手前の不透明なフレームに隠れた線・item には文字を書かない
        // （そこはそのフレームの中の何も無い所 — 付箋を作る）
        eg = visibleEdgeEl(eg, e.clientX, e.clientY);
        var itemEl = eg ? null : (labelItemEl || visibleItemEl(itemElAt(e.target, e.clientX, e.clientY, null), e.clientX, e.clientY));   // 生存線の点線の下の実行中の箱（D4）
        // spec 20261207-1141-canvas-layers D5: 当たったもの（ロックの item の下の item・線・何も無い所）の上にロックの item が描かれて
        // いれば何もしない — 見えているのはロックの item（文字を書かない・付箋を作らない。隠れた所に文字を打たせない）
        var hitObj = eg ? M.findEdge(S.doc, eg.getAttribute('data-edge-id')) : (itemEl ? M.findItem(S.doc, itemEl.getAttribute('data-id')) : null);
        if (lockedCoverAt(e.clientX, e.clientY, hitLayerIndex(hitObj))) { return; }
        if (eg) { startEdgeEdit(eg.getAttribute('data-edge-id')); return; }
        if (itemEl) {
            var it = M.findItem(S.doc, itemEl.getAttribute('data-id'));
            if (!it) { return; }
            if (it.type === 'link') { openLink(it.link, false); return; }
            if (it.type === 'file') { openFileCard(it); return; }   // round2 D3: host が files/ の中か確かめて開く
            // spec 20261207-1142-canvas-shapes-uml D3: クラスはダブルクリックした区画を書く
            var secEl = e.target.closest ? e.target.closest('.canvas-class-section') : null;
            startEdit(it.id, secEl ? Number(secEl.getAttribute('data-section')) : 0);
            return;
        }
        if (e.target.closest && (e.target.closest('.canvas-overlay .canvas-selection-box'))) { return; }
        // 線を引くモードの何も無い所・線の端の丸のダブルクリックは付箋を作らない（spec 20261207-1140-canvas-lines D4）
        if (S.readOnly || S.lineMode || (e.target.closest && e.target.closest('.canvas-edge-handle'))) { return; }
        var w = toWorld(e.clientX, e.clientY);
        var created = placeNewItem('sticky', {}, w);
        if (created) { startEdit(created.id); }
    }

    function onWheel(e) {
        e.preventDefault();
        // 動かすと候補・メニュー・ポップアップの下の点がずれる — 何も作らずに閉じる
        if (S.connectMenu || S.ctxMenu || S.linkPicker) { closePopups(); }
        var r = viewportRect();
        if (e.ctrlKey || e.metaKey) {
            // Mac のピンチは ctrlKey 付きの wheel。deltaY に比例した連続的な係数にする（mindmap と同じ考え方）
            var factor = Math.exp(-e.deltaY * 0.003);
            factor = Math.max(0.8, Math.min(1.25, factor));
            zoomAt(S.view.scale * factor, e.clientX - r.left, e.clientY - r.top);
            return;
        }
        var dx = e.deltaX, dy = e.deltaY;
        if (e.shiftKey && !dx) { dx = dy; dy = 0; }
        S.view.x -= dx;
        S.view.y -= dy;
        applyView();
    }

    // ── キーボード ──

    /** canvas が処理したキーは既定の動作も外の受け口（VS Code の webview の転送・Notes の document）も止める */
    function consumeKey(e) {
        e.preventDefault();
        e.stopPropagation();
    }

    function onKeyDown(e) {
        var mod = e.metaKey || e.ctrlKey;
        // 受け口に入る文字が修飾キーと一緒に押したキーのものか（Option+文字 — onTypeBeforeInput は書き始めない。spec 20261208-1200 D1）
        S.typeKeyMod = hasShortcutMod(e);
        // 動かしている・線を引いている途中に Shift を押した: その場で吸い付ける（spec 20261208-1204-canvas-shift-straighten — キーは外へ通す）
        if (e.key === 'Shift' || e.key === 'Alt') { refreshShiftDrag(e.shiftKey, e.altKey); }
        // 押している矢印（Cmd を押したまま 2 つの矢印 = 斜め — round2 D7）。押し続けの repeat の時刻は macOS の「押したまま」の根拠（arrowHeld）
        if (ARROW_DIRS[e.key]) {
            S.arrowsDown[e.key] = true;
            if (e.repeat) { S.arrowRepeatAt[e.key] = Date.now(); } else { delete S.arrowRepeatAt[e.key]; }
        }
        // 図形の一覧の見本をドラッグしている途中の Esc: 置かずにやめる（spec 20261207-1142-canvas-shapes-uml D2）
        if (e.key === 'Escape' && !(e.isComposing || e.keyCode === 229) && cancelPaletteDrag()) { consumeKey(e); return; }
        // ポップアップ・メニューが出ている間のキーはそれだけが受ける（false = 閉じたので、いつもどおり処理する）
        if (S.linkPicker && onLinkPickerKey(e)) { return; }
        if (S.ctxMenu && onContextMenuKey(e)) { return; }
        if (S.connectMenu && onConnectMenuKey(e)) { return; }
        // 浮くパネルの選択肢（色・線の種類など — マウスで開いて focus は canvas のまま）: Esc は選択肢だけを閉じる（選んだものは
        // 外さない — round2 D14。パネルの中に focus があるときの Esc は onFloatPanelKey）
        if (S.floatPop && e.key === 'Escape' && !S.editing && !(e.isComposing || e.keyCode === 229)) { consumeKey(e); closeFloatPop(false); return; }
        // レイヤーの一覧の中のキー（spec 20261207-1141-canvas-layers — 一覧が処理したキーは onLayersPanelKey が止める）: 残りのうち canvas が
        // 受けるのは undo / redo だけ（Delete・矢印・L・Space などを選んだ item に効かせない）。ほかは外へ通す（L-20261202-key-routing-across-panes）
        if (S.dom.layersPanel.contains(e.target)) {
            if (e.isComposing || e.keyCode === 229 || !(mod && !e.altKey && /^[zZyY]$/.test(e.key))) { return; }
        }
        // 図形の一覧の中のキー（spec 20261207-1142-canvas-shapes-uml D2 — 一覧が処理したキーは onShapesPanelKey が止める）も同じ: canvas が
        // 受けるのは undo / redo だけ（検索欄の文字の undo は検索欄のもの — onShapesPanelKey が止める）。ほかは外へ通す
        if (S.dom.shapesPanel.contains(e.target)) {
            if (e.isComposing || e.keyCode === 229 || !(mod && !e.altKey && /^[zZyY]$/.test(e.key))) { return; }
        }
        // ヘッダーの toolbar のボタンの上の Enter / Space はボタンを押すキー（ブラウザの既定の click）— canvas の操作にしない（2026-12-14:
        // 前は選んだ item を書き始め・パンになった。「書き出し」は onExportButtonKey が先に受ける）。ほかのキーは今までどおり canvas へ
        if ((e.key === 'Enter' || e.key === ' ') && !mod && !e.altKey && e.target && e.target.closest
            && S.dom.toolbar.contains(e.target) && e.target.closest('button')) { return; }
        if (S.editing) {
            // IME の変換中（変換を確定する Enter・取り消す Escape）は編集を終えない（notes-file-panel.js の NFR-TKN-03 と同じ判定）
            if (e.isComposing || e.keyCode === 229) { e.stopPropagation(); return; }
            if (e.key === 'Escape' || (e.key === 'Enter' && (mod || S.editing.kind === 'edge'))) {
                consumeKey(e);
                commitEdit();
                return;
            }
            // spec 20261207-1142-canvas-shapes-uml D3: クラスの区画は Tab / Shift+Tab で次 / 前の区画へ（書いた文字は決める。端から外へは
            // 書くのをやめて選んだまま — 区画ごとに 1 回の undo）
            var edSec = S.editing.kind === 'item' ? S.editing.section : null;
            if (e.key === 'Tab' && !mod && !e.altKey && typeof edSec === 'number') {
                consumeKey(e);
                var edId = S.editing.id, step = e.shiftKey ? -1 : 1, nextSec = edSec + step;
                commitEdit();
                // この版が書けない区画（新しい版の形 — isEditableClassSection）は飛ばす
                var edIt = M.findItem(S.doc, edId);
                while (nextSec >= 0 && nextSec <= 2 && !M.isEditableClassSection(edIt, nextSec)) { nextSec += step; }
                if (nextSec >= 0 && nextSec <= 2) { startEdit(edId, nextSec); }
                return;
            }
            // 文字の入力・カーソル移動・文字の undo / コピーは編集欄のもの（外の面・VS Code に渡さない）。
            // それ以外のアプリのショートカット（Cmd+W・Cmd+Shift+P・Cmd+S・Ctrl+Tab・F1 など）は通す。
            // mac の Ctrl+文字 は文字の編集（行頭へ・1 文字消す など）なので編集欄のもの
            var appMod = IS_MAC ? e.metaKey : e.ctrlKey;
            var key = String(e.key || '').toLowerCase();
            var passToApp = (appMod && !EDIT_OWNED_MOD_KEYS[key]) || (e.ctrlKey && key === 'tab') || /^f\d{1,2}$/.test(key);
            if (!passToApp) { e.stopPropagation(); return; }
            // 閉じる・切り替えるショートカットでも書いた文字を残す（編集欄の blur を待たない）
            saveEditingTextNow();
            return;
        }
        var k = e.key;
        // IME の変換中は canvas の操作にしない（L-20261202-ime-composition-ends-edit）。選んだまま書き始める受け口（spec 20261208-1200 D1）で
        // 変換を始める・変換しているキーは文字の入力（外の面・VS Code に渡さない — 書いている間と同じ）。IME が受けた L も文字（ピンインの
        // lai・かな入力の「り」— 線を引くモードにすると最初の文字を落とす）。L で線を引くのは IME を通らないキー（下の L）とツールバーの「線」
        if (e.isComposing || e.keyCode === 229) {
            if (!typeReceiverFocused()) { return; }
            // 変換していないときのスペースを IME が先に受ける環境（Windows の IME など）: 今までどおりパン（入る空白は onTypeBeforeInput が捨てる）
            if (!e.isComposing && !S.typeComposing && e.code === 'Space' && !mod) {
                S.spaceDown = true;
                S.dom.root.classList.add('canvas-root--space');
                e.preventDefault();
                return;
            }
            e.stopPropagation();
            return;
        }
        if (k === ' ' && !mod) {
            S.spaceDown = true;
            S.dom.root.classList.add('canvas-root--space');
            e.preventDefault();
            return;
        }
        // item を動かしている・大きさを変えている途中（離したときに動かす前の中身を 1 回の undo に積む — finishDirectChange）は、中身を変えるキー
        // （重なり順・Delete・矢印・undo / redo・切り取り・貼り付け・Enter・書き始める文字 — keyChangesDoc）を止めて何もしない（2026-12-12 レビュー:
        // 途中の中身を undo に積み、離したときに動かす前の中身も積むので、undo が一度も決めていない途中の形に戻っていた）
        if (directDragActive() && keyChangesDoc(e)) { consumeKey(e); return; }
        // undo / redo は canvas の履歴だけを動かす（VS Code に転送すると custom editor の 'undo' が TextDocument も戻す）
        if (mod && (k === 'z' || k === 'Z')) { consumeKey(e); if (e.shiftKey) { redo(); } else { undo(); } return; }
        if (mod && (k === 'y' || k === 'Y')) { consumeKey(e); redo(); return; }
        if (mod && (k === 'a' || k === 'A')) {
            consumeKey(e);
            // 点の端を持つ線も（一緒に動かす・コピーする — spec 20261207-1140-canvas-lines）。非表示・ロックのレイヤーのものは
            // setSelection が外す（spec 20261207-1141-canvas-layers D4 / D5）
            setSelection(S.doc.items.map(function (it) { return it.id; }),
                S.doc.edges.filter(function (ed) { return M.edgeHasFreeEnd(ed); }).map(function (ed) { return ed.id; }));
            return;
        }
        // コピー・切り取り・貼り付けは止めない（VS Code の Electron は keydown を止めて execCommand を返す — その往復が要る）
        if (mod && (k === 'c' || k === 'C')) { copySelection(); return; }
        if (mod && (k === 'x' || k === 'X')) {
            // 消すのは cut イベント（system clipboard へ書いた後 — onCut）。VS Code は cut を往復の後に返すので、ここで消すと
            // clipboard に何も書けない。cut イベントが来ない環境だけ、少し待ってから消す（中のクリップボードには写してある）
            var clip = copySelection();
            clearTimeout(S.cutFallbackTimer);
            S.cutFallbackTimer = 0;
            S.pendingCut = null;
            if (clip && !S.readOnly) {
                S.pendingCut = { clip: clip, deleted: false };
                S.cutFallbackTimer = setTimeout(function () {
                    if (!S) { return; }
                    S.cutFallbackTimer = 0;
                    if (S.pendingCut && S.pendingCut.clip === clip && !S.pendingCut.deleted) {
                        S.pendingCut.deleted = true;   // 遅れて来た cut でも clipboard には書く（onCut）
                        deleteSelection();
                    }
                }, CLIPBOARD_FALLBACK_MS);
            }
            return;
        }
        if (mod && (k === 'v' || k === 'V')) {
            // paste イベントが来なかったとき（system clipboard を読めない環境）は中のクリップボードを貼る。
            // 遅れて届いた paste が別の中身なら、onPaste がこの貼り付けを取り消してその中身を貼る（pasteFallback / revertFallbackPaste）
            clearTimeout(S.pasteFallbackTimer);
            S.pasteFallbackTimer = setTimeout(function () {
                if (!S) { return; }
                S.pasteFallbackTimer = 0;
                if (S.clipboard) { pasteFallback(); }
            }, CLIPBOARD_FALLBACK_MS);
            return;
        }
        // ズームは canvas の倍率だけ（VS Code に転送すると window 全体の拡大・縮小も起きる）
        if (mod && (k === '0')) { consumeKey(e); zoomCenter(1); return; }
        if (mod && (k === '=' || k === '+')) { consumeKey(e); zoomCenter(S.view.scale * 1.2); return; }
        if (mod && k === '-') { consumeKey(e); zoomCenter(S.view.scale / 1.2); return; }
        // spec 20261212-1730-canvas-zorder-step-frame-fill D3: Cmd（Ctrl）+] / [ = 1 つ前へ / 後ろへ、+Shift で最前面 / 最背面（zOrderKey）。フレームで
        // ない item を選んでいる書ける canvas のときだけ処理する（zOrderKeyHandled）— もう一番手前・越えるものが無くても選んだ item の操作として止める
        // （何も変えない・undo を積まない。押すたびに VS Code のタブの切り替え — Cmd+Shift+] / [ — に化けない）。選んでいない・線だけ・フレームだけ
        // （2026-12-13 の改め 2 — フレームには重なり順が無い）・読み取り専用ではキーを外へ通す（L-20261202-key-routing-across-panes — 文字の入力中・
        // レイヤー / 図形の一覧の中は上で外へ通している）。フレームとほかの item を一緒に選んでいれば、ほかの item だけが動く
        var zk = zOrderKey(e);
        if (zk) {
            if (!zOrderKeyHandled()) { return; }
            consumeKey(e);
            runZOrder(zk);
            return;
        }
        // spec 20261211-0047-canvas-sidepanel-open D2: Cmd+/（Windows・Linux は Ctrl+/）= 選んだ 1 つのカード（md・page・ビューアで見られる添付の
        // リンクカード / ビューアで見られるファイルのカード）をサイドパネルで開く（アウトライナー・マインドマップの Cmd+/ と同じ）。開けないカード・
        // 2 つ以上・何も選んでいない・サイドパネルの無い面（VS Code 単体）では処理しない — キーは外へ通す（L-20261202-key-routing-across-panes）。
        // 中身を変えないので読み取り専用でも開く。押し続けた repeat はキーを止めるだけで開き直さない（開くたびに host がサイドパネルの md を
        // 読み直して作り直し、サイドパネルの戻る履歴を消していた — L キーの !e.repeat と同じ）
        if (isSidePanelKey(e)) {
            if (e.repeat) { if (sidePanelSelection()) { consumeKey(e); } return; }
            if (openSelectionInSidePanel()) { consumeKey(e); }
            return;
        }
        if (k === 'Delete' || k === 'Backspace') {
            if (S.readOnly) { return; }
            consumeKey(e);
            deleteSelection();
            return;
        }
        // 線を引いている途中・端の丸を動かしている途中（spec 20261207-1140-canvas-lines D4 / D5）・曲がり点を動かしている途中（spec
        // 20261211-1925-canvas-line-bend-points D3 — 離すまで S.doc は変えない）の Esc: その線をやめる（何も変えない — 元のまま）
        if (k === 'Escape' && S.drag && (S.drag.mode === 'line' || S.drag.mode === 'edge-end' || S.drag.mode === 'bend')) {
            consumeKey(e);
            S.drag = null;
            S.dom.tempLine.setAttribute('d', '');
            markConnectTarget(null);
            render();
            return;
        }
        // 図形の一覧でつなぐ形を選んでいる間（spec 20261207-1142-canvas-shapes-uml D2 — 案内「Esc でやめる」）: 一覧の外（ツールバー・
        // canvas の面）に focus があっても Esc でやめる（何も置かない。一覧の中の Esc は onShapesPanelKey）
        if (k === 'Escape' && S.shapePick) { consumeKey(e); cancelShapePick(); return; }
        // 線を引くモード（D4）: Esc でやめる（選んでいる線は選んだまま）
        if (k === 'Escape' && S.lineMode) { consumeKey(e); setLineMode(false); return; }
        if (k === 'Escape') { setSelection([]); return; }
        // L キー = 線を引くモードの入り・切り（canvas が処理したときだけ止める — L-20261202-key-routing-across-panes。読み取り専用では通す）
        if ((k === 'l' || k === 'L') && !mod && !e.altKey && !e.shiftKey) {
            if (S.readOnly) { return; }
            consumeKey(e);
            if (!e.repeat) { setLineMode(!S.lineMode); }
            return;
        }
        // spec 20261208-1200-canvas-type-to-edit D1: 文字を持つものを 1 つだけ選んでいて、修飾キー（Cmd / Ctrl / Alt）の無い文字のキー →
        // そのまま書き始め（カーソルは末尾）、打った文字を足す。スペース（パン）・Delete / Backspace・L（線）・Enter は上 / 下で今までどおり。
        // 読み取り専用・リンクカード・画像・ファイルのカード・2 つ以上を選んでいるときは何もしない（キーは外へ通す — D2）
        if (isTypedCharKey(e)) {
            var tt = typeTarget();
            if (tt && typeIntoItem(tt.id, k)) { consumeKey(e); }
            return;
        }
        if (k === 'Enter') {
            var ids = selectedIds();
            var eids = Object.keys(S.selectedEdges);
            if (ids.length === 1) { consumeKey(e); startEdit(ids[0]); }
            // 矢印を 1 本だけ選んでいれば、そのラベルを書く（round2 D7: Enter = 文字を書く）
            else if (!ids.length && eids.length === 1 && !S.readOnly) { consumeKey(e); startEdgeEdit(eids[0]); }
            return;
        }
        // Tab / Shift+Tab（round2 D7）: 次 / 前の item を選ぶ。キャンバスの面（root）に focus があるときだけ（ツールバーのボタンの間の
        // Tab はそのまま）。item が無ければ処理しない — focus の移動に任せる
        if (k === 'Tab' && !mod && !e.altKey) {
            // 選べる item（非表示・ロックのレイヤーのものは数えない — spec 20261207-1141-canvas-layers）が無ければ処理しない
            if (!pickableItems().length || e.target !== S.dom.root) { return; }
            consumeKey(e);
            selectNextItem(e.shiftKey ? -1 : 1);
            return;
        }
        if (ARROW_DIRS[k]) {
            // Cmd+矢印（Windows・Linux は Ctrl — round2 D7）: 選んだ 1 つの item からその向きに足す候補（処理しなければ外へ通す）
            if ((IS_MAC ? e.metaKey : e.ctrlKey) && !e.altKey) {
                if (onAddKey(e, k)) { consumeKey(e); }
                return;
            }
            // Option+矢印（round2 D7）: その向きのいちばん近い item を選ぶ
            if (e.altKey && !mod) {
                if (selectInDirection(k)) { consumeKey(e); }
                return;
            }
            if (mod) { return; }   // mac の Ctrl+矢印・Windows の Win+矢印は OS・アプリのもの
            var sel = selectedIds();
            // 点の端を持つ線も動かす（spec 20261207-1140-canvas-lines）。両端とも item に付いた線だけなら今までどおり外へ通す
            if ((!sel.length && !selectedFreeEdgeIds().length) || S.readOnly) { return; }
            consumeKey(e);
            // round2 D7: 10px（Shift で 50px）。押し続けは 1 回の undo。選んだフレームの中の item も一緒に（moveByKey）
            var step = e.shiftKey ? KEY_STEP_SHIFT : KEY_STEP;
            moveByKey(sel, ARROW_DIRS[k].dx * step, ARROW_DIRS[k].dy * step, k, e.repeat);
        }
    }

    /**
     * 矢印キーで動かす（round2 D7）。押し続け（keydown の repeat）は最初の 1 回の undo にまとめる — 同じキー・同じ選択（sel）で、最初の 1 回が
     * 今も最後の 1 歩（undo の一番上がそのときの中身）のときだけ。それ以外（押し直し・間にほかの変更）は新しい 1 歩。
     * 動かすのはポインタで動かすのと同じく、選んだもの + 選んだフレームに収まっているもの（正典 moveSelection → movingItemIds）。押し続けの間は最初の keydown で
     * 決めたものだけ（動いたフレームに入った item を巻き込まない — ポインタの移動も押した時に決める）
     */
    function moveByKey(sel, dx, dy, key, repeat) {
        var sig = sel.slice().sort().join('\u0000') + '\u0001' + Object.keys(S.selectedEdges).sort().join('\u0000');
        var km = S.keyMove;
        if (repeat && km && km.key === key && km.sig === sig && km.top !== null && undoTop() === km.top) {
            // 正典 CanvasModel.moveBy（spec 20261215-1541-mcp-canvas-write D1）: spec 20261211-1333-canvas-line-to-line D3 / D4: 押し続けも最初の keydown から
            // 決め直す（1 回の undo と同じ — 積もらない）。線に付いた端の点も今の位置に書き直す（離したときの snapshot が無い — 中身の点を保存まで古い
            // ままにしない: 2026-12-11 レビュー）
            M.moveBy(S.doc, km.move, dx, dy);
            render();
            scheduleSave();
            return;
        }
        var before = snapshot();
        // 正典 CanvasModel.moveSelection（MCP の move も同じ関数）: 動かすもの（movingItemIds / movingEdgeIds — 選んだフレームの中身・生存線の実行中の箱）を
        // 動かし、線の点の端も（付いた端は item と一緒に）。spec 20261211-1333-canvas-line-to-line: 動かした線の線に付いた端は相手の線に沿って滑り（D4）、
        // ほかは相手の線の両端の動きで（D3）
        var mv = M.moveSelection(S.doc, sel, Object.keys(S.selectedEdges), dx, dy);
        // 何も変わらなかった（両端とも線に付いた線を、相手の線の向きと直角に — 縦の線どうしの間のメッセージを → など）: undo を積まない
        // （何も起きない undo を作らない — finishDirectChange と同じ。2026-12-11 レビュー）
        if (snapshot() === before) { S.keyMove = null; render(); return; }
        pushUndo(before);
        render();
        scheduleSave();
        S.keyMove = { key: key, sig: sig, top: before, move: mv };
    }

    /**
     * Cmd+矢印（round2 D7）: 選んだ 1 つの item から k の向きに足すものの候補を出す。読み取り専用・選んでいるのが 1 つでなければ
     * 処理しない（false — キーは外へ通す）。押し続けの repeat は何もしない（出した候補はそのまま）
     */
    function onAddKey(e, k) {
        if (S.readOnly) { return false; }
        var ids = selectedIds();
        if (ids.length !== 1) { return false; }
        if (e.repeat) { return true; }
        return openDirectionMenu(ids[0], ARROW_DIRS[k], k);
    }

    /**
     * Option+矢印（round2 D7）: 選んでいるもの（無ければ画面の真ん中）から k の向きでいちばん近い item を選ぶ（中心がその向きにあるもの
     * のうち、向きの距離 + 横のずれ × 2 がいちばん小さいもの）。見える所まで画面を動かす。その向きに item が無ければ処理しない（false）
     */
    function selectInDirection(k) {
        var items = pickableItems();   // 非表示・ロックのレイヤーのものは選ばない（spec 20261207-1141-canvas-layers D4 / D5）
        if (!items.length) { return false; }
        var d = ARROW_DIRS[k];
        var sel = selectedIds();
        var b = sel.length ? M.getBounds(S.doc, sel) : null;
        var o = b ? { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 } : viewCenterWorld();
        var best = null, bestScore = Infinity;
        items.forEach(function (it) {
            if (S.selected[it.id]) { return; }
            var c = itemCenter(it);
            if (!c) { return; }
            var along = (c.x - o.x) * d.dx + (c.y - o.y) * d.dy;
            if (along <= 0) { return; }
            var score = along + 2 * (Math.abs((c.x - o.x) * d.dy) + Math.abs((c.y - o.y) * d.dx));
            if (score < bestScore) { bestScore = score; best = it; }
        });
        if (!best) { return false; }   // その向きに item が無い = 何もしていない（キーは外へ通す — L-20261202-key-routing-across-panes）
        setSelection([best.id], []);
        ensureWorldRectVisible(best);
        return true;
    }

    /**
     * Tab / Shift+Tab（round2 D7）: 重なり順（レイヤーの順が先 — spec 20261207-1141-canvas-layers D6）の次 / 前の item を選ぶ（選んで
     * いなければ最初 / 最後）。非表示・ロックのレイヤーのものは飛ばす（D4 / D5）。見える所まで画面を動かす
     */
    function selectNextItem(step) {
        var items = pickableItems(), n = items.length;
        if (!n) { return; }
        var idx = -1;
        items.forEach(function (it, i) { if (S.selected[it.id] && (idx < 0 || (step > 0 ? i > idx : i < idx))) { idx = i; } });
        var it = items[idx < 0 ? (step > 0 ? 0 : n - 1) : (idx + step + n) % n];
        setSelection([it.id], []);
        ensureWorldRectVisible(it);
    }

    function onKeyUp(e) {
        S.typeKeyMod = false;   // 離したあとに来る文字（絵文字の一覧など）は書き始める（onTypeBeforeInput）
        // IME が受けたスペース（受け口 — key が 'Process' の環境）を離したときも
        if (e.key === ' ' || e.code === 'Space') {
            S.spaceDown = false;
            S.dom.root.classList.remove('canvas-root--space');
        }
        if (ARROW_DIRS[e.key]) { delete S.arrowsDown[e.key]; }
        // macOS は Cmd を押している間に離したキーの keyup が来ない — Cmd / Ctrl を離したら押している矢印を忘れる
        if (e.key === 'Meta' || e.key === 'Control') { S.arrowsDown = {}; }
        // 動かしている・線を引いている途中に Shift を離した: ポインタのままに戻す（spec 20261208-1204-canvas-shift-straighten）
        if (e.key === 'Shift' || e.key === 'Alt') { refreshShiftDrag(e.shiftKey, e.altKey); }
    }

    /** 「リンクを置く」の検索欄・チェックの中の clipboard（文字のコピー・切り取り・貼り付け）は検索欄のもの — canvas の操作にしない */
    function inLinkPicker(e) { return !!(S.linkPicker && e && e.target && S.linkPicker.el.contains(e.target)); }

    /**
     * clipboard のイベントが canvas の操作でないか: 「リンクを置く」の中・レイヤーの一覧の中（名前の入力欄の文字のコピー・貼り付け —
     * spec 20261207-1141-canvas-layers。ボタンの上のコピーも canvas のものを写さない）
     */
    function inOwnField(e) {
        // 図形の一覧の検索欄の文字のコピー・貼り付けも（spec 20261207-1142-canvas-shapes-uml D2）
        return inLinkPicker(e) || !!(e && e.target && (S.dom.layersPanel.contains(e.target) || S.dom.shapesPanel.contains(e.target)));
    }

    function onCopy(e) {
        if (S.editing || inOwnField(e)) { return; }
        var clip = copySelection();
        if (clip && e.clipboardData) {
            e.clipboardData.setData('text/plain', clip.text);
            e.preventDefault();
        }
    }

    /**
     * 切り取り: system clipboard へ書いてから消す（Cmd+X の keydown では消さない — VS Code の Electron は cut を往復の後に返す）。
     * 往復が fallback より遅く、先に消していたら、そのとき写した中身を書く（消した分を失わない）。Edit メニューの Cut もここに来る
     */
    function onCut(e) {
        if (S.editing || inOwnField(e)) { return; }
        clearTimeout(S.cutFallbackTimer);
        S.cutFallbackTimer = 0;
        var pending = S.pendingCut;
        S.pendingCut = null;
        var clip = copySelection();
        var fromSelection = !!clip;
        if (!clip && pending && pending.deleted) { clip = S.clipboard = pending.clip; }
        if (clip && e.clipboardData) {
            e.clipboardData.setData('text/plain', clip.text);
            e.preventDefault();
        }
        if (fromSelection && !S.readOnly) { deleteSelection(); }
    }

    function onPaste(e) {
        if (inOwnField(e)) { return; }
        clearTimeout(S.pasteFallbackTimer);
        S.pasteFallbackTimer = 0;
        // fallback（keydown から CLIPBOARD_FALLBACK_MS 後）で中のクリップボードをもう貼った後に、往復が遅れて届いた paste か
        var fb = S.pasteFallback;
        S.pasteFallback = null;
        var late = !!fb && Date.now() - fb.at < LATE_PASTE_WINDOW_MS;
        if (S.editing) {
            // contenteditable=true へ落ちた環境では HTML を入れない（プレーンテキストだけ）
            if (S.editing.el.getAttribute('contenteditable') !== 'plaintext-only' && e.clipboardData) {
                e.preventDefault();
                document.execCommand('insertText', false, e.clipboardData.getData('text/plain'));
            }
            return;
        }
        if (S.readOnly) { return; }
        var cd = e.clipboardData;
        if (!cd) { return; }
        e.preventDefault();
        // round2 D11: ツリーのコピー（検索結果の「ファイルをコピー」も同じ）→ リンクカード。読むのは呼び手（Notes の dispatcher が
        // host に頼み、host が canvasInsertLinks で返す）。true = 呼び手が処理した / 配列 = その場でリンクカード
        var clipLinks = typeof S.extractPasteLinks === 'function' ? S.extractPasteLinks(cd) : null;
        if (clipLinks) {
            if (late) { revertFallbackPaste(fb); }
            if (Array.isArray(clipLinks) && clipLinks.length) { addLinkCards(clipLinks, null); }
            return;
        }
        var files = [];
        if (cd.files && cd.files.length) { files = Array.prototype.slice.call(cd.files); }
        else if (cd.items) {
            Array.prototype.forEach.call(cd.items, function (item) {
                if (item.kind === 'file') { var f = item.getAsFile(); if (f) { files.push(f); } }
            });
        }
        if (files.length) {
            // 遅れて届いた中身がファイル（画像・ほかのファイル）: fallback で貼った中のクリップボードを取り消してから置く（両方を残さない）。
            // 画像は画像の item、ほかはファイルのカード（round2 D1）
            if (late) { revertFallbackPaste(fb); }
            handlePickedFiles(files, null);
            return;
        }
        var text = cd.getData('text/plain');
        if (S.clipboard && text === S.clipboard.text) {
            // fallback で同じ中身をもう貼った — 往復が遅れて届いた paste は捨てる（二重に貼らない）
            if (late) { return; }
            pasteInternal(S.clipboard.fragment);
            return;
        }
        if (text) {
            // 遅れて届いた中身が別の文字（別のクリップボード・パス・リンク）: fallback の貼り付けを取り消してからその中身を貼る
            if (late) { revertFallbackPaste(fb); }
            pasteText(text, null);
        }
        // 中身が空（system clipboard を読めなかった）: fallback で貼った中のクリップボードを残す
    }

    // ── D&D ──

    function onDragOver(e) {
        if (S.readOnly) { return; }
        e.preventDefault();
        if (e.dataTransfer) { e.dataTransfer.dropEffect = 'copy'; }
    }

    function onDrop(e) {
        if (S.readOnly) { return; }
        e.preventDefault();
        var dt = e.dataTransfer;
        if (!dt) { return; }
        var w = toWorld(e.clientX, e.clientY);
        if (typeof S.extractDropLinks === 'function') {
            var custom = S.extractDropLinks(dt, e);
            if (custom === true) { return; } // 呼び手が処理した（host への往復など）
            if (Array.isArray(custom) && custom.length) { addLinkCards(custom, w); return; }
        }
        if (dt.files && dt.files.length) {
            // 場所の分かる D&D（Electron 版の Finder — editor.js の __fractalFinderDrop）: パスの貼り付けと同じく host が場所から読む
            //（md・.out はリンクカード・画像は画像・ほかはファイルのカード。ツリーへの D&D と同じ考え方 — spec 20261119-1746 D4）。
            // フォルダは置かない
            var finder = window.__fractalFinderDrop;
            var located = finder && typeof finder.paths === 'function' ? finder.paths(dt) : null;
            if (located) {
                var dropped = located.filter(function (x) { return x && !x.isDir && x.path; }).map(function (x) { return x.path; });
                if (dropped.length) { pasteText(dropped.join('\n'), w); }
                return;
            }
            // 中身だけ届く D&D（VS Code 版の Finder・エクスプローラー）: 画像は画像の item、ほかはファイルのカード（round2 D1）
            handlePickedFiles(dt.files, w);
            return;
        }
        var text = dt.getData('text/uri-list') || dt.getData('text/plain');
        if (text) { pasteText(text.split(/\r?\n/).filter(function (l) { return l.charAt(0) !== '#'; }).join('\n'), w); }
    }

    // ── ツールバー ──

    function onToolbarClick(e) {
        if (S.suppressToolbarClick) { S.suppressToolbarClick = false; return; }   // ボタンからドラッグして、ボタンの上で離した（onPaletteDragUp）
        var swatch = e.target.closest && e.target.closest('.canvas-color-swatch');
        if (swatch) {
            setColor(swatch.getAttribute('data-color'));
            S.dom.palettePop.hidden = true;
            return;
        }
        // round2 D4: ツールバーの「線の種類」の選択肢（選んだ矢印の線の種類・太さ — 1 回の undo）
        var opt = e.target.closest && e.target.closest('.canvas-edge-style-option');
        if (opt) {
            setEdgeStroke(opt.getAttribute('data-edge-key'), opt.getAttribute('data-edge-value'));
            showEdgeStylePop(false);
            // 隠した選択肢にあった focus は root へ（body に落ちると Delete・Cmd+Z が canvas に届かない）
            S.dom.root.focus({ preventScroll: true });
            return;
        }
        var b = e.target.closest && e.target.closest('[data-canvas-action]');
        if (!b || b.disabled) { return; }
        var a = b.getAttribute('data-canvas-action');
        if (S.editing) { commitEdit(); }
        // spec 20261207-1140-canvas-lines D4: 「線」= 線を引くモードの入り・切り（focus は canvas へ — 続けて L・Esc が効く）。
        // ものを足すボタンを押したらモードをやめる（置いたものを続けて動かせる）
        if (a === 'line-tool') { setLineMode(!S.lineMode); S.dom.root.focus({ preventScroll: true }); return; }
        // spec 20261207-1141-canvas-layers D2: レイヤーの一覧の開け閉め（focus は押したボタンのまま — キーボードで続けて一覧へ Tab で入れる）
        if (a === 'layers') { setLayersPanelOpen(!S.layersOpen); return; }
        // spec 20261207-1142-canvas-shapes-uml D2: 左の図形の一覧の開け閉め（focus は押したボタンのまま — キーボードで続けて一覧へ Tab で入れる）
        if (a === 'shapes') { setShapesPanelOpen(!S.shapesOpen); return; }
        // spec 20261213-2155-canvas-export-whole D1: 書き出しのメニューの開け閉め（書いていた文字は上で決めた — 書き出しに入る）。キーボードで
        // 押したら（e.detail === 0 — 支援技術の click など）閉じた後の focus はボタン、マウスなら root（openExportMenu の byKey）
        if (a === 'export') { openExportMenu(b, e.detail === 0); return; }
        if (/^add-/.test(a)) { setLineMode(false); }
        var n = S.doc.items.length % 5;
        var c = viewCenterWorld();
        var at = { x: c.x + n * 16, y: c.y + n * 16 };
        if (a === 'add-sticky') { var st = placeNewItem('sticky', {}, at); if (st) { startEdit(st.id); } }
        else if (a === 'add-text') { var tx = placeNewItem('text', {}, at); if (tx) { startEdit(tx.id); } }
        // 図形・フレームは置いて選ぶだけ。マウスで押したら focus は canvas へ（押したボタンに残すと、選んだまま打つ最初のキーが IME を
        // 通らずローマ字のまま入る — root に来れば受け口へ: onRootFocus → syncTypeReceiver。spec 20261208-1200-canvas-type-to-edit D1）。
        // キーボードで押したら（e.detail === 0）ボタンのまま（続けてツールバーを Tab で回れる）
        else if (a === 'add-shape' || a === 'add-frame') {
            var placed = a === 'add-shape' ? placeNewItem('shape', { shape: b.getAttribute('data-shape') || 'rect' }, at)
                : placeNewItem('frame', { text: msg('canvasFrameDefaultName', 'Frame') }, at);
            if (placed && e.detail !== 0) { S.dom.root.focus({ preventScroll: true }); }
        }
        else if (a === 'add-image') { takePendingPick(S.dom.fileInput); S.dom.fileInput.value = ''; S.dom.fileInput.click(); }
        else if (a === 'add-file') { takePendingPick(S.dom.anyFileInput); S.dom.anyFileInput.value = ''; S.dom.anyFileInput.click(); }
        else if (a === 'color') { showEdgeStylePop(false); S.dom.palettePop.hidden = !S.dom.palettePop.hidden; }
        else if (Z_OPS.indexOf(a) >= 0) { runZOrder(a); }   // 最前面へ・1 つ前へ・1 つ後ろへ・最背面へ（spec 20261212-1730 D3）
        else if (a === 'delete') { deleteSelection(); }
        else if (a === 'edge-start-arrow') { toggleEdgeEnd('fromEnd'); }
        else if (a === 'edge-end-arrow') { toggleEdgeEnd('toEnd'); }
        else if (a === 'edge-reverse') { reverseSelectedEdges(); }
        else if (a === 'edge-style') { S.dom.palettePop.hidden = true; showEdgeStylePop(S.dom.edgeStylePop.hidden); }
        else if (a === 'undo') { undo(); }
        else if (a === 'redo') { redo(); }
        else if (a === 'zoom-in') { zoomCenter(S.view.scale * 1.2); }
        else if (a === 'zoom-out') { zoomCenter(S.view.scale / 1.2); }
        else if (a === 'zoom-reset') { zoomCenter(1); }
        else if (a === 'fit') { fitToScreen(); }
    }

    // ── ミニマップ ──

    function onMinimapPointer(e) {
        if (e.type === 'pointerdown') { S.miniDrag = true; try { S.dom.miniCanvas.setPointerCapture(e.pointerId); } catch (err) { /* noop */ } }
        if (!S.miniDrag || !S.miniTransform) { return; }
        if (e.type === 'pointerup') { S.miniDrag = false; return; }
        var r = S.dom.miniCanvas.getBoundingClientRect();
        var k = S.dom.miniCanvas.width / (r.width || 1);
        var px = (e.clientX - r.left) * k, py = (e.clientY - r.top) * k;
        var t = S.miniTransform;
        centerOn((px - t.ox) / t.scale, (py - t.oy) / t.scale);
        e.preventDefault();
    }

    // ── host からのメッセージ ──

    function onHostMessage(m) {
        if (!m || !S) { return; }
        switch (m.type) {
            case 'updateData':
                // 外の変更（MCP・AI の plugin・別の画面・同期・host の保存の衝突を混ぜた中身）— 画面の編集と 3-way で混ぜる（spec 20261215-1541 D4）
                onExternalUpdate(m.content, m.baseHash);
                break;
            case 'canvasLinksResolved':
                onLinksResolved(m.results);
                break;
            case 'canvasRefreshLinks':
                S.linkInfo = {};
                S.linkPending = {};
                S.fileInfo = {};
                S.filePending = {};
                render();
                break;
            case 'canvasImageSaved':
                onImageSaved(m);
                break;
            case 'canvasFilesResolved':
                onFilesResolved(m.results);
                break;
            case 'canvasPastePathsResolved':
                onPastePathsResolved(m);
                break;
            case 'canvasInsertLinks': {
                var w = (typeof m.clientX === 'number' && typeof m.clientY === 'number') ? toWorld(m.clientX, m.clientY) : null;
                addLinkCards((m.urls || []).filter(function (u) { return FRACTAL_LINK_RE.test(String(u)); }), w);
                break;
            }
            case 'canvasImageBaseUri':
                S.imageBaseUri = m.uri ? String(m.uri) : '';
                render();
                break;
            // host の undo / redo（VS Code の Edit メニュー・custom editor の 'undo' を host が canvas の履歴へ回す）
            case 'canvasUndo':
                undo();
                break;
            case 'canvasRedo':
                redo();
                break;
            // round2 D5:「リンクを置く」のポップアップの候補（開いているポップアップの頼みへの返事だけ）
            case 'canvasLinkCandidates':
                onLinkCandidates(m);
                break;
            // spec 20261208-1211-canvas-selection-image: 書き出しに埋め込む画像・コピー / 保存の結果
            case 'canvasExportImages':
                // spec 20261211-1911-canvas-frame-style-icon-frame D4: 「フレームにする」の頼み（アイコンの画像のいちばん多い色）の返事もこの形
                if (!onIconFrameImages(m)) { onExportImages(m); }
                break;
            case 'canvasImageExported':
                onImageExported(m);
                break;
            // spec 20261207-1143-canvas-icon-libraries: パレットの「アイコン」の一覧・選んだアイコンを写した返事
            case 'canvasIcons':
                onCanvasIcons(m);
                break;
            case 'canvasIconThumbs':
                onIconThumbs(m);
                break;
            case 'canvasIconPlaced':
                onIconPlaced(m);
                break;
            case 'canvasIconsChanged':
                onIconsChanged();
                break;
        }
    }

    // ── 外の変更の取り込み（spec 20261215-1541-mcp-canvas-write D4 — L-20261027-stale-model-overwrites-external の守ること）──
    //   host は外の変更（MCP・AI の plugin・別の画面・同期・host が保存の衝突を混ぜた中身）を updateData { content, baseHash } で送る。
    //   baseHash = host がその前に持っていた中身（この画面が送った / 受けた中身）の指紋（無ければ最後に送った / 受けた中身 — host が覚えていない
    //   印だけの違いなど）。それを画面にとっての基準 — その中身と画面の両方の元 — に読み替えて（screenBaseOf — md の editor.js の
    //   _effectiveExternalBase と同じ: 待っている中身ならその基準・取り込みを待つ変更を重ねて送った中身ならそのときの画面）、画面の今の中身
    //   （まだ送っていない編集・送った途中の編集）と正典 CanvasMerge.mergeCanvasText(基準, 画面, 外) で混ぜる。
    //   - 入力中（付箋・ラベルの文字・変換中・レイヤーの名前）・ドラッグ中（移動・リサイズ・線・範囲選択・パン・一覧の並べ替え）・保存待ちの
    //     あいだは画面を書き換えない（入力・動きを止めない）: 取り込み待ち（S.extQueue = { base, content } — content は host の一番新しい中身に
    //     置き換え、base は読み替えた基準）にして、送る中身にだけ外の変更を重ねる（flushSave）。終わったら（externalBusy でなくなったら — 離した・
    //     決めた・保存した後）混ぜた中身を画面に出す
    //   - 自分の保存のはね返り（今送った中身と同じ）は何もしない。混ぜた中身が外の中身と同じなら送り直さない
    //   - undo / redo の履歴は消さない（D5 — 取り込む前に一番上の 1 歩の後を決める: sealHistory）
    //   - 混ぜられない（外の中身が読めない・この版より新しい version・空）・画面が読み取り専用 / 開けない・正典が無い・混ぜる途中の失敗のときだけ、
    //     今までどおり読み直す（入力・動きをやめ、undo を消す — reloadExternal）

    /** 外の変更を待つ（画面を書き換えない）あいだか — 入力中・ドラッグ中・保存待ち */
    function externalBusy() {
        return !!(S.editing || S.typeComposing || S.drag || S.miniDrag || S.layerRename || S.layerDrag || S.paletteDrag || S.saveTimer);
    }

    /**
     * 正典の 3-way（無い・失敗したら null — 呼ぶ側が今までの扱い）。opts = 空のファイル・id の無い中身の既定値（ファイル名の id）。how = 混ぜ方の向き
     * （undo / redo は { keepOurs: true } — 正典 CanvasMerge.mergeCanvasText）
     */
    function mergeCanvasTexts(base, ours, theirs, how) {
        var CMG = window.CanvasMerge;
        if (!CMG || typeof CMG.mergeCanvasText !== 'function') { return null; }
        try {
            return CMG.mergeCanvasText(typeof base === 'string' ? base : null, ours, theirs, S.newCanvasDefaults || undefined, how);
        } catch (e) {
            console.error('[Canvas] merging an external change failed:', e);
            return null;
        }
    }

    /**
     * host の中身 text の、画面にとっての基準 — その中身と画面の両方が元にしている中身（md の editor.js の _effectiveExternalBase と同じ考え方。
     * 2026-12-15 レビュー）: 待っている中身なら待っている基準（その上にさらに外の変更が来た）・取り込みを待つ変更を重ねて送った中身ならそのときの
     * 画面・待っていた（まだ画面に出していない）中身ならそのときの基準（S.screenBases）。ほか（画面が読んだ中身・画面そのものを送った中身）は
     * それ自身
     */
    function screenBaseOf(text) {
        var q = S.extQueue;
        if (q && text === q.content) { return q.base; }
        for (var i = S.screenBases.length - 1; i >= 0; i--) { if (S.screenBases[i].text === text) { return S.screenBases[i].base; } }
        return text;
    }

    /** host の中身 text の画面にとっての基準を覚える（kind: 'sent' = 待つ変更を重ねて送った中身・'received' = 待っている受けた中身） */
    function setScreenBase(text, base, kind) {
        S.screenBases = S.screenBases.filter(function (e) { return e.text !== text; });
        if (base !== text) { S.screenBases.push({ text: text, base: base, kind: kind }); }
        while (S.screenBases.length > EXTERNAL_RECENT_TEXTS) { S.screenBases.shift(); }
    }

    /** 2 つの中身が同じキャンバスか（書き方の違いは同じ — 正典 CanvasMerge.sameCanvasText） */
    function sameCanvasTexts(a, b) {
        if (a === b) { return true; }
        var CMG = window.CanvasMerge;
        if (!CMG || typeof CMG.sameCanvasText !== 'function') { return false; }
        try { return !!CMG.sameCanvasText(a, b, S.newCanvasDefaults || undefined); } catch (e) { return false; }
    }

    /** host とやり取りした中身を覚える（外の変更の基準を baseHash で引く — 正典 CanvasMerge.createRecentTexts） */
    function rememberText(text) {
        if (!S.recentTexts && window.CanvasMerge && typeof window.CanvasMerge.createRecentTexts === 'function') {
            S.recentTexts = window.CanvasMerge.createRecentTexts(EXTERNAL_RECENT_TEXTS);
        }
        if (S.recentTexts && typeof text === 'string') { S.recentTexts.remember(text); }
    }

    /** 外の中身を混ぜられるか（読めて・この版で書けて・空でない） */
    function mergeableText(content) {
        if (typeof content !== 'string' || /^\s*$/.test(content)) { return false; }
        var res = M.parseCanvas(content, S.newCanvasDefaults || undefined);
        return !!(res.ok && !res.readOnly);
    }

    /** host から外の変更が来た（updateData） */
    function onExternalUpdate(content, baseHash) {
        if (typeof content === 'string' && content === S.lastSentText) { return; }   // 自分の保存のはね返り・同じ中身の 2 度目
        var known = S.recentTexts && typeof baseHash === 'string' ? S.recentTexts.recall(baseHash) : null;
        var hostBase = typeof known === 'string' ? known : S.lastSentText;
        if (!window.CanvasMerge || S.readOnly || S.loadError || !M.isWritable(S.doc) || !mergeableText(content)) {
            reloadExternal(content);
            return;
        }
        rememberText(content);
        // 画面にとっての基準（host の基準を読み替える — その中身と画面の両方の元。screenBaseOf）
        var base = screenBaseOf(hostBase);
        var q = S.extQueue;
        if (q || externalBusy()) {
            // 取り込み待ち: 待っている中身は host の今の中身に置き換える（host の中身はいつも一番新しい — それまでの中身を含む）。基準は上で読み替えた
            // もの（2026-12-15 レビュー: 待っている中身と host の基準が兄弟のとき — host が送った途中の保存を混ぜた返事 — に待っている中身と混ぜると、
            // 送った保存の変更を取り消し、そのあとの外の変更が黙って消えた）
            if (!q) { q = S.extQueue = { base: base, content: content }; }
            else { q.base = base; q.content = content; }
            setScreenBase(content, base, 'received');
            S.lastSentText = content;
            if (externalBusy()) { scheduleExternalApply(EXTERNAL_RETRY_MS); } else { tryApplyQueued(); }
            return;
        }
        applyExternal(hostBase, base, content);
    }

    /**
     * 画面に外の中身を出す（入力・ドラッグ・保存待ちでないとき）。hostBase = host がその前に持っていた中身、base = 画面にとっての基準（screenBaseOf）、
     * content = host の今の中身
     */
    function applyExternal(hostBase, base, content) {
        var cur = snapshot();
        var merged = null;
        if (hostBase !== S.lastSentText || base !== hostBase || cur !== S.syncedDoc) {
            // host の基準が最後に送った中身より前（送った途中の保存がある）・画面にまだ送っていない変更がある: 画面の編集を外の中身に重ねる
            var r = mergeCanvasTexts(base, cur, content);
            if (!r) { reloadExternal(content); return; }
            if (!sameCanvasTexts(r.text, content)) { merged = r; }
        }
        showExternal(cur, merged, content);
    }

    /** 待っていた外の変更を画面に出す（入力・ドラッグ・保存待ちが終わった） */
    function applyQueued() {
        var q = S.extQueue;
        S.extQueue = null;
        clearTimeout(S.extTimer);
        S.extTimer = 0;
        if (!q) { return; }
        var cur = snapshot();
        var host = S.lastSentText;
        var r = mergeCanvasTexts(q.base, cur, q.content);
        if (!r) { reloadExternal(host); return; }
        // 待っていた中身（とそれまでに受けた中身 — host の中身の並びで今の中身より前）は、画面に出すので画面の基準そのものになる
        S.screenBases = S.screenBases.filter(function (e) { return e.kind !== 'received'; });
        showExternal(cur, sameCanvasTexts(r.text, host) ? null : r, host);
    }

    /**
     * 外の変更を画面に出す: undo・redo の一番上の 1 歩の後を決めてから（履歴は消さない — D5）、merged（画面の編集を重ねた中身）か host の中身を
     * 読む。merged なら host へ送る（host の中身 = content を元に）。入力・選択・表示位置はそのまま（消えた item・線は選択から外す）
     */
    function showExternal(cur, merged, content) {
        sealHistory(cur);
        load(merged ? merged.text : content);
        S.lastSentText = content;
        setScreenBase(content, content);   // 画面に出した中身は画面の基準そのもの
        if (merged) { S.syncedDoc = null; }   // 混ぜた中身は host へ送るまで host とそろっていない（下の flushSave）
        render();
        if (merged) {
            if (merged.conflicts) { console.log('[Canvas] merged an external change into the unsaved edits — conflicts kept both:', merged.conflicts); }
            flushSave();
        }
    }

    /** 混ぜられない外の変更: 今までどおり読み直す（入力・動きをやめ、送っていない編集を捨て、undo を消す — D4 の例外） */
    function reloadExternal(content) {
        clearTimeout(S.saveTimer);
        S.saveTimer = 0;
        S.extQueue = null;
        clearTimeout(S.extTimer);
        S.extTimer = 0;
        if (S.editing) { endEditDom(); }
        // 選んだまま変換している途中の文字も捨てる（書いている途中の文字と同じ — 読み直した中身では書けないかもしれない。
        // spec 20261208-1200-canvas-type-to-edit）
        discardTypeComposition();
        // 動かしている途中（移動・リサイズ・矢印・範囲選択・パン）はやめる — 続けると古い doc の位置を新しい doc に書き、
        // pointerup で古い snapshot を undo に積む（次の undo が外の変更を黙って戻す）
        cancelInteraction();
        load(content);
        S.undo = [];
        S.redo = [];
        S.screenBases = [];   // 画面は host の中身そのものになった（前に送った・受けた中身の基準は使わない）
        render();
    }

    /** 取り込み待ちを delay ms 後に試す（まだ入力・ドラッグ・保存待ちなら待ち直す） */
    function scheduleExternalApply(delay) {
        if (!S || !S.extQueue) { return; }
        clearTimeout(S.extTimer);
        S.extTimer = setTimeout(function () {
            if (!S) { return; }
            S.extTimer = 0;
            tryApplyQueued();
        }, delay);
    }

    function tryApplyQueued() {
        if (!S || !S.extQueue) { return; }
        if (externalBusy()) { scheduleExternalApply(EXTERNAL_RETRY_MS); return; }
        applyQueued();
    }

    /** ポインタ操作の途中の状態を捨てる（混ぜられない外の変更で doc を読み直すとき・貼り付けの取り消し） */
    function cancelInteraction() {
        S.drag = null;
        S.miniDrag = false;
        if (S.dom.rubber) { S.dom.rubber.hidden = true; }
        if (S.dom.tempLine) { S.dom.tempLine.setAttribute('d', ''); }
        showSnapGuides(null);   // Shift で吸い付いていた補助線（spec 20261208-1204-canvas-shift-straighten D1）
        markConnectTarget(null);
        // つなぐ先の候補・メニュー・ポップアップも閉じる（元の item・線が無くなっているかもしれない）
        closePopups();
        S.dom.root.classList.remove('canvas-root--panning');
        // レイヤーの一覧の並べ替え・名前の入力もやめる（そのレイヤーが無くなっているかもしれない — spec 20261207-1141-canvas-layers）
        endLayerDrag();
        if (S.layerRename) { cancelLayerRename(); }
        endPaletteDrag();   // 図形の一覧からのドラッグもやめる（spec 20261207-1142-canvas-shapes-uml）
    }

    // ── init ──

    function on(target, type, fn, opts) {
        target.addEventListener(type, fn, opts);
        S.listeners.push([target, type, fn, opts]);
    }

    function destroy() {
        if (!S) { return; }
        closeConnectMenu(false);
        closeContextMenu(false);
        closeLinkPicker(false);
        // 書いているレイヤーの名前も残す（spec 20261207-1141-canvas-layers — 入力欄の blur を待たない。下の flushSave で送る）
        if (S.layerRename && !S.readOnly) { commitLayerRename(); }
        // 編集中の文字も保存する（タブを閉じる・ほかのファイルへ切り替える — 編集欄の blur を待たない）
        if (S.editing) {
            var ed = S.editing;
            var text = editedText(ed.el);
            endEditDom();
            if (!S.readOnly && M.isWritable(S.doc)) { applyEditedText(ed, text); }
        }
        // 選んだまま打ち始めて変換している途中の文字も残す（書いている途中の文字と同じ — spec 20261208-1200-canvas-type-to-edit）。変換の
        // 途中でロック・非表示になったレイヤーの item には書かない（canAppendTypedText — 確定したときと同じ）
        var rx = S.dom.typeReceiver, comp = S.typeComposing, compText = rx ? rx.textContent : '';
        S.typeComposing = null;
        var compIt = comp && comp.id && compText && !S.readOnly && M.isWritable(S.doc) ? M.findItem(S.doc, comp.id) : null;
        if (compIt && canAppendTypedText(compIt)) { applyEditedText({ kind: 'item', id: comp.id, section: null }, (compIt.text || '') + compText); }
        clearTimeout(S.cutFallbackTimer);
        clearTimeout(S.pasteFallbackTimer);
        if (S.exportJob) { clearTimeout(S.exportJob.timer); S.exportJob = null; }   // 作っている途中の画像は送らない
        // 「フレームにする」で画像を待っているものはやめる（閉じた canvas を変えない — spec 20261211-1911-canvas-frame-style-icon-frame D4）
        Object.keys(S.iconFrameJobs || {}).forEach(function (k) { clearTimeout(S.iconFrameJobs[k].timer); S.iconFrameJobs[k].done = true; });
        S.iconFrameJobs = {};
        S.framePick = null;
        endPaletteDrag();   // 図形の一覧からのドラッグの見本を残さない（spec 20261207-1142-canvas-shapes-uml）
        flushSave();
        S.listeners.forEach(function (l) { l[0].removeEventListener(l[1], l[2], l[3]); });
        if (rx && rx.parentNode) { rx.parentNode.removeChild(rx); }   // listener の無い受け口に focus・文字を残さない
        if (S.resizeObserver) { S.resizeObserver.disconnect(); }
        if (S.themeObserver) { S.themeObserver.disconnect(); }
        clearTimeout(S.saveTimer);
        clearTimeout(S.extTimer);   // 取り込み待ちの外の変更は上の flushSave が送る中身に重ねた（spec 20261215-1541-mcp-canvas-write D4）
        S = null;
    }

    /**
     * @param {object} opts
     *   container: HTMLElement / host: hostBridge / content: ファイルの中身（文字列 or オブジェクト）
     *   messages: i18n / imageBaseUri: 画像の相対パスの基点 URL / initialView: {x,y,scale}
     *   extractDropLinks(dataTransfer, event): D&D の独自 payload → fractal:// の配列（true なら処理済み）
     *   extractPasteLinks(clipboardData): 貼り付けの独自 payload（round2 D11: ツリーのコピー）→ fractal:// の配列（true なら処理済み）
     *   newCanvasDefaults: { id, title } — 空のファイル・id の無い中身の既定値（id = ファイル名 = In-App リンクの canvasId）
     */
    function init(opts) {
        if (S) { destroy(); }
        opts = opts || {};
        var container = opts.container || document.querySelector('.canvas-root') || document.body;
        S = {
            host: opts.host || window.hostBridge || null,
            messages: opts.messages || window.__canvasMessages || {},
            imageBaseUri: opts.imageBaseUri || window.__canvasImageBaseUri || '',
            extractDropLinks: opts.extractDropLinks || null,
            extractPasteLinks: opts.extractPasteLinks || null,
            newCanvasDefaults: (opts.newCanvasDefaults && typeof opts.newCanvasDefaults === 'object') ? opts.newCanvasDefaults : null,
            doc: null, readOnly: false, loadError: null,
            view: { x: 0, y: 0, scale: 1 },
            selected: {}, selectedEdges: {},
            undo: [], redo: [],
            itemCache: {}, linkInfo: {}, linkPending: {}, fileInfo: {}, filePending: {},
            imageRequests: {}, pasteRequests: {}, reqSeq: 0,
            editing: null, drag: null, clipboard: null, spaceDown: false,
            saveTimer: 0, pasteFallbackTimer: 0, cutFallbackTimer: 0, pendingCut: null, lastSentText: null,
            // spec 20261215-1541-mcp-canvas-write D4: 取り込みを待っている外の変更 { base: 画面にとっての基準, content: host の中身（送った中身を重ねたもの）}・
            // 見直しの timer・host と最近やり取りした中身（hash → 中身 — 外の変更の基準を baseHash で引く）・その中身の画面にとっての基準
            //（[{ text, base, kind }] — screenBaseOf）
            extQueue: null, extTimer: 0, recentTexts: null, syncedDoc: null, screenBases: [],
            pasteFallback: null,   // Cmd+V の fallback で貼った 1 歩（pasteFallback — 遅れて届いた paste で取り消す）
            listeners: [], miniTransform: null, miniDrag: false,
            connectMenu: null,   // つなぐ先の候補（openConnectMenu — 矢印のハンドル / Cmd+矢印）
            ctxMenu: null,       // 右クリックのメニュー（openContextMenu — round2 D4 / D5）
            linkPicker: null,    // 「リンクを置く」のポップアップ（openLinkPicker — round2 D5）
            pendingPick: null,   // つなぐ候補の「画像」「ファイル」で開いたファイルの選択（pickFilesFor — round2 D6）
            keyMove: null,       // 矢印キーで動かした最後の 1 歩（押し続けを 1 回の undo に — moveByKey）
            arrowsDown: {}, arrowRepeatAt: {},   // 押している矢印キーと最後の押し続けの repeat の時刻（Cmd+2 つの矢印 = 斜め — round2 D7）
            lineMode: false,     // 線を引くモード（ツールバーの「線」・L キー — spec 20261207-1140-canvas-lines D4。setLineMode）
            floatSig: null,      // 浮くパネルの今の中身（選んだもの・操作・状態 — 変わったときだけ作り直す。round2 D14）
            floatPop: null,      // 浮くパネルの出ている選択肢 { op }（色・線の種類・太さ・線の色）
            floatRoving: null,   // 浮くパネルの Tab の止まる操作（roving tabindex）
            // spec 20261207-1141-canvas-layers（どれもファイルには入れない）
            activeLayer: null,   // 今選んでいるレイヤーの id（'' = 暗黙の既定のレイヤー。null = まだ決めていない — activeLayerIndex）
            activeLayerChosen: false,   // 非表示・ロックのレイヤーを一覧でわざわざ選んだ（置くときに表示・ロック解除に戻す — activeLayerIndex）
            viewShown: {},       // 読み取り専用のレイヤーのこの画面の中だけの表示 / 非表示（id → visible — setViewLayerVisible）
            viewLayersOwned: false,   // 読み取り専用の中身の layers を写したか（applyViewVisibility — 呼び手のオブジェクトを書き換えない）
            layersOpen: false,   // 右のレイヤーの一覧を開いているか（setLayersPanelOpen）
            layersSig: null,     // 一覧の今の中身（変わったときだけ行を作り直す — renderLayersPanel）
            layerRename: null,   // 名前を書いている行 { id, input }（startLayerRename）
            layerDrag: null,     // 一覧の行を並べ替えているドラッグ { id, sy, moved, gap }（onLayersPanelPointerDown）
            suppressLayerClick: false,   // 並べ替えのドラッグを離した直後の click を「選ぶ」にしない
            // spec 20261207-1142-canvas-shapes-uml D2（どれもファイルには入れない）
            shapesOpen: false,   // 左の図形の一覧を開いているか（setShapesPanelOpen）
            shapePick: null,     // つなぐ候補の「図形…」で形を選んでいる { target, opened }（startShapePick）
            paletteDrag: null,   // 図形の一覧の見本・ツールバーのボタンのドラッグ { shape | icon | item, sx, sy, moved, ghost }（onShapesPanelPointerDown・onToolbarPointerDown）
            suppressShapeClick: false,   // 見本のドラッグを離した直後の click を「置く」にしない
            suppressToolbarClick: false,   // ツールバーのボタンのドラッグを離した直後の click を「置く」にしない（2026-12-16）
            shapeRoving: null,   // 図形の一覧の Tab の止まる見本の印（setShapeRoving — 形の値・'icon:' + アイコンの番号）
            // spec 20261207-1143-canvas-icon-libraries D4（どれもファイルには入れない）
            paletteTab: 'shapes',   // 図形の一覧のタブ（'shapes' | 'icons' — setPaletteTab）
            icons: null,         // host のアイコン集の一覧 { libraries, icons }（null = まだ届いていない — onCanvasIcons）
            iconsRequestId: null,   // 返事を待っている一覧の頼み（requestIcons）
            iconLibrary: '',     // 選んでいるアイコン集の key（'' = すべて）
            iconRequests: {},    // 置く頼み requestId → { world, connect, w, h }（chooseIcon → onIconPlaced）
            iconThumbs: new Map(),   // 見本の画像（集の key + '\n' + path → data URL。'' = 出せない）— canvas を開いている間だけ・古く使ったものから捨てる（iconThumbPut）
            iconThumbChars: 0,   // iconThumbs の data URL の文字数の合計（ICON_THUMB_CACHE_MAX_CHARS）
            iconThumbsPending: {},   // 頼んでいる見本の画像（同じものを 2 度頼まない — requestIconThumbs）
            iconThumbRequests: {},   // 見本の画像の頼み requestId → 頼んだ覚えの key（返事が来たら頼み中を外す — onIconThumbs）
            // spec 20261208-1200-canvas-type-to-edit（どれもファイルには入れない）
            typeComposing: null, // 受け口で変換している { id: 書き始める相手, interrupted: 途中でほかを押した }（onTypeCompositionStart）
            typeKeyMod: false,   // 最後の keydown が Cmd / Ctrl / Alt と一緒（その文字は受け口から書き始めない — onTypeBeforeInput）
            // spec 20261208-1204-canvas-shift-straighten（ファイルには入れない）
            snapGuides: null,    // Shift で吸い付いている間の補助線 { x, y }（world — showSnapGuides。パン・ズームで引き直す）
            // spec 20261208-1211-canvas-selection-image（ファイルには入れない）
            exportJob: null,     // 作っている画像 { id, mode, ids, eids, timer, building }（exportSelectionImage — 1 つずつ）
            exportSent: {},      // host へ送った画像の requestId → { mode, scaled, missing }（onImageExported で知らせる）
            // spec 20261211-1911-canvas-frame-style-icon-frame（ファイルには入れない）
            framePick: null,     // 「ほかの色…」で選んでいる { part, ids, top }（openFrameColorPicker — 選んでいる途中も 1 回の undo）
            iconFrameJobs: {},   // 「フレームにする」で画像を待っている requestId → { ids, timer }（convertIconsToFrames → onIconFrameImages）
            resizeObserver: null // viewport の大きさが変わったら浮くパネルを置き直す（Notes の側のパネルの開け閉め）
        };
        S.dom = buildDom(container);
        buildShapesPanel();
        load(opts.content);

        var vp = S.dom.viewport;
        on(vp, 'pointerdown', onPointerDown);
        on(window, 'pointermove', onPointerMove);
        on(window, 'pointerup', onPointerUp);
        on(window, 'pointercancel', onPointerUp);
        on(vp, 'dblclick', onDblClick);
        on(vp, 'wheel', onWheel, { passive: false });
        on(vp, 'dragover', onDragOver);
        on(vp, 'drop', onDrop);
        on(vp, 'auxclick', function (e) { if (e.button === 1) { e.preventDefault(); } });
        on(vp, 'contextmenu', onContextMenu);
        on(S.dom.root, 'keydown', onKeyDown);
        on(S.dom.root, 'keyup', onKeyUp);
        on(S.dom.root, 'copy', onCopy);
        on(S.dom.root, 'cut', onCut);
        on(S.dom.root, 'paste', onPaste);
        // spec 20261208-1200-canvas-type-to-edit: 選んだまま書き始める受け口（キー・clipboard のイベントは root の口がそのまま受ける）
        on(S.dom.root, 'focus', onRootFocus);
        if (S.dom.typeReceiver) {
            var rx = S.dom.typeReceiver;
            on(rx, 'blur', onTypeReceiverBlur);
            on(rx, 'compositionstart', onTypeCompositionStart);
            on(rx, 'compositionend', onTypeCompositionEnd);
            on(rx, 'beforeinput', onTypeBeforeInput);
            on(rx, 'input', onTypeInput);
        }
        // root は overflow: hidden でもスクロールはできる（変換中の文字・カーソルを見せようとしたブラウザが動かす）— いつも 0 に戻す
        on(S.dom.root, 'scroll', function () { if (S && (S.dom.root.scrollTop || S.dom.root.scrollLeft)) { S.dom.root.scrollTop = 0; S.dom.root.scrollLeft = 0; } });
        on(S.dom.toolbar, 'click', onToolbarClick);
        on(S.dom.toolbar, 'pointerdown', onToolbarPointerDown);   // 付箋・テキスト・四角・丸・ひし形・フレームのドラッグ（2026-12-16）
        // spec 20261213-2155-canvas-export-whole D1: 「書き出し」のボタンは Enter・Space・↓ でメニューを開く（canvas の受け口より先 — onExportButtonKey）。
        // Space の keyup の既定（ボタンの click）は止める — keydown で開いたメニューを keyup の click で閉じない
        on(S.dom.exportBtn, 'keydown', onExportButtonKey);
        on(S.dom.exportBtn, 'keyup', function (e) { if (e.key === ' ') { e.preventDefault(); } });
        // 置き方: ツールバー = 画面の真ん中 / つなぐ候補 = 元からつなぐ / 右クリックの横のメニュー = 右クリックした所（pickedPlacement）
        on(S.dom.fileInput, 'change', function () {
            var p = pickedPlacement(takePendingPick(S.dom.fileInput));
            handleImageFiles(S.dom.fileInput.files, p.world, p.connect);
        });
        on(S.dom.anyFileInput, 'change', function () {
            var p = pickedPlacement(takePendingPick(S.dom.anyFileInput));
            handlePickedFiles(S.dom.anyFileInput.files, p.world, p.connect);
        });
        // ファイルを選ばずに閉じた（つなぐ候補の「画像」「ファイル」から開いたなら、何も置かない）
        on(S.dom.fileInput, 'cancel', function () { takePendingPick(S.dom.fileInput); });
        on(S.dom.anyFileInput, 'cancel', function () { takePendingPick(S.dom.anyFileInput); });
        on(S.dom.miniCanvas, 'pointerdown', onMinimapPointer);
        on(S.dom.miniCanvas, 'pointermove', onMinimapPointer);
        on(S.dom.miniCanvas, 'pointerup', onMinimapPointer);
        // round2 D14: 浮くパネル。押しても focus を取らない（mousedown の既定 = focus の移動を止める — canvas のキーが効くまま）。
        // ホイールは下の canvas へ（パネルの上でもパン・ズームする）。既定の右クリックのメニューは出さない
        var fp = S.dom.floatPanel;
        on(fp, 'mousedown', function (e) { e.preventDefault(); });
        on(fp, 'click', onFloatPanelClick);
        on(fp, 'keydown', onFloatPanelKey);
        on(fp, 'wheel', onWheel, { passive: false });
        on(fp, 'contextmenu', function (e) { e.preventDefault(); e.stopPropagation(); });
        // spec 20261207-1141-canvas-layers D2: レイヤーの一覧。押しても focus は動かさない（名前の入力欄を除く — 浮くパネルと同じ）。
        // 既定の右クリックのメニューは名前の入力欄だけ（文字のコピー・貼り付け）
        var lp = S.dom.layersPanel;
        on(lp, 'mousedown', function (e) { if (!isLayerNameInput(e.target)) { e.preventDefault(); } });
        on(lp, 'click', onLayersPanelClick);
        on(lp, 'dblclick', onLayersPanelDblClick);
        on(lp, 'keydown', onLayersPanelKey);
        on(lp, 'pointerdown', onLayersPanelPointerDown);
        on(lp, 'contextmenu', function (e) { if (!isLayerNameInput(e.target)) { e.preventDefault(); } e.stopPropagation(); });
        on(window, 'pointermove', onLayerDragMove);
        on(window, 'pointerup', onLayerDragUp);
        on(window, 'pointercancel', onLayerDragUp);
        // spec 20261207-1142-canvas-shapes-uml D2: 図形の一覧。押しても focus は動かさない（検索欄を除く — レイヤーの一覧と同じ）。
        // 見本のドラッグで落とした所に置く。既定の右クリックのメニューは検索欄だけ
        var sp = S.dom.shapesPanel;
        // アイコン集を選ぶ欄（spec 20261207-1143-canvas-icon-libraries D4）も検索欄と同じ（押して開く・選ぶ）
        var ownsMouse = function (target) { return target === S.dom.shapesSearch || target === S.dom.iconsLibrary || (!!S.dom.iconsLibrary && S.dom.iconsLibrary.contains(target)); };
        on(sp, 'mousedown', function (e) { if (!ownsMouse(e.target)) { e.preventDefault(); } });
        on(sp, 'click', onShapesPanelClick);
        on(sp, 'keydown', onShapesPanelKey);
        on(sp, 'pointerdown', onShapesPanelPointerDown);
        on(sp, 'contextmenu', function (e) { if (!ownsMouse(e.target)) { e.preventDefault(); } e.stopPropagation(); });
        on(window, 'pointermove', onPaletteDragMove);
        on(window, 'pointerup', onPaletteDragUp);
        on(window, 'pointercancel', onPaletteDragUp);
        // つなぐ先の候補の外を押した: 何も作らずに閉じる（capture — 押した所のいつもの処理より先に）
        on(window, 'pointerdown', function (e) {
            if (S && S.connectMenu && !S.connectMenu.el.contains(e.target)) { closeConnectMenu(); }
            // 右クリックのメニュー・「リンクを置く」のポップアップの外も同じ（round2 D4 / D5）。ボタンから開いたメニュー（ツールバーの「書き出し」—
            // spec 20261213-2155-canvas-export-whole D1）のそのボタンは除く — その click が閉じる（ここで先に閉じると click が開き直す）
            if (S && S.ctxMenu && !S.ctxMenu.el.contains(e.target) && !(S.ctxMenu.anchor && S.ctxMenu.anchor.contains(e.target))) { closeContextMenu(); }
            if (S && S.linkPicker && !S.linkPicker.el.contains(e.target)) { closeLinkPicker(); }
            // 浮くパネルの選択肢も、パネルの外を押したら閉じる（round2 D14）
            if (S && S.floatPop && !S.dom.floatPanel.contains(e.target)) { closeFloatPop(false); }
            // 図形の一覧で形を選んでいる間（つなぐ候補の「図形…」）に一覧の外を押した: 何も置かずにやめる（spec 20261207-1142-canvas-shapes-uml D2）。
            // ツールバーの「図形」は除く — その click が一覧を閉じ、選ぶ形もやめる（setShapesPanelOpen。ここで先に閉じると click が開き直す）
            if (S && S.shapePick && !S.dom.shapesPanel.contains(e.target) && !isShapesToolButton(e.target)) { cancelShapePick(false); }
            // 受け口で変換している途中にどこかを押した: focus が動く途中で来る確定は書き始めずに末尾へ足すだけ（onTypeCompositionEnd —
            // spec 20261208-1200-canvas-type-to-edit）
            if (S && S.typeComposing) { S.typeComposing.interrupted = true; }
        }, true);
        // webview から focus が出た・閉じる: 編集中の文字ごと保存する（D6）
        on(window, 'blur', function () { if (S) { S.spaceDown = false; S.arrowsDown = {}; endPaletteDrag(); saveEditingTextNow(); } });
        on(window, 'pagehide', function () { if (S) { saveEditingTextNow(); } });
        on(window, 'resize', function () { if (S) { scheduleMinimap(); updateFloatPanel(); } });
        if (typeof ResizeObserver === 'function') {
            // viewport の大きさが変わった（Notes の側のパネル・左右の一覧の開け閉め）: 浮くパネルとミニマップの「見えている範囲」の枠
            S.resizeObserver = new ResizeObserver(function () { if (S) { updateFloatPanel(); scheduleMinimap(); } });
            S.resizeObserver.observe(S.dom.viewport);
        }
        // spec 20261212-1730-canvas-zorder-step-frame-fill D1: テーマ（地の色）が変わったらミニマップを描き直す — フレームの中の色は地の色と混ぜた色
        // （画面の item は CSS の color-mix がそのまま変わるが、ミニマップは描いたときの色のまま残る）。fractal.theme（data-fr-theme）と OS の配色（auto）
        if (typeof MutationObserver === 'function') {
            S.themeObserver = new MutationObserver(function () { if (S) { scheduleMinimap(); } });
            S.themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-fr-theme'] });
        }
        var schemeMq = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)') : null;
        if (schemeMq && typeof schemeMq.addEventListener === 'function') { on(schemeMq, 'change', function () { if (S) { scheduleMinimap(); } }); }

        if (S.host && typeof S.host.onMessage === 'function') { S.host.onMessage(onHostMessage); }

        // レイヤーが 2 枚からの canvas・1 枚でも非表示かロックのレイヤーの canvas は一覧を開いて始める（非表示・ロックのレイヤーがある
        // こと — 見えない・選べない理由 — が見える。spec 20261207-1141-canvas-layers D2）
        var startLayers = M.layerInfo(S.doc).list;
        S.layersOpen = startLayers.length > 1 || startLayers.some(function (l) { return !l.implicit && (l.hidden || l.locked); });
        render();
        if (opts.initialView && typeof opts.initialView.scale === 'number') {
            S.view = { x: Number(opts.initialView.x) || 0, y: Number(opts.initialView.y) || 0, scale: clampScale(opts.initialView.scale) };
            applyView();
        } else if (S.doc.items.length || S.doc.edges.length) {   // 線だけの canvas も（自由な線 — spec 20261207-1140-canvas-lines）
            fitToScreen();
        }
        return api;
    }

    var api = {
        init: init,
        destroy: destroy,
        handleHostMessage: function (m) { onHostMessage(m); },
        /** 現在の doc（深いコピー） */
        getDoc: function () { return S ? M.clone(S.doc) : null; },
        isReadOnly: function () { return !!(S && S.readOnly); },
        getView: function () { return S ? { x: S.view.x, y: S.view.y, scale: S.view.scale } : null; },
        setView: function (v) { if (!S) { return; } S.view = { x: Number(v.x) || 0, y: Number(v.y) || 0, scale: clampScale(Number(v.scale) || 1) }; applyView(); },
        getSelection: function () { return S ? { items: selectedIds(), edges: Object.keys(S.selectedEdges) } : null; },
        /** レイヤーの画面の状態（spec 20261207-1141-canvas-layers — ファイルに入れないもの）: { active: 今選んでいるレイヤーの id, open: 一覧を開いているか } */
        getLayerState: function () { return S ? { active: S.doc ? M.layerInfo(S.doc).list[activeLayerIndex(M.layerInfo(S.doc))].id : null, open: !!S.layersOpen } : null; },
        /** 図形の一覧の画面の状態（spec 20261207-1142-canvas-shapes-uml D2 — ファイルに入れないもの）: { open: 開いているか, picking: つなぐ形を選んでいるか } */
        getShapesState: function () { return S ? { open: !!S.shapesOpen && !S.readOnly, picking: !!S.shapePick } : null; },
        /** item（無ければ矢印）を選んで viewport の真ん中に出す（検索の結果から開いたとき）。見つからなければ false */
        focusItem: function (id) { return S ? focusItem(id) : false; },
        /** 画面座標にリンクカードを置く（D&D の受け口から使う） */
        addLinksAt: function (urls, clientX, clientY) {
            if (!S) { return []; }
            var w = (typeof clientX === 'number' && typeof clientY === 'number') ? toWorld(clientX, clientY) : null;
            return addLinkCards((urls || []).filter(function (u) { return FRACTAL_LINK_RE.test(String(u)); }), w);
        },
        flushSave: function () { if (S) { flushSave(); } },
        undo: function () { if (S) { undo(); } },
        redo: function () { if (S) { redo(); } }
    };

    window.FractalCanvas = api;
})();
