function staffRelayIsStaffPost_(e) {
  const raw = e && e.postData && e.postData.contents;
  if (typeof raw !== 'string') return false;
  let body;
  try { body = JSON.parse(raw); } catch (_) { return false; }
  return !!body && typeof body === 'object' && !Array.isArray(body) &&
    typeof body.action === 'string' && body.action.startsWith('staff');
}

function staffRelayRequest_(body) {
  const c = staffRelayConfig_();
  if (!c.enabled) return {error:'STOPPED'};
  if (!['test','prod'].includes(c.env) || body.env !== c.env) return {error:'ENV'};
  const match = typeof c.url === 'string' && /^https:\/\/([a-z0-9.-]+)(?:\/[^?#\\\s]*)?$/i.exec(c.url);
  if (!c.credential || !match || !c.hosts.includes(match[1].toLowerCase())) { staffRelayNotify_('CONFIG'); return {error:'CONFIG'}; }
  if (!['staffListStaff','staffWhoami','staffSearchClients','staffCheckSchedule','staffRegisterSchedule',
        'staffGetClientDetail','staffListMySubmissions','staffSubmissionStatus','staffCancelSchedule'].includes(body.action)) return {error:'INVALID'};
  const options = {followRedirects:false,muteHttpExceptions:true};
  let response = UrlFetchApp.fetch(c.url, {
    ...options,
    method:'post', contentType:'application/json',
    payload:JSON.stringify({credential:c.credential, env:c.env, request:body})
  });
  const redirects = PropertiesService.getScriptProperties().getProperty('STAFF_ALLOWED_REDIRECT_HOSTS');
  const hosts = c.hosts.concat((redirects || '').split(',').map(h => h.trim().toLowerCase()));
  for (let i = 0; i < 3 && [301,302,303].includes(response.getResponseCode()); i++) {
    const headers = response.getHeaders();
    const url = headers.Location || headers.location;
    const target = typeof url === 'string' && /^https:\/\/([a-z0-9.-]+)(?:[/?][^\\\s#]*)?$/i.exec(url);
    if (!target || !hosts.includes(target[1].toLowerCase())) throw new Error('UPSTREAM');
    response = UrlFetchApp.fetch(url,{...options,method:'get'});
  }
  if (response.getResponseCode() !== 200) throw new Error('UPSTREAM');
  return JSON.parse(response.getContentText());
}

function staffRelayPost_(e) {
  let result;
  try {
    const data = e.postData.contents;
    result = data.length <= 16000 ? staffRelayRequest_(JSON.parse(data)) : {error:'INVALID'};
  } catch (_) {
    result = {error:'UNKNOWN'};
    staffRelayNotify_('UPSTREAM');
  }
  return ContentService.createTextOutput(JSON.stringify(result)).setMimeType(ContentService.MimeType.JSON);
}

function staffRelayNotify_(code) {
  try {
    const props = PropertiesService.getScriptProperties();
    const id = 'staffRelayNotify_.'+code;
    const email = props.getProperty('STAFF_ALERT_EMAIL');
    const hook = typeof staffRelayAlert_ === 'function' ? staffRelayAlert_ : null;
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
      else MailApp.sendEmail(email,'職員予定登録の中継エラー',code);
    } catch (_) {
      // Permit a retry after failed delivery without clearing a newer reservation.
      if (!lock.tryLock(1000)) return;
      try {
        if (props.getProperty(id) === stamp) props.setProperty(id,'0');
      } finally { lock.releaseLock(); }
    }
  } catch (_) { /* Notification failure must not change the response. */ }
}
