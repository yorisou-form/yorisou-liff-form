const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto');
const setup = require('./mock');

// Minimal DOM for executing the actual UI handlers against both GAS entry points.
const pendingKey = s => Object.keys(s).find(k=>!k.includes('.lastStaff.') && !k.includes('.cache.'));
const pendingValues = s => Object.entries(s).filter(([k])=>!k.includes('.lastStaff.') && !k.includes('.cache.')).map(([,v])=>v);
function openForm(gas, storage, options={}) {
  function element() {
    return {value:'',parentElement:{},children:[],dataset:{},append(child){this.children.push(child);},
      add(child){this.append(child);},replaceChildren(...items){this.children=[...items];}};
  }
  const html = fs.readFileSync('staff-schedule/index.html','utf8');
  const nodes = Object.fromEntries(Array.from(html.matchAll(/ id="(\w+)"/g),m=>[m[1],element()]));
  const endpoint='https://example.invalid';
  const ctx=vm.createContext({
    window:{navigator:options.navigator,STAFF_SCHEDULE_CONFIG:{env:'test',endpoint,allowedHosts:['example.invalid'],...options.config},scrollTo(){}},
    document:{getElementById:id=>nodes[id],createElement:element,
      querySelectorAll:()=>[...nodes.fields.children,...nodes.extra.children].map(label=>label.children[0])},
    Option:function(text,value){return {text,value:value===undefined?text:value};},crypto,AbortSignal,setTimeout,clearTimeout,location:{reload(){}},confirm:()=>true,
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
  ui.staffSelect.value='s0';
  await ui.auth.onclick();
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
  assert.equal(storage['staffSchedule.lastStaff.test'],'s0');
  assert.deepEqual(Object.entries(storage).filter(([k])=>!k.includes('.lastStaff.') && !k.includes('.cache.')).map(([,v])=>v),['[]']);
  const again=openForm(gas,storage);
  again.staffSelect.value='s0';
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
  ui.staffSelect.value='s0';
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
  const entries=JSON.parse(pendingValues(storage)[0]);
  assert.equal(entries.length,2);
  for(const [content,id] of entries) {
    assert.match(content,/^[a-f0-9]{64}$/);
    assert.match(id,/^[a-f0-9-]{36}$/);
  }
  for(const value of [gas.keys[0],'架空住所','利用者A','demo','2027-01-15'])
    assert.ok(!JSON.stringify(storage).includes(value));
  const other=openForm(gas,storage);
  other.staffSelect.value='s1';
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
  other.staffSelect.value='s0';
  await other.auth.onclick();
  await other.history.children[0].onclick();
  assert.match(other.state.textContent,/登録済み/);
  const again=openForm(gas,storage);
  again.staffSelect.value='s0';
  await again.auth.onclick();
  await again.status.onclick();
  assert.deepEqual(pendingValues(storage),['[]']);
  assert.equal(gas.events.length,1);
});
test('H-06 画面設定が不正な場合は送信前に停止',async()=>{
  const gas=setup(),url='https://example.invalid';
  let sent=0;
  for(const config of [{allowedHosts:undefined},{allowedHosts:[]},{allowedHosts:['other']},
      ...[url+'?',url+'#',url+'@other',url+'.other',url.replace('https','http')].map(endpoint=>({endpoint}))]) {
    const ui=openForm(gas,{}, {config,before:()=>sent++});
    assert.ok(ui.controls.disabled);
    ui.staffSelect.value='s0';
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
  ui.staffSelect.value='s0';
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
    ui.staffSelect.value='s0';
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
    ui.staffSelect.value='s0';
    await ui.auth.onclick();
    assert.equal(ui.workspace.hidden===false,accepted,responseUrl);
    if(!accepted) assert.match(ui.notice.textContent,/結果を確認できません/);
  }
});

test('R3-M-01 fetchに既定のfollowを渡し、errorなら転送先への送信前に停止',async()=>{
  for(const config of [{},{redirectMode:'error'}]){
    const gas=setup(),requests=[];
    const ui=openForm(gas,{}, {config,globals:{fetch:async(url,opts)=>{
      if(JSON.parse(opts.body).action==='staffListStaff') return {ok:true,url,json:async()=>({staff:[{staffId:'s0',staffName:'職員A'}]})};
      requests.push(opts.redirect);
      if(opts.redirect==='error') throw new TypeError('redirect');
      requests.push('redirected');
      throw new Error();
    }}});
    ui.staffSelect.value='s0';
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

async function offlineSubmission(gas,storage) {
  const ui=await prepare(gas,storage,{before:p=>{
    if(p.action==='staffRegisterSchedule') throw new Error('offline');
  }});
  await submit(ui);
  await submit(ui);
  assert.match(ui.notice.textContent,/結果を確認できません/);
  return ui.submission.value;
}

test('NG1 オフライン送信→再読込→記録なし→同じ内容を新しいIDで1件だけ登録',async()=>{
  const gas=setup(),storage={};
  const id=await offlineSubmission(gas,storage);
  const ui=await prepare(gas,storage);
  assert.equal(ui.submission.value,id);
  await ui.history.children[0].children[0].onclick();
  assert.match(ui.notice.textContent,/登録記録が見つかりません/);
  assert.deepEqual(pendingValues(storage),['[]']);
  assert.equal(ui.history.children.length,0);
  assert.equal(gas.events.length,0);
  await submit(ui);
  await submit(ui);
  assert.notEqual(ui.submission.value,id);
  assert.match(ui.state.textContent,/登録済み/);
  assert.equal(gas.events.length,1);
  assert.deepEqual(pendingValues(storage),['[]']);
});

for(const [label,response] of [
  ['通信断',()=>{throw new Error();}],
  ['認証エラー',()=>({error:'AUTH'})],
  ['矛盾した応答',()=>({error:'NOT_FOUND',status:'REGISTERED'})],
  ['不明な状態',id=>({submissionId:id,status:'UNKNOWN',receiptNo:'test'})],
  ['登録済みで受付番号が不正',id=>({submissionId:id,status:'REGISTERED',receiptNo:'?'})],
  ['取消済みで連番が短い',id=>({submissionId:id,status:'CANCELLED',receiptNo:'STF-20270115-01'})],
  ['受付番号の日付が不正',id=>({submissionId:id,status:'REGISTERED',receiptNo:'STF-20270230-001'})],
  ['受付番号なし',id=>({submissionId:id,status:'REGISTERED'})],
  ['別のID',()=>({submissionId:crypto.randomUUID(),status:'REGISTERED',receiptNo:'test'})],
  ['不正なJSON',()=>null]
]) test('NG1 照会が'+label+'なら未解決のまま再送を止める',async()=>{
  const gas=setup(),storage={};
  const id=await offlineSubmission(gas,storage);
  const saved=JSON.stringify(Object.entries(storage).filter(([k])=>!k.includes('.cache.')));
  const relay=gas.ctx.staffRelayPost_;
  let attempts=0;
  gas.ctx.staffRelayPost_=e=>{
    const p=JSON.parse(e.postData.contents);
    if(p.action==='staffSubmissionStatus') {
      const result=response(id);
      return result===null ? '{' : JSON.stringify(result);
    }
    if(p.action==='staffRegisterSchedule') attempts++;
    return relay(e);
  };
  const ui=await prepare(gas,storage);
  await ui.status.onclick();
  assert.equal(JSON.stringify(Object.entries(storage).filter(([k])=>!k.includes('.cache.'))),saved);
  assert.notEqual(ui.done.hidden,false);
  await submit(ui);
  await submit(ui);
  assert.match(ui.notice.textContent,/再登録せず/);
  assert.equal(attempts,0);
});

test('NG1 破棄をキャンセルすると保持し、承認時は選んだ1件だけを通信せず破棄',async()=>{
  const gas=setup(),storage={};
  const id=await offlineSubmission(gas,storage);
  const first=JSON.parse(pendingValues(storage)[0])[0];
  const second=['a'.repeat(64),crypto.randomUUID()];
  storage[pendingKey(storage)]=JSON.stringify([first,second]);
  let accept=false,message,calls=0;
  const ui=await prepare(gas,storage,{before:()=>calls++,globals:{confirm:text=>{message=text;return accept;}}});
  const discard=ui.history.children[0].children[1];
  assert.equal(discard.textContent,'確認して破棄する');
  calls=0;
  await discard.onclick();
  assert.ok(message.includes(id));
  assert.match(message,/ブラウザ/);
  assert.match(message,/カレンダーやサーバーの予定は削除されません/);
  assert.match(message,/二重登録/);
  assert.deepEqual(JSON.parse(pendingValues(storage)[0]),[first,second]);
  assert.equal(ui.submission.value,id);
  accept=true;
  await discard.onclick();
  assert.equal(calls,0);
  assert.deepEqual(JSON.parse(pendingValues(storage)[0]),[second]);
  assert.equal(ui.history.children.length,1);
  assert.equal(ui.submission.value,second[1]);
  await submit(ui);
  await submit(ui);
  assert.equal(gas.events.length,1);
});

for(const action of ['記録なし','手動破棄']) {
  test('別タブの未解決送信を保持し、'+action+'で解決したIDを復活させない',async()=>{
    const gas=setup(),storage={};
    const id=await offlineSubmission(gas,storage);
    const first=await prepare(gas,storage);
    const second=await prepare(gas,storage,{before:p=>{
      if(p.action==='staffRegisterSchedule') throw new Error('offline');
    }});
    const entries=()=>JSON.parse(pendingValues(storage)[0]);
    second.date.value='2027-01-16';
    await submit(second);
    await submit(second);
    const other=entries()[1];
    assert.equal(other[1],second.submission.value);
    if(action==='記録なし') await first.status.onclick();
    else await first.history.children[0].children[1].onclick();
    assert.deepEqual(entries(),[other]);
    assert.equal(first.submission.value,other[1]);
    second.date.value='2027-01-15';
    await submit(second);
    await submit(second);
    assert.notEqual(second.submission.value,id);
    assert.deepEqual(entries().map(row=>row[1]),[other[1],second.submission.value]);
    await first.status.onclick();
    assert.deepEqual(entries().map(row=>row[1]),[second.submission.value]);
  });
}

for(const timing of ['内容確認前','確定直前']) {
  test(timing+'に別タブで同じ内容が未解決になれば送信しない',async()=>{
    const gas=setup(),storage={};
    let attempts=0;
    const ui=await prepare(gas,storage,{before:p=>{
      if(p.action==='staffRegisterSchedule') attempts++;
    }});
    if(timing==='確定直前') await submit(ui);
    const id=await offlineSubmission(gas,storage);
    const saved=JSON.stringify(Object.entries(storage).filter(([k])=>!k.includes('.cache.')));
    await submit(ui);
    assert.match(ui.notice.textContent,/再登録せず/);
    assert.equal(ui.submission.value,id);
    assert.equal(attempts,0);
    assert.equal(JSON.stringify(Object.entries(storage).filter(([k])=>!k.includes('.cache.'))),saved);
  });
}

test('登録応答が戻るまでに別タブが同じ内容を新しいIDに差し替えても保持する',async()=>{
  const gas=setup(),storage={},replacement=crypto.randomUUID();
  const ui=await prepare(gas,storage,{after:p=>{
    if(p.action!=='staffRegisterSchedule') return;
    const key=pendingKey(storage);
    const [[content]]=JSON.parse(storage[key]);
    storage[key]=JSON.stringify([[content,replacement]]);
  }});
  await submit(ui);
  await submit(ui);
  assert.match(ui.state.textContent,/登録済み/);
  assert.equal(JSON.parse(pendingValues(storage)[0])[0][1],replacement);
});

test('Web Locksで2タブの同時確定を直列化し同じ内容の登録は1回だけ試行する',async()=>{
  const gas=setup(),storage={};
  let queue=Promise.resolve(),attempts=0,locked=false;
  const names=new Set();
  const options={
    navigator:{locks:{request(name,fn){
      names.add(name);
      return queue=queue.then(()=>{
        locked=true;
        try { return fn(); } finally { locked=false; }
      });
    }}},
    before:p=>{
      if(p.action==='staffRegisterSchedule'){attempts++;throw new Error('offline');}
    },
    globals:{localStorage:{
      getItem:key=>{assert.ok(locked);return storage[key];},
      setItem:(key,value)=>{assert.ok(locked);storage[key]=value;}
    }}
  };
  const a=await prepare(gas,storage,options),b=await prepare(gas,storage,options);
  await Promise.all([submit(a),submit(b)]);
  await Promise.all([submit(a),submit(b)]);
  assert.equal(names.size,1);
  assert.equal(attempts,1);
  assert.equal(a.submission.value,b.submission.value);
  assert.equal(JSON.parse(pendingValues(storage)[0])[0][1],a.submission.value);
});

test('照会で4桁の連番を含む正しい受付番号なら解決する',async()=>{
  const gas=setup(),storage={};
  const submissionId=await offlineSubmission(gas,storage);
  const ui=await prepare(gas,storage);
  gas.ctx.staffRelayPost_=()=>JSON.stringify({submissionId,status:'REGISTERED',receiptNo:'STF-20270115-1000'});
  await ui.status.onclick();
  assert.match(ui.state.textContent,/登録済み/);
  assert.deepEqual(pendingValues(storage),['[]']);
});

test('保存領域の読み取り復旧後もタブ内の送信を記録なし確定まで保持する',async()=>{
  const gas=setup(),storage={};
  let unreadable=false,offline=true,attempts=0;
  const ui=await prepare(gas,storage,{globals:{localStorage:{
    getItem(k){if(unreadable) throw new Error();return storage[k];},
    setItem(k,v){storage[k]=v;}
  }},before:p=>{
    if(p.action==='staffRegisterSchedule') attempts++;
    if(offline && ['staffRegisterSchedule','staffSubmissionStatus'].includes(p.action)) throw new Error();
  }});
  await submit(ui);
  unreadable=true;
  await submit(ui);
  const id=ui.submission.value;
  unreadable=false;
  await ui.status.onclick();
  await submit(ui);
  await submit(ui);
  assert.equal(attempts,1);
  assert.equal(ui.submission.value,id);
  assert.equal(ui.history.children[0].children[1].textContent,'確認して破棄する');
  offline=false;
  await ui.status.onclick();
  assert.match(ui.notice.textContent,/登録記録が見つかりません/);
  await submit(ui);
  await submit(ui);
  assert.equal(attempts,2);
  assert.notEqual(ui.submission.value,id);
  assert.equal(gas.events.length,1);
});

for(const [label,patch] of [
  ['別のIDと不正な受付番号',{receiptNo:'?'}],
  ['別のIDと正しい受付番号',{}],
  ['不明な状態',{status:'UNKNOWN'}],
  ['別内容の未解決ID',{status:'PROCESSING'}],
  ['不正な識別子',{status:'FAILED',submissionId:'invalid'}],
  ['エラーとの矛盾',{error:'INVALID'}]
]) test('確定登録の応答が'+label+'なら両方の未解決送信を保持する',async()=>{
  const gas=setup(),storage={};
  const first=await offlineSubmission(gas,storage);
  const ui=await prepare(gas,storage);
  ui.date.value='2027-01-16';
  await submit(ui);
  gas.ctx.staffRelayPost_=()=>JSON.stringify({
    submissionId:first,status:'REGISTERED',receiptNo:'STF-20270116-001',...patch
  });
  await submit(ui);
  assert.match(ui.notice.textContent,/結果を確認できません/);
  assert.notEqual(ui.submission.value,first);
  assert.deepEqual(JSON.parse(pendingValues(storage)[0]).map(pair=>pair[1]),[first,ui.submission.value]);
});

for(const status of ['FAILED','PROCESSING']) {
  test('確定時にサーバーが既存の未解決IDを返す場合はそのIDで照会できる '+status,async()=>{
    const gas=setup(),storage={},submissionId=crypto.randomUUID();
    const ui=await prepare(gas,storage);
    await submit(ui);
    const relay=gas.ctx.staffRelayPost_;
    gas.ctx.staffRelayPost_=()=>JSON.stringify({submissionId,status,receiptNo:'STF-20270115-001'});
    await submit(ui);
    assert.equal(ui.submission.value,submissionId);
    assert.equal(JSON.parse(pendingValues(storage)[0])[0][1],submissionId);
    gas.ctx.staffRelayPost_=relay;
    await ui.status.onclick();
    assert.deepEqual(pendingValues(storage),['[]']);
  });
}

for(const status of ['REGISTERED','CANCELLED']) {
  test('履歴が'+status+'でも照会失敗後にブラウザの未解決送信を確認して破棄できる',async()=>{
    const gas=setup(),storage={};
    const submissionId=await offlineSubmission(gas,storage);
    const relay=gas.ctx.staffRelayPost_;
    gas.ctx.staffRelayPost_=e=>{
      const p=JSON.parse(e.postData.contents);
      if(p.action==='staffListMySubmissions') return JSON.stringify({submissions:[
        {submissionId,status,receiptNo:'STF-20270115-001'}]});
      if(p.action==='staffSubmissionStatus') throw new Error();
      return relay(e);
    };
    let accept=false,message;
    const ui=await prepare(gas,storage,{globals:{confirm:text=>{message=text;return accept;}}});
    await ui.status.onclick();
    const discard=ui.history.children[0].children[1];
    assert.equal(discard.textContent,'確認して破棄する');
    await discard.onclick();
    assert.match(message,/二重登録/);
    assert.equal(JSON.parse(pendingValues(storage)[0])[0][1],submissionId);
    accept=true;
    await discard.onclick();
    assert.deepEqual(pendingValues(storage),['[]']);
    assert.equal(ui.history.children.length,1);
    assert.equal(typeof ui.history.children[0].onclick,'function');
  });
}

for(const [label,raw] of [
  ['不正なJSON','{'],['配列以外','{}'],['不正な要素','[null]'],
  ['不正なID',JSON.stringify([['a'.repeat(64),'invalid']])]
]) test('保存データが'+label+'でも本人履歴を照会でき、新規登録は停止する',async()=>{
  const gas=setup(),storage={};
  const first=await prepare(gas,storage);
  await submit(first);
  await submit(first);
  const key=pendingKey(storage);
  storage[key]=raw;
  let attempts=0;
  const ui=await prepare(gas,storage,{before:p=>{if(p.action==='staffRegisterSchedule') attempts++;}});
  assert.equal(ui.workspace.hidden,false);
  assert.equal(ui.recovery.open,true);
  assert.equal(ui.submit.disabled,true);
  await ui.history.children[0].onclick();
  assert.match(ui.state.textContent,/登録済み/);
  ui.date.value='2027-01-16';
  await submit(ui);
  await submit(ui);
  assert.match(ui.notice.textContent,/破損/);
  assert.equal(attempts,0);
  assert.equal(storage[key],raw);
});

test('読み取り復旧時に別タブが同じ内容を保存済みなら両方のIDを保持する',async()=>{
  const gas=setup(),storage={};
  let unreadable=false;
  const ui=await prepare(gas,storage,{globals:{localStorage:{
    getItem(k){if(unreadable) throw new Error();return storage[k];},
    setItem(k,v){storage[k]=v;}
  }},before:p=>{if(p.action==='staffRegisterSchedule') throw new Error();}});
  await submit(ui);
  unreadable=true;
  await submit(ui);
  const local=ui.submission.value;
  unreadable=false;
  const other=await offlineSubmission(gas,storage);
  await submit(ui);
  assert.equal(ui.history.children.length,2);
  assert.equal(JSON.parse(pendingValues(storage)[0])[0][1],other);
  await ui.status.onclick();
  assert.equal(ui.submission.value,local);
  assert.equal(JSON.parse(pendingValues(storage)[0])[0][1],local);
  await submit(ui);
  assert.match(ui.notice.textContent,/再登録せず/);
});

test('確定登録の識別子が一致しても受付番号が不正なら再送を止める',async()=>{
  const gas=setup(),storage={};
  const ui=await prepare(gas,storage);
  await submit(ui);
  const relay=gas.ctx.staffRelayPost_;
  gas.ctx.staffRelayPost_=e=>JSON.stringify({submissionId:JSON.parse(e.postData.contents).submissionId,
    status:'REGISTERED',receiptNo:'STF-20270230-001'});
  await submit(ui);
  assert.match(ui.notice.textContent,/結果を確認できません/);
  assert.equal(JSON.parse(pendingValues(storage)[0])[0][1],ui.submission.value);
  gas.ctx.staffRelayPost_=relay;
  await submit(ui);
  assert.match(ui.notice.textContent,/再登録せず/);
});

test('内容確認後に保存データが破損した場合も確定登録せず元の値を保つ',async()=>{
  const gas=setup(),storage={};
  const ui=await prepare(gas,storage);
  await submit(ui);
  const owner=JSON.parse(gas.ctx.staffRelayPost_({postData:{contents:JSON.stringify({
    action:'staffWhoami',env:'test',staffId:'s0'
  })}})).owner;
  storage['staffSchedule.test.'+owner]='{';
  await submit(ui);
  assert.equal(ui.submit.disabled,true);
  assert.match(ui.notice.textContent,/破損/);
  assert.equal(gas.events.length,0);
  assert.equal(storage['staffSchedule.test.'+owner],'{');
});

test('prod 未設定・未知の環境はテスト接続先を継承せず CONFIG で停止',()=>{
  for(const env of ['unknown','constructor']){
    const ui=openForm(setup(),{}, {globals:{window:{STAFF_SCHEDULE_ENV:env,
      STAFF_SCHEDULE_CONFIG:{env:'test',endpoint:'https://example.invalid',allowedHosts:['example.invalid']}}}});
    assert.equal(ui.controls.disabled,true);
    assert.match(ui.notice.textContent,/設定を管理者/);
  }
});

test('名前選択UI: 一覧取得・前回選択の復元・登録前の職員名確認ダイアログ',async()=>{
  const gas=setup(),storage={'staffSchedule.lastStaff.test':'s1'};
  let confirmMsg='',allowConfirm=false;
  const ui=openForm(gas,storage,{globals:{confirm:msg=>{confirmMsg=msg;return allowConfirm;}}});
  await new Promise(r=>setImmediate(r));
  assert.equal(ui.staffSelect.children.length,3); // 選択してください + s0 + s1
  assert.equal(ui.staffSelect.value,'s1');
  assert.equal(ui.auth.disabled,false);
  await ui.auth.onclick();
  assert.equal(ui.staff.textContent,'職員A さん');
  ui.query.value='利用者';
  await ui.search.onclick();
  await ui.results.children[0].onclick();
  ui.work.value='訪問';
  ui.work.onchange();
  ui.date.value='2027-01-15';
  ui.start.value='10:00';
  ui.start.oninput();
  await submit(ui);
  assert.match(ui.preview.textContent,/担当：職員A/);
  await submit(ui); // confirm returns false -> no registration
  assert.match(confirmMsg,/職員A さんとしてこの予定を登録しますか/);
  assert.equal(gas.events.length,0);
  allowConfirm=true;
  await submit(ui); // confirm returns true -> registers on s1's calendar (mock1)
  assert.equal(gas.events.length,1);
  assert.equal(gas.events[0].cal,'mock1');
});
