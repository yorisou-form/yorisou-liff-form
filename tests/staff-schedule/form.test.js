const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto');
const setup = require('./mock');

// Minimal DOM for executing the actual UI handlers against both GAS entry points.
function openForm(gas, storage, options={}) {
  function element() {
    return {value:'',parentElement:{},children:[],dataset:{},append(child){this.children.push(child);},
      add(child){this.append(child);},replaceChildren(){this.children=[];}};
  }
  const html = fs.readFileSync('staff-schedule/index.html','utf8');
  const nodes = Object.fromEntries(Array.from(html.matchAll(/ id="(\w+)"/g),m=>[m[1],element()]));
  const endpoint='https://example.invalid';
  const ctx=vm.createContext({
    window:{STAFF_SCHEDULE_CONFIG:{env:'test',endpoint,allowedHosts:['example.invalid'],...options.config},scrollTo(){}},
    document:{getElementById:id=>nodes[id],createElement:element,
      querySelectorAll:()=>[...nodes.fields.children,...nodes.extra.children].map(label=>label.children[0])},
    Option:function(){},crypto,AbortSignal,setTimeout,clearTimeout,location:{reload(){}},confirm:()=>true,
    localStorage:{getItem:k=>storage[k],setItem:(k,v)=>storage[k]=v},
    fetch:async(url,opts)=>{
      if(options.before) options.before(JSON.parse(opts.body));
      assert.equal(url,endpoint);
      assert.equal(opts.method,'POST');
      const result=gas.ctx.staffRelayPost_({postData:{contents:opts.body}});
      if(options.after) options.after(JSON.parse(opts.body));
      return {ok:true,redirected:options.redirected,url:options.responseUrl || url,json:async()=>JSON.parse(result)};
    },...options.globals
  });
  for(const file of ['config','core','app']) vm.runInContext(fs.readFileSync('staff-schedule/'+file+'.js','utf8'),ctx);
  return nodes;
}
test('本人確認→台帳選択→勤務外警告→確定→再読み込み後の照会と取消',async()=>{
  const gas=setup(),storage={};
  const ui=openForm(gas,storage);
  ui.key.value=gas.keys[0];
  await ui.auth.onclick();
  assert.equal(ui.key.value,'');
  assert.equal(ui.workspace.hidden,false);
  ui.query.value='利用者';
  await ui.search.onclick();
  await ui.results.children[0].onclick();
  ui.work.value='訪問';
  ui.work.onchange();
  assert.equal(ui.place.value,'架空住所');
  ui.query.oninput();
  assert.equal(ui.place.value,'');
  await ui.search.onclick();
  await ui.results.children[0].onclick();
  ui.date.value='2027-01-15';
  ui.start.value='08:00';
  ui.start.oninput();
  assert.equal(ui.end.value,'09:00');
  const submit=async()=>{
    ui.schedule.onsubmit({preventDefault(){}});
    await new Promise(resolve=>setImmediate(resolve));
  };
  await submit();
  assert.match(ui.notice.textContent,/勤務時間外/);
  assert.equal(gas.events.length,0);
  await submit();
  assert.equal(gas.events.length,1);
  assert.equal(ui.done.hidden,false);
  assert.deepEqual(Object.values(storage),['[]']);
  const again=openForm(gas,storage);
  again.key.value=gas.keys[0];
  await again.auth.onclick();
  await again.status.onclick();
  assert.match(again.state.textContent,/Google カレンダー/);
  again.cancel.onclick();
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(again.state.textContent,/取り消しました/);
  assert.equal(gas.events.length,1);
});

async function prepare(gas,storage={},options={}) {
  const ui=openForm(gas,storage,options);
  ui.key.value=gas.keys[0];
  await ui.auth.onclick();
  ui.query.value='利用者';
  await ui.search.onclick();
  await ui.results.children[0].onclick();
  ui.work.value='訪問';
  ui.work.onchange();
  ui.date.value='2027-01-15';
  ui.start.value='10:00';
  ui.start.oninput();
  return ui;
}
const submit=ui=>ui.schedule.onsubmit({preventDefault(){}});

for (const final of ['自宅','施設','その他']) {
  test('H-01 全方向の場所切替と登録場所 '+final,async()=>{
    const gas=setup();
    gas.clients[0].facility='施設住所';
    const ui=await prepare(gas);
    const places={自宅:'架空住所',施設:'施設住所',その他:'手入力'};
    for(const type of ['施設','その他','自宅','その他','施設','自宅',final]) {
      ui.placeType.value=type;
      ui.placeType.onchange();
      assert.equal(ui.place.readOnly,type!=='その他');
      if(type==='その他') {
        assert.equal(ui.place.value,'');
        ui.place.value='手入力';
        ui.schedule.oninput();
      }
      assert.equal(ui.area.value,type==='自宅'?'架空区':'');
      assert.equal(ui.place.value,places[type]);
      assert.ok(ui.preview.textContent.includes(places[type]));
    }
    await submit(ui);
    assert.ok(ui.preview.textContent.includes(places[final]));
    await submit(ui);
    assert.equal(gas.events[0].location,places[final]);
  });
}
test('H-05 通信断2件を本人別に保持し再読み込み後も同内容を再送しない',async()=>{
  const gas=setup(),storage={};
  let attempts=0;
  const options={before:p=>{if(p.action==='staffRegisterSchedule'){attempts++;throw new Error();}}};
  const ui=await prepare(gas,storage,options);
  for(const date of ['2027-01-15','2027-01-16']) {
    ui.date.value=date;
    await submit(ui);
    await submit(ui);
    assert.match(ui.notice.textContent,/再登録せず/);
  }
  ui.exit.onclick();
  const entries=JSON.parse(Object.values(storage)[0]);
  assert.equal(entries.length,2);
  for(const [content,id] of entries) {
    assert.match(content,/^[a-f0-9]{64}$/);
    assert.match(id,/^[a-f0-9-]{36}$/);
  }
  for(const value of [gas.keys[0],'架空住所','利用者A','demo','2027-01-15'])
    assert.ok(!JSON.stringify(storage).includes(value));
  const other=openForm(gas,storage);
  other.key.value=gas.keys[1];
  await other.auth.onclick();
  assert.equal(other.history.children.length,0);
  const again=await prepare(gas,storage,options);
  assert.equal(again.history.children.length,2);
  await submit(again);
  await submit(again);
  assert.equal(attempts,2);
  assert.equal(again.submission.value,entries[0][1]);
});
test('H-05 登録応答喪失後に別端末から照会し元端末でも解消',async()=>{
  const gas=setup(),storage={};
  const ui=await prepare(gas,storage,{after:p=>{if(p.action==='staffRegisterSchedule') throw new Error();}});
  await submit(ui);
  await submit(ui);
  ui.exit.onclick();
  const other=openForm(gas,{});
  other.key.value=gas.keys[0];
  await other.auth.onclick();
  await other.history.children[0].onclick();
  assert.match(other.state.textContent,/登録済み/);
  const again=openForm(gas,storage);
  again.key.value=gas.keys[0];
  await again.auth.onclick();
  await again.status.onclick();
  assert.deepEqual(Object.values(storage),['[]']);
  assert.equal(gas.events.length,1);
});
test('H-06 画面設定が不正な場合は送信前に停止',async()=>{
  const gas=setup(),url='https://example.invalid';
  let sent=0;
  for(const config of [{allowedHosts:undefined},{allowedHosts:[]},{allowedHosts:['other']},
      ...[url+'?',url+'#',url+'@other',url+'.other',url.replace('https','http')].map(endpoint=>({endpoint}))]) {
    const ui=openForm(gas,{}, {config,before:()=>sent++});
    assert.ok(ui.controls.disabled);
    await ui.auth.onclick();
    assert.match(ui.notice.textContent,/設定/);
  }
  assert.equal(sent,0);
});
test('M-07 確認表示に台帳の確定内容を使い変更時は再確認',async()=>{
  const gas=setup(),ui=await prepare(gas);
  gas.clients[0].address='新住所';
  gas.clients[0].name='変更後';
  await submit(ui);
  assert.match(ui.preview.textContent,/変更後.*新住所.*2027-01-15 10:00 〜 11:00/s);
  gas.clients[0].address='再変更';
  await submit(ui);
  assert.match(ui.notice.textContent,/もう一度/);
  assert.equal(gas.events.length,0);
  await submit(ui);
  assert.match(ui.preview.textContent,/再変更/);
  await submit(ui);
  assert.equal(gas.events[0].location,'再変更');
});
test('L-01 受付不一致時には再登録を促さず管理者を案内',async()=>{
  const gas=setup(),ui=await prepare(gas);
  await submit(ui);
  await submit(ui);
  gas.events[0].extendedProperties.private.yoReq='other';
  await ui.status.onclick();
  assert.match(ui.notice.textContent,/一致しません/);
});
test('L-04 旧ブラウザと保存不可環境で安全なUUIDを発行して登録',async()=>{
  const gas=setup();
  const fail=()=>{throw new Error();};
  const ui=await prepare(gas,{}, {globals:{AbortSignal:undefined,crypto:{getRandomValues:crypto.getRandomValues},
    localStorage:{getItem:fail,setItem:fail}}});
  await submit(ui);
  await submit(ui);
  assert.match(ui.state.textContent,/登録済み/);
  assert.match(ui.submission.value,/^[a-f0-9-]{14}4/);
});
test('L-04 暗号学的乱数が使えなければ安全に停止',async()=>{
  const gas=setup(),ui=await prepare(gas,{}, {globals:{crypto:undefined}});
  await submit(ui);
  assert.match(ui.notice.textContent,/ブラウザ/);
  assert.equal(gas.events.length,0);
});

test('R2-H-01 通信断後、備考が空白だけの変更でも別IDで送信しない',async()=>{
  const gas=setup();
  let count=0;
  const ui=await prepare(gas,{}, {before:p=>{
    if(p.action==='staffRegisterSchedule'){count++;throw new Error();}
  }});
  await submit(ui);
  await submit(ui);
  const id=ui.submission.value;
  ui.extra.children.at(-1).children[0].value=' ';
  ui.schedule.oninput();
  await submit(ui);
  await submit(ui);
  assert.equal(count,1);
  assert.equal(ui.submission.value,id);
  assert.match(ui.notice.textContent,/再登録せず/);
});

for(const [type,field] of [['自宅','address'],['施設','facility']]){
  test('R2-M-03 '+type+' 消失後は旧住所を消去し手入力で再確認',async()=>{
    const gas=setup();
    gas.clients[0][field]='旧住所';
    const ui=await prepare(gas);
    ui.placeType.value=type;
    ui.placeType.onchange();
    await submit(ui);
    gas.clients[0][field]='　';
    await submit(ui);
    assert.match(ui.notice.textContent,/もう一度/);
    assert.equal(gas.events.length,0);
    assert.equal(ui.place.value,'');
    assert.equal(ui.place.readOnly,false);
    ui.place.value=' 新住所 ';
    await submit(ui);
    assert.equal(gas.events.length,0);
    await submit(ui);
    assert.equal(gas.events[0].location,'新住所');
  });
}

test('R2-M-05 ブラウザで未許可ホストの応答を拒否',async()=>{
  const gas=setup(),ui=openForm(gas,{}, {responseUrl:'https://example.invalid.other/result'});
  ui.key.value=gas.keys[0];
  await ui.auth.onclick();
  assert.notEqual(ui.workspace.hidden,false);
  assert.match(ui.notice.textContent,/結果を確認できません/);
});

test('R2-M-03 利用者選択後、初回確認前に住所が消えても再入力できる',async()=>{
  const gas=setup(),ui=await prepare(gas);
  gas.clients[0].address='';
  await submit(ui);
  assert.match(ui.notice.textContent,/もう一度/);
  assert.equal(ui.place.value,'');
  assert.equal(ui.place.readOnly,false);
  assert.equal(gas.events.length,0);
});

test('R3-M-01 応答専用ホストへの初回POSTと不正なモードは送信前に拒否',async()=>{
  const gas=setup();
  let sent=0;
  for(const config of [{allowedHosts:['relay.invalid'],allowedRedirectHosts:['example.invalid']},
      {redirectMode:'manual'}]){
    const ui=openForm(gas,{}, {config,before:()=>sent++});
    ui.key.value=gas.keys[0];
    await ui.auth.onclick();
    assert.match(ui.notice.textContent,/設定/);
  }
  assert.equal(sent,0);
});

test('R3-M-01 転送時のみ応答専用ホストを許可しHTTPSと完全一致を要求',async()=>{
  const host='example.invalid-result.invalid';
  for(const [redirected,responseUrl,accepted] of [
    [true,`https://example.invalid-result.invalid/content?token=test`,true],
    [true,'https://example.invalid/result',true],
    [false,`https://example.invalid-result.invalid/result`,false],
    [true,`http://example.invalid-result.invalid/result`,false],
    [true,`https://example.invalid-result.invalid.other/result`,false]
  ]){
    const gas=setup(),ui=openForm(gas,{}, {redirected,responseUrl,config:{allowedRedirectHosts:[host]}});
    ui.key.value=gas.keys[0];
    await ui.auth.onclick();
    assert.equal(ui.workspace.hidden===false,accepted,responseUrl);
    if(!accepted) assert.match(ui.notice.textContent,/結果を確認できません/);
  }
});

test('R3-M-01 fetchに既定のfollowを渡し、errorなら転送先への送信前に停止',async()=>{
  for(const config of [{},{redirectMode:'error'}]){
    const gas=setup(),requests=[];
    const ui=openForm(gas,{}, {config,globals:{fetch:async(url,opts)=>{
      requests.push(opts.redirect);
      if(opts.redirect==='error') throw new TypeError('redirect');
      requests.push('redirected');
      throw new Error();
    }}});
    ui.key.value=gas.keys[0];
    await ui.auth.onclick();
    assert.deepEqual(requests,config.redirectMode ? ['error'] : ['follow','redirected']);
    assert.match(ui.notice.textContent,/結果を確認できません/);
  }
});

test('R3-L-01 環境別設定に中継の転送許可例と画面の設定を明記',()=>{
  const readme=fs.readFileSync('gas/staff-schedule-relay/README.md','utf8');
  assert.match(readme,/## 環境別設定[^#]*STAFF_ALLOWED_REDIRECT_HOSTS[^\n]*\.invalid/);
  for(const name of ['allowedHosts','allowedRedirectHosts','redirectMode',"'follow'","'error'"])
    assert.ok(readme.includes(name),name);
});
