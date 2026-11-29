/**
 * 提携先支援依頼フォームの中継。
 * 既存のLINE用GAS中継とは別プロジェクトとしてデプロイする。
 */
var TZ_ = "Asia/Tokyo";

function doGet(e) {
  var action = e && e.parameter ? String(e.parameter.action || "") : "";
  if (action === "search") {
    return searchResponse_(e);
  }
  return htmlPage_("このURLは支援依頼フォームの送信先です。フォームの画面からお送りください。", "支援依頼フォーム", false);
}

/* ===== 利用者名の候補検索（action=search&q=...） =====
 * 返すのは利用者名とフリガナだけ（[{name, kana}]）。住所・生年月日・連絡先などは取得もしない。
 *
 * 参照先は Script Property CLIENT_SOURCE で切り替える（フォーム側の変更は不要）。
 *   kintone（既定）… KINTONE_TOKEN（app 5 の「レコード閲覧」だけのAPIトークン、必須）
 *                     KINTONE_BASE（省略時 https://p1ko8ytee625.cybozu.com）、KINTONE_APP（省略時 5）
 *   supabase       … SUPABASE_URL（https://xxxx.supabase.co）、SUPABASE_KEY（必須）
 *                     SUPABASE_TABLE（省略時 riyousha）
 * 新しい参照先を足すときは、CLIENT_SOURCES_ に「q（正規化済み）→ [{name, kana}]」の関数を1つ追加する。
 */
var SEARCH_MIN_CHARS_ = 2;
var SEARCH_MAX_CHARS_ = 30;
var SEARCH_LIMIT_ = 10;
var SEARCH_CACHE_SEC_ = 300;
var EXCLUDED_STATUSES_ = ["解約"];   // 状態がこれらの利用者は候補に出さない

var CLIENT_SOURCES_ = {
  kintone: searchClientsKintone_,
  supabase: searchClientsSupabase_
};

function searchResponse_(e) {
  var callback = String((e.parameter && e.parameter.callback) || "");
  var result;
  try {
    result = { ok: true, results: searchClients_(String(e.parameter.q || "")) };
  } catch (err) {
    console.error("search failed: " + (err && err.message));
    result = { ok: false, results: [] };
  }
  var json = JSON.stringify(result);
  if (callback && /^[A-Za-z_$][0-9A-Za-z_$.]{0,63}$/.test(callback)) {
    return ContentService.createTextOutput(callback + "(" + json + ");")
      .setMimeType(ContentService.MimeType.JAVASCRIPT);
  }
  return ContentService.createTextOutput(json).setMimeType(ContentService.MimeType.JSON);
}

/** 検索の入口。参照先に関係なく [{name, kana}]（最大 SEARCH_LIMIT_ 件）を返す。 */
function searchClients_(rawQ) {
  var q = normalizeQuery_(rawQ);
  if (q.replace(/ /g, "").length < SEARCH_MIN_CHARS_) return [];

  var props = PropertiesService.getScriptProperties();
  var sourceName = String(props.getProperty("CLIENT_SOURCE") || "kintone").trim().toLowerCase();
  var source = CLIENT_SOURCES_[sourceName];
  if (!source) throw new Error("unknown CLIENT_SOURCE: " + sourceName);

  var cache = CacheService.getScriptCache();
  var cacheKey = "cs_" + sourceName + "_" + Utilities.base64EncodeWebSafe(
    Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, q, Utilities.Charset.UTF_8));
  var cached = cache.get(cacheKey);
  if (cached) return JSON.parse(cached);

  var rows = source(q, queryTokens_(q), props) || [];
  var seen = {};
  var out = [];
  for (var i = 0; i < rows.length && out.length < SEARCH_LIMIT_; i++) {
    var name = String((rows[i] && rows[i].name) || "").trim();
    var kana = String((rows[i] && rows[i].kana) || "").trim();
    if (!name) continue;
    var key = name + "\n" + kana;
    if (seen[key]) continue;
    seen[key] = true;
    out.push({ name: name, kana: kana });
  }
  cache.put(cacheKey, JSON.stringify(out), SEARCH_CACHE_SEC_);
  return out;
}

function normalizeQuery_(q) {
  return String(q || "")
    .replace(/[\u3000\s]+/g, " ")
    .replace(/["\\]/g, "")
    .trim()
    .slice(0, SEARCH_MAX_CHARS_);
}

/** 空白で区切った語（最大3語）。各語は「氏名 または フリガナ（カタカナ/ひらがな）」に部分一致させる。 */
function queryTokens_(q) {
  return q.split(" ").filter(function (t) { return t; }).slice(0, 3).map(function (t) {
    return { raw: t, kata: toKatakana_(t), hira: toHiragana_(t) };
  });
}

function toKatakana_(s) {
  return String(s).replace(/[\u3041-\u3096]/g, function (c) {
    return String.fromCharCode(c.charCodeAt(0) + 0x60);
  });
}

function toHiragana_(s) {
  return String(s).replace(/[\u30a1-\u30f6]/g, function (c) {
    return String.fromCharCode(c.charCodeAt(0) - 0x60);
  });
}

/* --- 参照先: kintone app 5「利用者情報」 --- */
var KINTONE_DEFAULT_BASE_ = "https://p1ko8ytee625.cybozu.com";
var KINTONE_DEFAULT_APP_ = "5";
var KF_NAME_ = "文字列__1行_";     // 利用者名
var KF_KANA_ = "文字列__1行__6";   // フリガナ
var KF_STATUS_ = "ラジオボタン";   // 状態（契約 / 未契約 / 解約）

function kintoneQuote_(s) {
  return '"' + String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
}

function buildKintoneQuery_(tokens) {
  var conds = tokens.map(function (t) {
    var ors = [
      KF_NAME_ + " like " + kintoneQuote_(t.raw),
      KF_KANA_ + " like " + kintoneQuote_(t.kata)
    ];
    if (t.hira !== t.kata) ors.push(KF_KANA_ + " like " + kintoneQuote_(t.hira));
    return "(" + ors.join(" or ") + ")";
  });
  if (EXCLUDED_STATUSES_.length) {
    conds.push(KF_STATUS_ + " not in (" + EXCLUDED_STATUSES_.map(kintoneQuote_).join(", ") + ")");
  }
  return conds.join(" and ") + " order by " + KF_KANA_ + " asc limit " + (SEARCH_LIMIT_ * 2);
}

function searchClientsKintone_(q, tokens, props) {
  var token = String(props.getProperty("KINTONE_TOKEN") || "").trim();
  if (!token) throw new Error("KINTONE_TOKEN is not set");
  var base = String(props.getProperty("KINTONE_BASE") || KINTONE_DEFAULT_BASE_).replace(/\/+$/, "");
  var app = String(props.getProperty("KINTONE_APP") || KINTONE_DEFAULT_APP_);

  var url = base + "/k/v1/records.json" +
    "?app=" + encodeURIComponent(app) +
    "&query=" + encodeURIComponent(buildKintoneQuery_(tokens)) +
    "&fields[0]=" + encodeURIComponent(KF_NAME_) +
    "&fields[1]=" + encodeURIComponent(KF_KANA_) +
    "&totalCount=false";
  var res = UrlFetchApp.fetch(url, {
    method: "get",
    headers: { "X-Cybozu-API-Token": token },
    muteHttpExceptions: true
  });
  if (res.getResponseCode() !== 200) throw new Error("kintone HTTP " + res.getResponseCode());
  var records = JSON.parse(res.getContentText()).records || [];
  return records.map(function (r) {
    return {
      name: (r[KF_NAME_] && r[KF_NAME_].value) || "",
      kana: (r[KF_KANA_] && r[KF_KANA_].value) || ""
    };
  });
}

/* --- 参照先: Supabase（PostgREST）。既定は public.riyousha の riyousha_mei / furigana / jotai --- */
var SB_DEFAULT_TABLE_ = "riyousha";
var SB_NAME_ = "riyousha_mei";
var SB_KANA_ = "furigana";
var SB_STATUS_ = "jotai";

function sbValue_(s) {
  /* PostgREST の論理式で特別な意味を持つ文字を除き、ダブルクォートで囲む */
  return '"*' + String(s).replace(/[,()"\\*%:]/g, "") + '*"';
}

function buildSupabaseFilter_(tokens) {
  var parts = tokens.map(function (t) {
    var ors = [SB_NAME_ + ".ilike." + sbValue_(t.raw), SB_KANA_ + ".ilike." + sbValue_(t.kata)];
    if (t.hira !== t.kata) ors.push(SB_KANA_ + ".ilike." + sbValue_(t.hira));
    return "or(" + ors.join(",") + ")";
  });
  if (EXCLUDED_STATUSES_.length) {
    parts.push("or(" + SB_STATUS_ + ".is.null," + SB_STATUS_ + ".not.in.(" +
      EXCLUDED_STATUSES_.map(function (v) { return '"' + v + '"'; }).join(",") + "))");
  }
  return "(" + parts.join(",") + ")";
}

function searchClientsSupabase_(q, tokens, props) {
  var base = String(props.getProperty("SUPABASE_URL") || "").trim().replace(/\/+$/, "");
  var key = String(props.getProperty("SUPABASE_KEY") || "").trim();
  if (!base || !key) throw new Error("SUPABASE_URL / SUPABASE_KEY is not set");
  var table = String(props.getProperty("SUPABASE_TABLE") || SB_DEFAULT_TABLE_).trim();

  var url = base + "/rest/v1/" + encodeURIComponent(table) +
    "?select=" + encodeURIComponent(SB_NAME_ + "," + SB_KANA_) +
    "&and=" + encodeURIComponent(buildSupabaseFilter_(tokens)) +
    "&order=" + encodeURIComponent(SB_KANA_ + ".asc") +
    "&limit=" + (SEARCH_LIMIT_ * 2);
  var res = UrlFetchApp.fetch(url, {
    method: "get",
    headers: { apikey: key, Authorization: "Bearer " + key, Accept: "application/json" },
    muteHttpExceptions: true
  });
  if (res.getResponseCode() !== 200) throw new Error("supabase HTTP " + res.getResponseCode());
  var rows = JSON.parse(res.getContentText()) || [];
  return rows.map(function (r) { return { name: r[SB_NAME_] || "", kana: r[SB_KANA_] || "" }; });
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
  if (partnerCode && given !== partnerCode) {
    return htmlPage_("提携先コードが違います。コードをご確認のうえ、もう一度お試しください。", "送信エラー", true);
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
