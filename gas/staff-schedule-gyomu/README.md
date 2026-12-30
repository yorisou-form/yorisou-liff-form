# 職員予定登録の業務管理GAS

V8の既存業務管理プロジェクトへStaffScheduleGyomu.gs、StaffScheduleSheet.gs の2本 と、共有の [core.js](../../staff-schedule/core.js) を同内容の gs として追加します。既存の doPost で本文の request.action が staff で始まる場合は、通常処理・ログ記録前に `return staffGyomuPost_(e)` へ分岐します。追加コードだけでは既存の入口は変わりません。

- [中継側](../staff-schedule-relay/README.md)と同一環境の STAFF_SCHEDULE_ENV、STAFF_SCHEDULE_RELAY_SECRET を設定し、STAFF_SCHEDULE_ENABLED は切替まで false にします。
- STAFF_SCHEDULE_SHEET_ID は[管理ブック](../../docs/staff-schedule-sheet-schema.md)の識別子、STAFF_SCHEDULE_PER_MINUTE は職員別の1分間の要求上限（既定30、全操作合算）です。staffRate. で始まる値は自動更新されます。
- STAFF_SCHEDULE_ANALYTICS_EXCLUDED は追加で除外する職員IDのJSON文字列配列です。未設定時は空配列です。
- 高度なCalendarサービス、ブック編集、本人カレンダーの読取・書込権限、タイムゾーン Asia/Tokyo を確認します。prod でのみ既存の getRepository_().findClients と isLapsedClient_ を使用します。
- test では STAFF_TEST_ALLOWED_CALENDAR_IDS と STAFF_TEST_ALLOWED_STAFF_IDS に、それぞれ専用カレンダーIDとテスト職員IDの空でないJSON文字列配列を設定します。両方に完全一致する本人のみ許可します。
- STAFF_TEST_CLIENT_SHEET_ID には架空データ専用ブックのIDを設定します。「テスト利用者」シートの先頭行は `env id name area address facility enabled` を順に1列ずつ配置し、全行の env を test にします。enabled が TRUE の行のみ検索・選択できます。設定不備時に本番台帳は参照しません。
- STAFF_ABSENCE_KEYWORDS はタイトルの部分一致語を縦棒で区切って設定します。既定値は `不在|ブロック|休み|有給|休暇|公休|年休|休業|欠勤|代休|特休|振休|産休|育休|介護休|慶弔` です。設定時は全体を置き換えます。終日の終了日は含めません。空き時間でも不在・業務予定を拒否します。
- STAFF_ALERT_EMAIL に環境別の管理者メールアドレスを設定し、MailApp の送信権限を確認します。既存の staffScheduleAdminAlert_(code) があれば優先します。同一区分の通知は5分間集約し、本文は区分だけにします。

## 呼び出し

中継からの本文は credential、env、request で構成します。request は action、env、key と操作別の入力です。エラー時は error に区分を返します。

|action|入力と応答|
|---|---|
|staffWhoami|本人の表示名と端末保存の分離用 owner|
|staffSearchClients|query で氏名検索。最大10候補の id、name、area のみ|
|staffGetClientDetail|選択した clientId の住所・施設を認証後に取得|
|staffListMySubmissions|本人の直近20件と全未解決行の submissionId、receiptNo、status|
|staffCheckSchedule / staffRegisterSchedule|submissionId、clientId、workType、date、start、end、placeType、place、area、details。事前確認と登録時に台帳と重複を再確認。事前確認の summary にタイトル・場所・日時・警告を返す。登録時は同じ submissionId と confirmation が必須。変更時は CHANGED で再確認|
|staffSubmissionStatus / staffCancelSchedule|submissionId で本人の結果を照会・取消。登録後は登録時の識別子を控えておく|

登録状態の復旧方法はシート定義を参照してください。ロックは同じGASプロジェクト内の処理に有効です。取消時は最新の本人・予定ID・受付番号等を照合し、If-Match で更新します。競合時は再取得して最大2回再試行します。手動の【取消】も結果照会時に修復します。

## 通信断後の確認

同じブラウザで本人確認し、「登録結果の確認・取消」から対象の送信識別子を照会します。既存の保存形式もそのまま使えます。照会で登録記録なしが確定すると、その識別子だけがブラウザの未解決一覧から外れます。内容を再確認して確定すると新しい識別子で送信します。通信・認証エラーや不明な応答では同じ内容の再送を引き続き止めます。

先に照会し、登録済みの場合は再送しないでください。「確認して破棄する」は確認ダイアログで承認した場合だけ、そのブラウザの対象の未解決状態を消します。サーバーの記録やカレンダーの予定は残るため、再送すると二重登録のおそれがあります。サーバー側の要確認記録は破棄後も照会できます。

## テスト業務管理GASでの直接テスト

**StaffScheduleDirectTest.gs はテスト専用。本番には入れない。** 直接テスト用の doPost 分岐も本番には入れません。既存の直接テスト環境ではこのファイルを差し替え、staffDirectTestPost_ への分岐は維持します。

Apps Script エディタで引数なしの `staffDirectTestShowExcludedIds` を選んで実行します。スクリプトプロパティ `STAFF_SCHEDULE_ENV` が文字列 `test` と完全一致する場合だけ、既存の読み取り専用関数を呼び、実行ログで分析除外対象を確認できます。それ以外は未設定を含め、公開関数は何も出力せず終了します。

## 既存処理との接続確認

既存GASを変更する際は、環境に対応する管理ブックを book、稼働環境を env、対象カレンダーの所有職員IDを staffId として渡します。event は拡張プロパティを含む最新の Calendar API イベントです。

1. 通常集計・ランキング・個別評価・AI評価の入力直前に `events = staffFilterAnalyticsEvents_(book, env, staffId, events);` を追加します。職員別の平均や順位では、分母を作る前にも `if (staffExcludedIds_(book, env).has(staffId)) continue;` で除外します。
2. 自動記載ループで予定を書き換える前に `if (!staffShouldAutoFillEvent_(book, env, staffId, event)) continue;` を追加します。
3. 支援記録の書き戻しループで外部書込前に `if (!staffShouldWritebackEvent_(book, env, staffId, event)) continue;` を追加します。大量処理ではループ直前に `const lookup = staffEventRows_(book, env);` を作成し、両関数の第5引数に渡せます。
4. テスト環境で通常・手動取消・フォーム取消・分析除外職員を照合します。取消は3経路すべてから除外します。分析除外職員は本人登録、自動記載、書き戻しが可能です。既存の入口と各処理への接続は未実施です。

ローカル検証はリポジトリ直下で `node --test --test-isolation=none tests/staff-schedule/*.test.js` を実行します。実環境への通信はありません。
