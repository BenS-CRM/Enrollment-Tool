(() => {
  "use strict";

  const CFG = window.ENROLL_CONFIG || {};
  const CENTRAL = "America/Chicago";
  const DAY = 86400000;

  /* ---------------------------------------------------------------- data */
  const BASE = "https://api.calendly.com/event_types/";
  const S1 = {
    DIS: "2e3873ce-a717-4056-bcd8-f26320b17fb3",
    Ideal: "dbe0e315-b545-4c7c-981d-5c2ef2234e67",
    Infinity: "b9672217-0610-4f8e-a4c9-02a8997fe7da",
  };
  const NOTIFY360 = [ // sessions 2-5 for DIS
    "2e03eab0-7d0e-4f23-afa5-184e96334a5d", "e2930314-3b15-4275-98f7-95dd9eb26870",
    "7049c1f5-cc0f-40af-be20-3280592e565f", "ec9c1ad4-ac5c-41db-9a2d-7901d17da349",
  ];
  const PLAIN = [ // sessions 2-5 for Ideal and Infinity
    "c0f44479-d348-4c50-ad4d-47af7e943fa3", "f42e0559-bb2f-4b29-9842-eb24034ce0e3",
    "19ac4a66-dc7c-459a-918c-c03fe98bc813", "79f981b7-338e-48fb-b61b-51663cc4be95",
  ];
  const EVENT_TYPES = {};
  for (const k of Object.keys(S1)) {
    EVENT_TYPES[k] = [S1[k], ...(k === "DIS" ? NOTIFY360 : PLAIN)].map((u) => BASE + u);
  }
  const SESSION_NAMES = [
    "Session 1: Messenger and Customers", "Session 2: Surveys and Reviews",
    "Session 3: Impactful Marketing", "Session 4: Automations & Visibility", "Session 5: Deals & Tasks",
  ];
  const ORDER_LABEL = { inorder: "In order", next: "Next available" };
  const COMMON_TZ = [
    ["America/New_York", "Eastern"], ["America/Chicago", "Central"], ["America/Denver", "Mountain"],
    ["America/Phoenix", "Arizona (no daylight time)"], ["America/Los_Angeles", "Pacific"],
    ["America/Anchorage", "Alaska"], ["Pacific/Honolulu", "Hawaii"], ["America/Halifax", "Atlantic"],
    ["America/Toronto", "Toronto"], ["America/Winnipeg", "Winnipeg"], ["America/Edmonton", "Edmonton"],
    ["America/Vancouver", "Vancouver"],
  ];

  /* ------------------------------------------------------------- helpers */
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function h(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === "class") e.className = v;
      else if (k === "text") e.textContent = v;
      else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? "" : v);
    }
    for (const c of kids.flat()) if (c != null && c !== false) e.append(c);
    return e;
  }

  const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

  function parts(ms, tz) {
    const f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
    const o = {};
    for (const p of f.formatToParts(new Date(ms))) o[p.type] = p.value;
    return o;
  }
  function tzOffset(ms, tz) {
    const o = parts(ms, tz);
    return Date.UTC(+o.year, +o.month - 1, +o.day, +o.hour, +o.minute, +o.second) - Math.floor(ms / 1000) * 1000;
  }
  function midnightUtc(y, m, d, tz) { // start of that calendar day in tz, as UTC ms
    const guess = Date.UTC(y, m - 1, d, 0, 0, 0);
    let utc = guess - tzOffset(guess, tz);
    utc = guess - tzOffset(utc, tz);
    return utc;
  }
  function nextMidnight(ms, tz) {
    const o = parts(ms, tz);
    return midnightUtc(+o.year, +o.month, +o.day + 1, tz);
  }
  function fmt(isoStr, tz) {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: tz, weekday: "short", month: "short", day: "numeric", year: "numeric",
      hour: "numeric", minute: "2-digit", timeZoneName: "short",
    }).format(new Date(isoStr));
  }
  const ymd = (ms) => new Date(ms).toISOString().slice(0, 10);

  /* ---------------------------------------------------------------- state */
  let token = null;
  let current = null; // the reviewed batch
  let busy = false;   // true while bookings are being sent
  try { token = sessionStorage.getItem("enroll_token"); } catch (_) { /* storage blocked: fine */ }

  /* ------------------------------------------------------------------ api */
  async function api(path, opts = {}) {
    try {
      const res = await fetch(CFG.API_BASE + path, {
        method: opts.method || "GET",
        headers: { "Content-Type": "application/json", ...(token ? { "X-Enroll-Token": token } : {}) },
        body: opts.body ? JSON.stringify(opts.body) : undefined,
      });
      let data = null;
      try { data = await res.json(); } catch (_) { /* no body */ }
      return { ok: res.ok, status: res.status, data, message: (data && data.message) || "Server error (HTTP " + res.status + ")." };
    } catch (_) {
      return { ok: false, status: 0, data: null, message: "Could not reach the enrollment server. Check your connection and try again." };
    }
  }
  async function apiRetry(path, opts) { // rides out short rate limits on lookups
    let r;
    for (let i = 0; i < 4; i++) {
      r = await api(path, opts);
      if (r.status !== 429) return r;
      await sleep(5000 * (i + 1));
    }
    return r;
  }
  function signOut(msg) {
    token = null;
    try { sessionStorage.removeItem("enroll_token"); } catch (_) { /* ignore */ }
    $("#app").hidden = true;
    $("#gate").hidden = false;
    $("#gate-msg").textContent = msg || "";
  }

  /* ----------------------------------------------------------------- gate */
  /* ------------------------------------------------- availability panel */
  function dur(s) {
    s = Math.max(0, Math.round(s));
    if (s < 90) return s + " seconds";
    const m = Math.round(s / 60);
    if (m < 90) return m + " minutes";
    return Math.round(m / 60) + " hours";
  }
  function showQuota(q) {
    const w = q.windows;
    const avail = Math.max(0, Math.min(w.hour.remaining, w.day.remaining));
    $("#quota-big").textContent = String(avail);
    const people = Math.floor(avail / 5);
    let text = `This hour: ${w.hour.remaining} of ${w.hour.cap} left · Today: ${w.day.remaining} of ${w.day.cap} left · This minute: ${w.minute.remaining} of ${w.minute.cap} (the tool paces itself). `;
    if (avail === 0) {
      const wait = Math.max(w.hour.remaining <= 0 ? w.hour.resets_in : 0, w.day.remaining <= 0 ? w.day.resets_in : 0);
      text += `The next opening is in about ${dur(wait)}.`;
    } else {
      text += `That is enough for ${people} ${people === 1 ? "person" : "people"} in all 5 sessions, or up to ${avail} single sessions.`;
    }
    if (q.dry_run) text += " Test mode is on, so nothing is being counted.";
    $("#quota-detail").textContent = text;
  }
  async function refreshQuota() {
    const r = await api("/quota");
    if (r.status === 401) { signOut("Your session expired. Please sign in again."); return; }
    if (r.ok) showQuota(r.data); else $("#quota-detail").textContent = r.message;
  }
  $("#quota-refresh").addEventListener("click", refreshQuota);
  setInterval(() => { if (!busy && !$("#app").hidden) refreshQuota(); }, 60000);

  function showApp(testMode) {
    $("#gate").hidden = true;
    $("#app").hidden = false;
    $("#mode-banner").hidden = !testMode;
    refreshQuota();
  }
  $("#gate-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("#gate-msg").textContent = "Checking…";
    const r = await api("/auth", { method: "POST", body: { code: $("#code").value } });
    if (!r.ok) { $("#gate-msg").textContent = r.message; return; }
    token = r.data.token;
    try { sessionStorage.setItem("enroll_token", token); } catch (_) { /* ignore */ }
    $("#code").value = "";
    $("#gate-msg").textContent = "";
    showApp(r.data.dry_run);
  });
  async function resume() {
    if (!token) return;
    const r = await api("/quota");
    if (r.ok) showApp(r.data.dry_run); else signOut("");
  }

  /* ------------------------------------------------------------ the form */
  function tzSelect(inherit) {
    const sel = h("select", { class: inherit ? "r-tz" : "", "aria-label": "Time zone" });
    if (inherit) sel.append(h("option", { value: "", text: "Same as default" }));
    const g1 = h("optgroup", { label: "Common" });
    for (const [id, label] of COMMON_TZ) g1.append(h("option", { value: id, text: label }));
    sel.append(g1);
    let all = [];
    try { all = Intl.supportedValuesOf("timeZone"); } catch (_) { /* older browser: common list only */ }
    if (all.length) {
      const g2 = h("optgroup", { label: "All time zones" });
      for (const id of all) g2.append(h("option", { value: id, text: id.replace(/_/g, " ") }));
      sel.append(g2);
    }
    return sel;
  }

  function orderSelect() {
    return h("select", { class: "r-order", "aria-label": "Class order" },
      h("option", { value: "", text: "Same as default" }),
      h("option", { value: "inorder", text: "In order" }),
      h("option", { value: "next", text: "Next available" }));
  }

  function renumber() { $$("#rows tr").forEach((tr, i) => { $(".num", tr).textContent = i + 1; }); }

  function addRow(d = {}) {
    const tr = h("tr", {},
      h("td", { class: "num" }),
      h("td", {}, h("input", { type: "text", class: "r-name", placeholder: "First Last", autocomplete: "off", "aria-label": "Name", maxlength: "100", value: d.name || "" })),
      h("td", {}, h("input", { type: "email", class: "r-email", placeholder: "name@store.com", autocomplete: "off", "aria-label": "Email", maxlength: "200", value: d.email || "" })),
      h("td", {}, tzSelect(true)),
      h("td", {}, orderSelect()),
      ...[0, 1, 2, 3, 4].map((i) => h("td", { class: "chk" }, h("input", { type: "checkbox", "data-s": i, "aria-label": "Session " + (i + 1), checked: d.sessions ? !!d.sessions[i] : true }))),
      h("td", {}, h("button", { type: "button", class: "ghost", "aria-label": "Remove this registrant", onclick: () => { tr.remove(); renumber(); } }, "✕")),
    );
    if (d.tz) $(".r-tz", tr).value = d.tz;
    if (d.order) $(".r-order", tr).value = d.order;
    $("#rows").append(tr);
    renumber();
    return tr;
  }

  $("#add-row").addEventListener("click", () => addRow().querySelector(".r-name").focus());
  $("#toggle-paste").addEventListener("click", () => { $("#paste-box").hidden = !$("#paste-box").hidden; });
  $("#paste-add").addEventListener("click", () => {
    const lines = $("#paste").value.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const blank = $$("#rows tr").filter((tr) => !$(".r-name", tr).value.trim() && !$(".r-email", tr).value.trim());
    blank.forEach((tr) => tr.remove());
    for (const line of lines) {
      const bits = line.split(/\t|,/).map((s) => s.trim()).filter(Boolean);
      const emailIdx = bits.findIndex((b) => b.includes("@"));
      const email = emailIdx >= 0 ? bits[emailIdx] : "";
      const name = bits.filter((_, i) => i !== emailIdx).join(" ");
      addRow({ name, email });
    }
    $("#paste").value = "";
    $("#paste-box").hidden = true;
    renumber();
  });
  $$("input[data-all]").forEach((box) => box.addEventListener("change", () => {
    $$(`#rows input[data-s="${box.dataset.all}"]`).forEach((c) => { c.checked = box.checked; });
  }));

  function setupDates() {
    const o = parts(Date.now(), CENTRAL);
    const todayMs = Date.UTC(+o.year, +o.month - 1, +o.day);
    $("#earliest").min = ymd(todayMs);
    $("#earliest").max = ymd(todayMs + 60 * DAY);
    $("#earliest").value = ymd(todayMs);
  }

  function collect() {
    const errs = [];
    const business = $("#business").value.trim();
    const dms = $("#dms").value;
    const date = $("#earliest").value;
    const defTz = $("#deftz").value;
    const defOrder = $("#deford").value;
    if (!business) errs.push("Enter the business name.");
    if (!dms) errs.push("Choose the DMS (it decides which Session 1 and which Sessions 2 to 5 are used).");
    if (!date) errs.push("Choose the earliest class date.");
    else if (date < $("#earliest").min || date > $("#earliest").max) errs.push("The earliest class date must be between today and 60 days from now.");

    const regs = [];
    const emails = new Set(), names = new Set();
    $$("#rows tr").forEach((tr, i) => {
      const name = $(".r-name", tr).value.trim().replace(/\s+/g, " ");
      const email = $(".r-email", tr).value.trim().toLowerCase();
      if (!name && !email) return; // ignore blank rows
      const who = "Row " + (i + 1) + (name ? " (" + name + ")" : "");
      if (!name) errs.push(who + ": enter a name.");
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errs.push(who + ": enter a valid email address.");
      if (email && emails.has(email)) errs.push(who + ": this email appears more than once.");
      if (name && names.has(name.toLowerCase())) errs.push(who + ": this name appears more than once.");
      emails.add(email); names.add(name.toLowerCase());
      const sessions = $$("input[data-s]", tr).map((c) => c.checked);
      if (!sessions.some(Boolean)) errs.push(who + ": tick at least one session.");
      regs.push({ name, email, tz: $(".r-tz", tr).value || defTz, order: $(".r-order", tr).value || defOrder, sessions });
    });
    if (!regs.length) errs.push("Add at least one registrant.");
    return { errs, business, dms, date, regs };
  }

  function showErrors(list) {
    const ul = $("#errors");
    ul.replaceChildren(...list.map((t) => h("li", { text: t })));
    ul.hidden = list.length === 0;
  }

  /* ------------------------------------------------- finding class times */
  async function earliestSlot(eventType, minStartMs) {
    for (let w = 0; w < 8; w++) {
      const s = minStartMs + w * 7 * DAY;
      const e = s + 7 * DAY - 1000;
      const r = await apiRetry(`/availability?event_type=${encodeURIComponent(eventType)}&start=${iso(s)}&end=${iso(e)}`);
      if (r.status === 401) throw Object.assign(new Error("Your session expired. Please sign in again."), { auth: true });
      if (!r.ok) throw new Error(r.message);
      const times = (r.data.collection || []).map((x) => x.start_time).filter((t) => Date.parse(t) >= minStartMs).sort();
      if (times.length) return times[0];
    }
    return null;
  }

  // Returns a Map keyed "inorder:<session>" or "next:<session>" -> { event_type, start }.
  //  - In order: everyone using it shares one batch; each session is the next open class
  //    after the one before it.
  //  - Next available: each session is simply the next open class on or after the earliest date.
  async function planSlots(dms, date, regs) {
    const [y, m, d] = date.split("-").map(Number);
    const floor = Math.max(midnightUtc(y, m, d, CENTRAL), Math.ceil((Date.now() + 3600000) / 1000) * 1000);
    const slots = new Map();
    const wantedBy = (mode) => [0, 1, 2, 3, 4].filter((i) => regs.some((r) => r.order === mode && r.sessions[i]));
    const none = (idx) => new Error(`No open class found for ${SESSION_NAMES[idx]} within 8 weeks of the chosen date.`);

    let minStart = floor;
    for (const idx of wantedBy("inorder")) {
      const et = EVENT_TYPES[dms][idx];
      const slot = await earliestSlot(et, minStart);
      if (!slot) throw none(idx);
      slots.set("inorder:" + idx, { event_type: et, start: slot });
      minStart = nextMidnight(Date.parse(slot), CENTRAL);
    }
    for (const idx of wantedBy("next")) {
      const et = EVENT_TYPES[dms][idx];
      const slot = await earliestSlot(et, floor);
      if (!slot) throw none(idx);
      slots.set("next:" + idx, { event_type: et, start: slot });
    }
    return slots;
  }

  // Ask Calendly who is already in each class, and mark those people so they are skipped.
  async function markExisting(jobs) {
    const classes = new Map();
    for (const j of jobs) classes.set(j.event_type + "|" + j.start, j);
    for (const [, c] of classes) {
      const r = await apiRetry(`/enrolled?event_type=${encodeURIComponent(c.event_type)}&start=${encodeURIComponent(c.start)}`);
      if (r.status === 401) throw Object.assign(new Error("Your session expired. Please sign in again."), { auth: true });
      if (!r.ok) throw new Error("Could not check who is already enrolled, so nothing was reviewed: " + r.message);
      const have = new Set(((r.data && r.data.emails) || []).map((e) => String(e).toLowerCase()));
      for (const j of jobs) {
        if (j.event_type === c.event_type && j.start === c.start && have.has(j.reg.email)) {
          j.status = "already"; j.note = "Already enrolled in Calendly";
        }
      }
    }
  }

  /* ------------------------------------------------------------- preview */
  $("#form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const c = collect();
    showErrors(c.errs);
    if (c.errs.length) return;

    const btn = $("#preview");
    btn.disabled = true; btn.textContent = "Finding classes…";
    try {
      const slots = await planSlots(c.dms, c.date, c.regs);
      const q = await api("/quota");
      if (q.status === 401) throw Object.assign(new Error("Your session expired. Please sign in again."), { auth: true });
      if (!q.ok) throw new Error(q.message);

      const jobs = [];
      for (const r of c.regs) r.sessions.forEach((on, i) => {
        if (on) {
          const s = slots.get(r.order + ":" + i);
          jobs.push({ reg: r, idx: i, event_type: s.event_type, start: s.start, status: "pending", note: "" });
        }
      });
      btn.textContent = "Checking who is already enrolled…";
      await markExisting(jobs);
      current = { ...c, jobs, test: q.data.dry_run, q: q.data, deferred: [] };
      renderPlan(q.data);
    } catch (err) {
      if (err.auth) signOut(err.message); else showErrors([err.message]);
    } finally {
      btn.disabled = false; btn.textContent = "Review enrollments";
    }
  });

  // Keep only the first k people in this run; the rest stay in the form for a later batch.
  function trimTo(k) {
    const keep = current.regs.slice(0, k);
    current.deferred = [...(current.deferred || []), ...current.regs.slice(k)];
    current.regs = keep;
    current.jobs = current.jobs.filter((j) => keep.includes(j.reg));
    renderPlan(current.q);
  }

  function renderPlan(q) {
    const { jobs, regs, business, dms, test } = current;
    showQuota(q);
    const w = q.windows;
    const n = jobs.filter((j) => j.status === "pending").length; // bookings still to make
    const already = jobs.length - n;
    const mins = Math.max(1, Math.ceil(n / Math.max(1, w.minute.cap)));
    const body = $("#plan-body");
    body.replaceChildren();

    body.append(h("p", {}, h("strong", { text: business }), " · " + dms + " · " + regs.length + " registrant" + (regs.length === 1 ? "" : "s") + " · " + n + " booking" + (n === 1 ? "" : "s")));

    if (already) body.append(h("p", { class: "hint", text: `${already} enrollment${already === 1 ? " is" : "s are"} skipped because that person is already in that class.` }));
    const classMap = new Map(); // one row per distinct class
    for (const j of jobs) {
      const k = j.idx + "|" + j.start;
      if (!classMap.has(k)) classMap.set(k, { idx: j.idx, start: j.start, people: 0, orders: new Set() });
      const e = classMap.get(k); e.people++; e.orders.add(ORDER_LABEL[j.reg.order]);
    }
    const classRows = [...classMap.values()].sort((a, b) => a.idx - b.idx || a.start.localeCompare(b.start)).map((e) =>
      h("tr", {}, h("td", { text: SESSION_NAMES[e.idx] }), h("td", { text: fmt(e.start, CENTRAL) }),
        h("td", { text: String(e.people) }), h("td", { text: [...e.orders].join(", ") })));
    body.append(h("div", { class: "tablewrap" }, h("table", { class: "result-table" },
      h("thead", {}, h("tr", {}, h("th", { text: "Class" }), h("th", { text: "Starts (Central)" }), h("th", { text: "People" }), h("th", { text: "Order" }))),
      h("tbody", {}, classRows))));

    const personRows = regs.map((r) => h("tr", {},
      h("td", { text: r.name }), h("td", { text: r.tz.replace(/_/g, " ") }), h("td", { text: ORDER_LABEL[r.order] }),
      h("td", {}, jobs.filter((j) => j.reg === r).map((j) =>
        h("div", {}, "S" + (j.idx + 1) + ": " + fmt(j.start, r.tz) + (j.status === "already" ? " (already enrolled, skipped)" : ""))))));
    body.append(h("h3", { text: "Times in each person's own time zone" }));
    body.append(h("div", { class: "tablewrap" }, h("table", { class: "result-table" },
      h("thead", {}, h("tr", {}, h("th", { text: "Name" }), h("th", { text: "Time zone" }), h("th", { text: "Order" }), h("th", { text: "Class times" }))),
      h("tbody", {}, personRows))));

    // Quota
    const lines = [
      `Booking allowance right now: ${w.minute.remaining} this minute, ${w.hour.remaining} this hour, ${w.day.remaining} today.`,
      `This batch needs ${n} booking${n === 1 ? "" : "s"} and will take about ${mins} minute${mins === 1 ? "" : "s"}.`,
    ];
    body.append(h("p", { class: "hint", text: lines.join(" ") }));
    // The limits apply in test mode too, so a test behaves like the real thing.
    const avail = Math.max(0, Math.min(w.hour.remaining, w.day.remaining));
    let blocked = "";
    if (n > avail) {
      const dayLimited = w.day.remaining <= w.hour.remaining;
      blocked = `This batch needs ${n} enrollments but only ${avail} are available right now (${dayLimited ? "today's" : "this hour's"} limit). The tool cannot hold the rest and finish them automatically later.`;
      body.append(h("p", { class: "bad", role: "alert", text: blocked }));
      let k = 0, used = 0;
      for (const r of regs) {
        const cnt = jobs.filter((j) => j.reg === r && j.status === "pending").length;
        if (used + cnt > avail) break;
        used += cnt; k++;
      }
      if (k > 0) {
        body.append(h("p", { class: "hint", text: `You can enroll the first ${k} ${k === 1 ? "person" : "people"} now (${used} enrollments). The other ${regs.length - k} stay in the form. Check the number at the top of the page later: it grows as earlier bookings age out of the hour and the day.` }));
        body.append(h("button", { type: "button", onclick: () => trimTo(k) }, `Enroll only the first ${k} now`));
      } else {
        const wait = w.day.remaining <= 0 ? w.day.resets_in : w.hour.resets_in;
        body.append(h("p", { class: "hint", text: `Not even one person fits right now. The next opening is in about ${dur(wait)}.` }));
      }
    }
    if (current.deferred && current.deferred.length) {
      body.append(h("p", { class: "hint", text: `Staying in the form for later: ${current.deferred.map((r) => r.name).join(", ")}.` }));
      body.append(h("button", { type: "button", onclick: downloadRemaining }, `Download these ${current.deferred.length} as a CSV`));
    }

    $("#confirm-text").textContent = test
      ? "I understand this is a test run: nothing will be sent to Calendly and no emails will go out."
      : `I understand this will enroll ${regs.length} ${regs.length === 1 ? "person" : "people"} and send ${n} Calendly confirmation email${n === 1 ? "" : "s"} to them.`;
    $("#confirm").checked = false;
    $("#confirm").disabled = !!blocked;
    $("#start").disabled = true;
    $("#plan").hidden = false;
    $("#form").hidden = true;
    $("#plan").scrollIntoView({ behavior: "smooth" });
  }
  $("#confirm").addEventListener("change", () => { $("#start").disabled = !$("#confirm").checked; });
  $("#back").addEventListener("click", () => { $("#plan").hidden = true; $("#form").hidden = false; });

  /* --------------------------------------------------------------- booking */
  async function countdown(seconds, label) {
    for (let s = Math.ceil(seconds); s > 0; s--) {
      $("#progress-text").textContent = label + " Waiting " + s + "s to stay within Calendly's limits…";
      await sleep(1000);
    }
  }

  $("#start").addEventListener("click", async () => {
    $("#plan").hidden = true;
    $("#progress").hidden = false;
    busy = true;
    const jobs = current.jobs;
    const bar = $("#bar");
    bar.max = jobs.length; bar.value = 0;
    let consecutiveErrors = 0;
    let stopped = "";

    for (let i = 0; i < jobs.length; i++) {
      const j = jobs[i];
      const label = `Enrolling ${i + 1} of ${jobs.length}: ${j.reg.name} in Session ${j.idx + 1}.`;
      if (j.status === "already") { bar.value = i + 1; continue; } // found in Calendly at review time
      $("#progress-text").textContent = label;
      if (stopped) { j.status = "skipped"; j.note = stopped; bar.value = i + 1; continue; }

      for (let tries = 0; tries < 12; tries++) {
        const r = await api("/book", { method: "POST", body: {
          event_type: j.event_type, start_time: j.start, name: j.reg.name, email: j.reg.email,
          business: current.business, timezone: j.reg.tz,
        } });
        if (r.status === 401) { busy = false; signOut("Your session expired. Please sign in again."); return; }
        if (r.status === 429) { await countdown(30, label); continue; }
        if (!r.ok) { j.status = "error"; j.note = r.message; break; }
        const d = r.data || {};
        if (d.status === "wait") {
          if (d.wait_seconds > 150) { stopped = "Stopped: the " + (d.reason || "booking") + " limit was reached. Try again later."; j.status = "skipped"; j.note = stopped; break; }
          await countdown(d.wait_seconds, label);
          continue;
        }
        j.status = d.status; j.note = d.message || "";
        break;
      }
      if (j.status === "pending") { j.status = "error"; j.note = "Gave up waiting for an opening."; }
      consecutiveErrors = j.status === "error" ? consecutiveErrors + 1 : 0;
      if (consecutiveErrors >= 3) stopped = "Stopped after 3 failures in a row.";
      bar.value = i + 1;
    }
    $("#progress").hidden = true;
    busy = false;
    refreshQuota();
    renderReadout();
  });

  /* --------------------------------------------------------------- readout */
  const STATUS_TEXT = { booked: "Enrolled", already: "Already enrolled", dryrun: "Test only", error: "Failed", skipped: "Not attempted", pending: "Not attempted" };

  function renderReadout() {
    const { regs, jobs, business, dms, test } = current;
    const tally = {};
    jobs.forEach((j) => { tally[j.status] = (tally[j.status] || 0) + 1; });
    const done = (tally.booked || 0) + (tally.already || 0);
    const summary = test
      ? `Test run complete: ${tally.dryrun || 0} bookings checked, none sent to Calendly.`
      : `${done} of ${jobs.length} enrolled` + (tally.error || tally.skipped ? `, ${(tally.error || 0) + (tally.skipped || 0)} need attention.` : ".");

    const body = $("#readout-body");
    body.replaceChildren(h("p", {}, h("strong", { text: business }), " · " + dms + " · "), h("p", { class: (tally.error || tally.skipped) ? "bad" : "ok", text: summary }));

    if (current.deferred && current.deferred.length) {
      body.append(h("p", { class: "bad", text: "Not enrolled yet (kept in the form for later): " + current.deferred.map((r) => r.name).join(", ") + "." }));
      body.append(h("button", { type: "button", onclick: downloadRemaining }, `Download these ${current.deferred.length} as a CSV`));
    }
    const head = h("tr", {}, h("th", { text: "Name" }), h("th", { text: "Email" }), h("th", { text: "Time zone" }),
      ...[0, 1, 2, 3, 4].map((i) => h("th", { text: "S" + (i + 1) })));
    const rows = regs.map((r) => h("tr", {}, h("td", { text: r.name }), h("td", { text: r.email }), h("td", { text: r.tz.replace(/_/g, " ") }),
      ...[0, 1, 2, 3, 4].map((i) => {
        const j = jobs.find((x) => x.reg === r && x.idx === i);
        if (!j) return h("td", { text: "–" });
        return h("td", {},
          h("div", { class: (j.status === "booked" || j.status === "already" || j.status === "dryrun") ? "ok" : "bad", text: STATUS_TEXT[j.status] || j.status }),
          h("div", { class: "small-times", text: fmt(j.start, r.tz) }),
          j.note ? h("div", { class: "small-times", text: j.note }) : null);
      })));
    body.append(h("div", { class: "tablewrap" }, h("table", { class: "result-table" }, h("thead", {}, head), h("tbody", {}, rows))));
    body.append(h("p", { class: "legend", text: "Each time is shown in that person's own time zone. " + SESSION_NAMES.join(" · ") }));
    $("#readout").hidden = false;
    $("#readout").scrollIntoView({ behavior: "smooth" });
  }

  function readoutText() {
    const { regs, jobs, business, dms } = current;
    const out = [`${business} (${dms})`, ""];
    for (const r of regs) {
      out.push(`${r.name} <${r.email}> [${r.tz}]`);
      jobs.filter((j) => j.reg === r).forEach((j) => out.push(`  ${SESSION_NAMES[j.idx]}: ${fmt(j.start, r.tz)} - ${STATUS_TEXT[j.status] || j.status}${j.note ? " (" + j.note + ")" : ""}`));
      out.push("");
    }
    return out.join("\n");
  }
  /* ------------------------------------- save and reload the leftover people */
  function saveCsv(rows, filename) {
    const blob = new Blob([rows.map((r) => r.map(csvCell).join(",")).join("\r\n")], { type: "text/csv" });
    const a = h("a", { href: URL.createObjectURL(blob), download: filename });
    document.body.append(a); a.click(); a.remove();
  }
  function downloadRemaining() {
    const list = (current && current.deferred) || [];
    const rows = [["Name", "Email", "Business", "DMS", "Time zone", "Class order", "S1", "S2", "S3", "S4", "S5"]];
    for (const r of list) rows.push([r.name, r.email, current.business, current.dms, r.tz, ORDER_LABEL[r.order], ...r.sessions.map((on) => (on ? "Yes" : ""))]);
    saveCsv(rows, "remaining-" + ymd(Date.now()) + ".csv");
  }
  function parseCsv(text) {
    const rows = []; let row = [], cell = "", quoted = false;
    text = text.replace(/^﻿/, "");
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (quoted) {
        if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else cell += ch;
      } else if (ch === '"') quoted = true;
      else if (ch === ",") { row.push(cell); cell = ""; }
      else if (ch === "\n" || ch === "\r") { if (ch === "\r" && text[i + 1] === "\n") i++; row.push(cell); rows.push(row); row = []; cell = ""; }
      else cell += ch;
    }
    if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
    return rows.filter((r) => r.some((c) => c.trim() !== ""));
  }
  async function loadCsvFile(file) {
    const rows = parseCsv(await file.text());
    const head = (rows[0] || []).map((x) => x.trim().toLowerCase());
    const col = (...names) => head.findIndex((x) => names.includes(x));
    const iEmail = col("email");
    if (rows.length < 2 || iEmail < 0) { showErrors(["That file needs a header row with at least an Email column, and one row per person."]); return; }
    const iName = col("name"), iBiz = col("business"), iDms = col("dms"), iTz = col("time zone", "timezone"), iOrd = col("class order", "order");
    const iS = [1, 2, 3, 4, 5].map((n) => col("s" + n));
    const yes = (v) => /^(y|yes|x|1|true)$/i.test((v || "").trim());
    const get = (r, i) => (i >= 0 ? (r[i] || "").trim() : "");
    $$("#rows tr").filter((tr) => !$(".r-name", tr).value.trim() && !$(".r-email", tr).value.trim()).forEach((tr) => tr.remove());
    let added = 0;
    for (const r of rows.slice(1, 201)) {
      const email = get(r, iEmail);
      if (!email) continue;
      const ord = get(r, iOrd).toLowerCase();
      addRow({
        name: get(r, iName), email, tz: get(r, iTz),
        order: ord.startsWith("next") ? "next" : ord.startsWith("in") ? "inorder" : "",
        sessions: iS.every((i) => i < 0) ? undefined : iS.map((i) => i >= 0 && yes(r[i])),
      });
      if (!$("#business").value.trim() && get(r, iBiz)) $("#business").value = get(r, iBiz);
      if (!$("#dms").value && Object.keys(S1).includes(get(r, iDms))) $("#dms").value = get(r, iDms);
      added++;
    }
    renumber();
    showErrors(added ? [] : ["No people were found in that file."]);
  }
  $("#load-csv").addEventListener("click", () => $("#csv-file").click());
  $("#csv-file").addEventListener("change", async (e) => {
    const f = e.target.files[0];
    if (f) await loadCsvFile(f);
    e.target.value = "";
  });

  function csvCell(v) {
    let s = String(v == null ? "" : v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // keep spreadsheets from running pasted text as formulas
    return '"' + s.replace(/"/g, '""') + '"';
  }
  $("#copy").addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(readoutText()); $("#copy").textContent = "Copied"; }
    catch (_) { $("#copy").textContent = "Copy failed - select the table instead"; }
    setTimeout(() => { $("#copy").textContent = "Copy as text"; }, 2500);
  });
  $("#csv").addEventListener("click", () => {
    const { jobs, business, dms } = current;
    const rows = [["Name", "Email", "Business", "DMS", "Time zone", "Class order", "Session", "Class start (their time zone)", "Class start (Central)", "Class start (UTC)", "Status", "Note"]];
    for (const j of jobs) rows.push([j.reg.name, j.reg.email, business, dms, j.reg.tz, ORDER_LABEL[j.reg.order], SESSION_NAMES[j.idx], fmt(j.start, j.reg.tz), fmt(j.start, CENTRAL), j.start, STATUS_TEXT[j.status] || j.status, j.note]);
    const blob = new Blob([rows.map((r) => r.map(csvCell).join(",")).join("\r\n")], { type: "text/csv" });
    const a = h("a", { href: URL.createObjectURL(blob), download: "enrollments-" + ymd(Date.now()) + ".csv" });
    document.body.append(a); a.click(); a.remove();
  });
  $("#again").addEventListener("click", () => {
    $("#readout").hidden = true; $("#plan").hidden = true; $("#form").hidden = false;
    const keep = (current && current.deferred) || [];
    $("#rows").replaceChildren();
    if (keep.length) keep.forEach((r) => addRow(r)); else { addRow(); addRow(); }
    current = null;
    window.scrollTo({ top: 0, behavior: "smooth" });
  });

  /* ------------------------------------------------------------------ boot */
  $("#deftz").replaceWith((() => { const s = tzSelect(false); s.id = "deftz"; return s; })());
  $("#deftz").value = "America/Chicago";
  setupDates();
  addRow(); addRow();
  resume();
})();
