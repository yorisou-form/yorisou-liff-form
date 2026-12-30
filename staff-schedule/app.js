'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const cfg = window.STAFF_SCHEDULE_CONFIG;
  const core = StaffSchedule;
  let storage, recent = [];
  let pending = new Map(), corrupt = false;
  const tabOnly = new Map();
  const pendingIds = () => new Set([...pending.values(),...tabOnly.values()]);
  const validId = id => typeof id === 'string' &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id);
  const storageWarning = '保存データが破損しています。新規登録を停止しました。履歴を照会し、管理者にご連絡ください。';
  let staffId, staffName, client, confirmed, busy;
  const wards = ['門司区','小倉北区','小倉南区','若松区','八幡東区','八幡西区','戸畑区'];
  let areaManual = false;
  const messages = {
    CHANGED:'確認後に内容が変わりました。登録内容をもう一度確認してください。',
    MISMATCH:'受付記録と予定が一致しません。再登録せず管理者にご連絡ください。',
    BROWSER:'安全な送信識別子を作成できません。ブラウザを更新してください。',
    AUTH:'選択した職員は現在利用できません。管理者にご確認ください。', STOPPED:'現在は利用停止中です。',
    RATE:'回数制限に達しました。1分後にお試しください。', CLIENT:'台帳から利用者を選び直してください。',
    OVERLAP:'予定が重なっています。日時を変更してください。', PLACE:'場所を入力してください。',
    TIME:'同じ日の開始より後の終了時刻を指定してください。', DETAIL:'業務の必須項目を入力してください。',
    INVALID:'入力内容をご確認ください。', NOT_FOUND:'登録記録が見つかりません。',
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
          body:JSON.stringify({...data,...(staffId ? {staffId} : {}),action,env:cfg.env}),signal});
        const target = /^https:\/\/([a-z0-9.-]+)(?:[/?][^\\\s#]*)?$/i.exec(response.url);
        if (!response.ok || !target || (response.redirected && redirectMode === 'error')) throw new Error();
        if (!allowed(cfg.allowedHosts,target[1]) &&
            !(response.redirected && allowed(cfg.allowedRedirectHosts,target[1]))) throw new Error();
        const result = await response.json();
        if (action === 'staffSubmissionStatus' && result.error === 'NOT_FOUND') {
          if (Object.keys(result).length !== 1) throw new Error();
          return result;
        }
        if (action === 'staffRegisterSchedule' && 'error' in result && Object.keys(result).length !== 1) throw new Error();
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
    const local = pendingIds();
    const ids = new Set([...local,...recent.map(r => r.submissionId)]);
    $('history').replaceChildren();
    for (const id of ids) {
      const row = recent.find(r => r.submissionId === id);
      const b = document.createElement('button');
      b.className = 'sub';
      const unresolved = local.has(id) || !row || !['REGISTERED','CANCELLED'].includes(row.status);
      b.textContent = (unresolved ? '要確認　' : '')+(row?.receiptNo || id)+' を照会';
      b.onclick = () => { $('submission').value = id; return status(); };
      if (!local.has(id)) {
        $('history').append(b);
        continue;
      }
      const group = document.createElement('div');
      const discard = document.createElement('button');
      discard.type = 'button';
      discard.className = 'sub';
      discard.textContent = '確認して破棄する';
      discard.onclick = () => {
        const warning = row?.status === 'REGISTERED' ? '履歴では登録済みです。二重登録を防ぐため再送しないでください。\n' : '';
        if (busy || !confirm(warning+'送信識別子 '+id+' の未解決状態をこのブラウザから破棄しますか？\n'+
          'カレンダーやサーバーの予定は削除されません。登録済みの場合、再送すると二重登録のおそれがあります。')) return;
        return run(async () => {
          if (!await release(id)) return;
          notice('このブラウザの未解決状態を破棄しました。再送前に予定をご確認ください。');
        });
      };
      group.append(b);
      group.append(discard);
      $('history').append(group);
    }
  }
  // 同じ本人のタブ間で、再読込から差分の反映までを直列化する。
  function withPending(change) {
    const update = () => {
      let saved;
      try { saved = localStorage.getItem(storage) ?? '[]'; }
      catch (_) { /* 読み取れない間の新規送信はこのタブ内で保持する。 */ }
      if (saved !== undefined) {
        try {
          const entries = JSON.parse(saved);
          if (!Array.isArray(entries) || !entries.every(pair => Array.isArray(pair) && pair.length === 2 &&
              typeof pair[0] === 'string' && /^[a-f0-9]{64}$/.test(pair[0]) && validId(pair[1]))) throw new Error();
          const loaded = new Map(entries);
          if (loaded.size !== entries.length) throw new Error();
          pending = loaded;
          corrupt = false;
        } catch (_) { corrupt = true; }
      }
      $('submit').disabled = corrupt;
      if (corrupt) {
        $('recovery').open = true;
        notice(storageWarning);
        history();
        return false;
      }
      const changed = change?.(saved === undefined ? tabOnly : pending);
      if (saved !== undefined) {
        // 復旧時は別タブの同内容の送信を上書きせず、保存できた分だけ移す。
        const restored = [];
        for (const [content,id] of tabOnly) {
          if (pending.has(content)) continue;
          pending.set(content,id);
          restored.push(content);
        }
        if (changed || restored.length) localStorage.setItem(storage,JSON.stringify([...pending]));
        for (const content of restored) tabOnly.delete(content);
      }
      history();
      return changed;
    };
    const locks = window.navigator?.locks;
    return locks ? locks.request(storage,update) : update();
  }
  function blockPending(contentId) {
    if (corrupt) return true;
    if (!pending.has(contentId) && !tabOnly.has(contentId)) return false;
    $('submission').value = pending.get(contentId) || tabOnly.get(contentId);
    $('recovery').open = true;
    notice(unknown);
    return true;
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
    document.querySelectorAll('[data-field]').forEach(el => details[el.dataset.field] = el.type === 'checkbox' ? (el.checked ? '無償' : '') : el.value);
    return {clientId:client?.id,workType:$('work').value,date:$('date').value,
      start:$('start').value,end:$('end').value,placeType:$('placeType').value,
      place:$('place').value,area:areaValue(),details};
  }
  function refresh() {
    confirmed = null;
    $('submit').textContent = '登録内容を確認';
    notice(corrupt ? storageWarning : '');
    const p = inputData();
    $('preview').textContent = [client?.name,p.workType,p.date,p.start+' 〜 '+p.end,p.place].join(' ');
  }
  function areaValue() {
    const selected = $('area').value;
    return selected === 'その他' ? $('areaOther').value : selected;
  }
  function setArea(value) {
    const v = typeof value === 'string' ? value : '';
    const trimmed = v.trim();
    if (!trimmed) {
      $('area').value = '';
      $('areaOther').value = '';
    } else if (wards.includes(trimmed)) {
      $('area').value = trimmed;
      $('areaOther').value = '';
    } else {
      $('area').value = 'その他';
      $('areaOther').value = v;
    }
    $('areaOtherRow').hidden = $('area').value !== 'その他';
  }
  function manualArea() {
    areaManual = true;
    $('areaOtherRow').hidden = $('area').value !== 'その他';
    refresh();
  }
  $('area').onchange = manualArea;
  $('area').oninput = manualArea;
  $('areaOther').oninput = manualArea;
  function place() {
    const type = $('placeType').value;
    const value = core.directoryPlace(type,client);
    $('place').value = value || '';
    $('place').readOnly = !!value;
    if (!areaManual) setArea(client?.area || '');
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
    for (const [id,labels] of [['fields',main],['extra',[...extra,...core.optional.filter(name => name !== '有償・無償')]]]) {
      $(id).replaceChildren();
      for (const name of labels) {
        const label = document.createElement('label'), input = document.createElement('input');
        label.textContent = name === '有償・無償' ? '無償' : name;
        input.required = id === 'fields';
        if (name === '有償・無償') { input.type = 'checkbox'; label.className = 'check'; }
        input.maxLength = 500;
        input.dataset.field = name;
        if (name.endsWith('時間')) input.type = 'time';
        label.append(input);
        $(id).append(label);
      }
    }
    // 業務を選び直したときは、これまでどおり無償のチェックを外す。
    $('unpaid').checked = false;
    duration();
    place();
  }
  function date(offset) {
    $('date').value = new Date(Date.now()+32400000+offset*86400000).toISOString().slice(0,10);
    refresh();
  }
  function forget(id) {
    let removed = false;
    for (const records of [pending,tabOnly]) {
      for (const [content,value] of records) {
        if (value === id) removed = records.delete(content);
      }
    }
    return removed;
  }
  async function release(id) {
    const removed = await withPending(() => forget(id));
    if ($('submission').value.trim() === id) $('submission').value = pendingIds().values().next().value || '';
    if ($('done').dataset.id === id && $('next').hidden) {
      $('done').hidden = true;
      $('editor').hidden = false;
      refresh();
    }
    return removed;
  }
  async function show(result, attempt) {
    if ('error' in result || !validId(result.submissionId) || !validReceipt(result.receiptNo) ||
        !['REGISTERED','CANCELLED','FAILED','PROCESSING'].includes(result.status)) throw new Error();
    const registered = result.status === 'REGISTERED';
    const cancelled = result.status === 'CANCELLED';
    // 同じ内容で既存の未解決送信がある場合だけ、別の識別子が返る。
    if (attempt && (registered || cancelled) && result.submissionId !== attempt.submissionId) throw new Error();
    await withPending(() => {
      if (attempt && result.submissionId !== attempt.submissionId) {
        for (const records of [pending,tabOnly]) {
          for (const [content,id] of records) {
            if (id === result.submissionId && content !== attempt.contentId) throw new Error();
          }
        }
      }
      if (registered || cancelled) return forget(result.submissionId);
      if (!attempt) return;
      for (const records of [pending,tabOnly]) {
        if (records.get(attempt.contentId) === attempt.submissionId) {
          records.set(attempt.contentId,result.submissionId);
          return true;
        }
      }
    });
    recent = [result,...recent.filter(r => r.submissionId !== result.submissionId)];
    history();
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
    $('recovery').open = corrupt || pendingIds().size > 0 || !(registered || cancelled);
    notice(corrupt ? storageWarning : result.message || '');
    window.scrollTo(0,0);
  }
  function validReceipt(value) {
    const match = typeof value === 'string' && /^STF-(\d{4})(\d{2})(\d{2})-(\d{3,})$/.exec(value);
    if (!match || !Number.isSafeInteger(Number(match[4])) || Number(match[4]) < 1) return false;
    const date = match[1]+'-'+match[2]+'-'+match[3];
    return Number.isFinite(Date.parse(date)) && new Date(date).toISOString().startsWith(date);
  }
  const status = () => run(async () => {
    const submissionId = $('submission').value.trim();
    const result = await api('staffSubmissionStatus',{submissionId});
    if (result.error !== 'NOT_FOUND') {
      if (result.submissionId !== submissionId) throw new Error();
      return show(result);
    }
    if (!await release(submissionId)) return notice(corrupt ? storageWarning : messages.NOT_FOUND);
    notice(messages.NOT_FOUND+'内容を再確認して登録できます。');
  });
  const lastStaffKey = () => 'staffSchedule.lastStaff.'+cfg.env;
  // 端末内キャッシュ（表示を早くするためだけ。登録時の照合はサーバーが毎回行う）
  const CACHE_TTL = 3*86400000;
  const staffCacheKey = () => 'staffSchedule.cache.staff.'+cfg.env;
  const clientCacheKey = () => 'staffSchedule.cache.clients.'+cfg.env;
  function cacheRead(key) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return null;
      const data = JSON.parse(raw);
      if (!data || typeof data.savedAt !== 'number' || Date.now() - data.savedAt > CACHE_TTL || Date.now() < data.savedAt - 86400000) {
        try { (localStorage.removeItem ? localStorage.removeItem(key) : localStorage.setItem(key,'')); } catch (_) {}
        return null;
      }
      return data;
    } catch (_) { return null; }
  }
  function cacheWrite(key, data) {
    try { localStorage.setItem(key, JSON.stringify({...data, savedAt:Date.now()})); } catch (_) {}
  }
  function clearListCaches() {
    for (const key of [staffCacheKey(), clientCacheKey()]) {
      try { (localStorage.removeItem ? localStorage.removeItem(key) : localStorage.setItem(key,'')); } catch (_) {}
    }
  }
  const minimalStaff = list => (Array.isArray(list) ? list : [])
    .filter(s => s && typeof s.staffId === 'string' && typeof s.staffName === 'string')
    .map(s => ({staffId:s.staffId, staffName:s.staffName}));
  const minimalClients = list => (Array.isArray(list) ? list : [])
    .filter(c => c && typeof c.id === 'string' && typeof c.name === 'string')
    .map(c => ({id:c.id, name:c.name, area:typeof c.area === 'string' ? c.area : ''}));
  const queryKey = q => String(q || '').trim().replace(/\s+/g,' ');
  function fillStaffSelect(staff) {
    const sel = $('staffSelect');
    const prev = sel.value;
    sel.replaceChildren(new Option('選択してください',''));
    for (const s of staff) sel.add(new Option(s.staffName,s.staffId));
    let saved = '';
    try { saved = localStorage.getItem(lastStaffKey()) || ''; } catch (_) {}
    const pick = prev || saved;
    if (pick && staff.some(s => s.staffId === pick)) sel.value = pick;
  }
  async function loadStaffList() {
    const sel = $('staffSelect');
    const cached = cacheRead(staffCacheKey());
    const cachedStaff = cached ? minimalStaff(cached.staff) : [];
    if (cachedStaff.length) {
      fillStaffSelect(cachedStaff);
      sel.disabled = false;
      $('auth').disabled = !sel.value;
    } else {
      sel.disabled = true;
      $('auth').disabled = true;
    }
    try {
      const {staff} = await api('staffListStaff');
      const fresh = minimalStaff(staff);
      fillStaffSelect(fresh);
      cacheWrite(staffCacheKey(), {staff:fresh});
      if (!fresh.length) notice('利用可能な職員が登録されていません。管理者にご確認ください。');
    } catch (e) {
      if (!staffId && !cachedStaff.length) notice(messages[e.scheduleCode] || unknown);
    } finally {
      sel.disabled = false;
      $('auth').disabled = !sel.value;
    }
  }
  $('staffSelect').onchange = () => { $('auth').disabled = !$('staffSelect').value; };
  $('auth').onclick = () => run(async () => {
    const chosen = $('staffSelect').value;
    if (!chosen) return notice('自分の名前を選択してください。');
    staffId = chosen;
    try {
      const me = await api('staffWhoami');
      staffName = me.staffName;
      try { localStorage.setItem(lastStaffKey(),staffId); } catch (_) {}
      storage = 'staffSchedule.'+cfg.env+'.'+me.owner;
      recent = (await api('staffListMySubmissions')).submissions;
      await withPending();
      $('staff').textContent = me.staffName+' さん';
      $('workspace').hidden = false;
      $('login').hidden = true;
      $('submission').value = pendingIds().values().next().value || recent[0]?.submissionId || '';
      $('recovery').open = corrupt || pendingIds().size > 0 || recent.some(r => ['FAILED','PROCESSING'].includes(r.status));
    } catch (err) {
      staffId = '';
      staffName = '';
      throw err;
    }
  });
  $('exit').onclick = () => { staffId = ''; staffName = ''; clearListCaches(); location.reload(); };
  $('query').oninput = () => {
    client = null;
    $('client').textContent = '';
    $('results').replaceChildren();
    place();
  };
  function showClients(clients) {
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
  }
  function cachedClients(q) {
    const data = cacheRead(clientCacheKey());
    const hit = data && data.items && data.items[q];
    return hit && Array.isArray(hit.clients) ? minimalClients(hit.clients) : null;
  }
  function storeClients(q, clients) {
    const data = cacheRead(clientCacheKey());
    const items = data && data.items && typeof data.items === 'object' ? data.items : {};
    items[q] = {clients:minimalClients(clients)};
    const keys = Object.keys(items);
    if (keys.length > 30) delete items[keys[0]];
    cacheWrite(clientCacheKey(), {items});
  }
  $('search').onclick = () => {
    const q = queryKey($('query').value);
    const cached = q ? cachedClients(q) : null;
    if (cached && cached.length) {
      showClients(cached);
      notice('');
      const forStaff = staffId;
      api('staffSearchClients',{query:$('query').value}).then(({clients}) => {
        if (staffId !== forStaff || queryKey($('query').value) !== q || client) return;
        storeClients(q, clients);
        if ($('results').children.length) showClients(clients || []);
      }).catch(() => {});
      return;
    }
    return run(async () => {
      const {clients} = await api('staffSearchClients',{query:$('query').value});
      if (q) storeClients(q, clients);
      showClients(clients || []);
    });
  };
  $('schedule').onsubmit = e => {
    e.preventDefault();
    return run(async () => {
      if (corrupt) return notice(storageWarning);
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
        await withPending();
        if (blockPending(contentId)) return;
        $('preview').textContent = ['担当：'+staffName,summary.title,summary.location,
          summary.start.slice(0,16).replace('T',' ')+' 〜 '+summary.end.slice(11,16)+'（日本時間）',
          summary.message].filter(Boolean).join('\n');
        confirmed = {submissionId,contentId,confirmation,data};
        $('submit').textContent = result.warning ? '勤務時間外を確認して登録' : 'この内容で確定登録';
        notice(result.message || '重複はありません。内容をご確認ください。');
        return;
      }
      if (!confirm(staffName+' さんとしてこの予定を登録しますか？\n'+$('preview').textContent)) return;
      const {submissionId,contentId,confirmation} = confirmed;
      confirmed = null;
      $('submit').textContent = '登録内容を確認';
      const reserved = await withPending(records => {
        if (blockPending(contentId)) return false;
        records.set(contentId,submissionId);
        return true;
      });
      if (!reserved) return;
      $('submission').value = submissionId;
      $('recovery').open = true;
      try {
        const result = await api('staffRegisterSchedule',{...p,submissionId,confirmation});
        await show(result,{contentId,submissionId});
      } catch (err) {
        if (['CHANGED','OVERLAP','AUTH','BUSY','RATE','CLIENT','STOPPED','INVALID','CONFIG','ENV','FORBIDDEN'].includes(err.scheduleCode)) {
          await withPending(() => forget(submissionId));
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
    areaManual = false;
    $('unpaid').checked = false;
    setArea('');
    $('date').value = day;
    $('query').value = '';
    $('query').oninput();
    work();
    $('editor').hidden = false;
    $('done').hidden = true;
  };
  for (const name of Object.keys(core.types)) $('work').add(new Option(name,name));
  for (const n of [30,60,90,120,180]) {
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
  } else {
    loadStaffList();
  }
})();
