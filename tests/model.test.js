import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  defaultState, normalize, tap, undo, reset, setCount, valueOf, progressOf, minimumsToday, counterById,
  counterStats, dayList, rebuildFromEvents, minFor, daysCsv, voidEvent, moveCounter, applyOrder, metaEvent, metaSignature, makeCounter,
} from '../src/counter/model.js';

const TZ = 'America/Chicago';
const at = (iso) => Date.parse(iso);
const o = (iso, extra = {}) => ({ now: at(iso), tz: TZ, ...extra });
const DAY = '2026-11-27';

test('starts with Lorn\'s 16 counters in order plus run and sprints, his six switches as today', () => {
  const s = defaultState();
  assert.equal(s.counters.length, 18);
  assert.equal(counterById(s, 'paradx').quick, true);
  assert.equal(s.counters[0].label, 'DP Breathe');
  assert.equal(s.counters[15].label, 'jump squat');
  assert.deepEqual([s.counters[16].label, s.counters[16].unit, s.counters[17].label], ['run', 'minutes', 'sprints']);
  assert.deepEqual(
    [s.settings.click, s.settings.vibrate, s.settings.speak, s.settings.speakName, s.settings.awake, s.settings.volumeKeys],
    [false, true, false, false, false, false],
  );
  assert.equal(normalize(JSON.parse(JSON.stringify(s))).counters.length, 18);
  assert.equal(normalize({ junk: 1 }).counters.length, 18);
});

test('tap, +5 / +10, minus stops at zero', () => {
  const s = defaultState();
  tap(s, 'pushup', 1, o('2026-11-27T07:00:00-06:00'));
  tap(s, 'pushup', 10, { ...o('2026-11-27T07:00:01-06:00'), source: 'quick' });
  const r = tap(s, 'pushup', 5, { ...o('2026-11-27T07:00:02-06:00'), source: 'quick' });
  assert.equal(r.after, 16);
  assert.equal(r.event.after, 16);
  assert.equal(r.event.source, 'quick');
  assert.equal(r.event.day, DAY);
  assert.equal(tap(s, 'pullup', -1, o('2026-11-27T07:00:03-06:00')), null);
});

test('one undo takes a whole +10 back; undo steps back further', () => {
  const s = defaultState();
  tap(s, 'squat', 1, o('2026-11-27T07:00:00-06:00'));
  tap(s, 'squat', 10, o('2026-11-27T07:00:05-06:00'));
  let u = undo(s, o('2026-11-27T07:00:06-06:00'));
  assert.equal(u.target.delta, 10);
  assert.equal(u.event.undoes, u.target.id);
  assert.equal(valueOf(s, counterById(s, 'squat'), DAY), 1);
  u = undo(s, o('2026-11-27T07:00:07-06:00'));
  assert.equal(valueOf(s, counterById(s, 'squat'), DAY), 0);
  assert.equal(undo(s, o('2026-11-27T07:00:08-06:00')), null);
});

test('undo only reaches back 10 minutes', () => {
  const s = defaultState();
  tap(s, 'squat', 1, o('2026-11-27T07:00:00-06:00'));
  assert.equal(undo(s, o('2026-11-27T07:11:00-06:00')), null);
});

test('green flip and the target buzz at the minimum, once', () => {
  const s = defaultState();
  const c = counterById(s, 'fi-fo');
  c.min = 3;
  tap(s, 'fi-fo', 1, o('2026-11-27T07:00:00-06:00'));
  tap(s, 'fi-fo', 1, o('2026-11-27T07:00:01-06:00'));
  const hit = tap(s, 'fi-fo', 1, o('2026-11-27T07:00:02-06:00'));
  assert.ok(hit.buzz.includes('target'));
  assert.equal(progressOf(s, c, DAY).met, true);
  const more = tap(s, 'fi-fo', 1, o('2026-11-27T07:00:03-06:00'));
  assert.ok(!more.buzz.includes('target'));
  undo(s, o('2026-11-27T07:00:04-06:00'));
  undo(s, o('2026-11-27T07:00:05-06:00'));
  assert.equal(progressOf(s, c, DAY).met, false); // back below: color returns
  assert.ok(tap(s, 'fi-fo', 1, o('2026-11-27T07:00:06-06:00')).buzz.includes('target')); // crossing again buzzes again
});

test('every-10 buzz on a +10 jump', () => {
  const s = defaultState();
  tap(s, 'pushup', 8, o('2026-11-27T07:00:00-06:00'));
  assert.ok(tap(s, 'pushup', 10, o('2026-11-27T07:00:01-06:00')).buzz.includes('every'));
});

test('midnight reset: daily counters start the new day at 0; yesterday stays in history', () => {
  const s = defaultState();
  tap(s, 'pushup', 30, o('2026-11-27T23:59:00-06:00'));
  const c = counterById(s, 'pushup');
  assert.equal(valueOf(s, c, '2026-11-27'), 30);
  tap(s, 'pushup', 1, o('2026-11-28T00:00:10-06:00'));
  assert.equal(valueOf(s, c, '2026-11-28'), 1);
  assert.equal(dayList(s)[1].rows.find((r) => r.id === 'pushup').total, 30);
});

test('3 AM "new day starts at" setting puts a 1 AM set on the day before', () => {
  const s = defaultState();
  s.settings.resetHour = 3;
  const r = tap(s, 'pushup', 1, o('2026-11-28T01:00:00-06:00'));
  assert.equal(r.event.day, '2026-11-27');
});

test('running counters carry over; reset is a change that Undo restores exactly', () => {
  const s = defaultState();
  const c = counterById(s, 'dp-breathe');
  c.kind = 'running';
  setCount(s, 'dp-breathe', 256, o('2026-11-27T07:00:00-06:00')); // opening balance
  tap(s, 'dp-breathe', 2, o('2026-11-27T07:01:00-06:00'));
  assert.equal(valueOf(s, c, '2026-11-28'), 258);
  assert.equal(s.days[DAY]['dp-breathe'], 2); // history shows activity only
  const r = reset(s, 'dp-breathe', o('2026-11-28T08:00:00-06:00'));
  assert.equal(r.event.delta, -258);
  assert.equal(valueOf(s, c, '2026-11-28'), 0);
  assert.ok(c.lastResetMs);
  undo(s, o('2026-11-28T08:00:02-06:00'));
  assert.equal(valueOf(s, c, '2026-11-28'), 258);
});

test('daily counter reset brings today to 0 and undo brings it back', () => {
  const s = defaultState();
  tap(s, 'squat', 40, o('2026-11-27T07:00:00-06:00'));
  reset(s, 'squat', o('2026-11-27T07:01:00-06:00'));
  assert.equal(valueOf(s, counterById(s, 'squat'), DAY), 0);
  undo(s, o('2026-11-27T07:01:01-06:00'));
  assert.equal(valueOf(s, counterById(s, 'squat'), DAY), 40);
});

test('minimums: weekdays only, status line count, streak', () => {
  const s = defaultState();
  const c = counterById(s, 'pushup');
  c.min = 10;
  c.minDays = 'weekdays';
  assert.equal(minFor(c, '2026-11-28'), 0); // Saturday
  assert.equal(minFor(c, DAY), 10);         // Friday
  setCount(s, 'pushup', 12, o('2026-11-27T07:00:00-06:00', { day: '2026-11-25' }));
  setCount(s, 'pushup', 10, o('2026-11-27T07:00:00-06:00', { day: '2026-11-26' }));
  tap(s, 'pushup', 10, o('2026-11-27T08:00:00-06:00'));
  assert.deepEqual(minimumsToday(s, DAY), { have: 1, met: 1 });
  const st = counterStats(s, 'pushup', DAY, 30);
  assert.equal(st.streak, 3);
  assert.equal(st.best.total, 12);
  assert.equal(st.series.length, 30);
});

test('void an older tap from the timeline', () => {
  const s = defaultState();
  const r = tap(s, 'pullup', 3, o('2026-11-27T07:00:00-06:00'));
  const target = JSON.parse(JSON.stringify(r.event));
  s.recent = []; // pretend it's old
  const v = voidEvent(s, target, o('2026-11-27T09:00:00-06:00'));
  assert.equal(v.event.undoes, target.id);
  assert.equal(valueOf(s, counterById(s, 'pullup'), DAY), 0);
});

test('restore rebuilds totals from ledger events', () => {
  const a = defaultState();
  const events = [];
  for (let i = 0; i < 5; i++) events.push(tap(a, 'squat', 1, o(`2026-11-27T07:00:0${i}-06:00`)).event);
  events.push(undo(a, o('2026-11-27T07:00:09-06:00')).event);
  const b = defaultState();
  rebuildFromEvents(b, events);
  assert.equal(valueOf(b, counterById(b, 'squat'), DAY), 4);
});

test('CSV export has a header and one row per day', () => {
  const s = defaultState();
  tap(s, 'squat', 3, o('2026-11-27T07:00:00-06:00'));
  const lines = daysCsv(s).split('\n');
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^day,DP Breathe,/);
});

test('drag to reorder: moveCounter moves among active counters, archived keep their slots', () => {
  const s = defaultState();
  const ids = s.counters.map((c) => c.id);
  assert.equal(moveCounter(s, ids[0], 2), true);
  assert.deepEqual(s.counters.slice(0, 3).map((c) => c.id), [ids[1], ids[2], ids[0]]);
  assert.equal(moveCounter(s, ids[0], 2), false, 'same place: no change');
  // archive the 2nd slot, then move the last active counter to the top
  s.counters[1].archived = true;
  const archivedId = s.counters[1].id;
  const last = s.counters[s.counters.length - 1].id;
  assert.equal(moveCounter(s, last, 0), true);
  assert.equal(s.counters[0].id, last);
  assert.equal(s.counters.filter((c) => c.archived).length, 1);
  assert.equal(s.counters.length, 18);
  assert.equal(s.counters.findIndex((c) => c.id === archivedId), 1, 'archived counter stays in its slot');
  assert.equal(moveCounter(s, 'nope', 1), false);
});

test('order rides on counter_meta, changes the signature, and Restore puts it back', () => {
  const s = defaultState();
  const ids = s.counters.map((c) => c.id);
  const sig0 = metaSignature(s.counters[0], 0);
  moveCounter(s, ids[0], 3);
  const c = counterById(s, ids[0]);
  assert.notEqual(metaSignature(c, 3), sig0);
  const ev = metaEvent(s, c, at('2026-12-03T06:00:00-06:00'));
  assert.equal(ev.order, 3);
  const events = s.counters.map((x, i) => ({ ...metaEvent(s, x, at('2026-12-03T06:00:00-06:00') + i), app: 'counter' }));
  const fresh = defaultState();
  rebuildFromEvents(fresh, events);
  assert.deepEqual(fresh.counters.map((x) => x.id), s.counters.map((x) => x.id));
  // older events without order leave the order alone
  const plain = defaultState();
  assert.equal(applyOrder(plain, [{ app: 'counter', type: 'counter_meta', counter: ids[0], ms: 1 }]), false);
  assert.deepEqual(plain.counters.map((x) => x.id), ids);
});

test('12-5-26 fix: paradx gets +5/+10/+#, Paradox Breathing removed, nothing else changes', () => {
  // Lorn's phone as it was: paradx teal at 9, no quick row; Paradox Breathing added this morning with a count.
  const old = defaultState();
  delete old.fixes;
  const px = counterById(old, 'paradx');
  px.quick = false; px.color = 'teal';
  old.counters.push(makeCounter({ id: 'paradox-breathing', label: 'Paradox Breathing', color: 'indigo', group: 'Breath', unit: 'breaths', quick: true }));
  old.added = ['paradox-breathing'];
  old.meta['paradox-breathing'] = 'x';
  old.days['2026-12-05'] = { paradx: 9, pushup: 40, 'paradox-breathing': 6 };
  old.days['2026-12-04'] = { paradx: 12, squat: 30 };
  const before = JSON.parse(JSON.stringify(old));
  const s1 = normalize(JSON.parse(JSON.stringify(old)));
  assert.equal(counterById(s1, 'paradox-breathing'), null, 'duplicate gone');
  const p1 = counterById(s1, 'paradx');
  assert.equal(p1.quick, true, '+5 / +10 / +# row');
  assert.deepEqual({ ...p1, quick: false }, before.counters.find((c) => c.id === 'paradx'), 'name, colour, group, everything else unchanged');
  assert.deepEqual(s1.counters.map((c) => c.id), before.counters.filter((c) => c.id !== 'paradox-breathing').map((c) => c.id), 'order unchanged');
  assert.equal(s1.days['2026-12-05'].paradx, 9, 'paradx still at 9');
  assert.equal(s1.days['2026-12-05'].pushup, 40);
  assert.deepEqual(s1.days['2026-12-04'], before.days['2026-12-04']);
  assert.equal(valueOf(s1, p1, '2026-12-05'), 9);
  // runs once: if he later turns the quick row off, it stays off
  p1.quick = false;
  const s2 = normalize(JSON.parse(JSON.stringify(s1)));
  assert.equal(counterById(s2, 'paradx').quick, false);
  // a phone that never got Paradox Breathing (still on v9 data) just gets the paradx fix
  const v9 = defaultState(); delete v9.fixes; delete v9.added; counterById(v9, 'paradx').quick = false;
  const s3 = normalize(JSON.parse(JSON.stringify(v9)));
  assert.equal(s3.counters.length, 18);
  assert.equal(counterById(s3, 'paradx').quick, true);
});
