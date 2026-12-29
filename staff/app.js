'use strict';
(() => {
  const $ = id => document.getElementById(id);
  // 実接続先・トークン取得機能は持たない。証明はこのページ内だけで有効。
  const session = {};
  const staff = {name:'架空職員 A', subject:'demo', staffId:'demo-A', calendarId:'demo-calendar', registrationEnabled:true};
  const clients = [
    ['星雲 アオ','せいうん あお','架空東区','架空東区 テスト棟A','到着前に連絡'],
    ['月雲 ミドリ','つきぐも みどり','架空西区','架空西区 テスト棟B','正面入口で待ち合わせ'],
    ['空雲 キイロ','そらぐも きいろ','架空南区','','場所を要確認'],
    ['架空候補 四','かくうこうほ よん','架空区','架空棟D',''],
    ['架空候補 五','かくうこうほ ご','架空区','架空棟E',''],
    ['架空候補 六','かくうこうほ ろく','架空区','架空棟F','']
  ].map(([clientName,kana,clientArea,address,caution],i) =>
    ({clientId:'demo-'+i,clientName,kana,clientArea,address,caution,active:true}));
  const api = StaffSchedule.createService({mode:'offline-test', verify:value => value === session ? staff.subject : null,
    staff:[staff], clients});
  let clientId = '', businessTag = '訪問', serial = 1, complete = false;
  let recent = [], owner = '', manualPlace = false;
  function defaultPlace() {
    const {type} = StaffSchedule.placeDefault(businessTag);
    const client = clients.find(c => c.clientId === clientId);
    if (!manualPlace && !$('address').value.trim())
      $('kind').value = client && !client.address ? 'address' : type;
    if (type !== 'home' || $('kind').value !== 'home') $('more').open = true;
  }
  function choices(id, items, selected, choose) {
    $(id).replaceChildren(...items.map(([key,label]) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.setAttribute('aria-pressed',String(selected === key));
      button.onclick = () => { choose(key); render(); };
      return button;
    }));
    if (!items.length) $(id).textContent = '該当する利用者がいません';
  }
  function candidates() {
    const normalize = s => s.normalize('NFKC').replace(/\s/g,'').replace(/[ァ-ヶ]/g,ch => String.fromCharCode(ch.charCodeAt(0)-96));
    const query = normalize($('search').value);
    const ordered = [...recent,...clients.filter(c => !recent.includes(c))];
    const list = ordered.filter(c => normalize(c.clientName+c.kana).includes(query));
    $('resultHint').textContent = (recent.length ? '最近登録した順　' : '') +
      (list.length > 5 ? '上位5件を表示。氏名・かなで絞り込めます。' : '');
    choices('clients',list.slice(0,5).map(c => [c.clientId,c.clientName]),clientId,key => {
      if (owner && owner !== key) {
        for (const id of ['address','detail','handover','notes']) $(id).value = '';
        manualPlace = false;
      }
      owner = clientId = key;
      defaultPlace();
      candidates();
    });
  }
  function tags() {
    const items = Object.keys(StaffSchedule.durations).map(t => [t,t]);
    function choose(t) {
      businessTag = t;
      $('duration').value = StaffSchedule.durations[t];
      defaultPlace();
      tags();
    }
    choices('tags',items.slice(0,4),businessTag,choose);
    choices('extraTags',items.slice(4),businessTag,choose);
    $('extraLabel').textContent = items.slice(4).some(([t]) => t === businessTag)
      ? 'ほかの業務（' + businessTag + '）' : 'ほかの業務';
  }
  function read() {
    return StaffSchedule.request({submissionId:'demo-'+serial,clientId,businessTag,
      preferredDate:$('day').value,eventStart:$('time').value,estimatedDurationMin:Number($('duration').value),
      serviceAddressType:$('kind').value,serviceAddress:$('kind').value === 'address' ? $('address').value : '',
      otherDetail:businessTag === 'その他' ? $('detail').value : '',handover:$('handover').value,notes:$('notes').value});
  }
  function render() {
    $('status').textContent = '';
    $('detailLabel').hidden = businessTag !== 'その他';
    $('placeLabel').textContent = StaffSchedule.placeDefault(businessTag).label;
    $('addressLabel').hidden = $('kind').value !== 'address';
    $('save').disabled = $('preview').hidden = true;
    for (const id of ['when','where','description']) $(id).textContent = '';
    try {
      if (!clientId) throw Error('利用者を選択してください。');
      if (!$('time').value) throw Error('開始時刻を選択してください。');
      const p = read();
      const {event} = api.preview(session,p);
      $('title').textContent = event.summary;
      $('when').textContent = p.preferredDate + '　' + p.eventStart + ' 〜 ' + p.estimatedEnd;
      $('where').textContent = event.location;
      $('description').textContent = event.description;
      $('save').disabled = $('preview').hidden = false;
    } catch (error) { $('title').textContent = error.message; }
  }
  function day(offset) { $('day').value = StaffSchedule.jst(Date.now()+offset*86400000).slice(0,10); }
  $('search').oninput = () => { clientId = ''; candidates(); };
  $('kind').oninput = () => {
    manualPlace = !!$('kind').value;
    if ($('kind').value !== 'address') $('address').value = '';
  };
  $('address').oninput = () => { manualPlace = true; };
  $('schedule').oninput = render;
  for (let m = 0; m < 1440; m += 15) {
    const option = document.createElement('option');
    option.value = String(Math.floor(m/60)).padStart(2,'0') + ':' + String(m%60).padStart(2,'0');
    $('times').append(option);
  }
  $('ninety').onclick = () => { $('duration').value = 90; render(); };
  $('today').onclick = () => { day(0); render(); };
  $('tomorrow').onclick = () => { day(1); render(); };
  $('short').onclick = () => { $('duration').value = 30; render(); };
  $('hour').onclick = () => { $('duration').value = 60; render(); };
  $('schedule').onsubmit = e => {
    e.preventDefault();
    if (complete || $('save').disabled) return;
    $('save').disabled = true;
    try {
      const {event,payload} = api.register(session,read());
      complete = true;
      recent = [clients.find(c => c.clientId === clientId),...recent.filter(c => c.clientId !== clientId)].slice(0,5);
      $('keepLabel').hidden = false;
      $('controls').disabled = true;
      $('description').textContent = event.description;
      $('status').textContent = 'テスト登録しました　' + payload.receiptNo;
      $('again').hidden = false;
      $('again').focus();
    } catch (error) {
      $('status').textContent = error.message;
      $('save').disabled = false;
    }
  };
  function reset() {
    $('schedule').reset();
    complete = false;
    owner = clientId = '';
    manualPlace = false;
    $('keepLabel').hidden = true;
    $('extra').open = false;
    businessTag = '訪問';
    $('duration').value = 60;
    $('again').hidden = true;
    $('more').open = $('preview').open = false;
    defaultPlace(); day(0); candidates(); tags(); render();
    $('controls').disabled = false;
  }
  $('again').onclick = () => {
    const retained = $('keepDay').checked && $('day').value;
    serial++;
    reset();
    if (retained) $('day').value = retained;
    $('search').focus();
  };
  $('identity').textContent = '担当　' + staff.name + '（模擬認証）';
  reset();
})();
