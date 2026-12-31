// Browser and Apps Script V8 share these definitions.
var StaffSchedule = (() => {
  const types = {
    訪問: [60, [], ['訪問目的']],
    受診同行: [180, ['病院名','お迎え先'], ['受診科','予約時間','送り先']],
    入退院支援: [120, ['病院・施設名'], ['手続き内容','送り先']],
    '転院・送迎': [120, ['出発元','到着先'], ['出発時間','到着時間','送迎方法']],
    手続き同行: [120, ['手続き先','内容'], ['委任状','必要書類']],
    買物支援: [90, ['買い物先'], ['買い物リスト','同行有無']],
    施設入居: [180, ['出発元','入居先'], ['契約','転居手続き']],
    その他: [60, ['内容'], []]
  };
  const optional = ['申し送り','持ち物','配慮事項','福祉車両','有償・無償','備考'];
  function requireValue(ok, code = 'INVALID') {
    if (!ok) throw Object.assign(new Error(code), {scheduleCode: code});
  }
  function minutes(time) {
    return typeof time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(time)
      ? Number(time.slice(0,2))*60 + Number(time.slice(3)) : NaN;
  }
  function finish(start, duration) {
    const n = minutes(start) + duration;
    return Number.isInteger(n) && duration > 0 && n < 1440
      ? [Math.floor(n/60),n%60].map(v => String(v).padStart(2,'0')).join(':') : '';
  }
  function clean(v) {
    requireValue(typeof v === 'string' && v.length <= 500 && !/[\r\n\u2028\u2029]|={5}/.test(v));
    return v.trim();
  }
  function payload(p, client, staff, receiptNo) {
    return {
      source:'staff-schedule-form', submissionId:p.submissionId, receiptNo,
      staffId:staff.staffId, requesterName:staff.staffName,
      clientId:client.id, clientName:client.name, clientArea:client.area || '',
      supportType:p.workType, businessTag:p.workType, preferredDate:p.date,
      eventStart:p.start, estimatedEnd:p.end, estimatedDurationMin:minutes(p.end)-minutes(p.start),
      provisional:false, force:false, test:staff.env === 'test'
    };
  }
  function directoryPlace(type, client) {
    return clean((type === '自宅' ? client?.address : type === '施設' ? client?.facility : '') || '');
  }
  function normalize(p, client) {
    const {workType, date, start, end, placeType} = p;
    requireValue(client && client.id === p.clientId && client.name, 'CLIENT');
    requireValue(typeof workType === 'string' && Object.prototype.hasOwnProperty.call(types,workType));
    requireValue(typeof date === 'string' && /^20\d\d-\d\d-\d\d$/.test(date)
      && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().startsWith(date));
    requireValue(minutes(end) > minutes(start), 'TIME');
    requireValue(['自宅','施設','その他'].includes(placeType));
    const listed = directoryPlace(placeType,client);
    const placeSource = listed ? 'directory' : 'manual';
    requireValue(p.placeSource === undefined || p.placeSource === placeSource,'CHANGED');
    const location = listed || clean(p.place || '');
    requireValue(location, 'PLACE');
    const [,main,extra] = types[workType];
    const fields = {};
    for (const key of [...main,...extra,...optional]) {
      const v = clean((p.details || {})[key] || '');
      if (main.includes(key)) requireValue(v, 'DETAIL');
      if (v && key.endsWith('時間')) requireValue(Number.isFinite(minutes(v)));
      if (v) fields[key] = v;
    }
    return {clientId:client.id,workType,date,start,end,placeType,place:location,
      area:clean(p.area || ''),details:fields,placeSource};
  }
  function fingerprintInput({clientId,workType,date,start,end,placeType,place,area,details}) {
    return JSON.stringify([clientId,workType,date,start,end,placeType,place,area,details]);
  }
  function build(p, client, staff, receiptNo) {
    const {workType,date,start,end,placeType,place:location,area:destination,details:fields} = normalize(p,client);
    const [,main] = types[workType];
    const data = payload(p,client,staff,receiptNo);
    const area = clean(data.clientArea);
    const stops = workType === '受診同行' ? ['お迎え先','病院名','送り先']
      : [...main.filter(k => k !== '内容'),'送り先'];
    const route = stops.map(k => fields[k]).filter(Boolean);
    const description = [
      ...(fields['有償・無償'] === '無償' ? ['（無償対応）'] : []),
      '========== 支援記録エリア ==========', '',
      '========== 入力エリア ==========',
      '依頼元：よりそう職員（'+clean(staff.staffName)+'様）',
      '利用者ID：'+clean(client.id), '用件：'+workType,
      '行程：開始 '+start+' → '+(route.join(' → ') || placeType),
      '場所：'+location, '支援先エリア：'+destination,
      ...Object.keys(fields).filter(k => k !== '申し送り').map(k => k+'：'+fields[k]),
      '申し送り：', fields.申し送り || '', '受付：'+receiptNo, '',
      '========== 自動記載エリア（編集しないでください） ==========', ''
    ].join('\n');
    requireValue(description.length <= 7000);
    return {
      summary: '['+data.businessTag+'] '+clean(data.clientName)+(area ? '（'+area+'）' : ''),
      description, location,
      start: {dateTime: date+'T'+start+':00+09:00'},
      end: {dateTime: date+'T'+end+':00+09:00'},
      extendedProperties: {private: {
        source:data.source, submissionId:data.submissionId, staffId:data.staffId,
        clientId:client.id, workType, yoReq:receiptNo, yoCid:client.id,
        yoSource:data.source, yoStaffId:data.staffId, yoStatus:'REGISTERED',
        yoSchema:'1', env:staff.env, provisional:String(data.provisional), force:String(data.force)
      }}
    };
  }
  return {types,optional,minutes,finish,payload,directoryPlace,normalize,fingerprintInput,build,requireValue};
})();
if (typeof module !== 'undefined') module.exports = StaffSchedule;
