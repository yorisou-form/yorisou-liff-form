
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const setup=require('./mock');
const browser=require('../../staff-schedule/core.js');

const candidates=[
  '/workspace/staff-schedule-prod-backup/2026-12-31/fast-lists-before/gyomu/',
  '/workspace/codex-consult/yorisou-calendar-ops/deploy-prod/gyomu/'
];
const reference=candidates.find(d=>fs.existsSync(d+'Code.js'));
const read=(d,f)=>fs.readFileSync(d+f,'utf8');

function extractFunction(src,name){
  const start=src.indexOf('function '+name+'(');
  assert.ok(start>=0,name);
  const one=src.slice(start,src.indexOf('\n',start));
  if(/}\s*$/.test(one))return one;
  const end=src.indexOf('\n}',start);
  assert.ok(end>start,name);
  return src.slice(start,end+2);
}
function loadReaders(){
  const ctx=vm.createContext({});
  const code=read(reference,'Code.js');
  const a=code.indexOf("var INPUT_LINE_RE_");
  const split=code.indexOf('function splitDescription_');
  assert.ok(a>=0&&split>a);
  vm.runInContext(code.slice(a,code.indexOf('\n}',split)+2)+'\n'+extractFunction(code,'composeDescription_'),ctx);
  ctx.APP={INPUT_SEPARATOR:'========== 入力エリア ==========',
    SEPARATOR:'========== 自動記載エリア（編集しないでください） ==========',
    RECORD_SEPARATOR:'========== 支援記録エリア =========='};
  const area=read(reference,'AreaOptimizer.js');
  const wards=/var KITAKYUSHU_WARDS_\s*=\s*\[[^\]]*\];/.exec(area)[0];
  const outside=/var OUTSIDE_AREA_\s*=[^\n]+/.exec(area)[0];
  vm.runInContext([wards,outside,extractFunction(area,'detectArea_'),extractFunction(area,'normalizeArea_')].join('\n'),ctx);
  const repo=read(reference,'DataRepository.js');
  vm.runInContext(['extractTitleWard_','extractClientIdHint_','titleWard_'].map(n=>extractFunction(repo,n)).join('\n'),ctx);
  const af=read(reference,'AutoFill.js');
  vm.runInContext(/var AF_INPUT_SKIP_RE_\s*=[^\n]+/.exec(af)[0]+'\n'+extractFunction(af,'buildAutoFillPrompt_'),ctx);
  Object.assign(ctx,{
    makeEventMasker_:()=>({mask:s=>s,leaks:()=>false}),
    truncate_:s=>s,AF_TEXT_MAX_:10000
  });
  // この後に登録済みの GAS 側へ、同じ説明欄の分割処理を渡せるように返す。
  return ctx;
}

const values=['','門司区','小倉北区','小倉南区','若松区','八幡東区','八幡西区','戸畑区','架空町','その他'];
for(const value of values){
  for(const unpaid of [false,true]){
    test('サーバー・後続処理：エリア「'+(value||'空欄')+'」'+(unpaid?'・無償':'・チェックなし'),()=>{
      const g=setup();
      Object.assign(g.clients[0],{name:'テスト 花子',area:'戸畑区'});
      const details=unpaid?{'有償・無償':'無償'}:{};
      const client=g.clients[0];
      const p={...g.base,area:value,details};
      const normalized=browser.normalize(p,client);
      assert.equal(normalized.area,value);
      const checked=g.call('staffCheckSchedule',{area:value,details});
      assert.ok(checked.confirmation,JSON.stringify(checked));
      const result=g.call('staffRegisterSchedule',{area:value,details,confirmation:checked.confirmation});
      assert.equal(result.status,'REGISTERED',JSON.stringify(result));
      const e=g.events[0];
      assert.equal(e.summary,'[訪問] テスト 花子（戸畑区）');
      assert.equal(e.location,'架空住所');
      assert.deepEqual(e.description.split('\n').filter(l=>l.startsWith('支援先エリア：')),['支援先エリア：'+value]);
      const input=e.description.split(/={2,}\s*自動記載エリア/)[0];
      assert.ok(input.includes('支援先エリア：'+value));
      assert.equal(g.include(undefined),true);
      assert.equal(g.ctx.staffShouldAutoFillEvent_(g.book,'test','s0',e),true);
      assert.equal(g.ctx.staffShouldWritebackEvent_(g.book,'test','s0',e),true);
      assert.equal(g.ctx.staffFilterAnalyticsEvents_(g.book,'test','s0',[e]).length,1);
      assert.equal(g.ctx.staffReceiptNumbers_(e.description).labeled.length,1);

      if(reference){
        const r=loadReaders();
        const split=r.splitDescription_(e.description);
        assert.ok(split.input.split('\n').includes('支援先エリア：'+value));
        assert.equal(split.record,'');
        assert.equal(r.extractClientIdHint_(e.summary,split.input),'demo');
        assert.equal(r.extractTitleWard_(e.summary),'戸畑区');
        const prompt=r.buildAutoFillPrompt_({...e,tag:'訪問',input:split.input},{notes:''},{},'自宅',{staffNames:[]});
        assert.equal(prompt.ok,true);
        assert.ok(JSON.parse(prompt.text)['用件・申し送り'].split('\n').includes('支援先エリア：'+value));
        const composed=r.composeDescription_({input:split.input,auto:'',record:'架空の支援記録'});
        assert.ok(r.splitDescription_(composed).input.split('\n').includes('支援先エリア：'+value));
        assert.equal(r.splitDescription_(composed).record,'架空の支援記録');
        assert.equal(r.detectArea_(e.location),'');
        const expected=value===''||value==='架空町'||value==='その他'?'':value;
        assert.equal(r.normalizeArea_(value),expected);
        g.ctx.splitDescription_=r.splitDescription_;
        assert.equal(g.ctx.staffFilterAnalyticsEvents_(g.book,'test','s0',[e]).length,1);
      }
      assert.equal(g.call('staffCancelSchedule',{submissionId:g.base.submissionId}).status,'CANCELLED');
      assert.ok(g.events[0].summary.startsWith('【取消】'));
      assert.ok(g.events[0].description.split('\n').includes('支援先エリア：'+value));
    });
  }
}

test('サーバー：その他の自由入力にも従来の文字数・改行などの検証を適用',()=>{
  for(const bad of ['あ'.repeat(501),'架空町\n架空市','=====','架空\u2028町',123]){
    const g=setup();
    const r=g.call('staffCheckSchedule',{area:bad});
    assert.equal(r.error,'INVALID');
    assert.equal(g.events.length,0);
  }
  const g=setup();
  assert.equal(g.call('staffRegisterSchedule',{area:'  架空町  '}).status,'REGISTERED');
  assert.ok(g.events[0].description.split('\n').includes('支援先エリア：架空町'));
});

test('サーバー：確認後にエリアを変えた登録は拒否する',()=>{
  const g=setup();
  const checked=g.call('staffCheckSchedule',{area:'戸畑区'});
  const r=g.call('staffRegisterSchedule',{area:'架空町',confirmation:checked.confirmation});
  assert.equal(r.error,'CHANGED');
  assert.equal(g.events.length,0);
});
