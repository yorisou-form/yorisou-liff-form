// =====================================================================
// 【テスト専用・本番に持ち込まない】StaffScheduleDirectTest.gs
// 職員予定登録フォームを、中継GASを通さずテスト業務管理GASへ直接送るための受け口。
// - スクリプト プロパティ STAFF_SCHEDULE_ENV が文字列 'test' のときだけ動く。それ以外は必ず ENV で拒否。
// - ブラウザから届く本文（action, env, key と操作別の入力）を、中継と同じ形
//   {credential, env, request} に包んで staffGyomuPost_ に渡す。
// - credential（STAFF_SCHEDULE_RELAY_SECRET）はサーバー側のプロパティから付ける。
//   ブラウザへ返すことも、ブラウザから受け取ることもない。
// - 本番へ移すときは、このファイルと doPost の呼び出し1行を削除し、
//   中継からの envelope（body.request.action）を staffGyomuPost_ へ振り分ける。
// =====================================================================

// TEST ONLY: 直接テストの入口。doPost から action が 'staff' で始まるときだけ呼ばれる。
function staffDirectTestPost_(e) {
  const out = result => ContentService.createTextOutput(JSON.stringify(result))
    .setMimeType(ContentService.MimeType.JSON);
  try {
    const props = PropertiesService.getScriptProperties();
    // 本番・未設定・その他の値では、ここで必ず止める。
    if (props.getProperty('STAFF_SCHEDULE_ENV') !== 'test') return out({error:'ENV'});
    const raw = e && e.postData && typeof e.postData.contents === 'string' ? e.postData.contents : '';
    if (!raw || raw.length > 16000) return out({error:'INVALID'});
    let body;
    try { body = JSON.parse(raw); } catch (_) { return out({error:'INVALID'}); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return out({error:'INVALID'});
    // 中継の envelope 形式（credential / request 付き）はブラウザから受け付けない。
    if ('credential' in body || 'request' in body) return out({error:'FORBIDDEN'});
    if (typeof body.action !== 'string' || !body.action.startsWith('staff')) return out({error:'INVALID'});
    const secret = props.getProperty('STAFF_SCHEDULE_RELAY_SECRET');
    if (typeof secret !== 'string' || !secret) return out({error:'CONFIG'});
    // 中継と同じ形に包み、既存の staffGyomuPost_ にそのまま渡す（応答・通知の扱いも同じ）。
    return staffGyomuPost_({postData:{contents: JSON.stringify({
      credential: secret, env: 'test', request: body
    })}});
  } catch (_) {
    return out({error:'UNKNOWN'});
  }
}

// TEST ONLY: 分析除外の確認用。エディタから手動実行し、実行ログで除外職員IDを見る。
// 既存の集計・自動記載・書き戻しには接続しない（読み取りのみ）。
function staffDirectTestShowExcludedIds_() {
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty('STAFF_SCHEDULE_ENV') !== 'test') throw new Error('ENV');
  const book = SpreadsheetApp.openById(props.getProperty('STAFF_SCHEDULE_SHEET_ID'));
  const ids = [...staffExcludedIds_(book, 'test')];
  console.log('分析除外の職員ID: ' + JSON.stringify(ids));
  return ids;
}

// TEST ONLY: Apps Script エディタの実行欄から選択する公開関数。
function staffDirectTestShowExcludedIds() {
  if (PropertiesService.getScriptProperties().getProperty('STAFF_SCHEDULE_ENV') !== 'test') return;
  return staffDirectTestShowExcludedIds_();
}
