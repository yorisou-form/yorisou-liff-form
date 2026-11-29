# 支援依頼フォーム中継（Google Apps Script）

提携先向けウェブフォーム（`/partner/`）の送信先です。届いた回答を確認し、Grok Botのルーティン「支援依頼フォームの受信」へJSONで転送します。

**既存のLINE用GAS中継は変更しないでください。** このフォルダは、新しいApps Scriptプロジェクトとしてデプロイします。

## デプロイ手順

1. [Google Apps Script](https://script.google.com/) を、管野さんのGoogleアカウントで開く。
2. 「新しいプロジェクト」を作り、名前を例として「よりそう 支援依頼フォーム中継」にする。
3. 既定の `コード.gs` を、このフォルダの `Code.gs` の内容で置き換える。
4. 「ファイル」→「追加」→「スクリプト」で `Payload` を作り、`Payload.gs` の内容を貼る。
5. 「プロジェクトの設定」→「スクリプトプロパティ」に、次の3つを入れる（値はチャットや画面共有に出さない）。
   - `PARTNER_CODE` …（任意）入れた場合だけ提携先コードを確認する。空なら確認しない（2026-11-29時点は未設定）
   - `FORWARD_URL` … ルーティン「支援依頼フォームの受信」の画面にある Webhook URL
   - `FORWARD_AUTH` … 同じ画面の Authorization header（`Authorization:` や `Bearer` が付いていても、スクリプト側で取り除きます）
6. 「デプロイ」→「新しいデプロイ」。種類は「Webアプリ」。
   - 実行するユーザー：自分
   - アクセスできるユーザー：**全員**（「全員」でないと、フォームからの送信が 403 になります）
7. デプロイ後のURL（`https://script.google.com/macros/s/…/exec`）を、リポジトリの `partner/config.js` の `GAS_URL` に入れる。
8. ブラウザから `/partner/?test=1` で試験送信し、受付完了画面と受付番号が出ることを確認する。

プロパティの値、Webhookの鍵、LINEのトークンは、どこにも表示・記録しないでください。

## 動作の要点

- ハニーポット欄 `website` に値がある送信は、受け付けません。
- `PARTNER_CODE` が設定されているときだけ、`accessCode` が一致しない送信を受け付けません。ルーティンへ送るJSONには `accessCode` を含めません。
- 受付番号は `REQ-YYYYMMDD-NNN`（日本時間、その日の通し番号）です。採番は `LockService` で重ね打ちしないようにしています。
- 転送時のヘッダーは `Authorization: Bearer <FORWARD_AUTH>` です。

## 利用者名の候補検索（`?action=search&q=...`）

フォームの利用者名欄に2文字以上入れると、入力が300ms止まったところで `GAS_URL?action=search&q=田中` を `fetch` し、候補（氏名だけ）を出します。タップすると利用者名欄に入ります。候補にない方は自由記入のまま送れます。検索が失敗したとき（GAS未更新・トークン未設定など）は候補が出ないだけで、入力と送信はふだんどおりできます。

- 返す項目は **利用者名だけ**（`{"ok":true,"results":[{"name":"…"}]}`）。フリガナは一致判定と並び順にだけ使い、取得・応答しません。住所・生年月日・連絡先なども取得しません。同じ氏名は1件にまとめます。
- 2文字未満は空、最大10件。状態が「解約」の利用者は出しません（`EXCLUDED_STATUSES_`）。
- 空白で区切ると語ごとに絞り込みます。ひらがなで入れてもフリガナ（カタカナ）に一致します。
- 同じ語の結果は `CacheService` に5分保存します。
- `callback=関数名` を付けると JSONP でも返します（フォームは `fetch` を使用）。

### 参照先の切り替え（Script Property `CLIENT_SOURCE`）

データの取得は `searchClients_(q)` の中で参照先ごとの関数に分けてあり、`CLIENT_SOURCE` を変えるだけで切り替わります。**フォーム側の変更は不要**です。

| `CLIENT_SOURCE` | 必要なScript Property | 参照先 |
|---|---|---|
| `kintone`（未設定時の既定） | `KINTONE_TOKEN`（必須）、`KINTONE_BASE`（省略時 `https://p1ko8ytee625.cybozu.com`）、`KINTONE_APP`（省略時 `5`） | app 5「利用者情報」の `文字列__1行_`（利用者名、取得するのはこれだけ）。`文字列__1行__6`（フリガナ）と `ラジオボタン`（状態）は絞り込みにだけ使う |
| `supabase` | `SUPABASE_URL`（`https://xxxx.supabase.co`）、`SUPABASE_KEY`、`SUPABASE_TABLE`（省略時 `riyousha`） | `riyousha_mei` 列だけを select。`furigana`・`jotai` は絞り込みにだけ使う（PostgREST） |

切り替え手順:

1. 「プロジェクトの設定」→「スクリプトプロパティ」で、上の表の必要なプロパティを入れる。
2. `CLIENT_SOURCE` を `supabase` などに変える（kintone に戻すときは `kintone` にするか削除）。
3. 再デプロイは不要です（プロパティは実行のたびに読みます）。キャッシュは参照先ごとに分かれています。
4. `…/exec?action=search&q=田中` をブラウザで開き、`"ok":true` と候補が返ることを確認する。

Supabase を使う場合は、`service_role` キーではなく、氏名・フリガナ・状態だけを読めるビューや専用ロールを作り、そのキーを使うことを勧めます（列名が違うときは `SB_NAME_` などの定数を変更）。ほかのサービスを足すときは、`CLIENT_SOURCES_` に「正規化済みの検索語 → `[{name}]`」を返す関数を1つ追加します。

### kintone APIトークンの発行（初回のみ）

1. kintone で app 5「利用者情報」の設定 →「APIトークン」を開く（`https://p1ko8ytee625.cybozu.com/k/admin/app/apitoken?app=5`）。
2. 「生成する」を押し、アクセス権は **「レコード閲覧」だけ** にチェックする。
3. 「保存」→ **「アプリを更新」** を押す（押さないとトークンが有効になりません）。
4. トークンを Script Property `KINTONE_TOKEN` に貼る（チャットや画面共有に出さない）。

### 本番への反映

1. Apps Script の `コード.gs` を、このフォルダの `Code.gs` で置き換えて保存（`Payload.gs` は変更なし）。
2. Script Property に `KINTONE_TOKEN` を入れる（`CLIENT_SOURCE` は未設定で kintone）。
3. 「デプロイ」→「デプロイを管理」→ 既存のWebアプリを編集 →「バージョン：新バージョン」→「デプロイ」。**URLを変えないため、新しいデプロイは作らない。**
4. `…/exec?action=search&q=田中` で候補が返ることを確認してから、フォーム側（`partner/`）を main にマージする。

ローカル確認: `node gas/partner-relay/test_search.js`（GASのサービスをモックして、kintone/Supabase のクエリと、応答が氏名だけであることを確認）。

## 支援の種類ごとの項目（フォーム → ルーティンへ渡すJSON）

フォームは「支援の種類」で表示する項目を切り替えます。表示していない項目は `disabled` にするので送信されず、JSONでは空文字（`""`）になります。時刻はすべて 8:30〜16:00、`HH:mm`（GAS側で0埋め）。

共通: `requesterName`*・`clientName`*・`supportType`*・日付（下記）・`paid`*（有償/無償）・`mobility`（配列。同行に必要な配慮：`見守り`/`認知症`/`移乗介助`/`車椅子使用`）・`welfareVehicle`（福祉車両利用：`あり`/`なし`）・`belongings`・`paymentNotes`・`notes`（*は必須）。`visit`（面会の有無）は2026-11-30にフォームから削除し、JSONでは常に空文字。

日付: 受診同行・入退院支援・転院・送迎・施設入居・その他は `preferredDate`*（YYYY-MM-DD）または `noPreferredDate=true`（希望日なし）。手続き同行・買物支援は希望日の代わりに期限 `deadline`（YYYY-MM-DD）または `noDeadline=true`（期限なし／いつでもよい）を送り、`preferredDate` は空（null）。

| supportType | 項目（*は必須） |
|---|---|
| 受診同行 | `pickupPlace`*（お迎え先）、`pickupTime`*、`hospital`*（病院名）、`department`*（受診科）、`appointmentTime`*（予約時間、お迎え時間より後）、`dropoffPlace`（帰りの送り先） |
| 買物支援 | `deadline`（いつまでに）または `noDeadline`、`shoppingList`*（買い物リスト、複数行）、`accompany`*（`あり`=ご本人も一緒／`なし`=買い物代行）、`shop`（買い物先）、`place`（お迎え先・訪問先）。開始時間（`startTime`）は出さない |
| 手続き同行 | `deadline`（いつまでに）または `noDeadline`、`procedurePlace`*（手続き先）、`procedureDetail`*（手続き内容）、`procedureAccompany`*（同行：`あり`/`なし`。買物支援の `accompany` とは別項目）、`proxyLetter`*（委任状：`あり`/`なし`/`わからない`）、`place`（お迎え先）、`dropoffPlace`、`belongings`（画面では「必要な書類・持ち物」）。開始時間（`startTime`）は出さない |
| 転院・送迎 | `fromPlace`*（出発元（病院））、`toPlace`*（到着先）、`dischargeTime`*（退院手続き時間）、`departureTime`*（出発時間、退院手続き時間以降）、`arrivalTime`*（到着時間、出発時間より後）、`transportMethod`*（`車いす対応車`/`普通車`/`介護タクシー`/`その他`） |
| 施設入居 | `fromPlace`（出発元）、`toPlace`*（入居先施設名）、`facilityArrivalTime`*（施設到着時間）、`facilityContract`*（施設契約：`あり`/`なし`/`わからない`）、`moveProcedure`*（転居手続き：`あり`/`なし`/`わからない`） |
| 入退院支援・その他 | `startTime`、`place`（場所）、`dropoffPlace` |

新しい項目は `Payload.gs` の `buildPayloadFromParams` に列挙してあるものだけがルーティンへ渡ります（列挙にない項目は捨てられます）。項目を増やしたら `Payload.gs` も更新し、本番の Apps Script に貼り直してください。
