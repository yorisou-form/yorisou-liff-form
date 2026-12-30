const staffColumns_ = {
  職員認証管理: 'env staffId staffName calendarId keyHash enabled expiresAt canRegister weekdays workStart workEnd',
  登録管理: 'env submissionId staffId receiptNo fingerprint status eventId createdAt updatedAt error warning clientId',
  分析除外設定: 'env staffId analyticsExcluded'
};

function staffTable_(book, name, env) {
  const sheet = book.getSheetByName(name);
  const [header,...values] = sheet.getDataRange().getDisplayValues();
  StaffSchedule.requireValue(header.join(' ') === staffColumns_[name], 'CONFIG');
  const rows = [];
  values.forEach((cells,i) => {
    if (cells.every(v => !v)) return;
    StaffSchedule.requireValue(cells[0] === env, 'ENV');
    const row = {line:i+2};
    header.forEach((key,j) => row[key] = cells[j]);
    rows.push(row);
  });
  return {rows, save(row) {
    const cells = header.map(k => String(row[k] || ''));
    StaffSchedule.requireValue(!cells.some(v => v.startsWith('=')), 'CONFIG');
    sheet.getRange(row.line || sheet.getLastRow()+1,1,1,header.length)
      .setNumberFormat('@').setValues([cells]);
    SpreadsheetApp.flush();
  }};
}

function staffDigest_(value) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, value, Utilities.Charset.UTF_8)
    .map(b => (b & 255).toString(16).padStart(2,'0')).join('');
}

function staffTestAllowList_(props, name) {
  const check = StaffSchedule.requireValue;
  let ids;
  try { ids = JSON.parse(props.getProperty(name) || '[]'); } catch (_) { check(false,'CONFIG'); }
  check(Array.isArray(ids) && ids.length && ids.every(i => typeof i === 'string' && i.trim() === i && i),'CONFIG');
  return ids;
}

function staffListStaff_(book, env, props) {
  const rows = staffTable_(book,'職員認証管理',env).rows;
  const allowCal = env === 'test' ? staffTestAllowList_(props,'STAFF_TEST_ALLOWED_CALENDAR_IDS') : null;
  const allowStaff = env === 'test' ? staffTestAllowList_(props,'STAFF_TEST_ALLOWED_STAFF_IDS') : null;
  const now = Date.now();
  return rows.filter(s => {
    if (s.enabled !== 'TRUE' || s.canRegister !== 'TRUE') return false;
    if (!/(?:Z|[+-]\d\d:\d\d)$/.test(s.expiresAt) || !(Date.parse(s.expiresAt) > now)) return false;
    if (!s.staffId.trim() || !s.staffName.trim() || !s.calendarId.trim()) return false;
    if (rows.filter(r => r.staffId.trim() === s.staffId.trim() ||
      r.calendarId.trim().toLowerCase() === s.calendarId.trim().toLowerCase()).length !== 1) return false;
    if (!/^[0-6](,[0-6])*$/.test(s.weekdays)) return false;
    try {
      if (!(StaffSchedule.minutes(s.workEnd) > StaffSchedule.minutes(s.workStart))) return false;
    } catch (_) { return false; }
    if (env === 'test' && (!allowCal.includes(s.calendarId) || !allowStaff.includes(s.staffId))) return false;
    return true;
  }).map(s => ({staffId:s.staffId.trim(),staffName:s.staffName.trim()}));
}

function staffAuthenticate_(book, p, props) {
  const check = StaffSchedule.requireValue;
  check(typeof p.staffId === 'string' && p.staffId.trim() && p.staffId.trim() === p.staffId && p.staffId.length <= 64,'AUTH');
  const rows = staffTable_(book,'職員認証管理',p.env).rows;
  const matches = rows.filter(r => r.staffId.trim() === p.staffId);
  check(matches.length === 1,'AUTH');
  const s = matches[0];
  check(s.enabled === 'TRUE' && s.canRegister === 'TRUE' && /(?:Z|[+-]\d\d:\d\d)$/.test(s.expiresAt)
    && Date.parse(s.expiresAt) > Date.now(),'AUTH');
  check(s.staffId.trim() && s.staffName.trim() && s.calendarId.trim() &&
    rows.filter(r => r.staffId.trim() === s.staffId.trim() ||
      r.calendarId.trim().toLowerCase() === s.calendarId.trim().toLowerCase()).length === 1,'CONFIG');
  check(/^[0-6](,[0-6])*$/.test(s.weekdays) &&
    StaffSchedule.minutes(s.workEnd) > StaffSchedule.minutes(s.workStart),'CONFIG');
  if (p.env === 'test') {
    for (const [name,id] of [['STAFF_TEST_ALLOWED_CALENDAR_IDS',s.calendarId],
                             ['STAFF_TEST_ALLOWED_STAFF_IDS',s.staffId]]) {
      const ids = staffTestAllowList_(props,name);
      check(ids.includes(id),'ENV');
    }
  }
  return s;
}

// Serialize only the persistent counter update before directory access.
function staffCountRequest_(s, props) {
  const check = StaffSchedule.requireValue;
  const limit = Number(props.getProperty('STAFF_SCHEDULE_PER_MINUTE') || 30);
  const counterName = 'staffRate.'+s.env+'.'+staffDigest_(s.staffId);
  const minute = Math.floor(Date.now()/60000);
  const prev = JSON.parse(props.getProperty(counterName) || '{}');
  const count = prev.minute === minute ? prev.count+1 : 1;
  check(Number.isInteger(limit) && count <= limit,'RATE');
  props.setProperty(counterName,JSON.stringify({minute,count}));
}

function staffExcludedIds_(book, env) {
  const raw = PropertiesService.getScriptProperties().getProperty('STAFF_SCHEDULE_ANALYTICS_EXCLUDED');
  const ids = JSON.parse(raw || '[]');
  StaffSchedule.requireValue(Array.isArray(ids) && ids.every(id => typeof id === 'string'), 'CONFIG');
  const excluded = new Set(ids.filter(Boolean));
  for (const row of staffTable_(book,'分析除外設定',env).rows) {
    if (row.staffId && row.analyticsExcluded !== 'FALSE') excluded.add(row.staffId);
  }
  return excluded;
}

function staffReceiptNumbers_(text) {
  const labeled = [], other = [];
  const pattern = /(^受付[：:][^\S\r\n\u2028\u2029]*|^|[^A-Za-z0-9-])(STF-(\d{4})(\d{2})(\d{2})-(\d{3,}))(?![A-Za-z0-9-])/gm;
  let match;
  while ((match = pattern.exec(text))) {
    const date = match[3]+'-'+match[4]+'-'+match[5];
    const seq = Number(match[6]);
    if (!Number.isSafeInteger(seq) || seq < 1 || !Number.isFinite(Date.parse(date)) ||
        !new Date(date).toISOString().startsWith(date)) continue;
    (match[1].startsWith('受付') ? labeled : other).push(match[2]);
  }
  return {labeled, other};
}

// yoCid と通常の yoReq は支援依頼でも使う。職員用の識別子だけが残った予定は拒否。
function staffHasFormMarker_(event) {
  const meta = event.extendedProperties?.private || {};
  return meta.source === 'staff-schedule-form' || meta.yoSource === 'staff-schedule-form' ||
    'yoStaffId' in meta || 'staffId' in meta || 'submissionId' in meta || meta.yoStatus === 'REGISTERED' ||
    /^STF-/.test(meta.yoReq) || /^STF-/.test(meta.receiptNo) ||
    staffReceiptNumbers_(String(event.description || '')).labeled.length > 0;
}

function staffActiveEvent_(env, staffId, event, row) {
  const meta = event.extendedProperties?.private || {};
  if (event.status === 'cancelled' || /^【取消】/.test(event.summary) ||
      meta.yoStatus === 'CANCELLED' || (row && row.status !== 'REGISTERED')) return false;
  if (!row) return !staffHasFormMarker_(event);
  if (typeof staffId !== 'string' || !staffId.trim()) return false;
  if (meta.source !== 'staff-schedule-form' || meta.yoSource !== meta.source ||
      meta.yoStaffId !== staffId || meta.yoStatus !== 'REGISTERED') return false;
  const input = typeof splitDescription_ === 'function' ? splitDescription_(event.description).input
    : String(event.description || '').split(/={2,}\s*自動記載エリア/)[0];
  if (!staffClientHintMatches_({summary:event.summary, input, ext:meta})) return false;
  if (input.split('\n').some(line => /^受付[：:]/.test(line) &&
      line.slice(3).trim() !== row.receiptNo)) return false;
  return !!(row.staffId === staffId && row.submissionId && row.submissionId === meta.submissionId &&
    typeof row.clientId === 'string' && row.clientId.trim() &&
    row.clientId === meta.clientId && meta.clientId === meta.yoCid &&
    row.env === env && meta.env === env && meta.staffId === staffId &&
    row.eventId && row.eventId === event.id && row.receiptNo && row.receiptNo === meta.yoReq);
}

function staffIncludeInAnalytics_(book, env, staffId, event, row, excluded) {
  return staffActiveEvent_(env,staffId,event,row) && !(excluded || staffExcludedIds_(book,env)).has(staffId);
}

// Build once per batch. Empty keys never match, ambiguous matches fail closed.
function staffEventRows_(book, env, rows = staffTable_(book,'登録管理',env).rows) {
  const bySubmission = new Map(), byEvent = new Map(), byReceipt = new Map();
  const ambiguous = {};
  function index(map, key, row) {
    if (key) map.set(key, map.has(key) ? ambiguous : row);
  }
  for (const row of rows) {
    index(bySubmission,row.submissionId,row);
    index(byEvent,row.eventId,row);
    index(byReceipt,row.receiptNo,row);
  }
  return event => {
    const meta = event.extendedProperties?.private || {};
    const matches = [bySubmission.get(meta.submissionId),byEvent.get(event.id),byReceipt.get(meta.yoReq)]
      .filter(Boolean);
    return matches.every(row => row === matches[0]) ? matches[0] : ambiguous;
  };
}

function staffFilterAnalyticsEvents_(book, env, staffId, events,
    lookup = staffEventRows_(book,env), excluded = staffExcludedIds_(book,env)) {
  return events.filter(e => staffIncludeInAnalytics_(book,env,staffId,e,lookup(e),excluded));
}

function staffShouldAutoFillEvent_(book, env, staffId, event, lookup = staffEventRows_(book,env)) {
  return staffActiveEvent_(env,staffId,event,lookup(event));
}

function staffShouldWritebackEvent_(book, env, staffId, event, lookup) {
  return staffShouldAutoFillEvent_(book,env,staffId,event,lookup);
}

// タイトル優先で片方の改ざんを見落とさないよう、入力欄の重複も含めて個別に照合する。
function staffClientHintMatches_(e) {
  if (e.ext.yoSource !== 'staff-schedule-form') return true;
  const title = /[#＃]\s*([0-9A-Za-z_-]+)\s*$/.exec(e.summary || '');
  if (title && title[1] !== e.ext.yoCid) return false;
  return String(e.input || '').split('\n').every(line => {
    const hint = /^\s*利用者ID[：:]\s*(.*?)\s*$/.exec(line);
    return !hint || hint[1] === e.ext.yoCid;
  });
}
