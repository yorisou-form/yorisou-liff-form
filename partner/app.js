/**
 * 提携先向け支援依頼フォーム（LINEなしでも利用可）
 * 送信は通常の form POST（GAS_URL へページ遷移）。
 *
 * 2026-12 改修（docs/form_review.md）
 *  - 業務タグ：支援の種類 → businessTag（config.js の BUSINESS_TAG_MAP）
 *  - エリア区分 area ＋ 職員が最初に向かう場所 serviceAddressType / serviceAddress
 *  - 利用者の特定キー：候補選択で clientId（選ばないときは氏名のみ。2026-12-11 ふりがな・生年月日の入力欄は廃止）
 *  - 想定所要時間 estimatedDurationMin と eventStart / estimatedEnd
 *  - 依頼元：その他のとき 所属 requesterOrg・連絡先 requesterContact。申し送り handover
 *  - 祝日表に 2027-03-22（振替休日）を追加
 *  - 提携先キー：URL の ?k= を端末に保存してアドレスバーから消し、候補検索（k）と送信（partnerKey）に付ける
 *  - 候補を選んだら、その方の住民票住所（区）を clientArea で送る（カレンダーのタイトル（区）に使う）
 *
 * 2026-12-08 改修（本番稼働で出た現場の要望）
 *  - 受診同行：希望日・お迎え時間・予約時間を任意に（外来受診で日時が決まっていなくても送れる）。
 *    希望日が空欄なら noPreferredDate=true で送る（Bot が最短の空き枠へ【仮】で登録する）
 *  - 受診同行にも 希望時間帯（午前／午後／いつでも）を出す（timeSlot。午前受付だけの病院が多いため）
 *  - 利用者名の候補の先頭に「登録済みの方は必ずタップして選ぶ」案内。候補が出たのに選ばずに離れたら注意を出す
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
    "2027-03-21": 1, "2027-03-22": 1, "2027-04-29": 1, "2027-05-03": 1,
    "2027-05-04": 1, "2027-05-05": 1, "2027-07-19": 1, "2027-08-11": 1,
    "2027-09-20": 1, "2027-09-23": 1, "2027-10-11": 1, "2027-11-03": 1,
    "2027-11-23": 1
  };

  var $ = function (id) { return document.getElementById(id); };

  function cfg() {
    return window.PARTNER_FORM_CONFIG || {};
  }

  function gasUrl() {
    return String(cfg().GAS_URL || "").trim();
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

  /* ===== 提携先キー =====
   * よりそうが提携先ごとに配る URL（…/partner/?k=キー）のキーを端末に保存し、アドレスバーからは消す。
   * 次からは ?k= なしで開いても保存したキーを使う。キーは画面に出さない。 */
  var PARTNER_KEY_STORAGE = "yorisou_partner_key";
  var PARTNER_KEY_RE = /^[A-Za-z0-9_-]{8,64}$/;
  var partnerKey = "";

  function loadPartnerKey() {
    var fromUrl = "";
    try {
      var url = new URL(window.location.href);
      fromUrl = String(url.searchParams.get("k") || "").trim();
      if (url.searchParams.has("k")) {
        url.searchParams.delete("k");
        if (window.history && window.history.replaceState) {
          window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
        }
      }
    } catch (e) {
      fromUrl = "";
    }
    if (PARTNER_KEY_RE.test(fromUrl)) {
      try { window.localStorage.setItem(PARTNER_KEY_STORAGE, fromUrl); } catch (e) { /* 保存できない端末ではこの画面の間だけ使う */ }
      return fromUrl;
    }
    try {
      var saved = String(window.localStorage.getItem(PARTNER_KEY_STORAGE) || "");
      return PARTNER_KEY_RE.test(saved) ? saved : "";
    } catch (e) {
      return "";
    }
  }

  function applyPartnerKeyField() {
    var el = $("partnerKey");
    if (!el) return;
    el.value = partnerKey;
    el.disabled = !partnerKey;
  }

  function valueOf(id) {
    var el = $(id);
    return el ? String(el.value || "").trim() : "";
  }

  function radioValue(name) {
    var el = document.querySelector('input[name="' + name + '"]:checked');
    return el ? el.value : "";
  }

  function isNoPreferredDate() {
    var el = $("noPreferredDate");
    return !!(el && el.checked);
  }

  function isDeadlineType(type) {
    type = type || valueOf("supportType");
    return type === "手続き同行" || type === "買物支援";
  }

  /* 希望日を空欄のまま送れる種類（2026-12-08：受診同行。外来受診で日が決まっていないことがあるため） */
  function isDateOptionalType(type) {
    type = type || valueOf("supportType");
    return type === "受診同行";
  }

  function updateDateFieldMode() {
    var deadline = isDeadlineType();
    var optional = isDateOptionalType();
    var label = $("date-label");
    var noLabel = $("no-date-label");
    var hint = $("date-hint");
    var star = $("date-req");
    var noWrap = $("noPreferredDateWrap");
    if (label) label.textContent = deadline ? "いつまでに" : "希望日";
    if (noLabel) noLabel.textContent = deadline ? "期限なし／いつでもよい" : "希望日なし";
    if (star) star.hidden = optional;
    /* 受診同行は空欄＝日程未定なので「希望日なし」のチェックは出さない（送信時に空欄なら付ける） */
    if (noWrap) noWrap.hidden = optional;
    var noPref = $("noPreferredDate");
    /* 受診同行では画面に出さないので外す。送信時に自動で付けた分（data-auto）も、ほかの種類に変えたら外す */
    if (noPref && noPref.checked && (optional || noPref.getAttribute("data-auto") === "1")) {
      noPref.checked = false;
      toggleNoPreferredDate();
    }
    if (noPref) noPref.removeAttribute("data-auto");
    if (hint) {
      hint.textContent = deadline
        ? "この日までに支援をお願いします。土日・祝日は選べません。期限が特にないときは「期限なし／いつでもよい」を選んでください。"
        : optional
          ? "受診日が決まっていなければ空欄のままで構いません（担当が空いている最短の日で仮の予定を入れ、ご連絡します）。土日・祝日は選べません。"
          : "まだ日が決まっていないときだけ「希望日なし」を選んでください。土日・祝日は選べません。";
    }
  }

  /* 希望の時間帯：受診同行は「希望時間帯」・3つめは「いつでも」。手続き同行・買物支援は従来どおり「どちらでもよい」 */
  function updateTimeSlotMode() {
    var medical = valueOf("supportType") === "受診同行";
    var label = $("timeSlot-label");
    var any = $("timeSlotAny");
    var anyLabel = $("timeSlotAny-label");
    var hint = $("timeSlot-hint");
    if (label) label.textContent = medical ? "希望時間帯" : "希望の時間帯";
    if (any) any.value = medical ? "いつでも" : "どちらでもよい";
    if (anyLabel) anyLabel.textContent = medical ? "いつでも" : "どちらでもよい";
    if (hint) {
      hint.hidden = !medical;
      hint.textContent = medical
        ? "午前受付だけの病院なら「午前」を選んでください。お迎え時間が決まっていないとき、この時間帯で担当の空きを探します。"
        : "";
    }
  }

  function parseMinutes(hhmm) {
    if (!hhmm) return null;
    var m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(hhmm);
    if (!m) return null;
    return Number(m[1]) * 60 + Number(m[2]);
  }

  function formatMinutes(mins) {
    if (mins == null || isNaN(mins)) return "";
    mins = Math.max(0, Math.min(mins, 23 * 60 + 59));
    var h = Math.floor(mins / 60);
    var m = mins % 60;
    return ("0" + h).slice(-2) + ":" + ("0" + m).slice(-2);
  }

  function inSupportWindow(hhmm) {
    var mins = parseMinutes(hhmm);
    if (mins == null) return false;
    return mins >= 8 * 60 + 30 && mins <= 16 * 60;
  }

  function weekdayOrHolidayMessage(iso, label) {
    label = label || "希望日";
    if (!iso) return "";
    var parts = iso.split("-");
    if (parts.length !== 3) return label + "の形式を確認してください。";
    var d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
    if (d.getFullYear() !== Number(parts[0]) || d.getMonth() + 1 !== Number(parts[1]) || d.getDate() !== Number(parts[2])) {
      return label + "の形式を確認してください。";
    }
    var day = d.getDay();
    if (day === 0 || day === 6) return label + "は平日のみ選べます（土日は受け付けていません）。";
    if (HOLIDAYS[iso]) return label + "は平日のみ選べます（祝日は受け付けていません）。";
    return "";
  }

  /* 全角数字・記号を半角へ（電話番号用） */
  function toHalfWidthDigits(s) {
    return String(s || "")
      .replace(/[０-９]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); })
      .replace(/[－ー―‐]/g, "-")
      .replace(/（/g, "(")
      .replace(/）/g, ")");
  }

  function isValidPhone(s) {
    var v = toHalfWidthDigits(s).trim();
    if (!/^[\d\-() ]+$/.test(v)) return false;
    return /^0\d{9,10}$/.test(v.replace(/\D/g, ""));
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

  /* カードの表示切替。隠した項目は disabled にして送信しない */
  function showCard(sec, show) {
    sec.hidden = !show;
    sec.querySelectorAll("input, textarea, select").forEach(function (el) {
      el.disabled = !show;
    });
    if (!show) {
      var f = sec.getAttribute("data-field");
      if (f) clearError(f);
    }
  }

  /* 支援の種類ごとの表示ラベル（指定がなければHTMLの既定ラベル） */
  var LABELS = {
    place: {
      "買物支援": ["お迎え先・訪問先", "例：ご自宅、○○施設"],
      "手続き同行": ["お迎え先", "ご自宅の住所、施設名など"]
    },
    fromPlace: {
      /* 2026-12：出発元は「職員が最初に向かう場所」で補完できるので任意にした */
      "転院・送迎": ["出発元（病院）", "例：○○病院 3階病棟"],
      "施設入居": ["出発元", "例：ご自宅、○○病院"]
    },
    toPlace: {
      "転院・送迎": ["到着先", "例：△△病院", true],
      "施設入居": ["入居先施設名", "例：○○ホーム", true]
    },
    belongings: { "手続き同行": ["必要な書類・持ち物", "例：印鑑、本人確認書類、委任状"] }
  };
  var defaultLabels = {};

  function applyLabel(field, type) {
    var input = $(field);
    var label = document.querySelector('label[for="' + field + '"]');
    if (!input || !label || !label.firstChild) return;
    if (!defaultLabels[field]) {
      defaultLabels[field] = [label.firstChild.nodeValue, input.getAttribute("placeholder") || ""];
    }
    var over = (LABELS[field] && LABELS[field][type]) || defaultLabels[field];
    label.firstChild.nodeValue = over[0];
    input.setAttribute("placeholder", over[1]);
    if (over.length > 2 || label.querySelector(".req[data-dyn]")) {
      var star = label.querySelector(".req[data-dyn]");
      if (over[2] && !star) {
        star = document.createElement("span");
        star.className = "req";
        star.setAttribute("data-dyn", "");
        star.textContent = "*";
        label.appendChild(star);
      } else if (!over[2] && star) {
        star.remove();
      }
    }
  }

  /* data-types に今の支援の種類を含む項目だけ表示 */
  function toggleConditional() {
    var type = valueOf("supportType");
    document.querySelectorAll("[data-types]").forEach(function (sec) {
      var types = sec.getAttribute("data-types").split(",");
      showCard(sec, !!type && types.indexOf(type) >= 0);
    });
    Object.keys(LABELS).forEach(function (f) { applyLabel(f, type); });
    syncServiceAddress();
    updateDateFieldMode();
    updateTimeSlotMode();
    applyDefaultDuration(type);
    updateEndEstimate();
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

  /* ===== 依頼者 ===== */
  var REQUESTER_OTHER = "__other__";

  function isRequesterOther() {
    var sel = $("requesterSelect");
    return !!(sel && sel.value === REQUESTER_OTHER);
  }

  /* 送信値は従来どおり name=requesterName。職員名か、その他の直接入力。
   * その他のときだけ 所属・連絡先 を表示する。 */
  function syncRequesterName() {
    var sel = $("requesterSelect");
    var other = $("requesterOther");
    var hidden = $("requesterName");
    var wrap = $("requesterOtherWrap");
    var isOther = isRequesterOther();
    if (wrap) wrap.hidden = !isOther;
    if (other) {
      other.disabled = !isOther;
      if (!isOther) other.value = "";
    }
    if (hidden) {
      hidden.value = isOther ? (other ? String(other.value || "").trim() : "") : (sel ? String(sel.value || "").trim() : "");
    }
    document.querySelectorAll("[data-requester-other]").forEach(function (sec) {
      showCard(sec, isOther);
    });
  }

  /* ===== 利用者（候補から選んだら clientId。選ばなければ氏名だけで送る） ===== */
  var selectedClient = { id: "", name: "" };

  function normalizeName(q) {
    return String(q || "").replace(/[　\s]+/g, " ").trim();
  }

  function setSelectedClient(item) {
    selectedClient = item && item.id ? { id: String(item.id), name: normalizeName(item.name) } : { id: "", name: "" };
    var hidden = $("clientId");
    if (hidden) hidden.value = selectedClient.id;
    var areaHidden = $("clientArea");
    if (areaHidden) areaHidden.value = selectedClient.id && item.area ? String(item.area) : "";
    var badge = $("clientSelected");
    if (badge) badge.hidden = !selectedClient.id;
    if (selectedClient.id) showUnselectedWarning(false);
    /* 選んだ方の ふりがな／区 を表示して取り違えに気づけるようにする（登録番号は出さない） */
    var detail = $("clientSelectedDetail");
    if (detail) detail.textContent = selectedClient.id ? clientSubText(item) : "";
  }

  /* 候補が出たのに選ばずに離れたときの注意（送信は止めない。初めての方はそのまま送れる） */
  function showUnselectedWarning(show) {
    var el = $("clientName-unselected");
    if (el) el.hidden = !show;
  }

  /* 候補の補足表示「ふりがな／区」。どちらも無ければ空 */
  function clientSubText(item) {
    if (!item) return "";
    return [item.kana, item.area].filter(function (s) { return s; }).join("／");
  }

  /* 候補で選んだ後に氏名を書き換えたら、選択を取り消す（取り違え防止） */
  function onClientNameEdited() {
    if (selectedClient.id && normalizeName(valueOf("clientName")) !== selectedClient.name) {
      setSelectedClient(null);
    }
  }

  /* ===== エリア・最初に向かう場所 ===== */
  /* 「出発元」の欄を持つ支援の種類（2026-12-11：自宅以外の住所はこの欄に入力してもらう） */
  function hasOwnFromPlace(type) {
    type = type || valueOf("supportType");
    return type === "転院・送迎" || type === "施設入居";
  }

  /* 「自宅以外」を選び、かつ出発元の欄に入力してもらう場合（出発元が必須になる） */
  function fromPlaceRequired() {
    return hasOwnFromPlace() && radioValue("serviceAddressType") === "address";
  }

  function syncServiceAddress() {
    var type = radioValue("serviceAddressType");
    var wrap = $("serviceAddressWrap");
    var input = $("serviceAddress");
    var isAddress = type === "address";
    var showInput = isAddress && !hasOwnFromPlace();
    if (wrap) wrap.hidden = !showInput;
    if (input) {
      input.disabled = !showInput;
      /* 支援の種類を切り替えただけでは入力済みの内容を消さない（自宅に戻したときだけ消す） */
      if (!isAddress) input.value = "";
    }
    var note = $("serviceAddressFromHint");
    if (note) note.hidden = !fromPlaceRequired();
    syncFromPlaceRequired();
  }

  /* 自宅以外を選んだときだけ、出発元に必須マークと案内文を出す */
  function syncFromPlaceRequired() {
    var label = document.querySelector('label[for="fromPlace"]');
    var hint = $("fromPlace-hint");
    var req = fromPlaceRequired();
    if (label) {
      var star = label.querySelector(".req[data-fp]");
      if (req && !star) {
        star = document.createElement("span");
        star.className = "req";
        star.setAttribute("data-fp", "");
        star.textContent = "*";
        label.appendChild(star);
      } else if (!req && star) {
        star.remove();
      }
    }
    if (hint) {
      if (!hint.hasAttribute("data-default")) hint.setAttribute("data-default", hint.textContent);
      hint.textContent = req
        ? "「職員が最初に向かう場所」で自宅以外を選んだので、出発元の入力が必要です。番地まで分かると、移動時間を正しく計算できます。"
        : hint.getAttribute("data-default");
    }
    if (!req) clearError("fromPlace");
  }

  /* 種類ごとの「最初に向かう場所」の既存項目。空欄なら送信時に補完する */
  function firstPlaceField(type) {
    if (type === "受診同行") return "pickupPlace";
    if (type === "転院・送迎" || type === "施設入居") return "fromPlace";
    if (type) return "place";
    return "";
  }

  function serviceAddressText() {
    var t = radioValue("serviceAddressType");
    if (t === "home") return "利用者の自宅";
    if (t === "address") {
      var el = $("serviceAddress");
      return el && !el.disabled ? valueOf("serviceAddress") : "";
    }
    return "";
  }

  function autoFillFirstPlace() {
    var field = firstPlaceField(valueOf("supportType"));
    var el = field ? $(field) : null;
    if (!el || el.disabled) return;
    if (!String(el.value || "").trim()) el.value = serviceAddressText();
  }

  /* ===== 想定所要時間・終了見込み ===== */
  var durationTouched = false;

  function applyDefaultDuration(type) {
    if (durationTouched || !type) return;
    var map = cfg().DEFAULT_DURATION_MIN || {};
    var sel = $("durationSelect");
    var v = map[type];
    if (!sel || v == null) return;
    var opt = sel.querySelector('option[value="' + v + '"]');
    if (opt) {
      sel.value = String(v);
      clearError("estimatedDuration");
    }
  }

  function durationMinutes() {
    var v = valueOf("durationSelect");
    var n = parseInt(v, 10);
    return isNaN(n) ? null : n;
  }

  /* 予定の開始基準時刻（手続き同行・買物支援は時間帯だけなので空） */
  function eventStartFor(type) {
    switch (type) {
      case "受診同行": return valueOf("pickupTime");
      case "転院・送迎": return valueOf("dischargeTime");
      case "施設入居": return valueOf("facilityArrivalTime");
      case "入退院支援":
      case "その他": return valueOf("startTime");
      default: return "";
    }
  }

  function estimateEnd(type) {
    var start = parseMinutes(eventStartFor(type));
    var dur = durationMinutes();
    if (start == null || dur == null) return "";
    var end = start + dur;
    if (type === "転院・送迎") {
      var arrival = parseMinutes(valueOf("arrivalTime"));
      if (arrival != null && arrival > end) end = arrival;
    }
    return formatMinutes(end);
  }

  function updateEndEstimate() {
    var box = $("end-estimate");
    if (!box) return;
    var type = valueOf("supportType");
    var start = eventStartFor(type);
    var end = estimateEnd(type);
    if (!start || !end) {
      box.hidden = true;
      box.textContent = "";
      box.classList.remove("warn");
      return;
    }
    var warnAt = parseMinutes(String(cfg().LATE_END_WARN || "17:30"));
    var late = warnAt != null && parseMinutes(end) > warnAt;
    box.textContent = "予定：" + start + "〜" + end + "（終了見込み）" +
      (late ? "　終了が " + cfg().LATE_END_WARN + " を過ぎる見込みです。時間の調整をご相談することがあります。" : "");
    box.classList.toggle("warn", late);
    box.hidden = false;
  }

  /* 送信直前に、カレンダー連携用の hidden 項目を埋める */
  function applyCalendarFields() {
    var type = valueOf("supportType");
    var map = cfg().BUSINESS_TAG_MAP || {};
    $("businessTag").value = map[type] || type;
    var dur = durationMinutes();
    $("estimatedDurationMin").value = dur == null ? "" : String(dur);
    $("eventStart").value = eventStartFor(type);
    $("estimatedEnd").value = estimateEnd(type);
    var contact = $("requesterContact");
    if (contact && !contact.disabled) contact.value = toHalfWidthDigits(contact.value).trim();
  }

  /* ===== 入力チェック ===== */
  function validate() {
    clearAllErrors();
    var errors = [];
    function req(id, label, val) {
      if (!val) errors.push({ id: id, message: label + "を入力してください。" });
    }

    syncRequesterName();
    var requesterSel = valueOf("requesterSelect");
    if (!requesterSel) {
      errors.push({ id: "requesterName", message: "依頼者を選んでください。" });
    } else if (requesterSel === REQUESTER_OTHER) {
      req("requesterName", "依頼者名", valueOf("requesterName"));
      req("requesterOrg", "所属・事業所名", valueOf("requesterOrg"));
      var tel = valueOf("requesterContact");
      if (!tel) errors.push({ id: "requesterContact", message: "ご連絡先の電話番号を入力してください。" });
      else if (!isValidPhone(tel)) errors.push({ id: "requesterContact", message: "電話番号は 093-000-0000 のように、市外局番から入力してください。" });
    } else {
      req("requesterName", "依頼者", valueOf("requesterName"));
    }

    req("clientName", "利用者名", valueOf("clientName"));

    req("supportType", "支援の種類", valueOf("supportType"));

    /* いつまでに、は助詞が重なるので、エラー文の主語は「期限」にする */
    var dateSubject = isDeadlineType() ? "期限" : "希望日";
    if (!isNoPreferredDate()) {
      var date = valueOf("preferredDate");
      if (!date) {
        if (!isDateOptionalType()) errors.push({ id: "preferredDate", message: dateSubject + "を入力してください。" });
      } else {
        var dateMsg = weekdayOrHolidayMessage(date, dateSubject);
        if (dateMsg) errors.push({ id: "preferredDate", message: dateMsg });
      }
    }

    if (!valueOf("area")) errors.push({ id: "area", message: "支援先のエリアを選んでください。" });
    var addrType = radioValue("serviceAddressType");
    if (!addrType) {
      errors.push({ id: "serviceAddress", message: "職員が最初に向かう場所を選んでください。" });
    } else if (addrType === "address" && hasOwnFromPlace()) {
      /* 転院・送迎／施設入居：住所の入力欄は出さず、出発元（必須）に入力してもらう */
      if (!valueOf("fromPlace")) errors.push({ id: "fromPlace", message: "出発元の住所または施設名を入力してください。" });
    } else if (addrType === "address" && !valueOf("serviceAddress")) {
      errors.push({ id: "serviceAddress", message: "住所または施設名を入力してください。" });
    }

    function optionalTime(id, label) {
      var v = valueOf(id);
      if (v && !inSupportWindow(v)) {
        errors.push({ id: id, message: label + "は 8:30〜16:00 で指定してください。" });
      }
    }

    var type = valueOf("supportType");
    if (type === "受診同行") {
      /* お迎え先は空欄なら「職員が最初に向かう場所」で補完する。
       * 2026-12-08：お迎え時間・予約時間は任意（入れたときだけ 8:30〜16:00 と前後を確かめる） */
      var pickup = valueOf("pickupTime");
      if (pickup && !inSupportWindow(pickup)) {
        errors.push({ id: "pickupTime", message: "お迎え時間は 8:30〜16:00 で指定してください。" });
      }
      req("hospital", "病院名", valueOf("hospital"));
      req("department", "受診科", valueOf("department"));
      var appt = valueOf("appointmentTime");
      if (!appt) {
        /* 予約時間なし（任意） */
      } else if (!inSupportWindow(appt)) {
        errors.push({ id: "appointmentTime", message: "予約時間は 8:30〜16:00 で指定してください。" });
      } else if (pickup && inSupportWindow(pickup) && parseMinutes(appt) <= parseMinutes(pickup)) {
        errors.push({ id: "appointmentTime", message: "予約時間はお迎え時間より後にしてください。" });
      }
    } else if (type === "買物支援") {
      req("shoppingList", "買い物リスト", valueOf("shoppingList"));
      if (!radioValue("accompany")) errors.push({ id: "accompany", message: "同行の有無を選んでください。" });
    } else if (type === "手続き同行") {
      req("procedurePlace", "手続き先", valueOf("procedurePlace"));
      req("procedureDetail", "手続き内容", valueOf("procedureDetail"));
      if (!radioValue("procedureAccompany")) errors.push({ id: "procedureAccompany", message: "同行を選んでください。" });
      if (!radioValue("proxyLetter")) errors.push({ id: "proxyLetter", message: "委任状の有無を選んでください。" });
    } else if (type === "転院・送迎") {
      req("toPlace", "到着先", valueOf("toPlace"));
      var ok = {};
      [["dischargeTime", "退院手続き時間"], ["departureTime", "出発時間"], ["arrivalTime", "到着時間"]].forEach(function (t) {
        var v = valueOf(t[0]);
        if (!v) errors.push({ id: t[0], message: t[1] + "を入力してください。" });
        else if (!inSupportWindow(v)) errors.push({ id: t[0], message: t[1] + "は 8:30〜16:00 で指定してください。" });
        else ok[t[0]] = parseMinutes(v);
      });
      if (ok.dischargeTime != null && ok.departureTime != null && ok.departureTime < ok.dischargeTime) {
        errors.push({ id: "departureTime", message: "出発時間は退院手続き時間以降にしてください。" });
      }
      if (ok.departureTime != null && ok.arrivalTime != null && ok.arrivalTime <= ok.departureTime) {
        errors.push({ id: "arrivalTime", message: "到着時間は出発時間より後にしてください。" });
      }
      if (!radioValue("transportMethod")) errors.push({ id: "transportMethod", message: "送迎方法を選んでください。" });
    } else if (type === "施設入居") {
      req("toPlace", "入居先施設名", valueOf("toPlace"));
      var fa = valueOf("facilityArrivalTime");
      if (!fa) errors.push({ id: "facilityArrivalTime", message: "施設到着時間を入力してください。" });
      else if (!inSupportWindow(fa)) errors.push({ id: "facilityArrivalTime", message: "施設到着時間は 8:30〜16:00 で指定してください。" });
      if (!radioValue("facilityContract")) errors.push({ id: "facilityContract", message: "施設契約の有無を選んでください。" });
      if (!radioValue("moveProcedure")) errors.push({ id: "moveProcedure", message: "転居手続きの有無を選んでください。" });
    } else if (type) {
      if (type === "その他") req("otherDetail", "その他の内容", valueOf("otherDetail"));
      optionalTime("startTime", "開始時間");
    }

    if (!valueOf("durationSelect")) {
      errors.push({ id: "estimatedDuration", message: "想定所要時間を選んでください（わからない場合は「わからない」）。" });
    }

    if (!radioValue("paid")) errors.push({ id: "paid", message: "有償または無償を選んでください。" });

    errors.forEach(function (e) { setError(e.id, e.message); });
    return errors;
  }

  function onSubmit(ev) {
    ev.preventDefault();
    var errors = validate();
    if (errors.length) {
      /* 画面の上から最初のエラーへ移動 */
      var first = document.querySelector(".q-card.invalid");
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
    if (!valueOf("submissionId")) $("submissionId").value = newSubmissionId();
    syncRequesterName();
    applyCalendarFields();
    autoFillFirstPlace();
    applyDeadlineSubmitFields();
    applyUndatedSubmitFields();
    $("partner-form").submit();
  }

  /* 受診同行で希望日が空欄なら「希望日なし」として送る（業務管理GAS・Bot は日程未定として最短の空き枠を探す） */
  function applyUndatedSubmitFields() {
    var noPref = $("noPreferredDate");
    if (!noPref || !isDateOptionalType()) return;
    noPref.disabled = false;
    noPref.checked = !valueOf("preferredDate");
    if (noPref.checked) noPref.setAttribute("data-auto", "1");
  }

  /* 手続き同行・買物支援は希望日ではなく期限（deadline）を送り、preferredDate は空にする */
  function applyDeadlineSubmitFields() {
    var deadlineEl = $("deadline");
    var noDeadlineEl = $("noDeadline");
    var pref = $("preferredDate");
    var noPref = $("noPreferredDate");
    if (!deadlineEl || !noDeadlineEl || !pref) return;
    if (isDeadlineType()) {
      var noDate = isNoPreferredDate();
      deadlineEl.disabled = false;
      deadlineEl.value = noDate ? "" : String(pref.value || "").trim();
      noDeadlineEl.disabled = false;
      noDeadlineEl.value = noDate ? "true" : "";
      pref.value = "";
      if (noPref) {
        noPref.checked = false;
        noPref.disabled = true;
      }
    } else {
      deadlineEl.value = "";
      deadlineEl.disabled = true;
      noDeadlineEl.value = "";
      noDeadlineEl.disabled = true;
      if (noPref) noPref.disabled = false;
    }
  }

  /* 送信後に「戻る」で戻ったとき（bfcache）、期限型で消した日付と「期限なし」を元に戻す */
  function restoreAfterBack() {
    var deadlineEl = $("deadline");
    var noDeadlineEl = $("noDeadline");
    var pref = $("preferredDate");
    var noPref = $("noPreferredDate");
    if (noPref) noPref.disabled = false;
    if (isDeadlineType() && deadlineEl && pref) {
      if (deadlineEl.value) pref.value = deadlineEl.value;
      if (noDeadlineEl && noDeadlineEl.value === "true" && noPref) noPref.checked = true;
    }
    /* 受診同行で送信時に付けた「希望日なし」は外す（チェックは画面に出していないので、日付を入れ直せるように） */
    if (noPref && (isDateOptionalType() || noPref.getAttribute("data-auto") === "1")) noPref.checked = false;
    if (noPref) noPref.removeAttribute("data-auto");
    toggleNoPreferredDate();
  }

  /* bfcache を使わない「戻る」：ブラウザが一部の入力（支援の種類・チェックなど）だけを戻すことがあるので、
   * 表示（種類ごとの項目・依頼者・最初に向かう場所）を入力に合わせ直す（2026-12-08） */
  function resyncAfterRestore() {
    toggleConditional();
    var noPref = $("noPreferredDate");
    if (isDateOptionalType() && noPref) noPref.checked = false;
    toggleNoPreferredDate();
    syncRequesterName();
    syncServiceAddress();
  }

  /* ===== 利用者名の候補検索 =====
   * GAS の doGet(action=search) に問い合わせ、氏名・ふりがな・区・登録番号（id）を受け取る。
   * 画面には 氏名＋ふりがな＋区 だけを出し、id は hidden の clientId で送る。
   * 旧GAS（氏名だけ返す）でも動く。失敗しても入力は自由記入でそのまま続けられる。 */
  function searchUrl() {
    var c = cfg();
    return String(c.SEARCH_URL || c.GAS_URL || "").trim();
  }

  function setupClientSearch() {
    var input = $("clientName");
    var list = $("clientName-suggest");
    if (!input || !list) return null;

    var MIN_CHARS = 2;
    var DEBOUNCE_MS = 300;
    var timer = null;
    var seq = 0;
    var items = [];
    var active = -1;
    var lastQuery = "";
    var cache = {};
    var shownWithItems = false; // 今の入力で候補（1件以上）を出したか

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
      setSelectedClient(item);
      clearError("clientName");
      lastQuery = normalizeName(item.name);
      close();
    }

    /* 候補を返さなかった理由（中継GASの notice）ごとの案内 */
    var NOTICE_TEXT = {
      too_many: "候補が多いため表示していません。もう1文字入れてください。",
      key_required: "候補は、よりそうからお知らせした専用のURLで開いたときに表示されます。このまま入力して送信できます。",
      rate_limited: "候補の表示が混み合っています。しばらくしてからお試しください。このまま入力して送信できます。"
    };

    function renderNotice(text) {
      var li = document.createElement("li");
      li.className = "s-note";
      li.setAttribute("role", "status");
      li.textContent = text;
      li.addEventListener("mousedown", function (ev) { ev.preventDefault(); });
      list.appendChild(li);
      list.hidden = false;
      input.setAttribute("aria-expanded", "true");
    }

    function render(results, notice) {
      list.innerHTML = "";
      items = results || [];
      active = -1;
      if (!items.length) {
        close();
        if (notice && NOTICE_TEXT[notice]) renderNotice(NOTICE_TEXT[notice]);
        return;
      }
      /* 先頭の案内：選ばずに送ると「未登録」扱いになるため（2026-12-08） */
      var guide = document.createElement("li");
      guide.className = "s-guide";
      guide.setAttribute("role", "presentation");
      guide.textContent = "既存の登録がある場合は、必ず下の候補をタップして選択してください。";
      guide.addEventListener("mousedown", function (ev) { ev.preventDefault(); });
      list.appendChild(guide);
      shownWithItems = true;
      showUnselectedWarning(false);
      /* 画面には 氏名＋ふりがな＋区 だけを出す。登録番号（id）は表示せず、選んだときに clientId として送る */
      items.forEach(function (item, idx) {
        var li = document.createElement("li");
        li.id = "clientName-opt-" + idx;
        li.setAttribute("role", "option");
        li.setAttribute("aria-selected", "false");
        var n = document.createElement("span");
        n.className = "s-name";
        n.textContent = item.name;
        li.appendChild(n);
        var subText = clientSubText(item);
        if (subText) {
          var sub = document.createElement("span");
          sub.className = "s-sub";
          sub.textContent = subText;
          li.appendChild(sub);
        }
        /* mousedown の既定動作を止めて、タップ時に入力欄の blur で閉じないようにする */
        li.addEventListener("mousedown", function (ev) { ev.preventDefault(); });
        li.addEventListener("click", function () { choose(idx); });
        list.appendChild(li);
      });
      var note = document.createElement("li");
      note.className = "s-note";
      note.setAttribute("aria-hidden", "true");
      note.textContent = "候補にない場合（初めての方）は、そのまま入力してください。";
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
        "action=search&q=" + encodeURIComponent(q) +
        (partnerKey ? "&k=" + encodeURIComponent(partnerKey) : "");
      return fetch(url, { method: "GET", redirect: "follow", credentials: "omit" })
        .then(function (res) {
          if (!res.ok) throw new Error("HTTP " + res.status);
          return res.json();
        })
        .then(function (data) {
          var results = (data && data.ok && Array.isArray(data.results)) ? data.results : [];
          results = results.filter(function (r) { return r && r.name; }).slice(0, 10).map(function (r) {
            return {
              name: String(r.name),
              kana: r.kana == null ? "" : String(r.kana).trim(),
              area: r.area == null ? "" : String(r.area).trim(),
              id: r.id == null ? "" : String(r.id)
            };
          });
          var found = { results: results, notice: data && data.notice ? String(data.notice) : "" };
          /* 回数制限は時間がたてば解けるので、覚えておかない */
          if (found.notice !== "rate_limited") cache[q] = found;
          return found;
        });
    }

    function runSearch() {
      var q = normalizeName(input.value);
      if (q.replace(/ /g, "").length < MIN_CHARS) {
        lastQuery = q;
        close();
        return;
      }
      if (q === lastQuery && !list.hidden) return;
      lastQuery = q;
      var my = ++seq;
      fetchResults(q).then(function (found) {
        if (my !== seq || document.activeElement !== input) return;
        /* 選択済みの方と完全一致なら出さない */
        if (selectedClient.id && normalizeName(input.value) === selectedClient.name) {
          close();
          return;
        }
        render(found.results, found.notice);
      }).catch(function () {
        if (my === seq) close();
      });
    }

    function schedule() {
      if (timer) clearTimeout(timer);
      timer = setTimeout(runSearch, DEBOUNCE_MS);
    }

    input.addEventListener("compositionend", schedule);
    /* IME変換中も 300ms 止まれば検索する（スマホの予測変換対策） */
    input.addEventListener("input", function () {
      onClientNameEdited();
      shownWithItems = false;
      showUnselectedWarning(false);
      schedule();
    });
    input.addEventListener("focus", function () {
      if (normalizeName(input.value).replace(/ /g, "").length >= MIN_CHARS) {
        lastQuery = "";
        schedule();
      }
    });
    input.addEventListener("blur", function () {
      if (timer) clearTimeout(timer);
      seq++;
      setTimeout(function () {
        close();
        /* 候補が出ていたのに選ばなかった */
        showUnselectedWarning(shownWithItems && !selectedClient.id && !!valueOf("clientName"));
      }, 150);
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

    return {
      close: function () {
        close();
        shownWithItems = false;
        showUnselectedWarning(false);
      }
    };
  }

  /* 二重送信の防止：画面を開くたびに1回限りの送信IDを作る。受付完了ページの再読み込みなどで
   * 同じ送信がもう一度届いても、中継GAS は同じIDと同じ内容なら受け付け直さない */
  function newSubmissionId() {
    var bytes = [];
    try {
      var arr = new Uint8Array(16);
      window.crypto.getRandomValues(arr);
      bytes = Array.prototype.slice.call(arr);
    } catch (e) {
      for (var i = 0; i < 16; i++) bytes.push(Math.floor(Math.random() * 256));
    }
    return bytes.map(function (b) { return ("0" + b.toString(16)).slice(-2); }).join("");
  }

  function start() {
    var form = $("partner-form");
    var url = gasUrl();
    if (url) form.action = url;
    $("submissionId").value = newSubmissionId();

    partnerKey = loadPartnerKey();
    applyPartnerKeyField();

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
    $("requesterSelect").addEventListener("change", function () {
      syncRequesterName();
      clearError("requesterName");
    });
    $("requesterOther").addEventListener("input", function () {
      syncRequesterName();
      if (valueOf("requesterOther")) clearError("requesterName");
    });
    document.querySelectorAll('input[name="serviceAddressType"]').forEach(function (el) {
      el.addEventListener("change", function () {
        syncServiceAddress();
        clearError("serviceAddress");
        clearError("fromPlace");
      });
    });
    $("area").addEventListener("change", function () { clearError("area"); });
    $("durationSelect").addEventListener("change", function () {
      durationTouched = true;
      clearError("estimatedDuration");
      updateEndEstimate();
    });
    ["pickupTime", "dischargeTime", "arrivalTime", "facilityArrivalTime", "startTime"].forEach(function (id) {
      var el = $(id);
      if (el) {
        el.addEventListener("input", updateEndEstimate);
        el.addEventListener("change", updateEndEstimate);
      }
    });

    toggleConditional();
    toggleNoPreferredDate();
    syncRequesterName();
    syncServiceAddress();
    setSelectedClient(null);

    var clientSearch = setupClientSearch();

    form.addEventListener("submit", onSubmit);
    $("btn-clear").addEventListener("click", function () {
      form.reset();
      $("submissionId").value = newSubmissionId();
      if (clientSearch) clientSearch.close();
      durationTouched = false;
      $("test-flag").disabled = !isTestMode();
      if (isTestMode()) $("test-flag").value = "true";
      applyPartnerKeyField();
      ["businessTag", "eventStart", "estimatedEnd", "estimatedDurationMin"].forEach(function (id) { $(id).value = ""; });
      setSelectedClient(null);
      toggleConditional();
      toggleNoPreferredDate();
      syncRequesterName();
      syncServiceAddress();
      clearAllErrors();
    });

    window.addEventListener("pageshow", function (ev) {
      if (ev.persisted) restoreAfterBack();
      else resyncAfterRestore();
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();
