// Internationalization support - Static require map version
//
// esbuild バンドル対応（sprint 20260802-212934-aws-sdk-migration / R-1）:
//   旧実装は `require(path.join(__dirname, '..', 'locales', `${locale}.js`))` の
//   variable require で out/locales/*.js を実行時 disk 読みしていた。esbuild で
//   src/extension.ts → out/extension.js に一本化すると messages.ts も畳み込まれ
//   __dirname が out/ になり `../locales` が repo 直下の存在しない locales/ を指して
//   ロケール全滅（英語 fallback）になる。→ 静的 require マップ（LOCALE_LOADERS）に
//   置換し、esbuild が locale モジュールをバンドルに畳み込むようにする。
//   相対パスは src/i18n/messages.ts から src/i18n/locales/*.ts への TS ソース相対
//   （`./locales/<locale>`）。build-locales.js は src/i18n/locales/*.ts を
//   out/locales/*.js にコンパイルする（非バンドル経路の互換のため据え置き）が、
//   バンドル経路はこの静的 require で解決される。

// Type definitions
export interface Messages {
  // FR-FLV (sprint 20260817-053313): folder link / folder view（host 通知・ダイアログ）
  folderLinkAddLabel: string;
  folderLinkRelinkLabel: string;
  folderLinkRenamePrompt: string;
  folderLinkDuplicate: string;
  folderLinkSelfReference: string;
  folderLinkInvalid: string;
  folderLinkBroken: string;
  folderViewOpenFailed: string;
  folderViewNewMarkdownPrompt: string;
  folderViewNewFolderPrompt: string;
  folderViewInvalidName: string;
  folderViewNameConflict: string;
  folderViewOperationFailed: string;
  folderViewMoveIntoSelf: string;
  folderViewMoveExdev: string;
  folderViewNoFolderDrop: string;
  folderViewMoveInUnsupported: string;
  folderViewTrashFailed: string;
  folderViewMovePartialFail: string;
  folderViewMoveCopyUnverified: string; // spec 20261207-1323 CRS-AC-7: ゴミ箱が無く、移動先の写しを確かめられなかったので元を残した
  folderViewRenameStranded: string;     // spec 20261208-1354: 大文字小文字だけの付け直しの途中で失敗し、元の名前にも戻せなかった（{name} = 今の名前）
  // FR-OIF (sprint 20260827-172802): outliner「Import folder...」の host 側 modal / 通知。
  // 消費側は host の t() なので Messages 側に置く（webview label() が読む importFolderMenu は
  // WebviewMessages 側 — generator_failures 2026-08-22 の interface 帰属ミスを避ける）。
  importFolderConfirm: string;        // {count} プレース（modal 本文）
  importFolderConfirmProceed: string; // modal の実行ボタン
  importFolderTooMany: string;        // 上限超過（件数/深さ）— コピー 0 で中断
  importFolderSkipped: string;        // {count} プレース（個別失敗の集計）
  // spec 20261119-1746-html-asset-import: HTML・md の参照先（画像・ファイル）を運べなかったときの host 通知（{name} / {count}）
  htmlAssetsFinderNoPath: string;     // VS Code 版の Finder D&D（場所が届かない）
  htmlAssetsDropNoPath: string;       // それ以外の host（Electron 等）で場所が取れなかった D&D
  htmlAssetsOutsideSkipped: string;   // 元のフォルダの外を指す参照（コピーせずリンクも元のまま）
  htmlAssetsCopyFailed: string;       // コピーに失敗した参照
  htmlAssetsTruncated: string;        // 上限（2000 ファイル / 深さ 20）
  // FR-SND / NFR-MSEL-03 (sprint 20260901-075849): 送る系の完了通知 + batch 集計（すべて host t()）
  sendToOutlinerDone: string;         // {count} / {skipped} プレース
  sendToOutlinerNoOutline: string;    // TASK-46: `.out` 未オープンで「Outliner に送る」を押した時の通知（取り込み 0）
  sendToLinkedfdDone: string;         // {count} / {name} / {skipped} プレース
  batchDndSummary: string;            // {count} / {skipped} / {failed} プレース
  // TASK-38 (NFR-MSEL-03): md → outliner 取込の単一経路の失敗通知。
  // batch 経路では出さない（集計 1 回に一本化）。旧実装は非 localize の英語ハードコードだった。
  notesImportMdIntoOutFailed: string;
  // TASK-39 (FR-MSEL-04 / reviewer iteration 3 QUAL3-4): note ツリー複数選択 D&D の modal / 上限通知。
  // Import folder 用の importFolder* とは**文言だけ**分ける（フォルダも階層深度も無い操作なので
  // "from this folder" / "20 levels deep" が事実に反する）。閾値定数は共有のまま
  //（第 3 の上限実装を作らない = checkBatchLimit が FOLDER_IMPORT_* を使い続ける）。
  batchTransferConfirm: string;       // {count} プレース（modal 本文）
  batchTransferConfirmProceed: string; // modal の実行ボタン（TASK-41 = DSN-15。
                                       // 本文だけ差し替えて Import ボタンを残すと操作と不一致になる）
  batchTransferTooMany: string;       // 上限超過 — 0 件処理で中断
  // FR-FDP-09 / NFR-FDP-06（sprint 20260910-053026・TASK-05）: 集計通知の内訳。
  // （同名衝突の 3 択の文言 5 キーは ADRL-0132 で廃止 — sprint 20260930-192647）
  // 🔴 消費側は **host の t()**（`vscode.window.showInformationMessage` の通知）なので Messages 側。
  //    webview の label() は読まない（帰属は消費関数で決める = generator_failures 2026-08-22）。
  folderTransferSummary: string;      // {folders} {files} プレース（何が動いたか = undo が無いため唯一の手がかり）
  folderTransferExcluded: string;     // {count} プレース（受け手が扱えない種別の除外件数）
  // FR-EXF (sprint 20260827-172802 第 2 ラウンド): Export folder の host 側 modal / 通知。
  // 消費側は host の t() なので Messages 側（webview の label() が読む exportFolderMenu は WebviewMessages）。
  exportFolderConfirm: string;        // {count} プレース（modal 本文）
  exportFolderConfirmProceed: string; // modal の実行ボタン
  exportFolderDone: string;           // {folders} {files} {skipped} プレース（完了通知）
  exportFolderInvalidDest: string;    // 出力先が note 配下（Notes 面のガード）
  notesExternalDropFailed: string;
  openMarkdownFirst: string;
  numberOfRows: string;
  numberOfColumns: string;
  enterValidNumber: string;
  // PDF export (sprint 20260802-075012-md-pdf-export). Interpolated messages
  // (Done/Failed/CssSkipped) は trailing-separator 方式で末尾に `+ value` 連結する
  // (既存 messages の imageDirSet 等と同じ / design system.md: toast(pdfExportDone + dest))。
  pdfExportNoTarget: string;
  pdfExportBrowserNotFound: string;
  pdfExportProgress: string;
  pdfExportDone: string;
  pdfExportFailed: string;
  pdfExportCssSkipped: string;
  // spec 20261213-2155-canvas-export-whole D10: 印刷が時間切れ（やり直さずに止めた — md の PDF の通知）
  pdfExportTimedOut: string;
  imageDirChanged: string;
  fileModifiedExternally: string;
  // 移行ゲート + 移行完了 toast + 翻訳系エラー (sprint 20260813-073112-host-message-i18n)。
  // migrationDone* の interpolation は trailing-separator 方式 (pdfExportDone と同じ):
  // `t('migrationDoneBackup') + backupPath + t('migrationDoneRecovery')` のように値を挟んで連結する。
  mgTitle: string;
  mgDesc: string;
  mgSummaryPages: string;
  mgSummaryImages: string;
  mgSummaryFiles: string;
  mgMigrate: string;
  mgMigrating: string;
  mgFailed: string;
  mgUnknownError: string;
  mgRetry: string;
  migrationDoneBackup: string;
  migrationDoneRecovery: string;
  migrationDoneUnresolved: string;
  translateSaveFailedPagesDir: string;
  translateSaveFailedParse: string;
  /** TASK-77 / FR-OPF-01: 壊れた .out を無言で開かないためのエラー文言 */
  noteOpenFailed: string;
  translateSaveFailed: string;
  translateSaveNoOutFile: string;
  translateSaved: string;
  terminologyUpdateFailed: string;
  terminologyUpdated: string;
  terminologyUploading: string;
  terminologyFileNotSet: string;
  // ADRL-0141: 設定の整理（AWS の認証を 1 つに・AWS CLI の認証・用語集 1 つ・移行の通知）
  terminologyIsName: string;          // {name}
  awsCredentialsNotFound: string;
  awsKeysIncomplete: string;
  // spec 20261207-1238-s3-sync-merge: S3 同期の進捗・知らせ（host t()。processed・total・file などのプレースあり）
  s3SyncComparing: string;
  s3SyncProgressUpload: string;
  s3SyncProgressDownload: string;
  s3SyncProgressMerge: string;
  s3SyncProgressDelete: string;
  s3SyncSummary: string;
  s3SyncKeptBothFiles: string;
  s3SyncDeleteFailed: string;
  s3SyncNoBase: string;
  s3SyncUnsafeSkipped: string;
  s3SyncCaseSkipped: string;          // 〃 大文字小文字だけが違う名前（count・files）
  s3SyncDeletedFiles: string;         // 〃 消したファイル（files）
  s3SyncDeletesDeclined: string;      // 〃 確かめて消さなかった（count）
  s3SyncUnreadableSkipped: string;    // 〃 読めなかったフォルダ・ファイル（count・files）
  s3SyncBusySkipped: string;          // 〃 同期の間に書き換わり続けた（count・files）
  s3SyncLocalUnreadable: string;      // 〃 note のフォルダが読めない（dir）
  s3SyncRetryExhausted: string;
  s3SyncBusy: string;
  s3SyncConflictLabel: string;
  s3SyncConfirmDeletes: string;
  s3SyncConfirmDeletesDetail: string;
  s3SyncConfirmDelete: string;
  s3SyncConfirmRestore: string;
  // spec 20261211-1506-s3-auto-sync D6: 自動同期の知らせ（host t()。note・details・local・remote・reason のプレースあり）
  s3AutoSyncNotice: string;           // 両方残した・消せなかった・消さずに止めた（note・details）
  s3AutoSyncDeletesHeld: string;      // D5 で消さずに止めた（local・remote）
  s3AutoSyncFailed: string;           // 同期できなかった（note・reason — 続いている間 1 回だけ）
  s3AutoSyncNeedsFirstSync: string;   // 同期の基準がまだ無い — 最初の同期はボタンで（note）
  s3AutoSyncWatchFailed: string;      // note のフォルダを見張れない（note・reason）
  s3SyncWaitingForAutoSync: string;   // 手動の同期が、走っている自動同期の終わりを待っている（進捗の文）
  // spec 20261214-0000-gdrive-sync: Google Drive 同期の文（相手の名前が入る文だけ — ほかは上の s3Sync* と同じ鍵を使う。notes-gdrive-sync の
  // GDRIVE_SYNC_TEXTS）。プレースは S3 の同じ文と同じ名前
  gdriveSyncComparing: string;
  gdriveSyncDeleteFailed: string;      // count・files
  gdriveSyncRetryExhausted: string;    // file
  gdriveSyncConfirmDeletes: string;    // local・remote
  gdriveSyncConfirmDeletesDetail: string;
  gdriveAutoSyncNotice: string;        // note・details
  gdriveAutoSyncDeletesHeld: string;   // local・remote
  gdriveAutoSyncFailed: string;        // note・reason
  gdriveAutoSyncNeedsFirstSync: string; // note
  gdriveAutoSyncWatchFailed: string;   // note・reason
  // 〃 ログイン（gdrive-account）・Drive の失敗（notes-gdrive-sync の gdriveErrorText）
  gdriveNotAvailable: string;          // この版ではクライアントが入っていない — 自分のクライアントを設定に入れると使える
  gdriveSigningIn: string;             // 進捗の通知（ブラウザでログインを待っている）
  gdriveSignedIn: string;              // account
  gdriveSignInTimeout: string;
  gdriveSignInNoDriveAccess: string;   // 同意の画面で Drive の許可を外した
  gdriveSignInFailed: string;          // reason
  gdriveSignInDenied: string;          // reason（Google の画面でログインが終わらなかった — 取り消し access_denied のほかの理由）
  gdriveSignInBrowserFailed: string;   // ブラウザを開けなかった
  gdriveSignInRemoteWindow: string;    // リモートの窓で、Google の返事を手元の PC の loopback へ転送できない — 手元の窓でログインする（D1 の改め）
  gdriveSignedOut: string;
  gdriveRevokeFailed: string;          // reason（手元は消した・Google に取り消しを送れなかった）
  gdriveBrowserDone: string;           // ブラウザのタブに出す（受け取った）
  gdriveBrowserFailed: string;         // ブラウザのタブに出す（受け取れなかった）
  gdriveNeedsSignIn: string;
  gdriveSignInExpired: string;         // invalid_grant（取り消された・期限切れ）
  gdriveFolderMissing: string;         // note の Drive のフォルダが見えない（消された・ほかのアカウント・ほかのクライアント）— 何もしない
  gdriveFolderTrashed: string;         // note の Drive のフォルダが Google Drive のゴミ箱の中 — 何もしない（戻すか、つなぎ直す）
  gdriveRateLimited: string;           // 呼び出しの上限で待って取り直しても続いた
  gdriveOffline: string;
  gdriveError: string;                 // reason（Google の文）
  gdriveNotLinked: string;             // note に Drive のフォルダがまだ無い
  // 2026-12-14: 同期の間の画面（sync-lock）と Remote Delete & Upload / Local Delete & Download の段の文（前は英語のまま・見出しは S3 決め打ち）
  syncOverlayTitle: string;  // 同期の間の画面の見出し（{remote} = S3 / Google Drive）
  syncOverlayHint: string;  // 同期の間の画面の案内
  syncOverlayPreparing: string;  // 同期の間の画面の最初の段
  syncStepListing: string;  // Local Delete & Download: 相手の一覧
  syncStepDownloadStart: string;  // Local Delete & Download: 受け取り始め
  syncStepDownloaded: string;  // Local Delete & Download: 受け取った件数（{count}）
  syncStepDeletingLocal: string;  // Local Delete & Download: 手元を消す
  syncStepDeletingRemote: string;  // Remote Delete & Upload: 相手を消す
  syncStepUploadStart: string;  // Remote Delete & Upload: 送り始め
  syncStepUploaded: string;  // Remote Delete & Upload: 送った件数（{count}）
  syncStepRduComplete: string;  // Remote Delete & Upload の終わり
  syncStepLddComplete: string;  // Local Delete & Download の終わり
  // spec 20261214-0000-gdrive-sync D7: 同期をはじめる同期先に同じ名前のノートがもうある（聞く — S3 と Drive で同じ）
  syncSameNameS3: string;              // name・location
  syncSameNameGDrive: string;          // name
  syncSameNameDetail: string;          // next
  syncSameNameDetailFresh: string;     // next（この note はまだ空 — 同じノートなら受け取る）
  syncSameNameSame: string;            // ボタン: 同じノート — それと同期する
  syncSameNameDifferent: string;       // ボタン: 別のノート — next にする（next）
  syncReceiveNotEmpty: string;         // 作ったばかりの note に受け取る前に、その note に書いたものができた — 受け取らずに止めた（何も変えていない）
  // 〃 S3 / Google Drive にあるノートを開く（コマンド fractal.openNoteFromRemote）
  openRemoteNoteTitle: string;
  openRemoteNotePickTarget: string;    // S3 か Google Drive かを選ぶ
  openRemoteNoteS3NoBucketShort: string; // 選ぶ一覧の S3 の行（その Fractal の S3 の置き場所が無い）
  openRemoteNoteNotSignedIn: string;   // 選ぶ一覧の Google Drive の行（ログインしていない）
  openRemoteNoteNotAvailable: string;  // 〃（この版では使えない）
  openRemoteNoteS3NoBucket: string;    // その Fractal の S3 の置き場所を Fractal の設定の画面の欄で決める（2026-12-15 の改め）
  openRemoteNoteOpenSettings: string;  // ボタン（設定を開く）
  openRemoteNoteOpenFractalSettings: string;  // ボタン（その Fractal の設定の画面の S3 の置き場所の欄へ）
  openRemoteNoteGDriveSignIn: string;  // Drive のノートを見るにはログイン
  openRemoteNoteSignIn: string;        // ボタン
  openRemoteNoteGDriveWhere: string;   // 場所の名前（マイドライブ › Fractal）
  openRemoteNoteListing: string;       // where
  openRemoteNoteNone: string;          // where
  openRemoteNotePickNote: string;      // where
  openRemoteNoteAlreadyHere: string;   // name・path（このコンピューターにもうある）
  openRemoteNoteOpenIt: string;        // ボタン
  openRemoteNoteCopy: string;          // ボタン
  openRemoteNoteParent: string;        // 置くフォルダを選ぶダイアログ
  openRemoteNoteParentButton: string;
  openRemoteNoteName: string;          // ノートのフォルダの名前の欄
  openRemoteNoteNotEmpty: string;      // name（もうあって中身がある）
  openRemoteNoteDownloading: string;   // name・where
  openRemoteNoteFailed: string;        // name・reason（開かない — もう一度このコマンドで同じ空のフォルダを選ぶ）
  // spec 20261214-1335-sync-global-defaults: 全体の同期先が使えないわけ・すべて同期（D1・D6）
  syncGlobalNoBucket: string;  // 全体の同期先が S3 でその Fractal の S3 の置き場所が無い（同期しない — わけ）
  syncGlobalBadName: string;  // ノートのフォルダの名前が全体の同期先のフォルダの名前に使えない
  syncGlobalNone: string;  // 全体の同期先が無い（全体の同期先に合わせる）
  syncAllTitle: string;  // すべて同期の進み具合の見出し
  syncAllProgress: string;  // index・total・name
  syncAllAlreadyRunning: string;
  syncAllNoNotes: string;
  syncAllSummary: string;  // synced・held・skipped・failed
  syncAllSyncedList: string;  // names
  syncAllFailedList: string;  // names（わけつき）
  syncAllSkippedList: string;  // names（わけつき）
  syncAllStoppedList: string;  // names（すべて同期を途中でやめたので同期していない）
  syncAllNoLocation: string;  // 飛ばしたわけ: 同期先が無い（全体の同期先も無い）
  syncAllFolderMissing: string;  // 飛ばしたわけ: フォルダが見つからない
  syncAllNeedsMigration: string;  // 飛ばしたわけ: 古いフォルダの形
  syncAllCancelled: string;  // 止めたわけ: 確かめ（同じ名前・保存していない文書）を閉じた
  syncAllHeldList: string;  // names（止めた — わけつき: 消すのを止めた・確かめを閉じた）
  syncAllHeldDeletes: string;  // 止めたわけ: 消すかどうかの確かめを閉じた（決めるまで消さない）
  syncAllAboutNote: string;  // name・text（すべて同期の間の確かめ・まとめに入れるノートごとの知らせ — どのノートの話か）
  // spec 20261216-0102-mcp-remaining-parity D9: この PC から初めて送る行き先（同期の基準の無いノートと同期先の組）へ送る前の確かめ
  syncFirstSendMessage: string;     // location（s3://…/ か syncFirstSendGDriveWhere）
  syncFirstSendDetail: string;      // 初めての行き先は誰が決めても確かめる・行き先に入れる人は読める
  syncFirstSendButton: string;      // ボタン: 送る
  syncFirstSendGDriveWhere: string; // name（マイドライブ › Fractal › name）
  syncFirstSendAllMessage: string;  // count（すべて同期 — まとめて 1 回）
  syncFirstSendAllLine: string;     // name・location（一覧の 1 行）
  syncFirstSendAllMore: string;     // count（一覧に出しきれなかった数）
  syncFirstSendAllDetail: string;   // 閉じたら一覧のノートは送らずに飛ばす
  syncFirstSendDeclined: string;    // すべて同期の結果のわけ（送っていない）
  syncUnsavedChanges: string;  // 同期の前: VS Code のエディタで保存していない文書がある（確かめの見出し）
  syncUnsavedChangesDetail: string;  // count
  syncUnsavedSave: string;  // ボタン
  syncUnsavedDiscard: string;  // ボタン（その文書の変更を捨てる）
  syncUnsavedCancel: string;  // ボタン
  // spec 20261214-1335-sync-global-defaults（2026-12-14 の改め）: 「Fractal の設定」の画面（Fractal List の行・Notes の見出しの ⚙）
  fractalSettingsTitle: string;  // 「Fractal の設定」の画面の見出し（name）
  fractalSettingsClose: string;  // 〃 閉じるボタン（画面を閉じて、開く前の画面に戻る）
  fractalSettingsSync: string;  // 〃 同期の見出し
  fractalSettingsEnabled: string;  // 〃 有効・無効
  fractalSettingsOn: string;  // 〃 pill
  fractalSettingsOff: string;  // 〃 pill
  fractalSettingsTarget: string;  // 〃 同期先をまだ持たないノートの同期先
  fractalSettingsOffNote: string;  // 〃 同期がオフのとき（欄を薄く押せない形で出す — 2026-12-15 の改め）
  fractalSettingsS3Location: string;  // 〃 S3 の置き場所の欄（その Fractal の sync.s3Location — 2026-12-15 の改め）
  fractalSettingsS3Placeholder: string;  // 〃 その欄の placeholder
  fractalSettingsS3Save: string;  // 〃 ボタン
  fractalSettingsS3Where: string;  // 〃 S3 の場所の例（root）
  fractalSettingsS3Empty: string;  // 〃 欄が空のとき（S3 の置き場所が無い — 入れてもらう。共通の設定 fractal.s3Bucket は無い: 2026-12-15 の改め）
  fractalSettingsS3Invalid: string;  // 〃 使えない形
  fractalSettingsDriveWhere: string;  // 〃 Google Drive の場所
  fractalSettingsDriveSignedIn: string;  // 〃 account
  fractalSettingsDriveSignedOut: string;  // 〃
  fractalSettingsDriveSigningIn: string;  // 〃 ブラウザでのログインを待っている
  fractalSettingsDriveNotAvailable: string;  // 〃 この版では使えない
  fractalSettingsDriveSettings: string;  // 〃 ボタン（設定 fractal.googleDrive.clientId を開く）
  fractalSettingsSignIn: string;  // 〃 ボタン
  fractalSettingsSignOut: string;  // 〃 ボタン
  fractalSettingsAuto: string;  // 〃 この PC の自動同期
  fractalSettingsDelay: string;  // 〃 秒数（seconds — すべての Fractal で共通）
  fractalSettingsDelayChange: string;  // 〃 リンク（設定 fractal.s3AutoSyncDelay を開く）
  fractalSettingsHint: string;  // 〃 説明
  fractalSettingsNotes: string;  // 〃 ノートの見出し
  fractalSettingsNotesCount: string;  // 〃 count
  fractalSettingsSyncAll: string;  // 〃 ボタン（その Fractal のノート）
  fractalSettingsSyncAllRunning: string;  // 〃 すべて同期が走っている
  fractalSettingsOpenRemote: string;  // 〃 ボタン（受け取ったノートはその Fractal に足す）
  fractalSettingsUnreadable: string;  // 〃 .fractal を読めない（error）
  fractalSettingsNoFractal: string;  // 〃 Fractal がまだ無い（コマンド）
  // spec 20261216-0347-icon-library-manager D6 / D3 / D5: アイコン集の画面（iconLibraryManager.ts — host の t()。{…} は画面・host が埋める）
  iconLibrariesTitle: string;  // アイコン集の画面の見出し（タブの名前）
  iconLibrariesClose: string;  // 〃 閉じるボタン（画面を閉じて、開く前の画面 — キャンバスなど — に戻る）
  iconLibrariesIntro: string;  // 〃 説明（file = 置き場のファイル）
  iconLibrariesMine: string;  // 〃 一覧の見出し
  iconLibrariesEmpty: string;  // 〃 集が無いとき
  iconLibrariesNameAria: string;  // 〃 名前の欄の読み上げ（folder）
  iconLibrariesMoveUp: string;  // 〃 ボタン ↑
  iconLibrariesMoveDown: string;  // 〃 ボタン ↓
  iconLibrariesRemove: string;  // 〃 ボタン ×（フォルダは残す）
  iconLibrariesAddFolder: string;  // 〃 ボタン
  iconLibrariesImportZip: string;  // 〃 ボタン
  iconLibrariesCount: string;  // 〃 アイコンの数（count）
  iconLibrariesStatusMissing: string;  // 〃 集の様子
  iconLibrariesStatusNotFolder: string;  // 〃
  iconLibrariesStatusUnreadable: string;  // 〃
  iconLibrariesStatusInvalid: string;  // 〃
  iconLibrariesStatusEmpty: string;  // 〃
  iconLibrariesStatusTruncated: string;  // 〃（数の後ろに続ける）
  iconLibrariesVendors: string;  // 〃 各社の見出し
  iconLibrariesVendorsHint: string;  // 〃 各社の説明（押したときだけ取りに行く・利用規約）
  iconLibrariesOpenPage: string;  // 〃 ボタン（D5 — 画面の言語のページ）
  iconLibrariesDownload: string;  // 〃 ボタン（D3）
  iconLibrariesTerms: string;  // 〃 ボタン（D5 — 使い方の決まり）
  iconLibrariesImportedAt: string;  // 〃 取り込んだ版（version・date）
  iconLibrariesNotImported: string;  // 〃
  iconLibrariesBusyPage: string;  // 〃 進み具合
  iconLibrariesBusyDownload: string;  // 〃（received・total — MB）
  iconLibrariesBusyDownloadNoTotal: string;  // 〃（received）
  iconLibrariesBusyExtract: string;  // 〃（done・total）
  iconLibrariesMax: string;  // 〃 集の数の上限（max）
  iconLibrariesStoreBroken: string;  // 〃 置き場が壊れている・読めない（why・file）
  iconLibrariesStoreReadOnly: string;  // 〃 置き場が読み取り専用・新しい版（file）
  iconLibrariesStoreWhyJson: string;  // 〃 わけ
  iconLibrariesStoreWhyShape: string;  // 〃
  iconLibrariesStoreWhyLarge: string;  // 〃
  iconLibrariesStoreWhyRead: string;  // 〃
  iconLibrariesMigrated: string;  // 〃 前の設定から移した（count — D2）
  iconLibrariesPickFolder: string;  // 〃 フォルダを選ぶ画面のボタン
  iconLibrariesPickFolderTitle: string;  // 〃 フォルダを選ぶ画面の見出し
  iconLibrariesPickZipTitle: string;  // 〃 zip を選ぶ画面の見出し
  iconLibrariesAdded: string;  // 〃 知らせ（name）
  iconLibrariesDuplicate: string;  // 〃 同じフォルダ（name）
  iconLibrariesDuplicateName: string;  // 〃 同じ名前（name）
  iconLibrariesRemoved: string;  // 〃（name）
  iconLibrariesTooMany: string;  // 〃（max）
  iconLibrariesBadFolder: string;  // 〃 足せないフォルダ（why）
  iconLibrariesImportedOk: string;  // 〃 取り込んだ（name・version・count）
  iconLibrariesUpdatedOk: string;  // 〃 新しい版にした（name・version・count）
  iconLibrariesUpToDate: string;  // 〃 最新です（name・version）
  iconLibrariesSkipped: string;  // 〃 取り出さなかったファイル（count — D4）
  iconLibrariesPageOpened: string;  // 〃 ページを開いた（vendor — D3）
  iconLibrariesFailNotFound: string;  // 〃 取り込めないわけ（vendor）
  iconLibrariesFailFetch: string;  // 〃（vendor・detail）
  iconLibrariesFailHttp: string;  // 〃（vendor・detail）
  iconLibrariesFailTimeout: string;  // 〃（vendor）
  iconLibrariesFailRedirect: string;  // 〃 決まったホストの外（detail）
  iconLibrariesFailTooLarge: string;  // 〃 100MB を超える
  iconLibrariesFailBadZip: string;  // 〃 壊れた zip（detail）
  iconLibrariesFailTooManyFiles: string;  // 〃
  iconLibrariesFailTooBig: string;  // 〃
  iconLibrariesFailNoIcons: string;  // 〃
  iconLibrariesFailWrite: string;  // 〃（detail）
  iconLibrariesFailStore: string;  // 〃（detail）
  iconLibrariesFailBusy: string;  // 〃
  iconLibrariesFailCancelled: string;  // 〃
  iconLibrariesFailZipMissing: string;  // 〃
  iconLibrariesProgressTitle: string;  // 〃 VS Code の進み具合の通知の見出し（vendor）
  iconLibrariesTermsConfirm: string;  // D8: 初めて取り込むときの利用規約の確かめ（vendor）
  iconLibrariesTermsRead: string;  // 〃 規約のページを開くボタン
  iconLibrariesTermsAccept: string;  // 〃 同意して取り込むボタン
  iconLibrariesTermsDecline: string;  // 〃 やめるボタン
  iconLibrariesTermsAcceptedAt: string;  // 〃 各社の行の様子（date）
  iconLibrariesTermsDeclined: string;  // 〃 やめたときの知らせ（vendor）
  iconLibrariesFailTermsNotAccepted: string;  // 〃 同意していないので落とさなかった（vendor）
  // 〃 2 回目のレビュー: .fractal を書けない（7 つの言語 — Fractal の設定の画面で書くとき）・Fractal の同期先に合わせたことをほかの PC へ知らせる
  registryWriteFailed: string;  // .fractal を書けなかった（file・reason）
  registryReadOnly: string;  // そのわけ: 読み取り専用のファイル（書かずに断った）
  syncAdoptNotAnnounced: string;  // Fractal の同期先に合わせたあと、前の同期先へ新しい同期先を送れなかった（location・reason）
  syncAdoptPreviousGone: string;  // そのわけ: 前の同期先にノートがもう無い
  syncAdoptDriveFolder: string;  // 前の同期先が Drive のときの場所の名前（name）
  // spec 20261207-1238-s3-sync-merge AC-4: コマンド「同期の基準を掃除」
  syncBaseCleanTitle: string;
  syncBaseCleanPlaceholder: string;
  syncBaseCleanItemDetail: string;
  syncBaseCleanBusy: string;
  syncBaseCleanNoteMissing: string;   // 〃 note のフォルダが見つからない（自動では消さない）
  syncBaseCleanConfirm: string;
  syncBaseCleanConfirmDetail: string;
  syncBaseCleanDelete: string;
  syncBaseCleanDone: string;
  syncBaseCleanNone: string;
  syncBaseCleanPruned: string;
  // spec 20261207-1238-s3-sync-merge D4: コマンド「S3 の同期のゴミ箱を空にする」
  s3TrashNoNote: string;
  s3TrashNoBucket: string;
  s3TrashEmpty: string;
  s3TrashConfirm: string;
  s3TrashConfirmDetail: string;
  s3TrashDelete: string;
  s3TrashDone: string;
  translateFailed: string;
  translateTerminologyMissing: string; // {name}
  settingsMigratedAwsTranslateKept: string;       // S3 用と翻訳用のキーが違ったときの見出し（modal）
  settingsMigratedAwsTranslateKeptDetail: string; // {s3Key} / {translateKey} プレース（先頭 4 字・末尾 4 字だけ）
  settingsOpenAws: string;
  settingsMigratedTerminologyRenamed: string; // {name}
  settingsMigrationFailed: string;   // {error}
  reload: string;
  ignore: string;
  enterUrl: string;
  enterLinkText: string;
  enterImageDir: string;
  imageDirCleared: string;
  forceRelativeNo: string;
  forceRelativeYes: string;
  forceRelativePrompt: string;
  forceRelativeTitle: string;
  imageDirSet: string;
  relativePathOn: string;
  failedToCopyImage: string;
  failedToSaveImage: string;
  imageFileNotFound: string;
  failedToProcessImage: string;
  selectImage: string;
  selectFileToCompare: string;
  // File attachment
  enterFileDir: string;
  fileDirSet: string;
  fileDirCleared: string;
  failedToSaveFile: string;
  failedToProcessFile: string;
  fileNotFound: string;
  fileNotFoundOrUnsafe: string;
  // FR-MV-01: Move Other Note
  notesMoveNoOtherNote: string;
  notesMoveOtherNotePick: string;
  notesMoveFailed: string;
  notesMoveDone: string;
  forceRelativeFileNo: string;
  forceRelativeFileYes: string;
  forceRelativeFilePrompt: string;
  forceRelativeFileTitle: string;
  // v12: D&D file import
  dropFolderRejected: string;
  dropFileTooLarge: string;
  dropImportFailed: string;
  // MD-45/46/47: drawio
  drawioFilenamePromptTitle: string;
  drawioFilenamePromptPlaceholder: string;
  // Theme migration (sprint 20260509-185557-minimal-settings-foundation)
  themeMigrationNotice: string;
  // spec 20261201-1713-canvas: キャンバスの host の通知（t()）
  canvasCannotOpen: string;
  canvasImageTooLarge: string;
  canvasImageSaveFailed: string;
  canvasFileTooLarge: string;      // spec 20261207-0011-canvas-round2 D9: ファイルのカードの実体が大きすぎる（50MB）
  canvasFileSaveFailed: string;
  canvasReloadedExternal: string;
  canvasNotSaved: string;
  canvasNotSavedMissing: string;
  canvasRestoredByOtherApp: string;
  // spec 20261208-1235-canvas-as-attachment: md・ノードのキャンバス（開く・作る）
  canvasAttachmentNotFound: string;
  canvasAttachmentCreateFailed: string;
  // spec 20261207-1323-cleanup-reference-safety: Clean Unused Files（notesCleanupCommand — {name} {count} {notes} {size} {index} {total} {kinds}）
  cleanupNoNotes: string;
  cleanupProgressTitle: string;
  cleanupProgressNote: string;
  cleanupNothingFound: string;
  cleanupNothingFoundSomeSkipped: string;
  cleanupSkippedSummary: string;
  cleanupSkippedHeader: string;
  cleanupSkippedItem: string;
  cleanupQuickPickTitle: string;
  cleanupQuickPickPlaceholder: string;
  cleanupSelectAll: string;
  cleanupDeselectAll: string;
  cleanupDone: string;
  cleanupKept: string;
  cleanupFailed: string;
  cleanupReasonNoteMissing: string;
  cleanupReasonLedgerMissing: string;
  cleanupReasonLedgerUnreadable: string;
  cleanupReasonLedgerKept: string;
  cleanupReasonUnknownKind: string;
  cleanupReasonLegacyLayout: string;
  cleanupReasonMigrationCheckFailed: string;
  cleanupReasonOutUnreadable: string;
  cleanupReasonCanvasUnreadable: string;
  cleanupReasonMdUnreadable: string;
  cleanupReasonHtmlUnreadable: string;
  cleanupReasonFolderUnreadable: string;
  cleanupReasonUnsavedEditor: string;
  // spec 20261207-1323-cleanup-reference-safety: 移動・削除の後始末（shared/cleanup-reasons — {reasons} {names} {name}）
  cleanupReasonFolderTooLarge: string;
  /** {name} = 作り直した台帳の印（outline.note.rebuilt-…）。開いたときに outline.note が空・無かった note（spec 20261207-1323 CEN-02 / CU-01） */
  cleanupReasonLedgerRebuilt: string;
  /** ほかの登録した note からの参照を集められなかった（登録簿を読めない） */
  cleanupReasonOtherNotesUnreadable: string;
  // spec 20261211-1033-db-relations-two-way: DB リンク（双方向）のつながり（outline.relations）を書けなかった知らせと、Clean Unused Files の
  // 見つからない組（{a} {b} = つながりの両側の「アウトライン.列」・{count} = 組の数）
  dbRelationsUnreadable: string;
  dbRelationsWriteFailed: string;
  cleanupDanglingPairsItem: string;
  cleanupDanglingPairsDetail: string;
  cleanupDanglingPairsDone: string;
  cleanupReasonRelationsUnreadable: string;
  moveKeptUnchecked: string;
  deleteKeptUnchecked: string;
  folderViewMoveKeptUnchecked: string;
  sourceTrashFailed: string;
  moveSubjectKept: string;
  deleteSubjectKept: string;
  // spec 20261208-1235-canvas-as-attachment（レビュー F11）: ツリーのキャンバスを消す・移すとき、md・ノードも持っていたので本体を残した
  deleteKeptOwnedCanvas: string;
  moveKeptOwnedCanvas: string;
}

export interface WebviewMessages {
  // FR-FLV (sprint 20260817-053313): folder link / folder view（webview UI）
  folderLinkAdd: string;
  folderLinkRelink: string;
  folderLinkRemove: string;
  folderLinkBroken: string;
  folderViewOpenFailed: string;
  folderViewSearchPlaceholder: string;
  folderViewRefresh: string;
  // FR-OIF-01: outliner ヘッダー ≡ メニューの「Import folder...」（webview の i18n が読む）
  importFolderMenu: string;
  // FR-EXF-01 / FR-NCM-01（第 2 ラウンド）: ≡ と node 右クリックで共有するラベル（webview の i18n が読む）
  exportFolderMenu: string;
  importMdFilesMenu: string;
  importFilesMenu: string;
  notesShowHiddenFiles: string;
  folderViewTruncated: string;
  folderViewNoMatch: string;
  folderViewEmpty: string;
  folderViewNewMarkdown: string;
  folderViewNewFolder: string;
  folderViewNoFolderDrop: string;
  folderViewMoveInUnsupported: string;
  // FR-SND / FR-MSEL-05 (sprint 20260901-075849): 送る系メニュー + 複数選択の除外通知。
  // 🔴 消費側が webview（label() = window.__outlinerMessages）なので **WebviewMessages** に置く
  //（Messages に置くと全 locale で英語固定になる — generator_failures 2026-08-22 の同一失敗クラス）
  sendToOutlinerMenu: string;
  sendToLinkedfdMenu: string;
  sendToLinkedfdNoLinks: string;
  // FR-SND-02 rev2（2026-09-04）: 「Outliner に送る」の送り先サブメニューで `.out` が 0 件のときの通知（webview が出す）
  sendToOutlinerNoOutlines: string;
  // count プレースを持つ。⚠️ このブロックのコメントに閉じ波括弧を書かないこと —
  // 既存 TC-VFB-04 が最初の閉じ波括弧で WebviewMessages ブロックの終端を判定するため
  batchDndFoldersSkipped: string;
  // FR-MSEL-04 R3（TASK-45）: 複数選択から除外した .out の件数通知（note ツリー = webview が dragend で出す）
  batchDndOutSkipped: string;
  batchDndCanvasSkipped?: string;   // spec 20261201-1713-canvas
  // W13: ツリーの複数選択 drag から外したフォルダ（folder link・仮想フォルダ）の件数通知（webview が dragend で出す）
  batchDndTreeFoldersSkipped: string;
  closeOutline: string;
  openOutline: string;
  openInTextEditor: string;
  toggleSourceMode: string;
  copyPath: string;
  bold: string;
  italic: string;
  strikethrough: string;
  heading1: string;
  heading2: string;
  heading3: string;
  heading4: string;
  heading5: string;
  heading6: string;
  unorderedList: string;
  orderedList: string;
  taskList: string;
  blockquote: string;
  inlineCode: string;
  textColor: string;
  textColorNone: string;
  codeBlock: string;
  // FR-B10: codeblock 折り返しトグルボタンの tooltip
  codeBlockWrap?: string;
  insertLink: string;
  insertImage: string;
  setImageDir: string;
  setFileDir: string;
  insertTable: string;
  horizontalRule: string;
  mermaidBlock: string;
  mathBlock: string;
  searchPlaceholder: string;
  replacePlaceholder: string;
  searchPrev: string;
  searchNext: string;
  toggleReplace: string;
  closeSearch: string;
  replace: string;
  replaceAll: string;
  caseSensitive: string;
  wholeWord: string;
  regex: string;
  addColLeft: string;
  addColRight: string;
  deleteCol: string;
  addRowAbove: string;
  addRowBelow: string;
  deleteRow: string;
  tableToggleHeader: string;
  tableMergeCells: string;
  tableUnmergeCells: string;
  tableFilterRows: string;
  // Status bar
  words: string;
  characters: string;
  lines: string;
  linesCount: string;
  livePreviewMode: string;
  sourceMode: string;
  relativePath: string;
  externalChangeToast: string;
  undo: string;
  redo: string;
  // Image directory source labels
  imageDirLabel: string;
  // Save directory picker (standalone md 限定 per-file 保存先)
  saveDirChoose: string;
  saveDirReset: string;
  recentFilesLabel: string;
  toggleRecent: string;
  /** spec 20261027-1142-recent-history-nav D3: Notes パネル最上段の Recent Back / Forward */
  notesHistoryBack: string;
  notesHistoryForward: string;
  imageDirSourceFile: string;
  imageDirSourceSettings: string;
  imageDirSourceDefault: string;
  // File directory source labels
  fileDirLabel: string;
  fileDirSourceFile: string;
  fileDirSourceSettings: string;
  fileDirSourceDefault: string;
  // Resource access range (FR-RR-05)
  resourceAccessOutOfRange: string;
  resourceAccessOutOfRangeCount: string;
  resourceAccessOpenSettings: string;
  // Notes left panel
  notesTabNotes: string;
  notesTabSearch: string;   // 20261016: Search タブ廃止後は検索 BOX の aria-label
  notesTabResults: string;  // 20261016 (D11): 検索すると現れる Results タブ
  notesNewFolder: string;
  notesOpenInNewTab: string;
  // FR-ONT-01/02/03 (sprint 20260906-024639): outliner node の右クリック「新規タブで開く」。
  // page と file は排他ではなく**両方持つ node では 2 項目が並ぶ**ため、ラベルを対象別に分ける
  // （同名 2 項目にすると判別不能 = 裁定 R7 rev）。webview 側の文言なので **WebviewMessages** に置く
  // （host 側 Messages に置くと全 locale 英語固定になる）。
  outlinerOpenPageInNewTab: string;
  outlinerOpenFileInNewTab: string;
  // spec 20261208-1235-canvas-as-attachment D6 / D7: outliner のノードのキャンバス（キャンバスにする・外す・開く — Make Page / Delete Page の隣）
  outlinerMakeCanvas: string;
  outlinerRemoveCanvas: string;
  outlinerOpenCanvas: string;
  outlinerCopyCanvasPath: string;  // キャンバスのノードの右クリック「キャンバスのパスをコピー」（.canvas の絶対パス — 2026-12-17 ユーザー依頼）
  outlinerOpenCanvasInNewTab: string;
  // 〃 D6 / D10: md の Cmd+/ の「キャンバス: キャンバスを足す」と、md の中のキャンバスの絵（題・空・開けない・開くのボタン）
  commandPaletteCanvas: string;
  addCanvas: string;
  canvasEmbedNewTitle: string;
  canvasEmbedEmpty: string;
  canvasEmbedCannotOpen: string;
  canvasEmbedTooLarge: string;
  canvasEmbedLoading: string;
  canvasEmbedOpen: string;
  canvasEmbedHint: string;
  canvasEmbedNoPreview: string;
  // FR-OCM-01 (sprint 20260818-183407): outliner 統合パスコピー
  outlinerCopyPath: string;
  outlinerDuplicate: string;
  // FR-MDM-01/02/03 (sprint 20260818-183407): md リンク context menu
  mdCopyLinkPath: string;
  mdCopyFullPath: string;
  mdDuplicateLink: string;
  // FR-FTM-01/02 (sprint 20260818-183407): tree +file / New link folder
  notesNewLinkFolder: string;
  notesAddFile: string;
  notesDuplicateItem: string;
  // FR-MLG-03 (sprint 20260818-183407): notes タブ context menu / aria / タイトル
  tabOpenInStandalone: string;
  tabOpenInOsDefaultApp: string;
  tabDuplicate: string;
  tabCloseOthers: string;
  tabCloseAria: string;
  tabNewAria: string;
  tabUntitled: string;
  notesNewOutline: string;
  notesNewMarkdownHere: string;
  // spec 20261201-1713-canvas
  notesNewCanvas?: string;
  notesNewCanvasHere?: string;
  notesCanvasTitlePlaceholder?: string;
  canvasPlaceLink?: string;
  // spec 20261201-1713-canvas: キャンバスの画面（canvas.js / canvas-render.js が window の i18n から読む）
  canvasAddSticky: string;
  canvasAddText: string;
  canvasAddRect: string;
  canvasAddEllipse: string;
  canvasAddDiamond: string;
  canvasAddFrame: string;
  canvasAddImage: string;
  canvasColor: string;
  canvasBringToFront: string;
  canvasSendToBack: string;
  /** spec 20261212-1730-canvas-zorder-step-frame-fill D3: 重なっている item を 1 つ越えて前 / 後ろへ（ツールバー・浮くパネル・右クリック） */
  canvasBringForward: string;
  canvasSendBackward: string;
  canvasDelete: string;
  canvasUndo: string;
  canvasRedo: string;
  canvasZoomOut: string;
  canvasZoomReset: string;
  canvasZoomIn: string;
  canvasFit: string;
  canvasCannotOpen: string;
  canvasReadOnlyVersion: string;
  canvasImageTooLarge: string;
  canvasImageSaveFailed: string;
  canvasFrameDefaultName: string;
  canvasLinkNotFound: string;
  canvasLinkKindMd: string;
  canvasLinkKindOut: string;
  canvasLinkKindNode: string;
  canvasLinkKindPage: string;
  canvasLinkKindFile: string;
  canvasLinkKindCanvas: string;
  canvasLinkKindLink: string;
  canvasImageMissing: string;
  canvasAddFile: string;            // round2 D1: ツールバー「ファイル」（どんなファイルでも置ける）
  canvasFileTooLarge: string;       // round2 D9: ファイルのカードの実体が大きすぎる（ツリーの添付の取り込みと同じ 50MB）
  canvasFileSaveFailed: string;
  canvasFileMissing: string;        // round2 D1: ファイルのカードの実体が無い
  canvasItemUnsupported: string;    // round2 D2: この版が知らない種類の item の枠
  canvasConnectHint: string;        // つなぐハンドル（上下左右の青丸 — round2 D12 / D13）の tooltip: ドラッグでつなぐ・クリックで作ってつなぐ
  canvasConnectMenuLabel: string;   // 矢印のハンドルを何もない所で離したときの候補（付箋・テキスト・図形）の名前
  canvasEdgeStartArrow: string;     // 選んだ矢印の始点の矢じり（切り替え）
  canvasEdgeEndArrow: string;       // 選んだ矢印の終点の矢じり（切り替え）
  canvasEdgeReverse: string;        // 選んだ矢印の向きを反対にする
  // spec 20261207-0011-canvas-round2 D4 / D5: 線の右クリックのメニュー・ツールバーの「線の種類」・「リンクを置く」のポップアップ
  canvasEdgeLineStyle: string;
  canvasEdgeStyleSolid: string;
  canvasEdgeStyleDashed: string;
  canvasEdgeStyleDotted: string;
  canvasEdgeWidth: string;
  canvasEdgeWidthThin: string;
  canvasEdgeWidthNormal: string;
  canvasEdgeWidthThick: string;
  canvasEdgeColorDefault: string;
  canvasEdgeEditLabel: string;
  canvasEdgeMenuLabel: string;
  canvasMenuLabel: string;
  canvasInsertMenuLabel: string;   // spec 20261208-1213-canvas-empty-context-insert D1: 何も無い所の右クリックの横のメニュー（置くもの）の名前
  canvasLinkPickerLabel: string;
  canvasLinkPickerSearch: string;
  canvasLinkPickerIncludeSub: string;
  canvasLinkPickerEmpty: string;
  canvasLinkPickerNoMatch: string;
  canvasLinkPickerLoading: string;
  canvasLinkPickerMore: string;
  canvasLinkKindSubpage: string;
  canvasDropSkipped: string;
  canvasReloadedExternal: string;
  // spec 20261207-0011-canvas-round2 D14: 選んだものの上に浮くパネル（名前・フレームの名前を変える・リンクカード / ファイルのカードを開く）
  canvasFloatPanelLabel: string;
  canvasTypeToEdit: string;   // spec 20261208-1200-canvas-type-to-edit: 選んだまま書き始める受け口（見えない入力欄）の読み上げの名前
  canvasRenameFrame: string;
  canvasOpen: string;
  canvasOpenInNewTab: string;
  canvasOpenInSidePanel: string;   // spec 20261211-0047-canvas-sidepanel-open D1: リンクカード・ファイルのカードをサイドパネルで開く
  // spec 20261207-1140-canvas-lines: ツールバーの「線」（L キー）・候補の「線だけ」・線の形（直線・折れ線・曲線）・線の端の丸の tooltip
  canvasLineTool: string;
  canvasLineOnly: string;
  canvasAddLine: string;  // 何も無い所の右クリックの「線」（右クリックした所に線を置く — 2026-12-16 ユーザー依頼）
  canvasEdgeRoute: string;
  canvasEdgeRouteStraight: string;
  canvasEdgeRouteElbow: string;
  canvasEdgeRouteCurve: string;
  canvasEdgeEndHint: string;
  // spec 20261211-1925-canvas-line-bend-points: 線の形の決め方（自動 / 手動）・形を元に戻す・曲がり点のメニュー（点を消す）・曲がり点の白い丸 /
  // 区間の青い点（直線・曲線 = 点を足す・直角の線 = 区間を平行に動かす）の tooltip
  canvasEdgeBendMode: string;
  canvasEdgeBendAuto: string;
  canvasEdgeBendManual: string;
  canvasEdgeBendReset: string;
  canvasEdgeBendDelete: string;
  canvasEdgeBendMenuLabel: string;
  canvasEdgeBendPointHint: string;
  canvasEdgeBendAddHint: string;
  canvasEdgeSegmentHint: string;
  // spec 20261207-1141-canvas-layers: 右のレイヤーの一覧（足す・閉じる・非表示・ロック・消す・名前）・レイヤーへ移す・知らせ
  // （canvasLayerDefaultName は n のプレースあり、canvasLayerShownForNew / ShownOnlyForNew / UnlockedForNew は name のプレースあり —
  // 置くときに表示・ロック解除の両方 / 表示だけ / ロック解除だけをしたとき。canvasLayerEdgesKept は count のプレースあり — item を
  // 消したときに残した非表示・ロックのレイヤーの線の本数）
  canvasLayers: string;
  canvasLayersClose: string;
  canvasLayerAdd: string;
  canvasLayerHide: string;
  canvasLayerLock: string;
  canvasLayerDelete: string;
  canvasLayerName: string;
  canvasLayerRowHint: string;
  canvasLayerDefaultName: string;
  canvasMoveToLayer: string;
  canvasLayerShownForNew: string;
  canvasLayerShownOnlyForNew: string;
  canvasLayerUnlockedForNew: string;
  canvasLayerEdgesKept: string;
  // spec 20261207-1142-canvas-shapes-uml: 左の図形の一覧（開け閉め・閉じる・検索欄・当てはまらない・つなぐ形を選ぶ案内）・つなぐ候補の「図形…」・
  // 浮くパネルの「形」・分類の名前・形の名前（基本・フローチャート・UML）・矢じりの形（なし・矢印・三角・ひし形 2 種）と右クリックの
  // 「始点 / 終点の矢じりの形…」・クラスの区画の名前・生存線の長さのハンドルの tooltip
  canvasShapes: string;
  canvasShapesClose: string;
  canvasShapesSearch: string;
  canvasShapesNoMatch: string;
  canvasShapesPickHint: string;
  canvasShapesPickPlaceHint: string;   // spec 20261208-1213-canvas-empty-context-insert D2: 右クリックのメニューの「図形…」で置く形を選ぶ案内（つながない）
  canvasShapeMore: string;
  canvasShapeKind: string;
  canvasShapeGroupBasic: string;
  canvasShapeGroupFlowchart: string;
  canvasShapeGroupUml: string;
  canvasShapeRounded: string;
  canvasShapeTriangle: string;
  canvasShapeParallelogram: string;
  canvasShapeHexagon: string;
  canvasShapeCylinder: string;
  canvasShapeCloud: string;
  canvasShapeCallout: string;
  canvasShapeFlowProcess: string;
  canvasShapeFlowDecision: string;
  canvasShapeFlowTerminator: string;
  canvasShapeFlowData: string;
  canvasShapeFlowDocument: string;
  canvasShapeFlowDatabase: string;
  canvasShapeUmlClass: string;
  canvasShapeUmlInterface: string;
  canvasShapeUmlActor: string;
  canvasShapeUmlUsecase: string;
  canvasShapeUmlComponent: string;
  canvasShapeUmlPackage: string;
  canvasShapeUmlNote: string;
  canvasShapeUmlLifeline: string;
  canvasShapeUmlActivation: string;
  canvasShapeUmlStart: string;
  canvasShapeUmlEnd: string;
  canvasShapeUmlFork: string;
  // spec 20261207-1143-canvas-icon-libraries: 図形の一覧の「アイコン」のタブ・検索欄・アイコン集を選ぶ欄（すべて）・集の知らせ（見つからない・
  // 空・一部だけ）・設定の案内と「設定を開く」・当てはまらない・置けなかった（大きすぎる）
  canvasIcons: string;
  canvasIconsSearch: string;
  canvasIconsLibrary: string;
  canvasIconsAllLibraries: string;
  canvasIconsLibraryMissing: string;
  canvasIconsLibraryEmpty: string;
  canvasIconsLibraryTruncated: string;
  canvasIconsLibraryInvalid: string;      // spec 20261207-1143: 集の知らせを理由ごとに（絶対パスでない・フォルダでない・読めない）
  canvasIconsLibraryNotFolder: string;
  canvasIconsLibraryUnreadable: string;
  canvasIconsLibraryCapped: string;       // 送るアイコンの合計の上限で一部だけ / 1 つも出していない集
  canvasIconsLibraryCappedNone: string;
  canvasIconsLibrariesOmitted: string;    // 集の数の上限で読まなかった集（上限の数と読まなかった数を差し込む）
  canvasIconsNone: string;
  canvasIconsAddLibrary: string;          // spec 20261216-0347-icon-library-manager D6: 集が無いときの「アイコン集を足す…」（アイコン集の画面を開く）
  canvasIconsManage: string;              // 〃 集があるときの「管理…」
  canvasIconsNoMatch: string;
  canvasIconTooLarge: string;
  canvasIconPlaceFailed: string;
  canvasEdgeHeadNone: string;
  canvasEdgeHeadArrow: string;
  canvasEdgeHeadTriangle: string;
  canvasEdgeHeadDiamond: string;
  canvasEdgeHeadDiamondFilled: string;
  canvasEdgeStartHead: string;
  canvasEdgeEndHead: string;
  canvasClassName: string;
  canvasClassAttributes: string;
  canvasClassOperations: string;
  canvasLifelineLengthHint: string;
  // spec 20261208-1211-canvas-selection-image: 選んだものを画像に（右クリック・浮くパネルの「…」・知らせ）。
  // canvasImageSavedAs と canvasImageSaveExists は name、canvasImageScaledDown は scale、canvasImageSomeMissing は count のプレースあり
  canvasCopyAsImage: string;
  canvasSaveAsImage: string;
  canvasMoreActions: string;
  canvasImageExporting: string;
  canvasImageCopied: string;
  canvasImageSavedAs: string;
  canvasImageCopyFailed: string;
  canvasImageExportFailed: string;
  canvasImageScaledDown: string;
  canvasImageSomeMissing: string;
  canvasImageSaveExists: string;
  // spec 20261213-2155-canvas-export-whole: ツールバーの「書き出し」のメニュー（キャンバス全体 — 画像としてコピー・画像として保存は上の 2 つ）と PDF の知らせ。
  // canvasPdfSavedAs と canvasPdfSaveExists は name、canvasWholeScaledDown と canvasPdfScaledDown は scale のプレースあり
  canvasExport: string;
  canvasSaveAsPdf: string;
  canvasWholeScaledDown: string;
  canvasPdfExporting: string;
  canvasPdfSavedAs: string;
  canvasPdfScaledDown: string;
  canvasPdfBrowserNotFound: string;
  canvasPdfSaveExists: string;
  canvasPdfSaveFailed: string;
  canvasPdfExportFailed: string;
  canvasPdfTimedOut: string;          // 印刷が時間切れ（D10 — 画像として保存を勧める）
  canvasPdfBusy: string;              // 同じキャンバスの PDF をまだ作っている（D11）
  // spec 20261211-1911-canvas-frame-style-icon-frame: フレームの角・色（まとめて・線・中）・アイコンを外す・アイコンをフレームにする（浮くパネル・右クリック）
  canvasFrameCorner: string;
  canvasFrameCornerRound: string;
  canvasFrameCornerSquare: string;
  canvasFrameColorAll: string;        // 色の選択肢の見出し: 線と中をまとめて
  canvasFrameColorStroke: string;     // 〃 線だけ
  canvasFrameColorFill: string;       // 〃 中だけ
  canvasFrameColorNone: string;       // 透明（線と中だけ）
  canvasFrameColorOther: string;      // ほかの色…（OS の色の選び方）
  canvasFrameColorReset: string;      // 元に戻す（今の色 — その欄を消す）
  canvasFrameColorMenu: string;       // 右クリックのメニューの「色…」
  canvasFrameRemoveIcon: string;
  canvasIconToFrame: string;
  // 2026-12-15: 複数を選んだときの浮くパネルの揃える（左・左右中央・右・上・上下中央・下）と等間隔（左右・上下）
  canvasAlignLeft: string;
  canvasAlignHCenter: string;
  canvasAlignRight: string;
  canvasAlignTop: string;
  canvasAlignVCenter: string;
  canvasAlignBottom: string;
  canvasDistributeHorizontal: string;
  canvasDistributeVertical: string;
  notesFavorite: string;
  notesUnfavorite: string;
  notesFavorites: string;
  notesMoveOtherNote: string;
  outlinerModeOutliner: string;
  outlinerModeDatabase: string;
  outlinerModeMindmap: string;
  outlinerGanttColStart: string;      // spec 20261207-1301-outliner-gantt: 新しく足す列の名前（開始日）
  outlinerGanttColEnd: string;        // 〃 新しく足す列の名前（終了日）
  outlinerGanttColAssignee: string;   // 〃 新しく足す列の名前（担当者）
  outlinerGanttScaleDay: string;
  outlinerGanttScaleWeek: string;
  outlinerGanttScaleMonth: string;
  outlinerGanttToday: string;
  outlinerGanttColumns: string;       // 〃 使う列（開始日・終了日・担当者）を選ぶボタン
  outlinerGanttNone: string;
  outlinerGanttCycle: string;         // 〃 輪になるつなぎ方を断ったとき
  outlinerGanttFamily: string;        // 〃 親と子をつなごうとしたとき
  outlinerGanttClearDates: string;
  outlinerGanttRemoveLink: string;
  outlinerGanttSummaryHint: string;   // 〃 親のバーの説明（子から自動）
  outlinerGanttLinkHint: string;      // 〃 バーの右端の取っ手の説明
  outlinerGanttMonthNames: string;    // 〃 12 か月の名前（カンマ区切り）
  outlinerGanttMonthYear: string;     // 〃 月と年の見出し（month と year のプレースあり）
  outlinerGanttWeekLabel: string;     // 〃 週の目盛り（月と日のプレースあり。fr / es は日/月の順）
  outlinerGanttLinkFamilyUnused: string;   // 〃 使っていない依存関係の説明（親と子のあいだ）
  outlinerGanttLinkCycleUnused: string;    // 〃 使っていない依存関係の説明（輪の上）
  outlinerGanttUsingColumns: string;  // 〃 同じ名前の既にある列を使うときの知らせ（列の名前のプレースあり）
  outlinerGanttToggle: string;        // spec 20261210-1832-gantt-in-database-view: データベースビューのヘッダーの「ガントチャートを表示」のボタンの文字（出している間は押した形）
  outlinerGanttShow: string;          // 〃 欄を出すときのボタンの説明（ガントチャートを表示）
  outlinerGanttHide: string;          // 〃 欄を隠すときのボタンの説明
  outlinerGanttIndependentHint: string;       // spec 20261211-1109-gantt-parent-frame: 独立の親のバーの説明（自分の日付）
  outlinerGanttParentDragHint: string;        // 〃 親のバーの動かし方の説明（真ん中・端・Option + ドラッグ）
  outlinerGanttOverflow: string;              // 〃 子が枠からはみ出したときの印の説明（日数 days と子の範囲 start・end のプレースあり）
  outlinerGanttGroupMoveTip: string;          // 〃 親を子孫と一緒に動かしている間の日数と件数（days・count のプレースあり）
  outlinerGanttFitToChildren: string;         // 〃 親の右クリック・印のメニューの「子に合わせる」
  outlinerGanttMakeIndependent: string;       // 〃 自動の親の右クリックの「この日付で独立させる」
  outlinerGanttWidenFrame: string;            // 〃 印のメニューの「枠を子に合わせて広げる（独立のまま）」
  outlinerGanttAlignStart: string;            // 〃 子の右クリックの「開始日を親の開始日に合わせる」
  outlinerGanttAlignEnd: string;              // 〃 子の右クリックの「終了日を親の終了日に合わせる」
  outlinerGanttFitParent: string;             // 〃 子の右クリックの「親を子に合わせる」
  outlinerGanttAlignClamped: string;          // 〃 前のタスクより前へ行けないので途中まで動かした知らせ（date のプレースあり）
  outlinerGanttWidenClamped: string;          // 〃 前のタスクより前へは枠を広げられないので途中まで広げた知らせ（date のプレースあり）
  outlinerGanttAutoCellHint: string;          // 〃 表の自動の親の日付のセルの説明（子から自動）
  outlinerGanttIndependentCellHint: string;   // 〃 表の独立の親の日付のセルの説明
  outlinerSwitchMode: string;
  outlinerPickDate: string;      // spec 20261207-1300: データベースモードの Date のセルのカレンダーのボタン
  outlinerPickTime: string;      // 〃 Date & Time の時刻のボタン
  outlinerShowOptions: string;   // 〃 選択肢のセルの ▾（候補をすべて出す）
  outlinerNoOptions: string;     // 〃 ▾ を押したが選択肢がまだ無い
  outlinerDbLinkType: string;          // spec 20261207-1302-outliner-db-link: 列の種類「DB リンク」（実験）
  outlinerDbLinkTarget: string;        // 〃 列を作るときの相手のアウトラインの見出し
  outlinerDbLinkTargetSearch: string;  // 〃 相手を名前で探す欄の placeholder
  outlinerDbLinkLoading: string;       // 〃 host の答えを待っている
  outlinerDbLinkNotInNote: string;     // 〃 note の外の .out（相手を選べない）
  outlinerDbLinkNoTargets: string;     // 〃 note に選べる .out が無い
  outlinerDbLinkNoMatch: string;       // 〃 絞り込みに合うものが無い
  outlinerDbLinkPickTarget: string;    // 〃 相手を選ばずに追加を押した
  outlinerDbLinkSelf: string;          // 〃 候補のうち開いているアウトライン自身の印
  outlinerDbLinkMissing: string;       // 〃 相手・ノードが無い（id は残す）
  outlinerDbLinkEmptyNode: string;     // 〃 文字の無いノード
  outlinerDbLinkShowNodes: string;     // 〃 セルの右端のボタン（ノードをすべて出す）
  outlinerDbLinkMore: string;          // 〃 一覧に出しきれない数（count のプレースあり）
  outlinerDbLinkTargetMissing: string; // 〃 一覧を開いたが相手のアウトラインが無い
  outlinerDbLinkNoNodes: string;       // 〃 相手にノードが無い
  outlinerDbLinkRemove: string;        // 〃 chip の ×
  outlinerDbLinkUnavailable: string;   // 〃 相手を読み込めない chip（見つからないのではない）
  outlinerDbLinkTooLarge: string;      // 〃 読み込めない理由: 相手が大きすぎる
  outlinerDbLinkTimeout: string;       // 〃 読み込めない理由: 拡張機能が答えない
  outlinerDbLinkTruncated: string;     // 〃 読み込めない理由: 相手のノードが多すぎて送っていない所
  outlinerColumnHide: string;          // spec 20261211-1033-db-relations-two-way: 列のメニューの「表示しない」（DB リンク列）
  outlinerColumnShow: string;          // 〃 列のメニューの「表示する」（隠した列の名前のプレースあり）
  outlinerDbRelDeleteTitle: string;    // 〃 DB リンク列を消す前に確かめるダイアログの見出し
  outlinerDbRelDeleteBody: string;     // 〃 その本文（相手のアウトラインの名前・組の数のプレースあり）
  outlinerDbRelDeleteSelfBody: string; // 〃 自分自身とつないだ列のときの本文（組の数のプレースあり）
  outlinerDbRelDeleteConfirm: string;  // 〃 消すボタン
  outlinerDbRelUnreadable: string;     // 〃 中間のファイルが壊れて読めないときのセルの文字
  outlinerDbRelUnreadableTitle: string; // 〃 その説明（セル・ヘッダーの title）
  outlinerDbRelDisconnected: string;   // 〃 つながりの切れた列（写した・移した列）のヘッダーの説明
  outlinerDbRelLegacy: string;         // 〃 前の形のまま移せない列のヘッダーの説明
  outlinerDbRelTargetNotInNote: string; // 〃 つなげる相手が同じ note の中に無い
  outlinerDbRelCreateFailed: string;   // 〃 列を作れなかった
  outlinerDbRelSaveFailed: string;     // 〃 セルの付け外しを保存できなかった（画面は元に戻る）
  outlinerDbLinkJumpHint: string;      // 〃 選んだセルの chip の説明（クリックで相手の行へ・Cmd か Ctrl のクリックで新しいタブ）
  outlinerDbRelTargetMissing: string;  // 〃 相手のアウトラインがこの note に無い列（別の note へ移した・ゴミ箱へ入れた）のヘッダーの説明
  outlinerDbRelCannotDelete: string;   // 〃 中間のファイルが読めない間は DB リンク列を消せないことの知らせ
  outlinerDbRelLegacyMissing: string;  // 〃 前の形の列のヘッダーの説明（リンク先が見つからない・読めないため移せなかった）
  outlinerDbRelLegacyFailed: string;   // 〃 前の形の列のヘッダーの説明（ほかの理由で移せなかった — 開き直すともう一度試す）
  tableColumnTypeDate: string;         // 〃 「列を追加」の種類 Date（ダイアログの文字を画面の言葉に揃える）
  tableColumnTypeDateTime: string;     // 〃 種類 Date and Time
  tableAddColumnCancel: string;        // 〃 「列を追加」のキャンセル
  tableAddColumnSubmit: string;        // 〃 「列を追加」の追加のボタン
  outlinerSearchPlaceholder: string;
  outlinerClearSearch: string;
  copy: string;
  copied: string;
  expandCodeBlock: string;
  imageDirLockedTitle: string;
  fileDirLockedTitle: string;
  outlinerSetPageDir: string;
  outlinerSetImageDir: string;
  outlinerSetFileDir: string;
  outlinerPinnedTags: string;
  outlinerRevealInFinder: string;
  notesToday: string;
  notesCollapsePanel: string;
  notesSearchPlaceholder: string;
  notesMatchCase: string;
  notesWholeWord: string;
  notesUseRegex: string;
  notesSearching: string;
  notesResults: string;
  notesSearchExploreResults: string;
  notesSearchOutlinerResults: string;
  notesSearchMarkdownResults: string;
  notesSearchFilesResults: string;
  notesSearchCanvasResults: string;   // spec 20261201-1713-canvas: 検索結果の Canvas セクション
  notesSearchCopyLink: string;   // spec 20261207-0012: 検索結果のファイル名の右クリック（ツリーの Copy In-App Link と同じ文字）
  notesSearchCopyFile: string;   // spec 20261207-0012: 同上（ツリーの行のコピーと同じ clipboard）
  notesSearchReferencedBy: string;
  notesRename: string;
  notesOpen: string;
  notesRevealInFinder: string;
  notesAttachTooLarge: string;
  notesDelete: string;
  notesDeleteFolder: string;
  notesUntitled: string;
  notesS3Save: string;
  notesS3Sync: string;
  notesS3RemoteDeleteUpload: string;
  notesS3LocalDeleteDownload: string;
  notesS3Cancel: string;
  notesS3Continue: string;
  notesS3CredSettings: string;  // region のプレースあり
  notesS3CredAwsCli: string;    // region のプレースあり
  notesS3CredInvalid: string;
  notesS3RemoteDeleteUploadConfirm: string;  // spec 20261207-1238-s3-sync-merge: 全消しの確かめ（path のプレースあり）
  notesS3LocalDeleteDownloadConfirm: string; // 〃
  notesS3AutoSyncPending: string;   // spec 20261211-1506-s3-auto-sync D6: 同期ボタンのそばの状態「あと N 秒」（seconds のプレースあり）
  notesS3AutoSyncSyncing: string;   // 〃 同期中
  notesS3AutoSyncSynced: string;    // 〃 HH:MM に同期（time のプレースあり）
  notesS3AutoSyncFailed: string;    // 〃 失敗（理由は title に出す）
  notesS3AutoSyncHeld: string;      // 〃 消すかどうかを決めていない（D5 — 中身は title に出す）
  notesS3AutoSyncNeedsFirstSync: string;   // 〃 同期の基準がまだ無い — 最初の同期はボタンで（中身は title に出す）
  notesS3PathNotSaved: string;      // spec 20261214-0000-gdrive-sync D7: 入力欄のパスが保存したものと違う（既定の同期先・別のノートの名前）
  notesSyncSection: string;         // 〃 D6: Tools タブの同期の見出し
  notesSyncTargetLabel: string;     // 〃 同期先の選択（S3 / Google Drive）の名前
  notesGDriveSync: string;          // 〃 Google Drive の同期のボタン
  notesGDriveSignIn: string;        // 〃 Google でログイン
  notesGDriveSigningIn: string;     // 〃 ブラウザでのログインを待っている
  notesGDriveSignOut: string;
  notesGDriveSignedInAs: string;    // 〃 ログインしているアカウント（account のプレースあり）
  notesGDriveSignedIn: string;      // 〃 アカウントが分からないとき
  notesGDriveNotSignedIn: string;
  notesGDriveNotAvailable: string;  // 〃 この版では使えない — 自分のクライアントを設定に
  notesGDriveOpenSettings: string;
  notesGDriveFolderLabel: string;   // 〃 note の Drive のフォルダ
  notesGDriveFolderPath: string;    // 〃 name のプレースあり
  notesGDriveFolderNone: string;    // 〃 まだ同期していない — 同期で作る（name のプレースあり）
  notesGDriveRelink: string;        // 〃 Drive のフォルダが見えない・ゴミ箱の中 — つなぎ直すボタン（作り直す・同じ名前のノートなら聞く）
  notesGDriveSwitchToS3: string;    // 〃 Drive をやめて S3 にする確かめの見出し
  notesGDriveSwitchToS3Confirm: string;  // 〃 name のプレースあり
  notesGDriveSwitch: string;        // 〃 確かめのボタン
  notesGDriveRemoteDeleteUploadConfirm: string;  // 〃 全消しの確かめ（name のプレースあり）
  notesGDriveLocalDeleteDownloadConfirm: string; // 〃
  notesGDriveAutoSyncHeld: string;           // 〃 同期ボタンのそばの状態（Drive の note — 消すかどうかを決めていない）
  notesGDriveAutoSyncNeedsFirstSync: string; // 〃 同期の基準がまだ無い
  // spec 20261214-1335-sync-global-defaults D2・D5: Tools タブの同期の欄の「このノート」— このノートの自動同期（この PC）・全体の同期先
  notesSyncNoteAutoLabel: string;  // このノートの自動同期（この PC だけ）の名前
  notesSyncAutoInherit: string;  // Fractal に従う（全体 = そのノートの Fractal — 2026-12-14 の改め）
  notesSyncAutoOn: string;
  notesSyncAutoOff: string;
  notesSyncAutoEffectiveOnNote: string;  // 実効の値（このノートの上書き）
  notesSyncAutoEffectiveOffNote: string;
  notesSyncAutoEffectiveOnGlobal: string;  // 実効の値（Fractal に従う — fractal のプレースあり）
  notesSyncAutoEffectiveOffGlobal: string;
  notesSyncAutoEffectiveOffFractalOff: string;  // 実効の値: そのノートの Fractal は同期しない（fractal のプレースあり）
  notesSyncAutoEffectiveOffNoFractal: string;  // 実効の値: どの Fractal にも入っていない
  notesSyncUsesGlobal: string;  // D1: 同期先が無い — その Fractal の同期先で同期する（fractal・location のプレースあり）
  notesSyncGlobalUnavailable: string;  // Fractal の同期先が今は使えない（fractal・reason のプレースあり）
  notesSyncAdoptGlobal: string;  // Fractal の同期先に合わせる
  notesSyncAdoptGlobalConfirm: string;  // その確かめ（location・current のプレースあり — ほかの PC も移ることも）
  notesSyncAdopt: string;  // その確かめのボタン
  notesSyncAutoNotRunning: string;  // 実効の自動同期はオンだが、まだ動かない（reason のプレースあり）
  notesSyncAutoNoLocation: string;  // そのわけ: 同期先がまだ無い
  notesSyncAutoNeedsFirstSync: string;  // そのわけ: この PC でまだ一度も最後まで同期していない（同期の基準が無い）
  // MD-47: Insert Drawio Diagram (Cmd+/ palette)
  insertDrawioDiagram?: string;
  // TBE-14: Outliner Table editor (TASK-B7 + TASK-B5/B6 + TASK-C2)
  tableAddColumn?: string;
  tableRemoveColumn?: string;
  tableConfirmRemoveColumn?: string;
  tableSearchOrCreate?: string;
  tableCreateOption?: string;
  tableColumnNameLabel?: string;
  tableColumnTypeLabel?: string;
  tableColumnTypeText?: string;
  tableColumnTypeMultiselect?: string;
  tableColumnTypeOutliner?: string;
  tableSearchPlaceholder?: string;
  // Task mode toggle / filter / archive (search bar buttons)
  taskModeOn?: string;
  taskModeOff?: string;
  taskFilterAllShown?: string;
  taskFilterActiveShown?: string;
  archiveCompleted?: string;
  archiveNoneFound?: string;
  archiveNotSupported?: string;
  // Task scope popup (shown when enabling task mode)
  taskScopePopupTitle?: string;
  taskScopeTopOnly?: string;
  taskScopeAll?: string;
  // FR-B06b: cmd 長押しショートカット HUD のカテゴリ見出し（本体リストは英語固定・見出しのみ i18n）
  shortcutHudTitleMd?: string;
  shortcutHudTitleOutliner?: string;
  shortcutHudTitleMindmap?: string;
  shortcutHudTitleTable?: string;
  shortcutHudTitleGantt?: string;     // spec 20261207-1301-outliner-gantt
  shortcutCatEditing?: string;
  shortcutCatNavigation?: string;
  shortcutCatSearch?: string;
  shortcutCatTask?: string;
  shortcutCatOther?: string;
  // FR-FV-08: file viewer ツールバーのアクション（webview は window.__outlinerMessages 経由で読む）
  viewerOpenInNewTab: string;
  viewerCopyPath: string;
  viewerCopyInAppLink: string;
  viewerExportFile: string;
  viewerCopyInAppLinkFailed: string;
  viewerAllowScripts: string;
  viewerOpenExternal: string;
  viewerFind: string;
  viewerOpenInStandalone: string;
  viewerZoomIn: string;
  viewerZoomReset: string;
  viewerZoomOut: string;
  viewerExpand: string;
  viewerClose: string;
  viewerFit: string;
  viewerActualSize: string;
  viewerProtectedFile: string;
  viewerTooLargeToRender: string;
  viewerBinaryFile: string;
  viewerLayoutApprox: string;
  viewerUnsupportedChart: string;
  viewerUnsupportedSmartArt: string;
  viewerUnsupportedImageFmt: string;
  viewerUnsupportedMath: string;
  viewerSheetHidden: string;
  viewerVerticalTextApprox: string;
  // drawio viewer（sprint 20261009-130815 / FR-DIO-06/07）
  viewerDrawioPage: string;
  viewerDrawioLayers: string;
  viewerDrawioLoading: string;
  viewerDrawioRenderFailed: string;
  drawioOpenInViewer: string;
}

// Supported locales
const SUPPORTED_LOCALES = ['en', 'ja', 'zh-tw', 'zh-cn', 'ko', 'es', 'fr'];

// Locale aliases
const LOCALE_ALIASES: Record<string, string> = {
  'zh-hant': 'zh-tw',
  'zh-hans': 'zh-cn',
  'zh': 'zh-cn',
};

// Current state
let currentLocale: string = 'en';
let currentMessages: { messages: Messages; webviewMessages: WebviewMessages } | null = null;
let fallbackMessages: { messages: Messages; webviewMessages: WebviewMessages } | null = null;

/**
 * Resolve locale to a supported one
 */
function resolveLocale(lang: string): string {
  const lower = lang.toLowerCase();
  
  // Exact match
  if (SUPPORTED_LOCALES.includes(lower)) {
    return lower;
  }
  
  // Alias match
  if (LOCALE_ALIASES[lower]) {
    return LOCALE_ALIASES[lower];
  }
  
  // Base language match (e.g., 'ja-JP' -> 'ja')
  const base = lower.split('-')[0];
  if (SUPPORTED_LOCALES.includes(base)) {
    return base;
  }
  
  return 'en';
}

/**
 * Resolve effective language from configured language and system language
 * @param configLang - 設定値 ('default' or 具体的なロケール)
 * @param systemLang - システム言語 (VSCode: vscode.env.language, Electron: app.getLocale())
 */
function resolveEffectiveLanguage(configLang: string, systemLang: string): string {
  if (!configLang || configLang === 'default') {
    return systemLang;
  }
  return configLang;
}

// Static require map（R-2/R-1 対策）: locale ごとにモジュールを丸ごと返す静的 loader。
// esbuild は静的文字列 require を辿ってバンドルに畳み込むため、実行時 disk 読み
// （旧 variable require）と違いバンドル環境でも locale が解決される。
// 返り値契約 `{ messages, webviewMessages }`（2 フィールド）は不変。
// SUPPORTED_LOCALES と 1:1（en/ja/zh-tw/zh-cn/ko/es/fr を全列挙）。
const LOCALE_LOADERS: Record<string, () => { messages: Messages; webviewMessages: WebviewMessages }> = {
  'en': () => require('./locales/en'),
  'ja': () => require('./locales/ja'),
  'zh-tw': () => require('./locales/zh-tw'),
  'zh-cn': () => require('./locales/zh-cn'),
  'ko': () => require('./locales/ko'),
  'es': () => require('./locales/es'),
  'fr': () => require('./locales/fr'),
};

/**
 * Load locale from the static require map.
 *
 * 旧実装の require.cache 削除（hot-reload 用）は除去した。静的 require はバンドルに
 * 畳み込まれ require.cache 操作が効かない（削除しても同一モジュールが再解決される）。
 * 設定変更時（initLocale 再呼び出し）は LOCALE_LOADERS を再度呼ぶだけで同一モジュール
 * 参照が返り、locale データは不変なので挙動は同等（旧 hot-reload は「同じ locale ファイルを
 * 再読込」するだけで、実データが動的に変わることはないため機能欠落なし）。
 */
function loadLocale(locale: string): { messages: Messages; webviewMessages: WebviewMessages } | null {
  try {
    const loader = LOCALE_LOADERS[locale];
    if (!loader) {
      console.error(`[Any MD] Unknown locale '${locale}' (not in LOCALE_LOADERS)`);
      return null;
    }
    const localeModule = loader();
    return {
      messages: localeModule.messages,
      webviewMessages: localeModule.webviewMessages,
    };
  } catch (error) {
    console.error(`[Any MD] Failed to load locale '${locale}':`, error);
    return null;
  }
}

/**
 * Initialize locale (called on activation and settings change)
 * @param configLang - 設定値 ('default' or 具体的なロケール)
 * @param systemLang - システム言語 (VSCode: vscode.env.language, Electron: app.getLocale())
 */
export function initLocale(configLang: string, systemLang: string): void {
  const lang = resolveEffectiveLanguage(configLang, systemLang);
  currentLocale = resolveLocale(lang);
  
  // Load fallback (English) first
  if (!fallbackMessages) {
    fallbackMessages = loadLocale('en');
    if (!fallbackMessages) {
      console.error('[Any MD] Failed to load fallback locale (en)');
    }
  }
  
  // Load current locale
  if (currentLocale === 'en') {
    currentMessages = fallbackMessages;
  } else {
    currentMessages = loadLocale(currentLocale);
    if (!currentMessages) {
      console.warn(`[Any MD] Falling back to English`);
      currentMessages = fallbackMessages;
      currentLocale = 'en';
    }
  }
  
  console.log(`[Any MD] Language: ${currentLocale} (configured: ${lang})`);
}

/**
 * Get translated message for extension
 */
export function t(key: keyof Messages): string {
  const messages = currentMessages?.messages || fallbackMessages?.messages;
  return messages?.[key] || key;
}

/**
 * Get current locale
 */
export function getLocale(): string {
  return currentLocale;
}

/**
 * Get webview messages for current locale
 */
export function getWebviewMessages(): WebviewMessages {
  const msgs = currentMessages?.webviewMessages || fallbackMessages?.webviewMessages || {} as WebviewMessages;
  console.log(`[Any MD] getWebviewMessages: locale=${currentLocale} bold="${msgs.bold}" outlinerMakePage="${(msgs as any).outlinerMakePage}"`);
  return msgs;
}

/**
 * Get list of supported locales
 */
export function getSupportedLocales(): string[] {
  return [...SUPPORTED_LOCALES];
}
