# 職員予定登録の業務管理GAS

V8の既存業務管理プロジェクトに追加する本番ファイルは、このディレクトリの StaffScheduleCore.gs、StaffScheduleGyomu.gs、StaffScheduleSheet.gs、StaffScheduleIntegration.gs の4本です。Core は [core.js](../../staff-schedule/core.js) の完全なコピーです。変更時は同時に更新し、二重に読み込まないでください。既存の4ファイルには下記のパッチを適用します。

- [中継側](../staff-schedule-relay/README.md)と同一環境の STAFF_SCHEDULE_ENV、STAFF_SCHEDULE_RELAY_SECRET を設定し、STAFF_SCHEDULE_ENABLED は切替まで false にします。
- STAFF_SCHEDULE_SHEET_ID は[管理ブック](../../docs/staff-schedule-sheet-schema.md)の識別子、STAFF_SCHEDULE_PER_MINUTE は職員別の1分間の要求上限（既定30、全操作合算）です。staffRate. で始まる値は自動更新されます。
- STAFF_SCHEDULE_ANALYTICS_EXCLUDED は追加で除外する職員IDのJSON文字列配列です。未設定時は空配列です。
- 高度なCalendarサービス、ブック編集、本人カレンダーの読取・書込権限、タイムゾーン Asia/Tokyo を確認します。prod でのみ既存の getRepository_().findClients と isLapsedClient_ を使用します。
- test では STAFF_TEST_ALLOWED_CALENDAR_IDS と STAFF_TEST_ALLOWED_STAFF_IDS に、それぞれ専用カレンダーIDとテスト職員IDの空でないJSON文字列配列を設定します。両方に完全一致する本人のみ許可します。
- STAFF_TEST_CLIENT_SHEET_ID には架空データ専用ブックのIDを設定します。「テスト利用者」シートの先頭行は `env id name area address facility enabled` を順に1列ずつ配置し、全行の env を test にします。enabled が TRUE の行のみ検索・選択できます。設定不備時に本番台帳は参照しません。
- STAFF_ABSENCE_KEYWORDS はタイトルの部分一致語を縦棒で区切って設定します。既定値は `不在|ブロック|休み|有給|休暇|公休|年休|休業|欠勤|代休|特休|振休|産休|育休|介護休|慶弔|有休|出張|研修|夏休|冬休` です。設定時は全体を置き換えます。終日の終了日は含めません。空き時間でも不在・業務予定を拒否します。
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

**[StaffScheduleDirectTest.gs](../staff-schedule-gyomu-test/StaffScheduleDirectTest.gs) はテスト専用。本番には入れない。** 直接テスト用の doPost 分岐も本番には入れません。既存の直接テスト環境ではこのファイルを差し替え、staffDirectTestPost_ への分岐は維持します。

Apps Script エディタで引数なしの `staffDirectTestShowExcludedIds` を選んで実行します。スクリプトプロパティ `STAFF_SCHEDULE_ENV` が文字列 `test` と完全一致する場合だけ、既存の読み取り専用関数を呼び、実行ログで分析除外対象を確認できます。それ以外は未設定を含め、公開関数は何も出力せず終了します。

## 既存処理への差し込み

1. 既存版を退避し、テスト用プロジェクトの作業コピーで確認します。参照用の控えは変更しません。上記4本を追加し、両GASの環境と管理ブック、実行者の権限を先に設定します。受付停止中も既存ジョブの取消判定は動くため、設定不備があるとジョブが停止します。
2. [integration.patch](integration.patch) の絶対パスをシェル変数 `PATCH` に入れ、下記4ファイルがあるディレクトリで `git apply --check "$PATCH"`、続いて `git apply "$PATCH"` を実行します。差分が一致しない場合は版を照合してください。GAS エディタでは各差分の削除行を追加行に置換します。パッチ自体はGASに追加しません。
3. 既存の直接テスト分岐とテスト専用ファイルを除き、[中継側](../staff-schedule-relay/README.md)と組み合わせてテストします。支援依頼、職員の本人確認・登録・取消、未知の操作、認証失敗、停止時を確認します。既に不在語を設定している環境では追加5語も明示してください。
4. 職員マスタのK列は文字列で管理し、職員ID、本人カレンダー、氏名の一意性を確認します。月次集計と評価は氏名で紐付くため、同名の職員を区別できません。分析除外のために既存の集計対象フラグを外すと書き戻しにも影響します。専用の分析除外設定を使ってください。
5. 導入時と除外設定・取消の変更後は、対象月を再集計してエラーがないこと、月次集計のA4以降・全体の分母・実績ログから対象が外れることを確認してから評価します。登録管理には予定月がないため、どの月の登録・更新・取消でも、それ以前の集計による手動・継続評価は停止します。集計の中断・一部取得失敗や実績ログの変更でも停止します。旧版の集計には照合用ハッシュがないため、更新後の初回評価前にも再集計が必要です。対象月を全件再集計してから評価を再実行してください。過去の評価や既に書き戻した支援記録は自動削除されません。管理者が確認・修正します。切り戻し時は両側の受付を止め、入口と補助関数を含む退避版を一緒に戻します。

**送信前の照合と同時更新の限界**

手動・継続評価では、Geminiへの初回送信と HTTP 429・5xx による再試行のたびに、送信直前（再試行では待機後）に登録管理・分析除外設定・職員マスタ・当月の実績ログを読み直し、集計時の状態と照合します。続いて分析対象全員の当月予定を再取得し、集計時のフィルタ済み予定と照合します。評価対象本人の予定をもう一度取得して全員照合時と比較したあと、送信直前に登録管理・分析除外設定・職員マスタ・当月の実績ログを再照合します。予定の変更・取消・削除などの不一致や取得失敗を検出した場合は、再送を含む以後の評価を停止します。

Google Calendar API には複数カレンダーをまたぐ一貫したスナップショットやトランザクションがありません。順次取得中に確認済みの別職員の予定が変わった場合や、本人の最終確認から送信までに更新された場合は、変更を検出できないことがあります。これはプラットフォーム仕様上の既知の限界（TOCTOU）です。

|ファイル|差し込み位置と動作|
|---|---|
|Code.js|doPost の JSON 解析直後、verifyApiKey_ の直前で staffGyomuTryDispatch_ を呼びます。request.action が staff で始まれば専用の認証結果を返し、null のときだけ通常経路へ進みます。aggregateMonth の正規化前に予定を絞り、除外職員の旧ログも当月の置換対象にします。writeSummaryFormulas_ と月次更新時に職員一覧の FILTER 条件を更新します。|
|AutoFill.js|autoFillEvents_ の for 内で重複判定前に確認します。autoFillOne_ では入力の利用者IDと台帳の解決結果が登録先と矛盾した場合に処理を止めます。|
|DataRepository.js|httpJson_ は各 fetch の直前に任意の beforeAttempt を実行します。writeBackSupportRecords の events.forEach 内で return して対象外を飛ばします。通常予定の削除は従来の markCancelled に渡します。職員フォームの取消は書き込みません。|
|GeminiEvaluator.js|月次評価と自動記載の両方で callGemini_ の第6引数に送信直前の照合処理を渡します。evaluateMonthlyProductivity で月次指標とログを絞ってから teamStats_、個別評価へ渡します。控えに独立した順位計算処理はありません。別途順位表を作る場合も除外後の月次集計を使用します。|

ローカル検証はリポジトリ直下で `node --test --test-isolation=none tests/staff-schedule/*.test.js` を実行します。参照用の控えがある環境では、4ファイルへの差し込みとジョブのモック実行も検証します。

## 既知の制約（2026-12-30 Round 6 レビュー Medium-03、管野さん了承のうえ保留）

- `StaffScheduleSheet.gs` の `staffHasFormMarker_` は、説明欄の「受付：STF-」で始まる行だけで職員フォーム由来の予定と判定する。通常予定の説明欄に「受付：STF-A」のような形式外の行があると、その予定は自動記載・書き戻し・月次集計からエラーなしで除外される。
- この行はフォームが自動で書くもので、手入力されることはまずない。結合テストの結果とあわせて、正式な受付番号の形式（`STF-yyyyMMdd-NNN`）で判定するよう直す予定。
