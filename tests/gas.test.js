// Runs gas/Core.gs + gas/Code.gs against small fakes of Google's services (not real Google).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { makeEvent } from '../src/activity/activity-core.js';

function fakeGoogle({ props: extraProps = {} } = {}) {
  const sheets = new Map();
  const mkSheet = (name) => {
    const rows = [];
    const sh = {
      name, rows,
      getName: () => name,
      appendRow: (r) => rows.push(r.slice()),
      setFrozenRows() {},
      getLastRow: () => rows.length,
      getLastColumn: () => Math.max(0, ...rows.map((r) => r.length)),
      getRange: (r, c, nr = 1, nc = 1) => ({
        getValues: () => rows.slice(r - 1, r - 1 + nr).map((row) => Array.from({ length: nc }, (_, i) => (row[c - 1 + i] === undefined ? '' : row[c - 1 + i]))),
        setValues: (vals) => vals.forEach((v, i) => { const row = rows[r - 1 + i] || (rows[r - 1 + i] = []); v.forEach((x, j) => { row[c - 1 + j] = x; }); }),
        setValue: (v) => { const row = rows[r - 1] || (rows[r - 1] = []); row[c - 1] = v; },
      }),
      getDataRange: () => ({ getValues: () => rows.map((x) => x.slice()) }),
    };
    sheets.set(name, sh); return sh;
  };
  const ss = { getSheetByName: (n) => sheets.get(n) || null, insertSheet: (n) => mkSheet(n), getSheets: () => [...sheets.values()] };
  const props = new Map(Object.entries({ KEY: 'secret', ...extraProps }));
  const calendar = [];
  const ctx = {
    SpreadsheetApp: { getActive: () => ss },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props.get(k) ?? null, setProperty: (k, v) => props.set(k, String(v)), deleteProperty: (k) => props.delete(k) }) },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (s) => ({ s, setMimeType() { return this; } }) },
    Utilities: {
      formatDate: (d, tz, f) => {
        const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: 'numeric', minute: '2-digit' }).formatToParts(d).map((x) => [x.type, x.value]));
        if (f === 'yyyy-MM-dd') return `${p.year}-${p.month}-${p.day}`;
        return `${Number(p.hour) % 12 || 12}:${p.minute} ${Number(p.hour) < 12 ? 'AM' : 'PM'}`;
      },
      sleep() {},
    },
    CalendarApp: {
      Visibility: { PRIVATE: 'private' }, EventTransparency: { TRANSPARENT: 'transparent' },
      getDefaultCalendar: () => ({
        createEvent: (title, start, end) => {
          const e = { id: 'cal' + calendar.length, title, start, end, setVisibility() {}, setTransparency() {}, getId() { return this.id; }, setTitle(t) { this.title = t; }, setTime(s, en) { this.start = s; this.end = en; }, setDescription() {} };
          calendar.push(e); return e;
        },
        getEventById: (id) => calendar.find((e) => e.id === id) || null,
      }),
    },
    console,
  };
  return { sheets, props, calendar, ctx };
}

function load(opts) {
  const g = fakeGoogle(opts);
  vm.createContext(g.ctx);
  vm.runInContext(readFileSync('gas/Core.gs', 'utf8') + '\n' + readFileSync('gas/Code.gs', 'utf8'), g.ctx);
  const post = (body) => JSON.parse(g.ctx.doPost({ postData: { contents: JSON.stringify(body) } }).s);
  return { g, post };
}

const now = Date.now();
const evt = (id, extra = {}, ms = now) => makeEvent({ app: 'counter', type: 'count', counter: 'pushup', label: 'pushup', delta: 1, ...extra }, { id, now: ms });

test('rejects a wrong key; ping answers with the right one', () => {
  const { post } = load();
  assert.deepEqual(post({ key: 'nope', events: [evt('a')] }), { ok: false, error: 'bad_key' });
  assert.equal(post({ key: 'secret', op: 'ping' }).ok, true);
});

test('appends once into the month tab, then reports duplicates; refuses junk', () => {
  const { g, post } = load();
  const r1 = post({ key: 'secret', events: [evt('a'), evt('b'), { id: 'bad' }] });
  assert.deepEqual(r1.accepted, ['a', 'b']);
  assert.deepEqual(r1.rejected, ['bad']);
  const r2 = post({ key: 'secret', events: [evt('b'), evt('c')] });
  assert.deepEqual(r2.accepted, ['c']);
  assert.deepEqual(r2.dup, ['b']);
  const tab = [...g.sheets.keys()].find((n) => n.startsWith('Events '));
  assert.equal(g.sheets.get(tab).rows.length, 4);
  assert.equal(g.sheets.get(tab).rows[1][10].slice(0, 4), String(new Date(now).getFullYear()));
});

test('refuses an oversized batch; accepts metronome, refuses unknown apps', () => {
  const { post } = load();
  assert.equal(post({ key: 'secret', events: Array.from({ length: 201 }, (_, i) => evt('e' + i)) }).error, 'batch_too_big');
  const r = post({ key: 'secret', events: [{ ...evt('m1'), app: 'metronome', type: 'session' }, { ...evt('x1'), app: 'mystery' }] });
  assert.deepEqual(r.accepted, ['m1']);
  assert.deepEqual(r.rejected, ['x1']);
});

test('since returns stored events for a restore', () => {
  const { post } = load();
  post({ key: 'secret', events: [evt('a', {}, now - 1000), evt('b')] });
  assert.deepEqual(post({ key: 'secret', op: 'since', since: now - 500 }).events.map((e) => e.id), ['b']);
});

test('counter_meta updates the Config tab without touching other columns', () => {
  const { g, post } = load();
  const cfg = g.ctx.SpreadsheetApp.getActive().insertSheet('Config');
  cfg.appendRow(['counter', 'label', 'group', 'minimum', 'notion_activity', 'calendar', 'unit', 'color', 'to_confirm']);
  cfg.appendRow(['pushup', 'pushup', 'Strength', '', 'Push-ups', 'TRUE', 'reps', 'dark gray', '']);
  post({ key: 'secret', events: [evt('m', { type: 'counter_meta', minimum: 50, kind: 'daily', min_days: 'all', group: 'Strength', unit: 'reps', color: 'red', calendar: true })] });
  const head = cfg.rows[0];
  const row = cfg.rows[1];
  assert.equal(row[head.indexOf('minimum')], 50);
  assert.equal(row[head.indexOf('color')], 'red');
  assert.equal(row[head.indexOf('notion_activity')], 'Push-ups');
  assert.ok(head.includes('kind'));
});

test('rollup writes Daily totals; undo and running-counter resets are handled', () => {
  const { g, post } = load();
  const cfg = g.ctx.SpreadsheetApp.getActive().insertSheet('Config');
  cfg.appendRow(['counter', 'label', 'group', 'minimum', 'kind']);
  cfg.appendRow(['pushup', 'pushup', 'Strength', 3, 'daily']);
  cfg.appendRow(['dp-breathe', 'DP Breathe', 'Breath', '', 'running']);
  const a = evt('a'); const b = evt('b'); const c = evt('c');
  const u = evt('u', { type: 'undo', undoes: 'b', delta: -1 });
  const r1 = evt('r1', { counter: 'dp-breathe', label: 'DP Breathe', delta: 7 });
  const r2 = evt('r2', { counter: 'dp-breathe', label: 'DP Breathe', type: 'reset', delta: -300 });
  post({ key: 'secret', events: [a, b, c, u, r1, r2] });
  g.ctx.rollup();
  const daily = g.sheets.get('Daily').rows;
  const push = daily.find((r) => r[1] === 'pushup');
  assert.equal(push[2], 2);
  assert.equal(push[3], 3);
  assert.equal(push[4], false);
  assert.equal(daily.find((r) => r[1] === 'dp-breathe')[2], 7);
  assert.equal(g.calendar.length, 0); // calendar stays off until CALENDAR_SYNC=on
  g.ctx.rollup(); // second run: no duplicate rows
  assert.equal(g.sheets.get('Daily').rows.length, daily.length);
});

test('with calendar on: one block per closed burst, updated not duplicated', () => {
  const { g, post } = load({ props: { CALENDAR_SYNC: 'on' } });
  const cfg = g.ctx.SpreadsheetApp.getActive().insertSheet('Config');
  cfg.appendRow(['counter', 'label', 'group', 'calendar']);
  cfg.appendRow(['pushup', 'pushup', 'Strength', true]);
  const t0 = now - 30 * 60000;
  post({ key: 'secret', events: [evt('a', {}, t0), evt('b', {}, t0 + 60000)] });
  g.ctx.rollup();
  assert.equal(g.calendar.length, 1);
  assert.match(g.calendar[0].title, /^Strength: pushup 2 \(actual · auto\)$/);
  post({ key: 'secret', events: [evt('u', { type: 'undo', undoes: 'b', delta: -1 }, t0 + 120000)] });
  g.props.delete('SETTLED_FOR');
  g.ctx.rollup();
  assert.equal(g.calendar.length, 1);
  assert.match(g.calendar[0].title, /pushup 1 /);
});
