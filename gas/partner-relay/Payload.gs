/**
 * フォーム項目からルーティンへ渡すJSONを組み立てる（GASサービスに依存しない）。
 * アクセスコードとハニーポットは含めない。
 */
function padTime_(value) {
  var s = String(value || "").trim();
  var m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(s);
  if (!m) return s;
  return ("0" + m[1]).slice(-2) + ":" + m[2];
}

function firstParam_(params, key) {
  var v = params ? params[key] : null;
  if (v == null) return "";
  if (Object.prototype.toString.call(v) === "[object Array]") {
    v = v.length ? v[0] : "";
  }
  return String(v).trim();
}

function listParam_(params, key) {
  var v = params ? params[key] : null;
  if (v == null || v === "") return [];
  var arr = Object.prototype.toString.call(v) === "[object Array]" ? v : [v];
  var out = [];
  for (var i = 0; i < arr.length; i++) {
    var s = String(arr[i] || "").trim();
    if (s) out.push(s);
  }
  return out;
}

function isTruthyFlag_(value) {
  var s = String(value == null ? "" : value).trim().toLowerCase();
  return s === "true" || s === "1" || s === "on" || s === "yes";
}

/**
 * @param {Object} params フォームまたはJSONの項目
 * @param {{receiptNo: string, submittedAt: string, test?: boolean}} options
 * @return {Object}
 */
function buildPayloadFromParams(params, options) {
  options = options || {};
  var noDate = isTruthyFlag_(firstParam_(params, "noPreferredDate"));
  var noDeadline = isTruthyFlag_(firstParam_(params, "noDeadline"));
  var testFlag = options.test === true || isTruthyFlag_(firstParam_(params, "test"));
  var preferred = noDate ? null : (firstParam_(params, "preferredDate") || null);
  var deadline = noDeadline ? null : (firstParam_(params, "deadline") || null);
  return {
    source: "yorisou-form",
    test: testFlag,
    receiptNo: options.receiptNo,
    submittedAt: options.submittedAt,
    requesterOrg: firstParam_(params, "requesterOrg"),
    requesterName: firstParam_(params, "requesterName"),
    requesterContact: firstParam_(params, "requesterContact"),
    clientName: firstParam_(params, "clientName"),
    clientKana: firstParam_(params, "clientKana"),
    supportType: firstParam_(params, "supportType"),
    preferredDate: preferred,
    noPreferredDate: noDate,
    deadline: deadline,
    noDeadline: noDeadline,
    pickupTime: padTime_(firstParam_(params, "pickupTime")),
    pickupPlace: firstParam_(params, "pickupPlace"),
    hospital: firstParam_(params, "hospital"),
    department: firstParam_(params, "department"),
    appointmentTime: padTime_(firstParam_(params, "appointmentTime")),
    startTime: padTime_(firstParam_(params, "startTime")),
    place: firstParam_(params, "place"),
    dropoffPlace: firstParam_(params, "dropoffPlace"),
    shoppingList: firstParam_(params, "shoppingList"),
    accompany: firstParam_(params, "accompany"),
    shop: firstParam_(params, "shop"),
    procedurePlace: firstParam_(params, "procedurePlace"),
    procedureDetail: firstParam_(params, "procedureDetail"),
    procedureAccompany: firstParam_(params, "procedureAccompany"),
    proxyLetter: firstParam_(params, "proxyLetter"),
    fromPlace: firstParam_(params, "fromPlace"),
    toPlace: firstParam_(params, "toPlace"),
    dischargeTime: padTime_(firstParam_(params, "dischargeTime")),
    departureTime: padTime_(firstParam_(params, "departureTime")),
    arrivalTime: padTime_(firstParam_(params, "arrivalTime")),
    transportMethod: firstParam_(params, "transportMethod"),
    facilityArrivalTime: padTime_(firstParam_(params, "facilityArrivalTime")),
    facilityContract: firstParam_(params, "facilityContract"),
    moveProcedure: firstParam_(params, "moveProcedure"),
    mobility: listParam_(params, "mobility"),
    belongings: firstParam_(params, "belongings"),
    paymentNotes: firstParam_(params, "paymentNotes"),
    paid: firstParam_(params, "paid"),
    visit: firstParam_(params, "visit"), // 2026-11-30 フォームから削除（互換のため空文字で残す）
    welfareVehicle: firstParam_(params, "welfareVehicle"),
    notes: firstParam_(params, "notes")
  };
}

function bearerToken_(raw) {
  var s = String(raw || "").trim();
  s = s.replace(/^Authorization:\s*/i, "");
  s = s.replace(/^Bearer\s+/i, "");
  return s.trim();
}
