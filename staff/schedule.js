// 予定生成の共通処理とオフライン用サービス。両リポジトリの同名ファイルは契約テストで照合する。
const StaffSchedule = (() => {
  const durations = Object.freeze({
    訪問: 60, 受診同行: 180, 面談: 60, 買物支援: 90, 手続き同行: 120,
    入退院支援: 120, '転院・送迎': 120, 施設入居: 180, 同行: 120, 連携: 30, その他: 60
  });
  const fields = ('submissionId clientId businessTag supportType preferredDate eventStart estimatedDurationMin estimatedEnd ' +
    'serviceAddressType serviceAddress place pickupPlace fromPlace startTime pickupTime departureTime otherDetail handover notes').split(' ');
  const jst = ms => new Date(ms + 9 * 3600000).toISOString();
  function endTime(time, duration) {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time) ||
        !Number.isInteger(duration) || duration < 1 || duration > 720) throw Error('開始時刻と所要時間（1〜720分）を確認してください。');
    const [h, m] = time.split(':').map(Number);
    const end = h * 60 + m + duration;
    if (end >= 1440) throw Error('日付をまたぐ予定は登録できません。');
    return [Math.floor(end / 60), end % 60].map(n => String(n).padStart(2, '0')).join(':');
  }
  function route(tag) {
    if (tag === '受診同行') return ['pickupPlace', 'pickupTime'];
    if (tag === '転院・送迎') return ['fromPlace', 'departureTime'];
    if (tag === '施設入居') return ['fromPlace', null];
    return ['place', 'startTime'];
  }
  function placeDefault(tag) {
    if (tag === '受診同行') return {label:'お迎え先', type:'address'};
    if (tag === '転院・送迎' || tag === '施設入居') return {label:'出発元', type:'address'};
    if (tag === '入退院支援' || tag === '連携') return {label:'指定場所', type:'address'};
    return {label:'場所', type:tag === 'その他' ? '' : 'home'};
  }
  // GAS の htmlToText_ がタグや文字参照を改行・区切りに戻さないようにする。
  const plain = value => String(value || '').replaceAll('&','＆').replaceAll('<','＜').replaceAll('>','＞');
  const single = value => plain(value).replace(/[\r\n\u2028\u2029]+/g,' ').trim();
  function block(value) {
    return plain(value).replace(/\r\n?/g,'\n').split('\n').map(line =>
      line.replace(/^(\s*)【/,'$1［').replace(/^\s*=+/,m => m.replaceAll('=','＝'))).join('\n');
  }
  // titleWard_ と normalizeArea_ のうちタイトルに使う区名だけを解決。
  function titleWard(area) {
    const s = area.replace(/\s/g,'');
    const ward = /(門司|小倉北|小倉南|若松|八幡東|八幡西|戸畑)区/.exec(s) ||
      /^(門司|小倉北|小倉南|若松|八幡東|八幡西|戸畑)$/.exec(s);
    return ward ? ward[1]+'区' : s.slice(0,10);
  }
  function request({submissionId, clientId, businessTag, preferredDate, eventStart, estimatedDurationMin,
                    serviceAddressType, serviceAddress = '', otherDetail = '', handover = '', notes = ''}) {
    const [where, when] = route(businessTag);
    serviceAddress = serviceAddress.trim();
    const location = serviceAddressType === 'home' ? '自宅' : serviceAddress;
    return {serviceAddressType, serviceAddress, submissionId, clientId, businessTag, supportType: businessTag, preferredDate, eventStart,
      estimatedDurationMin, estimatedEnd: endTime(eventStart, estimatedDurationMin),
      place: '', pickupPlace: '', fromPlace: '', startTime: '', pickupTime: '', departureTime: '',
      [where]: location.trim(), ...(when ? {[when]:eventStart} : {}), otherDetail: otherDetail.trim(),
      handover: handover.trim(), notes: notes.trim()};
  }
  function validate(p) {
    if (!p || Object.keys(p).length !== fields.length || fields.some(k => !Object.prototype.hasOwnProperty.call(p,k) ||
        (k !== 'estimatedDurationMin' && (typeof p[k] !== 'string' || p[k].length > 1000 || /[<>&\r]/.test(p[k])))))
      throw Error('送信項目が不正です。記号 < > & は使えません。');
    if (!/^[\w-]{1,100}$/.test(p.submissionId) || !Object.prototype.hasOwnProperty.call(durations,p.businessTag)) throw Error('送信IDまたは業務区分が不正です。');
    const date = new Date(p.preferredDate + 'T00:00:00Z');
    if (!/^\d{4}-\d\d-\d\d$/.test(p.preferredDate) || isNaN(date) ||
        date.toISOString().slice(0,10) !== p.preferredDate) throw Error('日付を確認してください。');
    if (!p.clientId || /[\n\u2028\u2029]/.test(p.clientId)) throw Error('利用者を選択してください。');
    if (p.serviceAddressType === 'home') {
      if (p.serviceAddress !== '') throw Error('自宅に指定住所は使えません。');
    } else if (p.serviceAddressType !== 'address' || !p.serviceAddress.trim() || /[\n\u2028\u2029]/.test(p.serviceAddress)) {
      throw Error(placeDefault(p.businessTag).label + 'を指定してください。');
    }
    if (p.businessTag === 'その他' && !p.otherDetail) throw Error('その他の内容を入力してください。');
    const expected = request(p);
    if (fields.some(k => p[k] !== expected[k])) throw Error('送信項目の組み合わせが不正です。');
  }
  function description(p, client) {
    const tag = p.businessTag;
    let path = '開始 ' + p.eventStart + ' → ' + p.place;
    if (tag === '受診同行') path = 'お迎え ' + p.pickupTime + ' ' + p.pickupPlace + ' → 送り先 お迎え先へ戻る';
    if (tag === '買物支援') path = 'お迎え・訪問 ' + p.place;
    if (tag === '手続き同行') path = 'お迎え ' + p.place;
    if (tag === '転院・送迎') path = '出発 ' + p.departureTime + ' ' + p.fromPlace + ' → 到着';
    if (tag === '施設入居') path = p.fromPlace;
    const lines = ['========== 入力エリア ==========', ...(p.test ? ['※テスト送信'] : []), '依頼元：よりそう職員（' + p.requesterName + '様）',
      '利用者ID：' + p.clientId, '用件：' + tag + (p.otherDetail ? '（' + p.otherDetail.replace(/\n+/g,' ') + '）' : ''), '行程：' + path];
    for (const [label, value] of [['申し送り',p.handover],['依頼時の備考',p.notes]]) {
      if (value) lines.push(label + '：', block(value));
    }
    return lines.concat('受付：' + p.receiptNo, '========== 自動記載エリア（編集しないでください） ==========',
      '【利用者情報】', '住所：' + (client.address || '未登録'), '【今回の注意点】', block(client.caution) || '自動記載待ち',
      '========== 支援記録エリア ==========', '（ここに支援記録を記入）').join('\n');
  }

  function build(p,s,c,receiptNo,test = false) {
    const home = p.serviceAddressType === 'home';
    const address = single(c.address);
    const location = home ? address : p.serviceAddress;
    if (!location) throw Error('住所未登録です。場所を指定してください。');
    const stamp = time => ({dateTime:p.preferredDate + 'T' + time + ':00+09:00', timeZone:'Asia/Tokyo'});
    const start = stamp(p.eventStart), end = stamp(p.estimatedEnd);
    const payload = {...p, source:'staff', test, receiptNo, requesterName:single(s.name),
      clientName:single(c.clientName), clientArea:single(c.clientArea), area:home ? single(c.clientArea) : ''};
    const ward = titleWard(payload.clientArea);
    const event = {summary:'[' + p.businessTag + '] ' + payload.clientName + (ward ? '（' + ward + '）' : ''),
      start, end, location, description:description(payload,{address,caution:c.caution}), extendedProperties:{private:{
        yoSource:'staff', yoReq:receiptNo, yoStaffId:s.staffId, yoCid:c.clientId, yoTag:p.businessTag, yoArea:payload.area
      }}};
    return {calendarId:s.calendarId, event, provisional:false, payload};
  }

  // verify は信頼側で注入する同期のテスト用検証器。ブラウザの入力から設定しない。
  function createService({mode, verify, staff, clients, existing = [], now = Date.now} = {}) {
    const processEnv = typeof globalThis.process === 'object' ? globalThis.process.env?.NODE_ENV : undefined;
    const events = structuredClone(existing);
    const saved = new Map();
    function authorize(proof) {
      if (mode !== 'offline-test' || typeof verify !== 'function' ||
          processEnv === 'production') throw Error('登録は無効です。');
      const subject = verify(proof);
      const matches = staff.filter(s => s.subject === subject);
      const s = matches[0];
      if (typeof subject !== 'string' || !subject.trim() || matches.length !== 1 ||
          !s.staffId?.trim() || !s.calendarId?.trim() || !s.name?.trim() || s.registrationEnabled !== true ||
          staff.some(t => t !== s && (t.staffId === s.staffId || t.calendarId === s.calendarId)))
        throw Error('本人認証または登録権限を確認できません。');
      return s;
    }
    function process(proof, p, commit) {
      const s = authorize(proof);
      validate(p);
      const key = JSON.stringify([s.staffId,p.submissionId]);
      const body = JSON.stringify(fields.map(k => p[k]));
      const prior = saved.get(key);
      if (prior) {
        if (prior.body !== body || prior.result.calendarId !== s.calendarId) throw Error('送信IDが使用済みです。');
        return structuredClone(prior.result);
      }
      const matches = clients.filter(c => c.clientId === p.clientId);
      const c = matches[0];
      if (!p.clientId || matches.length !== 1 || c.active !== true || /解約/.test(c.status) || !c.clientName?.trim()) throw Error('利用者を選択してください。');
      const receiptNo = commit ? 'STF-' + jst(now()).slice(0,10).replaceAll('-','') + '-' + String(saved.size+1).padStart(3,'0') : 'プレビュー';
      const result = build(p,s,c,receiptNo,true);
      const {start,end} = result.event;
      if (commit) {
        for (const row of events) {
          const e = row.event;
          if (row.calendarId !== s.calendarId || e.status === 'cancelled') continue;
          const a = instant(e.start), b = instant(e.end);
          if (!(a < b)) throw Error('既存予定の日時を確認できません。');
          if (a < instant(end) && instant(start) < b) throw Error('本人の予定と重複しています。時間を変更してください。');
        }
        events.push(result);
        saved.set(key,{body,result});
      }
      return structuredClone(result);
    }
    return {preview:(proof,p) => process(proof,p,false), register:(proof,p) => process(proof,p,true)};
  }
  function instant(point) {
    let value = point?.dateTime || point?.date + 'T00:00:00+09:00';
    if (!/(Z|[+-]\d\d:\d\d)$/.test(value)) {
      if (point.timeZone !== 'Asia/Tokyo') return NaN;
      value += '+09:00';
    }
    return Date.parse(value);
  }
  return {durations, placeDefault, jst, request, validate, build, createService, instant};
})();
if (typeof module !== 'undefined') module.exports = StaffSchedule;
