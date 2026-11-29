#!/usr/bin/env node
/**
 * Payload.gs の組み立てを node で実行し、ルーティンへ送るJSONを出力する。
 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const gs = fs.readFileSync(path.join(__dirname, "Payload.gs"), "utf8");
const context = {};
vm.createContext(context);
vm.runInContext(gs, context);

const params = {
  requesterName: "佐藤太郎",
  clientName: "山田花子",
  supportType: "受診同行",
  preferredDate: "2026-12-09",
  pickupTime: "9:50",
  pickupPlace: "ご自宅",
  hospital: "○○病院",
  department: "整形外科",
  appointmentTime: "10:30",
  dropoffPlace: "ご自宅",
  mobility: ["見守り", "車椅子使用"],
  belongings: "保険証、お薬手帳",
  paymentNotes: "自己支払い",
  paid: "有償",
  welfareVehicle: "あり",
  notes: "会計はご本人支払い。",
  accessCode: "SHOULD-NOT-APPEAR",
  website: "",
  test: "true"
};

const payload = context.buildPayloadFromParams(params, {
  receiptNo: "REQ-20261129-001",
  submittedAt: "2026-11-29T20:50:00+09:00"
});

if (Object.prototype.hasOwnProperty.call(payload, "accessCode")) {
  throw new Error("accessCode must not be in payload");
}
if (Object.prototype.hasOwnProperty.call(payload, "website")) {
  throw new Error("website must not be in payload");
}
if (payload.welfareVehicle !== "あり") throw new Error("welfareVehicle");
if (payload.visit !== "") throw new Error("visit should be empty");
if (payload.test !== true) throw new Error("test should be true");
if (payload.source !== "yorisou-form") throw new Error("source");
if (payload.pickupTime !== "09:50") throw new Error("pickupTime padding: " + payload.pickupTime);
if (payload.appointmentTime !== "10:30") throw new Error("appointmentTime");
if (payload.preferredDate !== "2026-12-09") throw new Error("preferredDate");
if (payload.deadline !== null) throw new Error("deadline should be null for 受診同行");
if (payload.noDeadline !== false) throw new Error("noDeadline should be false for 受診同行");
if (!Array.isArray(payload.mobility) || payload.mobility.join(",") !== "見守り,車椅子使用") {
  throw new Error("mobility");
}

for (const k of ["shoppingList", "accompany", "shop", "procedurePlace", "procedureDetail", "procedureAccompany", "proxyLetter", "fromPlace", "toPlace", "dischargeTime", "departureTime", "arrivalTime", "transportMethod", "facilityArrivalTime", "facilityContract", "moveProcedure"]) {
  if (payload[k] !== "") throw new Error(k + " should be empty for 受診同行");
}

const kaimono = context.buildPayloadFromParams({
  requesterName: "佐藤太郎", clientName: "山田花子", supportType: "買物支援",
  deadline: "2026-12-18", preferredDate: "",
  shoppingList: "牛乳1本\n食パン1斤", accompany: "なし", shop: "○○スーパー", paid: "有償"
}, { receiptNo: "REQ-20261130-901", submittedAt: "2026-11-30T09:00:00+09:00" });
if (kaimono.shoppingList !== "牛乳1本\n食パン1斤") throw new Error("shoppingList");
if (kaimono.accompany !== "なし" || kaimono.shop !== "○○スーパー") throw new Error("accompany/shop");
if (kaimono.startTime !== "") throw new Error("startTime should be empty for 買物支援");
if (kaimono.preferredDate !== null || kaimono.noPreferredDate !== false) throw new Error("preferredDate should be empty for 買物支援");
if (kaimono.deadline !== "2026-12-18" || kaimono.noDeadline !== false) throw new Error("deadline for 買物支援");

const kaimonoOpen = context.buildPayloadFromParams({
  requesterName: "佐藤太郎", clientName: "山田花子", supportType: "買物支援",
  noDeadline: "true", shoppingList: "牛乳", accompany: "あり", paid: "有償"
}, { receiptNo: "REQ-20261130-905", submittedAt: "2026-11-30T09:00:00+09:00" });
if (kaimonoOpen.deadline !== null || kaimonoOpen.noDeadline !== true) throw new Error("noDeadline");
if (kaimonoOpen.preferredDate !== null) throw new Error("noDeadline preferredDate");

const tetsuzuki = context.buildPayloadFromParams({
  requesterName: "佐藤太郎", clientName: "山田花子", supportType: "手続き同行",
  deadline: "2026-12-10", preferredDate: "",
  procedurePlace: "○○区役所", procedureDetail: "介護保険証の再発行",
  procedureAccompany: "あり", proxyLetter: "わからない",
  place: "ご自宅", belongings: "印鑑", paid: "無償"
}, { receiptNo: "REQ-20261130-902", submittedAt: "2026-11-30T09:00:00+09:00" });
if (tetsuzuki.procedurePlace !== "○○区役所" || tetsuzuki.procedureDetail !== "介護保険証の再発行") throw new Error("procedure");
if (tetsuzuki.procedureAccompany !== "あり") throw new Error("procedureAccompany");
if (tetsuzuki.proxyLetter !== "わからない" || tetsuzuki.place !== "ご自宅") throw new Error("proxyLetter/place");
if (tetsuzuki.deadline !== "2026-12-10" || tetsuzuki.preferredDate !== null) throw new Error("deadline for 手続き同行");
if (tetsuzuki.accompany !== "") throw new Error("accompany should stay empty for 手続き同行");

const tenin = context.buildPayloadFromParams({
  requesterName: "佐藤太郎", clientName: "山田花子", supportType: "転院・送迎", preferredDate: "2026-12-11",
  fromPlace: "○○病院", toPlace: "△△病院", dischargeTime: "9:30", departureTime: "10:00", arrivalTime: "10:45",
  transportMethod: "介護タクシー", paid: "有償"
}, { receiptNo: "REQ-20261130-903", submittedAt: "2026-11-30T09:00:00+09:00" });
if (tenin.dischargeTime !== "09:30" || tenin.departureTime !== "10:00" || tenin.arrivalTime !== "10:45") throw new Error("tenin times");
if (tenin.fromPlace !== "○○病院" || tenin.toPlace !== "△△病院" || tenin.transportMethod !== "介護タクシー") throw new Error("tenin");

const nyukyo = context.buildPayloadFromParams({
  requesterName: "佐藤太郎", clientName: "山田花子", supportType: "施設入居", preferredDate: "2026-12-11",
  toPlace: "○○ホーム", facilityArrivalTime: "13:00", facilityContract: "あり", moveProcedure: "わからない", paid: "有償"
}, { receiptNo: "REQ-20261130-904", submittedAt: "2026-11-30T09:00:00+09:00" });
if (nyukyo.facilityArrivalTime !== "13:00" || nyukyo.facilityContract !== "あり" || nyukyo.moveProcedure !== "わからない") throw new Error("nyukyo");
if (nyukyo.toPlace !== "○○ホーム" || nyukyo.fromPlace !== "") throw new Error("nyukyo places");

const out = process.argv[2] || path.join(__dirname, "sample_payload.json");
fs.writeFileSync(out, JSON.stringify(payload, null, 2) + "\n");
process.stdout.write(JSON.stringify(payload, null, 2) + "\n");
