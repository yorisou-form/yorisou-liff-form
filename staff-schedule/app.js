'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const cfg = window.STAFF_SCHEDULE_CONFIG;
  const core = StaffSchedule;
  let storage, recent = [];
  const pending = new Map();
  let key, client, confirmed, busy;
  const messages = {
    CHANGED:'確認後に内容が変わりました。登録内容をもう一度確認してください。',
    MISMATCH:'受付記録と予定が一致しません。再登録せず管理者にご連絡ください。',
    BROWSER:'安全な送信識別子を作成できません。ブラウザを更新してください。',
    AUTH:'個別キー、利用期限、権限をご確認ください。', STOPPED:'現在は利用停止中です。',
    RATE:'回数制限に達しました。1分後にお試しください。', CLIENT:'台帳から利用者を選び直してください。',
    OVERLAP:'予定が重なっています。日時を変更してください。', PLACE:'場所を入力してください。',
    TIME:'同じ日の開始より後の終了時刻を指定してください。', DETAIL:'業務の必須項目を入力してください。',
    INVALID:'入力内容をご確認ください。', NOT_FOUND:'登録記録が見つかりません。通信断後は時間をおいて再確認してください。',
    FORBIDDEN:'本人の予定のみ操作できます。', BUSY:'混み合っています。少し待って再確認してください。',
    ENV:'環境が一致しません。', CONFIG:'設定を管理者にご確認ください。'
  };
  const unknown = '結果を確認できません。再登録せず、送信識別子で結果を確認してください。';
  const notice = text => $('notice').textContent = text;
  const redirectMode = cfg.redirectMode ?? 'follow';
  function allowed(hosts, host) {
    return Array.isArray(hosts) && hosts.some(h => typeof h === 'string' && h.toLowerCase() === host.toLowerCase());
  }
  function configured() {
    const m = typeof cfg.endpoint === 'string' && /^https:\/\/([a-z0-9.-]+)(?:\/[^?#\\\s]*)?$/i.exec(cfg.endpoint);
    return ['test','prod'].includes(cfg.env) && m && allowed(cfg.allowedHosts,m[1]) &&
      ['follow','error'].includes(redirectMode);
  }
  function uuid() {
    try { if (crypto.randomUUID) return crypto.randomUUID(); } catch (_) { /* use random bytes */ }
    try {
      const b = crypto.getRandomValues(new Uint8Array(16));
      b[6] = (b[6] & 15) | 64;
      b[8] = (b[8] & 63) | 128;
      return Array.from(b,(v,i) => ([4,6,8,10].includes(i) ? '-' : '')+v.toString(16).padStart(2,'0')).join('');
    } catch (_) { core.requireValue(false,'BROWSER'); }
  }
  async function api(action, data={}) {
    core.requireValue(configured(),'CONFIG');
    let timer, signal, controller;
    try { signal = AbortSignal.timeout(45000); } catch (_) {
      if (typeof AbortController === 'function') {
        controller = new AbortController();
        signal = controller.signal;
      }
    }
    try {
      const send = async () => {
        // GAS Web App の 302 は GET で追跡。クロスオリジンの fetch では各転送先を事前検証できない。
        // 307/308 で本文を再送させないため、初回 POST は 302 のみ返す信頼済みホスト1点に限定し、
        // 転送不要のプロキシでは error で追跡自体を禁止する。
        const response = await fetch(cfg.endpoint,{method:'POST',credentials:'omit',cache:'no-store',redirect:redirectMode,
          body:JSON.stringify({...data,key,action,env:cfg.env}),signal});
        const target = /^https:\/\/([a-z0-9.-]+)(?:[/?][^\\\s#]*)?$/i.exec(response.url);
        if (!response.ok || !target || (response.redirected && redirectMode === 'error')) throw new Error();
        if (!allowed(cfg.allowedHosts,target[1]) &&
            !(response.redirected && allowed(cfg.allowedRedirectHosts,target[1]))) throw new Error();
        const result = await response.json();
        if (result.error) throw Object.assign(new Error(),{scheduleCode:result.error});
        return result;
      };
      if (signal && !controller) return await send();
      return await Promise.race([send(),new Promise((_,reject) => {
        timer = setTimeout(() => { controller?.abort(); reject(new Error()); },45000);
      })]);
    } finally { if (timer) clearTimeout(timer); }
  }
  function history() {
    const ids = new Set([...pending.values(),...recent.map(r => r.submissionId)]);
    $('history').replaceChildren();
    for (const id of ids) {
      const row = recent.find(r => r.submissionId === id);
      const b = document.createElement('button');
      b.className = 'sub';
      const unresolved = !row || !['REGISTERED','CANCELLED'].includes(row.status);
      b.textContent = (unresolved ? '要確認　' : '')+(row?.receiptNo || id)+' を照会';
      b.onclick = () => { $('submission').value = id; return status(); };
      $('history').append(b);
    }
  }
  function persist() {
    try { localStorage.setItem(storage,JSON.stringify([...pending])); } catch (_) { /* session only */ }
    history();
  }
  async function run(fn) {
    if (busy) return;
    busy = true;
    $('controls').disabled = true;
    notice('確認中…');
    try { await fn(); if ($('notice').textContent === '確認中…') notice(''); }
    catch (e) { notice(messages[e.scheduleCode] || unknown); }
    finally { busy = false; $('controls').disabled = false; }
  }
  function inputData() {
    const details = {};
    document.querySelectorAll('[data-field]').forEach(el => details[el.dataset.field] = el.value);
    return {clientId:client?.id,workType:$('work').value,date:$('date').value,
      start:$('start').value,end:$('end').value,placeType:$('placeType').value,
      place:$('place').value,area:$('area').value,details};
  }
  function refresh() {
    confirmed = null;
    $('submit').textContent = '登録内容を確認';
    notice('');
    const p = inputData();
    $('preview').textContent = [client?.name,p.workType,p.date,p.start+' 〜 '+p.end,p.place].join(' ');
  }
  function place() {
    const type = $('placeType').value;
    const value = core.directoryPlace(type,client);
    $('place').value = value || '';
    $('place').readOnly = !!value;
    $('area').value = type === '自宅' ? client?.area || '' : '';
    refresh();
  }
  async function reloadPlace(p) {
    if (p.placeType === 'その他') return;
    const latest = (await api('staffGetClientDetail',{clientId:p.clientId})).client;
    const value = core.directoryPlace(p.placeType,latest);
    client = latest;
    if (value || p.placeSource === 'directory') $('place').value = value;
    $('place').readOnly = !!value;
    refresh();
  }
  function duration() {
    $('end').value = core.finish($('start').value,Number($('duration').value));
    refresh();
  }
  function work() {
    const [minutes,main,extra] = core.types[$('work').value] || ['',[],[]];
    $('duration').value = minutes;
    $('placeType').value = $('work').value === '訪問' ? '自宅' : 'その他';
    for (const [id,labels] of [['fields',main],['extra',[...extra,...core.optional]]]) {
      $(id).replaceChildren();
      for (const name of labels) {
        const label = document.createElement('label'), input = document.createElement('input');
        label.textContent = name;
        input.required = id === 'fields';
        input.maxLength = 500;
        input.dataset.field = name;
        if (name.endsWith('時間')) input.type = 'time';
        label.append(input);
        $(id).append(label);
      }
    }
    duration();
    place();
  }
  function date(offset) {
    $('date').value = new Date(Date.now()+32400000+offset*86400000).toISOString().slice(0,10);
    refresh();
  }
  function show(result) {
    const registered = result.status === 'REGISTERED';
    const cancelled = result.status === 'CANCELLED';
    if (registered || cancelled) {
      for (const [content,id] of pending) if (id === result.submissionId) pending.delete(content);
    }
    recent = [result,...recent.filter(r => r.submissionId !== result.submissionId)];
    persist();
    confirmed = null;
    $('editor').hidden = true;
    $('done').hidden = false;
    $('state').textContent = registered ? '登録済みです。変更は Google カレンダーで行ってください。'
      : cancelled ? '取り消しました' : '登録結果の確認が必要です。管理者にご連絡ください。';
    $('receipt').textContent = [result.summary,'受付 '+result.receiptNo,'送信識別子 '+result.submissionId,result.message].join('\n');
    $('link').hidden = !registered || !/^https:\/\/(calendar|www)\.google\.com\//.test(result.calendarLink);
    if (!$('link').hidden) $('link').href = result.calendarLink;
    $('cancel').hidden = !registered;
    $('next').hidden = !(registered || cancelled);
    $('extra').parentElement.open = false;
    $('done').dataset.id = result.submissionId;
    $('submission').value = result.submissionId;
    $('recovery').open = pending.size > 0 || !(registered || cancelled);
    notice(result.message || '');
    window.scrollTo(0,0);
  }
  const status = () => run(async () => show(await api('staffSubmissionStatus',{submissionId:$('submission').value.trim()})));
  $('auth').onclick = () => run(async () => {
    key = $('key').value;
    $('key').value = '';
    const me = await api('staffWhoami');
    storage = 'staffSchedule.'+cfg.env+'.'+me.owner;
    recent = (await api('staffListMySubmissions')).submissions;
    try {
      const entries = JSON.parse(localStorage.getItem(storage) || '[]');
      for (const [content,id] of entries) {
        if (/^[a-f0-9]{64}$/.test(content) && /^[a-f0-9-]{36}$/.test(id)) pending.set(content,id);
      }
    } catch (_) { /* History remains available on the server. */ }
    history();
    $('staff').textContent = me.staffName+' さん';
    $('workspace').hidden = false;
    $('login').hidden = true;
    $('submission').value = pending.values().next().value || recent[0]?.submissionId || '';
    $('recovery').open = pending.size > 0 || recent.some(r => ['FAILED','PROCESSING'].includes(r.status));
  });
  $('exit').onclick = () => { key = ''; location.reload(); };
  $('query').oninput = () => {
    client = null;
    $('client').textContent = '';
    $('results').replaceChildren();
    place();
  };
  $('search').onclick = () => run(async () => {
    const {clients} = await api('staffSearchClients',{query:$('query').value});
    $('results').replaceChildren();
    if (!clients.length) notice('候補がありません。利用者台帳をご確認ください。');
    for (const c of clients) {
      const b = document.createElement('button');
      b.className = 'sub';
      b.textContent = [c.name,c.area,c.facility,c.id].filter(Boolean).join('　');
      b.onclick = () => run(async () => {
        client = (await api('staffGetClientDetail',{clientId:c.id})).client;
        $('client').textContent = '選択中　'+b.textContent;
        $('results').replaceChildren();
        place();
      });
      $('results').append(b);
    }
  });
  $('schedule').onsubmit = e => {
    e.preventDefault();
    return run(async () => {
      const p = core.normalize(inputData(),client);
      const data = core.fingerprintInput(p);
      if (!confirmed || confirmed.data !== data) {
        const submissionId = uuid();
        let result;
        try {
          result = await api('staffCheckSchedule',{...p,submissionId});
        } catch (err) {
          if (err.scheduleCode === 'CHANGED') await reloadPlace(p);
          throw err;
        }
        if (result.status) return show(result);
        const {summary,contentId,confirmation} = result;
        if (pending.has(contentId)) {
          $('submission').value = pending.get(contentId);
          $('recovery').open = true;
          notice(unknown);
          return;
        }
        $('preview').textContent = [summary.title,summary.location,
          summary.start.slice(0,16).replace('T',' ')+' 〜 '+summary.end.slice(11,16)+'（日本時間）',
          summary.message].filter(Boolean).join('\n');
        confirmed = {submissionId,contentId,confirmation,data};
        $('submit').textContent = result.warning ? '勤務時間外を確認して登録' : 'この内容で確定登録';
        notice(result.message || '重複はありません。内容をご確認ください。');
        return;
      }
      const {submissionId,contentId,confirmation} = confirmed;
      confirmed = null;
      $('submit').textContent = '登録内容を確認';
      pending.set(contentId,submissionId);
      persist();
      $('submission').value = submissionId;
      $('recovery').open = true;
      try {
        const result = await api('staffRegisterSchedule',{...p,submissionId,confirmation});
        if (result.submissionId !== submissionId && result.submissionId) pending.set(contentId,result.submissionId);
        show(result);
      } catch (err) {
        if (['CHANGED','OVERLAP','AUTH','BUSY','RATE','CLIENT','STOPPED','INVALID','CONFIG','ENV','FORBIDDEN'].includes(err.scheduleCode)) {
          pending.delete(contentId);
          persist();
          refresh();
          if (err.scheduleCode === 'CHANGED') await reloadPlace(p);
        }
        throw err;
      }
    });
  };
  $('status').onclick = status;
  $('cancel').onclick = () => {
    if (confirm('表示中の予定を取り消しますか？')) run(async () =>
      show(await api('staffCancelSchedule',{submissionId:$('done').dataset.id})));
  };
  $('next').onclick = () => {
    const day = $('date').value;
    $('schedule').reset();
    $('date').value = day;
    $('query').value = '';
    $('query').oninput();
    work();
    $('editor').hidden = false;
    $('done').hidden = true;
  };
  for (const name of Object.keys(core.types)) $('work').add(new Option(name,name));
  for (const n of [15,30,60,90,120,180]) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'sub';
    b.textContent = n+'分';
    b.onclick = () => { $('duration').value = n; duration(); };
    $('presets').append(b);
  }
  $('schedule').oninput = refresh;
  $('today').onclick = () => date(0);
  $('tomorrow').onclick = () => date(1);
  $('work').onchange = work;
  $('placeType').onchange = place;
  $('duration').oninput = $('start').oninput = duration;
  $('end').oninput = () => {
    $('duration').value = core.minutes($('end').value)-core.minutes($('start').value);
  };
  date(0);
  if (!configured()) {
    $('controls').disabled = true;
    notice(messages.CONFIG);
  }
})();
