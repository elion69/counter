// sync.js — brings taps and settings from other devices into this one, through the Activity Ledger.
import { mergeEvents } from './model.js';

const DAY_MS = 86400000;

/** How far back to ask: everything at first and once a day, otherwise the last 3 days (covers a phone that was offline). */
export function pullSince(state, now) {
  if (!state.pulledMs || now - state.pulledFullMs > DAY_MS) return 0;
  return Math.max(0, state.pulledMs - 3 * DAY_MS);
}

/**
 * First connection of a device: the ledger's settings win. Settings this device made up while it was on its own
 * (the starter list) must not overwrite the real ones, so they are dropped. Taps are never dropped.
 */
export function staleSettings(ledgerEvents, localEvents) {
  const has = new Set(ledgerEvents.filter((e) => e.app === 'counter' && e.type === 'counter_meta').map((e) => e.counter));
  const inLedger = new Set(ledgerEvents.map((e) => e.id));
  return localEvents.filter((e) => e.app === 'counter' && e.type === 'counter_meta' && has.has(e.counter) && !inLedger.has(e.id));
}

/** Count what arrived. Synchronous on purpose: no tap can land in the middle. */
export function takeIn(state, incoming, local, { now, since = 0 }) {
  const r = mergeEvents(state, incoming, local);
  state.pulledMs = now;
  if (!since) state.pulledFullMs = now;
  return r;
}

/** Remove events from the on-device database (only used for the starter settings above). */
export function forget(ids, dbName = 'activity-log') {
  if (!ids.length) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(dbName);
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const t = db.transaction(['outbox', 'events'], 'readwrite');
      for (const id of ids) { t.objectStore('outbox').delete(id); t.objectStore('events').delete(id); }
      t.oncomplete = () => { db.close(); resolve(); };
      t.onerror = () => { db.close(); reject(t.error); };
    };
  });
}
