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
  requesterOrg: "○○施設",
  requesterName: "佐藤太郎",
  requesterContact: "093-000-0000",
  clientName: "山田花子",
  clientKana: "ヤマダハナコ",
  supportType: "受診同行",
  preferredDate: "2026-12-09",
  pickupTime: "9:50",
  pickupPlace: "ご自宅",
  hospital: "○○病院",
  department: "整形外科",
  appointmentTime: "10:30",
  dropoffPlace: "ご自宅",
  mobility: ["杖歩行", "見守り"],
  belongings: "保険証、お薬手帳",
  paymentNotes: "自己支払い",
  paid: "有償",
  visit: "なし",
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
if (payload.test !== true) throw new Error("test should be true");
if (payload.source !== "yorisou-form") throw new Error("source");
if (payload.pickupTime !== "09:50") throw new Error("pickupTime padding: " + payload.pickupTime);
if (payload.appointmentTime !== "10:30") throw new Error("appointmentTime");
if (payload.preferredDate !== "2026-12-09") throw new Error("preferredDate");
if (!Array.isArray(payload.mobility) || payload.mobility.join(",") !== "杖歩行,見守り") {
  throw new Error("mobility");
}

const out = process.argv[2] || path.join(__dirname, "sample_payload.json");
fs.writeFileSync(out, JSON.stringify(payload, null, 2) + "\n");
process.stdout.write(JSON.stringify(payload, null, 2) + "\n");
