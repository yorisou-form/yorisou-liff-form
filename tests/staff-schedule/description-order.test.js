const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const setup = require('./mock');

const patched = 'docs/staff-schedule-description-order/';
const backup = fs.existsSync('/workspace/staff-schedule-prod-backup/2026-12-31/fast-lists-before/gyomu/Code.js') ? '/workspace/staff-schedule-prod-backup/2026-12-31/fast-lists-before/gyomu/' : '/workspace/codex-consult/yorisou-calendar-ops/deploy-prod/gyomu/';
const source = fs.existsSync(patched+'Code.js') ? patched : backup;

function extractFunction(src, name) {
  const start = src.indexOf('function '+name+'(');
  assert.ok(start >= 0, name);
  const end = src.indexOf('\n}', start);
  assert.ok(end > start, name);
  return src.slice(start, end+2);
}

function load(dir) {
  const ctx = vm.createContext({});
  const code = fs.readFileSync(dir+'Code.js', 'utf8');
  const a = code.indexOf('var INPUT_LINE_RE_');
  const split = code.indexOf('function splitDescription_');
  assert.ok(a >= 0 && split > a);
  vm.runInContext(code.slice(a, code.indexOf('\n}', split)+2)+'\n'+extractFunction(code, 'composeDescription_'), ctx);
  ctx.APP = {
    INPUT_SEPARATOR: '========== 入力エリア ==========',
    SEPARATOR: '========== 自動記載エリア（編集しないでください） ==========',
    RECORD_SEPARATOR: '========== 支援記録エリア ==========',
    RECORD_PLACEHOLDER: '（ここに支援記録を記入）'
  };
  const repoDir = fs.existsSync(dir+'DataRepository.js') ? dir : backup;
  const repo = fs.readFileSync(repoDir+'DataRepository.js', 'utf8');
  vm.runInContext(['extractClientIdHint_', 'extractKanaHint_'].map(n => extractFunction(repo, n)).join('\n'), ctx);
  const af = fs.readFileSync(dir+'AutoFill.js', 'utf8');
  vm.runInContext(extractFunction(af, 'buildAutoFillPrompt_'), ctx);
  vm.runInContext(/var AF_INPUT_SKIP_RE_\s*=[^\n]+/.exec(af)[0], ctx);
  Object.assign(ctx, {
    makeEventMasker_: () => ({mask: s => s, leaks: () => false}),
    truncate_: s => s,
    AF_TEXT_MAX_: 10000
  });
  return ctx;
}

const RECORD = '========== 支援記録エリア ==========';
const INPUT = '========== 入力エリア ==========';
const AUTO = '========== 自動記載エリア（編集しないでください） ==========';

function oldDescription(unpaid, recordText) {
  return [
    ...(unpaid ? ['（無償対応）'] : []),
    INPUT,
    '依頼元：よりそう職員（テスト職員A様）',
    '利用者ID：demo',
    '用件：訪問',
    '行程：開始 10:00 → 自宅',
    '場所：架空住所',
    '支援先エリア：',
    '有償・無償：無償',
    '申し送り：',
    '',
    '受付：STF-20261231-001',
    '',
    AUTO,
    '',
    RECORD,
    recordText || ''
  ].join('\n');
}

function register(unpaid) {
  const g = setup();
  Object.assign(g.clients[0], {name:'テスト 花子', area:'戸畑区'});
  const details = unpaid ? {'有償・無償':'無償'} : {};
  const r = g.call('staffRegisterSchedule', {details});
  assert.equal(r.status, 'REGISTERED', JSON.stringify(r));
  return g;
}

for (const unpaid of [false, true]) {
  test('新しい並び：'+(unpaid ? '無償は1行目が（無償対応）で、その下が支援記録' : '無償でないときは1行目から支援記録'), () => {
    const g = register(unpaid);
    const lines = g.events[0].description.split('\n');
    if (unpaid) {
      assert.equal(lines[0], '（無償対応）');
      assert.equal(lines[1], RECORD);
    } else {
      assert.equal(lines[0], RECORD);
      assert.ok(!g.events[0].description.includes('無償'));
    }
    const markers = lines.filter(l => [RECORD, INPUT, AUTO].includes(l));
    assert.deepEqual(markers, [RECORD, INPUT, AUTO]);
    assert.equal(g.events[0].summary, '[訪問] テスト 花子（戸畑区）');
  });
}

test('新しい並び：3区画の分け方、受付番号、利用者IDが従来と同じ', () => {
  const r = load(source);
  for (const unpaid of [false, true]) {
    const g = register(unpaid);
    const desc = g.events[0].description;
    const split = r.splitDescription_(desc);
    assert.equal(split.format, 'v2');
    assert.ok(split.input.includes('利用者ID：demo'));
    assert.ok(split.input.includes('受付：'+g.tables.登録管理[1][3]));
    assert.ok(split.input.includes('支援先エリア：'));
    assert.equal(split.record, '');
    assert.equal(split.autoArea, '');
    if (unpaid) assert.equal(split.input.split('\n')[0], '（無償対応）');
    else assert.ok(!split.input.includes('無償'));
    assert.equal(r.extractClientIdHint_(g.events[0].summary, split.input), 'demo');
    const receipts = g.ctx.staffReceiptNumbers_(desc);
    assert.equal(receipts.labeled.length, 1);
    assert.equal(g.include(), true);
    assert.equal(g.ctx.staffShouldAutoFillEvent_(g.book, 'test', 's0', g.events[0]), true);
    assert.equal(g.ctx.staffShouldWritebackEvent_(g.book, 'test', 's0', g.events[0]), true);
    assert.equal(g.ctx.staffFilterAnalyticsEvents_(g.book, 'test', 's0', [g.events[0]]).length, 1);
  }
});

test('新しい並び：支援記録に書いた本文は支援記録として読める', () => {
  const r = load(source);
  const g = register(true);
  const desc = g.events[0].description.replace(RECORD+'\n', RECORD+'\n架空の支援記録\n');
  const split = r.splitDescription_(desc);
  assert.equal(split.record, '架空の支援記録');
  assert.ok(!split.input.includes('架空の支援記録'));
  assert.equal(split.input.split('\n')[0], '（無償対応）');
});

test('旧い並び：既存の予定はこれまでどおり読める', () => {
  const newer = load(source);
  const older = load(backup);
  for (const unpaid of [false, true]) {
    for (const recordText of ['', '架空の支援記録']) {
      const desc = oldDescription(unpaid, recordText);
      const a = newer.splitDescription_(desc);
      const b = older.splitDescription_(desc);
      assert.equal(a.format, b.format);
      assert.equal(a.input, b.input);
      assert.equal(a.record, b.record);
      assert.equal(a.autoArea, b.autoArea);
      assert.equal(a.recordRaw, b.recordRaw);
      assert.equal(!!a.recordFirst, false);
      assert.equal(a.record, recordText);
      if (unpaid) assert.equal(a.input.split('\n')[0], '（無償対応）');
    }
  }
});

test('自動記載：新しい並びは支援記録を上に残し、無償の1行目も残す', () => {
  const r = load(source);
  for (const unpaid of [false, true]) {
    const g = register(unpaid);
    const desc = g.events[0].description.replace(RECORD+'\n', RECORD+'\n架空の支援記録\n');
    const split = r.splitDescription_(desc);
    const rewritten = r.composeDescription_({
      input: split.input,
      auto: '【利用者情報】\n架空の自動記載',
      record: split.recordRaw,
      recordFirst: split.recordFirst,
      leadingUnpaid: split.leadingUnpaid
    });
    const lines = rewritten.split('\n');
    if (unpaid) {
      assert.equal(lines[0], '（無償対応）');
      assert.equal(lines[1], RECORD);
      assert.equal(split.leadingUnpaid, true);
    } else {
      assert.equal(lines[0], RECORD);
      assert.ok(!rewritten.includes('（無償対応）'));
    }
    assert.equal(split.recordFirst, true);
    const again = r.splitDescription_(rewritten);
    assert.equal(again.record, '架空の支援記録');
    assert.equal(again.recordFirst, true);
    assert.ok(again.input.includes('利用者ID：demo'));
    assert.ok(again.autoArea.includes('架空の自動記載'));
    if (unpaid) assert.equal(again.input.split('\n')[0], '（無償対応）');
    assert.equal(rewritten.split(RECORD).length, 2);
  }
});

test('自動記載：旧い並びは従来どおり入力・自動記載・支援記録の順で作り直す', () => {
  const newer = load(source);
  const older = load(backup);
  for (const unpaid of [false, true]) {
    const desc = oldDescription(unpaid, '架空の支援記録');
    const split = newer.splitDescription_(desc);
    const args = {input: split.input, auto: '架空の自動記載', record: split.recordRaw};
    const a = newer.composeDescription_(args);
    const b = older.composeDescription_(args);
    assert.equal(a, b);
    assert.ok(a.startsWith(INPUT));
    assert.ok(a.indexOf(AUTO) < a.indexOf(RECORD));
    assert.ok(a.includes('架空の支援記録'));
  }
});

test('自動記載を通さない場合の比較：変更前の作り直しは新しい並びを旧い並びに戻す', () => {
  const older = load(backup);
  const g = register(true);
  const split = older.splitDescription_(g.events[0].description);
  const rewritten = older.composeDescription_({input: split.input, auto: '架空の自動記載', record: split.recordRaw});
  assert.ok(rewritten.startsWith(INPUT));
  assert.ok(rewritten.indexOf(RECORD) > rewritten.indexOf(AUTO));
  assert.equal(older.splitDescription_(rewritten).input.split('\n')[0], '（無償対応）');
});

test('Gemini入力：新しい並びでも入力エリアの内容が渡り、支援記録本文は入力に混ざらない', () => {
  const r = load(source);
  const g = register(true);
  const desc = g.events[0].description.replace(RECORD+'\n', RECORD+'\n架空の支援記録\n');
  const split = r.splitDescription_(desc);
  const prompt = r.buildAutoFillPrompt_({tag:'訪問', input:split.input}, {notes:''}, {}, '自宅', {staffNames:[]});
  assert.equal(prompt.ok, true);
  const text = JSON.parse(prompt.text)['用件・申し送り'];
  assert.ok(text.includes('支援先エリア：'));
  assert.ok(text.includes('（無償対応）'));
  assert.ok(!text.includes('架空の支援記録'));
  assert.ok(!text.includes('利用者ID：'));
});

test('取消：新しい並びでも説明欄は変わらず、取消後も照合できる', () => {
  const r = load(source);
  const g = register(true);
  const before = g.events[0].description;
  assert.equal(g.call('staffCancelSchedule', {submissionId: g.base.submissionId}).status, 'CANCELLED');
  assert.equal(g.events[0].description, before);
  assert.ok(g.events[0].summary.startsWith('【取消】'));
  const split = r.splitDescription_(g.events[0].description);
  assert.ok(split.input.includes('受付：'));
});
