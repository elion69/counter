// model.js — counters, today's totals and history, built from events. Pure: no DOM, no storage.
//
// Daily counters: today's value = everything logged on today's activity day (taps, sets, resets).
// Running counters: value = base + every tap ever; a manual reset or set moves `base`, so the
// per-day history of a running counter is pure activity (what the ledger's Daily tab also shows).
import { makeEvent, dayKey, shiftDay, milestones, progress, deviceTz } from '../activity/activity-core.js';

export const STATE_VERSION = 1;
export const COLORS = {
  orange: '#F57C00', blue: '#1E88E5', 'dark gray': '#424242', olive: '#827717', red: '#E53935',
  green: '#2E7D32', purple: '#7B1FA2', teal: '#00897B', pink: '#D81B60', brown: '#6D4C41', indigo: '#3949AB', slate: '#546E7A',
};
export const MET_GREEN = '#2E7D32';
export const UNDO_WINDOW_MS = 10 * 60000;
const RECENT_KEEP_MS = 15 * 60000;

// Lorn's 16 counters, in his order (from the screens; matches the ledger's Config tab), plus run and sprints (11-27-26).
// MT pushup = Mike Tyson push-up.
const START = [
  ['dp-breathe', 'DP Breathe', 'orange', 'Breath', 'breaths', true],
  ['wh-rounds', 'WH ROUNDS', 'blue', 'Breath', 'rounds', false],
  ['fx', 'fx', 'dark gray', 'Other', 'reps', false],
  ['paradx', 'paradx', 'dark gray', 'Other', 'reps', true], // +5 / +10 / +# (12-5-26)
  ['full-challice', 'full challice', 'olive', 'Breath', 'holds', false],
  ['empty-challice', 'empty challice', 'orange', 'Breath', 'holds', false],
  ['fi-fo', 'FI FO', 'olive', 'Breath', 'breaths', false],
  ['mt-pushup', 'MT pushup', 'dark gray', 'Strength', 'reps', false],
  ['pullup', 'pullup', 'dark gray', 'Strength', 'reps', false],
  ['pushup', 'pushup', 'dark gray', 'Strength', 'reps', true],
  ['burpee', 'burpee', 'dark gray', 'Strength', 'reps', true],
  ['plank-1m', 'plank 1m', 'dark gray', 'Strength', 'minutes', false],
  ['hang', 'hang', 'dark gray', 'Strength', 'hangs', false],
  ['wall-sit-1m', 'WALL SIT 1m', 'blue', 'Strength', 'minutes', false],
  ['squat', 'squat', 'dark gray', 'Strength', 'reps', true],
  ['jump-squat', 'jump squat', 'red', 'Strength', 'reps', true],
  ['run', 'run', 'teal', 'Cardio', 'minutes', true],      // runtime: one tap = one minute
  ['sprints', 'sprints', 'purple', 'Cardio', 'reps', false],
];

// Counters added after the app was first installed. A phone that already has saved counters
// gets each of these once, at the end of its list (drag to move it). Deleting one later sticks.
// (Paradox Breathing was added here on 12-5-26 by mistake and taken back out; see FIXES.)
const ADDED_LATER = [];

// One-time fixes to a phone's saved counters, each run once. They change only what they name:
// no counts, names, colours, groups or order are touched.
const FIXES = [
  // Lorn 12-5-26: his existing paradx gets the +5 / +10 / +# row.
  ['paradx-quick', (state) => {
    for (const c of state.counters) if (c.id === 'paradx' || c.label.trim().toLowerCase() === 'paradx') c.quick = true;
  }],
  // Lorn 12-5-26: remove the separate Paradox Breathing counter added by mistake that morning.
  ['drop-paradox-breathing', (state) => {
    state.counters = state.counters.filter((c) => c.id !== 'paradox-breathing');
    delete state.meta['paradox-breathing'];
  }],
];


export function makeCounter(fields = {}) {
  return {
    id: fields.id || slug(fields.label || 'counter'),
    label: fields.label || 'Counter',
    color: fields.color || 'dark gray',
    step: Number(fields.step) || 1,           // increase by
    stepDown: Number(fields.stepDown) || Number(fields.step) || 1, // decrease by
    min: Number(fields.min) || 0,
    minDays: fields.minDays || 'all', // all | weekdays | weekends
    quick: !!fields.quick,
    every: fields.every == null ? 10 : Number(fields.every) || 0,
    kind: fields.kind === 'running' ? 'running' : 'daily',
    unit: fields.unit || 'reps',
    group: fields.group || 'Other',
    calendar: fields.calendar !== false,
    resetTo: Number(fields.resetTo) || 0,
    allowNegative: !!fields.allowNegative,
    archived: !!fields.archived,
    base: Number(fields.base) || 0,
    lastResetMs: fields.lastResetMs || null,
  };
}

export function slug(text) {
  return String(text).toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'counter';
}

export function uniqueId(state, label) {
  const base = slug(label);
  let id = base;
  let n = 2;
  while (state.counters.some((c) => c.id === id)) id = `${base}-${n++}`;
  return id;
}

export const DEFAULT_SETTINGS = {
  click: false, vibrate: true, speak: false, speakName: false, awake: false, volumeKeys: false, // Lorn's six, as today
  buzzTarget: true, greenFlip: true, defaultEvery: 10,
  resetHour: 0,
  theme: 'dark', // dark | light | system
  tray: true, // "Counter open" in the Android notification bar while it's in the background
};

export function defaultState() {
  return {
    v: STATE_VERSION,
    counters: START.map(([id, label, color, group, unit, quick]) => makeCounter({ id, label, color, group, unit, quick })),
    settings: { ...DEFAULT_SETTINGS },
    days: {},      // day -> { counterId: total }
    recent: [],    // this device's events from the last 15 minutes (for Undo)
    voided: [],    // ids undone, recent
    meta: {},      // counterId -> signature last sent to the ledger as counter_meta
    added: [...ADDED_LATER], // later counters this phone has already been given
    fixes: FIXES.map(([id]) => id), // one-time fixes already applied (a new install starts fixed)
    pulledMs: 0,     // last time taps from other devices were fetched from the ledger
    pulledFullMs: 0, // last time the whole ledger was fetched (once a day, for late arrivals)
    merged: [],      // ids already counted here but not yet confirmed in this device's history
  };
}

function applyFixes(state) {
  const done = new Set(state.fixes);
  for (const [id, fix] of FIXES) {
    if (done.has(id)) continue;
    fix(state);
    state.fixes.push(id);
  }
  return state;
}

function addLaterCounters(state) {
  const have = new Set(state.added);
  for (const id of ADDED_LATER) {
    if (have.has(id)) continue;
    state.added.push(id);
    const row = START.find((r) => r[0] === id);
    const taken = state.counters.some((c) => c.id === id || c.label.trim().toLowerCase() === row[1].toLowerCase());
    if (!taken) {
      const [, label, color, group, unit, quick] = row;
      state.counters.push(makeCounter({ id, label, color, group, unit, quick }));
    }
  }
  return state;
}

export function normalize(raw) {
  const d = defaultState();
  if (!raw || raw.v !== STATE_VERSION || !Array.isArray(raw.counters)) return d;
  return applyFixes(addLaterCounters({
    v: STATE_VERSION,
    counters: raw.counters.map(makeCounter),
    settings: { ...DEFAULT_SETTINGS, ...(raw.settings || {}) },
    days: raw.days && typeof raw.days === 'object' ? raw.days : {},
    recent: Array.isArray(raw.recent) ? raw.recent : [],
    voided: Array.isArray(raw.voided) ? raw.voided : [],
    meta: raw.meta && typeof raw.meta === 'object' ? raw.meta : {},
    added: Array.isArray(raw.added) ? raw.added : [],
    fixes: Array.isArray(raw.fixes) ? raw.fixes : [],
    pulledMs: Number(raw.pulledMs) || 0,
    pulledFullMs: Number(raw.pulledFullMs) || 0,
    merged: Array.isArray(raw.merged) ? raw.merged : [],
  }));
}

export function opts(state, extra = {}) {
  return { tz: extra.tz || deviceTz(), resetHour: Number(state.settings.resetHour) || 0, ...extra };
}

export function today(state, now = Date.now(), tz) {
  return dayKey(now, opts(state, tz ? { tz } : {}));
}

export function counterById(state, id) {
  return state.counters.find((c) => c.id === id) || null;
}

export function dayTotal(state, id, day) {
  return (state.days[day] && state.days[day][id]) || 0;
}

/** What the pill shows. */
export function valueOf(state, c, day) {
  if (c.kind === 'running') {
    let sum = c.base;
    for (const d of Object.keys(state.days)) sum += state.days[d][c.id] || 0;
    return sum;
  }
  return dayTotal(state, c.id, day);
}

function weekday(day) {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 Sun ... 6 Sat
}

/** The minimum that applies to a counter on a day (0 = none that day). */
export function minFor(c, day) {
  if (!c.min) return 0;
  const wd = weekday(day);
  if (c.minDays === 'weekdays' && (wd === 0 || wd === 6)) return 0;
  if (c.minDays === 'weekends' && wd > 0 && wd < 6) return 0;
  return c.min;
}

/** Progress for the pill: for running counters the minimum is about today's taps. */
export function progressOf(state, c, day) {
  const done = c.kind === 'running' ? dayTotal(state, c.id, day) : valueOf(state, c, day);
  return progress(done, minFor(c, day));
}

function addTo(state, day, id, delta) {
  if (!state.days[day]) state.days[day] = {};
  state.days[day][id] = (state.days[day][id] || 0) + delta;
}

/** Apply one event's effect. Undo needs its target (from `recent` or passed in). */
export function applyEvent(state, e, target = null) {
  if (e.type === 'undo') {
    const t = target || state.recent.find((r) => r.id === e.undoes);
    if (!t || state.voided.includes(t.id)) return;
    state.voided.push(t.id);
    applyDelta(state, t, -(Number(t.delta) || 0));
    return;
  }
  if (e.type === 'count' || e.type === 'set' || e.type === 'reset') applyDelta(state, e, Number(e.delta) || 0);
}

function applyDelta(state, e, delta) {
  const c = counterById(state, e.counter);
  if (c && c.kind === 'running' && (e.type === 'set' || e.type === 'reset')) c.base += delta;
  else addTo(state, e.day, e.counter, delta);
}

function remember(state, e, now) {
  state.recent.push(e);
  state.recent = state.recent.filter((r) => now - r.ms <= RECENT_KEEP_MS).slice(-300);
  const keep = new Set(state.recent.map((r) => r.id));
  state.voided = state.voided.filter((id) => keep.has(id));
}

function build(state, fields, now, extra) {
  return makeEvent({ app: 'counter', ...fields }, opts(state, { now, ...extra }));
}

/**
 * +1 / −1 / +5 / +10. Returns { event, before, after, buzz: [...] } or null when refused (− at 0).
 */
export function tap(state, id, delta, { source = 'tap', now = Date.now(), tz, eventId } = {}) {
  const c = counterById(state, id);
  if (!c) return null;
  const day = today(state, now, tz);
  const before = valueOf(state, c, day);
  if (delta < 0 && !c.allowNegative && before + delta < 0) return null;
  const pBefore = progressOf(state, c, day).value;
  const event = build(state, { type: 'count', counter: c.id, label: c.label, delta, after: before + delta, source }, now, { tz, id: eventId });
  applyEvent(state, event);
  remember(state, event, now);
  const after = valueOf(state, c, day);
  const pAfter = progressOf(state, c, day).value;
  const buzz = milestones(pBefore, pAfter, { min: minFor(c, day) });
  for (const m of milestones(before, after, { every: c.every })) buzz.push(m);
  return { event, before, after, buzz, counter: c };
}

/** Undo the newest active tap from the last 10 minutes. Returns { event, target, counter } or null. */
export function undo(state, { now = Date.now(), tz, eventId } = {}) {
  const voided = new Set(state.voided);
  let target = null;
  for (const e of state.recent) {
    if (e.type !== 'count' && e.type !== 'set' && e.type !== 'reset') continue;
    if (voided.has(e.id) || now - e.ms > UNDO_WINDOW_MS) continue;
    if (!target || e.ms > target.ms) target = e;
  }
  if (!target) return null;
  return voidEvent(state, target, { now, tz, eventId });
}

/** Undo one specific earlier event (History > Timeline > Void this tap). */
export function voidEvent(state, target, { now = Date.now(), tz, eventId } = {}) {
  if (state.voided.includes(target.id)) return null;
  const c = counterById(state, target.counter);
  const event = build(state, { type: 'undo', counter: target.counter, label: target.label, undoes: target.id, delta: -(Number(target.delta) || 0) }, now, { tz, id: eventId });
  applyEvent(state, event, target);
  remember(state, event, now);
  if (!state.recent.some((r) => r.id === target.id)) state.voided.push(target.id);
  return { event, target, counter: c };
}

/** Manual reset to the counter's reset value. Stored as a change so Undo restores it exactly. */
export function reset(state, id, { now = Date.now(), tz, eventId } = {}) {
  const c = counterById(state, id);
  if (!c) return null;
  const day = today(state, now, tz);
  const before = valueOf(state, c, day);
  const delta = c.resetTo - before;
  const event = build(state, { type: 'reset', counter: c.id, label: c.label, delta, after: c.resetTo, source: 'reset' }, now, { tz, id: eventId });
  applyEvent(state, event);
  remember(state, event, now);
  c.lastResetMs = now;
  return { event, before, after: c.resetTo, counter: c };
}

/** Type a number (opening balance, correction). Optional `day` adds to a past day (marked manual). */
export function setCount(state, id, value, { now = Date.now(), tz, day, eventId } = {}) {
  const c = counterById(state, id);
  if (!c) return null;
  const target = Math.round(Number(value));
  if (!Number.isFinite(target)) return null;
  const onDay = today(state, now, tz);
  if (day && day !== onDay) {
    // "Add to a past day": a count of `value` dated that day.
    const event = build(state, { type: 'count', counter: c.id, label: c.label, delta: target, source: 'manual' }, now, { tz, id: eventId });
    event.day = day;
    applyEvent(state, event);
    remember(state, event, now);
    return { event, counter: c };
  }
  const before = valueOf(state, c, onDay);
  if (target === before) return null;
  const event = build(state, { type: 'set', counter: c.id, label: c.label, delta: target - before, after: target, source: 'manual' }, now, { tz, id: eventId });
  applyEvent(state, event);
  remember(state, event, now);
  return { event, counter: c };
}

/** Events from the ledger (restore): rebuild the day totals from scratch. */
export function rebuildFromEvents(state, events) {
  state.days = {};
  for (const c of state.counters) c.base = 0;
  const all = events.filter((e) => e.app === 'counter').sort((a, b) => a.ms - b.ms);
  const byId = new Map(all.map((e) => [e.id, e]));
  const voided = new Set();
  for (const e of all) if (e.type === 'undo' && e.undoes) voided.add(e.undoes);
  for (const e of all) {
    if (e.type === 'undo' || voided.has(e.id)) continue;
    applyEvent(state, e);
  }
  state.voided = [];
  applyOrder(state, all);
  return byId.size;
}

// counter_meta field -> counter field, for settings that arrive from another device.
const META_FIELDS = {
  label: 'label', group: 'group', minimum: 'min', min_days: 'minDays', unit: 'unit', color: 'color', kind: 'kind',
  calendar: 'calendar', archived: 'archived',
  step: 'step', step_down: 'stepDown', quick: 'quick', every: 'every', reset_to: 'resetTo', allow_negative: 'allowNegative',
};

// Counters Lorn removed that the ledger still remembers (see FIXES): never bring them back.
const REMOVED = new Set(['paradox-breathing']);

function newestMeta(events) {
  const out = new Map();
  for (const e of events) {
    if (e.app !== 'counter' || e.type !== 'counter_meta' || !e.counter || REMOVED.has(e.counter)) continue;
    const prev = out.get(e.counter);
    if (!prev || e.ms >= prev.ms) out.set(e.counter, e);
  }
  return out;
}

/**
 * Add what other devices logged. `incoming` comes from the ledger, `known` is every event already in this
 * device's history. Only unseen events are applied, each exactly once, so nothing here is recounted or lost.
 * Settings: the newest edit of a counter wins. Returns { fresh, changed }: save `fresh` to the history after.
 */
export function mergeEvents(state, incoming, known) {
  const knownIds = new Set(known.map((e) => e.id));
  const pending = state.merged.filter((id) => !knownIds.has(id));
  const skip = new Set(pending);
  const seen = new Set();
  const unseen = incoming
    .filter((e) => e && e.id && e.app === 'counter' && !knownIds.has(e.id) && !seen.has(e.id) && seen.add(e.id))
    .sort((a, b) => a.ms - b.ms);
  const fresh = unseen.filter((e) => !skip.has(e.id));

  // Settings first, so running/daily is right before any count is applied.
  const all = [...known, ...unseen];
  const localMeta = newestMeta(known);
  const adopted = [...newestMeta(fresh)].filter(([id, m]) => !localMeta.has(id) || m.ms > localMeta.get(id).ms);
  if (adopted.length) {
    const inStep = new Set(state.counters.filter((c, i) => state.meta[c.id] === metaSignature(c, i)).map((c) => c.id));
    for (const [id, m] of adopted) {
      let c = counterById(state, id);
      if (!c) { c = makeCounter({ id, label: m.label }); state.counters.push(c); }
      for (const [from, to] of Object.entries(META_FIELDS)) if (m[from] !== undefined) c[to] = m[from];
      Object.assign(c, makeCounter(c));
      inStep.add(id);
    }
    applyOrder(state, all);
    // What just arrived is already in the ledger: don't send it back.
    state.counters.forEach((c, i) => { if (inStep.has(c.id)) state.meta[c.id] = metaSignature(c, i); });
  }

  const byId = new Map(all.map((e) => [e.id, e]));
  const undone = new Set(known.filter((e) => e.type === 'undo').map((e) => e.undoes));
  for (const e of unseen) if (skip.has(e.id) && e.type === 'undo') undone.add(e.undoes);
  for (const e of fresh) {
    if (e.type === 'undo') {
      if (!e.undoes || undone.has(e.undoes)) continue; // both devices undid the same tap: once is enough
      undone.add(e.undoes);
      const t = byId.get(e.undoes) || { type: 'count', counter: e.counter, day: e.day, delta: -(Number(e.delta) || 0) };
      applyDelta(state, t, -(Number(t.delta) || 0));
      if (state.recent.some((r) => r.id === e.undoes) && !state.voided.includes(e.undoes)) state.voided.push(e.undoes);
    } else if (e.type === 'count' || e.type === 'set' || e.type === 'reset') {
      applyDelta(state, e, Number(e.delta) || 0);
    }
  }
  state.merged = [...pending, ...fresh.map((e) => e.id)];
  return { fresh: unseen, changed: fresh.length > 0 };
}

/** The status line: "4 of 6 minimums". */
export function minimumsToday(state, day) {
  let have = 0;
  let met = 0;
  for (const c of state.counters) {
    if (c.archived || !minFor(c, day)) continue;
    have += 1;
    if (progressOf(state, c, day).met) met += 1;
  }
  return { have, met };
}

/** History > Days: newest first. */
export function dayList(state, { limit = 60 } = {}) {
  return Object.keys(state.days).sort().reverse().slice(0, limit).map((day) => ({
    day,
    rows: state.counters
      .filter((c) => !c.archived && ((state.days[day] || {})[c.id] || minFor(c, day)))
      .map((c) => {
        const total = dayTotal(state, c.id, day);
        const min = minFor(c, day);
        return { id: c.id, label: c.label, total, min, met: min ? total >= min : null };
      }),
  }));
}

/** History for one counter: last `n` days of activity, averages, best, streak of minimums met. */
export function counterStats(state, id, day, n = 30) {
  const c = counterById(state, id);
  const series = [];
  for (let i = n - 1; i >= 0; i -= 1) {
    const d = shiftDay(day, -i);
    series.push({ day: d, total: dayTotal(state, id, d), min: c ? minFor(c, d) : 0 });
  }
  const avg = (k) => {
    const s = series.slice(-k);
    return Math.round((s.reduce((a, b) => a + b.total, 0) / k) * 10) / 10;
  };
  let all = 0;
  let best = null;
  for (const d of Object.keys(state.days)) {
    const t = state.days[d][id] || 0;
    all += t;
    if (t > 0 && (!best || t > best.total)) best = { day: d, total: t };
  }
  // Streak: today counts if already met; days without a minimum are skipped.
  let streak = 0;
  if (c && c.min) {
    let d = day;
    const todayMin = minFor(c, d);
    if (todayMin && dayTotal(state, id, d) < todayMin) d = shiftDay(d, -1);
    for (let i = 0; i < 3660; i += 1) {
      const m = minFor(c, d);
      if (m) {
        if (dayTotal(state, id, d) >= m) streak += 1;
        else break;
      }
      d = shiftDay(d, -1);
      if (d < '2026-01-01') break;
    }
  }
  return { series, avg7: avg(7), avg30: avg(Math.min(30, n)), best, all, streak };
}

/** The counter settings the ledger keeps in its Config tab. */
export function metaEvent(state, c, now = Date.now()) {
  return build(state, {
    type: 'counter_meta', counter: c.id, label: c.label, source: 'edit',
    group: c.group, minimum: c.min, min_days: c.minDays, unit: c.unit, color: c.color, kind: c.kind,
    calendar: c.calendar, archived: c.archived, order: state.counters.indexOf(c),
    step: c.step, step_down: c.stepDown, quick: c.quick, every: c.every, reset_to: c.resetTo, allow_negative: c.allowNegative,
  }, now);
}

export function metaSignature(c, order) {
  return JSON.stringify([c.label, c.group, c.min, c.minDays, c.unit, c.color, c.kind, c.calendar, c.archived, order,
    c.step, c.stepDown, c.quick, c.every, c.resetTo, c.allowNegative]);
}

/**
 * Move a counter to a new place in the list (drag to reorder, 12-3-26).
 * `toIndex` counts active counters only, as the list shows them; archived ones keep their slots.
 * Returns true when the order changed.
 */
export function moveCounter(state, id, toIndex) {
  const active = state.counters.filter((c) => !c.archived);
  const from = active.findIndex((c) => c.id === id);
  if (from < 0) return false;
  const to = Math.max(0, Math.min(active.length - 1, Math.round(Number(toIndex) || 0)));
  if (to === from) return false;
  const [moved] = active.splice(from, 1);
  active.splice(to, 0, moved);
  let k = 0;
  state.counters = state.counters.map((c) => (c.archived ? c : active[k++]));
  return true;
}

/** Put counters in the order their newest counter_meta events carry (Restore from ledger, other phones). */
export function applyOrder(state, events) {
  const latest = new Map();
  for (const e of events) {
    if (e.app !== 'counter' || e.type !== 'counter_meta' || !Number.isFinite(Number(e.order)) || e.order === '' || e.order == null) continue;
    const prev = latest.get(e.counter);
    if (!prev || e.ms >= prev.ms) latest.set(e.counter, e);
  }
  if (!latest.size) return false;
  const pos = new Map(state.counters.map((c, i) => [c.id, i]));
  const key = (c) => (latest.has(c.id) ? Number(latest.get(c.id).order) : pos.get(c.id));
  const before = state.counters.map((c) => c.id).join('|');
  state.counters = [...state.counters].sort((a, b) => key(a) - key(b) || pos.get(a.id) - pos.get(b.id));
  return state.counters.map((c) => c.id).join('|') !== before;
}

/** CSV of every counter's daily totals. */
export function daysCsv(state) {
  const cs = state.counters;
  const head = ['day', ...cs.map((c) => c.label)];
  const rows = Object.keys(state.days).sort().map((d) => [d, ...cs.map((c) => (state.days[d] || {})[c.id] || 0)]);
  return [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\n');
}

export function eventsCsv(events) {
  const cols = ['at', 'day', 'type', 'counter', 'label', 'delta', 'after', 'source', 'undoes', 'id'];
  return [cols.join(','), ...events.sort((a, b) => a.ms - b.ms).map((e) => cols.map((k) => csvCell(e[k] == null ? '' : e[k])).join(','))].join('\n');
}

function csvCell(v) {
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
