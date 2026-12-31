# 職員予定登録フォーム 説明欄の支援記録を先頭へ 本番反映手順（案）

状態：テスト版のみ。本番は管野さんの明示の了承後に行う。

## 変更内容
- 職員予定フォームが作るカレンダー予定の説明欄で、支援記録エリアを一番上へ移す。
- 無償のときは1行目を「（無償対応）」にし、そのすぐ下から支援記録エリアを始める。
- 無償でないときは1行目から支援記録エリアを始める。
- その下は、これまでどおり入力エリア、自動記載エリアの順。
- 自動記載が説明欄を作り直すとき、新しい並びの予定は支援記録を上に残す。無償の「（無償対応）」も1行目に残す。
- 旧い並び（入力エリアが先、支援記録が最後）の予定は、自動記載でも従来の並びのまま作り直す。
- 中継GASは変更しない。

## 変更するファイル
- staff-schedule/core.js
- gas/staff-schedule-gyomu/StaffScheduleCore.gs（core.js と同じ内容）
- 業務管理GASの Code.js と AutoFill.js。差分は docs/staff-schedule-description-order/ の Code.patch と AutoFill.patch。

## 本番反映の手順
1. **控え**：管野さんの了承を得た後、feat/staff-schedule-desc-record-top の差分を確認し、自動テスト（node --test --test-isolation=none tests/staff-schedule/*.test.js）を実行する。現在の main と、公開中の staff-schedule を控える。本番業務管理GASを clasp pull で控え、既存デプロイの版番号を記録する。中継GASも版番号だけ記録する。秘密情報、実名、カレンダーIDは報告に書かない。
2. **業務管理GAS**：控えた Code.js と AutoFill.js に、docs/staff-schedule-description-order/ の差分だけを当てる。StaffScheduleCore はリポジトリの StaffScheduleCore.gs に合わせる。StaffScheduleIntegration など、ほかのファイルは置き換えない。新しいバージョンを作り、既存の本番デプロイだけを更新する。新しいデプロイは作らない。
3. **中継GAS**：変更なし。版上げしない。新しいデプロイも作らない。「partner テスト 2026-12」は選ばない。
4. **main へマージ**：了承を確認してから、feat/staff-schedule-desc-record-top を main へマージする。
5. **GitHub Pages**：既存の「Deploy to GitHub Pages」ワークフローが成功したことを確認する。公開された staff-schedule/core.js が main と一致し、config.js の本番設定が変わっていないことを確認する。
6. **本番確認（予定は作らない）**：本番フォームを再読み込みし、画面が開き、職員名の一覧が出て、エラーがないことを確認する。「登録内容を確認」や確定登録は押さない。説明欄の並びは、次に職員が登録した予定で確認する。

## 問題があったとき
1. 先に中継GAS、次に業務管理GASの順で、スクリプトプロパティ STAFF_SCHEDULE_ENABLED を false にして職員予定登録フォームを停止する。
2. 業務管理GASの既存デプロイを、控えた直前の版へ戻す。
3. main で今回のマージコミットを revert し、GitHub Pages を再公開する。
4. 管野さんへ報告する。再開時に STAFF_SCHEDULE_ENABLED を true に戻すのは、管野さんの了承後に行う。

## 注意
- 自動記載が空の支援記録を作り直すと、従来どおり「（ここに支援記録を記入）」が入る。新しい並びでは、この記入例が上の支援記録エリアに入る。
- 支援記録エリアより上に文章を書くと、その文章は入力として扱われる。無償の「（無償対応）」も入力として読まれるが、作り直しのときは1行目へ戻す。
- すでに自動記載で旧い並びに戻った予定は、旧い並びのまま扱う。
- テスト業務管理GASへの反映は、このテスト版では行っていない。
