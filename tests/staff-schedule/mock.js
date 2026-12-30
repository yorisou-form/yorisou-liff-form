const fs = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const digest = s => crypto.createHash('sha256').update(s).digest();
const random = () => crypto.randomBytes(32).toString('hex');

module.exports = function setup() {
  const keys = [random(),random()], env = 'test';
  const props = {STAFF_SCHEDULE_ENABLED:'true',STAFF_SCHEDULE_ENV:env,
    STAFF_ALLOWED_HOSTS:'example.invalid',STAFF_TEST_CLIENT_SHEET_ID:'fixtures',
    STAFF_TEST_ALLOWED_STAFF_IDS:JSON.stringify(['s0','s1']),
    STAFF_TEST_ALLOWED_CALENDAR_IDS:JSON.stringify(['mock0','mock1']),
    STAFF_SCHEDULE_RELAY_SECRET:random(),STAFF_SCHEDULE_GYOMU_URL:'https://example.invalid'};
  const alerts = [], events = [], clients = [{id:'demo',name:'利用者A',area:'架空区',address:'架空住所'}];
  let locked = false;
  const lock = {
    tryLock() { if (locked) return false; return locked = true; },
    releaseLock() { locked = false; }
  };
  const tables = {};
  const book = {getSheetByName(name) {
    const rows = tables[name];
    return {getDataRange:() => ({getDisplayValues:() => structuredClone(rows)}),
      getLastRow:() => rows.length,
      getRange(i) { return {setNumberFormat(){return this;},setValues([values]){
        assert.ok(locked);
        rows[i-1] = structuredClone(values);
      }}; }};
  }};
  const Events = {
    list(cal,opts) {
      assert.ok(opts.singleEvents && locked);
      const time = t => Date.parse(t.dateTime || t.date+'T00:00:00+09:00');
      const items = events.filter(e => e.cal === cal && time(e.start) < Date.parse(opts.timeMax) &&
        time(e.end) > Date.parse(opts.timeMin));
      return opts.pageToken ? {items:items.slice(1)} : {items:items.slice(0,1),nextPageToken:items.length>1?'next':undefined};
    },
    insert(draft,cal) {
      assert.ok(locked);
      const event = {...structuredClone(draft),etag:random(),cal,htmlLink:'https://example.invalid/event'};
      events.push(event);
      return event;
    },
    get(cal,id) {
      const event = events.find(e => e.cal === cal && e.id === id);
      if (!event) throw new Error();
      return structuredClone(event);
    },
    patch(diff,cal,id,options,headers) {
      assert.ok(locked);
      const current = events.find(e => e.cal === cal && e.id === id);
      if (Events.concurrentEdit) {
        Events.concurrentEdit(current);
        current.etag = random();
        Events.concurrentEdit = null;
      }
      if (!current.etag || headers['If-Match'] !== current.etag) throw new Error('412');
      return structuredClone(Object.assign(current,diff,{etag:random()}));
    }
  };
  const ctx = vm.createContext({
    Calendar:{Events},LockService:{getScriptLock:()=>lock},SpreadsheetApp:{openById:id=>{
      if (id !== 'fixtures') return book;
      assert.ok(!locked);
      return {getSheetByName:name=>name === 'テスト利用者' && {getDataRange:()=>({getDisplayValues:()=>[
        'env id name area address facility enabled'.split(' '),
        ...clients.map(c=>[c.env || env,c.id,c.name,c.area,c.address,c.facility,c.status==='解約'?'FALSE':'TRUE'])
      ]})}};
    },flush(){}},
    Utilities:{DigestAlgorithm:{},Charset:{},computeDigest:(_,v)=>Array.from(digest(v)),formatDate:(date,zone,fmt)=>{
      assert.equal(zone,'Asia/Tokyo');
      assert.equal(fmt,'yyyyMMdd');
      return new Intl.DateTimeFormat('sv-SE',{timeZone:zone}).format(date).replaceAll('-','');
    }},
    PropertiesService:{getScriptProperties:()=>({getProperty:k=>props[k],getProperties:()=>props,setProperty:(k,v)=>props[k]=v})},
    ContentService:{MimeType:{},createTextOutput:text=>({setMimeType:()=>text})},
    getRepository_:()=>({findClients:q=>clients.filter(c => q.id ? c.id===q.id : c.name.includes(q.name))}),
    isLapsedClient_:c=>c.status==='解約',staffScheduleAdminAlert_:code=>alerts.push(code),
    UrlFetchApp:{fetch(url,opts){
      assert.equal(url,props.STAFF_SCHEDULE_GYOMU_URL);
      assert.equal(opts.method,'post');
      return {getResponseCode:()=>200,getContentText:()=>ctx.staffGyomuPost_({postData:{contents:opts.payload}})};
    }}
  });
  for (const path of ['staff-schedule/core.js','gas/staff-schedule-relay/StaffScheduleConfig.gs',
    'gas/staff-schedule-relay/StaffScheduleRelay.gs','gas/staff-schedule-gyomu/StaffScheduleSheet.gs',
    'gas/staff-schedule-gyomu/StaffScheduleGyomu.gs']) vm.runInContext(fs.readFileSync(path,'utf8'),ctx,{filename:path});
  for (const [name,cols] of Object.entries(vm.runInContext('staffColumns_',ctx))) tables[name]=[cols.split(' ')];
  const auth = tables.職員認証管理;
  keys.forEach((key,i)=>auth.push([env,'s'+i,'職員A','mock'+i,digest(key).toString('hex'),
    'TRUE','2099-01-01T00:00:00Z','TRUE','1,2,3,4,5','09:00','18:00']));
  const base = {env,staffId:'s0',clientId:'demo',workType:'訪問',placeType:'自宅',
    date:'2027-01-15',start:'10:00',end:'11:00',submissionId:crypto.randomUUID()};
  function call(action='staffRegisterSchedule',patch={}) {
    if (action === 'staffListStaff') {
      const contents = JSON.stringify({env,action,...patch});
      return JSON.parse(ctx.staffRelayPost_({postData:{contents}}));
    }
    if (action === 'staffRegisterSchedule' && !('confirmation' in patch)) {
      const checked = call('staffCheckSchedule',patch);
      patch = {...patch,confirmation:checked.confirmation};
    }
    const contents = JSON.stringify({...base,action,...patch});
    return JSON.parse(ctx.staffRelayPost_({postData:{contents}}));
  }
  const include = (status='REGISTERED') => ctx.staffIncludeInAnalytics_(book,env,'s0',events[0],
    {...base,staffId:'s0',eventId:events[0].id,receiptNo:tables.登録管理[1][3],status});
  return {book,keys,props,events,alerts,auth,tables,clients,ctx,Events,call,base,include,lock};
};
