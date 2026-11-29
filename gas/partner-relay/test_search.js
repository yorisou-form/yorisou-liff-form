/* 利用者名検索のローカル確認（GASの外部サービスをモック）。node gas/partner-relay/test_search.js */
var fs = require("fs");
var vm = require("vm");
var assert = require("assert");

function makeEnv(props, responder) {
  var calls = [];
  var store = {};
  var ctx = {
    console: console,
    PropertiesService: { getScriptProperties: function () { return { getProperty: function (k) { return props[k] || null; } }; } },
    CacheService: { getScriptCache: function () { return { get: function (k) { return store[k] || null; }, put: function (k, v) { store[k] = v; } }; } },
    Utilities: {
      DigestAlgorithm: { SHA_256: "sha256" }, Charset: { UTF_8: "utf8" },
      computeDigest: function (a, s) { return require("crypto").createHash("sha256").update(s, "utf8").digest(); },
      base64EncodeWebSafe: function (b) { return Buffer.from(b).toString("base64url"); },
      formatDate: function () { return ""; }
    },
    UrlFetchApp: { fetch: function (url, opt) { calls.push({ url: url, opt: opt }); var r = responder(url); return { getResponseCode: function () { return r.code; }, getContentText: function () { return JSON.stringify(r.body); } }; } },
    ContentService: { MimeType: { JSON: "json", JAVASCRIPT: "js" }, createTextOutput: function (t) { return { text: t, setMimeType: function (m) { this.mime = m; return this; } }; } },
    HtmlService: {}, LockService: {}
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(__dirname + "/Code.gs", "utf8"), ctx);
  ctx.calls = calls;
  return ctx;
}

/* kintone */
var k = makeEnv({ KINTONE_TOKEN: "dummy" }, function () {
  return { code: 200, body: { records: [
    { "文字列__1行_": { value: "田中 花子" }, "文字列__1行__6": { value: "タナカ ハナコ" } },
    { "文字列__1行_": { value: "田中 花子" }, "文字列__1行__6": { value: "タナカ ハナコ" } },
    { "文字列__1行_": { value: "田中一郎" }, "文字列__1行__6": { value: "タナカイチロウ" } }
  ] } };
});
assert.strictEqual(k.searchClients_("田").length, 0);
assert.strictEqual(k.calls.length, 0, "1文字では問い合わせない");
var r = k.searchClients_("田中");
assert.deepStrictEqual(JSON.parse(JSON.stringify(r)), [{ name: "田中 花子" }, { name: "田中一郎" }], "氏名だけ・同名は1件");
var u = decodeURIComponent(k.calls[0].url);
assert.ok(u.indexOf('文字列__1行_ like "田中"') > 0, u);
assert.ok(u.indexOf('ラジオボタン not in ("解約")') > 0, u);
assert.ok(u.indexOf("fields[0]=文字列__1行_&") > 0 && u.indexOf("fields[1]") < 0, "氏名以外は取らない");
assert.strictEqual(k.calls[0].opt.headers["X-Cybozu-API-Token"], "dummy");
k.searchClients_("田中");
assert.strictEqual(k.calls.length, 1, "キャッシュが効く");
k.searchClients_("たなか 花");
u = decodeURIComponent(k.calls[1].url);
assert.ok(u.indexOf('文字列__1行__6 like "タナカ"') > 0 && u.indexOf('文字列__1行__6 like "たなか"') > 0, u);
var out = k.searchResponse_({ parameter: { action: "search", q: "田中" } });
var outJson = JSON.parse(out.text);
assert.strictEqual(outJson.ok, true);
assert.ok(outJson.results.every(function (x) { return Object.keys(x).join() === "name"; }), "応答は name だけ");
var jp = k.searchResponse_({ parameter: { q: "田中", callback: "cb" } });
assert.ok(/^cb\(/.test(jp.text));

/* トークン未設定でも ok:false を返すだけで落ちない */
var none = makeEnv({}, function () { return { code: 500, body: {} }; });
assert.deepStrictEqual(JSON.parse(none.searchResponse_({ parameter: { q: "田中" } }).text), { ok: false, results: [] });

/* supabase */
var s = makeEnv({ CLIENT_SOURCE: "supabase", SUPABASE_URL: "https://x.supabase.co/", SUPABASE_KEY: "dummy" }, function () {
  return { code: 200, body: [{ riyousha_mei: "田中花子", furigana: "タナカハナコ" }] };
});
r = s.searchClients_("田中");
assert.deepStrictEqual(JSON.parse(JSON.stringify(r)), [{ name: "田中花子" }]);
u = decodeURIComponent(s.calls[0].url);
assert.ok(u.indexOf("https://x.supabase.co/rest/v1/riyousha?select=riyousha_mei&") === 0, u);
assert.ok(u.indexOf('furigana.ilike."*田中*"') > 0, "フリガナは一致判定にだけ使う");
assert.ok(u.indexOf('riyousha_mei.ilike."*田中*"') > 0 && u.indexOf('jotai.not.in.("解約")') > 0, u);

/* 不明な参照先 */
var bad = makeEnv({ CLIENT_SOURCE: "foo" }, function () { return { code: 200, body: {} }; });
assert.strictEqual(JSON.parse(bad.searchResponse_({ parameter: { q: "田中" } }).text).ok, false);

console.log("test_search: all passed");
