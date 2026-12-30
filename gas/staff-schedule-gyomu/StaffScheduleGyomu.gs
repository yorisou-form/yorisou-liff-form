function staffGyomuTryDispatch_(e, body) {
  const request = body && typeof body === 'object' && !Array.isArray(body) && body.request;
  if (!request || typeof request !== 'object' || Array.isArray(request) ||
      typeof request.action !== 'string' || !request.action.startsWith('staff')) return null;
  return staffGyomuPost_(e);
}

function staffGyomuPost_(e) {
  let result;
  try {
    result = staffDispatch_(JSON.parse(e.postData.contents));
    if (result.alertCode) {
      const {alertCode,...response} = result;
      staffAlert_(alertCode);
      result = response;
    }
  } catch (err) {
    const error = err.scheduleCode || 'UNKNOWN';
    if (['UNKNOWN','CONFIG','MISMATCH','ENV'].includes(error)) staffAlert_(err.alertCode || error);
    result = {error};
  }
  return ContentService.createTextOutput(JSON.stringify(result)).setMimeType(ContentService.MimeType.JSON);
}

function staffAlert_(code) {
  try {
    const props = PropertiesService.getScriptProperties();
    const id = 'staffAlert_.'+code;
    const email = props.getProperty('STAFF_ALERT_EMAIL');
    const hook = typeof staffScheduleAdminAlert_ === 'function' ? staffScheduleAdminAlert_ : null;
    if (!hook && !email) return;
    const lock = LockService.getScriptLock();
    if (!lock.tryLock(1000)) return;
    let stamp;
    try {
      const now = Date.now();
      if (now-Number(props.getProperty(id) || 0) < 300000) return;
      stamp = String(now);
      props.setProperty(id,stamp);
    } finally { lock.releaseLock(); }
    try {
      if (hook) hook(code);
      else MailApp.sendEmail(email,'職員予定登録の業務処理エラー',code);
    } catch (_) {
      // Permit a retry after failed delivery without clearing a newer reservation.
      if (!lock.tryLock(1000)) return;
      try {
        if (props.getProperty(id) === stamp) props.setProperty(id,'0');
      } finally { lock.releaseLock(); }
    }
  } catch (_) { /* Notification failure must not change the response. */ }
}

function staffDispatch_(envelope) {
  const props = PropertiesService.getScriptProperties();
  const check = StaffSchedule.requireValue;
  const env = props.getProperty('STAFF_SCHEDULE_ENV');
  const secret = props.getProperty('STAFF_SCHEDULE_RELAY_SECRET');
  const p = envelope.request;
  check(secret && envelope.credential === secret,'AUTH');
  check(props.getProperty('STAFF_SCHEDULE_ENABLED') === 'true','STOPPED');
  check(['prod','test'].includes(env) && envelope.env === env && p.env === env,'ENV');
  const allowed = ['env','action','staffId','query','submissionId','clientId','workType','date',
    'start','end','placeType','place','placeSource','area','details','confirmation'];
  check(Object.keys(p).every(k => allowed.includes(k)),'FORBIDDEN');
  const book = SpreadsheetApp.openById(props.getProperty('STAFF_SCHEDULE_SHEET_ID'));
  const locked = fn => {
    const lock = LockService.getScriptLock();
    check(lock.tryLock(15000),'BUSY');
    try { return fn(); } finally { lock.releaseLock(); }
  };
  const {action,submissionId} = p;
  if (action === 'staffListStaff') {
    check(Object.keys(p).every(k => k === 'env' || k === 'action'),'FORBIDDEN');
    return {staff:staffCachedList_('staff.'+env, () => staffListStaff_(book,env,props))};
  }
  const schedule = ['staffCheckSchedule','staffRegisterSchedule'].includes(action);
  if (schedule || ['staffSubmissionStatus','staffCancelSchedule'].includes(action)) {
    check(typeof submissionId === 'string' &&
      /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(submissionId));
  }
  if (action === 'staffSearchClients')
    check(typeof p.query === 'string' && p.query.trim() && p.query.length <= 60,'CLIENT');
  if (schedule || action === 'staffGetClientDetail')
    check(typeof p.clientId === 'string' && p.clientId.trim() && p.clientId.length <= 128,'CLIENT');
  const staff = staffAuthenticate_(book,p,props);
  function reauthenticate() {
    const current = staffAuthenticate_(book,p,props);
    check(current.staffId === staff.staffId && current.calendarId === staff.calendarId,'AUTH');
    return current;
  }
  locked(() => staffCountRequest_(staff,props));
  if (action === 'staffWhoami') return {staffName:staff.staffName,owner:staffDigest_(env+':'+staff.staffId)};
  if (action === 'staffListMySubmissions') {
    const mine = staffTable_(book,'登録管理',env).rows.filter(r => r.staffId === staff.staffId).reverse();
    return {submissions:mine.filter((r,i) => i < 20 || !['REGISTERED','CANCELLED'].includes(r.status))
      .map(({submissionId,receiptNo,status}) => ({submissionId,receiptNo,status}))};
  }
  if (action === 'staffSearchClients') {
    const q = p.query.trim();
    const clients = staffCachedList_('clients.'+env+'.'+staffDigest_(q), () =>
      staffClients_(env,{name:q},props).slice(0,10).map(({id,name,area}) => ({id,name,area})));
    reauthenticate();
    return {clients};
  }
  let client, normalized, validationError;
  if (schedule || action === 'staffGetClientDetail') {
    try {
      const clients = staffClients_(env,{id:p.clientId},props);
      check(clients.length === 1,'CLIENT');
      client = {...clients[0]};
      if (action === 'staffGetClientDetail') {
        const {id,name,area,address,facility} = client;
        reauthenticate();
        return {client:{id,name,area,address,facility}};
      }
      if (typeof titleWard_ === 'function') client.area = titleWard_(client.area);
      normalized = StaffSchedule.normalize(p,client);
    } catch (err) {
      // A completed registration remains recoverable after a directory change.
      if (action !== 'staffRegisterSchedule') throw err;
      validationError = err;
    }
  } else check(['staffSubmissionStatus','staffCancelSchedule'].includes(action));
  return locked(() => {
    return staffScheduleAction_(book,reauthenticate(),p,client,secret,normalized,validationError);
  });
}

function staffClients_(env, query, props) {
  if (env === 'test') {
    const id = props.getProperty('STAFF_TEST_CLIENT_SHEET_ID');
    StaffSchedule.requireValue(id && id.trim(),'CONFIG');
    const sheet = SpreadsheetApp.openById(id).getSheetByName('テスト利用者');
    StaffSchedule.requireValue(sheet,'CONFIG');
    const [header,...rows] = sheet.getDataRange().getDisplayValues();
    StaffSchedule.requireValue(header.join(' ') === 'env id name area address facility enabled' &&
      rows.every(r => r[0] === 'test'),'CONFIG');
    return rows.map(([,id,name,area,address,facility,enabled]) => ({id,name,area,address,facility,enabled}))
      .filter(c => c.enabled === 'TRUE' && c.id && c.name &&
        (query.id ? c.id === query.id : c.name.includes(query.name)));
  }
  return getRepository_().findClients(query).filter(c => c.id && c.name &&
    (!query.id || c.id === query.id) && !isLapsedClient_(c));
}

function staffBusinessEvent_(event) {
  const meta = event.extendedProperties?.private || {};
  return !!(meta.yoReq || meta.yoSource || meta.yoCid || meta.businessTag || meta.workType || meta.source === 'staff-schedule-form' ||
    Object.keys(StaffSchedule.types).some(type => event.summary?.replace(/^【仮】\s*/,'').startsWith('['+type+']')));
}

function staffOverlap_(calendarId, draft) {
  const timeMin = draft.start.dateTime, timeMax = draft.end.dateTime;
  const instant = t => Date.parse(t.dateTime || t.date+'T00:00:00+09:00');
  const keywords = (PropertiesService.getScriptProperties().getProperty('STAFF_ABSENCE_KEYWORDS') ||
    '不在|ブロック|休み|有給|休暇|公休|年休|休業|欠勤|代休|特休|振休|産休|育休|介護休|慶弔|有休|出張|研修|夏休|冬休')
    .split('|').map(s => s.trim()).filter(Boolean);
  StaffSchedule.requireValue(keywords.length,'CONFIG');
  let pageToken;
  do {
    const page = Calendar.Events.list(calendarId,{timeMin,timeMax,singleEvents:true,
      timeZone:'Asia/Tokyo',pageToken});
    for (const event of page.items || []) {
      if (event.status === 'cancelled' || /^【取消】/.test(event.summary) ||
          event.extendedProperties?.private?.yoStatus === 'CANCELLED') continue;
      if (event.attendees?.some(a => a.self && a.responseStatus === 'declined')) continue;
      const block = event.eventType === 'outOfOffice' || keywords.some(k => event.summary?.includes(k)) ||
        staffBusinessEvent_(event);
      if (!block && event.transparency === 'transparent') continue;
      const start = instant(event.start), end = instant(event.end);
      StaffSchedule.requireValue(start < end,'MISMATCH');
      if (start < Date.parse(timeMax) && end > Date.parse(timeMin)) return true;
    }
    pageToken = page.nextPageToken;
  } while (pageToken);
  return false;
}

function staffWarning_(warning) {
  return {warning, message:warning ? '勤務時間外です。日時を確認してください。' : ''};
}

function staffResult_(row,event) {
  return {status:row.status,receiptNo:row.receiptNo,submissionId:row.submissionId,
    summary:event?.summary,calendarLink:event?.htmlLink,
    ...staffWarning_(row.warning === 'TRUE')};
}

function staffReconcile_(table, row, staff, explicitCancel, inserted) {
  const cal = staff.calendarId;
  let event = inserted;
  if (!event) {
    try {
      event = Calendar.Events.get(cal,row.eventId);
    } catch (_) {
      if (['PROCESSING','FAILED'].includes(row.status)) return {...staffResult_(row),alertCode:'LOOKUP'};
      throw Object.assign(new Error('LOOKUP'),{alertCode:'LOOKUP'});
    }
  }
  const forceCancel = explicitCancel || row.error === 'EXPLICIT_CANCEL_PENDING';
  let cancelled;
  for (let attempt = 0; ; attempt++) {
    const meta = event.extendedProperties?.private;
    StaffSchedule.requireValue(event.id === row.eventId && event.status !== 'cancelled' &&
      meta?.source === 'staff-schedule-form' && meta.env === staff.env &&
      meta.staffId === staff.staffId && meta.submissionId === row.submissionId &&
      meta.yoReq === row.receiptNo,'MISMATCH');
    const marked = /^【取消】/.test(event.summary);
    cancelled = forceCancel || marked || meta.yoStatus === 'CANCELLED';
    if (!cancelled || (marked && meta.yoStatus === 'CANCELLED' && event.transparency === 'transparent')) break;
    try {
      if (!event.etag || attempt >= 3) throw new Error();
      event = Calendar.Events.patch({
        summary:(marked ? '' : '【取消】')+(event.summary || ''), transparency:'transparent',
        extendedProperties:{private:{...meta,yoStatus:'CANCELLED'}}
      },cal,row.eventId,{}, {'If-Match':event.etag});
    } catch (err) {
      if (attempt < 2 && (err.code === 412 || /412|precondition|conditionNotMet|condition was not met|condition.*not.*match/i.test(String(err)))) {
        try { event = Calendar.Events.get(cal,row.eventId); continue; } catch (_) { /* mark below */ }
      }
      const pending = {...row,status:'FAILED',error:forceCancel ? 'EXPLICIT_CANCEL_PENDING' : 'CANCEL_PENDING',updatedAt:new Date().toISOString()};
      table.save(pending);
      return {...staffResult_(pending),alertCode:'CANCEL_PENDING'};
    }
  }
  const status = cancelled ? 'CANCELLED' : 'REGISTERED';
  if (row.status !== status) {
    table.save({...row,status,updatedAt:new Date().toISOString(),error:''});
    row.status = status;
  }
  return staffResult_(row,event);
}

function staffScheduleAction_(book, staff, p, client, secret, normalized, validationError) {
  const check = StaffSchedule.requireValue;
  const {action,env,submissionId} = p;
  const table = staffTable_(book,'登録管理',env);
  const rows = table.rows.filter(r => r.submissionId === submissionId);
  check(rows.length <= 1,'MISMATCH');
  const row = rows[0];
  const cancel = action === 'staffCancelSchedule';
  const lookup = cancel || action === 'staffSubmissionStatus';
  if (row) {
    check(row.staffId === staff.staffId,'FORBIDDEN');
    if (lookup) return staffReconcile_(table,row,staff,cancel);
    check(row.clientId === p.clientId,'CHANGED');
  }
  check(!lookup,'NOT_FOUND');
  // Recover a retry for a lapsed client using only the already recorded event.
  let existing;
  if (validationError) {
    if (!row || validationError.scheduleCode !== 'CLIENT' || client) throw validationError;
    existing = Calendar.Events.get(staff.calendarId,row.eventId);
    client = {id:row.clientId,name:existing.summary,address:existing.location,facility:existing.location};
    if (p.placeSource === 'manual') client.address = client.facility = '';
    normalized = StaffSchedule.normalize(p,client);
  }
  const fingerprint = staffDigest_(StaffSchedule.fingerprintInput(normalized));
  if (row) {
    check(fingerprint === row.fingerprint,'CHANGED');
    return staffReconcile_(table,row,staff,false,existing);
  }
  const pending = table.rows.find(r => r.staffId === staff.staffId && r.fingerprint === fingerprint &&
    !['REGISTERED','CANCELLED'].includes(r.status));
  if (pending) return staffResult_(pending);
  const now = new Date();
  const prefix = 'STF-'+Utilities.formatDate(now,'Asia/Tokyo','yyyyMMdd')+'-';
  const seq = table.rows.reduce((n,r) => r.receiptNo.startsWith(prefix)
    ? Math.max(n,Number(r.receiptNo.slice(prefix.length))) : n,0);
  check(Number.isSafeInteger(seq),'CONFIG');
  const receiptNo = prefix+String(seq+1).padStart(3,'0');
  const draft = StaffSchedule.build(p,client,staff,receiptNo);
  const warning = !staff.weekdays.split(',').includes(String(new Date(p.date).getUTCDay()))
    || p.start < staff.workStart || p.end > staff.workEnd;
  check(!staffOverlap_(staff.calendarId,draft),'OVERLAP');
  const summary = {title:draft.summary,location:draft.location,start:draft.start.dateTime,
    end:draft.end.dateTime,...staffWarning_(warning)};
  const contentId = staffDigest_(JSON.stringify([secret,env,staff.staffId,fingerprint]));
  const confirmation = staffDigest_(JSON.stringify([secret,contentId,submissionId,normalized.placeSource,summary]));
  if (action === 'staffCheckSchedule') return {summary,confirmation,contentId,...staffWarning_(warning)};
  check(p.confirmation === confirmation,'CHANGED');
  // Stable Calendar ID permits recovery even when insert returned no response.
  draft.id = staffDigest_(env+':'+submissionId);
  const next = {env,submissionId,clientId:normalized.clientId,staffId:staff.staffId,receiptNo,fingerprint,status:'PROCESSING',
    eventId:draft.id,createdAt:now.toISOString(),updatedAt:now.toISOString(),
    warning:warning ? 'TRUE':'FALSE',line:book.getSheetByName('登録管理').getLastRow()+1};
  table.save(next);
  let event;
  try {
    event = Calendar.Events.insert(draft,staff.calendarId);
  } catch (_) {
    table.save({...next,status:'FAILED',error:'INSERT_UNKNOWN',updatedAt:new Date().toISOString()});
    throw new Error('INSERT_UNKNOWN');
  }
  return staffReconcile_(table,next,staff,false,event);
}

// 一覧の短期キャッシュ（表示用のみ。登録・詳細取得・本人確認は毎回シート／台帳を読む）。TTL 10分。
function staffCachedList_(key, load) {
  let cache = null;
  try { cache = typeof CacheService !== 'undefined' ? CacheService.getScriptCache() : null; } catch (_) { cache = null; }
  const full = 'staffSchedule.list.v1.'+key;
  if (cache) {
    try {
      const hit = cache.get(full);
      if (hit) { const v = JSON.parse(hit); if (Array.isArray(v)) return v; }
    } catch (_) { /* 読めなければ読み直す */ }
  }
  const value = load();
  if (cache) {
    try {
      const text = JSON.stringify(value);
      if (text.length < 90000) cache.put(full, text, 600);
    } catch (_) { /* 保存できなくても結果は返す */ }
  }
  return value;
}
