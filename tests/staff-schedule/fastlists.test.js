
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const setup = require('./mock');

test('無償：チェックなしは説明欄に何も足さない。タイトルは従来どおり', () => {
  const {call, events} = setup();
  assert.equal(call(undefined, {}).status, 'REGISTERED');
  const e = events[0];
  assert.equal(e.summary, '[訪問] 利用者A（架空区）');
  assert.ok(e.description.startsWith('========== 支援記録エリア ==========\n'));
  assert.ok(e.description.indexOf('========== 支援記録エリア ==========') < e.description.indexOf('========== 入力エリア =========='));
  assert.ok(!e.description.includes('無償'));
  assert.ok(!e.description.includes('有償'));
});

test('無償：チェックありは説明欄の先頭行に（無償対応）、従来の有償・無償行も残し、タイトルは変えない', () => {
  const {call, events} = setup();
  assert.equal(call(undefined, {details:{'有償・無償':'無償'}}).status, 'REGISTERED');
  const e = events[0];
  assert.equal(e.summary, '[訪問] 利用者A（架空区）');
  const lines = e.description.split('\n');
  assert.equal(lines[0], '（無償対応）');
  assert.equal(lines[1], '========== 支援記録エリア ==========');
  assert.equal(lines[2], '');
  assert.equal(lines[3], '========== 入力エリア ==========');
  assert.ok(lines.includes('有償・無償：無償'));
});

test('無償：取消後もタイトルは【取消】が先頭で、説明欄の先頭行は残る', () => {
  const {call, events} = setup();
  const r = call(undefined, {details:{'有償・無償':'無償'}});
  assert.equal(call('staffCancelSchedule', {submissionId:r.submissionId}).status, 'CANCELLED');
  assert.ok(events[0].summary.startsWith('【取消】[訪問]'));
  assert.ok(!events[0].summary.includes('無償'));
  assert.equal(events[0].description.split('\n')[0], '（無償対応）');
});

test('無償：受付番号（STF）の抽出は先頭行があっても同じ', () => {
  const a = setup(), b = setup();
  a.call(undefined, {});
  b.call(undefined, {details:{'有償・無償':'無償'}});
  const fa = a.ctx.staffReceiptNumbers_(a.events[0].description);
  const fb = b.ctx.staffReceiptNumbers_(b.events[0].description);
  assert.equal(JSON.stringify(fb.labeled), JSON.stringify(fa.labeled));
  assert.equal(fb.labeled.length, 1);
  assert.equal(b.ctx.staffHasFormMarker_(b.events[0]), a.ctx.staffHasFormMarker_(a.events[0]));
});

test('サーバーキャッシュ：2回目は保存済みの一覧を返し、環境ごとにキーを分ける', () => {
  const g = setup();
  const store = {};
  g.ctx.CacheService = {getScriptCache: () => ({
    get: k => (k in store ? store[k] : null),
    put: (k, v, ttl) => { assert.equal(ttl, 600); store[k] = v; }
  })};
  let loads = 0;
  const first = g.ctx.staffCachedList_('staff.test', () => { loads++; return [{staffId:'s0', staffName:'職員A'}]; });
  const second = g.ctx.staffCachedList_('staff.test', () => { loads++; return []; });
  assert.equal(JSON.stringify(second), JSON.stringify(first));
  assert.equal(loads, 1);
  g.ctx.staffCachedList_('staff.prod', () => { loads++; return []; });
  assert.equal(loads, 2);
  assert.deepEqual(Object.keys(store).sort(), ['staffSchedule.list.v1.staff.prod', 'staffSchedule.list.v1.staff.test']);
});

// client cache helpers run in the browser; evaluate the source functions directly
function clientFns(storage, now) {
  const src = fs.readFileSync('staff-schedule/app.js', 'utf8');
  const a = src.indexOf('  const CACHE_TTL');
  const b = src.indexOf('  function fillStaffSelect');
  const ctx = vm.createContext({localStorage: storage, Date: {now: () => now()}, JSON});
  vm.runInContext("const cfg={env:'test'};\n" + src.slice(a, b) +
    "\nthis.api={cacheRead,cacheWrite,clearListCaches,minimalStaff,minimalClients,staffCacheKey,clientCacheKey};", ctx);
  return ctx.api;
}
function mem() {
  const m = {};
  return {m, getItem: k => (k in m ? m[k] : undefined), setItem: (k, v) => { m[k] = String(v); }, removeItem: k => { delete m[k]; }};
}

test('端末キャッシュ：3日で破棄し、環境ごとにキーを分ける', () => {
  const s = mem();
  let now = 1_000_000_000_000;
  const f = clientFns(s, () => now);
  f.cacheWrite(f.staffCacheKey(), {staff:[{staffId:'s0', staffName:'職員A'}]});
  assert.equal(f.staffCacheKey(), 'staffSchedule.cache.staff.test');
  assert.equal(f.clientCacheKey(), 'staffSchedule.cache.clients.test');
  now += 3*86400000 - 1000;
  assert.ok(f.cacheRead(f.staffCacheKey()));
  now += 2000;
  assert.equal(f.cacheRead(f.staffCacheKey()), null);
  assert.equal(s.m[f.staffCacheKey()], undefined);
});

test('端末キャッシュ：利用者は id・氏名・区だけを保存する', () => {
  const f = clientFns(mem(), () => 1);
  assert.deepEqual(JSON.parse(JSON.stringify(f.minimalClients([
    {id:'demo', name:'利用者A', area:'架空区', address:'架空住所', facility:'架空施設', phone:'000', birthDate:'2000-01-01'}
  ]))), [{id:'demo', name:'利用者A', area:'架空区'}]);
  assert.deepEqual(JSON.parse(JSON.stringify(f.minimalStaff([
    {staffId:'s0', staffName:'職員A', calendarId:'x'}
  ]))), [{staffId:'s0', staffName:'職員A'}]);
});

test('端末キャッシュ：終了時に一覧キャッシュを消す', () => {
  const s = mem();
  const f = clientFns(s, () => 1);
  f.cacheWrite(f.staffCacheKey(), {staff:[]});
  f.cacheWrite(f.clientCacheKey(), {items:{}});
  f.clearListCaches();
  assert.deepEqual(Object.keys(s.m), []);
});

test('画面：所要時間は開始・終了より前、無償はチェックボックス', () => {
  const html = fs.readFileSync('staff-schedule/index.html', 'utf8');
  assert.ok(html.indexOf('id="duration"') < html.indexOf('id="start"'));
  assert.ok(html.indexOf('id="presets"') < html.indexOf('id="start"'));
  const app = fs.readFileSync('staff-schedule/app.js', 'utf8');
  assert.ok(app.includes("input.type = 'checkbox'"));
});

test('画面：所要時間ボタンは30・60・90・120・180分の5つを1行に均等配置', () => {
  const app = fs.readFileSync('staff-schedule/app.js', 'utf8');
  const m = app.match(/for \(const n of \[([0-9,]+)\]\)/);
  assert.ok(m);
  assert.deepEqual(m[1].split(',').map(Number), [30,60,90,120,180]);
  const css = fs.readFileSync('staff-schedule/styles.css', 'utf8');
  assert.match(css, /#presets \{ display:grid; grid-template-columns:repeat\(5,minmax\(0,1fr\)\)/);
  const html = fs.readFileSync('staff-schedule/index.html', 'utf8');
  assert.ok(html.includes('<input type="number" min="1" max="1439" id="duration" required>'));
});
