/**
 * よりそう 業務管理・自動集計・生産性評価システム（Googleカレンダー軸）
 *
 * ファイル構成（clasp push でそのままデプロイ）
 *   Code.js            … 設定・共通関数・メニュー・シート自動生成・月次集計・トリガー・Webアプリの入口
 *   DataRepository.js  … kintone / Supabase のデータ層、説明欄の自動記載エリア、支援記録のUPSERT
 *   GeminiEvaluator.js … Gemini API による月次の生産性・業務効率評価
 *   AreaOptimizer.js   … エリア最適化・移動時間による空き職員スコアリング（Grok Bot 用API）
 *   AutoFill.js        … 予定の自動記載（15分ごと。Gemini が載せる項目を判定し、値は kintone からそのまま転記）
 *   BotSupport.js      … Gemini版 Bot 用の受付API（利用者の判定・予定の下書き・推薦・Gemini の要約。docs/gemini_bot_design.md）
 *
 * 機密情報（APIキー・トークン・接続先URL）はコードに書かず、すべて Script Properties から読む。
 * 一覧は README.md の「スクリプトプロパティ」を参照。
 *
 * 注意：GAS は全ファイルを1つのグローバル空間に読み込む。読み込み時に他ファイルの関数を
 * 呼ばないよう、トップレベルには定数（リテラル）と関数宣言だけを置く。
 */

var APP = {
  VERSION: '1.0.0',
  TZ: 'Asia/Tokyo',
  SHEET: {
    STAFF: '職員マスタ',
    TAGS: '業務タグマスタ',
    LOG: '実績ログ',
    SUMMARY: '月次集計',
    EVAL: '月次評価',
    SYSLOG: '処理ログ'
  },
  RECORD_HEADER: '【支援記録】',
  /* 説明欄の3段（docs/calendar_autofill_design.md 1章）。判定は「入力エリア」「自動記載エリア」「支援記録エリア」の文字で行う */
  INPUT_SEPARATOR: '========== 入力エリア ==========',
  SEPARATOR: '========== 自動記載エリア（編集しないでください） ==========',
  RECORD_SEPARATOR: '========== 支援記録エリア ==========',
  RECORD_PLACEHOLDER: '（ここに支援記録を記入）',
  CATEGORY: { DIRECT: '直接業務', INDIRECT: '間接業務', UNKNOWN: '未分類' },
  TRAVEL_TAG: '移動',
  NO_TAG: '(タグなし)',
  SUMMARY_FIRST_ROW: 4,
  SUMMARY_ROWS: 100,
  CELL_TEXT_MAX: 45000,
  SYSLOG_MAX_ROWS: 3000
};

var STAFF_HEADERS_ = ['職員名', 'カレンダーID', '雇用形態', '月間所定時間', '集計対象フラグ',
  '自動割当対象', '出発拠点住所', '勤務開始', '勤務終了', '備考',
  /* K・L は第2フェーズ（docs/staff_analytics_phase2_design.md 3章）の列を前倒しで追加。M は推薦の優先順位（2026-12-06） */
  '職員ID', '勤務曜日', '優先順位'];
var TAG_HEADERS_ = ['業務タグ', '業務区分', '別名（カンマ区切り）', '利用者名あり', '備考'];
var LOG_HEADERS_ = ['対象年月', 'イベントID', '日付', '開始', '終了', '時間[分]', '職員名', '雇用形態',
  '業務タグ', '業務区分', '内容・利用者名', '場所', '支援記録'];
var SUMMARY_HEADERS_ = ['職員名', '雇用形態', '月間所定時間(h)', '総稼働時間(h)', '直接業務時間(h)',
  '間接業務時間(h)', '移動時間(h)', '未分類時間(h)', '直接業務比率', '移動時間比率', '支援件数',
  '所定時間に対する稼働率'];
var SYSLOG_HEADERS_ = ['日時', '処理', '結果', '詳細'];

/* 業務タグマスタの初期値（シートが空のときだけ入れる） */
var DEFAULT_TAGS_ = [
  ['受診同行', '直接業務', '受診,通院,通院同行', true, 'フォームの支援の種類'],
  ['入退院支援', '直接業務', '入院支援,退院支援,入退院', true, 'フォームの支援の種類'],
  ['転院・送迎', '直接業務', '転院,送迎', true, 'フォームの支援の種類'],
  ['手続き同行', '直接業務', '手続き,手続,手続同行', true, 'フォームの支援の種類'],
  ['買物支援', '直接業務', '買い物,買物,買い物支援,買い物代行', true, 'フォームの支援の種類'],
  ['施設入居', '直接業務', '入居,入居支援', true, 'フォームの支援の種類'],
  ['その他', '直接業務', '', true, 'フォームの支援の種類'],
  ['訪問', '直接業務', '自宅訪問,安否確認', true, '手入力用'],
  ['同行', '直接業務', '外出同行', true, '手入力用'],
  ['移動', '間接業務', '移動時間', false, '月次集計の「移動時間」に入る'],
  ['事務', '間接業務', '記録,書類,事務作業', false, ''],
  ['会議', '間接業務', 'ミーティング,MTG,打合せ,打ち合わせ', false, ''],
  ['研修', '間接業務', '勉強会', false, ''],
  ['電話対応', '間接業務', '電話', false, '']
];

/* 支援の種類（業務タグ）ごとの所要時間の目安（分）。フォームの config.js と合わせる */
var DEFAULT_DURATION_BY_TAG_ = {
  '受診同行': 180, '入退院支援': 120, '転院・送迎': 120, '手続き同行': 120,
  '買物支援': 90, '施設入居': 180, 'その他': 60, '訪問': 60, '同行': 120
};

/* 集計しないイベント種別（Googleカレンダーの不在・勤務場所・誕生日） */
var SKIP_EVENT_TYPES_ = { outOfOffice: true, workingLocation: true, birthday: true };

/* ======================================================================
 * 共通：プロパティ・シート・日付
 * ==================================================================== */

function getProp_(key, defaultValue) {
  var v = PropertiesService.getScriptProperties().getProperty(key);
  if (v == null || String(v).trim() === '') return defaultValue === undefined ? '' : defaultValue;
  return String(v).trim();
}

function requireProp_(key) {
  var v = getProp_(key, '');
  if (!v) throw new Error('スクリプトプロパティ ' + key + ' が設定されていません');
  return v;
}

/** JSON のスクリプトプロパティを既定値にマージして返す */
function getJsonProp_(key, defaults) {
  var out = {};
  Object.keys(defaults || {}).forEach(function (k) { out[k] = defaults[k]; });
  var raw = getProp_(key, '');
  if (!raw) return out;
  var obj;
  try {
    obj = JSON.parse(raw);
  } catch (e) {
    throw new Error('スクリプトプロパティ ' + key + ' がJSONとして読めません');
  }
  Object.keys(obj).forEach(function (k) { out[k] = obj[k]; });
  return out;
}

function getSpreadsheet_() {
  var ss = null;
  try {
    ss = SpreadsheetApp.getActiveSpreadsheet();
  } catch (e) {
    ss = null;
  }
  if (ss) return ss;
  return SpreadsheetApp.openById(requireProp_('SPREADSHEET_ID'));
}

function getSheet_(name) {
  var sh = getSpreadsheet_().getSheetByName(name);
  if (!sh) throw new Error('シート「' + name + '」がありません。メニュー「業務管理 > 初期設定 > シートを作成・更新」を実行してください');
  return sh;
}

function fmt_(date, pattern) {
  return Utilities.formatDate(date, APP.TZ, pattern);
}

/** Calendar API 用の RFC3339（+09:00 付き） */
function toRfc3339_(date) {
  return fmt_(date, "yyyy-MM-dd'T'HH:mm:ssXXX");
}

function ymOf_(date) {
  return fmt_(date, 'yyyy-MM');
}

/** 'YYYY-MM' / 'YYYY/MM' / 'YYYYMM' / 'YYYY年M月' を 'YYYY-MM' に正規化。不正なら '' */
function parseYm_(input) {
  var s = String(input == null ? '' : input).normalize('NFKC').trim();
  var m = /^(\d{4})\s*[-\/年.]?\s*(\d{1,2})\s*月?$/.exec(s);
  if (!m) return '';
  var mo = Number(m[2]);
  if (mo < 1 || mo > 12) return '';
  return m[1] + '-' + ('0' + mo).slice(-2);
}

function monthRange_(ym) {
  var y = Number(ym.slice(0, 4));
  var m = Number(ym.slice(5, 7));
  return { start: new Date(y, m - 1, 1), end: new Date(y, m, 1) };
}

function prevYm_(ym) {
  var r = monthRange_(ym);
  return ymOf_(new Date(r.start.getTime() - 24 * 3600 * 1000));
}

/** シートに書く「月の初日」。文字列で書くとシート側の日付として解釈され、タイムゾーンの影響を受けない */
function ymToCell_(ym) {
  return ym.replace('-', '/') + '/01';
}

function startOfDay_(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function addDays_(date, n) {
  var d = new Date(date.getTime());
  d.setDate(d.getDate() + n);
  return d;
}

/** 'HH:mm' → 分。不正なら null */
function hhmmToMin_(s) {
  var m = /^(\d{1,2}):(\d{2})/.exec(String(s || '').trim());
  if (!m) return null;
  var h = Number(m[1]);
  var mi = Number(m[2]);
  if (h > 23 || mi > 59) return null;
  return h * 60 + mi;
}

function minToHhmm_(mins) {
  if (mins == null || isNaN(mins)) return '';
  mins = Math.max(0, Math.round(mins));
  var h = Math.floor(mins / 60);
  var m = mins % 60;
  return ('0' + h).slice(-2) + ':' + ('0' + m).slice(-2);
}

function truncate_(s, max) {
  s = String(s == null ? '' : s);
  return s.length > max ? s.slice(0, max) + '…' : s;
}

function chunk_(arr, size) {
  var out = [];
  for (var i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

function getUi_() {
  try {
    return SpreadsheetApp.getUi();
  } catch (e) {
    return null;
  }
}

function notify_(message) {
  var ui = getUi_();
  if (ui) ui.alert(message);
  else console.log(message);
}

/** 二重実行を防ぐ（トリガーとメニューが重なったとき） */
function withLock_(fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new Error('別の処理が実行中です。しばらくしてからもう一度お試しください');
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

/** 1つの処理の失敗で日次処理全体を止めない */
function safeRun_(label, fn) {
  try {
    var result = fn();
    logInfo_(label, 'OK', result ? JSON.stringify(result).slice(0, 1000) : '');
    return result;
  } catch (err) {
    logInfo_(label, 'ERROR', err && err.message ? err.message : String(err));
    console.error(label + ': ' + (err && err.stack ? err.stack : err));
    return null;
  }
}

/** 処理ログシートに1行追記（シートがなければコンソールだけ） */
function logInfo_(proc, result, detail) {
  console.log('[' + proc + '] ' + result + ' ' + (detail || ''));
  try {
    var sh = getSpreadsheet_().getSheetByName(APP.SHEET.SYSLOG);
    if (!sh) return;
    sh.appendRow([fmt_(new Date(), 'yyyy/MM/dd HH:mm:ss'), proc, result, truncate_(detail || '', 2000)]);
    var over = sh.getLastRow() - 1 - APP.SYSLOG_MAX_ROWS;
    if (over > 0) sh.deleteRows(2, over);
  } catch (e) {
    console.error('logInfo_ failed: ' + e.message);
  }
}

/* ======================================================================
 * マスタの読み込み
 * ==================================================================== */

function toBool_(v, defaultValue) {
  if (v === true || v === false) return v;
  var s = String(v == null ? '' : v).trim().toLowerCase();
  if (!s) return defaultValue;
  return s === 'true' || s === '1' || s === '○' || s === '◯' || s === 'yes' || s === '対象';
}

var WEEKDAY_JA_ = '日月火水木金土';

/**
 * 勤務曜日（L列）を読む。「月火水」「月・木・金」「火〜金」「月-金」などを受け付ける。
 * @return {{days: number[]|null, label: string, invalid: boolean}} days は 0（日）〜6（土）。空欄は null（曜日で絞らない）
 */
function parseWorkDays_(text) {
  var s = String(text == null ? '' : text).normalize('NFKC').replace(/曜日?/g, '').replace(/\s+/g, '');
  if (!s) return { days: null, label: '', invalid: false };
  var set = {};
  var rest = s.replace(/([日月火水木金土])[〜~\-ー－から]+([日月火水木金土])/g, function (all, a, b) {
    var i = WEEKDAY_JA_.indexOf(a);
    var j = WEEKDAY_JA_.indexOf(b);
    for (var k = 0; k < 7; k++) {
      set[(i + k) % 7] = true;
      if ((i + k) % 7 === j) break;
    }
    return '';
  });
  rest = rest.replace(/[日月火水木金土]/g, function (c) {
    set[WEEKDAY_JA_.indexOf(c)] = true;
    return '';
  });
  var days = Object.keys(set).map(Number).sort();
  if (!days.length || rest.replace(/[・,、，/／]/g, '') !== '') return { days: null, label: String(text), invalid: true };
  var order = [1, 2, 3, 4, 5, 6, 0];
  return {
    days: days,
    label: order.filter(function (d) { return set[d]; }).map(function (d) { return WEEKDAY_JA_.charAt(d); }).join(''),
    invalid: false
  };
}

/**
 * 優先順位（M列）を読む。1以上の整数（全角も可）。空欄は null（いちばん後ろ）。
 * @return {{value: number|null, invalid: boolean}}
 */
function parsePriority_(text) {
  var s = String(text == null ? '' : text).normalize('NFKC').trim();
  if (!s) return { value: null, invalid: false };
  if (!/^\d{1,3}$/.test(s) || Number(s) < 1) return { value: null, invalid: true };
  return { value: Number(s), invalid: false };
}

/** 職員マスタ → [{name, calendarId, employment, monthlyHours, aggregate, assign, baseAddress, workStartMin, workEndMin, staffId, workDays, workDaysLabel, workDaysInvalid}] */
function loadStaff_() {
  var sh = getSheet_(APP.SHEET.STAFF);
  var last = sh.getLastRow();
  if (last < 2) return [];
  var values = sh.getRange(2, 1, last - 1, STAFF_HEADERS_.length).getValues();
  var display = sh.getRange(2, 1, last - 1, STAFF_HEADERS_.length).getDisplayValues();
  var out = [];
  values.forEach(function (r, i) {
    var name = String(r[0] || '').trim();
    if (!name) return;
    var ws = hhmmToMin_(display[i][7]);
    var we = hhmmToMin_(display[i][8]);
    var wd = parseWorkDays_(display[i][11]);
    var pr = parsePriority_(display[i][12]);
    out.push({
      staffId: String(display[i][10] || '').trim(),
      workDays: wd.days,
      workDaysLabel: wd.label,
      workDaysInvalid: wd.invalid,
      priority: pr.value,
      priorityInvalid: pr.invalid,
      name: name,
      calendarId: String(r[1] || '').trim(),
      employment: String(r[2] || '').trim() || '常勤',
      monthlyHours: Number(r[3]) || 0,
      aggregate: toBool_(r[4], false),
      assign: toBool_(r[5], false),
      baseAddress: String(r[6] || '').trim(),
      workStartMin: ws == null ? hhmmToMin_(getProp_('DEFAULT_WORK_START', '08:30')) : ws,
      workEndMin: we == null ? hhmmToMin_(getProp_('DEFAULT_WORK_END', '17:30')) : we
    });
  });
  return out;
}

function normalizeTag_(s) {
  return String(s == null ? '' : s).normalize('NFKC').replace(/\s+/g, '').toLowerCase();
}

/** 業務タグマスタ → { 正規化キー: {tag, category, hasClient} }（タグ名と別名の両方をキーにする） */
function loadTagIndex_() {
  var sh = getSheet_(APP.SHEET.TAGS);
  var last = sh.getLastRow();
  var index = {};
  if (last < 2) return index;
  sh.getRange(2, 1, last - 1, TAG_HEADERS_.length).getValues().forEach(function (r) {
    var tag = String(r[0] || '').trim();
    if (!tag) return;
    var category = String(r[1] || '').trim() || APP.CATEGORY.UNKNOWN;
    var entry = { tag: tag, category: category, hasClient: toBool_(r[3], category === APP.CATEGORY.DIRECT) };
    index[normalizeTag_(tag)] = entry;
    String(r[2] || '').split(/[,、，]/).forEach(function (alias) {
      var key = normalizeTag_(alias);
      if (key && !index[key]) index[key] = entry;
    });
  });
  return index;
}

/* ======================================================================
 * カレンダーのイベント（Advanced Calendar Service v3）
 * ==================================================================== */

/**
 * 期間内のイベントを取得（繰り返し予定は展開。イベントIDは各回で一意）。
 * timeMin は「終了時刻がこれより後」の意味（Calendar API の仕様）。
 * @param {{showDeleted?: boolean, updatedMin?: Date}} opts updatedMin：この時刻以降に更新された予定だけ
 */
function listCalendarEvents_(calendarId, start, end, opts) {
  opts = opts || {};
  var items = [];
  var pageToken = null;
  do {
    var params = {
      timeMin: toRfc3339_(start),
      timeMax: toRfc3339_(end),
      singleEvents: true,
      orderBy: 'startTime',
      maxResults: 2500,
      showDeleted: !!opts.showDeleted,
      timeZone: APP.TZ,
      fields: 'nextPageToken,items(id,etag,updated,status,summary,location,description,start,end,transparency,eventType,' +
        'extendedProperties,attendees(self,responseStatus))'
    };
    if (opts.updatedMin) params.updatedMin = toRfc3339_(opts.updatedMin);
    if (pageToken) params.pageToken = pageToken;
    var res = Calendar.Events.list(calendarId, params);
    if (res.items && res.items.length) items = items.concat(res.items);
    pageToken = res.nextPageToken;
  } while (pageToken);
  return items;
}

function isDeclinedBySelf_(ev) {
  return (ev.attendees || []).some(function (a) { return a.self && a.responseStatus === 'declined'; });
}

/* タイトル `[業務タグ] 利用者名または内容`。半角[]・全角［］（念のため【】も）に対応 */
var TITLE_RE_ = /^\s*[\[［【]\s*([^\]］】]*?)\s*[\]］】]\s*([\s\S]*)$/;

/*
 * LINE Bot が自動で入れた予定は、タイトルの先頭に「【仮】」が付く（例：【仮】[受診同行] 山田花子（小倉北区））。
 * 管理者がカレンダーで確かめて「【仮】」を消すと確定。業務タグの読み取り・集計・自動記載のハッシュでは「【仮】」を除いて扱う。
 */
var PROVISIONAL_PREFIX_ = '【仮】';
var PROVISIONAL_RE_ = /^\s*[【［\[]\s*仮\s*[】］\]]\s*/;

/** タイトルの先頭の「【仮】」を除く（なければそのまま） */
function stripProvisional_(summary) {
  return String(summary == null ? '' : summary).replace(PROVISIONAL_RE_, '');
}

function parseTitle_(summary) {
  var raw = String(summary || '').trim();
  var provisional = PROVISIONAL_RE_.test(raw);
  var s = stripProvisional_(raw).trim();
  var m = TITLE_RE_.exec(s);
  if (!m) return { rawTag: '', content: s, provisional: provisional };
  return { rawTag: m[1], content: String(m[2] || '').trim(), provisional: provisional };
}

function resolveTag_(rawTag, tagIndex) {
  if (!rawTag) return { tag: APP.NO_TAG, category: APP.CATEGORY.UNKNOWN, hasClient: false, known: false };
  var entry = tagIndex[normalizeTag_(rawTag)];
  if (entry) return { tag: entry.tag, category: entry.category, hasClient: entry.hasClient, known: true };
  return { tag: String(rawTag).normalize('NFKC').trim(), category: APP.CATEGORY.UNKNOWN, hasClient: false, known: false };
}

/* ---- 説明欄（3段構成：入力／自動記載／支援記録） ---- */

var INPUT_LINE_RE_ = /^\s*=+\s*入力エリア[^=]*=+\s*$/;
var SEPARATOR_LINE_RE_ = /^\s*=+\s*自動記載エリア[^=]*=+\s*$/;
var RECORD_LINE_RE_ = /^\s*=+\s*支援記録エリア[^=]*=+\s*$/;
var RECORD_HEADER_RE_ = /^\s*【支援記録】\s*/;
var PLACEHOLDER_RE_ = /^\s*[（(]ここに.*[）)]\s*$/;
/* 旧形式（2段）の自動記載エリアで GAS が書く見出し。ほかの見出し（依頼内容・申し送りなど）は入力として読み替える */
var AUTO_OWNED_SECTIONS_ = { '利用者情報': true, '今回の注意点': true };

/** Googleカレンダーの説明欄は HTML になることがあるのでテキストへ */
function htmlToText_(s) {
  s = String(s || '');
  if (!/<[a-z!\/][^>]*>/i.test(s)) return s.replace(/\r\n?/g, '\n');
  return s
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '・')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x([0-9a-f]+);/gi, function (m, h) { return codePointToString_(parseInt(h, 16), m); })
    .replace(/&#(\d+);/g, function (m, d) { return codePointToString_(parseInt(d, 10), m); })
    .replace(/&amp;/g, '&')
    .replace(/\r\n?/g, '\n');
}

function codePointToString_(cp, fallback) {
  if (!(cp > 0 && cp <= 0x10FFFF) || (cp >= 0xD800 && cp <= 0xDFFF)) return fallback;
  if (cp <= 0xFFFF) return String.fromCharCode(cp);
  cp -= 0x10000;
  return String.fromCharCode(0xD800 + (cp >> 10), 0xDC00 + (cp & 0x3FF));
}

function markerType_(line) {
  if (INPUT_LINE_RE_.test(line)) return 'input';
  if (SEPARATOR_LINE_RE_.test(line)) return 'auto';
  if (RECORD_LINE_RE_.test(line)) return 'record';
  return '';
}

/** 支援記録の本文（【支援記録】の見出しと記入例を除く） */
function cleanRecordLines_(lines) {
  return lines
    .map(function (l) { return l.replace(RECORD_HEADER_RE_, ''); })
    .filter(function (l) { return !PLACEHOLDER_RE_.test(l); })
    .join('\n')
    .trim();
}

/**
 * 説明欄を「入力エリア」「自動記載エリア」「支援記録エリア」に分ける。
 *   v2（3段）    … 区切り線で分ける。最初の区切り線より上に書かれた文章は入力として扱う。
 *   legacy（2段）… 区切り線より上＝支援記録、下＝自動記載。下のうち【依頼内容】【申し送り】など
 *                  GAS が書く見出し以外は入力として読み替える。
 *   none（区切り線なし）… 集計（record）では全体を支援記録として扱う（過去の予定との互換）。
 *                  自動記載（input）では全体を入力として扱う。先頭が【支援記録】なら支援記録。
 * @return {{text, format, input, autoArea, record, recordRaw, hasSeparator}}
 *   record：集計・書き戻し用の支援記録、recordRaw：説明欄を作り直すときにそのまま残す支援記録
 */
function splitDescription_(description) {
  var text = htmlToText_(description);
  var lines = text.split('\n');
  var segs = { pre: [], input: [], auto: [], record: [] };
  var seen = {};
  var markerOrder_ = [];
  var cur = 'pre';
  lines.forEach(function (line) {
    var t = markerType_(line);
    if (t) {
      cur = t;
      seen[t] = true;
      if (markerOrder_.indexOf(t) < 0) markerOrder_.push(t);
      return;
    }
    segs[cur].push(line);
  });

  var out = { text: text, format: 'none', input: '', autoArea: '', record: '', recordRaw: '', hasSeparator: false, recordFirst: false, leadingUnpaid: false };
  if (seen.input || seen.record) {
    out.format = 'v2';
    out.input = segs.pre.concat(segs.input).join('\n').trim();
    out.autoArea = segs.auto.join('\n').trim();
    out.record = cleanRecordLines_(segs.record);
    out.recordRaw = segs.record.filter(function (l) { return !PLACEHOLDER_RE_.test(l); }).join('\n').replace(/^\s*\n+|\s+$/g, '');
    // 職員予定フォームの新しい並び：支援記録エリアが入力エリアより前にある。
    out.recordFirst = markerOrder_[0] === 'record' && markerOrder_.indexOf('input') > 0;
    out.leadingUnpaid = out.recordFirst && segs.pre.join('\n').trim() === '（無償対応）';
  } else if (seen.auto) {
    out.format = 'legacy';
    out.autoArea = segs.auto.join('\n').trim();
    out.record = cleanRecordLines_(segs.pre);
    out.recordRaw = out.record;
    out.input = parseSections_(out.autoArea)
      .filter(function (s) { return !AUTO_OWNED_SECTIONS_[sectionName_(s.header)]; })
      .map(function (s) { return [s.header].concat(s.lines).join('\n').trim(); })
      .filter(function (t) { return t; })
      .join('\n');
  } else {
    out.record = cleanRecordLines_(lines);
    var first = lines.filter(function (l) { return l.trim(); })[0] || '';
    if (RECORD_HEADER_RE_.test(first)) {
      out.recordRaw = out.record;
    } else {
      out.input = text.trim();
    }
  }
  out.hasSeparator = out.format !== 'none';
  return out;
}

/**
 * 3段の説明欄を作る。
 * @param {{input?: string, auto?: string, record?: string}} parts record は支援記録エリアの本文（空なら記入例）
 */
function composeDescription_(parts) {
  parts = parts || {};
  var input = String(parts.input || '').trim();
  var auto = String(parts.auto || '').trim();
  var record = String(parts.record || '').replace(/^\s*\n+|\s+$/g, '');
  if (parts.recordFirst) {
    var lead = '';
    if (parts.leadingUnpaid) {
      var inputLines = input.split('\n');
      if ((inputLines[0] || '').trim() === '（無償対応）') {
        lead = '（無償対応）';
        input = inputLines.slice(1).join('\n').trim();
      }
    }
    var top = [];
    if (lead) top.push(lead);
    top.push(APP.RECORD_SEPARATOR);
    top.push(record || APP.RECORD_PLACEHOLDER);
    top.push(APP.INPUT_SEPARATOR);
    if (input) top.push(input);
    top.push(APP.SEPARATOR);
    if (auto) top.push(auto);
    return top.join('\n');
  }
  var out = [APP.INPUT_SEPARATOR];
  if (input) out.push(input);
  out.push(APP.SEPARATOR);
  if (auto) out.push(auto);
  out.push(APP.RECORD_SEPARATOR);
  out.push(record || APP.RECORD_PLACEHOLDER);
  return out.join('\n');
}

/**
 * Calendar API のイベント → 集計用の形。集計対象外（終日・取消・辞退・不在など）は null。
 */
function normalizeEvent_(ev, tagIndex) {
  if (!ev || ev.status === 'cancelled') return null;
  if (!ev.start || !ev.start.dateTime || !ev.end || !ev.end.dateTime) return null; // 終日イベントを除外
  if (SKIP_EVENT_TYPES_[ev.eventType]) return null;
  if (isDeclinedBySelf_(ev)) return null;
  var start = new Date(ev.start.dateTime);
  var end = new Date(ev.end.dateTime);
  var title = parseTitle_(ev.summary);
  var tagInfo = resolveTag_(title.rawTag, tagIndex);
  var desc = splitDescription_(ev.description);
  return {
    id: ev.id,
    summary: String(ev.summary || ''),
    start: start,
    end: end,
    minutes: Math.max(0, Math.round((end.getTime() - start.getTime()) / 60000)),
    tag: tagInfo.tag,
    category: tagInfo.category,
    hasClient: tagInfo.hasClient,
    knownTag: tagInfo.known,
    content: title.content,
    provisional: title.provisional,
    location: String(ev.location || '').trim(),
    input: desc.input,
    autoArea: desc.autoArea,
    record: desc.record,
    recordRaw: desc.recordRaw,
    recordFirst: !!desc.recordFirst,
    leadingUnpaid: !!desc.leadingUnpaid,
    descFormat: desc.format,
    hasSeparator: desc.hasSeparator,
    etag: String(ev.etag || ''),
    ext: (ev.extendedProperties && ev.extendedProperties.private) || {},
    transparent: ev.transparency === 'transparent'
  };
}

/* ======================================================================
 * Task 2：シート自動生成（初期セットアップ）
 * ==================================================================== */

function setupSheets() {
  var ss = getSpreadsheet_();
  ss.setSpreadsheetTimeZone(APP.TZ);

  /* 職員マスタ */
  var staff = ensureSheet_(ss, APP.SHEET.STAFF, STAFF_HEADERS_);
  fillMissingHeaders_(staff, STAFF_HEADERS_);   // 10列のまま作ったシートに K「職員ID」・L「勤務曜日」を足す
  staff.getRange('K2:L').setNumberFormat('@');
  staff.getRange('M1').setNote('優先順位：推薦で先に出す順番。1・2・3…（小さいほど先）。同じ順番の人は、点数（空き時間・移動・同じエリア）の高い順。\n' +
    '空欄の人は、番号のある人より後ろ。条件（勤務曜日・勤務時間・重なり・移動）を満たさない人は、順番にかかわらず推薦しません。');
  staff.getRange('L1').setNote('勤務曜日：出勤する曜日（例：月火水、月木金、火〜金）。空欄なら月〜金。\n' +
    '書いた曜日以外の日は推薦に出しません。土日・祝日は、この列にかかわらず全員を推薦に出しません。');
  staff.getRange('C2:C').setDataValidation(SpreadsheetApp.newDataValidation()
    .requireValueInList(['常勤', '非常勤'], true).setAllowInvalid(false).build());
  staff.getRange('D2:D').setNumberFormat('0.0');
  staff.getRange('E2:F').setDataValidation(SpreadsheetApp.newDataValidation().requireCheckbox().build());
  staff.getRange('H2:I').setNumberFormat('@');
  staff.getRange('A1').setNote('1行に1職員。カレンダーIDはGoogleカレンダーの「設定と共有 > カレンダーの統合」にあるID。\n' +
    '集計対象フラグ：月次集計に含める。自動割当対象：AreaOptimizer（空き職員の推薦）の候補に含める。どちらもチェックした職員だけが対象。\n' +
    '出発拠点住所：その日最初の予定までの移動時間の起点（空欄なら OFFICE_ADDRESS）。勤務開始/終了：HH:mm（空欄なら 08:30/17:30）。');
  setWidths_(staff, [120, 300, 80, 100, 100, 100, 260, 80, 80, 200, 80, 120, 80]);

  /* 業務タグマスタ */
  var tags = ensureSheet_(ss, APP.SHEET.TAGS, TAG_HEADERS_);
  if (tags.getLastRow() < 2) {
    tags.getRange(2, 1, DEFAULT_TAGS_.length, TAG_HEADERS_.length).setValues(DEFAULT_TAGS_);
  }
  tags.getRange('B2:B').setDataValidation(SpreadsheetApp.newDataValidation()
    .requireValueInList([APP.CATEGORY.DIRECT, APP.CATEGORY.INDIRECT], true).setAllowInvalid(false).build());
  tags.getRange('D2:D').setDataValidation(SpreadsheetApp.newDataValidation().requireCheckbox().build());
  tags.getRange('A1').setNote('タイトル [業務タグ] の正規表。別名に書いた表記（全角・半角の違いは自動で吸収）も同じタグとして集計します。\n' +
    '「' + APP.TRAVEL_TAG + '」タグの時間が月次集計の「移動時間」になります。\n利用者名あり：タイトルの後ろが利用者名のタグ（kintone連携・支援記録の書き戻し対象）。');
  setWidths_(tags, [120, 100, 300, 100, 240]);

  /* 実績ログ（テキスト列は書式を「書式なしテキスト」にして、数式・数値への自動変換を防ぐ） */
  var log = ensureSheet_(ss, APP.SHEET.LOG, LOG_HEADERS_);
  log.getRange('A2:A').setNumberFormat('yyyy-mm');
  log.getRange('B2:B').setNumberFormat('@');
  log.getRange('C2:C').setNumberFormat('yyyy/mm/dd');
  log.getRange('D2:E').setNumberFormat('HH:mm');
  log.getRange('F2:F').setNumberFormat('0');
  log.getRange('G2:M').setNumberFormat('@');
  setWidths_(log, [80, 160, 90, 60, 60, 70, 100, 70, 100, 80, 200, 220, 400]);

  /* 月次集計（SUMIFS / COUNTIFS を自動設定） */
  var summary = ensureSheet_(ss, APP.SHEET.SUMMARY, null);
  writeSummaryFormulas_(summary);

  /* 月次評価・処理ログ */
  var evalSheet = ensureSheet_(ss, APP.SHEET.EVAL, EVAL_HEADERS_);
  evalSheet.getRange('A2:A').setNumberFormat('@');
  evalSheet.getRange('B2:C').setNumberFormat('@');
  evalSheet.getRange('E2:F').setNumberFormat('0.0%');
  evalSheet.getRange('H2:O').setNumberFormat('@').setWrap(true).setVerticalAlignment('top');
  evalSheet.getRange('A1').setNote('Gemini による参考評価です。人事評価にそのまま使わず、面談や振り返りの材料としてご利用ください。');
  setWidths_(evalSheet, [80, 100, 70, 90, 90, 90, 70, 260, 320, 320, 320, 320, 130, 130, 80]);
  ensureSheet_(ss, APP.SHEET.SYSLOG, SYSLOG_HEADERS_);
  setWidths_(getSheet_(APP.SHEET.SYSLOG), [150, 200, 70, 700]);

  logInfo_('シート作成', 'OK', 'v' + APP.VERSION);
  notify_('シートを作成・更新しました。\n「職員マスタ」に職員名・カレンダーID・雇用形態・月間所定時間を入れ、集計対象にチェックしてください。');
}

/** シートがなければ作り、1行目が空ならヘッダーを入れる（既存データは消さない） */
function ensureSheet_(ss, name, headers) {
  var sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  if (headers && headers.length) {
    var first = sh.getRange(1, 1, 1, headers.length).getValues()[0];
    var empty = first.every(function (v) { return v === '' || v == null; });
    if (empty) sh.getRange(1, 1, 1, headers.length).setValues([headers]);
    sh.getRange(1, 1, 1, headers.length).setFontWeight('bold').setBackground('#e8f2f0');
    sh.setFrozenRows(1);
  }
  return sh;
}

/** 1行目の見出しのうち空のセルだけ埋める（列を足したときに、今ある見出しや値を変えずに追加する） */
function fillMissingHeaders_(sh, headers) {
  var row = sh.getRange(1, 1, 1, headers.length).getValues()[0];
  var changed = false;
  headers.forEach(function (h, i) {
    if (row[i] === '' || row[i] == null) {
      row[i] = h;
      changed = true;
    }
  });
  if (changed) sh.getRange(1, 1, 1, headers.length).setValues([row]);
  sh.getRange(1, 1, 1, headers.length).setFontWeight('bold').setBackground('#e8f2f0');
}

function setWidths_(sh, widths) {
  widths.forEach(function (w, i) { sh.setColumnWidth(i + 1, w); });
}

function colLetter_(n) {
  var s = '';
  while (n > 0) {
    var m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/**
 * 月次集計シートの数式。B1 の「対象年月」を変えると全体が再計算される。
 * 2行目：全体の合計・比率、3行目：見出し、4行目以降：職員別（職員マスタの集計対象を FILTER で展開）。
 */
function writeSummaryFormulas_(sh) {
  var excluded = staffJobContext_(true).excluded;
  var L = "'" + APP.SHEET.LOG + "'!";
  var S = "'" + APP.SHEET.STAFF + "'!";
  var first = APP.SUMMARY_FIRST_ROW;
  var lastRow = first + APP.SUMMARY_ROWS - 1;
  var cols = SUMMARY_HEADERS_.length;

  if (sh.getMaxRows() < lastRow) sh.insertRowsAfter(sh.getMaxRows(), lastRow - sh.getMaxRows());
  if (sh.getMaxColumns() < cols) sh.insertColumnsAfter(sh.getMaxColumns(), cols - sh.getMaxColumns());
  var prevYmCell = sh.getRange('B1').getValue();
  sh.getRange(1, 1, sh.getMaxRows(), sh.getMaxColumns()).clearContent();

  sh.getRange('A1').setValue('対象年月');
  sh.getRange('B1').setValue(prevYmCell instanceof Date ? prevYmCell : ymToCell_(ymOf_(new Date())))
    .setNumberFormat('yyyy-mm')
    .setDataValidation(SpreadsheetApp.newDataValidation().requireDate().setAllowInvalid(false).build())
    .setBackground('#fff6e5').setFontWeight('bold');
  sh.getRange('C1').setValue('← 2026/11/1 のように入力すると、その月で再計算されます（集計はメニュー「業務管理」から）');

  /* 2行目：全体 */
  var sumRange = function (c) { return c + first + ':' + c; };
  sh.getRange('A2').setValue('全体');
  sh.getRange('C2:L2').setFormulas([[
    '=SUM(' + sumRange('C') + ')',
    '=SUM(' + sumRange('D') + ')',
    '=SUM(' + sumRange('E') + ')',
    '=SUM(' + sumRange('F') + ')',
    '=SUM(' + sumRange('G') + ')',
    '=SUM(' + sumRange('H') + ')',
    '=IF(N(D2)=0,0,E2/D2)',
    '=IF(N(D2)=0,0,G2/D2)',
    '=SUM(' + sumRange('K') + ')',
    '=IF(N(C2)=0,"",D2/C2)'
  ]]);

  /* 3行目：見出し */
  sh.getRange(3, 1, 1, cols).setValues([SUMMARY_HEADERS_]).setFontWeight('bold').setBackground('#e8f2f0');

  /* 4行目以降 */
  sh.getRange('A' + first).setFormula(staffSummaryFormula_(S, excluded));
  var formulas = [];
  for (var r = first; r <= lastRow; r++) {
    var a = '$A' + r;
    var base = L + '$F:$F,' + L + '$A:$A,$B$1,' + L + '$G:$G,' + a;
    formulas.push([
      '=IF(' + a + '="","",IFERROR(VLOOKUP(' + a + ',' + S + '$A:$D,3,FALSE),""))',
      '=IF(' + a + '="","",IFERROR(VLOOKUP(' + a + ',' + S + '$A:$D,4,FALSE),""))',
      '=IF(' + a + '="","",SUMIFS(' + base + ')/60)',
      '=IF(' + a + '="","",SUMIFS(' + base + ',' + L + '$J:$J,"' + APP.CATEGORY.DIRECT + '")/60)',
      '=IF(' + a + '="","",SUMIFS(' + base + ',' + L + '$J:$J,"' + APP.CATEGORY.INDIRECT + '")/60)',
      '=IF(' + a + '="","",SUMIFS(' + base + ',' + L + '$I:$I,"' + APP.TRAVEL_TAG + '")/60)',
      '=IF(' + a + '="","",SUMIFS(' + base + ',' + L + '$J:$J,"' + APP.CATEGORY.UNKNOWN + '")/60)',
      '=IF(' + a + '="","",IF(N($D' + r + ')=0,0,$E' + r + '/$D' + r + '))',
      '=IF(' + a + '="","",IF(N($D' + r + ')=0,0,$G' + r + '/$D' + r + '))',
      '=IF(' + a + '="","",COUNTIFS(' + L + '$A:$A,$B$1,' + L + '$G:$G,' + a + ',' + L + '$J:$J,"' + APP.CATEGORY.DIRECT + '"))',
      '=IF(' + a + '="","",IF(N($C' + r + ')=0,"",$D' + r + '/$C' + r + '))'
    ]);
  }
  sh.getRange(first, 2, APP.SUMMARY_ROWS, cols - 1).setFormulas(formulas);

  sh.getRange('C2:H' + lastRow).setNumberFormat('0.0');
  sh.getRange('I2:J' + lastRow).setNumberFormat('0.0%');
  sh.getRange('K2:K' + lastRow).setNumberFormat('0');
  sh.getRange('L2:L' + lastRow).setNumberFormat('0.0%');
  sh.getRange('A2:L2').setFontWeight('bold').setBackground('#f3f8f7');
  sh.setFrozenRows(3);
  setWidths_(sh, [120, 70, 110, 100, 110, 110, 90, 90, 90, 90, 70, 150]);
}

/* ======================================================================
 * Task 2：集計処理（実績ログの該当月を上書き）
 * ==================================================================== */

/**
 * 指定年月の全職員（集計対象）のカレンダーから、終日を除くイベントを抽出して実績ログを上書きする。
 * 取得に失敗した職員の既存行は消さない。
 * @param {string} ym 'YYYY-MM'
 */
function aggregateMonth(ym) {
  ym = parseYm_(ym);
  if (!ym) throw new Error('対象年月は YYYY-MM 形式で指定してください');
  var props = PropertiesService.getScriptProperties();
  var key = staffAggregationKey_(ym);
  props.setProperty(key, JSON.stringify({status:'RUNNING'}));
  var job = staffJobContext_(true);
  var range = monthRange_(ym);
  var staff = loadStaff_().filter(function (s) { return s.aggregate && s.calendarId; });
  if (!staff.length) throw new Error('職員マスタに「集計対象」かつカレンダーIDのある職員がいません');
  var tagIndex = loadTagIndex_();
  var ymCell = ymToCell_(ym);

  var rows = [];
  var done = {};
  var errors = [];
  var unknownTags = {};
  var version = staffAnalyticsVersion_(job, staff);
  var included = staffAnalyticsNames_(staff, job.excluded);
  var calendars = [];
  staff.forEach(function (s) {
    if (!included.has(s.name)) {
      done[s.name] = true;
      return;
    }
    var events;
    try {
      var calendar = staffMonthlyCalendar_(job, s, range);
      events = calendar.events;
      calendars.push(calendar.digest);
    } catch (err) {
      errors.push(s.name + '：' + err.message);
      return;
    }
    done[s.name] = true;
    events.forEach(function (raw) {
      var e = normalizeEvent_(raw, tagIndex);
      if (!e || !staffClientHintMatches_(e)) return;
      if (e.transparent && e.category === APP.CATEGORY.UNKNOWN) return; // 「空き時間」表示のメモ的な予定は除外
      if (e.start < range.start || e.start >= range.end) return; // 月をまたぐ予定は開始日の月に計上
      if (!e.knownTag) unknownTags[e.tag] = (unknownTags[e.tag] || 0) + 1;
      rows.push([
        ymCell,
        e.id,
        fmt_(e.start, 'yyyy/MM/dd'),
        fmt_(e.start, 'HH:mm'),
        fmt_(e.end, 'HH:mm'),
        e.minutes,
        s.name,
        s.employment,
        e.tag,
        e.category,
        truncate_(e.content, 500),
        truncate_(e.location, 500),
        truncate_(e.record, APP.CELL_TEXT_MAX)
      ]);
    });
  });

  writeLogRows_(ym, rows, done);
  getSheet_(APP.SHEET.SUMMARY).getRange('A' + APP.SUMMARY_FIRST_ROW)
    .setFormula(staffSummaryFormula_("'" + APP.SHEET.STAFF + "'!", job.excluded));
  SpreadsheetApp.flush();
  if (errors.length) {
    props.setProperty(key, JSON.stringify({status:'PARTIAL'}));
  } else {
    var logs = rows.map(staffLogRow_);
    staffCheckLog_(job, staff, logs);
    props.setProperty(key, JSON.stringify({completedAt:Date.now(), version:version, log:staffLogDigest_(logs),
      calendar:staffDigest_(JSON.stringify(calendars))}));
  }
  var result = {
    ym: ym,
    staff: calendars.length,
    events: rows.length,
    unknownTags: unknownTags,
    errors: errors
  };
  logInfo_('月次集計 ' + ym, errors.length ? 'PARTIAL' : 'OK', JSON.stringify(result));
  return result;
}

/** 実績ログから「対象年月 × 取得できた職員」の行を消し、新しい行を足して並べ替える */
function writeLogRows_(ym, newRows, staffDone) {
  var sh = getSheet_(APP.SHEET.LOG);
  var width = LOG_HEADERS_.length;
  var last = sh.getLastRow();
  var keep = [];
  if (last > 1) {
    var values = sh.getRange(2, 1, last - 1, width).getValues();
    var disp = sh.getRange(2, 1, last - 1, width).getDisplayValues();
    values.forEach(function (r, i) {
      var isTarget = disp[i][0] === ym && staffDone[String(r[6])];
      if (isTarget || String(r[1] || '') === '') return;
      /* 時刻は表示文字列で書き戻す（1899年基準の Date を往復させない） */
      r[3] = disp[i][3];
      r[4] = disp[i][4];
      keep.push(r);
    });
    sh.getRange(2, 1, last - 1, width).clearContent();
  }
  var all = keep.concat(newRows);
  if (!all.length) return;
  /* テキスト列の書式を先に固定（イベントIDや記録が数式・数値に化けないように） */
  sh.getRange(2, 2, all.length, 1).setNumberFormat('@');
  sh.getRange(2, 7, all.length, 7).setNumberFormat('@');
  sh.getRange(2, 1, all.length, width).setValues(all);
  sh.getRange(2, 1, all.length, width).sort([
    { column: 1, ascending: true },
    { column: 3, ascending: true },
    { column: 7, ascending: true },
    { column: 4, ascending: true }
  ]);
}

/* ======================================================================
 * メニュー
 * ==================================================================== */

function onOpen() {
  var ui = SpreadsheetApp.getUi();
  ui.createMenu('業務管理')
    .addItem('今月分を集計', 'menuAggregateThisMonth')
    .addItem('先月分を集計', 'menuAggregateLastMonth')
    .addItem('年月を指定して集計…', 'menuAggregateByMonth')
    .addSeparator()
    .addItem('自動記載を今すぐ実行（今日から14日分）', 'menuRunAutoFill')
    .addItem('自動記載の試運転（カレンダーに書き込まない）', 'menuAutoFillDryRun')
    .addItem('支援記録をDBへ書き戻し（直近31日）', 'menuWriteBackRecords')
    .addSeparator()
    .addItem('月次評価を作成（先月分・Gemini）', 'menuEvaluateLastMonth')
    .addItem('月次評価を作成（年月指定）…', 'menuEvaluateByMonth')
    .addSeparator()
    .addSubMenu(ui.createMenu('初期設定')
      .addItem('シートを作成・更新', 'setupSheets')
      .addItem('自動実行トリガーを設定（自動記載・日次・月次）', 'setupTriggers')
      .addItem('自動実行トリガーを削除', 'removeTriggers')
      .addItem('スクリプトプロパティを確認', 'menuCheckProperties')
      .addItem('推薦の試し（日付を指定・書き込みなし）…', 'menuTryRecommend'))
    .addToUi();
}

function menuAggregateThisMonth() {
  runAggregateFromMenu_(ymOf_(new Date()));
}

function menuAggregateLastMonth() {
  runAggregateFromMenu_(prevYm_(ymOf_(new Date())));
}

function menuAggregateByMonth() {
  var ym = promptYm_('集計する年月');
  if (ym) runAggregateFromMenu_(ym);
}

function runAggregateFromMenu_(ym) {
  var result = withLock_(function () { return aggregateMonth(ym); });
  setSummaryMonth_(ym);
  var msg = ym + ' を集計しました。\n職員 ' + result.staff + ' 名／イベント ' + result.events + ' 件';
  var unknown = Object.keys(result.unknownTags);
  if (unknown.length) msg += '\n\n業務タグマスタにないタグ（未分類で集計）：\n' + unknown.join('、');
  if (result.errors.length) msg += '\n\n取得できなかったカレンダー：\n' + result.errors.join('\n');
  notify_(msg);
}

/** 月次集計シートの B1（対象年月）を切り替える */
function setSummaryMonth_(ym) {
  var sh = getSpreadsheet_().getSheetByName(APP.SHEET.SUMMARY);
  if (sh) sh.getRange('B1').setValue(ymToCell_(ym));
}

/**
 * 推薦の試し：日付（と開始時刻）を入れると、推薦の候補と外れた理由を表示する。
 * カレンダー・シート・kintone には書かず、Gemini も地図も使わない（職員マスタと勤務曜日の確認用）。
 */
function menuTryRecommend() {
  var ui = getUi_();
  if (!ui) return;
  var res = ui.prompt('推薦の試し（書き込みなし）',
    '日付（と開始時刻）を入力してください。例：2026-12-10　または　2026-12-10 10:00（所要時間は2時間）', ui.ButtonSet.OK_CANCEL);
  if (res.getSelectedButton() !== ui.Button.OK) return;
  var m = /^\s*(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})(?:\s+(\d{1,2}:\d{2}))?\s*$/.exec(String(res.getResponseText()).normalize('NFKC'));
  if (!m) {
    ui.alert('日付の形式が正しくありません（例：2026-12-10 または 2026-12-10 10:00）');
    return;
  }
  var ymd = m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
  var r = recommendStaff({ date: ymd, start: m[4] || '', durationMin: 120, maxResults: 20, useMaps: false });
  ui.alert(describeTryRecommend_(r));
}

function describeTryRecommend_(r) {
  var d = dateAtMin_(r.request.date, 0);
  var head = r.request.date + '（' + WEEKDAY_JA_.charAt(d.getDay()) + '）' + (r.request.start ? ' ' + r.request.start + '開始' : '') + '・2時間';
  var lines = [head];
  if (r.closed) lines.push('', '休業日（' + r.closed + '）のため、推薦しません。');
  (r.notes || []).forEach(function (n) { lines.push('⚠ ' + n); });
  if (!r.closed) {
    lines.push('', '■ 推薦の候補（' + r.candidates.length + '名）');
    lines.push('（優先順位の小さい順。同じ順位は点数の高い順）');
    r.candidates.forEach(function (c) {
      lines.push('・' + (c.priority ? '［優先' + c.priority + '］' : '［優先なし］') + c.staffName + '　' + c.suggestedStart + '〜' + c.suggestedEnd + '（' + c.score + '点）');
    });
    lines.push('', '■ 候補にならない職員（' + r.unavailable.length + '名）');
    r.unavailable.forEach(function (u) { lines.push('・' + u.staffName + '：' + u.reason); });
  }
  lines.push('', '※ 書き込みはしていません。移動時間は区からの推定です（地図は使っていません）。');
  return lines.join('\n');
}

function promptYm_(label) {
  var ui = getUi_();
  if (!ui) return '';
  var res = ui.prompt(label, 'YYYY-MM 形式で入力してください（例：2026-11）', ui.ButtonSet.OK_CANCEL);
  if (res.getSelectedButton() !== ui.Button.OK) return '';
  var ym = parseYm_(res.getResponseText());
  if (!ym) ui.alert('年月の形式が正しくありません（例：2026-11）');
  return ym;
}

function menuRunAutoFill() {
  var r = withLock_(function () { return autoFillEvents_({ mode: 'full' }); });
  notify_(describeAutoFillResult_(r));
}

function menuAutoFillDryRun() {
  var r = withLock_(function () { return autoFillEvents_({ mode: 'full', dryRun: true }); });
  notify_(describeAutoFillResult_(r) + '\n\n試運転のため、カレンダーには書き込んでいません。\n載せる項目名と状態は「処理ログ」シートに出しました（値は出していません）。');
}

function menuWriteBackRecords() {
  var today = startOfDay_(new Date());
  var r = withLock_(function () { return writeBackSupportRecords(addDays_(today, -31), addDays_(today, 1)); });
  notify_('支援記録の書き戻し：反映 ' + r.upserted + ' 件（追加 ' + r.inserted + '／更新 ' + r.updated + '）／取消反映 ' + r.cancelled + ' 件' +
    (r.errors.length ? '\n\n' + r.errors.slice(0, 10).join('\n') : ''));
}

function menuEvaluateLastMonth() {
  runEvaluateFromMenu_(prevYm_(ymOf_(new Date())));
}

function menuEvaluateByMonth() {
  var ym = promptYm_('評価する年月');
  if (ym) runEvaluateFromMenu_(ym);
}

function runEvaluateFromMenu_(ym) {
  var r = withLock_(function () { return evaluateMonthlyProductivity(ym); });
  notify_(ym + ' の月次評価：作成 ' + r.done + ' 名／スキップ（作成済み） ' + r.skipped + ' 名／失敗 ' + r.failed + ' 名' +
    (r.continued ? '\n\n時間内に終わらなかった分は、1分後に自動で続きを実行します。' : ''));
}

/** 必要なプロパティが入っているかだけを表示（値は表示しない） */
function menuCheckProperties() {
  var props = PropertiesService.getScriptProperties().getProperties();
  var groups = [
    ['共通', ['API_KEY', 'SPREADSHEET_ID', 'OFFICE_ADDRESS']],
    ['データ層', ['DATA_BACKEND']],
    ['kintone（利用者）', ['KINTONE_BASE_URL', 'KINTONE_CLIENT_APP_ID', 'KINTONE_CLIENT_API_TOKEN', 'KINTONE_CLIENT_FIELDS']],
    ['kintone（支援記録）', ['KINTONE_RECORD_APP_ID', 'KINTONE_RECORD_API_TOKEN', 'KINTONE_RECORD_FIELDS']],
    ['Supabase', ['SUPABASE_URL', 'SUPABASE_KEY', 'SUPABASE_CLIENT_TABLE', 'SUPABASE_RECORD_TABLE']],
    ['Gemini', ['GEMINI_API_KEY', 'GEMINI_MODEL']],
    ['自動記載（未設定なら既定値）', ['AUTOFILL_ENABLED', 'AUTOFILL_INTERVAL_MIN', 'AUTOFILL_ACTIVE_HOURS', 'AUTOFILL_DAYS_AHEAD',
      'AUTOFILL_MAX_GEMINI_PER_RUN', 'AUTOFILL_USE_GEMINI', 'AUTOFILL_FALLBACK_FIELDS', 'AUTOFILL_DRY_RUN']],
    ['Gemini版 Bot（未設定なら既定値。ALLOW_TEST_EVENTS はテスト用プロジェクトだけ true）', ['BOT_MEMO_USE_GEMINI', 'ALLOW_TEST_EVENTS']]
  ];
  var lines = groups.map(function (g) {
    return '■ ' + g[0] + '\n' + g[1].map(function (k) {
      return '  ' + (props[k] ? '✓ ' : '－ ') + k;
    }).join('\n');
  });
  notify_('スクリプトプロパティの設定状況（✓＝設定済み）\n\n' + lines.join('\n\n') +
    '\n\n必須：共通の API_KEY（Webアプリを使う場合）、DATA_BACKEND に応じた接続情報、GEMINI_API_KEY（評価・自動記載の判定を使う場合。課金を有効にしたプロジェクトのキー）');
}

/* ======================================================================
 * トリガー（日次・月次）
 * ==================================================================== */

var TRIGGER_HANDLERS_ = ['runDailyJob', 'runMonthlyJob', 'runAutoFill'];

function setupTriggers() {
  removeTriggers(true);
  var dailyHour = Number(getProp_('DAILY_TRIGGER_HOUR', '5'));
  var monthlyDay = Number(getProp_('MONTHLY_TRIGGER_DAY', '3'));
  var interval = autoFillIntervalMin_();
  ScriptApp.newTrigger('runDailyJob').timeBased().everyDays(1).atHour(dailyHour).inTimezone(APP.TZ).create();
  ScriptApp.newTrigger('runMonthlyJob').timeBased().onMonthDay(monthlyDay).atHour(7).inTimezone(APP.TZ).create();
  ScriptApp.newTrigger('runAutoFill').timeBased().everyMinutes(interval).create();
  var hours = autoFillActiveHours_();
  logInfo_('トリガー設定', 'OK', '自動記載 ' + interval + '分ごと／日次 ' + dailyHour + '時台／月次 毎月' + monthlyDay + '日 7時台');
  notify_('自動実行を設定しました。\n' +
    '・自動記載：' + interval + '分ごと（' + hours.start + ':00〜' + hours.end + ':00 のあいだ。新しい予定・入力が変わった予定だけ）\n' +
    '・日次：毎日 ' + dailyHour + '時台（今月の集計・自動記載の全件見直し・支援記録の書き戻し）\n' +
    '・月次：毎月 ' + monthlyDay + ' 日 7時台（先月の確定集計・Gemini 月次評価）');
}

function removeTriggers(silent) {
  var handlers = TRIGGER_HANDLERS_.concat(['continueMonthlyEvaluation']);
  var n = 0;
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (handlers.indexOf(t.getHandlerFunction()) >= 0) {
      ScriptApp.deleteTrigger(t);
      n++;
    }
  });
  if (silent !== true) notify_('自動実行トリガーを ' + n + ' 件削除しました。');
}

/** 日次：今月の集計（月初5日までは先月も）・自動記載の全件見直し・支援記録の書き戻し */
function runDailyJob() {
  withLock_(function () {
    var now = new Date();
    var today = startOfDay_(now);
    var ym = ymOf_(now);
    safeRun_('日次：月次集計 ' + ym, function () { return aggregateMonth(ym); });
    if (now.getDate() <= 5) {
      var prev = prevYm_(ym);
      safeRun_('日次：月次集計 ' + prev, function () { return aggregateMonth(prev); });
    }
    /* 全件見直し（kintone 側の変更も反映）。時間内に終わらなければ、次の15分ごとの実行で続きを行う */
    if (toBool_(getProp_('AUTOFILL_ENABLED', 'true'), true)) {
      safeRun_('日次：自動記載の全件見直し', function () { return autoFillEvents_({ mode: 'full', budgetSec: 180 }); });
    }
    var back = Number(getProp_('WRITEBACK_DAYS_BACK', '7'));
    safeRun_('日次：支援記録の書き戻し', function () { return writeBackSupportRecords(addDays_(today, -back), addDays_(today, 1)); });
  });
}

/** 月次：先月の確定集計 → Gemini 月次評価（時間切れは自動で続きを実行） */
function runMonthlyJob() {
  var ym = prevYm_(ymOf_(new Date()));
  withLock_(function () {
    safeRun_('月次：確定集計 ' + ym, function () { return aggregateMonth(ym); });
  });
  safeRun_('月次：Gemini評価 ' + ym, function () { return evaluateMonthlyProductivity(ym); });
}

/* ======================================================================
 * Webアプリの入口（Bot から呼ぶ API）
 *   POST JSON { apiKey, action, ... }
 *     action = "intake"          … 依頼1件の受付（利用者の判定・下書き・推薦・Gemini の要約。BotSupport.js）
 *     action = "recommend"       … 空き職員のスコアリング（AreaOptimizer.js）
 *     action = "buildEventDraft" … フォームのJSONから予定のタイトル・場所・説明文を作る（DataRepository.js）
 *     action = "registerEvent"   … 指定職員のカレンダーに予定を登録（AreaOptimizer.js）
 *   ※ GAS の Webアプリはリクエストヘッダーを読めないため、APIキーは本文の apiKey で受け取る。
 * ==================================================================== */

function doGet() {
  return jsonOut_({ ok: true, service: 'yorisou-calendar-ops', version: APP.VERSION });
}

function doPost(e) {
  var body;
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return jsonOut_({ ok: false, error: 'invalid_json' });
  }
  var staffResponse = staffGyomuTryDispatch_(e, body);
  if (staffResponse !== null) return staffResponse;
  if (!verifyApiKey_(body.apiKey)) return jsonOut_({ ok: false, error: 'unauthorized' });
  try {
    switch (String(body.action || '')) {
      case 'intake':
        return jsonOut_(intakeRequest(body.payload || {}, body.options || {}));
      case 'recommend':
        return jsonOut_({ ok: true, result: recommendStaff(body.request || body) });
      case 'buildEventDraft':
        return jsonOut_({ ok: true, result: buildEventDraft(body.payload || {}) });
      case 'registerEvent':
        return jsonOut_(registerEvent(body));
      default:
        return jsonOut_({ ok: false, error: 'unknown_action' });
    }
  } catch (err) {
    logInfo_('WebAPI ' + body.action, 'ERROR', err.message);
    return jsonOut_({ ok: false, error: err.message });
  }
}

function jsonOut_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/** API_KEY と一致するか（ハッシュ同士を全バイト比較） */
function verifyApiKey_(given) {
  var expected = getProp_('API_KEY', '');
  if (!expected || !given) return false;
  var a = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(given), Utilities.Charset.UTF_8);
  var b = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, expected, Utilities.Charset.UTF_8);
  var diff = 0;
  for (var i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}
