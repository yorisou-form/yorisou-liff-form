# 職員予定登録の中継GAS

既存の中継プロジェクトには StaffScheduleConfig.gs と StaffScheduleRelay.gs を追加し、[Code.gs](../partner-relay/Code.gs) の doPost 先頭の1行を同じ版で反映します。補助関数がない状態で入口だけを更新しないでください。JSONオブジェクトの最上位 action が文字列 staff で始まる場合だけ専用処理に入ります。未対応の職員操作も通常受付には流しません。GETと通常受付には変更がありません。

## 環境別設定

- `STAFF_SCHEDULE_ENABLED` は文字列 true のときのみ有効。初期値は停止。
- `STAFF_SCHEDULE_ENV` は test または prod。環境ごとにプロジェクトと設定を分離します。
- `STAFF_SCHEDULE_GYOMU_URL` は同じ環境の業務管理GASのHTTPS接続先。クエリ・フラグメント・認証情報・ポート指定は禁止です。
- `STAFF_ALLOWED_HOSTS` は業務管理側の許可ホスト名をカンマ区切りで指定します。完全一致のみ許可し、未設定時は転送しません。
- `STAFF_ALLOWED_REDIRECT_HOSTS` は業務管理GASの応答取得用に追加で許可するホスト名です。設定例は `result.example.invalid,content.example.invalid`。中継は 301/302/303 のたびに HTTPS とホスト名の完全一致を確認し、GET で最大3回追跡します。未設定時は `STAFF_ALLOWED_HOSTS` のみ許可します。初回 POST 先には追加されません。
- `STAFF_ALERT_EMAIL` は環境別の管理者メールアドレスです。MailApp の権限を確認します。staffRelayAlert_ があれば優先し、同じ区分の送信は5分間集約します。
- `STAFF_SCHEDULE_RELAY_SECRET` は業務管理側とだけ共有する環境別の高エントロピーな認証値。すべてスクリプトプロパティに設定します。

## ブラウザ側の環境別設定

[config.js](../../staff-schedule/config.js) の test と prod に環境別の endpoint（中継先）と許可ホストを設定します。配信時に config.js の実行前に `window.STAFF_SCHEDULE_ENV` を `'test'` または `'prod'` に設定します。既定は test です。両方の送信先は初期状態で空欄です。未設定の送信先・不明な環境では CONFIG で停止します。環境を明示した場合は既存の設定を引き継ぎません。環境指定がない場合のみ、従来の事前注入済み `window.STAFF_SCHEDULE_CONFIG` を優先します。公開ファイルには認証値を入れません。

- `allowedHosts` は初回 POST を許可するホスト名の配列です。信頼できる中継先1点（例 `['relay.example.invalid']`）に絞ります。HTTPS かつ完全一致の場合のみ送信します。
- `allowedRedirectHosts` はリダイレクト後の最終応答に限って追加で許可するホスト名の配列です（例 `['result.example.invalid']`）。最終応答は HTTPS かついずれかの配列に完全一致する場合のみ読み取ります。
- `redirectMode` の既定値は `'follow'` です。GAS Web App の 302 に続いて GET で応答を取得します。直接応答するプロキシでは `'error'` を指定すると、初回 POST 後にブラウザが転送先への送信を禁止します。

ブラウザ標準の fetch ではクロスオリジンの転送先を追跡前に検査できません。`'follow'` での最終 URL 検証時には、307/308 によって POST 本文が再送されている可能性があります。初回送信先を限定したうえで、中継側が未許可ホストへの 307/308 を返さないことを確認してください。

POST本文は文字列化したJSONです。ブラウザでは text/plain の単純リクエストを使い、クエリやアクセスログにキーを出しません。中継は認証済みの業務管理経路にのみ転送し、個別キー照合は業務管理側で毎回行います。両入口で本文や例外全文を記録しないでください。任意の異常通知関数 staffRelayAlert_ にはエラー区分のみ渡します。

テスト用に接続する前に、[業務管理側](../staff-schedule-gyomu/README.md)と環境・転送先・停止設定を照合します。リダイレクト後の応答をブラウザで読み取れること、通信断後に同じ送信識別子で確認できることを架空データで検証します。切り戻しは両側のスイッチを停止し、既存受付の動作を確認します。
