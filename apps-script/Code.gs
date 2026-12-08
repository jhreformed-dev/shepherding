/**
 * Heritage Shepherding: the private back end for the Shepherding app.
 * It lives inside the "Shepherding" Google Sheet (Extensions > Apps Script).
 * This file holds no names or addresses. Those live only in the Sheet.
 *
 * One-time setup, at a computer:
 *   1. Paste this file into the Sheet's Apps Script editor and save.
 *   2. Back in the Sheet, reload the page. Use the new menu: Shepherding > Set up. Approve the permissions.
 *   3. In the editor: Deploy > New deployment > Web app. Execute as: Me. Who has access: Anyone. Deploy. Copy the Web app URL.
 *   4. Shepherding > Connect the app. Paste the Web app URL.
 *   5. Shepherding > Set OneSignal key. Paste a OneSignal REST API key.
 *
 * To update this code later: paste the new version, then Deploy > Manage deployments >
 * pencil icon > Version: New version > Deploy. That keeps the same URL.
 */

const TZ = 'America/Chicago';
const CHURCH_CALENDAR = 'f3440969b6572bdf24c6e7cfff414505e5a672ed0624cb8887af4393021eaa65@group.calendar.google.com';
const APP_URL = 'https://jhreformed-dev.github.io/shepherding/';
const ONESIGNAL_APP_ID = '48e13bf3-0797-4a4b-8de8-85ce0fc05e47';
const CONTACT_DAYS = 14;
const DEFAULT_VISIT_DAYS = 60;
const CARE_DAYS = 3;
const API_VERSION = 3;
const TREASURY_SHEET_ID = '1di86tyTJ7WemVc_SWw9xb50u5JS6Xc7FX3GaK8TI53E'; // Treasury of Psalms and Hymns song list
const MORNING_LIST_AT = '07:15'; // Central time
const ID_RE = /^[A-Za-z0-9_-]{4,40}$/;

const TABLES = {
  Households: ['id', 'name', 'address', 'phone', 'area', 'visitEveryDays', 'lastContacted', 'lastVisited', 'anniversary', 'notes', 'care', 'careSince', 'status', 'firstVisit', 'prayedOn'],
  People: ['id', 'householdId', 'name', 'role', 'birthday'],
  Items: ['id', 'householdId', 'text', 'date'],
  Visits: ['id', 'householdId', 'date', 'time', 'minutes', 'status', 'notes', 'eventId', 'reminded'],
  Followups: ['id', 'householdId', 'visitId', 'text', 'due', 'done'],
  Log: ['id', 'householdId', 'date', 'kind', 'note'],
  Attendance: ['id', 'date', 'householdId'],
  Services: ['id', 'date', 'status', 'callToWorship', 'songs', 'law', 'pardon', 'creed', 'ot', 'nt', 'sermonTitle', 'preacher', 'series', 'prayers', 'notes'],
  Inbox: ['id', 'received', 'first', 'last', 'people', 'phone', 'email', 'address', 'firstTime', 'how', 'prayer', 'wantsVisit', 'matchId', 'status']
};

/* ---------------- Menu and setup ---------------- */

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Shepherding')
    .addItem('Set up', 'setup')
    .addItem('Connect the app', 'connectApp')
    .addItem('Set OneSignal key', 'setOneSignalKey')
    .addItem('Send test notification', 'sendTestNotification')
    .addItem('Refresh song list', 'refreshSongs')
    .addToUi();
}

function setup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  Object.keys(TABLES).forEach(name => {
    const sh = sheet_(name);
    const cols = TABLES[name];
    sh.getRange(1, 1, sh.getMaxRows(), cols.length).setNumberFormat('@');
    sh.getRange(1, 1, 1, cols.length).setValues([cols]).setFontWeight('bold');
    sh.setFrozenRows(1);
  });
  const blank = ss.getSheetByName('Sheet1');
  if (blank && blank.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(blank);

  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('API_KEY')) props.setProperty('API_KEY', randomToken_(40));
  if (!props.getProperty('PUSH_ALIAS')) props.setProperty('PUSH_ALIAS', 'pastor-' + randomToken_(24));

  ScriptApp.getProjectTriggers().forEach(t => {
    if (['dailyDigest', 'visitReminders', 'tick'].indexOf(t.getHandlerFunction()) >= 0) ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('tick').timeBased().everyMinutes(5).create();
  // Setting up after this morning's list time: start the morning list tomorrow, not now.
  const now = new Date();
  if (Utilities.formatDate(now, TZ, 'HH:mm') >= MORNING_LIST_AT) props.setProperty('DIGEST_SENT', Utilities.formatDate(now, TZ, 'yyyy-MM-dd'));

  if (props.getProperty('WEB_APP_URL')) ui_('Set up again. Your list, connection code and OneSignal key are unchanged. If you changed the code, deploy it: Deploy > Manage deployments > pencil icon > Version: New version > Deploy.');
  else ui_('Set up. Next, in the script editor: Deploy > New deployment > Web app. Execute as: Me. Who has access: Anyone. Then come back and choose Shepherding > Connect the app.');
}

function connectApp() {
  const props = PropertiesService.getScriptProperties();
  const key = props.getProperty('API_KEY');
  if (!key) return ui_('Run Shepherding > Set up first.');
  const ui = SpreadsheetApp.getUi();
  const r = ui.prompt('Connect the app', 'Paste the Web app URL from the Deploy screen. It ends in /exec.', ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  const url = r.getResponseText().trim();
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(url)) return ui_('That is not a Web app URL. It should start with https://script.google.com/macros/s/ and end with /exec.');
  props.setProperty('WEB_APP_URL', url);
  const code = Utilities.base64Encode(JSON.stringify({ u: url, k: key }));

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName('Connect') || ss.insertSheet('Connect');
  sh.clear();
  sh.getRange(1, 1, 3, 1).setValues([
    ['Connection code for the Shepherding app. On your phone, copy the code below and paste it into the app under Settings. Keep it private: it opens your list.'],
    [code],
    ['App: ' + APP_URL]
  ]).setWrap(true);
  sh.setColumnWidth(1, 520);

  const html = HtmlService.createHtmlOutput(
    '<p style="font:15px sans-serif">Copy this code into the Shepherding app under Settings. It is also on the <b>Connect</b> tab of this Sheet, so you can copy it from the Google Sheets app on your phone. Keep it private: it opens your list.</p>' +
    '<textarea style="width:100%;height:140px;font:13px monospace" readonly onclick="this.select()">' + code + '</textarea>'
  ).setWidth(460).setHeight(270);
  ui.showModalDialog(html, 'Connection code');
}

function setOneSignalKey() {
  const ui = SpreadsheetApp.getUi();
  const r = ui.prompt('OneSignal REST API key', 'Paste a REST API key from OneSignal (Settings > Keys & IDs).', ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  const key = r.getResponseText().replace(/\s+/g, '');
  if (!key) return;
  PropertiesService.getScriptProperties().setProperty('ONESIGNAL_KEY', key);
  ui.alert('Saved. Once notifications are on in the app, use Shepherding > Send test notification.');
}

function sendTestNotification() {
  const r = sendPush_('Shepherding', 'Notifications are working. Your morning list will come here.', '#today');
  ui_(r.ok ? 'Sent. It should reach your phone within a minute.' : 'Not sent. ' + r.error);
}

/* ---------------- Web API ---------------- */

function doGet() {
  return ContentService.createTextOutput('Heritage Shepherding is running.');
}

function doPost(e) {
  let req;
  try { req = JSON.parse((e && e.postData && e.postData.contents) || '{}'); }
  catch (err) { return json_({ ok: false, error: 'Bad request.' }); }

  // The public connect card. It needs no key, and all it can do is add one card to the Inbox.
  if (req && req.action === 'connectCard') {
    const plock = LockService.getScriptLock();
    plock.waitLock(25000);
    try { return json_(connectCard_(req)); }
    catch (err) { return json_({ ok: false, error: 'Something went wrong. Please try again.' }); }
    finally { plock.releaseLock(); }
  }
  const key = PropertiesService.getScriptProperties().getProperty('API_KEY');
  if (!key || typeof req.key !== 'string' || !safeEqual_(req.key, key)) return json_({ ok: false, error: 'This connection code is not valid.' });

  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    switch (req.action) {
      case 'load': return json_({ ok: true, data: loadAll_() });
      case 'upsert': return json_({ ok: true, row: upsert_(req.table, req.row) });
      case 'batch': return json_({ ok: true, rows: (Array.isArray(req.ops) ? req.ops : []).slice(0, 40).map(op => upsert_(op.table, op.row)) });
      case 'remove': remove_(req.table, req.id); return json_({ ok: true });
      case 'setAttendance': return json_({ ok: true, rows: setAttendance_(req) });
      case 'setFamilyOfWeek': return json_({ ok: true, households: setFamilyOfWeek_(req) });
      case 'logContact': return json_({ ok: true, household: logContact_(req) });
      case 'completeVisit': return json_(Object.assign({ ok: true }, completeVisit_(req)));
      case 'testPush': return json_(sendPush_('Shepherding', 'Notifications are working. Your morning list will come here.', '#today'));
      default: return json_({ ok: false, error: 'Unknown action.' });
    }
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  } finally {
    lock.releaseLock();
  }
}

function loadAll_() {
  const now = new Date();
  familyOfWeek_(weekKey_(now));
  const out = {};
  Object.keys(TABLES).forEach(t => { out[t] = readTable_(t); });
  out.Log = out.Log.slice(-500);
  const cutoff = addDays_(Utilities.formatDate(now, TZ, 'yyyy-MM-dd'), -190);
  out.Attendance = out.Attendance.filter(a => a.date >= cutoff);
  out.weekOf = weekKey_(now);
  out.Inbox = out.Inbox.filter(c => c.status === 'new').concat(out.Inbox.filter(c => c.status !== 'new').slice(-50));
  out.Songs = treasurySongs_();
  out.v = API_VERSION;
  out.pushAlias = PropertiesService.getScriptProperties().getProperty('PUSH_ALIAS') || '';
  return out;
}

function upsert_(table, row) {
  if (!TABLES[table] || !row || typeof row !== 'object') throw new Error('Bad table.');
  const clean = {};
  TABLES[table].forEach(c => { clean[c] = row[c] == null ? '' : String(row[c]).slice(0, 4000); });
  clean.id = ID_RE.test(clean.id) ? clean.id : newId_();
  if (table === 'Households' && !clean.area) clean.area = areaOf_(clean.address);
  if (table === 'Visits') {
    const prev = findRow_('Visits', clean.id);
    if (prev) {
      clean.eventId = prev.obj.eventId;
      clean.reminded = (prev.obj.date === clean.date && prev.obj.time === clean.time) ? prev.obj.reminded : '';
    } else {
      clean.eventId = '';
      clean.reminded = '';
    }
    clean.eventId = syncVisitEvent_(clean);
  }
  writeRow_(table, clean);
  return clean;
}

function remove_(table, id) {
  if (!TABLES[table]) throw new Error('Bad table.');
  const found = findRow_(table, id);
  if (!found) return;
  if (table === 'Visits' && found.obj.status === 'planned' && found.obj.eventId) deleteEvent_(found.obj.eventId);
  if (table === 'Households') {
    ['People', 'Items', 'Followups', 'Log', 'Attendance'].forEach(t => readTable_(t).filter(r => r.householdId === id).forEach(r => removeRowById_(t, r.id)));
    readTable_('Visits').filter(r => r.householdId === id).forEach(r => {
      if (r.eventId && r.status === 'planned') deleteEvent_(r.eventId);
      removeRowById_('Visits', r.id);
    });
  }
  removeRowById_(table, id);
}

function logContact_(req) {
  const h = findRow_('Households', req.householdId);
  if (!h) throw new Error('That household is not in the list.');
  const date = validYmd_(req.date) ? req.date : today_();
  const kind = req.kind === 'visit' ? 'visit' : 'contact';
  appendRow_('Log', { id: ID_RE.test(req.logId || '') ? req.logId : newId_(), householdId: h.obj.id, date, kind, note: String(req.note || '').slice(0, 2000) });
  const upd = Object.assign({}, h.obj);
  if (!upd.lastContacted || upd.lastContacted < date) upd.lastContacted = date;
  if (kind === 'visit' && (!upd.lastVisited || upd.lastVisited < date)) upd.lastVisited = date;
  writeRow_('Households', upd);
  return upd;
}

/** Marks a scheduled visit done, or records an unscheduled one. Adds any follow-ups. */
function completeVisit_(req) {
  let visit;
  const found = req.visitId ? findRow_('Visits', req.visitId) : null;
  if (found) {
    visit = Object.assign({}, found.obj);
    if (validYmd_(req.date) && req.date !== visit.date) {
      // Done on a different day than planned: clear the calendar slot it no longer fills.
      if (visit.status === 'planned' && visit.eventId) { deleteEvent_(visit.eventId); visit.eventId = ''; }
      visit.date = req.date;
    }
  } else {
    if (!findRow_('Households', req.householdId)) throw new Error('That household is not in the list.');
    visit = { id: ID_RE.test(req.visitId || '') ? req.visitId : newId_(), householdId: req.householdId, date: validYmd_(req.date) ? req.date : today_(), time: '', minutes: '', eventId: '', reminded: '' };
  }
  visit.status = 'done';
  visit.notes = String(req.notes || '').slice(0, 4000);
  writeRow_('Visits', visit);
  const household = logContact_({ householdId: visit.householdId, date: visit.date, kind: 'visit', note: '', logId: req.logId });
  const followups = [];
  (Array.isArray(req.followups) ? req.followups : []).slice(0, 10).forEach(f => {
    const text = String(f && f.text || '').trim();
    if (!text) return;
    const row = { id: ID_RE.test(f.id || '') ? f.id : newId_(), householdId: visit.householdId, visitId: visit.id, text: text.slice(0, 1000), due: validYmd_(f.due) ? f.due : '', done: '' };
    appendRow_('Followups', row);
    followups.push(row);
  });
  return { visit, household, followups };
}

/** A connect card from the public form: checked, matched to a household if it can be, and filed in the Inbox. */
function connectCard_(req) {
  if (req.website) return { ok: true }; // a field people never see; only robots fill it
  const cache = CacheService.getScriptCache();
  const count = Number(cache.get('cards-this-hour') || 0);
  if (count >= 20) return { ok: false, error: 'Too many cards right now. Please try again later.' };
  const cut = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
  const card = {
    id: newId_(),
    received: Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd HH:mm"),
    first: cut(req.first, 60), last: cut(req.last, 60), people: cut(req.people, 300),
    phone: cut(req.phone, 30), email: cut(req.email, 100), address: cut(req.address, 200),
    firstTime: req.firstTime ? 'yes' : '', how: cut(req.how, 200),
    prayer: String(req.prayer == null ? '' : req.prayer).trim().slice(0, 1500),
    wantsVisit: req.wantsVisit ? 'yes' : '', matchId: '', status: 'new'
  };
  if (!card.first && !card.last) return { ok: false, error: 'Please give your name.' };
  if (!card.phone && !card.email && !card.address) return { ok: false, error: 'Please give a phone number, email, or address so we can reach you.' };
  card.matchId = matchHousehold_(card);
  appendRow_('Inbox', card);
  cache.put('cards-this-hour', String(count + 1), 3600);
  sendPush_('New connect card', [card.first, card.last].filter(String).join(' ') + (card.firstTime ? ' (first visit)' : '') + (card.wantsVisit ? '. Asked for a visit.' : '.'), '#today');
  return { ok: true };
}

function matchHousehold_(card) {
  const H = readTable_('Households');
  const digits = s => String(s || '').replace(/\D/g, '').slice(-10);
  const ph = digits(card.phone);
  if (ph.length === 10) {
    const byPhone = H.filter(h => digits(h.phone) === ph);
    if (byPhone.length === 1) return byPhone[0].id;
  }
  const last = card.last.toLowerCase();
  const byName = last ? H.filter(h => h.name.toLowerCase() === last) : [];
  return byName.length === 1 ? byName[0].id : '';
}

/** The song list from the Treasury of Psalms and Hymns sheet, kept for six hours. */
function treasurySongs_() {
  const cache = CacheService.getScriptCache();
  const hit = cache.get('treasury-songs');
  if (hit) { try { return JSON.parse(hit); } catch (e) {} }
  let out = [];
  try {
    const vals = SpreadsheetApp.openById(TREASURY_SHEET_ID).getSheets()[0].getDataRange().getDisplayValues();
    const head = vals[0].map(h => String(h).trim().toLowerCase());
    const ti = head.indexOf('title'), ni = head.indexOf('number'), ki = head.indexOf('psalm/hymn'), si = head.indexOf('part of service');
    if (ti >= 0 && ni >= 0) {
      out = vals.slice(1).filter(r => String(r[ni]).trim() && String(r[ti]).trim()).map(r => ({
        number: String(r[ni]).trim(), title: String(r[ti]).trim(),
        kind: ki >= 0 ? String(r[ki]).trim() : '', slot: si >= 0 ? String(r[si]).trim() : ''
      }));
    }
  } catch (e) {}
  try { cache.put('treasury-songs', JSON.stringify(out), 21600); } catch (e) {}
  return out;
}

function refreshSongs() {
  CacheService.getScriptCache().remove('treasury-songs');
  ui_('Song list refreshed: ' + treasurySongs_().length + ' songs from the Treasury sheet.');
}

/** Replaces the attendance for one Sunday with the households checked. */
function setAttendance_(req) {
  if (!validYmd_(req.date)) throw new Error('Choose a date.');
  const ids = {};
  readTable_('Households').forEach(h => { ids[h.id] = true; });
  const present = (Array.isArray(req.householdIds) ? req.householdIds : []).filter((id, i, a) => ids[id] && a.indexOf(id) === i);
  const keep = readTable_('Attendance').filter(a => a.date !== req.date);
  const rows = present.map(id => ({ id: newId_(), date: req.date, householdId: id }));
  replaceTable_('Attendance', keep.concat(rows));
  return rows;
}

/** The household prayed for on the coming Lord's Day. Assigns the next in rotation if none yet. */
function familyOfWeek_(week) {
  const H = readTable_('Households').filter(h => h.status !== 'visitor');
  if (!H.length) return null;
  const cur = H.filter(h => h.prayedOn === week).sort((a, b) => a.name.localeCompare(b.name))[0];
  if (cur) return cur;
  const next = H.slice().sort((a, b) => (a.prayedOn || '').localeCompare(b.prayedOn || '') || a.name.localeCompare(b.name))[0];
  const upd = Object.assign({}, next, { prayedOn: week });
  writeRow_('Households', upd);
  return upd;
}

/** Puts a different household in this week's place. The one replaced comes up next week. */
function setFamilyOfWeek_(req) {
  const week = validYmd_(req.week) ? req.week : weekKey_(new Date());
  const H = readTable_('Households');
  const target = H.filter(h => h.id === req.householdId)[0];
  if (!target) throw new Error('That household is not in the list.');
  const changed = [];
  H.forEach(h => {
    if (h.id !== target.id && h.prayedOn === week) { const u = Object.assign({}, h, { prayedOn: '' }); writeRow_('Households', u); changed.push(u); }
  });
  const t = Object.assign({}, target, { prayedOn: week });
  writeRow_('Households', t);
  changed.push(t);
  return changed;
}

/* ---------------- Calendar (Church calendar only) ---------------- */

function syncVisitEvent_(visit) {
  const cal = CalendarApp.getCalendarById(CHURCH_CALENDAR);
  if (!cal) return visit.eventId || '';
  let ev = null;
  if (visit.eventId) { try { ev = cal.getEventById(visit.eventId); } catch (e) { ev = null; } }
  if (visit.status !== 'planned') return visit.eventId || '';
  if (!validYmd_(visit.date) || !/^\d{2}:\d{2}$/.test(visit.time || '')) {
    if (ev) ev.deleteEvent();
    return '';
  }
  const h = findRow_('Households', visit.householdId);
  const fam = h ? famName_(h.obj, readTable_('People')) : 'a household';
  const start = Utilities.parseDate(visit.date + ' ' + visit.time, TZ, 'yyyy-MM-dd HH:mm');
  const end = new Date(start.getTime() + (Number(visit.minutes) || 60) * 60000);
  const title = 'Pastoral visit: ' + fam;
  const where = h ? h.obj.address : '';
  if (ev) {
    ev.setTime(start, end);
    ev.setTitle(title);
    ev.setLocation(where);
  } else {
    ev = cal.createEvent(title, start, end, { location: where });
    ev.setVisibility(CalendarApp.Visibility.PRIVATE);
    ev.removeAllReminders();
  }
  return ev.getId();
}

function deleteEvent_(id) {
  try {
    const cal = CalendarApp.getCalendarById(CHURCH_CALENDAR);
    const ev = cal && cal.getEventById(id);
    if (ev) ev.deleteEvent();
  } catch (e) {}
}

/* ---------------- Notifications ---------------- */

/** Runs every 5 minutes: visit reminders, and the morning list once a day at 7:15 AM. */
function tick() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return;
  try { tickInner_(); } finally { lock.releaseLock(); }
}

function tickInner_() {
  visitReminders();
  const now = new Date();
  const today = Utilities.formatDate(now, TZ, 'yyyy-MM-dd');
  const hm = Utilities.formatDate(now, TZ, 'HH:mm');
  const props = PropertiesService.getScriptProperties();
  if (hm >= MORNING_LIST_AT && hm < '12:00' && props.getProperty('DIGEST_SENT') !== today) {
    props.setProperty('DIGEST_SENT', today);
    dailyDigest();
  }
}

/** The morning list. On Mondays it is the weekly report. */
function dailyDigest() {
  const d = buildDigest_(new Date());
  if (!d.items.length) return;
  const shown = d.items.slice(0, 10);
  if (d.items.length > 10) shown.push('And ' + (d.items.length - 10) + ' more in the app.');
  sendPush_(d.monday ? 'This week' : 'Today', shown.join('\n'), '#today');
}

/** Sends one reminder about an hour before each scheduled visit. */
function visitReminders() {
  const now = new Date();
  const H = readTable_('Households'), P = readTable_('People');
  readTable_('Visits').forEach(v => {
    if (v.status !== 'planned' || v.reminded === 'yes' || !validYmd_(v.date) || !/^\d{2}:\d{2}$/.test(v.time || '')) return;
    const start = Utilities.parseDate(v.date + ' ' + v.time, TZ, 'yyyy-MM-dd HH:mm');
    const mins = (start.getTime() - now.getTime()) / 60000;
    if (mins > 45 && mins <= 65) {
      const h = H.filter(x => x.id === v.householdId)[0];
      const fam = h ? famName_(h, P) : 'a household';
      const r = sendPush_('Visit at ' + clock_(v.time), cap_(fam) + (h && h.address ? '\n' + h.address : ''), '#visits');
      if (r.ok) writeRow_('Visits', Object.assign({}, v, { reminded: 'yes' }));
    }
  });
}

function buildDigest_(nowDate) {
  const H = readTable_('Households'), P = readTable_('People'), I = readTable_('Items'), V = readTable_('Visits'), F = readTable_('Followups');
  const today = Utilities.formatDate(nowDate, TZ, 'yyyy-MM-dd');
  const monday = Utilities.formatDate(nowDate, TZ, 'u') === '1';
  const t = dayNum_(today);
  const byId = {};
  H.forEach(h => { byId[h.id] = h; });
  const fam = h => famName_(h, P);
  const out = [];

  // Today
  V.filter(v => v.status === 'planned' && v.date === today && byId[v.householdId])
    .sort((a, b) => (a.time || '').localeCompare(b.time || ''))
    .forEach(v => out.push('Visit ' + fam(byId[v.householdId]) + (v.time ? ' at ' + clock_(v.time) : '') + '.'));
  F.filter(f => f.done !== 'yes' && validYmd_(f.due) && f.due <= today && byId[f.householdId])
    .sort((a, b) => a.due.localeCompare(b.due))
    .forEach(f => out.push('Follow up with ' + fam(byId[f.householdId]) + ': ' + f.text + (f.due < today ? ' (due ' + shortDate_(f.due) + ')' : '')));

  // In care: every few days until the flag is cleared. The reason stays in the app, not the notification.
  H.filter(h => h.care).forEach(h => {
    const last = [h.lastContacted, h.careSince].filter(validYmd_).sort().pop();
    if (last && t - dayNum_(last) < CARE_DAYS) return;
    out.push('Check on ' + fam(h) + (validYmd_(h.lastContacted) ? '. Last talked ' + span_(t - dayNum_(h.lastContacted)).toLowerCase() + ' ago.' : '.'));
  });

  // Dates coming up
  const soon = [];
  const reach = monday ? 7 : 2;
  const reachItems = monday ? 14 : 2;
  P.forEach(p => {
    const h = byId[p.householdId];
    if (!h || !validMd_(p.birthday)) return;
    const n = untilMd_(p.birthday, t);
    const who = /\s/.test(p.name) ? p.name + ' (' + h.name + ')' : p.name + ' ' + h.name;
    if (n < reach) soon.push([n, possessive_(who) + ' birthday is ' + when_(n, today) + '.']);
  });
  H.forEach(h => {
    if (!validMd_(h.anniversary)) return;
    const n = untilMd_(h.anniversary, t);
    if (n < reach) soon.push([n, cap_(possessive_(fam(h))) + ' anniversary is ' + when_(n, today) + '.']);
  });
  I.forEach(it => {
    const h = byId[it.householdId];
    if (!h || !validYmd_(it.date)) return;
    const n = dayNum_(it.date) - t;
    if (n >= 0 && n < reachItems) soon.push([n, h.name + ': ' + it.text + ' (' + when_(n, today) + ').']);
  });
  soon.sort((a, b) => a[0] - b[0]).forEach(x => out.push(x[1]));

  const planned = {};
  V.forEach(v => { if (v.status === 'planned' && v.date >= today) planned[v.householdId] = true; });
  const every = h => Number(h.visitEveryDays) || DEFAULT_VISIT_DAYS;
  const regular = h => h.status !== 'visitor';

  if (!monday) {
    // One nudge on the day someone crosses a line. The Monday report carries the full lists.
    H.forEach(h => {
      if (validYmd_(h.lastContacted) && t - dayNum_(h.lastContacted) === CONTACT_DAYS) out.push('Two weeks since you talked with ' + fam(h) + '.');
      if (regular(h) && validYmd_(h.lastVisited) && !planned[h.id] && t - dayNum_(h.lastVisited) === every(h)) out.push(cap_(fam(h)) + ' ' + verb_(fam(h)) + ' due a visit.');
    });
    return { monday, items: out };
  }

  // Monday: the week ahead and the lists
  const fow = familyOfWeek_(weekKey_(nowDate));
  if (fow) out.unshift('Family of the week: ' + fam(fow) + '.');
  V.filter(v => v.status === 'planned' && byId[v.householdId] && validYmd_(v.date) && dayNum_(v.date) - t > 0 && dayNum_(v.date) - t < 7)
    .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time))
    .forEach(v => out.push('Visit ' + fam(byId[v.householdId]) + ' ' + when_(dayNum_(v.date) - t, today) + (v.time ? ' at ' + clock_(v.time) : '') + '.'));
  F.filter(f => f.done !== 'yes' && validYmd_(f.due) && dayNum_(f.due) - t > 0 && dayNum_(f.due) - t < 7 && byId[f.householdId])
    .sort((a, b) => a.due.localeCompare(b.due))
    .forEach(f => out.push('Follow up with ' + fam(byId[f.householdId]) + ' by ' + when_(dayNum_(f.due) - t, today) + ': ' + f.text));
  const sunday = weekKey_(nowDate);
  const plan = readTable_('Services').filter(s => s.date === sunday)[0];
  if (!plan) out.push('Sunday’s service isn’t planned yet.');
  else if (plan.status !== 'ready') out.push('Sunday’s service plan is still a draft.');
  const waiting = readTable_('Inbox').filter(c => c.status === 'new').length;
  if (waiting) out.push(waiting + ' connect card' + (waiting === 1 ? '' : 's') + ' waiting for you.');
  const A = readTable_('Attendance');
  const yesterday = addDays_(today, -1);
  if (!A.some(a => a.date === yesterday)) out.push('Take attendance for yesterday.');
  const dates = A.map(a => a.date).filter((d, i, arr) => arr.indexOf(d) === i).sort().reverse();
  if (dates.length >= 2) {
    H.filter(regular).forEach(h => {
      let n = 0;
      for (let i = 0; i < dates.length; i++) { if (A.some(a => a.date === dates[i] && a.householdId === h.id)) break; n++; }
      if (n >= 2) out.push(cap_(fam(h)) + ' missed the last ' + n + ' Sundays.');
    });
  }
  H.filter(h => validYmd_(h.lastContacted) && t - dayNum_(h.lastContacted) >= CONTACT_DAYS)
    .sort((a, b) => a.lastContacted.localeCompare(b.lastContacted))
    .forEach(h => out.push(span_(t - dayNum_(h.lastContacted)) + ' since you talked with ' + fam(h) + '.'));
  H.filter(h => regular(h) && validYmd_(h.lastVisited) && !planned[h.id] && t - dayNum_(h.lastVisited) >= every(h) - 6)
    .sort((a, b) => a.lastVisited.localeCompare(b.lastVisited))
    .forEach(h => out.push(cap_(fam(h)) + ' ' + verb_(fam(h)) + ' due a visit. The last was ' + span_(t - dayNum_(h.lastVisited)).toLowerCase() + ' ago.'));
  H.filter(h => regular(h) && !validYmd_(h.lastVisited) && validYmd_(h.lastContacted) && !planned[h.id])
    .forEach(h => out.push('No visit logged yet for ' + fam(h) + '.'));
  const unlogged = H.filter(h => regular(h) && !validYmd_(h.lastContacted)).map(h => h.name).sort();
  if (unlogged.length) out.push('Not yet logged: ' + unlogged.join(', ') + '.');
  return { monday, items: out };
}

function sendPush_(heading, body, hash) {
  const props = PropertiesService.getScriptProperties();
  const key = (props.getProperty('ONESIGNAL_KEY') || '').replace(/\s+/g, '');
  const alias = props.getProperty('PUSH_ALIAS');
  if (!key) return { ok: false, error: 'No OneSignal key yet. In the Sheet, use Shepherding > Set OneSignal key.' };
  if (!alias) return { ok: false, error: 'Run Shepherding > Set up first.' };
  const res = UrlFetchApp.fetch('https://api.onesignal.com/notifications', {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: (key.indexOf('os_v2_') === 0 ? 'Key ' : 'Basic ') + key },
    payload: JSON.stringify({
      app_id: ONESIGNAL_APP_ID,
      target_channel: 'push',
      include_aliases: { external_id: [alias] },
      headings: { en: heading },
      contents: { en: body },
      url: APP_URL + (hash || '')
    }),
    muteHttpExceptions: true
  });
  const code = res.getResponseCode();
  let data = {};
  try { data = JSON.parse(res.getContentText()); } catch (e) {}
  if (code === 401 || code === 403) return { ok: false, error: 'OneSignal turned down the key. Set it again with Shepherding > Set OneSignal key.' };
  if (code >= 300) return { ok: false, error: 'OneSignal answered ' + code + '.' };
  if (!data.id) return { ok: false, error: 'Your phone is not signed up yet. Turn on notifications in the app under Settings.' };
  return { ok: true };
}

/* ---------------- Sheet helpers ---------------- */

function sheet_(name) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const cols = TABLES[name];
  let sh = ss.getSheetByName(name);
  if (!sh) {
    if (!cols) throw new Error('The ' + name + ' tab is missing.');
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, cols.length).setNumberFormat('@').setValues([cols]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  if (cols && sh.getMaxColumns() < cols.length) sh.insertColumnsAfter(sh.getMaxColumns(), cols.length - sh.getMaxColumns());
  return sh;
}

function replaceTable_(name, rows) {
  const cols = TABLES[name], sh = sheet_(name), last = sh.getLastRow();
  if (last >= 2) sh.getRange(2, 1, last - 1, cols.length).clearContent();
  if (!rows.length) return;
  if (rows.length + 1 > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), rows.length + 1 - sh.getMaxRows() + 50);
  sh.getRange(2, 1, rows.length, cols.length).setNumberFormat('@').setValues(rows.map(r => cols.map(c => r[c] == null ? '' : String(r[c]))));
}

function readTable_(name) {
  const sh = sheet_(name), cols = TABLES[name], last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, cols.length).getDisplayValues()
    .filter(r => r[0])
    .map(r => { const o = {}; cols.forEach((c, i) => { o[c] = r[i]; }); return o; });
}

function findRow_(name, id) {
  if (!id) return null;
  const sh = sheet_(name), cols = TABLES[name], last = sh.getLastRow();
  if (last < 2) return null;
  const vals = sh.getRange(2, 1, last - 1, cols.length).getDisplayValues();
  for (let i = 0; i < vals.length; i++) {
    if (vals[i][0] === id) {
      const o = {};
      cols.forEach((c, j) => { o[c] = vals[i][j]; });
      return { row: i + 2, obj: o };
    }
  }
  return null;
}

function writeRow_(name, obj) {
  const found = findRow_(name, obj.id);
  if (!found) return appendRow_(name, obj);
  const cols = TABLES[name];
  sheet_(name).getRange(found.row, 1, 1, cols.length).setNumberFormat('@').setValues([cols.map(c => obj[c] == null ? '' : String(obj[c]))]);
}

function appendRow_(name, obj) {
  const cols = TABLES[name], sh = sheet_(name);
  const row = sh.getLastRow() + 1;
  if (row > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), 100);
  sh.getRange(row, 1, 1, cols.length).setNumberFormat('@').setValues([cols.map(c => obj[c] == null ? '' : String(obj[c]))]);
}

function removeRowById_(name, id) {
  const found = findRow_(name, id);
  if (!found) return;
  const sh = sheet_(name);
  if (sh.getMaxRows() - sh.getFrozenRows() <= 1) sh.getRange(found.row, 1, 1, TABLES[name].length).clearContent();
  else sh.deleteRow(found.row);
}

/* ---------------- Small helpers ---------------- */

function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function ui_(msg) { try { SpreadsheetApp.getUi().alert(msg); } catch (e) { Logger.log(msg); } }
function newId_() { return Utilities.getUuid().replace(/-/g, '').slice(0, 16); }
function randomToken_(n) { let s = ''; while (s.length < n) s += Utilities.getUuid().replace(/-/g, ''); return s.slice(0, n); }
function safeEqual_(a, b) { if (a.length !== b.length) return false; let x = 0; for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i); return x === 0; }
function validYmd_(s) { return /^\d{4}-\d{2}-\d{2}$/.test(s || ''); }
function validMd_(s) { return /^\d{2}-\d{2}$/.test(s || ''); }
function today_() { return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd'); }
function addDays_(ymd, n) { return new Date((dayNum_(ymd) + n) * 86400000).toISOString().slice(0, 10); }
/** The coming Lord's Day (today, if today is Sunday). */
function weekKey_(d) {
  const today = Utilities.formatDate(d, TZ, 'yyyy-MM-dd');
  return addDays_(today, (7 - Number(Utilities.formatDate(d, TZ, 'u'))) % 7);
}
function dayNum_(ymd) { const p = ymd.split('-').map(Number); return Math.round(Date.UTC(p[0], p[1] - 1, p[2]) / 86400000); }
function untilMd_(md, t) {
  const y = new Date(t * 86400000).getUTCFullYear(), m = Number(md.slice(0, 2)), d = Number(md.slice(3));
  let n = Math.round(Date.UTC(y, m - 1, d) / 86400000) - t;
  if (n < 0) n = Math.round(Date.UTC(y + 1, m - 1, d) / 86400000) - t;
  return n;
}
const DAYS_ = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS_ = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
function when_(n, today) {
  if (n === 0) return 'today';
  if (n === 1) return 'tomorrow';
  const d = new Date((dayNum_(today) + n) * 86400000);
  return n < 7 ? DAYS_[d.getUTCDay()] : MONTHS_[d.getUTCMonth()] + ' ' + d.getUTCDate();
}
function shortDate_(ymd) { const d = new Date(dayNum_(ymd) * 86400000); return MONTHS_[d.getUTCMonth()].slice(0, 3) + ' ' + d.getUTCDate(); }
function span_(days) {
  if (days < 21) return days + ' days';
  if (days < 60) return Math.floor(days / 7) + ' weeks';
  const m = Math.floor(days / 30.4);
  return m < 12 ? m + ' months' : 'Over a year';
}
function clock_(hhmm) { const h = Number(hhmm.slice(0, 2)), m = hhmm.slice(3); return ((h + 11) % 12 + 1) + ':' + m + ' ' + (h < 12 ? 'AM' : 'PM'); }
function cap_(s) { return s.charAt(0).toUpperCase() + s.slice(1); }
function possessive_(s) { return /s$/.test(s) ? s + '’' : s + '’s'; }
function verb_(fam) { return /^the .*s$/.test(fam) && !/ family$/.test(fam) ? 'are' : 'is'; }
function famName_(h, people) {
  const ppl = people.filter(p => p.householdId === h.id);
  if (ppl.length === 1) return /\s/.test(ppl[0].name) ? ppl[0].name : ppl[0].name + ' ' + h.name;
  return /(s|x|z|ch|sh)$/i.test(h.name) ? 'the ' + h.name + ' family' : 'the ' + h.name + 's';
}
function areaOf_(address) {
  const parts = String(address || '').split(',');
  if (parts.length < 2) return '';
  return parts.slice(1).join(',').replace(/,?\s*\bAL\b.*$/i, '').replace(/,/g, '').trim();
}
