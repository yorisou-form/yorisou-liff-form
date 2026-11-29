/**
 * 提携先向け支援依頼フォーム（LINEなしでも利用可）
 * 送信は通常の form POST（GAS_URL へページ遷移）。
 */
(function () {
  "use strict";

  var HOLIDAYS = {
    "2026-01-01": 1, "2026-01-12": 1, "2026-02-11": 1, "2026-02-23": 1,
    "2026-03-20": 1, "2026-04-29": 1, "2026-05-03": 1, "2026-05-04": 1,
    "2026-05-05": 1, "2026-05-06": 1, "2026-07-20": 1, "2026-08-11": 1,
    "2026-09-21": 1, "2026-09-22": 1, "2026-09-23": 1, "2026-10-12": 1,
    "2026-11-03": 1, "2026-11-23": 1,
    "2027-01-01": 1, "2027-01-11": 1, "2027-02-11": 1, "2027-02-23": 1,
    "2027-03-21": 1, "2027-04-29": 1, "2027-05-03": 1, "2027-05-04": 1,
    "2027-05-05": 1, "2027-07-19": 1, "2027-08-11": 1, "2027-09-20": 1,
    "2027-09-23": 1, "2027-10-11": 1, "2027-11-03": 1, "2027-11-23": 1
  };

  var $ = function (id) { return document.getElementById(id); };

  function gasUrl() {
    var cfg = window.PARTNER_FORM_CONFIG || {};
    return String(cfg.GAS_URL || "").trim();
  }

  function todayJST() {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Tokyo",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).format(new Date());
  }

  function isTestMode() {
    try {
      return new URLSearchParams(window.location.search).get("test") === "1";
    } catch (e) {
      return false;
    }
  }

  function valueOf(id) {
    var el = $(id);
    return el ? String(el.value || "").trim() : "";
  }

  function isShushin() {
    return valueOf("supportType") === "受診同行";
  }

  function isNoPreferredDate() {
    var el = $("noPreferredDate");
    return !!(el && el.checked);
  }

  function parseMinutes(hhmm) {
    if (!hhmm) return null;
    var m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(hhmm);
    if (!m) return null;
    return Number(m[1]) * 60 + Number(m[2]);
  }

  function inSupportWindow(hhmm) {
    var mins = parseMinutes(hhmm);
    if (mins == null) return false;
    return mins >= 8 * 60 + 30 && mins <= 16 * 60;
  }

  function weekdayOrHolidayMessage(iso) {
    if (!iso) return "";
    var parts = iso.split("-");
    if (parts.length !== 3) return "希望日の形式を確認してください。";
    var d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
    if (d.getFullYear() !== Number(parts[0]) || d.getMonth() + 1 !== Number(parts[1]) || d.getDate() !== Number(parts[2])) {
      return "希望日の形式を確認してください。";
    }
    var day = d.getDay();
    if (day === 0 || day === 6) return "希望日は平日のみ選べます（土日は受け付けていません）。";
    if (HOLIDAYS[iso]) return "希望日は平日のみ選べます（祝日は受け付けていません）。";
    return "";
  }

  function setError(fieldId, message) {
    var card = document.querySelector('[data-field="' + fieldId + '"]');
    if (!card) return;
    card.classList.add("invalid");
    var err = card.querySelector(".field-error");
    if (err) {
      err.hidden = !message;
      err.textContent = message || "";
    }
  }

  function clearError(fieldId) {
    var card = document.querySelector('[data-field="' + fieldId + '"]');
    if (!card) return;
    card.classList.remove("invalid");
    var err = card.querySelector(".field-error");
    if (err) {
      err.hidden = true;
      err.textContent = "";
    }
  }

  function clearAllErrors() {
    document.querySelectorAll(".q-card.invalid").forEach(function (el) {
      el.classList.remove("invalid");
    });
    document.querySelectorAll(".field-error").forEach(function (el) {
      el.hidden = true;
      el.textContent = "";
    });
    var fe = $("form-error");
    if (fe) {
      fe.hidden = true;
      fe.textContent = "";
    }
  }

  function toggleConditional() {
    var shushin = isShushin();
    var type = valueOf("supportType");
    $("fields-shushin").hidden = !type || !shushin;
    $("fields-other").hidden = !type || shushin;
  }

  function toggleNoPreferredDate() {
    var noDate = isNoPreferredDate();
    var input = $("preferredDate");
    if (!input) return;
    input.disabled = noDate;
    if (noDate) {
      input.value = "";
      clearError("preferredDate");
    }
  }

  function validate() {
    clearAllErrors();
    var errors = [];
    function req(id, label, val) {
      if (!val) errors.push({ id: id, message: label + "を入力してください。" });
    }

    req("requesterOrg", "依頼元事業所", valueOf("requesterOrg"));
    req("requesterName", "依頼者名", valueOf("requesterName"));
    req("requesterContact", "ご連絡先", valueOf("requesterContact"));
    req("clientName", "利用者名", valueOf("clientName"));
    req("supportType", "支援の種類", valueOf("supportType"));

    if (isNoPreferredDate()) {
      /* ok */
    } else {
      var date = valueOf("preferredDate");
      if (!date) {
        errors.push({ id: "preferredDate", message: "希望日を入力してください。" });
      } else {
        var dateMsg = weekdayOrHolidayMessage(date);
        if (dateMsg) errors.push({ id: "preferredDate", message: dateMsg });
      }
    }

    if (isShushin()) {
      req("pickupPlace", "お迎え場所", valueOf("pickupPlace"));
      var pickup = valueOf("pickupTime");
      if (!pickup) {
        errors.push({ id: "pickupTime", message: "お迎え時間を入力してください。" });
      } else if (!inSupportWindow(pickup)) {
        errors.push({ id: "pickupTime", message: "お迎え時間は 8:30〜16:00 で指定してください。" });
      }
      req("hospital", "病院・施設名", valueOf("hospital"));
      req("department", "診療科", valueOf("department"));
      var appt = valueOf("appointmentTime");
      if (!appt) {
        errors.push({ id: "appointmentTime", message: "予約時間を入力してください。" });
      } else if (!inSupportWindow(appt)) {
        errors.push({ id: "appointmentTime", message: "予約時間は 8:30〜16:00 で指定してください。" });
      } else if (pickup && inSupportWindow(pickup) && parseMinutes(appt) <= parseMinutes(pickup)) {
        errors.push({ id: "appointmentTime", message: "予約時間はお迎え時間より後にしてください。" });
      }
    } else if (valueOf("supportType")) {
      var start = valueOf("startTime");
      if (start && !inSupportWindow(start)) {
        errors.push({ id: "startTime", message: "開始時間は 8:30〜16:00 で指定してください。" });
      }
    }

    var paid = document.querySelector('input[name="paid"]:checked');
    if (!paid) errors.push({ id: "paid", message: "有償または無償を選んでください。" });


    errors.forEach(function (e) { setError(e.id, e.message); });
    return errors;
  }

  function onSubmit(ev) {
    ev.preventDefault();
    var errors = validate();
    if (errors.length) {
      var first = document.querySelector('[data-field="' + errors[0].id + '"]');
      if (first) first.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    var url = gasUrl();
    if (!url) {
      var fe = $("form-error");
      fe.hidden = false;
      fe.textContent = "送信先がまだ設定されていないため、送信できません。";
      return;
    }
    $("partner-form").action = url;
    $("partner-form").submit();
  }

  /* ===== 利用者名の候補検索 =====
   * GAS の doGet(action=search) に問い合わせ、氏名とフリガナだけを受け取る。
   * 失敗しても入力は自由記入でそのまま続けられる。 */
  function searchUrl() {
    var cfg = window.PARTNER_FORM_CONFIG || {};
    return String(cfg.SEARCH_URL || cfg.GAS_URL || "").trim();
  }

  function setupClientSearch() {
    var input = $("clientName");
    var list = $("clientName-suggest");
    var kanaInput = $("clientKana");
    if (!input || !list) return;

    var MIN_CHARS = 2;
    var DEBOUNCE_MS = 300;
    var timer = null;
    var seq = 0;
    var items = [];
    var active = -1;
    var composing = false;
    var lastQuery = "";
    var cache = {};
    var kanaAutoFilled = false;

    function normalize(q) {
      return String(q || "").replace(/[\u3000\s]+/g, " ").trim();
    }

    function close() {
      list.hidden = true;
      list.innerHTML = "";
      items = [];
      active = -1;
      input.setAttribute("aria-expanded", "false");
      input.removeAttribute("aria-activedescendant");
    }

    function setActive(i) {
      var lis = list.querySelectorAll("li[role=option]");
      lis.forEach(function (li, idx) {
        var on = idx === i;
        li.classList.toggle("active", on);
        li.setAttribute("aria-selected", on ? "true" : "false");
        if (on) {
          input.setAttribute("aria-activedescendant", li.id);
          if (li.scrollIntoView) li.scrollIntoView({ block: "nearest" });
        }
      });
      active = i;
    }

    function choose(i) {
      var item = items[i];
      if (!item) return;
      input.value = item.name;
      if (kanaInput && item.kana && (!kanaInput.value || kanaAutoFilled)) {
        kanaInput.value = item.kana;
        kanaAutoFilled = true;
        clearError("clientKana");
      }
      clearError("clientName");
      lastQuery = normalize(item.name);
      close();
    }

    function render(results) {
      list.innerHTML = "";
      items = results || [];
      active = -1;
      if (!items.length) {
        close();
        return;
      }
      items.forEach(function (item, idx) {
        var li = document.createElement("li");
        li.id = "clientName-opt-" + idx;
        li.setAttribute("role", "option");
        li.setAttribute("aria-selected", "false");
        var n = document.createElement("span");
        n.className = "s-name";
        n.textContent = item.name;
        li.appendChild(n);
        if (item.kana) {
          var k = document.createElement("span");
          k.className = "s-kana";
          k.textContent = item.kana;
          li.appendChild(k);
        }
        /* mousedown の既定動作を止めて、タップ時に入力欄の blur で閉じないようにする */
        li.addEventListener("mousedown", function (ev) { ev.preventDefault(); });
        li.addEventListener("click", function () { choose(idx); });
        list.appendChild(li);
      });
      var note = document.createElement("li");
      note.className = "s-note";
      note.setAttribute("aria-hidden", "true");
      note.textContent = "候補にない場合は、そのまま入力してください。";
      note.addEventListener("mousedown", function (ev) { ev.preventDefault(); });
      list.appendChild(note);
      list.hidden = false;
      input.setAttribute("aria-expanded", "true");
    }

    function fetchResults(q) {
      if (cache[q]) return Promise.resolve(cache[q]);
      var base = searchUrl();
      if (!base) return Promise.resolve([]);
      var url = base + (base.indexOf("?") >= 0 ? "&" : "?") +
        "action=search&q=" + encodeURIComponent(q);
      return fetch(url, { method: "GET", redirect: "follow", credentials: "omit" })
        .then(function (res) {
          if (!res.ok) throw new Error("HTTP " + res.status);
          return res.json();
        })
        .then(function (data) {
          var results = (data && data.ok && Array.isArray(data.results)) ? data.results : [];
          results = results.filter(function (r) { return r && r.name; }).slice(0, 10).map(function (r) {
            return { name: String(r.name), kana: String(r.kana || "") };
          });
          cache[q] = results;
          return results;
        });
    }

    function runSearch() {
      var q = normalize(input.value);
      if (q.replace(/ /g, "").length < MIN_CHARS) {
        lastQuery = q;
        close();
        return;
      }
      if (q === lastQuery && !list.hidden) return;
      lastQuery = q;
      var my = ++seq;
      fetchResults(q).then(function (results) {
        if (my !== seq || document.activeElement !== input) return;
        /* 候補と完全一致し1件だけなら出さない（選択済みとみなす） */
        if (results.length === 1 && results[0].name === input.value.trim()) {
          close();
          return;
        }
        render(results);
      }).catch(function () {
        if (my === seq) close();
      });
    }

    function schedule() {
      if (timer) clearTimeout(timer);
      timer = setTimeout(runSearch, DEBOUNCE_MS);
    }

    input.addEventListener("compositionstart", function () { composing = true; });
    input.addEventListener("compositionend", function () { composing = false; schedule(); });
    /* IME変換中も 300ms 止まれば検索する（スマホの予測変換対策） */
    input.addEventListener("input", schedule);
    input.addEventListener("focus", function () {
      if (normalize(input.value).replace(/ /g, "").length >= MIN_CHARS) {
        lastQuery = "";
        schedule();
      }
    });
    input.addEventListener("blur", function () {
      if (timer) clearTimeout(timer);
      seq++;
      setTimeout(close, 150);
    });
    input.addEventListener("keydown", function (ev) {
      if (list.hidden || !items.length) return;
      if (ev.key === "ArrowDown") {
        ev.preventDefault();
        setActive(active + 1 >= items.length ? 0 : active + 1);
      } else if (ev.key === "ArrowUp") {
        ev.preventDefault();
        setActive(active <= 0 ? items.length - 1 : active - 1);
      } else if (ev.key === "Enter" && !ev.isComposing && active >= 0) {
        ev.preventDefault();
        choose(active);
      } else if (ev.key === "Escape") {
        close();
      }
    });
    if (kanaInput) {
      kanaInput.addEventListener("input", function () { kanaAutoFilled = false; });
    }

    return { close: close };
  }

  function start() {
    var form = $("partner-form");
    var url = gasUrl();
    if (url) form.action = url;

    if (isTestMode()) {
      $("test-badge").hidden = false;
      $("test-flag").value = "true";
    } else {
      $("test-flag").value = "";
      $("test-flag").disabled = true;
    }

    $("preferredDate").min = todayJST();
    $("supportType").addEventListener("change", toggleConditional);
    $("noPreferredDate").addEventListener("change", toggleNoPreferredDate);
    toggleConditional();
    toggleNoPreferredDate();

    var clientSearch = setupClientSearch();

    form.addEventListener("submit", onSubmit);
    $("btn-clear").addEventListener("click", function () {
      form.reset();
      if (clientSearch) clientSearch.close();
      $("test-flag").disabled = !isTestMode();
      if (isTestMode()) $("test-flag").value = "true";
      toggleConditional();
      toggleNoPreferredDate();
      clearAllErrors();
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();
