const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const setup=require('./mock');
const dir='gas/staff-schedule-gyomu/';
const read=file=>fs.readFileSync(file,'utf8');
const post=body=>({postData:{contents:JSON.stringify(body)}});

test('GAS Core はブラウザ版とバイト単位で一致し本番セットに直接テストを含まない',()=>{
  assert.deepEqual(fs.readFileSync(dir+'StaffScheduleCore.gs'),fs.readFileSync('staff-schedule/core.js'));
  const files=fs.readdirSync(dir).filter(f=>f.endsWith('.gs'));
  assert.deepEqual(files.sort(),['Core','Gyomu','Integration','Sheet'].map(f=>'StaffSchedule'+f+'.gs'));
  const src=[...files,'integration.patch'].map(f=>read(dir+f)).join('\n');
  assert.doesNotMatch(src,/staffDirectTest|StaffScheduleDirectTest/);
  const ctx=vm.createContext({});
  for(const file of files) vm.runInContext(read(dir+file),ctx);
  assert.equal(typeof ctx.StaffSchedule.build,'function');
});

test('中継 doPost は最上位 staff 文字列だけを専用処理へ渡す',()=>{
  const {ctx}=setup();
  vm.runInContext(read('gas/partner-relay/Code.gs'),ctx);
  ctx.handlePost_=e=>e;
  ctx.staffRelayPost_=()=>42;
  for(const e of [{},{postData:{contents:'action=staff'}},{postData:{contents:'{'}},
    ...[null,[],[{action:'staff'}],'staff',{request:{action:'staff'}},{action:['staff']},
      {action:'xstaff'},{action:'Staff'},{action:'intake'}].map(post)]) assert.equal(ctx.doPost(e),e);
  for(const action of ['staff','staffWhoami','staffUnknown']) assert.equal(ctx.doPost(post({action})),42);
});

test('業務管理は envelope だけを受け付け、認証失敗も通常経路に戻さない',()=>{
  const {ctx,base,props}=setup();
  for(const body of [null,[],{action:'staffWhoami'},{request:null},{request:{action:['staff']}},
    {request:{action:'intake'}}]) assert.equal(ctx.staffGyomuTryDispatch_(post(body),body),null);
  const body={env:'test',request:{...base,action:'staffWhoami'}};
  const run=()=>JSON.parse(ctx.staffGyomuTryDispatch_(post(body),body));
  assert.equal(run().error,'AUTH');
  body.credential=props.STAFF_SCHEDULE_RELAY_SECRET;
  assert.ok(run().owner);
  props.STAFF_SCHEDULE_ENABLED='false';
  assert.equal(run().error,'STOPPED');
});

test('空欄IDの通常・支援依頼を通し、不完全な職員予定と取消は全経路で拒否',()=>{
  const {ctx,book,events,call,tables}=setup();
  assert.equal(call().status,'REGISTERED');
  tables.分析除外設定.push(['test','','TRUE']);
  const meta=fields=>({extendedProperties:{private:fields}});
  for(const id of ['',null,undefined,'s0']){
    function check(e,ok){
      assert.equal(ctx.staffShouldAutoFillEvent_(book,'test',id,e),ok);
      assert.equal(ctx.staffShouldWritebackEvent_(book,'test',id,e),ok);
      assert.equal(ctx.staffFilterAnalyticsEvents_(book,'test',id,[e]).length,Number(ok));
    }
    check({},true);
    check(meta({yoReq:'legacy',yoCid:'demo'}),true);
    check(events[0],id==='s0');
    check({description:'受付：STF-123'},true);
    check({description:'備考 受付：STF-20261230-001'},true);
    for(const [description,ok] of [
      ['受付：　STF-20261230-001',false],['受付:　\t\u00a0STF-20261230-1000',false],
      ['受付：　STF-20261230-001-A',true],['受付：　\nSTF-20261230-001',true],
      ['受付：STF-A',true],['備考\n受付:STF-20261230-01',true],
      ['受付：STF-20261230-001-A',true],['受付：STF-20260230-001',true],
      ['受付：STF-20261230-000',true],['受付：STF-20261230-001',false],
      ['備考\n受付: STF-20261230-1000',false]
    ]) check({description},ok);
    for(const e of [{id:events[0].id},{summary:'【取消】予定'},{status:'cancelled'},
      meta({yoReq:'STF-123'}),meta({yoStaffId:'s0'}),
      meta({source:'staff-schedule-form'}),meta({submissionId:'missing'}),
      {...events[0],...meta({...events[0].extendedProperties.private,yoCid:'other'})}]) check(e,false);
  }
});

test('分析除外は本人登録と自動記載・書き戻しに影響しない',()=>{
  const {ctx,props,book,events,call,tables}=setup();
  props.STAFF_SCHEDULE_ANALYTICS_EXCLUDED='["s0"]';
  tables.分析除外設定.push(['test','s1','TRUE']);
  assert.equal(call().status,'REGISTERED');
  assert.deepEqual([...ctx.staffExcludedIds_(book,'test')],['s0','s1']);
  assert.equal(ctx.staffFilterAnalyticsEvents_(book,'test','s0',events).length,0);
  assert.ok(ctx.staffShouldAutoFillEvent_(book,'test','s0',events[0]));
  assert.ok(ctx.staffShouldWritebackEvent_(book,'test','s0',events[0]));
});

test('追加の不在語は透明な終日予定でも既定で拒否し、設定で置換できる',()=>{
  const {events,call,props}=setup();
  const e={cal:'mock0',start:{date:'2027-01-15'},end:{date:'2027-01-16'},transparency:'transparent'};
  events.push(e);
  for(const word of ['有休','出張','研修','夏休','冬休']){
    e.summary=word+'中';
    assert.equal(call('staffCheckSchedule').error,'OVERLAP');
  }
  props.STAFF_ABSENCE_KEYWORDS='不在';
  assert.ok(call('staffCheckSchedule').summary);
});

test('環境指定で独立した中継設定を選択する',()=>{
  const src=read('staff-schedule/config.js').replace("test: {endpoint:''","test: {endpoint:'test-only'");
  for(const env of [undefined,'test','prod']){
    const window={STAFF_SCHEDULE_ENV:env};
    vm.runInNewContext(src,{window});
    assert.equal(window.STAFF_SCHEDULE_CONFIG.env,env??'test');
    assert.ok(env==='prod' ? new URL(window.STAFF_SCHEDULE_CONFIG.endpoint).hostname==='script.google.com' : window.STAFF_SCHEDULE_CONFIG.endpoint==='test-only');
  }
});

// 参照用ファイルを変更せず、行番号と文脈が完全一致する場合だけメモリ上で適用する。
const reference='/workspace/codex-consult/yorisou-calendar-ops/deploy-prod/gyomu/';
function loadPatched(ctx){
  const parts=read(dir+'integration.patch').split(/^--- a\//m).slice(1);
  assert.equal(parts.length,4);
  for(const part of parts){
    const [header,...hunks]=part.split(/^@@ -/m);
    const file=header.split('\n')[0];
    const lines=read(reference+file).split('\n');
    for(const hunk of hunks.reverse()){
      const [range,...diff]=hunk.trimEnd().split('\n');
      const start=parseInt(range,10)-1;
      const old=diff.filter(l=>l[0]!=='+').map(l=>l.slice(1));
      const next=diff.filter(l=>l[0]!=='-').map(l=>l.slice(1));
      assert.ok(lines.slice(start,start+old.length).every((l,i)=>l===old[i]),file+' '+range);
      lines.splice(start,old.length,...next);
    }
    vm.runInContext(lines.join('\n'),ctx,{filename:file});
  }
  vm.runInContext(read(dir+'StaffScheduleIntegration.gs'),ctx);
}

test('参照用4ファイルへ適用し、入口・自動記載・書き戻し・月次集計・評価を実行',
  {skip:!fs.existsSync(reference)},()=>{
  const {ctx,props,events,call,base}=setup();
  props.STAFF_SCHEDULE_SHEET_ID='mock';
  props.STAFF_SCHEDULE_ANALYTICS_EXCLUDED='["s0"]';
  assert.equal(call().status,'REGISTERED');
  loadPatched(ctx);
  const staff=[{name:'A',staffId:'s0',calendarId:'mock0',aggregate:true},
    {name:'B',staffId:'',calendarId:'mock1',aggregate:true}];
  const filled=[],written=[],deleted=[],metrics=[],logs=[];
  const legacy={id:'legacy',extendedProperties:{private:{yoReq:'support'}}};
  const cancelled={id:'deleted',status:'cancelled'};
  const altered={...events[0],extendedProperties:{private:{...events[0].extendedProperties.private,yoCid:'other'}}};
  const repo={upsertSupportRecords:rows=>written.push(...rows.map(r=>r.google_event_id)),
    markCancelled:ids=>deleted.push(...ids)};
  let formula,done,auth=0;
  Object.assign(ctx,{
    verifyApiKey_:()=>{auth++;return false;},jsonOut_:v=>v,
    getRepository_:()=>repo,loadStaff_:()=>staff.map(s=>({...s})),loadTagIndex_:()=>({}),
    getProp_:(_,v)=>v,requireProp_:()=>'',getJsonProp_:(_,v)=>v,hashText_:()=>'',logInfo_:()=>{},
    listCalendarEvents_:id=>id==='mock0'?[altered,events[0],{...events[0],status:'cancelled'}]:
      [legacy,cancelled,{summary:'【取消】'},events[0]],
    autoFillOne_:(_,raw)=>filled.push(raw.id),
    normalizeEvent_:raw=>({id:raw.id,ext:raw.extendedProperties.private,hasClient:true,
      start:new Date(1),end:new Date(2),knownTag:true}),
    detectArea_:()=>'',toRfc3339_:()=>'',fmt_:()=>'',ymToCell_:()=>'',parseYm_:ym=>ym,
    monthRange_:()=>({start:new Date(0),end:new Date(3)}),
    getSheet_:()=>({getRange:()=>({setFormula:f=>formula=f})}),
    writeLogRows_:(_,rows,processed)=>{logs.push(...rows);done=processed;},
    readSummaryForMonth_:()=>staff.map(s=>({name:s.name,totalH:1})),
    readLogForMonth_:()=>[{staff:'A'},...logs.map(ctx.staffLogRow_)],
    teamStats_:rows=>metrics.push(...rows.map(m=>m.name)),readEvalIndex_:()=>({}),
    buildEvaluationPrompt_:(_,m,team,rows)=>rows.map(r=>r.staff).join(),
    callGemini_:(_,model,system,input,schema,check)=>{check();return input;},writeEvalRow_:(_,m,out)=>metrics.push(out),
    clearEvaluationContinuation_:()=>{},Utilities:{...ctx.Utilities,sleep(){}}
  });
  assert.equal(ctx.doPost(post({action:'intake'})).error,'unauthorized');
  assert.equal(JSON.parse(ctx.doPost(post({request:{action:'staffWhoami'}}))).error,'AUTH');
  const gyomu=ctx.doPost;
  vm.runInContext(read('gas/partner-relay/Code.gs'),ctx);
  ctx.UrlFetchApp.fetch=(_,o)=>({getResponseCode:()=>200,getContentText:()=>gyomu({postData:{contents:o.payload}})});
  assert.ok(JSON.parse(ctx.doPost(post({...base,action:'staffWhoami'}))).owner);
  assert.equal(auth,1);
  assert.equal(ctx.staffClientHintMatches_({ext:events[0].extendedProperties.private,input:'利用者ID：other'}),false);
  ctx.autoFillEvents_({mode:'full',dryRun:true});
  ctx.writeBackSupportRecords();
  assert.deepEqual(filled,[events[0].id,'legacy']);
  assert.deepEqual(written,filled);
  assert.deepEqual(deleted,['deleted']);
  assert.equal(ctx.aggregateMonth('2027-01').staff,1);
  assert.equal(done.A,true);
  assert.deepEqual(logs.map(r=>r[1]),['legacy']);
  assert.match(formula,/K2:K.*"s0"/);
  ctx.evaluateMonthlyProductivity('2027-01');
  assert.deepEqual(metrics,['B','B']);
});

test('Low-01 中継 Code.gs 単独でも通常受付に同じイベントを渡す',()=>{
  const ctx=vm.createContext({});
  vm.runInContext(read('gas/partner-relay/Code.gs'),ctx);
  const e=post({action:'intake'});
  ctx.handlePost_=request=>request;
  assert.equal(ctx.doPost(e),e);
});

const ym='2027-01';
const requiresReference={skip:!fs.existsSync(reference)};
function monthlyFixture(){
  const fixture=setup();
  const {ctx,props,call,events}=fixture;
  props.STAFF_SCHEDULE_SHEET_ID='mock';
  assert.equal(call().status,'REGISTERED');
  loadPatched(ctx);
  const logs=[],prompts=[];
  const relayFetch=ctx.UrlFetchApp.fetch;
  const staff=['A','B'].map((name,i)=>({name,staffId:'s'+i,calendarId:'mock'+i,aggregate:true}));
  Object.assign(ctx,{
    titleWard_:v=>v,loadStaff_:()=>staff.map(s=>({...s})),loadTagIndex_:()=>({}),parseYm_:v=>v,ymToCell_:v=>v,
    monthRange_:()=>({start:new Date('2027-01-01'),end:new Date('2027-02-01')}),
    fmt_:(_,format)=>format==='HH:mm'?'10:00':'2027/01/15',
    listCalendarEvents_:id=>events.filter(e=>e.cal===id),
    writeLogRows_:(_,rows,done)=>{
      const keep=logs.filter(r=>!done[r[6]]);
      logs.splice(0,logs.length,...keep,...rows);
    },
    getSheet_:()=>({getLastRow:()=>logs.length+1,getRange:()=>({
      setFormula(){},getDisplayValues:()=>logs.map(row=>row.map(v=>String(v??'')))
    })}),
    readSummaryForMonth_:()=>[{name:'A',totalH:1}],
    requireProp_:()=>'',getProp_:(k,v)=>k==='EVAL_PENDING_YM'?ym:v,
    readEvalIndex_:()=>({}),logInfo_(){},deleteTriggersByHandler_(){},clearEvaluationContinuation_(){},
    buildEvaluationPrompt_:(_,m,team,rows)=>rows,
    UrlFetchApp:{fetch(url,opts){
      if(url===props.STAFF_SCHEDULE_GYOMU_URL) return relayFetch(url,opts);
      prompts.push(JSON.parse(opts.payload).contents[0].parts[0].text);
      return {getResponseCode:()=>200,getContentText:()=>JSON.stringify({
        candidates:[{content:{parts:[{text:'{}'}]}}]
      })};
    }},
    writeEvalRow_(){},Utilities:{...ctx.Utilities,sleep(){}}
  });
  function blocked(){
    const before=prompts.length;
    assert.throws(()=>ctx.evaluateMonthlyProductivity(ym,{force:true}),/再集計/);
    assert.throws(()=>ctx.continueMonthlyEvaluation(),/再集計/);
    assert.equal(prompts.length,before);
  }
  return {...fixture,logs,prompts,blocked,staff};
}

test('Medium-03 形式外の受付欄がある通常予定を取得し実績ログと評価に含める',requiresReference,()=>{
  const {ctx,events,call,staff,tables,logs,prompts}=monthlyFixture();
  const cancelled=events[0];
  assert.equal(call('staffCancelSchedule').status,'CANCELLED');
  assert.equal(call('staffRegisterSchedule',{
    submissionId:require('node:crypto').randomUUID(),start:'13:00',end:'14:00'
  }).status,'REGISTERED');
  events[1].extendedProperties.private.yoCid='other';
  tables.分析除外設定.push(['test',staff[1].staffId,'TRUE']);
  function ordinary(id,description,person=staff[0]){
    return {id,cal:person.calendarId,summary:'通常予定',description,
      start:cancelled.start,end:cancelled.end};
  }
  const included=[
    ordinary('ordinary-a','受付：STF-A'),
    ordinary('ordinary-b','受付:STF-20261230-01'),
    ordinary('ordinary-wide','受付：　STF-20261230-001-A'),
    ordinary('ordinary-c','受付：STF-20261230-001-A')
  ];
  events.push(...included,ordinary('orphan','受付：STF-20261230-001'),
    ordinary('orphan-wide','受付：　STF-20261230-001'),
    ordinary('orphan-four-digits','備考\n受付: STF-20261230-1000'),
    ordinary('excluded','受付：STF-A',staff[1]));
  const result=ctx.aggregateMonth(ym);
  assert.equal(result.errors.length,0);
  assert.equal(result.events,included.length);
  assert.deepEqual(logs.map(r=>[r[1],r[12]]),included.map(e=>[e.id,e.description]));
  ctx.evaluateMonthlyProductivity(ym);
  assert.equal(prompts.length,1);
  assert.deepEqual(prompts[0].map(r=>r.eventId),included.map(e=>e.id));
});

test('High-01 未集計・別月・集計後の更新と取消で手動評価と継続評価を停止',requiresReference,()=>{
  const {ctx,tables,call,prompts,blocked,events}=monthlyFixture();
  blocked();
  assert.equal(ctx.aggregateMonth(ym).events,1);
  assert.throws(()=>ctx.evaluateMonthlyProductivity('2027-02'),/再集計/);
  ctx.continueMonthlyEvaluation();
  assert.equal(prompts[0][0].eventId,events[0].id);
  tables.登録管理[1][8]='2020-01-01T00:00:00Z';
  blocked();
  ctx.aggregateMonth(ym);
  assert.equal(call('staffCancelSchedule').status,'CANCELLED');
  blocked();
  assert.equal(ctx.aggregateMonth(ym).events,0);
  ctx.evaluateMonthlyProductivity(ym);
  assert.equal(prompts[1].length,0);
});

test('High-01 部分失敗で前回ログが残る場合と書込中断後は全件成功まで評価不可',requiresReference,()=>{
  const {ctx,logs,blocked,prompts}=monthlyFixture();
  ctx.aggregateMonth(ym);
  const list=ctx.listCalendarEvents_;
  ctx.listCalendarEvents_=id=>{if(id==='mock0') throw Error('failed'); return list(id);};
  assert.equal(ctx.aggregateMonth(ym).errors.length,1);
  assert.equal(logs.length,1);
  blocked();
  ctx.listCalendarEvents_=list;
  ctx.aggregateMonth(ym);
  ctx.continueMonthlyEvaluation();
  assert.equal(prompts.length,1);
  ctx.writeLogRows_=()=>{throw Error('interrupted');};
  assert.throws(()=>ctx.aggregateMonth(ym),/interrupted/);
  blocked();
});

test('High-01 実績ログの受付番号・イベントID・内容の差し替えや行追加を拒否',requiresReference,()=>{
  const {ctx,logs,blocked,tables}=monthlyFixture();
  ctx.aggregateMonth(ym);
  const original=logs[0].slice();
  for(const [col,value] of [[12,'受付：STF-999'],[1,'unknown'],[10,'変更']]){
    logs[0]=original.slice();
    logs[0][col]=value;
    blocked();
  }
  logs[0]=original;
  logs.push(original.slice());
  blocked();
  logs.pop();
  tables.登録管理[1][5]='CANCELLED';
  blocked();
});

test('Medium-01 タイトルと入力欄を独立照合し片側の改ざんも月次集計から除外',requiresReference,()=>{
  const {ctx,events,book}=monthlyFixture();
  const event=events[0],{summary,description}=event;
  for(const [suffix,input,ok] of [[' #999','demo',false],['','999',false],
    [' #demo','999',false],[' #demo','demo',true],[' ＃999','demo',false],
    [' #demo','demo\n利用者ID：999',false]]){
    event.summary=summary+suffix;
    event.description=description.replace('利用者ID：demo','利用者ID：'+input);
    assert.equal(ctx.staffFilterAnalyticsEvents_(book,'test','s0',events).length,Number(ok));
    assert.equal(ctx.staffShouldAutoFillEvent_(book,'test','s0',event),ok);
    assert.equal(ctx.staffShouldWritebackEvent_(book,'test','s0',event),ok);
    assert.equal(ctx.aggregateMonth(ym).events,Number(ok));
  }
  event.summary=summary;
  event.description=description;
  const normalize=ctx.normalizeEvent_;
  ctx.normalizeEvent_=(...args)=>({...normalize(...args),input:'利用者ID：999'});
  assert.equal(ctx.aggregateMonth(ym).events,0);
});

test('High-01 集計後の新規登録で評価停止し、受付番号を改ざんした予定は再集計で除外',requiresReference,()=>{
  const {ctx,events,call,blocked,logs}=monthlyFixture();
  ctx.aggregateMonth(ym);
  const registered=call('staffRegisterSchedule',{
    submissionId:require('node:crypto').randomUUID(),start:'13:00',end:'14:00'
  });
  assert.equal(registered.status,'REGISTERED',registered.error);
  blocked();
  events[1].description=events[1].description.replace(/受付：STF-[\d-]+/,'受付：STF-999');
  assert.equal(ctx.aggregateMonth(ym).events,1);
  assert.equal(logs[0][1],events[0].id);
});

for(const [mode,evaluate] of [
  ['手動',ctx=>ctx.evaluateMonthlyProductivity(ym,{force:true})],
  ['継続',ctx=>ctx.continueMonthlyEvaluation()]
]){
  for(const [label,change] of [
    ['タイトル取消',(_,e)=>{e.summary='【取消】'+e.summary;}],
    ['削除',(_,e)=>{e.status='cancelled';}],
    ['タイトル末尾のID改ざん',(_,e)=>{e.summary+=' #999';}],
    ['入力欄の利用者ID改ざん',(_,e)=>{
      e.description=e.description.replace('利用者ID：demo','利用者ID：999');
      assert.match(e.description,/利用者ID：999/);
    }],
    ['別職員のカレンダー取得失敗',(ctx,e)=>{
      const list=ctx.listCalendarEvents_;
      ctx.listCalendarEvents_=(id,...args)=>{
        if(id!==e.cal) throw Error('failed');
        return list(id,...args);
      };
    }]
  ]){
    test('High-01 集計後の'+label+'で'+mode+'評価の送信を停止',requiresReference,()=>{
      const {ctx,events,prompts}=monthlyFixture();
      assert.equal(ctx.aggregateMonth(ym).events,1);
      change(ctx,events[0]);
      assert.throws(()=>evaluate(ctx),/カレンダー.*再集計/);
      assert.equal(prompts.length,0);
    });
  }
}

test('High-01 送信間に別職員の予定が消えたら次の送信を停止',requiresReference,()=>{
  const {ctx,events,prompts}=monthlyFixture();
  assert.equal(ctx.aggregateMonth(ym).events,1);
  ctx.readSummaryForMonth_=()=>['A','B'].map(name=>({name,totalH:1}));
  const send=ctx.callGemini_;
  ctx.callGemini_=(...args)=>{const result=send(...args); events.length=0; return result;};
  assert.throws(()=>ctx.evaluateMonthlyProductivity(ym),/カレンダー.*再集計/);
  assert.equal(prompts.length,1);
});

for(const [label,change] of [
  ['職員マスタの集計対象解除',f=>{f.staff[1].aggregate=false;}],
  ['実績ログ削除',f=>{f.logs.length=0;}],
  ['実績ログ改変',f=>{f.logs[0][10]='変更';}]
]){
  test('Medium-01 評価途中の'+label+'で次の送信を停止',requiresReference,()=>{
    const f=monthlyFixture();
    const {ctx,prompts}=f;
    assert.equal(ctx.aggregateMonth(ym).events,1);
    ctx.readSummaryForMonth_=()=>f.staff.map(({name})=>({name,totalH:1}));
    const fetch=ctx.UrlFetchApp.fetch;
    ctx.UrlFetchApp.fetch=(...args)=>{const res=fetch(...args); change(f); return res;};
    assert.throws(()=>ctx.evaluateMonthlyProductivity(ym),/再集計/);
    assert.equal(prompts.length,1);
  });
}

for(const [code,attempt,label,change] of [
  [429,1,'予定削除',f=>{f.events.length=0;}],
  [503,2,'予定削除',f=>{f.events.length=0;}],
  [500,3,'予定変更',f=>{f.events[0].summary+='変更';}],
  [429,1,'集計対象解除',f=>{f.staff[0].aggregate=false;}],
  [503,1,'実績ログ削除',f=>{f.logs.length=0;}],
  [429,1,'登録管理変更',f=>{f.tables.登録管理[1][5]='CANCELLED';}]
]){
  test('High-01a HTTP '+code+' の再試行待ち中の'+label+'で再送停止',requiresReference,()=>{
    const f=monthlyFixture();
    const {ctx}=f;
    assert.equal(ctx.aggregateMonth(ym).events,1);
    let sent=0,waits=0;
    ctx.UrlFetchApp.fetch=()=>{
      sent++;
      return {getResponseCode:()=>code,getContentText:()=>''};
    };
    ctx.Utilities.sleep=()=>{if(++waits===attempt) change(f);};
    assert.throws(()=>ctx.continueMonthlyEvaluation(),/再集計/);
    assert.equal(sent,attempt);
    assert.equal(waits,attempt);
  });
}

test('High-01b 別職員の取得中に本人の予定が消えたら最終照合で停止',requiresReference,()=>{
  const {ctx,events,prompts,staff}=monthlyFixture();
  assert.equal(ctx.aggregateMonth(ym).events,1);
  const list=ctx.listCalendarEvents_;
  ctx.listCalendarEvents_=id=>{
    if(id===staff[1].calendarId) events.length=0;
    return list(id);
  };
  assert.throws(()=>ctx.evaluateMonthlyProductivity(ym),/カレンダー.*再集計/);
  assert.equal(prompts.length,0);
});

for(const [code,label,change,legacy] of [
  [429,'タイトル取消',f=>{f.events[0].summary='【取消】'+f.events[0].summary;}],
  [503,'予定削除',f=>{f.events[0].status='cancelled';}],
  [500,'登録管理取消',f=>{f.tables.登録管理[1][5]='CANCELLED';}],
  [429,'取得失敗',f=>{f.events.length=0;}],
  [503,'予定の版変更',f=>{f.events[0].etag+='changed';}],
  [0,'初回送信前の取消',f=>{f.events[0].status='cancelled';}],
  [503,'変更なし'],
  [429,'職員番号空欄の支援依頼',null,true]
]){
  test('High-01a 自動記載 '+(code?'HTTP '+code+' の待機中 ':'')+label,requiresReference,()=>{
    const f=monthlyFixture();
    const {ctx,events,staff,prompts}=f;
    const person=legacy?staff[1]:staff[0];
    if(legacy){
      person.staffId='';
      events.push({...events[0],id:'legacy',cal:person.calendarId,description:'',
        summary:'支援依頼',extendedProperties:{private:{yoReq:'support'}}});
    }
    const raw=structuredClone(events.at(-1));
    let writes=0,sent=0;
    const success=ctx.UrlFetchApp.fetch;
    const normalize=ctx.normalizeEvent_;
    Object.assign(ctx,{
      normalizeEvent_:(raw,tags)=>({...normalize(raw,tags),hasClient:true}),
      extractTitleWard_:()=>'',extractClientName_:()=>'demo',resolveClient_:()=>({status:'ok',client:{id:'demo'}}),
      hashText_:()=>'hash',buildAutoFillPrompt_:()=>({ok:true,text:'demo'}),
      validateAutoFillJudge_:()=>({ok:true,include:{},cautions:[]}),
      renderClientArea_:()=>'',toRfc3339_:()=>''
    });
    ctx.Calendar.Events.patch=()=>{writes++;};
    ctx.UrlFetchApp.fetch=(...args)=>{
      if(++sent===1 && code){
        return {getResponseCode:()=>code,getContentText:()=>''};
      }
      return success(...args);
    };
    ctx.Utilities.sleep=()=>{if(change) change(f);};
    if(!code) change(f);
    const stat={events:0,gemini:0,updated:0,fallback:0};
    const result=ctx.autoFillOne_(person,raw,{stat,now:new Date(0),tagIndex:{},full:true,
      gemini:{enabled:true,calls:0,max:3}});
    assert.equal(sent,change?(code?1:0):2);
    assert.equal(prompts.length,change?0:1);
    assert.equal(result,change?'skip':'updated');
    assert.equal(writes,change?0:1);
    assert.equal(stat.fallback,0);
  });
}

for(const [mode,evaluate] of [
  ['手動',ctx=>ctx.evaluateMonthlyProductivity(ym,{force:true})],
  ['継続',ctx=>ctx.continueMonthlyEvaluation()]
]){
  for(const [label,change] of [
    ['職員マスタ',f=>{f.staff[0].aggregate=false;}],
    ['実績ログ',f=>{f.logs[0][10]+='変更';}],
    ['登録管理',f=>{f.tables.登録管理[1][5]='CANCELLED';}],
    ['分析除外設定',f=>{f.tables.分析除外設定.push(['test','s0','TRUE']);}]
  ]){
    for(const retry of [false,true]){
      test('Medium-01 '+mode+'評価の'+(retry?'再送':'初回送信')+'前の本人照合中に'+label+'変更で停止',requiresReference,()=>{
        const f=monthlyFixture();
        const {ctx,staff}=f;
        assert.equal(ctx.aggregateMonth(ym).events,1);
        let sent=0,reads=0;
        const list=ctx.listCalendarEvents_;
        ctx.listCalendarEvents_=id=>{
          if(id===staff[0].calendarId && ++reads===(retry?4:2)) change(f);
          return list(id);
        };
        ctx.UrlFetchApp.fetch=()=>{
          sent++;
          return {getResponseCode:()=>429,getContentText:()=>''};
        };
        assert.throws(()=>evaluate(ctx),/再集計/);
        assert.equal(sent,retry?1:0);
      });
    }
  }
}

test('Medium-02 職員番号空欄の通常予定で内容・場所・支援記録の形式外文字列を集計・評価する',requiresReference,()=>{
  const {ctx,events,staff,prompts,logs}=monthlyFixture();
  staff[1].staffId='';
  const text='会議室 STF-A STF-2026 STF-20260230-001 STF-20261230-000 STF-20261230-01 XSTF-20261230-001 A-STF-20261230-001 STF-20261230-001X STF-20261230-001-A';
  events.push({id:'ordinary',cal:staff[1].calendarId,start:events[0].start,end:events[0].end,
    summary:text,location:text,description:text});
  ctx.readSummaryForMonth_=()=>[{name:'B',totalH:1}];
  assert.equal(ctx.aggregateMonth(ym).events,2);
  assert.deepEqual(Array.from(logs.find(r=>r[1]==='ordinary').slice(10)),[text,text,text]);
  ctx.evaluateMonthlyProductivity(ym);
  assert.deepEqual(prompts[0].map(r=>r.eventId),['ordinary']);
});

test('Medium-02 内容・場所・支援記録の未登録番号と登録済み予定の別番号で集計を止める',requiresReference,()=>{
  for(const field of ['summary','location','description']){
    const {ctx,events}=monthlyFixture();
    events.push({id:'ordinary',cal:events[0].cal,start:events[0].start,end:events[0].end,
      summary:'通常予定',[field]:'参照（STF-20261230-1000）'});
    assert.throws(()=>ctx.aggregateMonth(ym),/実績ログと登録管理/);
  }
  const {ctx,events}=monthlyFixture();
  events[0].location='STF-20261230-999';
  assert.throws(()=>ctx.aggregateMonth(ym),/実績ログと登録管理/);
});

test('Medium-02 正式な受付欄を優先し、複数欄の不一致を拒否して形式外の欄は無視する',requiresReference,()=>{
  const {ctx,events,staff}=monthlyFixture();
  const job=ctx.staffJobContext_(true);
  const eventId=events[0].id;
  const receipt=job.lookup({id:eventId}).receiptNo;
  const other='STF-20261230-10000';
  const check=(content,record,id=eventId)=>ctx.staffCheckLog_(job,staff,[{eventId:id,staff:'A',content,record}]);
  check(receipt,'');
  for(const colon of ['：',':']){
    check(other,'備考\n受付'+colon+receipt);
    assert.throws(()=>check(receipt,'受付'+colon+other),/実績ログと登録管理/);
    assert.throws(()=>check('','受付：'+receipt+'\n受付'+colon+other),/実績ログと登録管理/);
    check('','受付'+colon+'STF-20261230-01','ordinary');
    assert.throws(()=>check('','受付'+colon+'STF-20261230-001','ordinary'),/実績ログと登録管理/);
    assert.throws(()=>check(other,'受付'+colon+'STF-A','ordinary'),/実績ログと登録管理/);
  }
});
