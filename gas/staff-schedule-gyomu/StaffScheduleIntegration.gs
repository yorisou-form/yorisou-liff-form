// 管理行と索引は同じ読み取り結果から作る。受付停止中も取消判定は維持する。
function staffJobContext_(analytics) {
  const props = PropertiesService.getScriptProperties();
  const env = props.getProperty('STAFF_SCHEDULE_ENV');
  const id = props.getProperty('STAFF_SCHEDULE_SHEET_ID');
  StaffSchedule.requireValue(id && ['test','prod'].includes(env), 'CONFIG');
  const book = SpreadsheetApp.openById(id);
  const rows = staffTable_(book,'登録管理',env).rows;
  return {book, env, rows, lookup:staffEventRows_(book,env,rows),
    excluded:analytics ? staffExcludedIds_(book,env) : null};
}

// 職員マスタの集計対象フラグは書き戻しにも使うため変更しない。
function staffSummaryFormula_(sheet, excluded) {
  const conditions = [sheet+'E2:E=TRUE', sheet+'A2:A<>""'];
  for (const id of excluded) {
    if (id) conditions.push('EXACT(TRIM('+sheet+'K2:K),"'+id.replace(/"/g,'""')+'")=FALSE');
  }
  return '=IFERROR(FILTER('+sheet+'A2:A,'+conditions.join(',')+'),"")';
}

// 評価入力には氏名しか残らない。同名の除外対象がいれば両方を除外する。
function staffAnalyticsNames_(staff, excluded) {
  const blocked = new Set(staff.filter(s => excluded.has(s.staffId)).map(s => s.name));
  return new Set(staff.filter(s => s.aggregate && !blocked.has(s.name)).map(s => s.name));
}

// 登録管理には予定月がないため全行を対象にする。同時刻の更新・削除も検出する。
function staffAnalyticsVersion_(job, staff) {
  return staffDigest_(JSON.stringify([job.env, job.rows, [...job.excluded].sort(),
    staff.map(s => [s.staffId, s.name, s.calendarId, s.employment, s.monthlyHours])]));
}

function staffAggregationKey_(ym) {
  return 'STAFF_AGGREGATION_' + ym;
}

// シート上の並べ替えは許容し、行の追加・欠落・差し替えは評価前に拒否する。
function staffLogDigest_(rows) {
  return staffDigest_(JSON.stringify(rows.map(r => JSON.stringify([
    r.eventId, r.date, r.start, r.end, r.minutes, r.staff, r.employment,
    r.tag, r.category, r.content, r.location, r.record
  ])).sort()));
}

function staffCheckLog_(job, staff, rows) {
  const owners = new Map(staff.map(s => [s.name, s.staffId]));
  for (const r of rows) {
    const row = job.lookup({id:r.eventId});
    const text = [r.content,r.location,r.record].join('\n');
    const labeled = [], other = [];
    const pattern = /(^受付[：:][ \t]*|^|[^A-Za-z0-9-])(STF-(\d{4})(\d{2})(\d{2})-(\d{3,}))(?![A-Za-z0-9-])/gm;
    let match;
    while ((match = pattern.exec(text))) {
      const date = match[3]+'-'+match[4]+'-'+match[5];
      const seq = Number(match[6]);
      if (!Number.isSafeInteger(seq) || seq < 1 || !Number.isFinite(Date.parse(date)) ||
          !new Date(date).toISOString().startsWith(date)) continue;
      (match[1].startsWith('受付') ? labeled : other).push(match[2]);
    }
    const receipts = labeled.length ? labeled : other;
    if (!row && !receipts.length) continue;
    if (!row || row.status !== 'REGISTERED' || !row.staffId || row.staffId !== owners.get(r.staff) ||
        !row.clientId || !row.submissionId || !row.receiptNo || row.eventId !== r.eventId ||
        receipts.some(id => id !== row.receiptNo)) {
      throw new Error('実績ログと登録管理が一致しません。再集計してください');
    }
  }
}

// 集計に使う予定と照合用のハッシュを同じ取得結果から作る。
function staffMonthlyCalendar_(job, person, range) {
  const raw = listCalendarEvents_(person.calendarId, range.start, range.end, {showDeleted:true});
  const events = staffFilterAnalyticsEvents_(job.book, job.env, person.staffId, raw, job.lookup, job.excluded);
  // 同時刻の予定の取得順やオブジェクトのキー順には依存しない。
  const keys = events.map(e => JSON.stringify([
    e.id, e.etag, e.updated, e.status, e.summary, e.description, e.location,
    e.start?.date, e.start?.dateTime, e.end?.date, e.end?.dateTime,
    e.transparency, e.eventType, isDeclinedBySelf_(e)
  ])).sort();
  return {events, digest:staffDigest_(JSON.stringify([person.staffId, person.calendarId, keys]))};
}

// チーム指標も送信するため、送信のたびに分析対象全員を照合する。
function staffCheckCalendars_(ym, job, staff, expected, targetName) {
  const range = monthRange_(ym);
  const included = staffAnalyticsNames_(staff, job.excluded);
  const people = staff.filter(s => included.has(s.name));
  function readDigest(person) {
    try {
      return staffMonthlyCalendar_(job, person, range).digest;
    } catch (err) {
      throw new Error(ym + ' のカレンダーを確認できません。取得状況を確認して再集計してください');
    }
  }
  const digests = people.map(readDigest);
  if (staffDigest_(JSON.stringify(digests)) !== expected) {
    throw new Error(ym + ' のカレンダーが変わりました。再集計してください');
  }
  // 全員の順次取得中に本人の予定が変わっていないか、最後に再取得する。
  const target = people.findIndex(s => s.name === targetName);
  if (target < 0 || readDigest(people[target]) !== digests[target]) {
    throw new Error(ym + ' の本人カレンダーが一致しません。再集計してください');
  }
}

function staffRequireAggregation_(ym, job, staff, expected) {
  const state = JSON.parse(PropertiesService.getScriptProperties().getProperty(staffAggregationKey_(ym)) || 'null');
  if (!state || !state.completedAt || !state.calendar || job.rows.some(r => Date.parse(r.updatedAt) > state.completedAt) ||
      state.version !== staffAnalyticsVersion_(job, staff) ||
      (expected && (state.version !== expected.version || state.completedAt !== expected.completedAt || state.log !== expected.log ||
        state.calendar !== expected.calendar))) {
    throw new Error(ym + ' の全員分の再集計が必要です');
  }
  return state;
}

// 評価開始時と各 HTTP 送信直前に、同じ集計結果を参照していることを確認する。
function staffEvaluationInputs_(ym, expected, targetName) {
  const inputs = staffEvaluationSheets_(ym, expected);
  if (expected) {
    staffCheckCalendars_(ym, inputs.job, inputs.staff, inputs.state.calendar, targetName);
    staffEvaluationSheets_(ym, expected);
  }
  return {state:inputs.state, names:inputs.names, logRows:inputs.logRows};
}

function staffEvaluationSheets_(ym, expected) {
  const job = staffJobContext_(true);
  const staff = loadStaff_().filter(s => s.aggregate && s.calendarId);
  const state = staffRequireAggregation_(ym, job, staff, expected);
  const names = staffAnalyticsNames_(staff, job.excluded);
  const logRows = readLogForMonth_(ym).filter(r => names.has(r.staff));
  staffCheckLog_(job, staff, logRows);
  if (state.log !== staffLogDigest_(logRows)) throw new Error(ym + ' の実績ログが変わりました。再集計してください');
  return {job, staff, state, names, logRows};
}
