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
