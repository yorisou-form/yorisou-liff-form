/* 【テスト用】partner-test/ の設定。送信先は中継GASの「テスト用デプロイ」（バージョン8・説明「partner テスト 2026-12」）。
 * 本番の form/partner/config.js（本番デプロイのURL）とは別。テストが終わったら partner-test/ ごと削除する。
 *
 * 送信先のGoogle Apps Script WebアプリURL。
 * 利用者名の候補検索も同じURLの ?action=search を使う（SEARCH_URL を入れると別URLに向けられる）。 */
window.PARTNER_FORM_CONFIG = {
  GAS_URL: "https://script.google.com/macros/s/AKfycbzGDf__k6ULBH8w0Sj4tPjSvPDB4yAQyacMGa1q4egrytVwzFHmsc5V4FgJjjeQZUg/exec",

  /* 支援の種類 → カレンダーの [業務タグ]。
   * ここが「フォームの選択肢」と「カレンダーのタグ」の対応表の正本です。
   * 大分類に寄せたいときは右側だけ変える（例："受診同行": "同行"）。
   * GAS側の「業務タグマスタ」にも同じタグを登録してください。 */
  BUSINESS_TAG_MAP: {
    "受診同行": "受診同行",
    "入退院支援": "入退院支援",
    "転院・送迎": "転院・送迎",
    "手続き同行": "手続き同行",
    "買物支援": "買物支援",
    "施設入居": "施設入居",
    "その他": "その他"
  },

  /* 支援の種類を選んだときに入れる「想定所要時間」の目安（分）。 */
  DEFAULT_DURATION_MIN: {
    "受診同行": 180,
    "入退院支援": 120,
    "転院・送迎": 120,
    "手続き同行": 120,
    "買物支援": 90,
    "施設入居": 180,
    "その他": 60
  },

  /* 終了見込みがこの時刻を超えたら注意を出す（送信は止めない）。 */
  LATE_END_WARN: "17:30"
};
