const test = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const fs = require('node:fs');
const setup = require('./mock');
const core = require('../../staff-schedule/core');
const status = 'staffSubmissionStatus', cancel = 'staffCancelSchedule', check = 'staffCheckSchedule';
test('既定時間・終了時刻・8業務の追加項目',()=>{
  assert.deepEqual(Object.values(core.types).map(t=>t[0]),[60,180,120,120,120,90,180,60]);
  assert.equal(core.finish('09:45',30),'10:15');
  assert.equal(core.finish('23:45',15),'');
  for(const [workType,[,main]] of Object.entries(core.types)){
    const {call,events}=setup();
    if(main.length) assert.equal(call(check,{workType}).error,'DETAIL');
    const details=Object.fromEntries(main.map(k=>[k,'架空の入力']));
    assert.equal(call(undefined,{workType,details}).status,'REGISTERED');
    for(const k of main) assert.ok(events[0].description.includes(k+'：架空の入力'));
  }
});
test('台帳の住所・確定タイトル・3段説明・非公開情報',()=>{
  const {call,events,alerts,base}=setup();
  assert.match(call(undefined,{place:'偽'}).receiptNo,/^STF-\d{8}-001$/);
  const e=events[0], m=e.extendedProperties.private;
  assert.equal(e.summary,'[訪問] 利用者A（架空区）');
  assert.equal(e.location,'架空住所');
  assert.match(e.description,/^========== 支援記録エリア ==========\n\n========== 入力エリア ==========.*利用者ID：demo.*受付：STF-.*自動記載エリア/s);
  assert.equal(e.description.split('========== 支援記録エリア ==========').length, 2);
  assert.deepEqual([m.source,m.submissionId,m.staffId,m.clientId,m.workType,m.provisional,m.force],
    ['staff-schedule-form',base.submissionId,'s0','demo','訪問','false','false']);
  assert.equal(alerts.length,0);
});
test('日付、時間、台帳、場所の検証',()=>{
  const {call,clients,events}=setup();
  for(const p of [{date:'2027-02-29'},{start:'11:00'},{end:'00:00'},{end:'24:00'},
    {clientId:''},{clientId:'missing'},{workType:'constructor'},{placeType:'その他'}])
    assert.ok(call(undefined,p).error);
  clients[0].status='解約';
  assert.equal(call().error,'CLIENT');
  clients[0].status='';
  clients[0].address='';
  assert.equal(call().error,'PLACE');
  assert.equal(events.length,0);
  assert.equal(call(undefined,{place:'入力住所'}).status,'REGISTERED');
});
test('本人認証・台帳検索・回数制限',()=>{
  const {call,props}=setup();
  props.STAFF_SCHEDULE_PER_MINUTE='2';
  assert.equal(call('staffWhoami',{staffId:'unknown'}).error,'AUTH');
  assert.equal(call('staffWhoami').staffName,'職員A');
  assert.equal(call('staffSearchClients',{query:'利用者'}).clients.length,1);
  assert.equal(call().error,'RATE');
});
for(const [label,i,v] of [['無効',5,'FALSE'],['期限切れ',6,'2000-01-01T00:00:00Z'],['権限なし',7,'FALSE'],
  ['ID重複',1,'s1'],['カレンダー重複',3,'mock1'],['環境混在',0,'prod']])
  test(label,()=>{const {auth,call,events}=setup();auth[1][i]=v;assert.ok(call().error);assert.equal(events.length,0);});
test('停止・環境・中継認証',()=>{
  const {call,props,ctx,base}=setup();
  assert.equal(call(undefined,{env:'prod'}).error,'ENV');
  assert.throws(()=>ctx.staffDispatch_({request:base}),/AUTH/);
  const envelope={request:base,credential:props.STAFF_SCHEDULE_RELAY_SECRET,env:'prod'};
  assert.throws(()=>ctx.staffDispatch_(envelope),/ENV/);
  props.STAFF_SCHEDULE_ENABLED='false';
  assert.equal(call().error,'STOPPED');
  assert.throws(()=>ctx.staffDispatch_({...envelope,env:'test'}),/STOPPED/);
});
test('同姓同名でも本人限定・なりすまし拒否',()=>{
  const {call,keys,events}=setup();
  for(const k of ['key','staffName','calendarId','force','provisional','recurrence'])
    assert.equal(call(undefined,{[k]:true}).error,'FORBIDDEN');
  call();
  for(const action of [undefined,cancel,status]) assert.equal(call(action,{staffId:'s1'}).error,'FORBIDDEN');
  assert.equal(call(undefined,{staffId:'s1',submissionId:randomUUID()}).status,'REGISTERED');
  assert.deepEqual(events.map(e=>e.cal),['mock0','mock1']);
  events[0].extendedProperties.private.staffId='s1';
  assert.equal(call(cancel).error,'MISMATCH');
});
test('ロック・再送・結果照会・同一IDの変更拒否',()=>{
  const {call,events,tables,lock}=setup();
  lock.tryLock();
  assert.equal(call().error,'BUSY');
  lock.releaseLock();
  const result=call();
  assert.equal(result.status,'REGISTERED');
  assert.deepEqual(call(),result);
  assert.deepEqual(call(status),result);
  assert.equal(call(undefined,{start:'09:00'}).error,'CHANGED');
  assert.equal(events.length,1);
  assert.equal(tables.登録管理.length,2);
});
test('書込直後の応答喪失を復旧',()=>{
  const {call,Events,alerts,events,tables}=setup();
  const insert=Events.insert;
  Events.insert=(...args)=>{insert(...args);throw new Error();};
  assert.equal(call().error,'UNKNOWN');
  assert.equal(tables.登録管理[1][5],'FAILED');
  assert.equal(call(status).status,'REGISTERED');
  assert.equal(call().status,'REGISTERED');
  assert.equal(events.length,1);
  assert.ok(alerts.length);
});
for(const [start,end,blocked] of [['10:00','11:00',true],['09:30','10:30',true],['10:30','11:30',true],
  ['09:00','12:00',true],['10:10','10:20',true],['09:00','10:00',false],['11:00','12:00',false]])
  test('重複判定 '+start+'〜'+end,()=>{
    const {call,events}=setup();
    const t=time=>({dateTime:'2027-01-15T'+time+':00+09:00'});
    events.push({cal:'mock0',summary:'【取消】',start:t('10:00'),end:t('11:00')}, {cal:'mock0',start:t(start),end:t(end)});
    for(const action of [check,undefined]) assert.equal(call(action).error,blocked?'OVERLAP':undefined);
    assert.equal(events.length,blocked?2:3);
  });
test('確認後に入った終日不在・ブロック・取消',()=>{
  const {call,events}=setup();
  assert.ok(call(check).summary);
  const e={cal:'mock0',start:{date:'2027-01-15'},end:{date:'2027-01-16'},summary:'不在'};
  events.push(e);
  assert.equal(call().error,'OVERLAP');
  e.summary='ブロック';
  assert.equal(call().error,'OVERLAP');
  e.summary='【取消】不在';
  assert.equal(call().status,'REGISTERED');
});
test('勤務外の警告・登録許可',()=>{
  for(const p of [{start:'08:00'},{end:'19:00'},{date:'2027-01-16'}]){
    const {call}=setup();
    for(const action of [check,undefined,status]){
      const r=call(action,p);
      assert.ok(r.warning && r.message.includes('勤務時間外'));
      if(action!==check) assert.equal(r.status,'REGISTERED');
    }
  }
});
test('取消を保持・再取消・通常集計から除外・同時間帯を解放',()=>{
  const {call,events,tables,include}=setup();
  call();
  assert.ok(include());
  assert.equal(call(cancel).status,'CANCELLED');
  assert.equal(call(cancel).status,'CANCELLED');
  assert.equal(call().status,'CANCELLED');
  assert.equal(events[0].summary,'【取消】[訪問] 利用者A（架空区）');
  assert.equal(tables.登録管理[1][5],'CANCELLED');
  assert.equal(include(),false);
  assert.equal(call(undefined,{submissionId:randomUUID()}).status,'REGISTERED');
  assert.equal(events.length,2);
});
test('分析除外は登録権限に影響しない',()=>{
  const {call,tables,include}=setup();
  tables.分析除外設定.push(['test','s0','TRUE']);
  assert.equal(call().status,'REGISTERED');
  assert.equal(include(),false);
  tables.分析除外設定[1][2]='FALSE';
  assert.equal(include(),true);
  assert.equal(include('CANCELLED'),false);
});
test('公開ファイルに接続先・認証値・実名などを直書きしない',()=>{
  for(const dir of ['staff-schedule','gas/staff-schedule-relay','gas/staff-schedule-gyomu','gas/staff-schedule-gyomu-test','tests/staff-schedule']){
    for(const file of fs.readdirSync(dir).filter(f=>!f.includes('.local.'))){
      const src=fs.readFileSync(dir+'/'+file,'utf8');
      const urlChecked = dir==='staff-schedule' && file==='config.js'
        ? src.replace(/https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec/g,'https://example.invalid') : src;
      assert.doesNotMatch(urlChecked,/https?:\/\/(?!example\.invalid)|@(?:group\.calendar\.|gmail\.)|AIza[\w-]{30}|[a-f0-9]{64}|(?:key|secret|token|calendarId)\s*[:=]\s*['"][^'"]{8,}/i);
      assert.doesNotMatch(src,/(?:staffName|職員名)\s*[:=：]\s*['"]?(?!職員[A-Z])[一-龥]{2,}/);
      // テスト専用の分析除外確認で元から使う固定の出力文だけを1回許可する。
      const checked=dir==='gas/staff-schedule-gyomu-test' && file==='StaffScheduleDirectTest.gs'
        ? src.replace(/^  console\.log\('分析除外の職員ID: ' \+ JSON\.stringify\(ids\)\);$/m,'') : src;
      assert.doesNotMatch(checked,/console\.|Logger\./);
    }
  }
});
test('シート更新失敗後の PROCESSING を同じ予定IDで復旧',()=>{
  const {call,ctx,tables,events}=setup();
  const table=ctx.staffTable_;
  let fail=true;
  ctx.staffTable_=(...args)=>{
    const t=table(...args), save=t.save;
    t.save=row=>{
      if(fail && row.status==='REGISTERED') throw new Error();
      save(row);
    };
    return t;
  };
  assert.equal(call().error,'UNKNOWN');
  assert.equal(tables.登録管理[1][5],'PROCESSING');
  fail=false;
  assert.equal(call(status).status,'REGISTERED');
  assert.equal(tables.登録管理[1][5],'REGISTERED');
  assert.equal(events.length,1);
});
test('プロパティの分析除外と取消タイトルを独立判定',()=>{
  const {call,include,props,events}=setup();
  props.STAFF_SCHEDULE_ANALYTICS_EXCLUDED=JSON.stringify(['s0']);
  assert.equal(call().status,'REGISTERED');
  assert.equal(include(),false);
  props.STAFF_SCHEDULE_ANALYTICS_EXCLUDED='[]';
  assert.equal(include(),true);
  events[0].summary='【取消】'+events[0].summary;
  assert.equal(include(),false);
  assert.equal(call(status).status,'CANCELLED');
  call(cancel);
  assert.equal(events[0].summary.match(/【取消】/g).length,1);
});
test('無効化（enabled=FALSE）した職員は照会不可・再有効化で照会可',()=>{
  const {call,auth,base}=setup();
  call();
  auth[1][5]='FALSE';
  assert.equal(call(status,{staffId:base.staffId}).error,'AUTH');
  auth[1][5]='TRUE';
  assert.equal(call(status,{staffId:base.staffId}).status,'REGISTERED');
});
test('共通項目はサーバーで確定し強制登録しない',()=>{
  const {base,clients}=setup();
  const data=core.payload({...base,force:true,provisional:true},clients[0],{staffId:'s0',env:'test'},'STF');
  assert.equal(data.provisional,false);
  assert.equal(data.force,false);
  assert.equal(data.businessTag,'訪問');
  assert.equal(data.estimatedDurationMin,60);
  assert.equal(data.test,true);
  assert.equal('key' in data,false);
});

for (const name of ['STAFF_TEST_ALLOWED_CALENDAR_IDS','STAFF_TEST_ALLOWED_STAFF_IDS']) {
  test('H-02 '+name+' 未設定・不正・対象外は参照前に拒否',()=>{
    const {props,call,events}=setup();
    for (const value of [undefined,'[]','bad','["other"]']) {
      props[name]=value;
      assert.ok(call('staffWhoami').error);
      assert.ok(call('staffSearchClients',{query:'利用者'}).error);
      assert.ok(call().error);
    }
    assert.equal(events.length,0);
  });
}
test('H-02 テスト台帳がない場合と環境混在時に本番へ接続しない',()=>{
  const {ctx,props,clients,call}=setup();
  let reads=0;
  ctx.getRepository_=()=>{reads++;throw new Error();};
  assert.equal(call(check).summary.location,'架空住所');
  clients[0].env='prod';
  assert.equal(call('staffGetClientDetail').error,'CONFIG');
  props.STAFF_TEST_CLIENT_SHEET_ID='';
  assert.equal(call('staffSearchClients',{query:'利用者'}).error,'CONFIG');
  assert.equal(call().error,'CONFIG');
  assert.equal(reads,0);
});
test('H-03 複数日終日の透明な休暇・設定語・業務予定とメモを区別',()=>{
  const {events,call,props}=setup();
  const e={cal:'mock0',start:{date:'2027-01-13'},end:{date:'2027-01-16'},transparency:'transparent'};
  events.push(e);
  for (e.summary of '不在 ブロック 休み 有給 休暇 公休 年休 休業 欠勤 代休 特休 振休 産休 育休 介護休 慶弔 [訪問]'.split(' '))
    assert.equal(call(check).error,'OVERLAP',e.summary);
  props.STAFF_ABSENCE_KEYWORDS='研修|出張';
  e.summary='出張中';
  assert.equal(call().error,'OVERLAP');
  e.summary='メモ';
  assert.ok(call(check).summary);
  e.extendedProperties={private:{yoReq:'demo'}};
  assert.equal(call(check).error,'OVERLAP');
  e.summary='【取消】出張';
  assert.ok(call(check).summary);
});
test('H-04 集計・評価だけ除外し、取消は全経路から除外',()=>{
  const {call,events,book,ctx,tables}=setup();
  tables.分析除外設定.push(['test','s0','TRUE']);
  assert.equal(call().status,'REGISTERED');
  const args=[book,'test','s0'];
  const pipeline=()=>[
    ctx.staffFilterAnalyticsEvents_(...args,events).length,
    ctx.staffShouldAutoFillEvent_(...args,events[0]),
    ctx.staffShouldWritebackEvent_(...args,events[0])
  ];
  assert.deepEqual(pipeline(),[0,true,true]);
  tables.分析除外設定[1][2]='FALSE';
  assert.deepEqual(pipeline(),[1,true,true]);
  call(cancel);
  assert.deepEqual(pipeline(),[0,false,false]);
  assert.equal(ctx.staffFilterAnalyticsEvents_(...args,[{}, {summary:'【取消】'}, {status:'cancelled'}]).length,1);
});
test('H-05 本人限定の一覧・未確認時は別IDでの同内容登録も抑止',()=>{
  const {call,keys,Events,base}=setup();
  let attempts=0;
  Events.insert=()=>{attempts++;throw new Error();};
  assert.equal(call().error,'UNKNOWN');
  assert.equal(call(undefined,{submissionId:randomUUID()}).submissionId,base.submissionId);
  assert.equal(attempts,1);
  const list='staffListMySubmissions';
  assert.deepEqual(call(list,{staffId:'s1'}).submissions,[]);
  assert.equal(call(list,{staffId:'unknown'}).error,'AUTH');
  const [r]=call(list).submissions;
  assert.deepEqual(Object.keys(r).sort(),['receiptNo','status','submissionId']);
  assert.equal(r.status,'FAILED');
});
test('H-06 中継は許可ホストのHTTPSのみ転送',()=>{
  const {call,ctx,props}=setup();
  let sent=0;
  ctx.UrlFetchApp.fetch=()=>{sent++;throw new Error();};
  const url=props.STAFF_SCHEDULE_GYOMU_URL;
  for (const bad of [url+'.other',url+'@other',url+':80',url+'/?',url+'/#',url.replace('https','http'),url+'\\@other']) {
    props.STAFF_SCHEDULE_GYOMU_URL=bad;
    assert.equal(call(check).error,'CONFIG');
  }
  props.STAFF_SCHEDULE_GYOMU_URL=url;
  props.STAFF_ALLOWED_HOSTS='';
  assert.equal(call(check).error,'CONFIG');
  assert.equal(sent,0);
});
test('M-01 受診同行は入力順に依存せず迎え・病院・送りの順',()=>{
  const {call,events}=setup();
  call(undefined,{workType:'受診同行',details:{病院名:'病院',お迎え先:'自宅',送り先:'施設'}});
  assert.match(events[0].description,/行程：開始 10:00 → 自宅 → 病院 → 施設/);
});
test('M-02 手動取消を照会のみで修復し、受付不一致なら更新しない',()=>{
  const {call,events,tables}=setup();
  const result=call(), e=events[0], m=e.extendedProperties.private;
  e.summary='【取消】手編集';
  m.yoReq='other';
  assert.equal(call(status).error,'MISMATCH');
  assert.equal(e.transparency,undefined);
  m.yoReq=result.receiptNo;
  assert.equal(call(status).status,'CANCELLED');
  assert.equal(e.transparency,'transparent');
  assert.equal(e.extendedProperties.private.yoStatus,'CANCELLED');
  assert.equal(tables.登録管理[1][5],'CANCELLED');
});
test('M-02 修復失敗は要確認とし次回照会で復旧',()=>{
  const {call,events,Events,tables}=setup();
  call();
  events[0].summary='【取消】';
  const patch=Events.patch;
  Events.patch=()=>{throw new Error();};
  assert.equal(call(status).status,'FAILED');
  assert.equal(tables.登録管理[1][9],'CANCEL_PENDING');
  Events.patch=patch;
  assert.equal(call(status).status,'CANCELLED');
});
test('M-03 412後は最新タイトル・本文・非公開項目を維持',()=>{
  const {call,events,Events}=setup();
  call();
  Events.concurrentEdit=e=>{
    e.summary='手修正';
    e.description='追記';
    e.extendedProperties.private.memo='保持';
  };
  assert.equal(call(cancel).status,'CANCELLED');
  assert.equal(events[0].summary,'【取消】手修正');
  assert.equal(events[0].description,'追記');
  assert.equal(events[0].extendedProperties.private.memo,'保持');
});
test('M-03 競合後に本人情報が変われば更新を拒否',()=>{
  const {call,events,Events}=setup();
  call();
  Events.concurrentEdit=e=>e.extendedProperties.private.staffId='s1';
  assert.equal(call(cancel).error,'MISMATCH');
  assert.equal(events[0].transparency,undefined);
});
test('M-04 登録行の予定ID・受付番号をそれぞれ照合',()=>{
  const {call,events,book,ctx}=setup();
  call();
  const row=ctx.staffTable_(book,'登録管理','test').rows[0];
  for(const field of ['eventId','receiptNo'])
    assert.equal(ctx.staffIncludeInAnalytics_(book,'test','s0',events[0],{...row,[field]:'other'}),false);
});
test('M-05 台帳参照はロック外、取得中の失効は再認証で拒否',()=>{
  const {ctx,call,lock,auth,events}=setup();
  const find=ctx.staffClients_;
  let outside=false;
  ctx.staffClients_=(...args)=>{
    outside=lock.tryLock();
    if(outside) lock.releaseLock();
    auth[1][5]='FALSE';
    return find(...args);
  };
  assert.equal(call(check).error,'AUTH');
  assert.ok(outside);
  assert.equal(events.length,0);
});
test('M-06 通知例外・重複集約・メール本文の最小化',()=>{
  const {ctx,props,call}=setup();
  ctx.UrlFetchApp.fetch=()=>{throw new Error('架空住所');};
  ctx.staffRelayAlert_=()=>{throw new Error();};
  assert.equal(call(check).error,'UNKNOWN');
  ctx.staffRelayAlert_=undefined;
  props.STAFF_ALERT_EMAIL='admin@example.invalid';
  const mails=[];
  ctx.MailApp={sendEmail:(...args)=>mails.push(args)};
  for(let i=0;i<2;i++) assert.equal(call(check).error,'UNKNOWN');
  assert.equal(mails.length,1);
  assert.equal(mails[0][2],'UPSTREAM');
  ctx.staffScheduleAdminAlert_=undefined;
  ctx.staffAlert_('CONFIG');
  ctx.staffAlert_('CONFIG');
  assert.equal(mails.length,2);
  assert.equal(mails[1][2],'CONFIG');
});
test('M-07 事前確認の省略・勤務条件の変更は登録前に拒否',()=>{
  const {call,auth,events}=setup();
  assert.equal(call(undefined,{confirmation:''}).error,'CHANGED');
  const {confirmation}=call(check);
  auth[1][9]='10:30';
  assert.equal(call(undefined,{confirmation}).error,'CHANGED');
  assert.equal(events.length,0);
});
test('M-08 住所は認証後の選択詳細だけに返す',()=>{
  const {call,clients}=setup();
  clients[0].facility='施設住所';
  const [candidate]=call('staffSearchClients',{query:'利用者'}).clients;
  assert.deepEqual(Object.keys(candidate).sort(),['area','id','name']);
  assert.equal(call('staffGetClientDetail',{staffId:'unknown'}).error,'AUTH');
  assert.equal(call('staffGetClientDetail').client.address,'架空住所');
});
test('M-09 東京の日付境界と終日の排他的な終了日',()=>{
  const {ctx,events,call}=setup();
  const format=t=>ctx.Utilities.formatDate(new Date(t),'Asia/Tokyo','yyyyMMdd');
  assert.equal(format('2026-12-31T14:59:59Z'),'20261231');
  assert.equal(format('2026-12-31T15:00:00Z'),'20270101');
  events.push({cal:'mock0',summary:'休暇',start:{date:'2027-01-12'},end:{date:'2027-01-15'}});
  assert.ok(call(check).summary);
});
test('M-05 登録済みIDは台帳変更後も冪等、別IDは再検証',()=>{
  const {call,clients,events}=setup();
  const registered=call();
  clients[0].status='解約';
  assert.deepEqual(call(undefined,{confirmation:''}),registered);
  assert.equal(call(undefined,{submissionId:randomUUID()}).error,'CLIENT');
  assert.equal(events.length,1);
});
test('M-06 照会失敗はロック解放後に単一区分で通知',()=>{
  const {call,ctx,lock,events}=setup();
  call();
  events.length=0;
  const alerts=[];
  ctx.staffScheduleAdminAlert_=code=>{
    if (lock.tryLock()) {
      alerts.push(code);
      lock.releaseLock();
    }
  };
  assert.equal(call(status).error,'UNKNOWN');
  assert.equal(call(status).error,'UNKNOWN');
  assert.deepEqual(alerts,['LOOKUP']);
});
test('M-09 モックの検索範囲外と境界上の予定はページング前に除外',()=>{
  const {events,Events,lock}=setup();
  const t=h=>({dateTime:'2027-01-15T'+h+':00:00+09:00'});
  for(const [start,end] of [['09','10'],['10','11'],['11','12']])
    events.push({cal:'mock0',start:t(start),end:t(end)});
  lock.tryLock();
  try {
    const page=Events.list('mock0',{singleEvents:true,timeMin:t('10').dateTime,timeMax:t('11').dateTime});
    assert.deepEqual(page.items,[events[1]]);
    assert.equal(page.nextPageToken,undefined);
  } finally { lock.releaseLock(); }
});

test('R2-H-01 確定場所と正規化した詳細で未解決の受付を再利用',()=>{
  const {call,Events,base}=setup();
  const original={area:' 区 ',place:'旧住所',details:{備考:'',訪問目的:' 確認 '}};
  const content=call(check,original).contentId;
  let attempts=0;
  Events.insert=()=>{attempts++;throw new Error();};
  assert.equal(call(undefined,original).error,'UNKNOWN');
  for(const details of [{訪問目的:'確認',備考:' '},{訪問目的:'確認'}]){
    const patch={submissionId:randomUUID(),area:'区',place:'別入力',details};
    assert.equal(call(check,patch).submissionId,base.submissionId);
    assert.equal(call(undefined,patch).submissionId,base.submissionId);
  }
  assert.equal(attempts,1);
  assert.notEqual(call(check,{...original,details:{備考:'別件'}}).contentId,content);
});

test('R2-H-02 利用者IDの欠落・片側変更・両側変更・登録行変更は全経路で除外',()=>{
  const {call,ctx,events,book,tables,base}=setup();
  call();
  const event=events[0], meta=event.extendedProperties.private;
  const [header,row]=tables.登録管理, col=header.indexOf('clientId');
  const id=base.clientId;
  assert.equal(row[col],id);
  for(const [clientId,yoCid,saved] of [[undefined,id,id],[id,undefined,id],['別',id,id],
      ['別','別',id],[id,id,''],[id,id,'別'],['','','']]){
    Object.assign(meta,{clientId,yoCid});
    row[col]=saved;
    for(const fn of [ctx.staffShouldAutoFillEvent_,ctx.staffShouldWritebackEvent_])
      assert.equal(fn(book,'test','s0',event),false);
    assert.equal(ctx.staffFilterAnalyticsEvents_(book,'test','s0',events).length,0);
  }
});

test('R2-M-01 手動取消の修復中に412が続いても再開済みなら再取消しない',()=>{
  const {call,Events,events}=setup();
  call();
  events[0].summary='【取消】修正前';
  const patch=Events.patch;
  let attempts=0;
  Events.patch=(...args)=>{
    attempts++;
    Events.concurrentEdit=e=>e.summary=attempts===1?'【取消】変更':'再開';
    return patch(...args);
  };
  assert.equal(call(status).status,'REGISTERED');
  assert.equal(attempts,2);
  assert.equal(events[0].summary,'再開');
  assert.equal(events[0].transparency,undefined);
});

for(const action of ['staffSearchClients','staffGetClientDetail']){
  test('R2-M-02 '+action+' 台帳取得中の権限失効で応答を拒否',()=>{
    const {ctx,call,auth,lock}=setup();
    const find=ctx.staffClients_;
    ctx.staffClients_=(...args)=>{
      assert.ok(lock.tryLock());
      lock.releaseLock();
      const result=find(...args);
      auth[1][7]='FALSE';
      return result;
    };
    assert.deepEqual(call(action,{query:'利用者'}),{error:'AUTH'});
  });
}

test('R2-M-03 入力元を省略しても確認後の台帳空欄化を検出',()=>{
  const {call,clients,events}=setup();
  const place=clients[0].address;
  const {confirmation}=call(check,{place});
  clients[0].address='';
  assert.equal(call(undefined,{place,confirmation}).error,'CHANGED');
  assert.equal(events.length,0);
  assert.equal(call(undefined,{place,placeSource:'manual'}).status,'REGISTERED');
});

test('R2-M-04 本人が辞退済みなら休暇・業務予定も除外',()=>{
  const {events,call}=setup();
  const invite={cal:'mock0',start:{date:'2027-01-15'},end:{date:'2027-01-16'},
    attendees:[{self:true,responseStatus:'declined'}]};
  events.push({...invite,summary:'研修休暇'},{...invite,summary:'[訪問] 研修'});
  assert.ok(call(check).confirmation);
  invite.attendees[0].self=false;
  assert.equal(call(check).error,'OVERLAP');
});

test('R2-M-05 許可された301/302/303のみ本文なしGETで取得し各段で検証',()=>{
  for(const code of [301,302,303,307,308]){
    const {ctx,props,call}=setup(), sent=[];
    props.STAFF_ALLOWED_REDIRECT_HOSTS='example.invalid.response';
    const url=props.STAFF_SCHEDULE_GYOMU_URL+'.response/result?q=1';
    ctx.UrlFetchApp.fetch=(target,opts)=>{
      sent.push({target,opts});
      return sent.length===1 ? {getResponseCode:()=>code,getHeaders:()=>({Location:url})}
        : {getResponseCode:()=>200,getContentText:()=>'{"ok":true}'};
    };
    const result=call(check);
    assert.ok(sent.every(r=>r.opts.followRedirects===false));
    if(code>=307){
      assert.equal(sent.length,1);
      assert.equal(result.error,'UNKNOWN');
    } else {
      assert.equal(result.ok,true);
      assert.equal(sent.length,2);
      assert.equal(sent[1].target,url);
      assert.equal(sent[1].opts.method,'get');
      assert.ok(!('payload' in sent[1].opts));
    }
  }
});
test('R2-M-05 許可先からさらに未許可ホストへは追従しない',()=>{
  const {ctx,call,props}=setup();
  let count=0;
  ctx.UrlFetchApp.fetch=()=>{
    count++;
    return {getResponseCode:()=>302,getHeaders:()=>({location:props.STAFF_SCHEDULE_GYOMU_URL+(count===1?'/ok':'.other')})};
  };
  assert.equal(call(check).error,'UNKNOWN');
  assert.equal(count,2);
});

for(const [name,hook] of [['staffAlert_','staffScheduleAdminAlert_'],['staffRelayNotify_','staffRelayAlert_']]){
  test('R2-L-01 '+name+' 時刻確認と予約のみロックし送信中の再入も集約',()=>{
    const {ctx,props,lock}=setup();
    const states=[],sent=[];
    const unlocked=()=>{
      const ok=lock.tryLock();
      if(ok) lock.releaseLock();
      return ok;
    };
    const id=name+'.TEST';
    ctx.PropertiesService.getScriptProperties=()=>({
      getProperty(k){if(k===id) states.push(unlocked());return props[k];},
      setProperty(k,v){states.push(unlocked());props[k]=v;}
    });
    ctx[hook]=code=>{
      sent.push(unlocked());
      if(sent.length===1) ctx[name](code);
    };
    ctx[name]('TEST');
    assert.deepEqual(sent,[true]);
    assert.deepEqual(states,[false,false,false]);
    props[id]=String(Date.now()-300001);
    ctx[name]('TEST');
    assert.deepEqual(sent,[true,true]);
  });
}

test('R3-H-01 登録管理の各識別子で特定した不完全な予定を全経路で拒否し、通常予定は許可',()=>{
  const {call,ctx,events,book,tables}=setup();
  assert.equal(call().status,'REGISTERED');
  const args=[book,'test','s0'], event=events[0], meta=event.extendedProperties.private;
  function verify(e,expected) {
    assert.equal(ctx.staffFilterAnalyticsEvents_(...args,[e]).length,Number(expected));
    assert.equal(ctx.staffShouldAutoFillEvent_(...args,e),expected);
    assert.equal(ctx.staffShouldWritebackEvent_(...args,e),expected);
  }
  verify(event,true);
  verify({id:event.id},false);
  verify({id:'other',extendedProperties:{private:{yoReq:meta.yoReq}}},false);
  verify({extendedProperties:{private:{submissionId:meta.submissionId}}},false);
  for(const field of ['source','yoSource','submissionId','clientId','yoCid','yoStaffId','yoStatus']){
    for(const value of [undefined,'other'])
      verify({...event,extendedProperties:{private:{...meta,[field]:value}}},false);
  }
  verify({id:'legacy',extendedProperties:{private:{yoReq:'legacy-receipt'}}},true);
  const [header,row]=tables.登録管理;
  for(const key of ['eventId','receiptNo','submissionId']){
    tables.登録管理.push(header.map((name,i)=>name==='env'||name===key ? row[i] : ''));
    verify(event,false);
    verify({},true);
    tables.登録管理.pop();
  }
});

test('名前選択: staffListStaff は有効職員の staffId と staffName のみ返し、無効・期限切れ・権限なしを除外',()=>{
  const {call,auth,props}=setup();
  auth[1][4]=''; // keyHash 空でも利用可
  auth[2][5]='FALSE'; // s1 無効
  const listed = call('staffListStaff');
  assert.deepEqual(listed,{staff:[{staffId:'s0',staffName:'職員A'}]});
  assert.deepEqual(Object.keys(listed.staff[0]).sort(),['staffId','staffName']);
  assert.equal(call('staffWhoami',{staffId:'s0'}).staffName,'職員A');
  assert.equal(call('staffWhoami',{staffId:'s1'}).error,'AUTH');
  assert.equal(call('staffWhoami',{staffId:'unknown'}).error,'AUTH');
  assert.equal(call('staffListStaff',{staffId:'s0'}).error,'FORBIDDEN');
  props.STAFF_SCHEDULE_ENABLED='false';
  assert.equal(call('staffListStaff').error,'STOPPED');
});
