# 職員予定登録フォーム　名前選択方式への本番切替計画

作成日時：2026-12-30（JST）
対象ブランチ：`feat/staff-schedule-name-select`（基準：`main` `6a98f84`）

## 1. 変更概要と対象ファイル

個別キー入力・SHA-256ハッシュ照合を廃止し、有効な在籍職員の名前をプルダウンから選択する方式に変更する。中継↔業務管理間の共有秘密、ホスト制限、職員別回数制限、ハニーポット、環境チェック、全体停止スイッチ（`STAFF_SCHEDULE_ENABLED`）、管理シートの `enabled` / `canRegister` / `expiresAt` / 勤務曜日・時間ルールはそのまま維持する。誤選択防止として、登録前に「〇〇さんとしてこの予定を登録しますか？」の確認ダイアログを表示し、前回選択した名前を端末の `localStorage` に記憶する。

### 変更ファイル
- `gas/staff-schedule-relay/StaffScheduleRelay.gs`：許可アクションに `staffListStaff` を追加
- `gas/staff-schedule-gyomu/StaffScheduleSheet.gs`：`staffListStaff_` を追加（`staffId` と `staffName` のみ返却、カレンダーID等は返さない）。`staffAuthenticate_` を `staffId` 照合に変更（`keyHash` 列は無視）
- `gas/staff-schedule-gyomu/StaffScheduleGyomu.gs`：許可パラメータを `key` → `staffId` に変更し、`staffListStaff` の分岐を追加
- `staff-schedule/index.html`：キー入力欄を名前プルダウン（`#staffSelect`）に変更
- `staff-schedule/app.js`：起動時に `staffListStaff` で一覧取得、前回選択の復元、`staffId` 送信、登録前の名前確認ダイアログ追加
- `tests/staff-schedule/*`：自動テスト196件を名前選択方式へ更新・追加（全件合格）
- `docs/staff-schedule-sheet-schema.md`：`keyHash` 列が名前選択方式では未使用である旨を追記

## 2. スクリプトプロパティ・管理シートの変更

- **スクリプトプロパティの変更：不要**（両GASとも既存の `STAFF_*` 設定をそのまま使用）。
- **管理シートの変更：不要**（「職員認証管理」の11列構成は維持。`keyHash` 列は残したまま無視するため、既存13行をそのまま利用できる。今後の新規職員追加時は `keyHash` 空欄でよい）。

## 3. 本番反映の順序（新規デプロイ禁止）

1. **業務管理GAS（本番）**：`StaffScheduleSheet.gs` と `StaffScheduleGyomu.gs` を更新し、新バージョンを作成して既存デプロイ（末尾 `a8k`）のみ版更新する。
2. **中継GAS（本番）**：`StaffScheduleRelay.gs` を更新し、新バージョンを作成して既存の本番デプロイ（末尾 `gaH1ig`）のみ版更新する（`partner テスト 2026-12` には触れない）。
3. **GitHub Pages**：管野さんの了承後、`feat/staff-schedule-name-select` を `main` へマージし、既存の `Deploy to GitHub Pages` ワークフローで公開する（`partner/`・`kouken/` が無変更であることを確認）。
4. **動作確認**：`STAFF_SCHEDULE_ENABLED=true` の状態で、名前一覧に在籍13人だけが出ること（カレンダーID等が応答に含まれないこと）、および既存支援依頼フォームの受付経路に影響がないことを確認する。

## 4. 切り戻し方法

- 緊急停止は **中継GAS → 業務管理GAS** の順で `STAFF_SCHEDULE_ENABLED` を `false` にする。
- 個別キー方式へ戻す場合は、両GASの既存デプロイを直前の版（業務管理 `@7`、中継 `@12`）へ戻し、`main` でマージコミットを revert して Pages を再公開する。管理シートの `keyHash` は残っているため、そのまま旧方式で動作する。

---

## 5. LINE メニューから職員予定フォームを開くための提案（実装なし・検討用）

※ リッチメニューの編集や LIFF アプリの追加では、**LINE チャネルアクセストークンの「発行／再発行」は一切不要**（押さないこと）。

### 案A：通常の HTTPS URL をリッチメニューに貼る（最簡便）

- **仕組み**：LINE 公式アカウントのリッチメニューのリンクボタンに、そのまま `https://yorisou-form.github.io/yorisou-liff-form/staff-schedule/` を設定する。LINE アプリ内ブラウザで開く。
- **必要な設定画面**：LINE Official Account Manager（リッチメニュー編集画面）のみ。LINE Developers コンソールやコード変更は不要。
- **工数**：約10〜15分（メニュー画像・タップ領域の追加＋実機での動作確認）。
- **注意点**：
  - どの公式アカウントに置くかを先に決める必要がある。現在の本番公式アカウント「よりそうbot」（`@870jzmmo`）は支援依頼の受付にも使われているため、**職員だけが登録している公式アカウント／メニュー**があるか、`@870jzmmo` の既存メニューと分けるべきかを確認する。
  - LINE アプリ内ブラウザで `localStorage`（前回選択した名前・通信断時の未解決保存）と `confirm()` ダイアログが期待どおり動くか、iPhone／Android 実機で事前確認する。

### 案B：LIFF アプリとして登録して開く

- **仕組み**：既存リポジトリのルート `app.js`（支援依頼フォーム）では `LIFF_ID` を定義し `liff.init({ liffId: LIFF_ID })` で起動し、リッチメニューから `https://liff.line.me/<liffId>` を開く構成を採用している。同じ方式で `/staff-schedule/` 用の LIFF アプリを1つ追加し、ページに LIFF SDK（`https://static.line-scdn.net/liff/edge/2/sdk.js`）と `liff.init()` を組み込む。
- **必要な設定画面**：
  1. LINE Developers コンソール（対象の LINE ログインチャネル →「LIFF」タブ →「追加」、エンドポイント URL に `https://yorisou-form.github.io/yorisou-liff-form/staff-schedule/`、サイズは Full を指定）。
  2. コード側：`staff-schedule/config.js` に環境別 `liffId` を持たせ（既存の `config.js` パターンに合わせ、秘密値は置かない）、`index.html` / `app.js` で LIFF 環境時のみ `liff.init()` を呼ぶ（通常ブラウザからも引き続き開けるようにする）。
  3. LINE Official Account Manager のリッチメニューに `https://liff.line.me/<liffId>` を設定。
- **工数**：半日程度（LIFF 登録、SDK 組み込み、テスト更新、実機確認）。
- **注意点**：
  - 案Aと同様、**どの公式アカウントのメニューに置くか**（職員用アカウント vs 「よりそうbot」`@870jzmmo`）の整理が必要。
  - LIFF URL 自体は通常ブラウザからも到達できるため、LIFF 化だけで部外者遮断にはならない。
  - 将来的に `liff.getProfile()` で LINE ユーザーID を取得し、職員マスタと紐づけて**自分の名前を自動選択（プリセレクト）**する拡張がしやすいのが利点。まずは **案Aで即日運用を始め、必要になったら案Bへ移行** するのが最小工数で安全。
