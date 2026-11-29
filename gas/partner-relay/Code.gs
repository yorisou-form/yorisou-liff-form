/**
 * 提携先支援依頼フォームの中継。
 * 既存のLINE用GAS中継とは別プロジェクトとしてデプロイする。
 */
var TZ_ = "Asia/Tokyo";

function doGet() {
  return htmlPage_("このURLは支援依頼フォームの送信先です。フォームの画面からお送りください。", "支援依頼フォーム", false);
}

function doPost(e) {
  try {
    return handlePost_(e);
  } catch (err) {
    return htmlPage_("受付に失敗しました。時間をおいて、もう一度お試しください。", "送信エラー", true);
  }
}

function handlePost_(e) {
  var params = collectParams_(e);
  var honeypot = firstParam_(params, "website");
  if (honeypot) {
    return htmlPage_("送信を受け付けできませんでした。", "送信エラー", true);
  }

  var props = PropertiesService.getScriptProperties();
  var partnerCode = String(props.getProperty("PARTNER_CODE") || "");
  var given = firstParam_(params, "accessCode");
  if (!partnerCode || given !== partnerCode) {
    return htmlPage_("提携先コードが違うか、まだ設定されていません。コードをご確認のうえ、もう一度お試しください。", "送信エラー", true);
  }

  var receiptNo = nextReceiptNo_();
  var submittedAt = Utilities.formatDate(new Date(), TZ_, "yyyy-MM-dd'T'HH:mm:ssXXX");
  var payload = buildPayloadFromParams(params, {
    receiptNo: receiptNo,
    submittedAt: submittedAt
  });

  var forwardUrl = String(props.getProperty("FORWARD_URL") || "").trim();
  var forwardAuth = bearerToken_(props.getProperty("FORWARD_AUTH"));
  if (!forwardUrl || !forwardAuth) {
    return htmlPage_("受付の準備が整っていません。よりそうまでご連絡ください。", "送信エラー", true);
  }

  var res = UrlFetchApp.fetch(forwardUrl, {
    method: "post",
    contentType: "application/json; charset=UTF-8",
    headers: { Authorization: "Bearer " + forwardAuth },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true,
    followRedirects: true
  });
  var code = res.getResponseCode();
  if (code < 200 || code >= 300) {
    return htmlPage_("受付に失敗しました。時間をおいて、もう一度お試しください。", "送信エラー", true);
  }

  var body =
    "<p>支援依頼を受け付けました。</p>" +
    "<p>受付番号：<strong>" + escapeHtml_(receiptNo) + "</strong></p>" +
    "<p>担当者と日程は、確認がとれしだいご連絡します。</p>";
  return htmlPage_(body, "受付完了", false, true);
}

function collectParams_(e) {
  var params = {};
  if (e && e.postData && e.postData.contents && /application\/json/i.test(String(e.postData.type || ""))) {
    var obj = JSON.parse(e.postData.contents);
    return obj && typeof obj === "object" ? obj : {};
  }
  if (e && e.parameters) {
    var keys = Object.keys(e.parameters);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      var arr = e.parameters[k] || [];
      params[k] = k === "mobility" ? arr : (arr.length > 1 ? arr : (arr[0] || ""));
    }
    return params;
  }
  if (e && e.parameter) return e.parameter;
  return params;
}

function nextReceiptNo_() {
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var day = Utilities.formatDate(new Date(), TZ_, "yyyyMMdd");
    var props = PropertiesService.getScriptProperties();
    var key = "RECEIPT_SEQ_" + day;
    var n = parseInt(props.getProperty(key) || "0", 10) + 1;
    props.setProperty(key, String(n));
    var seq = ("000" + n).slice(-3);
    return "REQ-" + day + "-" + seq;
  } finally {
    lock.releaseLock();
  }
}

function escapeHtml_(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function htmlPage_(message, title, isError, isHtmlMessage) {
  var inner = isHtmlMessage ? message : "<p>" + escapeHtml_(message) + "</p>";
  var html =
    "<!DOCTYPE html><html lang=\"ja\"><head><meta charset=\"utf-8\">" +
    "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">" +
    "<title>" + escapeHtml_(title) + "｜一般社団法人よりそう</title>" +
    "<style>" +
    "body{font-family:'Hiragino Sans','Noto Sans JP',sans-serif;background:#e8f2f0;color:#202124;margin:0;padding:24px 16px;}" +
    ".card{max-width:480px;margin:0 auto;background:#fff;border-radius:8px;padding:28px 24px;box-shadow:0 1px 3px rgba(32,33,36,.08);}" +
    "h1{font-size:22px;margin:0 0 16px;}" +
    "p{font-size:16px;line-height:1.7;margin:0 0 12px;}" +
    ".err{color:#d93025;}" +
    "</style></head><body><div class=\"card\">" +
    "<h1" + (isError ? " class=\"err\"" : "") + ">" + escapeHtml_(title) + "</h1>" +
    inner +
    "<p style=\"margin-top:20px;font-size:13px;color:#5f6368;\">一般社団法人よりそう</p>" +
    "</div></body></html>";
  return HtmlService.createHtmlOutput(html)
    .setTitle(title)
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}
