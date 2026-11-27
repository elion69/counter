/**
 * Activity Ledger — Google Apps Script web app, bound to the "Activity Ledger 2026" sheet.
 * Receives every tap (Counter) and every workout (Interval Timer), keeps them in month tabs,
 * and rolls them up into the Daily tab. Calendar and Notion logging are written but OFF until
 * Lorn turns them on (script properties CALENDAR_SYNC=on, NOTION_SYNC=on).
 *
 * One-time setup (Lorn):
 *   1. Run `setup` once (Run button) and approve Google's permission screen.
 *   2. Deploy > New deployment > Web app > Execute as: Me > Who has access: Anyone > Deploy.
 *   3. Run `showSetupCode`; the code appears on the "Read me" tab. Paste it once into Counter
 *      (Settings > Sync > Connect ledger). The Interval Timer on the same phone picks it up too.
 *   Later updates: Deploy > Manage deployments > Edit > New version (keeps the same address).
 *
 * Script properties (Project Settings > Script properties), never in any repo:
 *   KEY               made by setup(); the apps send it with every request
 *   RESET_HOUR        hour the activity day starts, default 0 (midnight); must match the app setting
 *   CALENDAR_SYNC     "on" to write "(actual · auto)" blocks to the primary calendar (default off)
 *   NOTION_SYNC       "on" to write Daily Counts / Workout Log rows (default off)
 *   NOTION_TOKEN, NOTION_COUNTS_DS, NOTION_WORKOUT_DS   only when Notion sync is on
 * Core.gs is src/activity/activity-core.js with "export" removed (scripts/build-gas.mjs).
 */

var TZ = 'America/Chicago';
var MAX_BATCH = 200;
var EVENT_COLS = ['id', 'v', 'app', 'device', 'type', 'counter', 'label', 'delta', 'after', 'ms', 'at', 'day', 'source', 'undoes', 'json', 'received_at'];
var TYPES = ['count', 'undo', 'set', 'reset', 'session', 'counter_meta'];
// Apps allowed to write. 'metronome' is reserved for the planned practice app (its sessions are type 'session').
var APPS = ['counter', 'timer', 'metronome'];
var CONFIG_FIELDS = { label: 'label', group: 'group', minimum: 'minimum', unit: 'unit', color: 'color', calendar: 'calendar', kind: 'kind', min_days: 'min_days', archived: 'archived' };

function props_() { return PropertiesService.getScriptProperties(); }
function ss_() { return SpreadsheetApp.getActive(); }

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/** Health check only: no data, no key. */
function doGet() {
  return json_({ ok: true, service: 'activity-ledger', v: 1 });
}

/**
 * Apps send: POST, Content-Type text/plain (no CORS preflight), body
 *   { key, op: 'append', events: [...] } | { key, op: 'since', since: <ms>, app } | { key, op: 'ping' }
 */
function doPost(e) {
  var body;
  try { body = JSON.parse((e && e.postData && e.postData.contents) || '{}'); } catch (err) { return json_({ ok: false, error: 'bad_json' }); }
  var key = props_().getProperty('KEY');
  if (!key || !body.key || body.key !== key) return json_({ ok: false, error: 'bad_key' });
  if (body.op === 'ping') return json_({ ok: true, service: 'activity-ledger', v: 1 });
  if (body.op === 'since') return json_(since_(Number(body.since) || 0, body.app));
  return json_(append_(Array.isArray(body.events) ? body.events : []));
}

function validEvent_(ev) {
  return !!ev && typeof ev.id === 'string' && ev.id.length > 0 && ev.id.length <= 64 && ev.v === 1 &&
    APPS.indexOf(ev.app) >= 0 && TYPES.indexOf(ev.type) >= 0 &&
    typeof ev.ms === 'number' && isFinite(ev.ms) && /^\d{4}-\d{2}-\d{2}$/.test(String(ev.day));
}

function monthTabName_(day) { return 'Events ' + String(day).slice(0, 7); } // "Events 2026-11"

function eventsSheet_(day) {
  var name = monthTabName_(day);
  var sh = ss_().getSheetByName(name);
  if (!sh) {
    sh = ss_().insertSheet(name);
    sh.appendRow(EVENT_COLS);
    sh.setFrozenRows(1);
  }
  return sh;
}

function existingIds_(sh) {
  var last = sh.getLastRow();
  var out = {};
  if (last < 2) return out;
  var vals = sh.getRange(2, 1, last - 1, 1).getValues();
  for (var i = 0; i < vals.length; i++) out[String(vals[i][0])] = true;
  return out;
}

function append_(events) {
  var accepted = [], dup = [], rejected = [];
  if (events.length > MAX_BATCH) return { ok: false, error: 'batch_too_big', max: MAX_BATCH };
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return { ok: false, error: 'busy' }; // the app backs off and retries
  try {
    var now = Date.now();
    var byTab = {};
    var metas = [];
    events.forEach(function (ev) {
      if (!validEvent_(ev)) { rejected.push(ev && ev.id); return; }
      var tab = monthTabName_(ev.day);
      (byTab[tab] = byTab[tab] || []).push(ev);
    });
    Object.keys(byTab).forEach(function (tab) {
      var list = byTab[tab];
      var sh = eventsSheet_(list[0].day);
      var seen = existingIds_(sh);
      var rows = [];
      list.forEach(function (ev) {
        if (seen[ev.id]) { dup.push(ev.id); return; }
        seen[ev.id] = true;
        rows.push([ev.id, ev.v, ev.app, ev.device || '', ev.type, ev.counter || '', ev.label || '',
          ev.delta == null ? '' : ev.delta, ev.after == null ? '' : ev.after, ev.ms, ev.at || '', ev.day,
          ev.source || '', ev.undoes || '', JSON.stringify(ev), new Date(now)]);
        accepted.push(ev.id);
        if (ev.type === 'counter_meta') metas.push(ev);
      });
      if (rows.length) {
        sh.getRange(sh.getLastRow() + 1, 1, rows.length, EVENT_COLS.length).setValues(rows);
      }
    });
    if (metas.length) upsertConfig_(metas);
    health_('last_received', new Date(now).toISOString());
    if (accepted.length) props_().setProperty('LAST_RECEIVED_MS', String(now));
    var future = events.filter(function (ev) { return ev && typeof ev.ms === 'number' && ev.ms - now > 5 * 60000; });
    if (future.length) health_('clock_skew_seen', new Date(now).toISOString() + ' (' + future.length + ' events from the future: check the phone clock)');
  } finally {
    lock.releaseLock();
  }
  return { ok: true, accepted: accepted, dup: dup, rejected: rejected };
}

/** Restore after a reinstall: every event since a moment, from every month tab. */
function since_(sinceMs, app) {
  var out = [];
  ss_().getSheets().forEach(function (sh) {
    if (sh.getName().indexOf('Events ') !== 0 || sh.getLastRow() < 2) return;
    sh.getRange(2, 1, sh.getLastRow() - 1, EVENT_COLS.length).getValues().forEach(function (r) {
      var ev;
      try { ev = JSON.parse(r[14]); } catch (e) { return; }
      if (ev.ms >= sinceMs && (!app || ev.app === app)) out.push(ev);
    });
  });
  out.sort(function (a, b) { return a.ms - b.ms; });
  return { ok: true, events: out.slice(-20000) };
}

/** Config tab: one row per counter. The apps' counter_meta events keep it current; hand edits are fine. */
function upsertConfig_(metas) {
  var sh = ss_().getSheetByName('Config') || ss_().insertSheet('Config');
  if (sh.getLastRow() < 1) sh.appendRow(['counter', 'label', 'group', 'minimum', 'notion_activity', 'calendar', 'unit', 'color']);
  var head = sh.getRange(1, 1, 1, Math.max(1, sh.getLastColumn())).getValues()[0].map(String);
  Object.keys(CONFIG_FIELDS).forEach(function (k) {
    if (head.indexOf(CONFIG_FIELDS[k]) < 0) { head.push(CONFIG_FIELDS[k]); sh.getRange(1, head.length).setValue(CONFIG_FIELDS[k]); }
  });
  var rows = sh.getLastRow() > 1 ? sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues() : [];
  var rowOf = {};
  rows.forEach(function (r, i) { if (r[0]) rowOf[String(r[0])] = i + 2; });
  metas.sort(function (a, b) { return a.ms - b.ms; }).forEach(function (m) {
    var row = rowOf[m.counter];
    if (!row) { row = sh.getLastRow() + 1; sh.getRange(row, 1).setValue(m.counter); rowOf[m.counter] = row; }
    Object.keys(CONFIG_FIELDS).forEach(function (k) {
      if (m[k] === undefined) return;
      var col = head.indexOf(CONFIG_FIELDS[k]) + 1;
      var v = m[k];
      if (k === 'minimum' && !v) v = '';
      sh.getRange(row, col).setValue(v);
    });
  });
}

function health_(k, v) {
  var sh = ss_().getSheetByName('Health') || ss_().insertSheet('Health');
  var rows = sh.getDataRange().getValues();
  for (var i = 0; i < rows.length; i++) if (rows[i][0] === k) { sh.getRange(i + 1, 2).setValue(v); return; }
  sh.appendRow([k, v]);
}

/* ---------------- Rollup: time trigger every 15 min, plus a full pass just after the daily rollover ---------------- */

function rollup() {
  // Exit at once when nothing arrived since the last run that saw every burst closed (keeps well inside Google's daily limit).
  var lastIn = props_().getProperty('LAST_RECEIVED_MS');
  if (!lastIn || props_().getProperty('SETTLED_FOR') === lastIn) return;
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return;
  try {
    var cfg = config_();
    var events = recentEvents_(2);     // today and yesterday (activity days)
    writeDaily_(events, cfg);
    var on = function (k) { return String(props_().getProperty(k) || '').toLowerCase() === 'on'; };
    if (on('CALENDAR_SYNC')) { syncBursts_(events, cfg); syncSessions_(events); }
    if (on('NOTION_SYNC') && props_().getProperty('NOTION_TOKEN')) syncNotionCounts_(cfg);
    health_('last_rollup_ok', new Date().toISOString());
    if (Date.now() - Number(lastIn) > 11 * 60000) props_().setProperty('SETTLED_FOR', lastIn); // every burst is closed now
  } catch (err) {
    health_('last_error', new Date().toISOString() + ' ' + err);
    throw err;
  } finally {
    lock.releaseLock();
  }
}

/** The run just after the daily rollover always does a full pass. */
function dailyRollup() {
  props_().deleteProperty('SETTLED_FOR');
  rollup();
}

function config_() {
  var sh = ss_().getSheetByName('Config');
  var out = {};
  if (!sh || sh.getLastRow() < 2) return out;
  var rows = sh.getDataRange().getValues();
  var head = rows.shift().map(String);
  rows.forEach(function (r) {
    var o = {};
    head.forEach(function (h, i) { o[h] = r[i]; });
    if (o.counter) {
      o.calendar = !(o.calendar === false || String(o.calendar).toUpperCase() === 'FALSE');
      out[String(o.counter)] = o;
    }
  });
  return out;
}

function activityDay_(ms) {
  var resetHour = Number(props_().getProperty('RESET_HOUR') || 0);
  return Utilities.formatDate(new Date(ms - resetHour * 3600000), TZ, 'yyyy-MM-dd');
}

function recentEvents_(days) {
  var keep = {};
  var tabs = {};
  for (var i = 0; i < days; i++) {
    var d = activityDay_(Date.now() - i * 86400000);
    keep[d] = true;
    tabs[monthTabName_(d)] = true;
  }
  var out = [];
  Object.keys(tabs).forEach(function (t) {
    var sh = ss_().getSheetByName(t);
    if (!sh || sh.getLastRow() < 2) return;
    sh.getRange(2, 1, sh.getLastRow() - 1, EVENT_COLS.length).getValues().forEach(function (r) {
      var ev;
      try { ev = JSON.parse(r[14]); } catch (e) { return; }
      if (keep[ev.day]) out.push(ev);
    });
  });
  return out;
}

/**
 * Daily tab: one row per day and counter. A running counter's manual resets and sets are not
 * activity, so its daily total is its taps only (same rule as the app's history).
 */
function dailyActivity_(events, cfg) {
  var counting = events.filter(function (e) {
    if (e.app !== 'counter') return false;
    var kind = (cfg[e.counter] && cfg[e.counter].kind) || 'daily';
    return !(kind === 'running' && (e.type === 'set' || e.type === 'reset'));
  });
  // Undo events must stay so dailyTotals can drop what they cancel.
  return dailyTotals(counting);
}

function writeDaily_(events, cfg) {
  var totals = dailyActivity_(events, cfg);
  var sh = ss_().getSheetByName('Daily') || ss_().insertSheet('Daily');
  if (sh.getLastRow() < 1) sh.appendRow(['day', 'counter', 'total', 'minimum', 'met', 'notion_page_id']);
  var rows = sh.getDataRange().getValues();
  var index = {};
  rows.forEach(function (r, i) { index[normDay_(r[0]) + '|' + r[1]] = i + 1; });
  totals.forEach(function (byCounter, day) {
    byCounter.forEach(function (total, counter) {
      var c = cfg[counter] || {};
      var min = minFor_(c, day);
      var values = [day, counter, total, min || '', min ? total >= min : ''];
      var at = index[day + '|' + counter];
      if (at) sh.getRange(at, 1, 1, 5).setValues([values]);
      else { sh.appendRow(values.concat([''])); index[day + '|' + counter] = sh.getLastRow(); }
    });
  });
}

function normDay_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, TZ, 'yyyy-MM-dd');
  return String(v);
}

function minFor_(c, day) {
  var min = Number(c.minimum) || 0;
  if (!min) return 0;
  var p = day.split('-');
  var wd = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2])).getUTCDay();
  if (c.min_days === 'weekdays' && (wd === 0 || wd === 6)) return 0;
  if (c.min_days === 'weekends' && wd > 0 && wd < 6) return 0;
  return min;
}

/* ---------------- Calendar (off until CALENDAR_SYNC=on) ---------------- */

function tabWithHeader_(name, header) {
  var sh = ss_().getSheetByName(name);
  if (!sh) { sh = ss_().insertSheet(name); sh.appendRow(header); sh.setFrozenRows(1); }
  return sh;
}

/** id -> { row, eventId, sig } for a Bursts/Sessions tab (row 1 is the header). */
function knownRows_(sh) {
  var known = {};
  sh.getDataRange().getValues().forEach(function (r, i) { if (i > 0 && r[0]) known[r[0]] = { row: i + 1, eventId: r[1], sig: r[2] }; });
  return known;
}

function fmtTime_(ms) { return Utilities.formatDate(new Date(ms), TZ, 'h:mm a'); }

function syncBursts_(events, cfg) {
  var cal = CalendarApp.getDefaultCalendar(); // runs as Lorn: his primary calendar
  var sh = tabWithHeader_('Bursts', ['burst_id', 'calendar_event_id', 'sig']);
  var known = knownRows_(sh);
  var groupOf = function (c) { return (cfg[c] && cfg[c].group) || 'Other'; };
  var counterEvents = events.filter(function (e) { return e.app === 'counter'; });
  bursts(counterEvents, { groupOf: groupOf, now: Date.now() }).forEach(function (b) {
    if (!b.closed) return;
    var onCal = Array.from(b.net.keys()).some(function (c) { return !cfg[c] || cfg[c].calendar !== false; });
    if (!onCal) return;
    var parts = Array.from(b.net.entries()).filter(function (x) { return x[1]; }).map(function (x) { return ((cfg[x[0]] && cfg[x[0]].label) || x[0]) + ' ' + x[1]; });
    var title = parts.length ? b.group + ': ' + parts.join(' · ') + ' (actual · auto)' : b.group + ' (voided · auto)';
    var start = new Date(b.startMs), end = new Date(b.endMs + 60000);
    var sig = title + '|' + b.endMs;
    var desc = 'Logged automatically from the Activity Ledger. ' + b.taps + ' taps, ' + fmtTime_(b.startMs) + ' to ' + fmtTime_(b.endMs) + '.';
    var k = known[b.id];
    if (!k) {
      var ev = cal.createEvent(title, start, end, { description: desc });
      ev.setVisibility(CalendarApp.Visibility.PRIVATE);
      try { ev.setTransparency(CalendarApp.EventTransparency.TRANSPARENT); } catch (e) { /* shows as Busy if unavailable */ }
      sh.appendRow([b.id, ev.getId(), sig]);
    } else if (k.sig !== sig) {
      var existing = cal.getEventById(k.eventId);
      if (existing) { existing.setTitle(title); existing.setTime(start, end); existing.setDescription(desc); } // never re-creates one Lorn deleted
      sh.getRange(k.row, 3).setValue(sig);
    }
  });
}

function sessionTitle_(s) {
  var mins = Math.max(1, Math.round((Number(s.active_s) || 0) / 60));
  if (s.app === 'metronome') {
    var bpm = s.bpm_min && s.bpm_max ? ' ' + s.bpm_min + '-' + s.bpm_max + ' BPM' : '';
    return 'Guitar practice: ' + (s.label || s.palo || 'session') + bpm + ', ' + mins + ' min (actual · auto)';
  }
  var rounds = s.rounds_done ? ' ' + s.rounds_done + ' rounds' : '';
  return (s.label || 'Workout') + rounds + ', ' + mins + ' min' + (s.completed ? '' : ', stopped early') + ' (actual · auto)';
}

function syncSessions_(events) {
  var cal = CalendarApp.getDefaultCalendar();
  var sh = tabWithHeader_('Sessions', ['event_id', 'calendar_event_id', 'sig']);
  var known = knownRows_(sh);
  var voided = voidedIds(events);
  events.filter(function (e) { return e.type === 'session'; }).forEach(function (s) {
    var title = voided.has(s.id) ? (s.label || 'Workout') + ' (voided · auto)' : sessionTitle_(s);
    var k = known[s.id];
    if (!k) {
      var start = new Date(Date.parse(s.started_at)), end = new Date(Date.parse(s.ended_at));
      var ev = cal.createEvent(title, start, end, { description: 'Logged automatically from the Activity Ledger (' + s.app + ').' });
      ev.setVisibility(CalendarApp.Visibility.PRIVATE);
      try { ev.setTransparency(CalendarApp.EventTransparency.TRANSPARENT); } catch (e) { /* ignore */ }
      sh.appendRow([s.id, ev.getId(), title]);
    } else if (k.sig !== title) {
      var existing = cal.getEventById(k.eventId);
      if (existing) existing.setTitle(title);
      sh.getRange(k.row, 3).setValue(title);
    }
  });
}

/* ---------------- Notion (off until NOTION_SYNC=on) ---------------- */

function syncNotionCounts_(cfg) {
  var ds = props_().getProperty('NOTION_COUNTS_DS');
  if (!ds) return;
  var sh = ss_().getSheetByName('Daily');
  var rows = sh.getDataRange().getValues();
  var keep = {};
  keep[activityDay_(Date.now())] = true;
  keep[activityDay_(Date.now() - 86400000)] = true;
  var sigs = JSON.parse(props_().getProperty('NOTION_SIGS') || '{}');
  for (var i = 1; i < rows.length; i++) {
    var day = normDay_(rows[i][0]), counter = rows[i][1], total = Number(rows[i][2]) || 0, pageId = rows[i][5];
    if (!keep[day]) continue;
    var c = cfg[counter] || {};
    if (!c.notion_activity) continue;
    var sig = day + '|' + counter + '|' + total;
    if (pageId && sigs[pageId] === sig) continue;
    var unitSec = /\(sec\)/.test(c.notion_activity) && c.unit === 'minutes' ? 60 : 1;
    var properties = {
      Entry: { title: [{ text: { content: (c.label || counter) + ' ' + total + ' (auto)' } }] },
      Activity: { select: { name: String(c.notion_activity) } },
      Count: { number: total * unitSec },
      Date: { date: { start: day } },
      Notes: { rich_text: [{ text: { content: 'auto from ledger' } }] },
    };
    var res = pageId
      ? notion_('patch', '/pages/' + pageId, { properties: properties })
      : notion_('post', '/pages', { parent: { type: 'data_source_id', data_source_id: ds }, properties: properties });
    if (res && res.id) {
      if (!pageId) sh.getRange(i + 1, 6).setValue(res.id);
      sigs[res.id] = sig;
    } else {
      health_('last_error', new Date().toISOString() + ' notion: ' + JSON.stringify(res).slice(0, 300));
    }
    Utilities.sleep(350); // Notion allows about 3 requests a second
  }
  props_().setProperty('NOTION_SIGS', JSON.stringify(sigs));
}

function notion_(method, path, payload) {
  var res = UrlFetchApp.fetch('https://api.notion.com/v1' + path, {
    method: method, muteHttpExceptions: true, contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + props_().getProperty('NOTION_TOKEN'), 'Notion-Version': '2025-09-03' },
    payload: payload ? JSON.stringify(payload) : undefined,
  });
  if (res.getResponseCode() === 429) throw new Error('notion_rate_limited');
  return JSON.parse(res.getContentText() || '{}');
}

/* ---------------- One-time setup ---------------- */

/** Run once by hand: makes the key and the triggers. Safe to run again (keeps the key). */
function setup() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    var f = t.getHandlerFunction();
    if (f === 'rollup' || f === 'dailyRollup') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('rollup').timeBased().everyMinutes(15).create();
  ScriptApp.newTrigger('dailyRollup').timeBased().atHour(Number(props_().getProperty('RESET_HOUR') || 0)).nearMinute(10).everyDays(1).inTimezone(TZ).create();
  if (!props_().getProperty('KEY')) props_().setProperty('KEY', Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, ''));
  health_('status', 'Set up ' + new Date().toISOString() + '. Next: Deploy > New deployment > Web app (Execute as Me, Anyone), then run showSetupCode.');
  health_('calendar_sync', props_().getProperty('CALENDAR_SYNC') || 'off');
  health_('notion_sync', props_().getProperty('NOTION_SYNC') || 'off');
}

/** After deploying: puts the one-line setup code on the Read me tab. */
function showSetupCode() {
  var url = ScriptApp.getService().getUrl();
  if (!url) throw new Error('Deploy the web app first (Deploy > New deployment > Web app).');
  var code = Utilities.base64Encode(JSON.stringify({ v: 1, url: url, key: props_().getProperty('KEY') }));
  var sh = ss_().getSheetByName('Read me') || ss_().insertSheet('Read me');
  sh.getRange('A1:B3').setValues([
    ['Activity Ledger', 'Every tap from Counter and every Interval Timer workout lands in the Events tabs with its exact time.'],
    ['Setup code', code],
    ['How to use it', 'Counter > Settings > Sync > paste the setup code > Connect ledger. Keep this code private.'],
  ]);
  health_('status', 'Deployed ' + new Date().toISOString() + '. Waiting for the first event.');
  Logger.log(code);
  return code;
}
