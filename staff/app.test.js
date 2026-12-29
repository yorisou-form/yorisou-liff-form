'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const read = file => fs.readFileSync(__dirname+'/'+file,'utf8');

// HTML の実際の ID とボタンのハンドラーを使い、外部依存なしで操作を確認。
function page(remote) {
  const html = remote ? require('./connected-page') : read('index.html');
  const elements = {};
  function element() {
    return {value:'',append(item){ (this.items ||= []).push(item); },setAttribute(){},focus(){},replaceChildren(...items){this.items=items;}};
  }
  for (const [,id] of html.matchAll(/id="([^"]+)"/g)) elements[id] = element();
  elements.schedule.reset = () => {
    for (const node of Object.values(elements)) node.value = '';
    elements.kind.value = 'home';
  };
  const document = {querySelector:()=>!!remote,head:{append:sdk=>sdk.onload()},getElementById:id => elements[id], createElement:element};
  const config = remote ? 'const StaffConfig = '+JSON.stringify(remote.config)+';' : read('config.js');
  vm.runInNewContext(config+'\n'+read('connection.js')+'\n'+read('schedule.js')+'\n'+read('app.js'),
    {document,structuredClone,crypto:require('node:crypto'),...remote});
  return elements;
}
test('通信禁止・初期無効・外部リソースなし',()=>{
  const html = read('index.html');
  assert.match(html,/connect-src 'none'; form-action 'none'/);
  assert.match(html,/<fieldset disabled/);
  assert.doesNotMatch(html,/https?:|action="/);
  assert.doesNotMatch(read('app.js')+read('schedule.js'),/fetch\(|XMLHttpRequest|sendBeacon|localStorage/);
});
test('検索・時間変更・プレビュー・連打・続けて登録・重複警告',()=>{
  const ui = page();
  const submit = () => ui.schedule.onsubmit({preventDefault(){}});
  function fill() {
    ui.search.value = 'セイウン';
    ui.search.oninput();
    assert.equal(ui.clients.items.length,1);
    ui.clients.items[0].onclick();
    ui.time.value = '10:15';
    ui.schedule.oninput();
    ui.short.onclick();
  }
  assert.ok(ui.save.disabled);
  fill();
  assert.match(ui.when.textContent,/10:15 〜 10:45/);
  assert.match(ui.where.textContent,/テスト棟A/);
  assert.match(ui.description.textContent,/到着前に連絡/);
  submit(); submit();
  assert.match(ui.status.textContent,/STF-\d{8}-001/);
  ui.again.onclick();
  fill(); submit();
  assert.match(ui.status.textContent,/重複/);
  ui.time.value = '10:45';
  ui.schedule.oninput(); submit();
  assert.match(ui.status.textContent,/STF-\d{8}-002/);
});
test('住所欠落とその他の必須入力、受診同行の既定時間',()=>{
  const ui = page();
  ui.clients.items[2].onclick();
  assert.ok(ui.more.open);
  ui.time.value = '09:00';
  ui.schedule.oninput();
  assert.ok(ui.save.disabled);
  ui.address.value = '架空施設';
  ui.extraTags.items.find(b=>b.textContent==='その他').onclick();
  assert.ok(ui.save.disabled);
  ui.detail.value = '架空の用件';
  ui.schedule.oninput();
  assert.equal(ui.save.disabled,false);
  ui.tags.items.find(b=>b.textContent==='受診同行').onclick();
  assert.match(ui.when.textContent,/12:00/);
  assert.match(ui.description.textContent,/お迎え 09:00 架空施設/);
});

function tag(ui,name) {
  [...ui.tags.items,...ui.extraTags.items].find(b => b.textContent === name).onclick();
}
test('利用者の再選択と検索経由の変更。別人の自由記述・場所を破棄し日時と業務は維持',()=>{
  for (const search of [false,true]) {
    const ui = page();
    ui.clients.items[0].onclick();
    ui.day.value = '2030-02-03';
    ui.time.value = '10:07';
    tag(ui,'その他');
    ui.kind.value = 'address';
    ui.kind.oninput();
    for (const id of ['detail','handover','notes','address']) ui[id].value = '前の架空情報';
    ui.clients.items[0].onclick();
    assert.equal(ui.notes.value,'前の架空情報');
    ui.more.open = false;
    if (search) {
      ui.search.value = 'つきぐも';
      ui.search.oninput();
      ui.schedule.oninput();
      assert.ok(ui.save.disabled);
    }
    ui.clients.items[search ? 0 : 1].onclick();
    for (const id of ['detail','handover','notes','address','kind']) assert.equal(ui[id].value,'');
    assert.ok(ui.save.disabled);
    ui.detail.value = '新しい用件';
    ui.kind.value = 'home';
    ui.kind.oninput();
    ui.schedule.oninput();
    assert.match(ui.when.textContent,/2030-02-03.*10:07/);
    assert.match(ui.title.textContent,/その他.*月雲/);
    ui.schedule.onsubmit({preventDefault(){}});
    assert.match(ui.status.textContent,/登録しました/);
    assert.doesNotMatch(ui.description.textContent,/前の架空情報/);
  }
});
test('業務ごとの初期場所、明示した指定場所の維持と自宅に似た文字列',()=>{
  const ui = page();
  ui.clients.items[0].onclick();
  ui.time.value = '09:00';
  for (const [name,label] of [['受診同行','お迎え先'],['転院・送迎','出発元'],['施設入居','出発元'],['入退院支援','指定場所']]) {
    ui.more.open = false;
    tag(ui,name);
    assert.equal(ui.placeLabel.textContent,label);
    assert.equal(ui.kind.value,'address');
    assert.ok(ui.more.open && ui.save.disabled);
    tag(ui,'買物支援');
    assert.equal(ui.kind.value,'home');
    assert.equal(ui.save.disabled,false);
  }
  tag(ui,'受診同行');
  ui.address.value = '本人宅';
  ui.address.oninput();
  tag(ui,'訪問');
  assert.equal(ui.where.textContent,'本人宅');
});
test('時刻候補と任意時刻、90分、最近の利用者、日付の引継ぎ',()=>{
  const ui = page();
  assert.equal(ui.times.items.length,96);
  assert.equal(ui.times.items[37].value,'09:15');
  ui.clients.items[1].onclick();
  ui.time.value = '08:13';
  ui.day.value = '2030-04-01';
  ui.ninety.onclick();
  assert.match(ui.when.textContent,/09:43/);
  ui.schedule.onsubmit({preventDefault(){}});
  ui.keepDay.checked = true;
  ui.again.onclick();
  assert.equal(ui.day.value,'2030-04-01');
  assert.equal(ui.time.value,'');
  assert.match(ui.clients.items[0].textContent,/月雲/);
});
test('候補は最大5件、表示外の利用者も検索して登録できる',()=>{
  const ui = page();
  assert.equal(ui.clients.items.length,5);
  ui.search.value = 'ろく';
  ui.search.oninput();
  assert.equal(ui.clients.items.length,1);
  ui.clients.items[0].onclick();
  ui.time.value = '11:11';
  ui.schedule.oninput();
  ui.schedule.onsubmit({preventDefault(){}});
  ui.again.onclick();
  assert.equal(ui.clients.items.length,5);
  assert.match(ui.clients.items[0].textContent,/候補 六/);
});
test('接続用ページは設定空欄や認証失敗時に停止し、デモ登録に切り替えない',async()=>{
  assert.match(read('config.js'),/liffId:'',endpoint:''/);
  const ui=page({config:{liffId:'',endpoint:''}});
  await new Promise(setImmediate);
  assert.match(ui.identity.textContent,/確認してください/);
  assert.equal(ui.clients.items,undefined);
});
test('LIFF 接続を模擬し検索・プレビュー・連打・重複表示と同じIDの再試行を確認',async()=>{
  const requests=[];
  const ui=page({
    config:{liffId:'fake',endpoint:'https://script.google.com/macros/s/mock/exec'},
    liff:{init:async()=>{},isLoggedIn:()=>true,getIDToken:()=> 'mock-id-token'},
    fetch:async(url,opts)=>{
      const req=JSON.parse(opts.body);
      requests.push(req);
      const reply={
        whoami:{name:'架空担当'},search:{clients:[{clientId:'123',clientName:'架空利用者'}]},
        preview:{summary:'[訪問] 架空利用者',description:'受付：プレビュー',location:'架空棟'},
        register:requests.length===4?{ok:false,error:'本人の予定と重複しています。'}:{receiptNo:'STF-20300101-001'}
      };
      return {ok:true,json:async()=>({ok:true,...reply[req.action]})};
    }
  });
  await new Promise(setImmediate);
  assert.match(ui.identity.textContent,/架空担当/);
  ui.search.value='架空'; await ui.lookup.onclick();
  ui.clients.items[0].onclick();
  ui.time.value='10:00'; ui.schedule.oninput();
  assert.ok(ui.save.disabled);
  await ui.confirm.onclick();
  assert.equal(ui.save.disabled,false);
  const submit=()=>ui.schedule.onsubmit({preventDefault(){}});
  await Promise.all([submit(),submit()]);
  assert.match(ui.status.textContent,/重複/);
  await submit();
  assert.match(ui.status.textContent,/登録しました/);
  assert.deepEqual(requests.map(r=>r.action),['whoami','search','preview','register','register']);
  assert.equal(requests[3].schedule.submissionId,requests[4].schedule.submissionId);
  assert.ok(requests.every(r=>r.idToken==='mock-id-token' && !r.staffId && !r.schedule?.staffId));
});
test('連携は30分・指定場所で開始し、訪問は60分に戻る',()=>{
  const ui=page();
  ui.clients.items[0].onclick();
  tag(ui,'連携');
  assert.equal(ui.duration.value,30);
  assert.equal(ui.kind.value,'address');
  tag(ui,'訪問');
  assert.equal(ui.duration.value,60);
});
