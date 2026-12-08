/* Heritage Shepherding. The app keeps no list of its own: it reads and writes the private Google Sheet. */
(() => {
  "use strict";

  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));
  const store = {
    get: k => { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} },
    del: k => { try { localStorage.removeItem(k); } catch (e) {} }
  };
  const parse = s => { try { return JSON.parse(s || "null"); } catch (e) { return null; } };
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const ONESIGNAL_APP_ID = "48e13bf3-0797-4a4b-8de8-85ce0fc05e47";
  const PUSH_PATH = "/Family-worship/push/onesignal/"; // shared with the Heritage PCA app on this site
  const CONTACT_DAYS = 14, DEFAULT_VISIT_DAYS = 60;
  const ROLES = ["Husband", "Wife", "Son", "Daughter", "Other"];
  const EVERY = [[30, "Every month"], [60, "Every 2 months"], [90, "Every 3 months"], [120, "Every 4 months"], [180, "Every 6 months"], [365, "Once a year"]];
  const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const TITLES = { today: "Today", visits: "Visits", people: "People", worship: "Worship", areas: "Areas", settings: "Settings" };
  const blank = () => ({ Households: [], People: [], Items: [], Visits: [], Followups: [], Log: [], Attendance: [], Services: [], Songs: [], Inbox: [], pushAlias: "", v: 0 });

  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const standalone = window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;

  let conn = parse(store.get("shep-conn"));
  let D = Object.assign(blank(), parse(store.get("shep-data")) || {});
  let loadedAt = Number(store.get("shep-loaded")) || 0;
  let view = "today";
  let panels = [];
  let sel = [];
  let search = "";
  let pending = 0, loading = false, offline = false;
  let confirmKey = "";
  let deferredInstall = null;

  /* ---------- Dates ---------- */
  const pad = n => String(n).padStart(2, "0");
  const ymdOf = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const today = () => ymdOf(new Date());
  const isYmd = s => /^\d{4}-\d{2}-\d{2}$/.test(s || "");
  const isMd = s => /^\d{2}-\d{2}$/.test(s || "");
  const dn = s => { const [y, m, d] = s.split("-").map(Number); return Math.round(Date.UTC(y, m - 1, d) / 864e5); };
  const dateOf = n => new Date(n * 864e5);
  const untilMd = (md, t) => {
    const y = dateOf(t).getUTCFullYear(), m = Number(md.slice(0, 2)), d = Number(md.slice(3));
    let n = Math.round(Date.UTC(y, m - 1, d) / 864e5) - t;
    if (n < 0) n = Math.round(Date.UTC(y + 1, m - 1, d) / 864e5) - t;
    return n;
  };
  const longDate = ymd => { const d = dateOf(dn(ymd)); return `${DAYS[d.getUTCDay()]}, ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`; };
  const shortDate = ymd => { const d = dateOf(dn(ymd)); return `${MONTHS[d.getUTCMonth()].slice(0, 3)} ${d.getUTCDate()}`; };
  const whenIn = n => {
    if (n === 0) return "Today";
    if (n === 1) return "Tomorrow";
    const d = dateOf(dn(today()) + n);
    return n < 7 ? DAYS[d.getUTCDay()] : `${DAYS[d.getUTCDay()].slice(0, 3)}, ${MONTHS[d.getUTCMonth()].slice(0, 3)} ${d.getUTCDate()}`;
  };
  const since = ymd => isYmd(ymd) ? dn(today()) - dn(ymd) : null;
  const span = days => {
    if (days < 21) return `${days} day${days === 1 ? "" : "s"}`;
    if (days < 60) return `${Math.floor(days / 7)} weeks`;
    const m = Math.floor(days / 30.4);
    return m < 12 ? `${m} months` : "over a year";
  };
  const ago = ymd => {
    const n = since(ymd);
    if (n === null) return "";
    if (n < 0) return "on " + shortDate(ymd);
    if (n === 0) return "today";
    if (n === 1) return "yesterday";
    return span(n) + " ago";
  };
  const clock = hhmm => {
    if (!/^\d{2}:\d{2}$/.test(hhmm || "")) return "";
    const h = Number(hhmm.slice(0, 2));
    return `${(h + 11) % 12 + 1}:${hhmm.slice(3)} ${h < 12 ? "AM" : "PM"}`;
  };
  const addMin = (hhmm, m) => { const t = Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)) + m; return `${pad(Math.floor(t / 60) % 24)}:${pad(t % 60)}`; };

  /* ---------- Households ---------- */
  const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
  const hh = id => D.Households.find(h => h.id === id);
  const peopleOf = id => D.People.filter(p => p.householdId === id);
  const fam = h => {
    if (!h) return "a household";
    const ppl = peopleOf(h.id);
    if (ppl.length === 1) return /\s/.test(ppl[0].name) ? ppl[0].name : `${ppl[0].name} ${h.name}`;
    return /(s|x|z|ch|sh)$/i.test(h.name) ? `the ${h.name} family` : `the ${h.name}s`;
  };
  const Fam = h => cap(fam(h));
  const possessive = s => /s$/.test(s) ? s + "’" : s + "’s";
  const names = ppl => {
    const n = ppl.map(p => p.name);
    if (n.length < 3) return n.join(" and ");
    return n.slice(0, -1).join(", ") + ", and " + n[n.length - 1];
  };
  const every = h => Number(h.visitEveryDays) || DEFAULT_VISIT_DAYS;
  const everyLabel = h => (EVERY.find(e => e[0] === every(h)) || [0, `Every ${every(h)} days`])[1].toLowerCase();
  const sortedH = () => D.Households.slice().sort((a, b) => a.name.localeCompare(b.name));
  const isVisitor = h => !!h && h.status === "visitor";
  const regulars = () => sortedH().filter(h => !isVisitor(h));
  const visitors = () => sortedH().filter(isVisitor);
  const v2 = () => Number(D.v) >= 2; // the Sheet script has attendance, care, visitors, family of the week
  const addDays = (ymd, n) => dateOf(dn(ymd) + n).toISOString().slice(0, 10);
  const lastSunday = () => addDays(today(), -new Date().getDay());
  const weekOf = () => addDays(today(), (7 - new Date().getDay()) % 7);
  const familyOfWeek = () => regulars().find(h => h.prayedOn === weekOf());
  const attDates = () => Array.from(new Set(D.Attendance.map(a => a.date))).sort().reverse();
  const presentOn = (hid, date) => D.Attendance.some(a => a.householdId === hid && a.date === date);
  const missedRun = hid => { let n = 0; for (const d of attDates()) { if (presentOn(hid, d)) break; n++; } return n; };
  const attLine = hid => {
    const ds = attDates().slice(0, 4);
    if (!ds.length) return "";
    const c = ds.filter(d => presentOn(hid, d)).length;
    return `At church ${c} of the last ${ds.length} Sunday${ds.length === 1 ? "" : "s"}.`;
  };
  const CARE = ["In the hospital", "Surgery", "New baby", "Grieving", "Illness", "Hard season"];
  const CARE_DAYS = 3;
  const careDue = h => { const last = [h.lastContacted, h.careSince].filter(isYmd).sort().pop(); return !last || since(last) >= CARE_DAYS; };
  // Lord's Day planning
  const v3 = () => Number(D.v) >= 3; // the Sheet script has services, songs and the connect-card inbox
  const PRAYERS = ["Thanksgiving", "Household Roles", "Households", "Heritage", "Ministry", "Providence Presbytery", "Civil Rulers", "Imprecations", "Afflicted"];
  const PRAYER_DEFAULTS = { 2: "Pray God’s rich blessing on the family of the week.", 8: "Pray for the needs of our congregation." };
  const SLOTS = ["Call to Worship", "Confession", "Consecration", "Communion", "Commission"];
  const PREACHER = "Pastor Jacob Hale";
  const jparse = (x, d) => { try { const v = JSON.parse(x || ""); return v == null ? d : v; } catch (e) { return d; } };
  const svcOn = date => D.Services.find(x => x.date === date);
  const songsOf = x => (x ? jparse(x.songs, []) : []).filter(g => g && (g.number || g.title));
  const prayersOf = x => { const a = x ? jparse(x.prayers, []) : []; return PRAYERS.map((_, i) => a[i] || ""); };
  const newService = date => ({ id: newId(), date, status: "draft", callToWorship: "", songs: "[]", law: "", pardon: "", creed: "", ot: "", nt: "", sermonTitle: "", preacher: PREACHER, series: "", prayers: JSON.stringify(PRAYERS.map((_, i) => PRAYER_DEFAULTS[i] || "")), notes: "" });
  const pastServices = before => D.Services.filter(x => x.date < before).sort((a, b) => b.date.localeCompare(a.date));
  const lastSung = (number, before) => { const x = pastServices(before).find(v => songsOf(v).some(g => g.number === number)); return x ? x.date : ""; };
  const chapterOf = ref => { const m = String(ref || "").match(/^(.*?\d+)(?::|$)/); return m ? m[1].trim() : String(ref || "").trim(); };
  const creedParts = c => {
    const m = /^WSC (\d+)(?:[–-](\d+))?$/.exec(c || "");
    if (m) return { type: "WSC", from: m[1], to: m[2] || m[1] };
    return { type: !c ? "" : (c === "Apostles’ Creed" || c === "Nicene Creed") ? c : "Other", text: c || "" };
  };
  const creedLabel = c => { const p = creedParts(c); return p.type === "WSC" ? `Westminster Shorter Catechism, Q. ${p.from}${p.to !== p.from ? "–" + p.to : ""}` : (c || ""); };
  const nextWsc = date => {
    const x = pastServices(date).find(v => creedParts(v.creed).type === "WSC");
    if (!x) return null;
    const n = Number(creedParts(x.creed).to) + 1;
    return n > 107 ? null : { from: n, to: Math.min(n + 1, 107) };
  };
  const sundayOnOrBefore = ymd => addDays(ymd, -dateOf(dn(ymd)).getUTCDay());
  const svcWarnings = x => {
    const w = [];
    songsOf(x).forEach(g => { const l = lastSung(g.number, x.date); if (l && dn(x.date) - dn(l) <= 28) w.push(`No. ${g.number} was sung ${shortDate(l)}.`); });
    const cw = chapterOf(x.callToWorship);
    if (cw) { const pv = pastServices(x.date).find(v => chapterOf(v.callToWorship) === cw); if (pv && dn(x.date) - dn(pv.date) <= 56) w.push(`${cw} was the Call to Worship ${shortDate(pv.date)}.`); }
    ["ot", "nt"].forEach(f => { if (!x[f]) return; const o = D.Services.find(v => v.id !== x.id && (v.ot === x[f] || v.nt === x[f])); if (o) w.push(`${x[f]} is also read ${shortDate(o.date)}.`); });
    return w;
  };
  const cardName = c => [c.first, c.last].filter(Boolean).join(" ") || "No name";
  const talkedBtn = h => `<button class="btn small ghost" type="button" data-act="talked" data-id="${esc(h.id)}">Talked today</button>`;
  const plannedFor = id => D.Visits.filter(v => v.householdId === id && v.status === "planned" && v.date >= today())
    .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time))[0];
  const visitDue = h => {
    if (isVisitor(h) || plannedFor(h.id)) return false;
    const s = since(h.lastVisited);
    return s === null ? isYmd(h.lastContacted) : s >= every(h);
  };
  const lastLine = h => {
    if (!isYmd(h.lastContacted) && !isYmd(h.lastVisited)) return "Nothing logged yet.";
    return [isYmd(h.lastContacted) ? `Talked ${ago(h.lastContacted)}` : "", isYmd(h.lastVisited) ? `Visited ${ago(h.lastVisited)}` : "No visit logged"].filter(Boolean).join(" · ") + ".";
  };
  const mapUrl = addrs => {
    const enc = encodeURIComponent;
    if (addrs.length === 1) return isIOS ? `https://maps.apple.com/?daddr=${enc(addrs[0])}` : `https://www.google.com/maps/dir/?api=1&destination=${enc(addrs[0])}`;
    return `https://www.google.com/maps/dir/?api=1&destination=${enc(addrs[addrs.length - 1])}&waypoints=${enc(addrs.slice(0, -1).join("|"))}&travelmode=driving`;
  };

  /* ---------- Talking to the Sheet ---------- */
  const newId = () => {
    const a = new Uint8Array(8);
    crypto.getRandomValues(a);
    return Array.from(a, b => b.toString(16).padStart(2, "0")).join("");
  };
  let chain = Promise.resolve();
  const call = (action, body) => {
    const run = async () => {
      if (!conn) throw new Error("Connect your list first, under Settings.");
      let res;
      try {
        res = await fetch(conn.u, {
          method: "POST",
          headers: { "Content-Type": "text/plain;charset=utf-8" },
          body: JSON.stringify(Object.assign({ key: conn.k, action }, body || {}))
        });
      } catch (e) { throw new Error("No connection. Nothing was saved."); }
      if (!res.ok) throw new Error("The Sheet didn’t answer. Try again in a minute.");
      let j;
      try { j = await res.json(); } catch (e) { throw new Error("The Sheet sent back something unexpected. Check that it’s deployed with access for Anyone."); }
      if (!j.ok) throw new Error(j.error || "Something went wrong.");
      return j;
    };
    const p = chain.then(run, run);
    chain = p.catch(() => {});
    return p;
  };
  const busy = async (fn, okMsg) => {
    pending++;
    status();
    try {
      const r = await fn();
      if (okMsg) toast(okMsg);
      return r;
    } catch (e) {
      toast(e.message);
      throw e;
    } finally {
      pending--;
      status();
    }
  };
  const put = (table, row) => {
    const i = D[table].findIndex(r => r.id === row.id);
    if (i >= 0) D[table][i] = row; else D[table].push(row);
  };
  const drop = (table, id) => { D[table] = D[table].filter(r => r.id !== id); };
  const persist = () => store.set("shep-data", JSON.stringify(D));

  // Saves at once on the phone, then in the Sheet. Puts it back if the Sheet refuses.
  const save = async (table, row, opts = {}) => {
    const prev = D[table].find(r => r.id === row.id);
    const before = prev ? Object.assign({}, prev) : null;
    put(table, row);
    persist();
    render();
    if (opts.panel) renderPanel();
    try {
      const j = await busy(() => call("upsert", { table, row }), opts.msg);
      put(table, j.row);
      persist();
      render();
      return j.row;
    } catch (e) {
      if (before) put(table, before); else drop(table, row.id);
      persist();
      render();
      renderPanel();
      return null;
    }
  };
  const remove = async (table, id, msg) => {
    drop(table, id);
    if (table === "Households") ["People", "Items", "Followups", "Log", "Visits"].forEach(t => { D[t] = D[t].filter(r => r.householdId !== id); });
    persist();
    render();
    try { await busy(() => call("remove", { table, id }), msg); }
    catch (e) { load(true); }
  };
  const load = async quiet => {
    if (!conn || loading) return;
    loading = true;
    status();
    try {
      const j = await call("load");
      D = Object.assign(blank(), j.data);
      persist();
      loadedAt = Date.now();
      store.set("shep-loaded", String(loadedAt));
      offline = false;
      linkAlias();
    } catch (e) {
      offline = true;
      if (!quiet) toast(e.message);
    } finally {
      loading = false;
      render();
      if (!editingPanel()) renderPanel();
    }
  };

  /* ---------- Shared pieces ---------- */
  const X = `<button class="x" type="button" data-act="close" aria-label="Close">×</button>`;
  const lineBtn = (html, hid, btn) => `<div class="line"><button class="tx" type="button" data-act="hh" data-id="${esc(hid)}">${html}</button>${btn || ""}</div>`;
  const visitCard = (v, showDate) => {
    const h = hh(v.householdId);
    if (!h) return "";
    return `<div class="card">
      <p class="d">${showDate ? esc(longDate(v.date)) + " · " : ""}${v.time ? esc(clock(v.time)) : "No time set"}</p>
      <p class="n">${esc(Fam(h))}</p>
      ${h.address ? `<p class="a">${esc(h.address)}</p>` : ""}
      <div class="row">
        <button class="btn small" type="button" data-act="done" data-id="${esc(v.id)}">Done</button>
        <button class="btn small ghost" type="button" data-act="sched" data-id="${esc(v.id)}">Change</button>
        ${h.address ? `<a class="btn small ghost" href="${esc(mapUrl([h.address]))}" target="_blank" rel="noopener">Directions</a>` : ""}
        <button class="link" type="button" data-act="hh" data-id="${esc(h.id)}">Household</button>
      </div>
    </div>`;
  };
  const fuLine = f => {
    const h = hh(f.householdId);
    const late = f.due && f.due < today();
    const due = f.due ? ` <span class="${late ? "when" : "muted"}">· ${f.due === today() ? "today" : (late ? "was due " : "due ") + esc(shortDate(f.due))}</span>` : "";
    return lineBtn(`<b>${esc(Fam(h))}:</b> ${esc(f.text)}${due}`, f.householdId,
      `<button class="btn small ghost" type="button" data-act="fudone" data-id="${esc(f.id)}">Done</button>`);
  };
  const dated = () => {
    // Birthdays, anniversaries and dated items, with days from today
    const t = dn(today()), out = [];
    D.People.forEach(p => {
      const h = hh(p.householdId);
      if (!h || !isMd(p.birthday)) return;
      const who = /\s/.test(p.name) ? `${p.name} (${h.name})` : `${p.name} ${h.name}`;
      out.push({ n: untilMd(p.birthday, t), hid: h.id, html: `${esc(possessive(who))} birthday` });
    });
    D.Households.forEach(h => {
      if (isMd(h.anniversary)) out.push({ n: untilMd(h.anniversary, t), hid: h.id, html: `${esc(cap(possessive(fam(h))))} anniversary` });
    });
    D.Items.forEach(it => {
      const h = hh(it.householdId);
      if (h && isYmd(it.date)) out.push({ n: dn(it.date) - t, hid: h.id, html: `${esc(it.text)} <span class="muted">· ${esc(h.name)}</span>` });
    });
    return out;
  };

  /* ---------- Views ---------- */
  const vConnect = () => `
    <h2 class="sh">Connect your list</h2>
    <p class="hint">Your households live in a private Google Sheet. Copy the connection code from the Sheet’s Connect tab, then paste it in Settings.</p>
    <div class="addrow"><button class="btn" type="button" data-act="go" data-v="settings">Open Settings</button></div>`;

  const installCard = () => {
    if (standalone || store.get("shep-install-later")) return "";
    if (isIOS) return `<div class="card"><p class="n">Put it on your Home Screen</p><p class="a">In Safari, tap Share, then Add to Home Screen. Notifications work only from there.</p><div class="row"><button class="link" type="button" data-act="installlater">Not now</button></div></div>`;
    if (deferredInstall) return `<div class="card"><p class="n">Install Shepherding</p><p class="a">It opens from your Home Screen like any other app.</p><div class="row"><button class="btn small" type="button" data-act="install">Install</button><button class="link" type="button" data-act="installlater">Not now</button></div></div>`;
    return "";
  };

  const vToday = () => {
    const t = today(), T = dn(t);
    let html = installCard();
    if (conn && loadedAt && !v3()) html += `<div class="card"><p class="n">One step left</p><p class="a">Update the script in your Shepherding Sheet to turn on the newest parts of the app.</p></div>`;
    if (v3()) {
      const inbox = D.Inbox.filter(c => c.status === "new");
      if (inbox.length) html += `<div class="card"><p class="n">Connect card${inbox.length === 1 ? "" : "s"}</p><p class="a">${inbox.length} waiting: ${esc(inbox.map(cardName).join(", "))}.</p><div class="row"><button class="btn small" type="button" data-act="inbox">Review</button></div></div>`;
      const sun = weekOf(), plan = svcOn(sun);
      if (!plan || plan.status !== "ready") html += `<div class="card"><p class="n">${sun === today() ? "Today’s service" : "Sunday’s service"}</p><p class="a">${esc(longDate(sun))}: ${plan ? "still a draft" : "not planned yet"}.</p><div class="row"><button class="btn small" type="button" data-act="svc" data-date="${sun}">${plan ? "Finish the plan" : "Plan it"}</button></div></div>`;
    }
    const ls = lastSunday();
    if (v2() && new Date().getDay() <= 3 && D.Households.length && !D.Attendance.some(a => a.date === ls)) {
      html += `<div class="card"><p class="n">Take attendance</p><p class="a">For ${esc(longDate(ls))}.</p><div class="row"><button class="btn small" type="button" data-act="attend">Take attendance</button></div></div>`;
    }

    const visitsToday = D.Visits.filter(v => v.status === "planned" && v.date === t && hh(v.householdId)).sort((a, b) => (a.time || "").localeCompare(b.time || ""));
    const fus = D.Followups.filter(f => f.done !== "yes" && isYmd(f.due) && f.due <= t && hh(f.householdId)).sort((a, b) => a.due.localeCompare(b.due));
    const dts = dated();
    const todayDates = dts.filter(x => x.n === 0);
    html += `<h2 class="sh">Due today</h2>`;
    if (!visitsToday.length && !fus.length && !todayDates.length) html += `<p class="clear">Nothing due today.</p>`;
    html += visitsToday.map(v => visitCard(v, false)).join("");
    html += fus.map(fuLine).join("");
    html += todayDates.map(x => lineBtn(x.html, x.hid)).join("");

    const care = sortedH().filter(h => h.care);
    if (care.length) {
      html += `<h2 class="sh">In care</h2>` + care.map(h => {
        const checked = isYmd(h.lastContacted) && h.lastContacted >= (h.careSince || "");
        return lineBtn(`<b>${esc(Fam(h))}</b> <span class="muted">· ${esc(h.care.toLowerCase())}</span> <span class="${careDue(h) ? "when" : "muted"}">· ${checked ? "talked " + esc(ago(h.lastContacted)) : "not checked on yet"}</span>`, h.id, talkedBtn(h));
      }).join("");
    }

    const soon = dts.filter(x => x.n > 0 && x.n < 14).map(x => ({ n: x.n, hid: x.hid, html: x.html }));
    D.Visits.filter(v => v.status === "planned" && isYmd(v.date) && hh(v.householdId)).forEach(v => {
      const n = dn(v.date) - T;
      if (n > 0 && n < 14) soon.push({ n, t: v.time, hid: v.householdId, html: `Visit ${esc(fam(hh(v.householdId)))}${v.time ? " at " + esc(clock(v.time)) : ""}` });
    });
    if (soon.length) {
      soon.sort((a, b) => a.n - b.n || (a.t || "").localeCompare(b.t || ""));
      html += `<h2 class="sh">Coming up</h2>` + soon.map(x => lineBtn(`<b>${esc(whenIn(x.n))}:</b> ${x.html}`, x.hid)).join("");
    }

    const fw = familyOfWeek();
    if (v2() && fw) {
      html += `<h2 class="sh">Family of the week</h2>` + lineBtn(`<b>${esc(Fam(fw))}</b> <span class="muted">· for the Lord’s Day, ${esc(shortDate(weekOf()))}</span>`, fw.id,
        `<button class="btn small ghost" type="button" data-act="fow">Change</button>`);
    }

    if (attDates().length >= 2) {
      const missed = regulars().map(h => ({ h, n: missedRun(h.id) })).filter(x => x.n >= 2);
      if (missed.length) html += `<h2 class="sh">Missed Sundays</h2>` + missed.map(({ h, n }) => lineBtn(`<b>${esc(Fam(h))}</b> <span class="when">· missed the last ${n} Sundays</span>`, h.id, talkedBtn(h))).join("");
    }

    const reach = D.Households.filter(h => since(h.lastContacted) >= CONTACT_DAYS).sort((a, b) => a.lastContacted.localeCompare(b.lastContacted));
    if (reach.length) {
      html += `<h2 class="sh">Reach out</h2>` + reach.map(h => lineBtn(`<b>${esc(Fam(h))}</b> <span class="muted">· talked ${esc(span(since(h.lastContacted)))} ago</span>`, h.id, talkedBtn(h))).join("");
    }

    const due = D.Households.filter(visitDue).sort((a, b) => (a.lastVisited || "").localeCompare(b.lastVisited || ""));
    if (due.length) {
      html += `<h2 class="sh">Due a visit</h2>` + due.map(h => lineBtn(`<b>${esc(Fam(h))}</b> <span class="muted">· ${isYmd(h.lastVisited) ? "last visit " + esc(ago(h.lastVisited)) : "no visit logged"}</span>`, h.id,
        `<button class="btn small ghost" type="button" data-act="sched" data-hid="${esc(h.id)}">Schedule</button>`)).join("");
    }

    const unlogged = regulars().filter(h => !isYmd(h.lastContacted));
    if (unlogged.length) {
      html += `<h2 class="sh">Not yet logged</h2><p class="hint">Tap a household to log when you last talked or visited.</p><div class="chips">` +
        unlogged.map(h => `<button class="chip" type="button" data-act="hh" data-id="${esc(h.id)}">${esc(h.name)}</button>`).join("") + `</div>`;
    }
    if (!D.Households.length) html += `<p class="empty">No households yet. Add them under People.</p>`;
    return html;
  };

  const vVisits = () => {
    const t = today();
    const planned = D.Visits.filter(v => v.status === "planned" && hh(v.householdId)).sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
    const late = planned.filter(v => v.date < t);
    const ahead = planned.filter(v => v.date >= t);
    let html = `<div class="addrow"><button class="btn wide" type="button" data-act="sched">Schedule a visit</button></div>`;
    if (late.length) html += `<h2 class="sh">Not marked done</h2>` + late.map(v => visitCard(v, true)).join("");
    html += `<h2 class="sh">Scheduled</h2>` + (ahead.length ? ahead.map(v => visitCard(v, true)).join("") : `<p class="clear">No visits scheduled.</p>`);

    const fus = D.Followups.filter(f => f.done !== "yes" && hh(f.householdId)).sort((a, b) => (a.due || "9999").localeCompare(b.due || "9999"));
    if (fus.length) html += `<h2 class="sh">Follow-ups</h2>` + fus.map(fuLine).join("");

    const rot = regulars().map(h => {
      const s = since(h.lastVisited);
      return { h, s, r: s === null ? Infinity : s / every(h), next: plannedFor(h.id) };
    }).sort((a, b) => (b.r - a.r) || a.h.name.localeCompare(b.h.name));
    if (rot.length) {
      html += `<h2 class="sh">Rotation</h2><p class="hint">Most overdue first.</p>` + rot.map(({ h, s, next }) => {
        const last = s === null ? "No visit logged" : `Last visit ${shortDate(h.lastVisited)}`;
        let state;
        if (next) state = `<span class="muted">scheduled ${esc(shortDate(next.date))}</span>`;
        else if (s === null || s >= every(h)) state = `<span class="when">due now</span>`;
        else state = `<span class="muted">due in ${esc(span(every(h) - s))}</span>`;
        return lineBtn(`<b>${esc(Fam(h))}</b><br><span class="muted">${esc(last)} · ${esc(everyLabel(h))} ·</span> ${state}`, h.id,
          next ? "" : `<button class="btn small ghost" type="button" data-act="sched" data-hid="${esc(h.id)}">Schedule</button>`);
      }).join("");
    }

    const recent = D.Visits.filter(v => v.status === "done" && hh(v.householdId)).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 8);
    if (recent.length) {
      html += `<h2 class="sh">Recent visits</h2>` + recent.map(v => lineBtn(`<b>${esc(shortDate(v.date))}:</b> ${esc(Fam(hh(v.householdId)))}${v.notes ? `<br><span class="muted">${esc(v.notes.length > 90 ? v.notes.slice(0, 90) + "…" : v.notes)}</span>` : ""}`, v.householdId)).join("");
    }
    return html;
  };

  const hhButton = h => {
    const ppl = peopleOf(h.id);
    const vis = isVisitor(h);
    const late = !vis && (since(h.lastContacted) >= CONTACT_DAYS || visitDue(h));
    const line = vis ? `Visitor${isYmd(h.firstVisit) ? " since " + shortDate(h.firstVisit) : ""}. ${lastLine(h)}` : lastLine(h);
    return `<button class="hh" type="button" data-act="hh" data-id="${esc(h.id)}"><span class="n">${esc(h.name)}${h.care ? ` <small class="when">· ${esc(h.care.toLowerCase())}</small>` : ""}</span>${ppl.length ? `<span class="m">${esc(names(ppl))}</span>` : ""}<span class="s ${late ? "when" : "muted"}">${esc(line)}</span></button>`;
  };
  const peopleList = () => {
    const q = search.trim().toLowerCase();
    const match = h => !q || h.name.toLowerCase().includes(q) || peopleOf(h.id).some(p => p.name.toLowerCase().includes(q));
    const regs = regulars().filter(match), vis = visitors().filter(match);
    if (!regs.length && !vis.length) return `<p class="clear">${q ? "No one by that name." : "No households yet."}</p>`;
    return regs.map(hhButton).join("") + (vis.length ? `<h2 class="sh">Visitors</h2>` + vis.map(hhButton).join("") : "");
  };
  const vPeople = () => `
    ${v2() ? `<div class="quick" style="margin-top:12px"><button class="btn" type="button" data-act="attend">Take attendance</button><button class="btn ghost" type="button" data-act="addvisitor">Add a visitor</button></div>
    <div class="chips"><button class="link" type="button" data-act="atthistory">Attendance history</button></div>` : ""}
    <label class="fld" style="margin-top:12px"><span class="sr">Search</span><input type="text" id="q" placeholder="Search by name" value="${esc(search)}" autocomplete="off" autocapitalize="words"></label>
    <div id="plist">${peopleList()}</div>
    <div class="addrow"><input type="text" id="newh" placeholder="New household: last name" autocomplete="off" autocapitalize="words"><button class="btn" type="button" data-act="addh">Add</button></div>`;

  const vAreas = () => {
    const groups = {};
    sortedH().forEach(h => { const a = (h.area || "").trim() || "No area set"; (groups[a] = groups[a] || []).push(h); });
    const keys = Object.keys(groups).sort((a, b) => (a === "No area set") - (b === "No area set") || groups[b].length - groups[a].length || a.localeCompare(b));
    let html = `<p class="hint">Check the households you could see on one trip. A household’s area comes from its address; change it on its page.</p>`;
    html += keys.map(a => `<div class="town"><h2 class="sh">${esc(a)} <span class="muted" style="font-weight:500;font-size:18px">· ${groups[a].length}</span></h2>` + groups[a].map(h => {
      const next = plannedFor(h.id);
      const state = next ? `Scheduled ${shortDate(next.date)}` : visitDue(h) ? "Due a visit" : isYmd(h.lastVisited) ? `Last visit ${ago(h.lastVisited)}` : "No visit logged";
      return `<label class="pick"><input type="checkbox" data-act="pick" value="${esc(h.id)}"${sel.includes(h.id) ? " checked" : ""}><span><b>${esc(Fam(h))}</b><small class="${!next && visitDue(h) ? "when" : ""}">${esc(state)}${h.address ? "" : " · no address"}</small></span></label>`;
    }).join("") + `</div>`).join("");
    if (sel.length) {
      const chosen = sel.map(hh).filter(Boolean);
      const addrs = chosen.map(h => h.address).filter(Boolean);
      html += `<div class="tripbar"><p><b>${chosen.length} chosen:</b> ${esc(chosen.map(h => h.name).join(", "))}</p>
        <button class="btn small" type="button" data-act="trip">Plan the trip</button>
        ${addrs.length ? `<a class="btn small ghost" href="${esc(mapUrl(addrs))}" target="_blank" rel="noopener">Map the route</a>` : ""}
        <button class="link" type="button" data-act="clearsel">Clear</button></div>`;
    }
    return html;
  };

  const vSettings = () => `
    <div class="srow"><h3>Your list</h3>
      ${conn ? `<p>Connected to your Shepherding Sheet.${loadedAt ? " Last updated " + esc(new Date(loadedAt).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })) + "." : ""}</p>
        <div class="chips"><button class="btn small" type="button" data-act="reload">Refresh now</button><button class="link" type="button" data-act="disconnect">${confirmKey === "disconnect" ? "Tap again to disconnect this phone" : "Disconnect"}</button></div>`
      : `<p>Paste the connection code from the Connect tab of your Shepherding Sheet.</p>
        <textarea id="code" rows="3" placeholder="Connection code" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false"></textarea>
        <div class="chips"><button class="btn" type="button" data-act="connect">Connect</button></div>`}
    </div>
    <div class="srow"><h3>Notifications</h3><p id="push-text">Checking…</p>
      <div class="chips"><button class="btn" type="button" id="push-btn" hidden>Turn on</button><button class="btn ghost" type="button" id="push-test" data-act="testpush" hidden>Send a test</button></div>
    </div>
    ${conn && v3() ? `<div class="srow"><h3>Connect card</h3><p>The connect card on the church site sends cards to your inbox here. To switch it on, copy this phone’s script address and send it to Claude. The address alone can’t open your list.</p><div class="chips"><button class="btn small ghost" type="button" data-act="copyconn">Copy the script address</button></div></div>` : ""}
    <div class="srow"><h3>Appearance</h3>
      <div class="seg" role="group" aria-label="Appearance"><button type="button" data-t="auto">Auto</button><button type="button" data-t="light">Light</button><button type="button" data-t="dark">Dark</button></div>
    </div>
    <div class="srow"><h3>How it works</h3>
      <p>Your list lives in your private Google Sheet. Scheduled visits go on the Church calendar as private events. Your morning list comes at 7:15 AM; on Mondays it’s the week’s report. Each visit gets a reminder about an hour before.</p>
    </div>`;

  let churchBulletins = null;
  const fetchBulletins = () => {
    if (churchBulletins) return;
    churchBulletins = [];
    fetch("/Family-worship/bulletins.json", { cache: "no-store" })
      .then(r => (r.ok ? r.json() : []))
      .then(b => { churchBulletins = Array.isArray(b) ? b : []; if (view === "worship") render(); })
      .catch(() => {});
  };
  const bulletinToService = b => {
    const m = /^([A-Za-z]+) (\d{1,2}), (\d{4})$/.exec(b.date || "");
    if (!m || MONTHS.indexOf(m[1]) < 0) return null;
    const date = `${m[3]}-${pad(MONTHS.indexOf(m[1]) + 1)}-${pad(Number(m[2]))}`;
    const items = (b.sections || []).reduce((a, x) => a.concat(x.items || []), []);
    const by = l => items.find(i => i.label === l) || {};
    const songs = items.filter(i => i.song && i.number && i.song !== "Doxology").map(i => ({ slot: "Call to Worship", number: String(i.number), title: i.song }));
    const cf = by("Confession of Faith");
    let creed = cf.ref || "";
    if (cf.ref === "Westminster Shorter Catechism" && (cf.qa || []).length) {
      const ns = cf.qa.map(q => (/Q\. ?(\d+)/.exec(q.q) || [])[1]).filter(Boolean);
      if (ns.length) creed = ns.length > 1 ? `WSC ${ns[0]}–${ns[ns.length - 1]}` : `WSC ${ns[0]}`;
    }
    const sermon = by("Sermon"), pr = (b.prayers || []).slice(0, PRAYERS.length);
    return Object.assign(newService(date), {
      status: "ready", callToWorship: by("Call to Worship").ref || "", songs: JSON.stringify(songs),
      law: by("Reading of the Law").ref || "", pardon: by("Assurance of Pardon").ref || "", creed,
      ot: by("Old Testament Reading").ref || "", nt: by("New Testament Reading").ref || "",
      sermonTitle: sermon.title || "", preacher: sermon.ref || PREACHER, prayers: JSON.stringify(PRAYERS.map((_, i) => pr[i] || ""))
    });
  };
  const importable = () => (churchBulletins || []).map(bulletinToService).filter(x => x && !svcOn(x.date));

  const svcCard = date => {
    const x = svcOn(date);
    const n = dn(date) - dn(today());
    const when = n === 0 ? "Today" : longDate(date);
    if (!x) return `<div class="card"><p class="d">${esc(when)}</p><p class="n ${n < 7 ? "when" : "muted"}">Not planned</p><div class="row"><button class="btn small" type="button" data-act="svc" data-date="${date}">Plan it</button></div></div>`;
    const sg = songsOf(x), w = svcWarnings(x);
    return `<div class="card"><p class="d">${esc(when)} · ${x.status === "ready" ? "Ready" : `<span class="when">Draft</span>`}</p>
      <p class="n">${esc(x.sermonTitle || "No sermon title yet")}</p>
      <p class="a">${esc([x.nt || x.ot, sg.map(g => `No. ${g.number} ${g.title}`).join("; ")].filter(Boolean).join(" · ") || "Nothing chosen yet")}</p>
      ${w.length ? `<p class="a when">${esc(w.join(" "))}</p>` : ""}
      <div class="row"><button class="btn small ghost" type="button" data-act="svc" data-date="${date}">Open</button></div></div>`;
  };
  const vWorship = () => {
    if (!v3()) return `<p class="clear">Update the script in your Shepherding Sheet to turn on Lord’s Day planning.</p>`;
    const first = weekOf();
    let html = "";
    const imp = importable();
    if (imp.length) html += `<div class="card"><p class="n">Bring in past services</p><p class="a">The church app has ${imp.length} Lord’s Day${imp.length === 1 ? "" : "s"} not planned here yet: ${esc(imp.map(x => shortDate(x.date)).join(", "))}. Bring ${imp.length === 1 ? "it" : "them"} in so the planner knows what was sung and read.</p><div class="row"><button class="btn small" type="button" data-act="importsvc">Bring ${imp.length === 1 ? "it" : "them"} in</button></div></div>`;
    html += `<h2 class="sh">Coming Lord’s Days</h2>` + Array.from({ length: 6 }, (_, i) => svcCard(addDays(first, 7 * i))).join("");
    const past = pastServices(first).slice(0, 12);
    if (past.length) html += `<h2 class="sh">Past Lord’s Days</h2>` + past.map(x => `<div class="line"><button class="tx" type="button" data-act="svc" data-date="${x.date}"><b>${esc(shortDate(x.date))}:</b> ${esc(x.sermonTitle || "No sermon title")}<br><span class="muted">${esc([x.nt || x.ot, songsOf(x).map(g => "No. " + g.number).join(", ")].filter(Boolean).join(" · "))}</span></button></div>`).join("");
    if (!D.Songs.length) html += `<p class="hint">Your Treasury song list didn’t load. In the Sheet, use Shepherding > Refresh song list.</p>`;
    return html;
  };

  const VIEWS = { today: vToday, visits: vVisits, people: vPeople, worship: vWorship, areas: vAreas, settings: vSettings };

  /* ---------- Panels ---------- */
  const pHH = p => {
    const h = hh(p.id);
    if (!h) return `<div class="ph"><h2>Not found</h2>${X}</div><p class="clear">This household was removed.</p>`;
    const t = today();
    const ppl = peopleOf(h.id);
    const next = plannedFor(h.id);
    const fus = D.Followups.filter(f => f.householdId === h.id && f.done !== "yes").sort((a, b) => (a.due || "9999").localeCompare(b.due || "9999"));
    const items = D.Items.filter(i => i.householdId === h.id).sort((a, b) => (a.date || "9999").localeCompare(b.date || "9999"));
    const notesFor = date => D.Visits.filter(v => v.householdId === h.id && v.status === "done" && v.date === date && v.notes).map(v => v.notes).join("\n\n");
    const hist = D.Log.filter(l => l.householdId === h.id).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 25);
    const mdSel = (key, val, label) => {
      const m = isMd(val) ? val.slice(0, 2) : "", d = isMd(val) ? val.slice(3) : "";
      return `<div class="md" data-md="${esc(key)}"><select aria-label="${esc(label)} month"><option value="">Month</option>${MONTHS.map((n, i) => `<option value="${pad(i + 1)}"${m === pad(i + 1) ? " selected" : ""}>${n.slice(0, 3)}</option>`).join("")}</select><select aria-label="${esc(label)} day"><option value="">Day</option>${Array.from({ length: 31 }, (_, i) => `<option value="${pad(i + 1)}"${d === pad(i + 1) ? " selected" : ""}>${i + 1}</option>`).join("")}</select></div>`;
    };
    const tel = (h.phone || "").replace(/[^\d+]/g, "");
    return `
    <div class="ph"><h2>${esc(h.name)}<span class="who">${ppl.length ? esc(names(ppl)) : "No one listed yet"}</span></h2>${X}</div>
    <p class="hint">${esc(lastLine(h))}${next ? ` Visit scheduled ${esc(longDate(next.date))}${next.time ? " at " + esc(clock(next.time)) : ""}.` : ""}${attLine(h.id) ? " " + esc(attLine(h.id)) : ""}</p>
    ${h.care ? `<p class="flag"><b>In care:</b> ${esc(h.care)}${isYmd(h.careSince) ? ", since " + esc(shortDate(h.careSince)) : ""}. You’ll be reminded to check on them every few days. <button class="link" type="button" data-act="clearcare" data-id="${esc(h.id)}">Clear</button></p>` : ""}
    ${isVisitor(h) ? `<p class="flag"><b>Visitor.</b>${isYmd(h.firstVisit) ? " First Sunday " + esc(longDate(h.firstVisit)) + "." : ""} <button class="link" type="button" data-act="makeregular" data-id="${esc(h.id)}">They’ve stayed: make them a regular household</button></p>` : ""}
    <div class="quick">
      <button class="btn" type="button" data-act="talked" data-id="${esc(h.id)}">Talked today</button>
      <button class="btn" type="button" data-act="logvisit" data-id="${esc(h.id)}">Log a visit</button>
      ${next ? `<button class="btn ghost span2" type="button" data-act="sched" data-id="${esc(next.id)}">Change visit</button>` : `<button class="btn ghost span2" type="button" data-act="sched" data-hid="${esc(h.id)}">Schedule a visit</button>`}
    </div>
    ${tel || h.address ? `<div class="chips">${tel ? `<a class="btn small ghost" href="tel:${esc(tel)}">Call</a><a class="btn small ghost" href="sms:${esc(tel)}">Text</a>` : ""}${h.address ? `<a class="btn small ghost" href="${esc(mapUrl([h.address]))}" target="_blank" rel="noopener">Directions</a>` : ""}</div>` : ""}

    <div class="grp"><h3>Follow-ups</h3>
      ${fus.map(f => `<div class="item"><p>${esc(f.text)}${f.due ? ` <small class="${f.due < t ? "when" : ""}">· ${f.due < t ? "was due" : "due"} ${esc(shortDate(f.due))}</small>` : ""}</p><button class="btn small ghost" type="button" data-act="fudone" data-id="${esc(f.id)}">Done</button></div>`).join("") || `<p class="hint">None open.</p>`}
      <div class="addi"><input type="text" id="fu-text" placeholder="Follow-up" autocomplete="off"><input type="date" id="fu-due" aria-label="Due date"><button class="btn small" type="button" data-act="addfu" data-id="${esc(h.id)}">Add</button></div>
      <p class="hint">Give it a due date and it comes in your morning list that day.</p>
    </div>

    <div class="grp"><h3>Details</h3>
      ${v2() ? `<label class="fld"><span>Care</span><select data-f="care"><option value="">Not in care</option>${Array.from(new Set(CARE.concat(h.care ? [h.care] : []))).map(c => `<option${h.care === c ? " selected" : ""}>${esc(c)}</option>`).join("")}</select></label>` : ""}
      <label class="fld"><span>Address</span><input type="text" data-f="address" value="${esc(h.address)}" autocomplete="off"></label>
      <div class="two">
        <label class="fld"><span>Phone</span><input type="tel" data-f="phone" value="${esc(h.phone)}" autocomplete="off"></label>
        <label class="fld"><span>Area</span><input type="text" data-f="area" value="${esc(h.area)}" placeholder="Town" autocomplete="off" autocapitalize="words"></label>
      </div>
      <div class="two">
        <label class="fld"><span>Visit</span><select data-f="visitEveryDays">${EVERY.map(([d, l]) => `<option value="${d}"${every(h) === d ? " selected" : ""}>${l}</option>`).join("")}</select></label>
        <div class="fld"><span>Anniversary</span>${mdSel("anniversary", h.anniversary, "Anniversary")}</div>
      </div>
      <div class="two">
        <label class="fld"><span>Last talked</span><input type="date" data-f="lastContacted" value="${esc(h.lastContacted)}" max="${t}"></label>
        <label class="fld"><span>Last visited</span><input type="date" data-f="lastVisited" value="${esc(h.lastVisited)}" max="${t}"></label>
      </div>
      <label class="fld"><span>Notes</span><textarea data-f="notes" rows="4">${esc(h.notes)}</textarea></label>
    </div>

    <div class="grp"><h3>People</h3>
      ${ppl.map(pp => `<div class="person"><span class="pn">${esc(pp.name)}<small>${esc(pp.role)}</small></span>
        <button class="${confirmKey === "p:" + pp.id ? "btn small" : "x"}" type="button" data-act="delp" data-id="${esc(pp.id)}" aria-label="Remove ${esc(pp.name)}">${confirmKey === "p:" + pp.id ? "Remove?" : "×"}</button>
        <div class="fld" style="grid-column:1/-1;margin:0"><span>Birthday</span>${mdSel("p:" + pp.id, pp.birthday, pp.name + " birthday")}</div></div>`).join("")}
      <div class="addp"><input type="text" id="np-name" placeholder="Name" autocomplete="off" autocapitalize="words"><select id="np-role" aria-label="Role">${ROLES.map(r => `<option>${r}</option>`).join("")}</select><button class="btn small" type="button" data-act="addp" data-id="${esc(h.id)}">Add</button></div>
    </div>

    <div class="grp"><h3>Items of note</h3>
      ${items.map(i => `<div class="item"><p>${esc(i.text)}${i.date ? ` <small>· ${esc(shortDate(i.date))}</small>` : ""}</p><button class="${confirmKey === "i:" + i.id ? "btn small" : "x"}" type="button" data-act="delitem" data-id="${esc(i.id)}" aria-label="Remove">${confirmKey === "i:" + i.id ? "Remove?" : "×"}</button></div>`).join("")}
      <div class="addi"><input type="text" id="ni-text" placeholder="Surgery, new job, a hard week" autocomplete="off"><input type="date" id="ni-date" aria-label="Date"><button class="btn small" type="button" data-act="additem" data-id="${esc(h.id)}">Add</button></div>
      <p class="hint">Give it a date and it comes up in your morning list.</p>
    </div>

    <div class="grp"><h3>History</h3>
      ${hist.length ? `<ul class="hist">${hist.map(l => {
        const notes = l.kind === "visit" ? notesFor(l.date) : "";
        return `<li><span>${esc(longDate(l.date))}</span>${l.kind === "visit" ? "Visited" : "Talked"}${l.note ? ": " + esc(l.note) : ""}${notes ? `<br>${esc(notes).replace(/\n/g, "<br>")}` : ""}</li>`;
      }).join("")}</ul>` : `<p class="hint">Nothing logged yet.</p>`}
    </div>

    <div class="danger"><button class="${confirmKey === "h:" + h.id ? "btn" : "link"}" type="button" data-act="delh" data-id="${esc(h.id)}">${confirmKey === "h:" + h.id ? "Tap again to remove the " + esc(h.name) + " household and all its history" : "Remove this household"}</button></div>`;
  };

  const pSched = p => {
    const v = p.id ? D.Visits.find(x => x.id === p.id) : null;
    const hid = v ? v.householdId : (p.hid || "");
    const h = hh(hid);
    const mins = v ? (Number(v.minutes) || 60) : 60;
    return `
    <div class="ph"><h2>${v ? "Change visit" : "Schedule a visit"}${h ? `<span class="who">${esc(Fam(h))}</span>` : ""}</h2>${X}</div>
    <div style="margin-top:14px">
      ${h ? "" : `<label class="fld"><span>Household</span><select id="s-h"><option value="">Choose a household</option>${sortedH().map(x => `<option value="${esc(x.id)}">${esc(Fam(x))}</option>`).join("")}</select></label>`}
      <div class="two">
        <label class="fld"><span>Date</span><input type="date" id="s-d" value="${esc(v ? v.date : "")}"></label>
        <label class="fld"><span>Time</span><input type="time" id="s-t" value="${esc(v ? v.time : "")}" step="300"></label>
      </div>
      <label class="fld"><span>Length</span><select id="s-m">${[30, 45, 60, 90, 120].map(m => `<option value="${m}"${m === mins ? " selected" : ""}>${m < 60 ? m + " minutes" : m === 60 ? "1 hour" : m === 90 ? "1½ hours" : "2 hours"}</option>`).join("")}</select></label>
      <p class="hint">It goes on the Church calendar as a private event. Your phone gets a reminder about an hour before.</p>
      <button class="btn wide" type="button" data-act="savesched" data-id="${esc(v ? v.id : "")}" data-hid="${esc(hid)}">Save</button>
      ${v ? `<div class="danger"><button class="${confirmKey === "v:" + v.id ? "btn" : "link"}" type="button" data-act="cancelvisit" data-id="${esc(v.id)}">${confirmKey === "v:" + v.id ? "Tap again to cancel this visit" : "Cancel this visit"}</button></div>` : ""}
    </div>`;
  };

  const pDone = p => {
    const v = p.id ? D.Visits.find(x => x.id === p.id) : null;
    const h = hh(v ? v.householdId : p.hid);
    if (!h) return `<div class="ph"><h2>Not found</h2>${X}</div>`;
    const t = today();
    const date = v && v.date <= t ? v.date : t;
    const fu = `<div class="fu"><input type="text" class="fu-t" placeholder="Follow-up" autocomplete="off"><input type="date" class="fu-d" aria-label="Due date"></div>`;
    return `
    <div class="ph"><h2>Visit notes<span class="who">${esc(Fam(h))}</span></h2>${X}</div>
    <div style="margin-top:14px">
      <label class="fld"><span>Date</span><input type="date" id="d-d" value="${esc(date)}" max="${t}"></label>
      <label class="fld"><span>Notes</span><textarea id="d-n" rows="6" placeholder="How they are, what you talked about, what to pray for"></textarea></label>
      <div class="grp" style="margin-top:8px"><h3>Follow-ups</h3>${fu}${fu}${fu}<p class="hint">Leave blank what you don’t need. A due date puts it in your morning list.</p></div>
      <button class="btn wide" type="button" data-act="savedone" data-id="${esc(v ? v.id : "")}" data-hid="${esc(h.id)}">Save visit</button>
    </div>`;
  };

  const tripPlan = p => {
    const list = sel.map(hh).filter(Boolean);
    if (!list.length) return `<p class="clear">No households chosen.</p>`;
    let at = /^\d{2}:\d{2}$/.test(p.time || "") ? p.time : "";
    return list.map((h, i) => {
      const row = `<div class="line"><p class="tx" style="cursor:default"><b>${at ? esc(clock(at)) : "—"}</b> ${esc(Fam(h))}${h.address ? "" : ` <span class="when">· no address</span>`}</p>${i ? `<button class="btn small ghost" type="button" data-act="tripup" data-i="${i}" aria-label="Move up">Move up</button>` : ""}</div>`;
      if (at) at = addMin(at, Number(p.len) + Number(p.gap));
      return row;
    }).join("");
  };
  const pTrip = p => `
    <div class="ph"><h2>Plan the trip<span class="who">${sel.length} household${sel.length === 1 ? "" : "s"}</span></h2>${X}</div>
    <div style="margin-top:14px">
      <div class="two">
        <label class="fld"><span>Date</span><input type="date" id="t-d" data-trip="date" value="${esc(p.date)}"></label>
        <label class="fld"><span>First visit</span><input type="time" id="t-t" data-trip="time" value="${esc(p.time)}" step="300"></label>
      </div>
      <div class="two">
        <label class="fld"><span>Each visit</span><select data-trip="len">${[30, 45, 60, 90].map(m => `<option value="${m}"${Number(p.len) === m ? " selected" : ""}>${m < 60 ? m + " minutes" : m === 60 ? "1 hour" : "1½ hours"}</option>`).join("")}</select></label>
        <label class="fld"><span>Driving between</span><select data-trip="gap">${[10, 15, 20, 30, 45].map(m => `<option value="${m}"${Number(p.gap) === m ? " selected" : ""}>${m} minutes</option>`).join("")}</select></label>
      </div>
      <div id="t-plan">${tripPlan(p)}</div>
      <button class="btn wide" type="button" data-act="savetrip" style="margin-top:16px">Schedule these visits</button>
      <p class="hint">Each goes on the Church calendar as a private event with its own reminder.</p>
    </div>`;

  const pAttend = p => {
    const date = p.date || lastSunday();
    const present = new Set(D.Attendance.filter(a => a.date === date).map(a => a.householdId));
    const row = h => `<label class="pick"><input type="checkbox" class="att" value="${esc(h.id)}"${present.has(h.id) ? " checked" : ""}><span><b>${esc(Fam(h))}</b>${peopleOf(h.id).length > 1 ? `<small>${esc(names(peopleOf(h.id)))}</small>` : ""}</span></label>`;
    const vis = visitors();
    return `
    <div class="ph"><h2>Attendance<span class="who">${present.size ? "Already recorded. Change it below." : "Check each household that was there."}</span></h2>${X}</div>
    <label class="fld" style="margin-top:14px"><span>Sunday</span><input type="date" data-attdate="1" value="${esc(date)}" max="${today()}"></label>
    ${regulars().map(row).join("")}
    ${vis.length ? `<div class="grp"><h3>Visitors</h3>${vis.map(row).join("")}</div>` : ""}
    <p class="hint" id="att-count">${present.size} checked.</p>
    ${panels.length < 2 && attDates().length ? `<div class="chips" style="margin-top:0"><button class="link" type="button" data-act="atthistory">See attendance history</button></div>` : ""}
    <button class="btn wide" type="button" data-act="saveattend" style="margin-top:8px">Save attendance</button>`;
  };

  const pVisitor = () => `
    <div class="ph"><h2>Add a visitor<span class="who">From a connect card</span></h2>${X}</div>
    <div style="margin-top:14px">
      <label class="fld"><span>Last name</span><input type="text" id="v-name" autocomplete="off" autocapitalize="words"></label>
      <label class="fld"><span>First names</span><input type="text" id="v-people" placeholder="Separate with commas" autocomplete="off" autocapitalize="words"></label>
      <div class="two">
        <label class="fld"><span>Phone</span><input type="tel" id="v-phone" autocomplete="off"></label>
        <label class="fld"><span>First Sunday</span><input type="date" id="v-date" value="${esc(lastSunday())}" max="${today()}"></label>
      </div>
      <label class="fld"><span>Address</span><input type="text" id="v-addr" autocomplete="off"></label>
      <label class="fld"><span>How they found us</span><input type="text" id="v-how" autocomplete="off"></label>
      <label class="fld"><span>Prayer request</span><textarea id="v-pray" rows="3"></textarea></label>
      <p class="hint">Two follow-ups are added for you: a call to thank them for coming, due two days after their first Sunday, and a visit within three weeks.</p>
      <button class="btn wide" type="button" data-act="savevisitor">Add visitor</button>
    </div>`;

  const pFow = () => {
    const cur = familyOfWeek();
    return `
    <div class="ph"><h2>Family of the week<span class="who">For the Lord’s Day, ${esc(longDate(weekOf()).split(", ")[1])}</span></h2>${X}</div>
    <p class="hint">Choose the household to pray for this Lord’s Day. The one you replace comes up next week.</p>
    ${regulars().map(h => `<div class="line"><button class="tx" type="button" data-act="setfow" data-id="${esc(h.id)}"><b>${esc(Fam(h))}</b> <span class="muted">${cur && cur.id === h.id ? "· this week" : isYmd(h.prayedOn) && h.prayedOn < weekOf() ? "· last " + esc(shortDate(h.prayedOn)) : ""}</span></button></div>`).join("")}`;
  };

  const pHistory = () => {
    const head = `<div class="ph"><h2>Attendance history<span class="who">Households at church each Sunday</span></h2>${X}</div>`;
    const ds = attDates();
    if (!ds.length) return head + `<p class="clear">No attendance taken yet.</p><button class="btn wide" type="button" data-act="attend" style="margin-top:12px">Take attendance</button>`;
    const cols = ds.slice(0, 6).reverse();
    const md = d => `${Number(d.slice(5, 7))}/${Number(d.slice(8))}`;
    const total = H => (d => H.filter(h => presentOn(h.id, d)).length);
    const rowFor = h => {
      const cells = cols.map(d => {
        if (isVisitor(h) && isYmd(h.firstVisit) && d < h.firstVisit) return `<td></td>`;
        return presentOn(h.id, d) ? `<td class="y" aria-label="Present ${md(d)}">●</td>` : `<td class="n" aria-label="Absent ${md(d)}">○</td>`;
      }).join("");
      return `<tr><td><button class="link nm" type="button" data-act="hh" data-id="${esc(h.id)}">${esc(h.name)}</button></td>${cells}</tr>`;
    };
    const regs = regulars(), vis = visitors();
    return head + `
    <div class="grp"><h3>Sundays</h3>
      ${ds.slice(0, 12).map(d => { const n = D.Attendance.filter(a => a.date === d).length; return `<div class="line"><button class="tx" type="button" data-act="attendon" data-date="${esc(d)}"><b>${esc(longDate(d).split(", ")[1])}</b> <span class="muted">· ${n} household${n === 1 ? "" : "s"}</span></button><button class="btn small ghost" type="button" data-act="attendon" data-date="${esc(d)}">Change</button></div>`; }).join("")}
    </div>
    <div class="grp"><h3>By household</h3>
      <p class="hint">The last ${cols.length} Sunday${cols.length === 1 ? "" : "s"} taken. ● there, ○ missed.</p>
      <table class="attgrid">
        <thead><tr><th></th>${cols.map(d => `<th>${md(d)}</th>`).join("")}</tr></thead>
        <tbody>${regs.map(rowFor).join("")}
        ${vis.length ? `<tr><td colspan="${cols.length + 1}" class="sub">Visitors</td></tr>` + vis.map(rowFor).join("") : ""}</tbody>
      </table>
    </div>`;
  };

  const pService = p => {
    const exists = !!svcOn(p.date);
    const x = svcOn(p.date) || newService(p.date);
    const songs = songsOf(x);
    const cp = creedParts(x.creed);
    const ctype = p.ctype !== undefined ? p.ctype : cp.type;
    const nx = nextWsc(p.date);
    const pr = prayersOf(x);
    const prev = pastServices(p.date)[0];
    const prevPr = prev ? prayersOf(prev) : [];
    const fw = regulars().find(h => h.prayedOn === p.date);
    const care = sortedH().filter(h => h.care);
    const warn = exists ? svcWarnings(x) : [];
    const ref = (f, label, ph) => `<label class="fld"><span>${label}</span><input type="text" data-sf="${f}" value="${esc(x[f])}" placeholder="${esc(ph)}" autocomplete="off" autocapitalize="words"></label>`;
    const opt = (v, l) => `<option value="${esc(v)}"${ctype === v ? " selected" : ""}>${esc(l)}</option>`;
    return `
    <div class="ph"><h2>${esc(longDate(p.date))}<span class="who">${exists ? (x.status === "ready" ? "Ready" : "Draft") : "Not planned yet"}</span></h2>${X}</div>
    ${warn.length ? `<p class="flag">${warn.map(esc).join("<br>")}</p>` : ""}
    <div class="grp"><h3>I. God Calls Us to Worship</h3>
      ${ref("callToWorship", "Call to Worship", "Psalm 29:1–2, 11")}
      <div class="fld"><span>Psalm or hymn</span>
        ${songs.map((g, i) => `<div class="item"><p><b>No. ${esc(g.number)}</b> ${esc(g.title)}${i ? ` <small>· ${esc(g.slot || "Song")}</small>` : ""}</p><button class="btn small ghost" type="button" data-act="picksong" data-i="${i}">Change</button></div>`).join("")}
        ${songs.length ? "" : `<button class="btn ghost wide" type="button" data-act="picksong" data-i="0">Choose a psalm or hymn</button>`}
      </div>
      ${songs.length ? `<div class="chips" style="margin-top:0"><button class="link" type="button" data-act="picksong" data-i="${songs.length}">Add another song</button></div>` : ""}
    </div>
    <div class="grp"><h3>II. God Calls Us to Confession</h3>
      ${ref("law", "Reading of the Law", "Galatians 5:16–21")}
      ${ref("pardon", "Assurance of Pardon", "Galatians 5:22–24")}
      <label class="fld"><span>Confession of Faith</span><select data-creed="type">${opt("", "Choose")}${opt("WSC", "Westminster Shorter Catechism")}${opt("Apostles’ Creed", "Apostles’ Creed")}${opt("Nicene Creed", "Nicene Creed")}${opt("Other", "Other")}</select></label>
      ${ctype === "WSC" ? `<div class="two"><label class="fld"><span>From Q.</span><input type="number" inputmode="numeric" min="1" max="107" data-creed="from" value="${esc(cp.type === "WSC" ? cp.from : "")}"></label><label class="fld"><span>To Q.</span><input type="number" inputmode="numeric" min="1" max="107" data-creed="to" value="${esc(cp.type === "WSC" ? cp.to : "")}"></label></div>` : ""}
      ${ctype === "Other" ? `<label class="fld"><span>Which</span><input type="text" data-creed="text" value="${esc(cp.type === "Other" ? cp.text : "")}" autocomplete="off"></label>` : ""}
      ${nx && !(cp.type === "WSC" && Number(cp.from) === nx.from) ? `<p class="hint">Next in order: Q. ${nx.from}${nx.to !== nx.from ? "–" + nx.to : ""}. <button class="link" type="button" data-act="usewsc" data-from="${nx.from}" data-to="${nx.to}">Use it</button></p>` : ""}
    </div>
    <div class="grp"><h3>III. Prayers in the Bulletin</h3>
      ${PRAYERS.map((c, i) => `<label class="fld"><span>${esc(c)}${i === 2 && fw ? ` · this week, ${esc(fam(fw))}` : ""}${i === 8 && care.length ? ` · in care: ${esc(care.map(fam).join(", "))}` : ""}</span><input type="text" data-pr="${i}" value="${esc(pr[i])}" placeholder="${esc(prevPr[i] && prevPr[i] !== pr[i] ? "Last time: " + prevPr[i] : "")}" autocomplete="off"></label>`).join("")}
      <p class="hint">The family of the week and those in care show here for your own praying. The bulletin keeps them general.</p>
    </div>
    <div class="grp"><h3>IV. God Speaks to Us in His Word</h3>
      ${ref("ot", "Old Testament Reading", "Genesis 3:8–13")}
      ${ref("nt", "New Testament Reading", "1 Corinthians 5")}
      ${ref("sermonTitle", "Sermon title", "")}
      <div class="two">${ref("preacher", "Preacher", PREACHER)}${ref("series", "Series", "1 Corinthians")}</div>
    </div>
    <div class="grp"><h3>Notes</h3><textarea data-sf="notes" rows="3" placeholder="Anything else for this Lord’s Day">${esc(x.notes)}</textarea></div>
    <div class="quick">
      <button class="btn${x.status === "ready" ? " ghost" : ""}" type="button" data-act="svcready">${x.status === "ready" ? "Mark as draft" : "Mark ready"}</button>
      <button class="btn ghost" type="button" data-act="svccopy">Copy the plan</button>
    </div>
    <p class="hint">When it’s ready, ask Claude to build Sunday’s bulletin. Claude reads the plan from your Sheet. Or copy it and send it.</p>
    ${exists ? `<div class="danger"><button class="${confirmKey === "s:" + x.id ? "btn" : "link"}" type="button" data-act="svcdel" data-id="${esc(x.id)}">${confirmKey === "s:" + x.id ? "Tap again to delete this plan" : "Delete this plan"}</button></div>` : ""}`;
  };

  const songPool = () => {
    const map = new Map();
    D.Songs.forEach(g => map.set(String(g.number), { number: String(g.number), title: g.title, kind: g.kind || "", slot: g.slot || "" }));
    D.Services.forEach(x => songsOf(x).forEach(g => { if (g.number && !map.has(g.number)) map.set(g.number, { number: g.number, title: g.title, kind: /^psalm/i.test(g.title) ? "Psalm" : "", slot: "" }); }));
    return Array.from(map.values()).sort((a, b) => (Number(a.number) || 0) - (Number(b.number) || 0));
  };
  const songRows = p => {
    const q = (p.q || "").trim().toLowerCase();
    const f = p.f || "All";
    const list = songPool().filter(g => (f === "All" || (f === "Psalms" ? (g.kind === "Psalm" || /^psalm/i.test(g.title)) : g.slot === f))
      && (!q || g.title.toLowerCase().includes(q) || g.number === q));
    if (!list.length) return `<p class="clear">No song in your list matches. Add it below.</p>`;
    return list.map(g => {
      const l = lastSung(g.number, p.date);
      const recent = l && dn(p.date) - dn(l) <= 28;
      return `<div class="line"><button class="tx" type="button" data-act="choosesong" data-n="${esc(g.number)}" data-t="${esc(g.title)}"><b>${esc(g.number)}</b> ${esc(g.title)}<br><span class="${recent ? "when" : "muted"}">${esc([g.slot, l ? "last sung " + shortDate(l) : "not sung here yet"].filter(Boolean).join(" · "))}</span></button></div>`;
    }).join("");
  };
  const pSongs = p => `
    <div class="ph"><h2>Choose a song<span class="who">${esc(longDate(p.date))}</span></h2>${X}</div>
    <label class="fld" style="margin-top:14px"><span class="sr">Search</span><input type="text" id="song-q" placeholder="Search by title or number" value="${esc(p.q || "")}" autocomplete="off"></label>
    <div class="chips" style="margin-top:2px">${["All", "Psalms"].concat(SLOTS).map(f => `<button class="chip${(p.f || "All") === f ? " on" : ""}" type="button" data-act="songfilter" data-f="${esc(f)}">${esc(f)}</button>`).join("")}</div>
    <div id="songlist">${songRows(p)}</div>
    <div class="grp"><h3>Not in the list?</h3><p class="hint">Type the number and title exactly as the Treasury has them.</p>
      <div class="msong"><input type="text" id="ms-n" inputmode="numeric" placeholder="No." autocomplete="off"><input type="text" id="ms-t" placeholder="Title" autocomplete="off" autocapitalize="words"><button class="btn small" type="button" data-act="manualsong">Use</button></div>
    </div>
    ${p.i < songsOf(svcOn(p.date)).length ? `<div class="danger"><button class="link" type="button" data-act="removesong">Remove this song</button></div>` : ""}`;

  const pInbox = () => {
    const list = D.Inbox.filter(c => c.status === "new").sort((a, b) => a.received.localeCompare(b.received));
    return `<div class="ph"><h2>Connect cards<span class="who">${list.length ? list.length + " waiting" : "All caught up"}</span></h2>${X}</div>` +
      (list.length ? list.map(c => {
        const m = c.matchId && hh(c.matchId);
        const bits = [c.firstTime ? "First visit" : m ? `Looks like the ${m.name} household` : "Not matched", c.wantsVisit ? "asked for a visit" : "", c.prayer ? "prayer request" : ""].filter(Boolean).join(" · ");
        return `<div class="line"><button class="tx" type="button" data-act="card" data-id="${esc(c.id)}"><b>${esc(cardName(c))}</b> <span class="muted">· ${esc(shortDate(c.received.slice(0, 10)))}</span><br><span class="${c.wantsVisit ? "when" : "muted"}">${esc(bits)}</span></button></div>`;
      }).join("") : `<p class="clear">No cards waiting.</p>`);
  };
  const pCard = p => {
    const c = D.Inbox.find(x => x.id === p.id);
    if (!c) return `<div class="ph"><h2>Not found</h2>${X}</div>`;
    const match = p.match !== undefined ? p.match : (c.matchId && hh(c.matchId) ? c.matchId : (c.firstTime ? "new" : ""));
    const h = match && match !== "new" ? hh(match) : null;
    const row = (k, v) => (v ? `<li><span>${esc(k)}</span>${esc(v)}</li>` : "");
    let html = `<div class="ph"><h2>${esc(cardName(c))}<span class="who">Connect card · ${esc(longDate(c.received.slice(0, 10)))}</span></h2>${X}</div>
      <ul class="hist" style="margin-top:12px">${row("Others in the household", c.people)}${row("Phone", c.phone)}${row("Email", c.email)}${row("Address", c.address)}${row("First time with us", c.firstTime ? "Yes" : "")}${row("How they found us", c.how)}${row("Prayer request", c.prayer)}${row("Visit", c.wantsVisit ? "Asked for a visit from the pastor" : "")}</ul>
      <label class="fld" style="margin-top:16px"><span>Whose card is this?</span><select data-cardmatch="1"><option value="">Choose</option><option value="new"${match === "new" ? " selected" : ""}>A new visitor household</option>${sortedH().map(x => `<option value="${esc(x.id)}"${match === x.id ? " selected" : ""}>${esc(Fam(x))}</option>`).join("")}</select></label>`;
    if (h) {
      const digits = v => String(v || "").replace(/\D/g, "");
      const ph = c.phone && digits(c.phone) !== digits(h.phone);
      const ad = c.address && c.address.trim().toLowerCase() !== (h.address || "").trim().toLowerCase();
      const opt = (k, label, on) => `<label class="pick"><input type="checkbox" class="ca" value="${k}"${on ? " checked" : ""}><span>${label}</span></label>`;
      html += `<div class="grp"><h3>Add to the ${esc(h.name)} household</h3>
        ${c.prayer ? opt("prayer", "Add the prayer request to items of note", true) : ""}
        ${c.wantsVisit ? opt("visit", "Add a follow-up: they asked for a visit, due in a week", true) : ""}
        ${ph ? opt("phone", `Change phone: ${esc(h.phone || "none")} → <b>${esc(c.phone)}</b>`, !h.phone) : ""}
        ${ad ? opt("address", `Change address: ${esc(h.address || "none")} → <b>${esc(c.address)}</b>`, !h.address) : ""}
        ${c.email ? opt("email", `Add the email to their notes: ${esc(c.email)}`, true) : ""}
        <button class="btn wide" type="button" data-act="applycard" style="margin-top:12px">Apply</button></div>`;
    } else if (match === "new") {
      html += `<div class="grp"><h3>Add as a visitor</h3>
        <label class="fld"><span>Last name</span><input type="text" id="v-name" value="${esc(c.last)}" autocomplete="off"></label>
        <label class="fld"><span>First names</span><input type="text" id="v-people" value="${esc([c.first, c.people].filter(Boolean).join(", "))}" autocomplete="off"></label>
        <div class="two"><label class="fld"><span>Phone</span><input type="tel" id="v-phone" value="${esc(c.phone)}" autocomplete="off"></label><label class="fld"><span>First Sunday</span><input type="date" id="v-date" value="${esc(sundayOnOrBefore(c.received.slice(0, 10)))}" max="${today()}"></label></div>
        <label class="fld"><span>Address</span><input type="text" id="v-addr" value="${esc(c.address)}" autocomplete="off"></label>
        <p class="hint">How they found us, the prayer request and the email go into the household’s notes. A thank-you call and a visit are added as follow-ups.</p>
        <button class="btn wide" type="button" data-act="cardvisitor">Add visitor</button></div>`;
    }
    html += `<div class="danger"><button class="${confirmKey === "c:" + c.id ? "btn" : "link"}" type="button" data-act="dismisscard" data-id="${esc(c.id)}">${confirmKey === "c:" + c.id ? "Tap again to dismiss this card" : "Dismiss without adding anything"}</button></div>`;
    return html;
  };

  const PANELS = { hh: pHH, sched: pSched, done: pDone, trip: pTrip, attend: pAttend, visitor: pVisitor, fow: pFow, history: pHistory, service: pService, songs: pSongs, inbox: pInbox, card: pCard };

  // Applies several rows at once: on the phone first, then in the Sheet. Puts them back if the Sheet refuses.
  const runOps = async (ops, msg) => {
    const before = ops.map(([t, r]) => { const o = D[t].find(x => x.id === r.id); return o ? Object.assign({}, o) : null; });
    ops.forEach(([t, r]) => put(t, r));
    persist();
    render();
    try {
      const j = await busy(() => call("batch", { ops: ops.map(([table, row]) => ({ table, row })) }), msg);
      (j.rows || []).forEach((r, i) => { if (ops[i]) put(ops[i][0], r); });
      persist();
      render();
      return true;
    } catch (e) {
      ops.forEach(([t, r], i) => { if (before[i]) put(t, before[i]); else drop(t, r.id); });
      persist();
      render();
      return false;
    }
  };
  const visitorOps = f => {
    const id = newId();
    const first = isYmd(f.date) ? f.date : lastSunday();
    const later = (a, b) => (a > b ? a : b);
    const notes = [f.how ? "How they found us: " + f.how : "", f.pray ? "Prayer request: " + f.pray : "", f.email ? "Email: " + f.email : ""].filter(Boolean).join("\n");
    const ops = [["Households", { id, name: f.name, address: f.addr || "", phone: f.phone || "", area: "", visitEveryDays: String(DEFAULT_VISIT_DAYS), lastContacted: "", lastVisited: "", anniversary: "", notes, care: "", careSince: "", status: "visitor", firstVisit: first, prayedOn: "" }]];
    String(f.people || "").split(/,|&|\band\b/).map(x => x.trim()).filter(Boolean)
      .forEach(n => ops.push(["People", { id: newId(), householdId: id, name: n, role: "", birthday: "" }]));
    const callDue = later(addDays(first, 2), today());
    ops.push(["Followups", { id: newId(), householdId: id, visitId: "", text: "Call to thank them for coming", due: callDue, done: "" }]);
    ops.push(["Followups", { id: newId(), householdId: id, visitId: "", text: "Visit them", due: later(addDays(first, 21), today()), done: "" }]);
    ops.push(["Attendance", { id: newId(), date: first, householdId: id }]);
    return { ops, id, callDue };
  };
  const readVisitorForm = () => ({ name: val("v-name"), people: val("v-people"), phone: val("v-phone"), date: val("v-date"), addr: val("v-addr"), how: val("v-how"), pray: val("v-pray") });
  const setSong = g => {
    const p = panels[panels.length - 1];
    const x = svcOn(p.date) || newService(p.date);
    const arr = songsOf(x);
    const known = songPool().find(v => v.number === g.number);
    arr[p.i] = { slot: p.i === 0 ? "Call to Worship" : ((known && known.slot) || "Song"), number: g.number, title: g.title };
    save("Services", Object.assign({}, x, { songs: JSON.stringify(arr.filter(Boolean)) }));
    closePanel();
  };
  const planText = x => {
    const L = [`Lord’s Day, ${longDate(x.date).split(", ")[1]}, ${x.date.slice(0, 4)}`];
    const add = (k, v) => { if (v) L.push(`${k}: ${v}`); };
    add("Call to Worship", x.callToWorship);
    songsOf(x).forEach((g, i) => add(i ? (g.slot || "Song") : "Psalm or hymn", `No. ${g.number}, ${g.title}`));
    add("Reading of the Law", x.law);
    add("Assurance of Pardon", x.pardon);
    add("Confession of Faith", creedLabel(x.creed));
    add("Old Testament Reading", x.ot);
    add("New Testament Reading", x.nt);
    add("Sermon", [x.sermonTitle ? `“${x.sermonTitle}”` : "", x.preacher].filter(Boolean).join(", "));
    add("Series", x.series);
    const pr = prayersOf(x).map((t, i) => (t ? `${PRAYERS[i]}: ${t}` : "")).filter(Boolean);
    if (pr.length) { L.push("Prayers:"); pr.forEach(t => L.push("- " + t)); }
    add("Notes", x.notes);
    return L.join("\n");
  };
  const copyText = async (text, ok) => {
    try { await navigator.clipboard.writeText(text); toast(ok); }
    catch (e) {
      if (navigator.share) { try { await navigator.share({ text }); } catch (e2) {} }
      else toast("Couldn’t copy on this phone.");
    }
  };

  const editingPanel = () => {
    const a = document.activeElement;
    return !!(a && $("#panel").contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName));
  };
  const renderPanel = () => {
    const el = $("#panel");
    const p = panels[panels.length - 1];
    if (!p) {
      el.hidden = true;
      document.documentElement.style.overflow = "";
      return;
    }
    const st = el.scrollTop;
    $("#pin").innerHTML = PANELS[p.type](p);
    el.hidden = false;
    document.documentElement.style.overflow = "hidden";
    el.scrollTop = st;
  };
  const openPanel = p => {
    confirmKey = "";
    panels.push(p);
    try { history.pushState({ panel: panels.length }, ""); } catch (e) {}
    renderPanel();
    $("#panel").scrollTop = 0;
  };
  const popPanel = () => {
    confirmKey = "";
    panels.pop();
    renderPanel();
    render();
  };
  const closePanel = () => {
    if (history.state && history.state.panel) history.back();
    else popPanel();
  };
  window.addEventListener("popstate", () => {
    if (panels.length) popPanel();
    else route();
  });

  /* ---------- Rendering ---------- */
  const status = () => {
    const el = $("#status");
    if (!el) return;
    if (pending) el.textContent = "Saving…";
    else if (loading) el.textContent = "Updating…";
    else if (offline && conn) el.textContent = "Offline. Showing what was last loaded.";
    else el.textContent = view === "today" ? longDate(today()) : "";
  };
  const render = () => {
    document.body.dataset.view = view;
    $("#title").textContent = TITLES[view];
    $$(".tabs button").forEach(b => b.setAttribute("aria-current", b.dataset.v === view ? "page" : "false"));
    const a = document.activeElement;
    const keep = a && a.id && $("#view").contains(a) ? { id: a.id, s: a.selectionStart, e: a.selectionEnd, v: a.value } : null;
    $("#view").innerHTML = !conn && view !== "settings" ? vConnect() : VIEWS[view]();
    if (keep) {
      const n = document.getElementById(keep.id);
      if (n) {
        if (keep.id !== "q") n.value = keep.v;
        n.focus();
        try { n.setSelectionRange(keep.s, keep.e); } catch (e) {}
      }
    }
    if (view === "settings") { themeUI(); pushUI(); }
    if (view === "worship" && v3()) fetchBulletins();
    status();
  };
  const route = () => {
    const v = (location.hash || "").slice(1);
    const next = TITLES[v] ? v : "today";
    if (next !== view) { confirmKey = ""; window.scrollTo(0, 0); }
    view = next;
    render();
  };
  const go = v => {
    if (location.hash.slice(1) === v) route();
    else location.hash = v;
  };

  let toastTimer = 0;
  const toast = msg => {
    const el = $("#toast");
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 3600);
  };

  /* ---------- Actions ---------- */
  const val = id => { const n = document.getElementById(id); return n ? n.value.trim() : ""; };
  const twoTap = (key, fn) => {
    if (confirmKey === key) { confirmKey = ""; fn(); }
    else { confirmKey = key; panels.length ? renderPanel() : render(); }
  };
  const logTalk = async (hid, date) => {
    const h = hh(hid);
    if (!h) return;
    const logId = newId();
    const before = Object.assign({}, h);
    const upd = Object.assign({}, h);
    if (!upd.lastContacted || upd.lastContacted < date) upd.lastContacted = date;
    put("Households", upd);
    D.Log.push({ id: logId, householdId: hid, date, kind: "contact", note: "" });
    persist();
    render();
    renderPanel();
    try {
      const j = await busy(() => call("logContact", { householdId: hid, date, kind: "contact", logId }), `Logged: talked with ${fam(h)} today.`);
      put("Households", j.household);
      persist();
      render();
    } catch (e) {
      put("Households", before);
      drop("Log", logId);
      persist();
      render();
      renderPanel();
    }
  };

  const ACT = {
    go: b => go(b.dataset.v),
    close: () => closePanel(),
    hh: b => openPanel({ type: "hh", id: b.dataset.id }),
    talked: b => logTalk(b.dataset.id, today()),
    logvisit: b => openPanel({ type: "done", hid: b.dataset.id }),
    done: b => openPanel({ type: "done", id: b.dataset.id }),
    sched: b => openPanel({ type: "sched", id: b.dataset.id || "", hid: b.dataset.hid || "" }),
    installlater: () => { store.set("shep-install-later", "1"); render(); },
    install: async () => {
      if (!deferredInstall) return;
      deferredInstall.prompt();
      try { await deferredInstall.userChoice; } catch (e) {}
      deferredInstall = null;
      render();
    },

    savesched: b => {
      const v = b.dataset.id ? D.Visits.find(x => x.id === b.dataset.id) : null;
      const hid = b.dataset.hid || val("s-h");
      const date = val("s-d"), time = val("s-t");
      if (!hid) return toast("Choose a household.");
      if (!isYmd(date)) return toast("Choose a date.");
      if (!/^\d{2}:\d{2}$/.test(time)) return toast("Choose a time.");
      const row = Object.assign({}, v || { notes: "", eventId: "", reminded: "" }, {
        id: v ? v.id : newId(), householdId: hid, date, time, minutes: val("s-m") || "60", status: "planned"
      });
      save("Visits", row, { msg: `${v ? "Changed" : "Scheduled"}: ${fam(hh(hid))}, ${shortDate(date)} at ${clock(time)}. It’s on the Church calendar.` });
      closePanel();
    },
    cancelvisit: b => twoTap("v:" + b.dataset.id, () => {
      const v = D.Visits.find(x => x.id === b.dataset.id);
      remove("Visits", b.dataset.id, v ? `Canceled the visit with ${fam(hh(v.householdId))}.` : "Canceled.");
      closePanel();
    }),

    savedone: async b => {
      const v = b.dataset.id ? D.Visits.find(x => x.id === b.dataset.id) : null;
      const hid = b.dataset.hid;
      const h = hh(hid);
      const date = isYmd(val("d-d")) ? val("d-d") : today();
      const notes = val("d-n");
      const followups = $$(".fu", $("#pin")).map(r => ({ id: newId(), text: $(".fu-t", r).value.trim(), due: $(".fu-d", r).value })).filter(f => f.text);
      const visitId = v ? v.id : newId(), logId = newId();
      const before = { h: Object.assign({}, h), v: v ? Object.assign({}, v) : null };

      put("Visits", Object.assign({}, v || { time: "", minutes: "", eventId: "", reminded: "" }, { id: visitId, householdId: hid, date, status: "done", notes }));
      const upd = Object.assign({}, h);
      if (!upd.lastContacted || upd.lastContacted < date) upd.lastContacted = date;
      if (!upd.lastVisited || upd.lastVisited < date) upd.lastVisited = date;
      put("Households", upd);
      D.Log.push({ id: logId, householdId: hid, date, kind: "visit", note: "" });
      followups.forEach(f => D.Followups.push({ id: f.id, householdId: hid, visitId, text: f.text, due: f.due, done: "" }));
      persist();
      closePanel();
      try {
        const j = await busy(() => call("completeVisit", { visitId, householdId: hid, date, notes, followups, logId }), `Visit with ${fam(h)} saved.`);
        put("Visits", j.visit);
        put("Households", j.household);
        (j.followups || []).forEach(f => put("Followups", f));
        persist();
        render();
      } catch (e) {
        put("Households", before.h);
        if (before.v) put("Visits", before.v); else drop("Visits", visitId);
        drop("Log", logId);
        followups.forEach(f => drop("Followups", f.id));
        persist();
        render();
        renderPanel();
      }
    },

    fudone: b => {
      const f = D.Followups.find(x => x.id === b.dataset.id);
      if (f) save("Followups", Object.assign({}, f, { done: "yes" }), { panel: true, msg: "Follow-up done." });
    },
    addfu: b => {
      const text = val("fu-text");
      if (!text) return toast("Write the follow-up first.");
      save("Followups", { id: newId(), householdId: b.dataset.id, visitId: "", text, due: val("fu-due"), done: "" }, { panel: true });
    },
    addp: b => {
      const name = val("np-name");
      if (!name) return toast("Write a name first.");
      save("People", { id: newId(), householdId: b.dataset.id, name, role: val("np-role") || "Other", birthday: "" }, { panel: true });
    },
    delp: b => twoTap("p:" + b.dataset.id, () => { remove("People", b.dataset.id); renderPanel(); }),
    additem: b => {
      const text = val("ni-text");
      if (!text) return toast("Write the item first.");
      save("Items", { id: newId(), householdId: b.dataset.id, text, date: val("ni-date") }, { panel: true });
    },
    delitem: b => twoTap("i:" + b.dataset.id, () => { remove("Items", b.dataset.id); renderPanel(); }),
    delh: b => twoTap("h:" + b.dataset.id, () => {
      const h = hh(b.dataset.id);
      sel = sel.filter(id => id !== b.dataset.id);
      remove("Households", b.dataset.id, h ? `Removed the ${h.name} household.` : "Removed.");
      closePanel();
    }),
    addh: () => {
      const name = val("newh");
      if (!name) return toast("Write the household’s last name first.");
      const id = newId();
      save("Households", { id, name, address: "", phone: "", area: "", visitEveryDays: String(DEFAULT_VISIT_DAYS), lastContacted: "", lastVisited: "", anniversary: "", notes: "" });
      openPanel({ type: "hh", id });
    },

    clearsel: () => { sel = []; render(); },
    trip: () => openPanel({ type: "trip", date: "", time: "", len: 60, gap: 15 }),
    tripup: b => {
      const i = Number(b.dataset.i);
      const list = sel.filter(id => hh(id));
      if (i > 0) [list[i - 1], list[i]] = [list[i], list[i - 1]];
      sel = list;
      $("#t-plan").innerHTML = tripPlan(panels[panels.length - 1]);
    },
    savetrip: async () => {
      const p = panels[panels.length - 1];
      if (!isYmd(p.date)) return toast("Choose a date.");
      if (!/^\d{2}:\d{2}$/.test(p.time)) return toast("Choose a time for the first visit.");
      const list = sel.map(hh).filter(Boolean);
      let at = p.time;
      const rows = list.map(h => {
        const row = { id: newId(), householdId: h.id, date: p.date, time: at, minutes: String(p.len), status: "planned", notes: "", eventId: "", reminded: "" };
        at = addMin(at, Number(p.len) + Number(p.gap));
        return row;
      });
      rows.forEach(r => put("Visits", r));
      persist();
      sel = [];
      closePanel();
      try {
        const j = await busy(() => call("batch", { ops: rows.map(row => ({ table: "Visits", row })) }), `${rows.length} visit${rows.length === 1 ? "" : "s"} scheduled for ${shortDate(p.date)}. They’re on the Church calendar.`);
        (j.rows || []).forEach(r => put("Visits", r));
        persist();
        render();
      } catch (e) {
        rows.forEach(r => drop("Visits", r.id));
        persist();
        render();
      }
    },

    connect: () => {
      let c = null;
      try { c = JSON.parse(atob(val("code").replace(/\s+/g, ""))); } catch (e) {}
      if (!c || typeof c.u !== "string" || typeof c.k !== "string" || !/^https:\/\//.test(c.u)) return toast("That code didn’t work. Copy the whole code from the Connect tab and try again.");
      conn = { u: c.u, k: c.k };
      store.set("shep-conn", JSON.stringify(conn));
      render();
      load(true).then(() => {
        if (offline) {
          conn = null;
          store.del("shep-conn");
          render();
          toast("Couldn’t reach your Sheet with that code. Check that it’s deployed with access for Anyone, then try again.");
        } else {
          toast("Connected.");
          startPush();
        }
      });
    },
    disconnect: () => twoTap("disconnect", () => {
      conn = null;
      D = blank();
      loadedAt = 0;
      ["shep-conn", "shep-data", "shep-loaded"].forEach(store.del);
      render();
      toast("Disconnected. Nothing is stored on this phone now.");
    }),
    reload: () => load(),

    clearcare: b => {
      const h = hh(b.dataset.id);
      if (h) save("Households", Object.assign({}, h, { care: "", careSince: "" }), { panel: true, msg: "Care flag cleared." });
    },
    makeregular: b => {
      const h = hh(b.dataset.id);
      if (h) save("Households", Object.assign({}, h, { status: "" }), { panel: true, msg: `The ${h.name} household is now a regular household.` });
    },
    attend: () => openPanel({ type: "attend", date: lastSunday() }),
    attendon: b => openPanel({ type: "attend", date: b.dataset.date }),
    atthistory: () => openPanel({ type: "history" }),
    saveattend: async () => {
      const p = panels[panels.length - 1];
      const date = p.date;
      if (!isYmd(date)) return toast("Choose a date.");
      const ids = $$("#pin input.att:checked").map(i => i.value);
      const before = D.Attendance.slice();
      D.Attendance = D.Attendance.filter(a => a.date !== date).concat(ids.map(id => ({ id: newId(), date, householdId: id })));
      persist();
      closePanel();
      try {
        const j = await busy(() => call("setAttendance", { date, householdIds: ids }), `Attendance saved for ${shortDate(date)}: ${ids.length} household${ids.length === 1 ? "" : "s"}.`);
        D.Attendance = D.Attendance.filter(a => a.date !== date).concat(j.rows || []);
        persist();
        render();
      } catch (e) {
        D.Attendance = before;
        persist();
        render();
      }
    },
    addvisitor: () => openPanel({ type: "visitor" }),
    savevisitor: () => {
      const f = readVisitorForm();
      if (!f.name) return toast("Write the family’s last name.");
      const { ops, callDue } = visitorOps(f);
      closePanel();
      runOps(ops, `Added the ${f.name} family as visitors. Call them by ${shortDate(callDue)}.`);
    },
    fow: () => openPanel({ type: "fow" }),

    svc: b => openPanel({ type: "service", date: b.dataset.date }),
    importsvc: () => {
      const imp = importable();
      if (imp.length) runOps(imp.map(x => ["Services", x]), `Brought in ${imp.length} Lord’s Day${imp.length === 1 ? "" : "s"} from the church app.`);
    },
    svcready: () => {
      const p = panels[panels.length - 1];
      const x = svcOn(p.date) || newService(p.date);
      const ready = x.status !== "ready";
      save("Services", Object.assign({}, x, { status: ready ? "ready" : "draft" }), { panel: true, msg: ready ? `${longDate(p.date)} is ready.` : "Marked as a draft." });
    },
    svccopy: () => {
      const p = panels[panels.length - 1];
      const x = svcOn(p.date);
      if (!x) return toast("Nothing planned yet.");
      copyText(planText(x), "Copied. Paste it into a message to Claude.");
    },
    svcdel: b => twoTap("s:" + b.dataset.id, () => { remove("Services", b.dataset.id, "Plan deleted."); closePanel(); }),
    usewsc: b => {
      const p = panels[panels.length - 1];
      const x = svcOn(p.date) || newService(p.date);
      p.ctype = "WSC";
      save("Services", Object.assign({}, x, { creed: `WSC ${b.dataset.from}${b.dataset.to !== b.dataset.from ? "–" + b.dataset.to : ""}` }), { panel: true });
    },
    picksong: b => openPanel({ type: "songs", date: panels[panels.length - 1].date, i: Number(b.dataset.i), q: "", f: "All" }),
    songfilter: b => { const p = panels[panels.length - 1]; p.f = b.dataset.f; renderPanel(); },
    choosesong: b => setSong({ number: b.dataset.n, title: b.dataset.t }),
    manualsong: () => {
      const n = val("ms-n"), t = val("ms-t");
      if (!n || !t) return toast("Give both the number and the title.");
      setSong({ number: n, title: t });
    },
    removesong: () => {
      const p = panels[panels.length - 1];
      const x = svcOn(p.date);
      if (x) { const arr = songsOf(x); arr.splice(p.i, 1); save("Services", Object.assign({}, x, { songs: JSON.stringify(arr) })); }
      closePanel();
    },

    inbox: () => openPanel({ type: "inbox" }),
    card: b => openPanel({ type: "card", id: b.dataset.id }),
    applycard: () => {
      const p = panels[panels.length - 1];
      const c = D.Inbox.find(x => x.id === p.id);
      const h = c && hh(p.match !== undefined ? p.match : c.matchId);
      if (!h) return toast("Choose the household first.");
      const picked = new Set($$("#pin input.ca:checked").map(i => i.value));
      const ops = [];
      const upd = Object.assign({}, h);
      if (picked.has("phone")) upd.phone = c.phone;
      if (picked.has("address")) upd.address = c.address;
      if (picked.has("email")) upd.notes = [h.notes, "Email: " + c.email].filter(Boolean).join("\n");
      if (["phone", "address", "email"].some(k => picked.has(k))) ops.push(["Households", upd]);
      if (picked.has("prayer")) ops.push(["Items", { id: newId(), householdId: h.id, text: "Prayer request: " + c.prayer, date: "" }]);
      if (picked.has("visit")) ops.push(["Followups", { id: newId(), householdId: h.id, visitId: "", text: "They asked for a visit (connect card)", due: addDays(today(), 7), done: "" }]);
      ops.push(["Inbox", Object.assign({}, c, { matchId: h.id, status: "done" })]);
      closePanel();
      runOps(ops, `Added to the ${h.name} household.`);
    },
    cardvisitor: () => {
      const p = panels[panels.length - 1];
      const c = D.Inbox.find(x => x.id === p.id);
      const f = Object.assign(readVisitorForm(), { how: c.how, pray: c.prayer, email: c.email });
      if (!f.name) return toast("Write the family’s last name.");
      const { ops, id, callDue } = visitorOps(f);
      ops.push(["Inbox", Object.assign({}, c, { matchId: id, status: "done" })]);
      closePanel();
      runOps(ops, `Added the ${f.name} family as visitors. Call them by ${shortDate(callDue)}.`);
    },
    dismisscard: b => twoTap("c:" + b.dataset.id, () => {
      const c = D.Inbox.find(x => x.id === b.dataset.id);
      closePanel();
      if (c) runOps([["Inbox", Object.assign({}, c, { status: "dismissed" })]], "Card dismissed.");
    }),
    copyconn: () => { if (conn) copyText(conn.u, "Copied. Send it to Claude."); },
    setfow: async b => {
      const id = b.dataset.id, week = weekOf(), target = hh(id);
      if (!target) return;
      const before = D.Households.filter(h => h.id === id || h.prayedOn === week).map(h => Object.assign({}, h));
      D.Households.forEach(h => { if (h.id !== id && h.prayedOn === week) put("Households", Object.assign({}, h, { prayedOn: "" })); });
      put("Households", Object.assign({}, target, { prayedOn: week }));
      persist();
      closePanel();
      try {
        const j = await busy(() => call("setFamilyOfWeek", { householdId: id, week }), `Family of the week: ${fam(target)}.`);
        (j.households || []).forEach(r => put("Households", r));
        persist();
        render();
      } catch (e) {
        before.forEach(r => put("Households", r));
        persist();
        render();
      }
    },
    testpush: () => busy(() => call("testPush"), "Sent. It should arrive within a minute.").catch(() => {})
  };

  document.addEventListener("click", e => {
    const b = e.target.closest("[data-act]");
    if (b && ACT[b.dataset.act] && b.tagName !== "INPUT") ACT[b.dataset.act](b, e);
    const tab = e.target.closest(".tabs button");
    if (tab) go(tab.dataset.v);
  });
  $("#gear").addEventListener("click", () => go(view === "settings" ? "today" : "settings"));

  document.addEventListener("change", e => {
    const t = e.target;
    if (t.dataset.act === "pick") {
      if (t.checked && !sel.includes(t.value)) sel.push(t.value);
      if (!t.checked) sel = sel.filter(id => id !== t.value);
      const y = window.scrollY;
      render();
      window.scrollTo(0, y);
      return;
    }
    if (t.dataset.trip) {
      const p = panels[panels.length - 1];
      p[t.dataset.trip] = t.value;
      $("#t-plan").innerHTML = tripPlan(p);
      return;
    }
    const top = panels[panels.length - 1];
    if (top && top.type === "service") {
      const x = svcOn(top.date) || newService(top.date);
      if (t.dataset.sf) {
        const f = t.dataset.sf, v = t.tagName === "TEXTAREA" ? t.value : t.value.trim();
        if ((x[f] || "") !== v) save("Services", Object.assign({}, x, { [f]: v }));
      } else if (t.dataset.pr !== undefined) {
        const arr = prayersOf(x), i = Number(t.dataset.pr), v = t.value.trim();
        if (arr[i] !== v) { arr[i] = v; save("Services", Object.assign({}, x, { prayers: JSON.stringify(arr) })); }
      } else if (t.dataset.creed === "type") {
        top.ctype = t.value;
        if (t.value === "Other") { renderPanel(); return; }
        let c = "";
        if (t.value === "WSC") { const nx = nextWsc(top.date); c = nx ? `WSC ${nx.from}–${nx.to}` : "WSC 1–2"; }
        else if (t.value) c = t.value;
        save("Services", Object.assign({}, x, { creed: c }), { panel: true });
      } else if (t.dataset.creed === "text") {
        save("Services", Object.assign({}, x, { creed: t.value.trim() }));
      } else if (t.dataset.creed) {
        const from = ($("#pin [data-creed=from]") || {}).value || "", to = ($("#pin [data-creed=to]") || {}).value || from;
        if (/^\d+$/.test(from) && /^\d+$/.test(to)) save("Services", Object.assign({}, x, { creed: `WSC ${from}${to !== from ? "–" + to : ""}` }));
      }
      return;
    }
    if (top && top.type === "card" && t.dataset.cardmatch) {
      top.match = t.value;
      renderPanel();
      return;
    }
    if (top && top.type === "attend") {
      if (t.dataset.attdate) { top.date = t.value; renderPanel(); }
      else if (t.classList.contains("att")) $("#att-count").textContent = `${$$("#pin input.att:checked").length} checked.`;
      return;
    }
    if (!top || top.type !== "hh") return;
    const h = hh(top.id);
    if (!h) return;
    if (t.dataset.f) {
      const v = t.tagName === "TEXTAREA" ? t.value : t.value.trim();
      const f = t.dataset.f;
      if ((h[f] || "") === v) return;
      const upd = Object.assign({}, h, { [f]: v });
      if (f === "care") upd.careSince = v ? (h.care ? (h.careSince || today()) : today()) : "";
      save("Households", upd, { panel: f === "care", msg: f === "care" ? (v ? "Marked for care. You’ll be reminded every few days." : "Care flag cleared.") : "" });
      return;
    }
    const md = t.closest("[data-md]");
    if (md) {
      const [m, d] = $$("select", md).map(s => s.value);
      if (!!m !== !!d) return; // wait for both
      const v = m ? `${m}-${d}` : "";
      const key = md.dataset.md;
      if (key.startsWith("p:")) {
        const pp = D.People.find(x => x.id === key.slice(2));
        if (pp && pp.birthday !== v) save("People", Object.assign({}, pp, { birthday: v }));
      } else if ((h[key] || "") !== v) {
        save("Households", Object.assign({}, h, { [key]: v }));
      }
    }
  });
  document.addEventListener("input", e => {
    if (e.target.id === "song-q") {
      const p = panels[panels.length - 1];
      p.q = e.target.value;
      const l = $("#songlist");
      if (l) l.innerHTML = songRows(p);
    }
    if (e.target.id === "q") {
      search = e.target.value;
      const l = $("#plist");
      if (l) l.innerHTML = peopleList();
    }
  });
  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && panels.length) closePanel();
    if (e.key === "Enter" && e.target.id === "newh") ACT.addh();
  });

  /* ---------- Appearance ---------- */
  const themeUI = () => {
    const t = store.get("shep-theme") || "auto";
    $$(".seg button[data-t]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.t === t)));
  };
  document.addEventListener("click", e => {
    const b = e.target.closest(".seg button[data-t]");
    if (!b) return;
    const t = b.dataset.t;
    if (t === "light" || t === "dark") document.documentElement.setAttribute("data-theme", t);
    else document.documentElement.removeAttribute("data-theme");
    store.set("shep-theme", t);
    themeUI();
  });

  /* ---------- Install ---------- */
  window.addEventListener("beforeinstallprompt", e => {
    e.preventDefault();
    deferredInstall = e;
    if (view === "today") render();
  });
  window.addEventListener("appinstalled", () => { deferredInstall = null; render(); });

  /* ---------- Notifications (OneSignal) ---------- */
  let OS = null, pushStarted = false;
  const pushPossible = () => "Notification" in window && "serviceWorker" in navigator && "PushManager" in window && (!isIOS || standalone);
  const linkAlias = async () => {
    if (!OS || !D.pushAlias || !OS.User.PushSubscription.optedIn) return;
    try { if (OS.User.externalId !== D.pushAlias) await OS.login(D.pushAlias); } catch (e) {}
  };
  const pushUI = () => {
    const txt = $("#push-text"), btn = $("#push-btn"), test = $("#push-test");
    if (!txt) return;
    btn.hidden = true;
    test.hidden = true;
    if (!conn) { txt.textContent = "Connect your list first."; return; }
    if (!pushPossible()) {
      txt.textContent = isIOS && !standalone
        ? "Add Shepherding to your Home Screen (in Safari, tap Share, then Add to Home Screen), then open it from there to turn on notifications."
        : "This browser can’t show notifications.";
      return;
    }
    if (!OS) { txt.textContent = "Loading…"; return; }
    if (Notification.permission === "denied") { txt.textContent = "Blocked in this phone’s settings. Allow notifications for Shepherding there."; return; }
    const on = !!OS.User.PushSubscription.optedIn;
    txt.textContent = on
      ? "On. Your morning list at 7:15 AM, the week’s report on Mondays, and a reminder about an hour before each visit."
      : "Off.";
    btn.hidden = false;
    btn.className = on ? "btn ghost" : "btn";
    btn.textContent = on ? "Turn off" : "Turn on";
    test.hidden = !on;
  };
  const startPush = () => {
    if (pushStarted || !conn || !pushPossible()) return;
    pushStarted = true;
    window.OneSignalDeferred = window.OneSignalDeferred || [];
    window.OneSignalDeferred.push(async OneSignal => {
      try {
        await OneSignal.init({
          appId: ONESIGNAL_APP_ID,
          serviceWorkerPath: PUSH_PATH.slice(1) + "OneSignalSDKWorker.js",
          serviceWorkerParam: { scope: PUSH_PATH }
        });
        OS = OneSignal;
        OneSignal.User.PushSubscription.addEventListener("change", () => { linkAlias(); pushUI(); });
        await linkAlias();
      } catch (e) {}
      pushUI();
    });
    const s = document.createElement("script");
    s.src = "https://cdn.onesignal.com/sdks/web/v16/OneSignalSDK.page.js";
    s.defer = true;
    document.head.appendChild(s);
  };
  document.addEventListener("click", async e => {
    if (!e.target.closest("#push-btn") || !OS) return;
    try {
      if (OS.User.PushSubscription.optedIn) await OS.User.PushSubscription.optOut();
      else {
        if (Notification.permission !== "granted") await OS.Notifications.requestPermission();
        if (Notification.permission === "granted") {
          await OS.User.PushSubscription.optIn();
          await linkAlias();
          toast("Notifications are on. Tap Send a test to check.");
        }
      }
    } catch (err) {}
    pushUI();
  });

  /* ---------- Start ---------- */
  route();
  if (conn) {
    load(true);
    startPush();
  }
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && conn && Date.now() - loadedAt > 5 * 60 * 1000) load(true);
    if (document.visibilityState === "visible") status();
  });
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => { navigator.serviceWorker.register("sw.js").catch(() => {}); });
  }
})();
