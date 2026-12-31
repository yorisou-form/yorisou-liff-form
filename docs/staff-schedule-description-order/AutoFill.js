/**
 * 予定の自動記載（docs/calendar_autofill_design.md）
 *
 * 15分ごと（runAutoFill）と毎朝の全件見直し（runDailyJob）で職員カレンダーの予定を見て、
 * 説明欄の「自動記載エリア」に【利用者情報】【今回の注意点】を入れる。
 *   - Gemini の役割：載せる基本項目（住所・区・入院入所先・連絡先・生年月日）の判定と、
 *                    kintone の備考・入力エリア（用件・申し送り）から「今回の注意点」の要約（JSON）
 *   - GAS の役割  ：判定が true の項目だけ kintone の値を一字一句そのまま転記し、要約を検査して書き込む
 *   - Gemini へは仮名化した文章と「項目が登録されているか（true/false）」だけを送る。
 *     氏名・ふりがな・利用者ID・住所などの値・依頼元・職員名は送らない。医療・介護情報は取得もしない
 *   - 入力（タイトル・場所・入力エリア）のハッシュを予定の非公開プロパティ（extendedProperties.private）に保存し、
 *     変わっていない予定は処理しない。GAS の書き込みはハッシュの対象外なので、書いた予定を拾ってもループしない
 *   - 支援記録エリアは変更しない。書き込みは etag を指定し、職員の同時編集は上書きせず次回に回す
 *   - Gemini が使えないとき（エラー・判定不能・仮名化の確認で停止・未設定）は、業務タグごとの固定表で転記する
 *
 * 予定に保存する非公開プロパティ（値はすべて文字列）
 *   yoIn 入力のハッシュ／yoGem Gemini に送った内容のハッシュ／yoPick 載せた項目／yoNote 注意点（JSON）
 *   yoCid 利用者ID／yoState ok・fallback・unresolved・lapsed（解約）／yoWhy フォールバックの理由／yoTry Gemini の失敗回数
 *   yoRetry 再試行するか／yoVer 形式の版／yoAt 処理日時
 */

var AF_FORMAT_VERSION_ = '1';
var AF_PROMPT_VERSION_ = 'af1';
var AF_FIELDS_ = ['address', 'area', 'facility', 'phone', 'birthDate'];
var AF_LABELS_ = { address: '住所', area: '区', facility: '入院・入所先', phone: '連絡先', birthDate: '生年月日' };
var AF_LABEL_TO_KEY_ = { '住所': 'address', '区': 'area', '入院・入所先': 'facility', '連絡先': 'phone', '生年月日': 'birthDate' };
var AF_MAX_TRY_ = 3;
var AF_CAUTION_MAX_LINES_ = 3;
var AF_CAUTION_MAX_CHARS_ = 60;
var AF_TEXT_MAX_ = 1500;
var AF_WM_PREFIX_ = 'AUTOFILL_WM_';
var AF_SWEEP_PENDING_ = 'AUTOFILL_SWEEP_PENDING';
var AF_EXT_KEYS_ = ['yoVer', 'yoIn', 'yoGem', 'yoPick', 'yoNote', 'yoCid', 'yoState', 'yoWhy', 'yoTry', 'yoRetry'];
/* 比べるときは NFKC 後の文に当てるので、半角の括弧も受ける（全角の（）は NFKC で () になる） */
var AF_STAMP_RE_ = /^[（(]自動記載 [^）)]*[）)]$/;

/* 予定を作った直後（自動記載の前）に自動記載エリアへ入れる文 */
var AUTOFILL_PENDING_TEXT_ = '（自動記載待ち：次の自動処理で利用者情報と今回の注意点が入ります）';

/* フォールバックの固定表（業務タグ → 載せる項目）。AUTOFILL_FALLBACK_FIELDS（JSON）で上書き。"*" はその他すべて */
var AUTOFILL_FALLBACK_DEFAULTS_ = {
  '受診同行': ['address', 'area', 'facility', 'phone', 'birthDate'],
  '入退院支援': ['address', 'area', 'facility', 'phone', 'birthDate'],
  '転院・送迎': ['address', 'area', 'facility', 'phone'],
  '手続き同行': ['address', 'area', 'phone', 'birthDate'],
  '買物支援': ['address', 'area', 'phone'],
  '施設入居': ['address', 'area', 'facility', 'phone'],
  '*': ['address', 'area', 'facility', 'phone']
};

var AUTOFILL_SCHEMA_ = {
  type: 'OBJECT',
  properties: {
    include: {
      type: 'OBJECT',
      properties: {
        address: { type: 'BOOLEAN' }, area: { type: 'BOOLEAN' }, facility: { type: 'BOOLEAN' },
        phone: { type: 'BOOLEAN' }, birthDate: { type: 'BOOLEAN' }
      },
      required: ['address', 'area', 'facility', 'phone', 'birthDate'],
      propertyOrdering: ['address', 'area', 'facility', 'phone', 'birthDate']
    },
    cautions: { type: 'ARRAY', items: { type: 'STRING' } },
    confidence: { type: 'STRING', format: 'enum', enum: ['high', 'low'] }
  },
  required: ['include', 'cautions', 'confidence'],
  propertyOrdering: ['include', 'cautions', 'confidence']
};

var AUTOFILL_SYSTEM_PROMPT_ = [
  'あなたは一般社団法人よりそう（北九州市）で、生活支援の予定を確認するコーディネーターです。',
  '受診同行・入退院支援・転院送迎・手続き同行・買物支援・施設入居などの予定1件について、',
  '職員がカレンダーで見る「利用者情報」に載せる項目と、「今回の注意点」を決めてください。',
  '',
  '# 入力',
  '- 業務タグ、用件・申し送り（予定を作った人の入力）、kintoneの備考（利用者台帳の備考）、登録のある項目（true/false）、最初に向かう場所（自宅／自宅以外／未入力）。',
  '- 個人を特定できる情報は伏せてあります（本人＝利用者、職員、[人名]、[電話番号]、[番地]、[生年月日] など）。伏せ字の中身を推測しないでください。',
  '',
  '# include（載せる基本項目）',
  '- address＝住所、area＝区、facility＝入院・入所先、phone＝連絡先、birthDate＝生年月日。',
  '- 今回の支援で職員が現場で使う見込みがある項目だけ true。使わない項目と、登録のない項目は false。',
  '- 目安：自宅へ迎えに行く・訪問する→住所。病院や施設から出発する・入院や入所中の方→入院・入所先。当日本人と連絡を取る可能性がある→連絡先。受付や手続きで本人確認がある（受診・入退院・役所の手続きなど）→生年月日。',
  '- 判断できないときは confidence を "low" にする。判断できたら "high"。',
  '',
  '# cautions（今回の注意点）',
  '- 備考と用件・申し送りのうち、今回の支援の現場で気をつけることだけを2〜3行。関係するものがなければ空の配列。',
  '- 1行は40字程度まで。書かれていない事柄を足さない。推測しない。',
  '- 病名や薬の名前は書かず、「歩行時にふらつきがあるため手引きする」のように現場での配慮として書く。',
  '- 利用者は「本人」と書く。伏せ字・電話番号・住所・番号は書かない。今回の支援と関係のない経緯や家族関係の詳細は書かない。',
  '',
  '# 出力',
  '- 指定の JSON だけを返す。'
].join('\n');

/* ======================================================================
 * 入口
 * ==================================================================== */

/** 15分ごとのトリガー（setupTriggers で設定）。時間帯の外・前回の実行中は何もしない */
function runAutoFill() {
  if (!toBool_(getProp_('AUTOFILL_ENABLED', 'true'), true)) return null;
  var now = new Date();
  var hours = autoFillActiveHours_();
  var h = Number(fmt_(now, 'HH'));
  if (h < hours.start || h >= hours.end) return null;
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return null; // 前回の自動記載や日次処理がまだ動いている
  try {
    var pending = getProp_(AF_SWEEP_PENDING_, '') === '1';
    return autoFillEvents_({ mode: pending ? 'full' : 'incremental', quietLog: true });
  } finally {
    lock.releaseLock();
  }
}

function autoFillIntervalMin_() {
  var n = Number(getProp_('AUTOFILL_INTERVAL_MIN', '15'));
  return [5, 10, 15, 30].indexOf(n) >= 0 ? n : 15;
}

/** AUTOFILL_ACTIVE_HOURS（例 "7-21"）→ {start, end}。start 時から end 時の手前まで動く */
function autoFillActiveHours_() {
  var m = /^(\d{1,2})\s*[-〜~～]\s*(\d{1,2})$/.exec(getProp_('AUTOFILL_ACTIVE_HOURS', '7-21'));
  var start = m ? Number(m[1]) : 7;
  var end = m ? Number(m[2]) : 21;
  if (!(start >= 0 && end <= 24 && start < end)) return { start: 7, end: 21 };
  return { start: start, end: end };
}

/**
 * 自動記載の本体。
 * @param {{mode?: 'incremental'|'full', dryRun?: boolean, budgetSec?: number, now?: Date, quietLog?: boolean}} opts
 *   incremental：職員ごとに前回以降に更新された予定だけ（Calendar API の updatedMin）
 *   full       ：今日から AUTOFILL_DAYS_AHEAD 日分すべて（kintone 側の変更も反映。Gemini は送る内容が変わったときだけ）
 *   dryRun     ：カレンダーに書き込まない（処理ログに項目名と状態だけを出す）
 */
function autoFillEvents_(opts) {
  opts = opts || {};
  var full = opts.mode === 'full';
  var now = opts.now || new Date();
  var startedAt = Date.now();
  var budgetMs = (Number(opts.budgetSec) || Number(getProp_('AUTOFILL_TIME_BUDGET_SEC', '270')) || 270) * 1000;
  var daysAhead = Number(getProp_('AUTOFILL_DAYS_AHEAD', '14')) || 14;
  var to = addDays_(startOfDay_(now), daysAhead + 1);
  var apiKey = getProp_('GEMINI_API_KEY', '');
  var staffAll = loadStaff_();
  var ctx = {
    now: now,
    full: full,
    dryRun: opts.dryRun === true || toBool_(getProp_('AUTOFILL_DRY_RUN', 'false'), false),
    repo: getRepository_(),
    tagIndex: loadTagIndex_(),
    cache: {},
    staffNames: staffAll.map(function (s) { return s.name; }),
    fallbackTable: getJsonProp_('AUTOFILL_FALLBACK_FIELDS', AUTOFILL_FALLBACK_DEFAULTS_),
    gemini: {
      enabled: !!apiKey && toBool_(getProp_('AUTOFILL_USE_GEMINI', 'true'), true),
      apiKey: apiKey,
      model: getProp_('GEMINI_MODEL', 'gemini-2.5-flash').replace(/^models\//, ''),
      calls: 0,
      max: Number(getProp_('AUTOFILL_MAX_GEMINI_PER_RUN', '20')) || 20
    },
    stat: {
      mode: full ? 'full' : 'incremental', dryRun: false, events: 0, updated: 0, unchanged: 0,
      gemini: 0, reused: 0, fallback: 0, unresolved: 0, lapsed: 0, conflicts: 0, deferred: 0, complete: true, errors: [], preview: []
    }
  };
  var job = staffJobContext_(false);
  ctx.stat.dryRun = ctx.dryRun;
  var props = PropertiesService.getScriptProperties();
  var staff = staffAll.filter(function (s) { return s.calendarId && (s.aggregate || s.assign); });
  var seen = {};

  for (var i = 0; i < staff.length; i++) {
    var s = staff[i];
    if (Date.now() - startedAt > budgetMs) {
      ctx.stat.complete = false;
      break;
    }
    var wmKey = AF_WM_PREFIX_ + hashText_(s.calendarId, 16);
    var listOpts = {};
    if (!full) {
      var wm = new Date(getProp_(wmKey, ''));
      if (!isNaN(wm.getTime())) listOpts.updatedMin = new Date(wm.getTime() - 5 * 60 * 1000);
    }
    var listedAt = new Date();
    var events;
    try {
      events = listCalendarEvents_(s.calendarId, now, to, listOpts);
    } catch (err) {
      ctx.stat.errors.push(s.name + '：' + err.message);
      continue; // 読めなかったカレンダーは前回の時刻を進めない
    }
    var calComplete = true;
    for (var j = 0; j < events.length; j++) {
      if (Date.now() - startedAt > budgetMs) {
        calComplete = false;
        break;
      }
      var raw = events[j];
      if (!staffShouldAutoFillEvent_(job.book, job.env, s.staffId, raw, job.lookup)) continue;
      if (seen[raw.id]) continue;
      seen[raw.id] = true;
      var r;
      try {
        r = autoFillOne_(s, raw, ctx);
      } catch (err) {
        ctx.stat.errors.push(s.name + ' ' + eventLabel_(raw) + '：' + (err && err.message ? err.message : err));
        r = 'error';
      }
      /* Gemini の上限で後回し・kintone の取得失敗などのエラーは、前回の時刻を進めず次の実行でもう一度読む */
      if (r === 'deferred' || r === 'error') calComplete = false;
    }
    if (!calComplete) ctx.stat.complete = false;
    if (calComplete && !ctx.dryRun) props.setProperty(wmKey, listedAt.toISOString());
  }

  if (full && !ctx.dryRun) {
    if (ctx.stat.complete) props.deleteProperty(AF_SWEEP_PENDING_);
    else props.setProperty(AF_SWEEP_PENDING_, '1'); // 続きは次の15分ごとの実行で全件見直し
  }

  var st = ctx.stat;
  var notable = st.updated + st.fallback + st.unresolved + st.lapsed + st.conflicts + st.errors.length > 0 || !st.complete;
  if (!opts.quietLog || notable) {
    var summary = {};
    Object.keys(st).forEach(function (k) { if (k !== 'preview') summary[k] = st[k]; });
    logInfo_('自動記載' + (st.dryRun ? '（試運転）' : ''), st.errors.length ? 'PARTIAL' : 'OK', JSON.stringify(summary));
    if (st.dryRun && st.preview.length) logInfo_('自動記載（試運転）の内容', 'INFO', JSON.stringify(st.preview.slice(0, 30)));
  }
  return st;
}

/** 予定1件。戻り値：skip／unchanged／updated／conflict／deferred */
function autoFillOne_(staff, raw, ctx) {
  var stat = ctx.stat;
  var e = normalizeEvent_(raw, ctx.tagIndex);
  if (!e || !e.hasClient || e.end <= ctx.now) return 'skip';
  if (!staffClientHintMatches_(e)) return 'skip';
  var name = extractClientName_(e.content);
  if (!name) return 'skip';
  stat.events++;

  var ext = e.ext || {};
  var inHash = autoFillInputHash_(e);
  var retry = ext.yoState === 'fallback' && ext.yoRetry === '1' && Number(ext.yoTry || 0) < AF_MAX_TRY_;
  if (!ctx.full && ext.yoIn === inHash && !retry) {
    stat.unchanged++;
    return 'unchanged';
  }

  var res = resolveClient_(ctx.repo, {
    id: extractClientIdHint_(e.summary, e.input) || String(ext.yoCid || ''),
    name: name,
    kana: extractKanaHint_(e.input),
    area: extractTitleWard_(e.content)
  }, ctx.cache);

  if (ext.yoSource === 'staff-schedule-form' &&
      (res.status !== 'ok' || String(res.client.id) !== ext.yoCid)) return 'skip';
  var newExt = { yoVer: AF_FORMAT_VERSION_, yoIn: inHash };
  var auto;
  var written = []; // 実際に載せた項目（試運転の表示用）
  if (res.status !== 'ok') {
    auto = renderUnresolvedArea_(res);
    newExt.yoState = 'unresolved';
    stat.unresolved++;
  } else if (isLapsedClient_(res.client)) {
    /* kintone で「解約」の方：利用者情報は載せず、Gemini も呼ばない。状態を戻せば毎朝の全件見直しで載る */
    auto = renderLapsedArea_(res.client);
    newExt.yoState = 'lapsed';
    newExt.yoCid = String(res.client.id || '');
    stat.lapsed++;
  } else {
    var c = res.client;
    var judged = judgeForEvent_(e, c, ext, ctx, function () {
      var latest = Calendar.Events.get(staff.calendarId, raw.id);
      var job = staffJobContext_(false);
      if (!latest || latest.id !== raw.id || latest.etag !== raw.etag ||
          !staffShouldAutoFillEvent_(job.book, job.env, staff.staffId, latest, job.lookup)) {
        throw new Error('予定を照合できません');
      }
    });
    if (judged === 'skip') return 'skip';
    if (judged === 'deferred') {
      stat.deferred++;
      return 'deferred';
    }
    var include = applyFieldRules_(judged.include, e, c);
    written = AF_FIELDS_.filter(function (k) { return include[k]; });
    auto = renderClientArea_(c, include, judged);
    newExt.yoState = judged.state;
    newExt.yoCid = String(c.id || '');
    newExt.yoGem = judged.gemHash || '';
    newExt.yoPick = AF_FIELDS_.filter(function (k) { return judged.include[k]; }).join(',');
    newExt.yoNote = judged.state === 'ok' ? JSON.stringify(judged.cautions).slice(0, 1000) : '';
    newExt.yoWhy = judged.reason || '';
    newExt.yoTry = String(judged.tries || 0);
    newExt.yoRetry = judged.retry ? '1' : '';
    if (judged.source === 'reuse') stat.reused++;
    if (judged.state === 'fallback') stat.fallback++;
  }
  AF_EXT_KEYS_.forEach(function (k) { if (newExt[k] == null) newExt[k] = ''; });

  var stamp = '（自動記載 ' + fmt_(ctx.now, 'yyyy-MM-dd HH:mm') + '）';
  var newDesc = composeDescription_({ input: e.input, auto: auto + '\n' + stamp, record: e.recordRaw, recordFirst: e.recordFirst, leadingUnpaid: e.leadingUnpaid });
  var current = htmlToText_(raw.description);
  var descChanged = normalizeForCompare_(newDesc) !== normalizeForCompare_(current);
  var extChanged = AF_EXT_KEYS_.some(function (k) { return String(ext[k] == null ? '' : ext[k]) !== newExt[k]; });
  if (!descChanged && !extChanged) {
    stat.unchanged++;
    return 'unchanged';
  }

  var priv = {};
  AF_EXT_KEYS_.forEach(function (k) { priv[k] = newExt[k]; });
  priv.yoAt = toRfc3339_(new Date());
  var resource = { extendedProperties: { private: priv } };
  if (descChanged) resource.description = newDesc;

  if (ctx.dryRun) {
    stat.preview.push({
      when: eventLabel_(raw), staff: staff.name, tag: e.tag, state: newExt.yoState,
      fields: written.map(function (k) { return AF_LABELS_[k]; }),
      cautions: newExt.yoState === 'ok' ? 'あり' : 'なし', write: descChanged
    });
    stat.updated++;
    return 'updated';
  }
  try {
    Calendar.Events.patch(resource, staff.calendarId, raw.id, {}, e.etag ? { 'If-Match': e.etag } : {});
  } catch (err) {
    if (/412|precondition|conditionNotMet/i.test(String(err && err.message))) {
      stat.conflicts++; // 職員が同時に編集した。更新されたので次の実行でもう一度見る
      return 'conflict';
    }
    throw err;
  }
  stat.updated++;
  return 'updated';
}

/* ======================================================================
 * 判定（Gemini／前回の判定の再利用／フォールバック）
 * ==================================================================== */

/**
 * @return {'deferred'|{include, cautions, state, source, reason, gemHash, tries, retry}}
 *   deferred：この実行の Gemini 上限に達したので次回へ
 */
function judgeForEvent_(e, c, ext, ctx, beforeAttempt) {
  var available = {};
  AF_FIELDS_.forEach(function (k) { available[k] = !!String(c[k] || '').trim(); });
  var placeType = !e.location ? '未入力' : (c.address && sameAddress_(e.location, c.address) ? '自宅' : '自宅以外');
  var prompt = buildAutoFillPrompt_(e, c, available, placeType, ctx);
  var gemHash = hashText_([AF_PROMPT_VERSION_, ctx.gemini.model, prompt.text].join('␞'), 24);
  var sameSend = ext.yoGem === gemHash;
  var tries = sameSend ? Number(ext.yoTry || 0) : 0;

  /* 送る内容が前回と同じで、前回 Gemini の判定が取れていれば、それを使う（Gemini を呼ばない） */
  if (sameSend && ext.yoState === 'ok') {
    var pick = String(ext.yoPick || '').split(',');
    var include = {};
    AF_FIELDS_.forEach(function (k) { include[k] = pick.indexOf(k) >= 0 && available[k]; });
    var cautions = [];
    try {
      cautions = cleanCautions_(JSON.parse(ext.yoNote || '[]'));
    } catch (err) {
      cautions = [];
    }
    return { include: include, cautions: cautions, state: 'ok', source: 'reuse', reason: '', gemHash: gemHash, tries: 0, retry: false };
  }
  if (!ctx.gemini.enabled) return fallbackJudge_(e, available, ctx, 'off', gemHash, 0, false);
  if (!prompt.ok) {
    console.warn('autofill: 仮名化の確認で送信を止めました（' + prompt.reason + '）');
    return fallbackJudge_(e, available, ctx, 'mask', gemHash, 0, false);
  }
  /* 前回フォールバックで、送る内容も同じとき：通信エラーは3回まで再試行（毎朝の全件見直しではもう1回）。
   * Gemini 停止中だった予定は、使えるようになったら判定する。判定不能・形の誤りは同じ内容では送り直さない */
  if (sameSend && ext.yoState === 'fallback') {
    var why = ext.yoWhy || 'error';
    var again = why === 'off' || (why === 'error' && (tries < AF_MAX_TRY_ || ctx.full));
    if (!again) return fallbackJudge_(e, available, ctx, why, gemHash, tries, false);
  }
  if (ctx.gemini.calls >= ctx.gemini.max) return 'deferred';

  var checking = false;
  var counted = false;
  var out;
  try {
    try {
      out = callGemini_(ctx.gemini.apiKey, ctx.gemini.model, AUTOFILL_SYSTEM_PROMPT_, prompt.text, AUTOFILL_SCHEMA_, function () {
        checking = true;
        beforeAttempt();
        checking = false;
        if (!counted) {
          ctx.gemini.calls++;
          ctx.stat.gemini++;
          counted = true;
        }
      });
    } catch (err) {
      if (checking) return 'skip';
      throw err;
    }
  } catch (err) {
    console.warn('autofill gemini: ' + (err && err.message));
    return fallbackJudge_(e, available, ctx, 'error', gemHash, tries + 1, tries + 1 < AF_MAX_TRY_);
  }
  var v = validateAutoFillJudge_(out, available);
  if (!v.ok) return fallbackJudge_(e, available, ctx, v.reason, gemHash, tries + 1, false);
  return { include: v.include, cautions: v.cautions, state: 'ok', source: 'gemini', reason: '', gemHash: gemHash, tries: 0, retry: false };
}

/** Gemini を使えないときの固定表。値が登録されている項目だけ */
function fallbackJudge_(e, available, ctx, reason, gemHash, tries, retry) {
  var table = ctx.fallbackTable || AUTOFILL_FALLBACK_DEFAULTS_;
  var list = table[e.tag] || table['*'] || AUTOFILL_FALLBACK_DEFAULTS_['*'];
  if (Object.prototype.toString.call(list) !== '[object Array]') list = AUTOFILL_FALLBACK_DEFAULTS_['*'];
  var keys = list.map(function (x) { return AF_LABEL_TO_KEY_[x] || x; });
  var include = {};
  AF_FIELDS_.forEach(function (k) { include[k] = keys.indexOf(k) >= 0 && available[k]; });
  return { include: include, cautions: [], state: 'fallback', source: 'fallback', reason: reason, gemHash: gemHash, tries: tries, retry: !!retry };
}

/** Gemini の応答を検査。形が違う → invalid、confidence が high でない → low */
function validateAutoFillJudge_(out, available) {
  if (!out || typeof out !== 'object' || !out.include || typeof out.include !== 'object' ||
    Object.prototype.toString.call(out.cautions) !== '[object Array]') {
    return { ok: false, reason: 'invalid' };
  }
  if (out.confidence !== 'high') return { ok: false, reason: 'low' };
  var include = {};
  for (var i = 0; i < AF_FIELDS_.length; i++) {
    var k = AF_FIELDS_[i];
    if (typeof out.include[k] !== 'boolean') return { ok: false, reason: 'invalid' };
    include[k] = out.include[k] === true && available[k];
  }
  return { ok: true, include: include, cautions: cleanCautions_(out.cautions) };
}

/** 注意点の検査：最大3行・1行60字。伏せ字・電話番号・郵便番号・番地らしいものを含む行は捨てる */
function cleanCautions_(arr) {
  var out = [];
  (Object.prototype.toString.call(arr) === '[object Array]' ? arr : []).forEach(function (x) {
    var s = String(x == null ? '' : x).replace(/[\r\n]+/g, ' ').replace(/^[\s・\-*●○◆•]+/, '').trim();
    if (!s) return;
    var n = s.normalize('NFKC');
    if (/\[[^\]]{1,12}\]/.test(n)) return;
    if (/0\d{1,4}[-\s(]?\d{1,4}[-\s)]?\d{3,4}/.test(n) || /\d{3}-\d{4}/.test(n)) return;
    if (/\d{1,4}丁目|\d{1,4}番地|\d{1,4}-\d{1,4}/.test(n)) return;
    s = s.replace(/^【/, '［').replace(/^=+/, function (m) { return m.replace(/=/g, '＝'); });
    if (s.length > AF_CAUTION_MAX_CHARS_) s = s.slice(0, AF_CAUTION_MAX_CHARS_) + '…';
    out.push(s);
  });
  return out.slice(0, AF_CAUTION_MAX_LINES_);
}

/** GAS の固定ルール：場所欄が空なら住所を載せる（行き先が分からないと動けないため）。登録のない項目は載せない */
function applyFieldRules_(include, e, c) {
  var out = {};
  AF_FIELDS_.forEach(function (k) { out[k] = !!include[k] && !!String(c[k] || '').trim(); });
  if (!e.location && String(c.address || '').trim()) out.address = true;
  return out;
}

/* ======================================================================
 * 自動記載エリアの文
 * ==================================================================== */

/** 値は kintone からそのまま（前後の空白と改行だけ整える） */
function renderClientArea_(c, include, judged) {
  var lines = ['【利用者情報】', '利用者ID：' + c.id];
  var any = false;
  AF_FIELDS_.forEach(function (k) {
    if (!include[k]) return;
    lines.push(AF_LABELS_[k] + '：' + oneLine_(c[k]));
    any = true;
  });
  if (!any) lines.push('（今回の支援で載せる基本項目はありません）');
  if (judged.state === 'ok') {
    lines.push('【今回の注意点】（AI要約。原文は kintone の備考）');
    if (judged.cautions.length) judged.cautions.forEach(function (x) { lines.push('・' + x); });
    else lines.push('・特になし（備考・申し送りから今回の注意点は見つかりませんでした）');
  } else {
    lines.push('【今回の注意点】');
    lines.push(judged.reason === 'off'
      ? '（自動要約は使っていません。kintone の備考を確認してください）'
      : '（自動要約できませんでした。kintone の備考を確認してください）');
  }
  return lines.join('\n');
}

function renderLapsedArea_(c) {
  return [
    '【利用者情報】',
    '利用者ID：' + c.id,
    '⚠ この利用者は kintone の状態が「解約」のため、利用者情報を載せていません。',
    '支援を続ける場合は kintone で状態を「契約」か「未契約」に直してください（毎朝の見直しで反映されます）。'
  ].join('\n');
}

function renderUnresolvedArea_(res) {
  return [
    '【利用者情報】',
    '利用者を特定できませんでした（' + oneLine_(res.reason || '不明') + '）。',
    '入力エリアに「利用者ID：番号」と書くと、次の自動処理で反映されます。'
  ].join('\n');
}

/* ======================================================================
 * Gemini に送る内容（仮名化）
 * ==================================================================== */

/** 入力エリアから送らない行（利用者ID・ふりがな・依頼元・受付番号・テスト表示。旧形式の依頼者・氏名・連絡先などの行も） */
var AF_INPUT_SKIP_RE_ = /^\s*(利用者ID|ふりがな|フリガナ|氏名|依頼元|依頼者|受付|連絡先|電話|生年月日|住所|※テスト送信)/;

/** @return {{text: string, ok: boolean, reason: string}} ok=false なら送らない（仮名化の最終確認で止めた） */
function buildAutoFillPrompt_(e, c, available, placeType, ctx) {
  var masker = makeEventMasker_(c, ctx.staffNames, ctx.now);
  var inputText = String(e.input || '').split('\n').filter(function (l) { return !AF_INPUT_SKIP_RE_.test(l); }).join('\n');
  var payload = {
    '業務タグ': e.tag,
    '用件・申し送り': truncate_(masker.mask(inputText).trim(), AF_TEXT_MAX_),
    'kintoneの備考': truncate_(masker.mask(c.notes || '').trim(), AF_TEXT_MAX_),
    '登録のある項目': {
      '住所': available.address, '区': available.area, '入院・入所先': available.facility,
      '連絡先': available.phone, '生年月日': available.birthDate
    },
    '最初に向かう場所': placeType
  };
  var text = JSON.stringify(payload, null, 1);
  var leak = masker.leaks(text);
  return { text: text, ok: !leak, reason: leak };
}

function nfkc_(s) {
  return String(s == null ? '' : s).normalize('NFKC');
}

function kataToHira_(s) {
  return String(s || '').replace(/[ァ-ヶ]/g, function (ch) { return String.fromCharCode(ch.charCodeAt(0) - 0x60); });
}

/* 敬称の前を人名とみなして伏せるときに、そのまま残す語 */
var AF_KEEP_BEFORE_HONORIFIC_RE_ = new RegExp('^(本人|ご本人|家族|ご家族|職員|主治医|医師|看護師|ヘルパー|ケアマネ|ケアマネジャー|担当|担当者|' +
  '利用者|患者|皆|お客|奥|旦那|長女|長男|次女|次男|三女|三男|娘|息子|母|父|妻|夫|兄|姉|弟|妹|祖母|祖父|孫|姪|甥|' +
  '叔母|叔父|伯母|伯父|隣|近所|大家|民生委員|相談員|受付|事務|運転手|客|包括|病院|施設|業者|薬局|銀行|役所)$');

/**
 * 予定1件分の仮名化（月次評価の makePseudonymizer_ と同じ方針を、予定1件に合わせて強めたもの）。
 *   利用者の氏名・名・ふりがな → 本人（姓だけは家族と区別できないので [人名]）、職員名 → 職員、
 *   kintone の住所・連絡先・生年月日・入院入所先の値 → 伏せ字、
 *   電話番号・郵便番号・メール・番地・生年月日らしい日付・「〇〇さん／様」→ 伏せ字。
 *   leaks() は仮名化した後に氏名・電話番号などが残っていないかの最終確認（残っていたら理由を返す）。
 */
function makeEventMasker_(client, staffNames, now) {
  var pairs = [];
  var add = function (s, rep, min) {
    s = nfkc_(s).trim();
    if (s.length >= (min || 2)) pairs.push([s, rep]);
  };
  var addNameParts = function (full, minPart) {
    add(full, '本人');
    add(nameKey_(full), '本人');
    var parts = full.split(' ').filter(function (p) { return p; });
    if (parts.length >= 2) {
      add(parts[0], '[人名]', minPart);
      add(parts.slice(1).join(''), '本人', minPart);
    }
  };
  var name = nfkc_(client.name).replace(/\s+/g, ' ').trim();
  addNameParts(name, 2);
  var kana = nfkc_(client.kana).replace(/\s+/g, ' ').trim();
  addNameParts(kana, 3);
  addNameParts(kataToHira_(kana), 3);
  (staffNames || []).forEach(function (n) {
    add(n, '職員');
    add(nameKey_(nfkc_(n)), '職員');
  });
  add(client.address, '[住所]', 4);
  add(client.phone, '[電話番号]', 4);
  add(client.birthDate, '[生年月日]', 4);
  add(client.facility, '[入院・入所先]', 3);
  add(String(client.facility || '').replace(/[（(][^）)]*[）)]/g, ''), '[入院・入所先]', 3);
  pairs.sort(function (a, b) { return b[0].length - a[0].length; });
  var thisYear = (now || new Date()).getFullYear();

  return {
    mask: function (text) {
      var s = nfkc_(text);
      pairs.forEach(function (p) { s = s.split(p[0]).join(p[1]); });
      s = maskContactPatterns_(s);
      s = maskBirthDates_(s, thisYear);
      s = maskAddressNumbers_(s);
      s = maskHonorificNames_(s);
      return s;
    },
    leaks: function (text) {
      var compact = nfkc_(text).replace(/\s+/g, '');
      var names = [nameKey_(name), nameKey_(kana), nameKey_(kataToHira_(kana))].filter(function (x) { return x.length >= 2; });
      for (var i = 0; i < names.length; i++) {
        if (compact.indexOf(names[i]) >= 0) return '氏名・ふりがなが残っている';
      }
      if (/0\d{1,4}[-(]?\d{1,4}[-)]?\d{3,4}/.test(compact)) return '電話番号の形が残っている';
      if (/\d{3}-\d{4}/.test(compact)) return '郵便番号の形が残っている';
      var addr = nameKey_(nfkc_(client.address));
      if (addr.length >= 6 && compact.indexOf(addr) >= 0) return '住所が残っている';
      return '';
    }
  };
}

/** 番地・号室（数字の部分）を伏せる。年月日（2026-12-10 など）は残す */
function maskAddressNumbers_(s) {
  return String(s)
    .replace(/\d{1,4}丁目(?:\d{1,4}(?:番地?|-))?(?:\d{1,4}号?)?/g, '[番地]')
    .replace(/\d{1,4}番地(?:の?\d{1,4})?|\d{1,4}番\d{1,4}号/g, '[番地]')
    .replace(/\d{1,4}号室/g, '[号室]')
    .replace(/(^|[^\d-])(?!(?:19|20)\d{2}-\d{1,2}-\d{1,2})(\d{1,4}-\d{1,4}(?:-\d{1,4})?)(?![\d-])/g, '$1[番地]');
}

/** 生年月日らしい日付を伏せる（明治・大正・昭和・平成、10年以上前の年月日、「生年月日」「誕生日」の後）。予約日など近い日付は残す */
function maskBirthDates_(s, thisYear) {
  return String(s)
    .replace(/(生年月日|誕生日)\s*[:：は]?\s*[^\s、。,]{1,20}/g, '$1：[生年月日]')
    .replace(/(明治|大正|昭和|平成|令和|(?:^|[^A-Za-z])[MTSHR])\s*(\d{1,2}|元)\s*[年.\/]\s*\d{1,2}\s*[月.\/]\s*\d{1,2}\s*日?/g, function (m, era) {
      return /令和|R/.test(era) ? m : (/^[^A-Za-z明大昭平令]/.test(era) ? era.charAt(0) : '') + '[生年月日]';
    })
    .replace(/((?:19|20)\d{2})\s*[年\/\-.]\s*\d{1,2}\s*[月\/\-.]\s*\d{1,2}\s*日?/g, function (m, y) {
      return Number(y) <= thisYear - 10 ? '[生年月日]' : m;
    });
}

/** 「〇〇さん／様／氏／先生」の〇〇を伏せる（本人・家族・続柄・職種などはそのまま） */
function maskHonorificNames_(s) {
  return String(s).replace(/([一-龥々ァ-ヴー]{1,8})(さん|様|さま|氏|くん|ちゃん|先生)/g, function (m, who, hon) {
    if (AF_KEEP_BEFORE_HONORIFIC_RE_.test(who) || /^\[/.test(who)) return m;
    return '[人名]' + hon;
  });
}

/* ======================================================================
 * ハッシュ・比較など
 * ==================================================================== */

function hashText_(s, len) {
  var b = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(s), Utilities.Charset.UTF_8);
  return Utilities.base64EncodeWebSafe(b).replace(/=+$/, '').slice(0, len || 24);
}

/** 改行・空白・全角半角の違いをならす（HTML の説明欄でも同じ値になるように） */
function normalizeForHash_(s) {
  return nfkc_(s).split('\n').map(function (l) { return l.replace(/\s+/g, ' ').trim(); }).filter(function (l) { return l; }).join('\n');
}

/**
 * 入力のハッシュ：タイトル＋場所＋入力エリア。
 * タイトル先頭の「【仮】」は除いて計算する（管理者が【仮】を消して確定しても、Gemini を呼び直さない）
 */
function autoFillInputHash_(e) {
  return hashText_([AF_FORMAT_VERSION_, normalizeForHash_(stripProvisional_(e.summary)), normalizeForHash_(e.location),
    normalizeForHash_(e.input)].join('␞'), 24);
}

/** 書き込みが必要かの比較用（処理日時の行を除く） */
function normalizeForCompare_(s) {
  return normalizeForHash_(s).split('\n').filter(function (l) { return !AF_STAMP_RE_.test(l); }).join('\n');
}

/** 場所欄が kintone の住所と同じか（県・市の有無と空白は無視） */
function sameAddress_(a, b) {
  var n = function (s) { return nfkc_(s).replace(/\s+/g, '').replace(/^福岡県/, '').replace(/^北九州市/, ''); };
  var x = n(a);
  var y = n(b);
  if (!x || !y) return false;
  if (x === y) return true;
  return Math.min(x.length, y.length) >= 6 && (x.indexOf(y) >= 0 || y.indexOf(x) >= 0);
}

/** ログ用の予定の表示（日時だけ。氏名は出さない） */
function eventLabel_(raw) {
  var s = raw && raw.start && (raw.start.dateTime || raw.start.date);
  return s ? fmt_(new Date(s), 'MM/dd HH:mm') : '';
}

function describeAutoFillResult_(r) {
  if (!r) return '自動記載は実行しませんでした（AUTOFILL_ENABLED=false または時間帯の外）。';
  var msg = '自動記載（' + (r.mode === 'full' ? '全件見直し' : '更新分') + '）\n' +
    '対象 ' + r.events + ' 件／書き込み ' + r.updated + ' 件／変更なし ' + r.unchanged + ' 件\n' +
    'Gemini ' + r.gemini + ' 回（前回の判定を使った ' + r.reused + ' 件）／固定表で記載 ' + r.fallback + ' 件／' +
    '利用者を特定できず ' + r.unresolved + ' 件／解約の利用者 ' + (r.lapsed || 0) + ' 件／同時編集のため見送り ' + r.conflicts + ' 件';
  if (!r.complete) msg += '\n\n時間内に終わらなかった分は、次の自動実行で続きを処理します。';
  if (r.errors.length) msg += '\n\nエラー：\n' + r.errors.slice(0, 10).join('\n');
  return msg;
}
