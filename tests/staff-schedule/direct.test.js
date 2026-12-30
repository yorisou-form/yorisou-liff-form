const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source=fs.readFileSync('gas/staff-schedule-gyomu-test/StaffScheduleDirectTest.gs','utf8');
for(const env of ['test','prod',null,undefined,'','TEST','test ',['test'],true]) {
  test('NG2 分析除外の公開関数 '+typeof env+' '+String(env),()=>{
    let calls=0,logs=0;
    const ctx=vm.createContext({
      PropertiesService:{getScriptProperties:()=>({getProperty:name=>{
        assert.equal(name,'STAFF_SCHEDULE_ENV');
        return env;
      }})},
      console:{log:()=>logs++,error:()=>logs++,warn:()=>logs++}
    });
    vm.runInContext(source,ctx);
    assert.equal(ctx.staffDirectTestShowExcludedIds.length,0);
    ctx.staffDirectTestShowExcludedIds_=()=>{calls++;return [];};
    const result=ctx.staffDirectTestShowExcludedIds();
    assert.equal(calls,env==='test'?1:0);
    assert.deepEqual(result,env==='test'?[]:undefined);
    assert.equal(logs,0);
  });
}

test('NG2 テスト環境の公開関数から既存の除外確認を実行し、直接テスト入口も維持',()=>{
  const {ctx,keys,props}=require('./mock')();
  const logs=[];
  ctx.console={log:text=>logs.push(text)};
  vm.runInContext(source,ctx);
  const ids=ctx.staffDirectTestShowExcludedIds();
  assert.ok(Array.isArray(ids));
  assert.deepEqual(logs,['分析除外の職員ID: '+JSON.stringify(ids)]);
  const post=()=>JSON.parse(ctx.staffDirectTestPost_({postData:{contents:JSON.stringify({
    action:'staffWhoami',env:'test',staffId:'s0'
  })}}));
  assert.ok(post().owner);
  props.STAFF_SCHEDULE_ENV='prod';
  assert.equal(post().error,'ENV');
  assert.equal(ctx.staffDirectTestShowExcludedIds(),undefined);
  assert.equal(logs.length,1);
});
