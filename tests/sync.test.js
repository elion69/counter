import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultState, normalize, tap, undo, reset, valueOf, counterById, metaEvent, metaSignature, mergeEvents } from '../src/counter/model.js';
import { pullSince, staleSettings, takeIn } from '../src/counter/sync.js';

const tz = 'America/Chicago';
const DAY = '2026-12-31';
const T = Date.parse('2026-12-31T12:00:00-06:00');
const at = (s) => ({ now: T + s * 1000, tz });
const val = (s, id) => valueOf(s, counterById(s, id), DAY);
const clone = (x) => JSON.parse(JSON.stringify(x));

test('two devices end up with the same totals, and pulling again changes nothing', () => {
  const phone = defaultState(); const pc = defaultState();
  const pe = [tap(phone, 'jump-squat', 10, at(1)).event, tap(phone, 'jump-squat', 1, at(2)).event];
  const ce = [tap(pc, 'jump-squat', 5, at(3)).event];
  const ledger = clone([...pe, ...ce]);
  assert.equal(mergeEvents(pc, ledger, ce).fresh.length, 2);
  assert.equal(mergeEvents(phone, ledger, pe).fresh.length, 1);
  assert.equal(val(pc, 'jump-squat'), 16); assert.equal(val(phone, 'jump-squat'), 16);
  assert.equal(mergeEvents(pc, ledger, ledger).changed, false);
  assert.equal(val(pc, 'jump-squat'), 16);
});

test('closing the app between counting and saving history does not double count', () => {
  const phone = defaultState(); let pc = defaultState();
  const ev = clone([tap(phone, 'squat', 7, at(1)).event]);
  mergeEvents(pc, ev, []);
  pc = normalize(clone(pc));
  const r = mergeEvents(pc, ev, []); // history write never happened
  assert.equal(val(pc, 'squat'), 7);
  assert.equal(r.fresh.length, 1, 'still handed back so the history gets it');
});

test('undo and reset on the phone carry over; the same tap undone twice counts once', () => {
  const phone = defaultState(); const pc = defaultState();
  const a = tap(phone, 'squat', 10, at(1)).event;
  mergeEvents(pc, clone([a]), []);
  const u = undo(phone, at(2)).event;
  const u2 = { ...clone(u), id: 'other-undo' };
  mergeEvents(pc, clone([a, u, u2]), clone([a]));
  assert.equal(val(pc, 'squat'), 0);
  const b = tap(phone, 'squat', 4, at(3)).event; const r = reset(phone, 'squat', at(4)).event;
  mergeEvents(pc, clone([b, r]), clone([a, u, u2]));
  assert.equal(val(pc, 'squat'), 0); assert.equal(val(phone, 'squat'), 0);
});

test('first connection: ledger settings win over starter settings, taps on both sides are kept', () => {
  const phone = defaultState(); const pc = defaultState();
  Object.assign(counterById(phone, 'wh-rounds'), { step: 30, stepDown: 30, min: 90 });
  counterById(phone, 'dp-breathe').label = 'FI Breath';
  phone.counters.reverse();
  const metas = phone.counters.map((c) => metaEvent(phone, c, T - 9e8));
  const ledger = clone([...metas, tap(phone, 'wh-rounds', 30, at(1)).event]);
  const pcMetas = pc.counters.map((c) => metaEvent(pc, c, T - 1e6)); // newer, but only the starter list
  const pcTap = tap(pc, 'dp-breathe', 5, at(2)).event;
  const local = clone([...pcMetas, pcTap]);
  const stale = staleSettings(ledger, local);
  assert.equal(stale.length, 18);
  const drop = new Set(stale.map((e) => e.id));
  takeIn(pc, ledger, local.filter((e) => !drop.has(e.id)), { now: T });
  assert.equal(counterById(pc, 'wh-rounds').step, 30);
  assert.equal(counterById(pc, 'wh-rounds').min, 90);
  assert.equal(counterById(pc, 'dp-breathe').label, 'FI Breath');
  assert.deepEqual(pc.counters.map((c) => c.id), phone.counters.map((c) => c.id));
  assert.equal(val(pc, 'wh-rounds'), 30); assert.equal(val(pc, 'dp-breathe'), 5);
  pc.counters.forEach((c, i) => assert.equal(pc.meta[c.id], metaSignature(c, i), 'nothing to send back'));
});

test('newest edit wins, older one is ignored, and a new counter appears', () => {
  const a = defaultState(); const b = defaultState();
  counterById(a, 'run').label = 'old name'; const older = clone(metaEvent(a, counterById(a, 'run'), T));
  counterById(b, 'run').label = 'new name'; const mine = clone(metaEvent(b, counterById(b, 'run'), T + 5));
  mergeEvents(b, [older], [mine]);
  assert.equal(counterById(b, 'run').label, 'new name');
  mergeEvents(a, [mine, { ...older, id: 'n', counter: 'mantra', label: 'mantra', step: 108, order: 18 }], [older]);
  assert.equal(counterById(a, 'run').label, 'new name');
  assert.equal(counterById(a, 'mantra').step, 108);
});

test('asks for everything first and once a day, else the last 3 days', () => {
  const s = defaultState();
  assert.equal(pullSince(s, T), 0);
  s.pulledMs = T; s.pulledFullMs = T;
  assert.equal(pullSince(s, T + 60000), T - 3 * 86400000);
  assert.equal(pullSince(s, T + 86400001), 0);
});
