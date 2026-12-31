// app.js — the Counter screens: list, focus view, edit sheet, history, settings.
import {
  defaultState, normalize, makeCounter, uniqueId, today, valueOf, minFor, progressOf, tap, undo, voidEvent,
  reset, setCount, minimumsToday, dayList, counterStats, metaEvent, metaSignature, moveCounter as moveCounterTo, counterById, daysCsv, eventsCsv,
  rebuildFromEvents, COLORS, MET_GREEN,
} from './model.js';
import { pullSince, staleSettings, takeIn, forget } from './sync.js';
import { acceptTap, shiftDay, encodeSetup, decodeSetup } from '../activity/activity-core.js';
import { createOutbox, idbStore, startFlushing, getLedger, setLedgerFromCode, clearLedger, syncStatus } from '../activity/outbox.js';
import { createFeedback } from './feedback.js';
import { createTray } from '../tray.js';

const STATE_KEY = 'counter.state.v1';
const UNSAVED_KEY = 'counter.unsaved.v1';
const VERSION = '1.1.0';

const I = {
  history: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M13 3a9 9 0 0 0-9 9H1l4 4 4-4H6a7 7 0 1 1 2.05 4.95l-1.41 1.41A9 9 0 1 0 13 3zm-1 5v5l4.25 2.52.77-1.28-3.52-2.09V8z"/></svg>',
  gear: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M19.14 12.94a7.07 7.07 0 0 0 0-1.88l2.03-1.58a.5.5 0 0 0 .12-.61l-1.92-3.32a.5.5 0 0 0-.6-.22l-2.39.96a7 7 0 0 0-1.63-.94l-.36-2.54a.5.5 0 0 0-.5-.42h-3.84a.5.5 0 0 0-.49.42l-.36 2.54c-.59.24-1.13.56-1.63.94l-2.39-.96a.5.5 0 0 0-.6.22L2.66 8.87a.5.5 0 0 0 .12.61l2.03 1.58a7.07 7.07 0 0 0 0 1.88l-2.03 1.58a.5.5 0 0 0-.12.61l1.92 3.32c.13.22.39.3.6.22l2.39-.96c.5.38 1.04.7 1.63.94l.36 2.54c.05.24.25.42.49.42h3.84c.25 0 .45-.18.49-.42l.36-2.54c.59-.24 1.13-.56 1.63-.94l2.39.96c.22.08.47 0 .6-.22l1.92-3.32a.5.5 0 0 0-.12-.61zM12 15.6a3.6 3.6 0 1 1 0-7.2 3.6 3.6 0 0 1 0 7.2z"/></svg>',
  more: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M12 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm0 2a2 2 0 1 0 0 4 2 2 0 0 0 0-4zm0 6a2 2 0 1 0 0 4 2 2 0 0 0 0-4z"/></svg>',
  back: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20z"/></svg>',
  reset: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M12 5V1L7 6l5 5V7a6 6 0 1 1-6 6H4a8 8 0 1 0 8-8z"/></svg>',
  plus: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6z"/></svg>',
  minus: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M19 13H5v-2h14z"/></svg>',
  close: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>',
  check: '✓',
};

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const hex = (name) => COLORS[name] || name || COLORS['dark gray'];

function loadState() {
  try { return normalize(JSON.parse(localStorage.getItem(STATE_KEY))); } catch (e) { return defaultState(); }
}

export function mountCounter(root) {
  let state = loadState();
  const store = idbStore();
  let waiting = 0;
  const outbox = createOutbox({ store, onStatus: (r) => { waiting = r.waiting; renderStatus(); } });
  const flusher = startFlushing(outbox);
  const fb = createFeedback(() => state.settings);
  const lastTap = new Map();
  let focusId = null;
  let tapsLocked = false;
  let undoTimer = null;
  let toastTimer = null;
  let shownDay = today(state);
  let askedPersist = false;

  // ---------- persistence ----------
  let lastRaw = null;
  function save() {
    try { lastRaw = JSON.stringify(state); localStorage.setItem(STATE_KEY, lastRaw); } catch (e) { toast('Phone storage is full: taps may not be kept.'); }
  }
  /** Counter can be open twice on a computer (app window + browser tab): pick up what the other one saved. */
  function refreshState() {
    let raw = null;
    try { raw = localStorage.getItem(STATE_KEY); } catch (e) { return false; }
    if (!raw || raw === lastRaw) return false;
    lastRaw = raw;
    state = loadState();
    return true;
  }
  function showAll() {
    if (hold) return; // a card is being held or dragged; the next refresh shows it
    renderList();
    if (focusId) { if (counterById(state, focusId)) renderFocus(); else closeFocus(); }
  }
  addEventListener('storage', (ev) => { if (ev.key === STATE_KEY && refreshState()) showAll(); });

  // ---------- other devices ----------
  let pulling = null;
  let pullTriedAt = 0;
  /** Fetch taps other devices logged and add them here. Returns { ok, added, error? }. */
  function pull({ force = false } = {}) {
    if (!getLedger()) return Promise.resolve({ ok: false, error: 'not_connected' });
    if (pulling) return pulling;
    if (!force && Date.now() - pullTriedAt < 10000) return Promise.resolve({ ok: true, added: 0 });
    pullTriedAt = Date.now();
    const work = async () => {
      refreshState();
      const now = Date.now();
      const since = pullSince(state, now);
      const r = await outbox.since(since, 'counter');
      if (!r || !r.ok) return { ok: false, error: (r && r.error) || 'no answer' };
      const local = await store.everything();
      refreshState();
      const m = takeIn(state, r.events || [], [...local, ...unsaved()], { now, since });
      save();
      if (m.fresh.length) await store.putHistory(m.fresh);
      if (m.changed) showAll(); else renderStatus();
      return { ok: true, added: m.fresh.length };
    };
    pulling = (navigator.locks ? navigator.locks.request('counter-pull', work) : work())
      .catch((e) => ({ ok: false, error: String(e) }))
      .finally(() => { pulling = null; });
    return pulling;
  }
  async function pullThenShareSettings(o) {
    const r = await pull(o);
    if (r.ok) syncMeta(); // only after hearing from the others, so an old copy never overwrites a newer edit
    return r;
  }

  /** First connection: read the ledger with the pasted code, take its settings, then keep the code. */
  async function connect(code) {
    const candidate = decodeSetup(code);
    const r = await createOutbox({ store, getLedger: () => candidate }).since(0, 'counter');
    if (!r || !r.ok) throw new Error(`Not connected. The ledger said: ${(r && r.error) || 'no answer'}`);
    const local = await store.everything();
    const stale = new Set(staleSettings(r.events, local).map((e) => e.id));
    await forget([...stale]);
    refreshState();
    setUnsaved(unsaved().filter((e) => !stale.has(e.id)));
    state.meta = {};
    const m = takeIn(state, r.events, [...local.filter((e) => !stale.has(e.id)), ...unsaved()], { now: Date.now() });
    save();
    await store.putHistory(m.fresh);
    setLedgerFromCode(code);
    syncMeta(); // sends only counters the ledger has never heard of
    await outbox.flush({ force: true });
    showAll();
    return m.fresh.length;
  }

  function unsaved() {
    try { return JSON.parse(localStorage.getItem(UNSAVED_KEY)) || []; } catch (e) { return []; }
  }
  function setUnsaved(list) {
    try { localStorage.setItem(UNSAVED_KEY, JSON.stringify(list)); } catch (e) { /* full */ }
  }
  /** Every event: localStorage first (synchronous), then IndexedDB, then the send timer. */
  function record(event) {
    setUnsaved([...unsaved(), event]);
    save();
    store.put(event).then(() => {
      setUnsaved(unsaved().filter((e) => e.id !== event.id));
      waiting += 1;
      renderStatus();
      flusher.afterTap();
    }).catch(() => toast('Could not save to the phone database; will retry.'));
  }
  async function retryUnsaved() {
    for (const e of unsaved()) {
      try { await store.put(e); setUnsaved(unsaved().filter((x) => x.id !== e.id)); } catch (err) { return; }
    }
    waiting = await outbox.waiting().catch(() => waiting);
    renderStatus();
  }
  function persistOnce() {
    if (askedPersist) return;
    askedPersist = true;
    try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch (e) { /* ignore */ }
  }
  /** Tell the ledger about counter settings that changed (Config tab). */
  function syncMeta() {
    if (!getLedger()) return; // on its own: nothing to tell, and nothing to overwrite later
    let changed = false;
    for (const [i, c] of state.counters.entries()) {
      const sig = metaSignature(c, i);
      if (state.meta[c.id] === sig) continue;
      state.meta[c.id] = sig;
      record(metaEvent(state, c));
      changed = true;
    }
    if (changed) save();
  }

  // ---------- theme ----------
  function applyTheme() {
    const t = state.settings.theme;
    const light = t === 'light' || (t === 'system' && matchMedia('(prefers-color-scheme: light)').matches);
    document.documentElement.dataset.theme = light ? 'light' : 'dark';
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = light ? '#ffffff' : '#000000';
  }
  matchMedia('(prefers-color-scheme: light)').addEventListener?.('change', applyTheme);

  // ---------- shell ----------
  root.innerHTML = `
    <div class="ct-app">
      <header class="ct-top">
        <h1>Active counters</h1>
        <div class="ct-actions">
          <button class="ct-icon" data-act="reset-all" aria-label="Reset all counters">${I.reset}</button>
          <button class="ct-icon" data-act="history" aria-label="History">${I.history}</button>
          <button class="ct-icon" data-act="settings" aria-label="Settings">${I.gear}</button>
          <button class="ct-icon" data-act="menu" aria-label="More">${I.more}</button>
        </div>
      </header>
      <button class="ct-status" data-act="sync" aria-live="polite"></button>
      <main class="ct-list" data-testid="list"></main>
      <div class="ct-menu" hidden>
        <button data-act="add">Add counter</button>
        <button data-act="export-days">Export daily totals (CSV)</button>
        <button data-act="export-events">Export every tap (CSV)</button>
        <button data-act="about">About</button>
      </div>
      <div class="ct-undo" hidden><span></span><button data-act="undo">UNDO</button></div>
      <div class="ct-toast" role="status"></div>
      <section class="ct-focus" hidden></section>
      <section class="ct-page ct-history" hidden></section>
      <div class="ct-backdrop" hidden><div class="ct-sheet"></div></div>
    </div>`;
  const $ = (sel) => root.querySelector(sel);
  const listEl = $('.ct-list');
  const statusEl = $('.ct-status');
  const focusEl = $('.ct-focus');
  const historyEl = $('.ct-history');
  const backdrop = $('.ct-backdrop');
  const sheet = $('.ct-sheet');
  const menu = $('.ct-menu');
  const undoBar = $('.ct-undo');
  const toastEl = $('.ct-toast');

  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add('is-on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('is-on'), 2600);
  }

  // ---------- main list ----------
  function pillHtml(c, day) {
    const value = valueOf(state, c, day);
    const p = progressOf(state, c, day);
    const met = p.met && state.settings.greenFlip;
    const own = hex(c.color);
    const bg = met ? (own.toUpperCase() === MET_GREEN ? '#43A047' : MET_GREEN) : own;
    const minText = p.min ? `<span class="ct-min"> / ${p.min}${p.met ? ` ${I.check}` : ''}</span>` : '';
    return `
      <div class="ct-pill${met ? ' is-met' : ''}${own.toUpperCase() === MET_GREEN && met ? ' is-met-green' : ''}" data-id="${esc(c.id)}" style="--pill:${bg}">
        <button class="ct-circle" data-act="minus" aria-label="Minus ${c.stepDown} ${esc(c.label)}">${I.minus}</button>
        <button class="ct-mid" data-act="open" aria-label="Open ${esc(c.label)}">
          <span class="ct-label">${esc(c.label)}</span>
          <span class="ct-count"><b>${value}</b>${minText}</span>
        </button>
        <button class="ct-circle" data-act="plus" aria-label="Plus ${c.step} ${esc(c.label)}">${I.plus}</button>
        ${c.quick ? `<div class="ct-quick"><button data-act="q5">+5</button><button data-act="q10">+10</button><button data-act="qtype" aria-label="Type an amount for ${esc(c.label)}">+ #</button></div>` : ''}
        ${p.min ? `<i class="ct-fill" style="width:${Math.round(p.pct * 100)}%"></i>` : ''}
      </div>`;
  }

  // ---------- notification bar ----------
  // While Counter sits open in the background, one quiet line in the pull-down tray says so,
  // with the counter you're on and today's count. Tap it to come back.
  const tray = createTray({ tag: 'counter', icon: './icons/counter-icon-v2-192.png' });
  function updateTray() {
    if (!state.settings.tray || !tray.allowed()) { tray.clear(); return; }
    if (document.visibilityState !== 'hidden') { tray.clear(); return; }
    const c = focusId ? state.counters.find((x) => x.id === focusId) : null;
    if (c) {
      const day = today(state);
      const p = progressOf(state, c, day);
      tray.show('Counter · open', `${c.label}: ${valueOf(state, c, day)}${p.min ? ` of ${p.min}` : ''} today · tap to come back`);
    } else {
      tray.show('Counter', 'Open · tap to come back');
    }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') tray.reset();
    updateTray();
  });
  window.addEventListener('pagehide', () => tray.clear());
  // Ask once, on the first tap anywhere, so the tray line can show later.
  root.addEventListener('pointerdown', () => {
    if (state.settings.tray && tray.permission === 'default') tray.ask();
  }, { once: true });

  function renderList() {
    const day = today(state);
    const active = state.counters.filter((c) => !c.archived);
    listEl.innerHTML = (active.length ? active.map((c) => pillHtml(c, day)).join('') : '<p class="ct-empty">No counters yet. Tap + to add one.</p>')
      + `<div class="ct-addrow"><button class="ct-fab" data-act="add" aria-label="Add counter">${I.plus}</button></div>`;
    renderStatus();
  }

  function updatePill(id) {
    const c = counterById(state, id);
    const el = listEl.querySelector(`.ct-pill[data-id="${CSS.escape(id)}"]`);
    if (!c || !el) return renderList();
    const tmp = document.createElement('div');
    tmp.innerHTML = pillHtml(c, today(state)).trim();
    el.replaceWith(tmp.firstElementChild);
    renderStatus();
  }

  function renderStatus() {
    const day = today(state);
    const d = new Date();
    const date = d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
    const m = minimumsToday(state, day);
    const syncedMs = Math.max(Number(syncStatus().lastOkMs) || 0, state.pulledMs || 0);
    const parts = [date];
    if (m.have) parts.push(`${m.met} of ${m.have} minimums`);
    const ledger = getLedger();
    const s = syncStatus();
    let sync;
    let tone = '';
    if (!ledger) { sync = waiting ? `${waiting} saved on this device · ledger not connected` : 'Ledger not connected'; tone = 'muted'; }
    else if (s.lastError === 'bad_key') { sync = 'Ledger refused: check setup'; tone = 'bad'; }
    else if (waiting > 0) { sync = `${waiting} waiting to sync`; tone = 'warn'; }
    else if (syncedMs) sync = `✓ Synced ${new Date(syncedMs).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
    else sync = 'Connected';
    parts.push(sync);
    statusEl.textContent = parts.join(' · ');
    statusEl.dataset.tone = tone;
  }

  // ---------- counting ----------
  function count(id, delta, source, key) {
    const now = Date.now();
    const k = `${id}:${key}`;
    if (!acceptTap(lastTap.get(k), now)) return;
    lastTap.set(k, now);
    persistOnce();
    refreshState();
    resetBatch = null;
    const r = tap(state, id, delta, { source, now });
    if (!r) { fb.refuse(); return; } // no popup on taps; the refuse buzz says it
    record(r.event);
    fb.tap(delta < 0 ? 'minus' : 'plus', r.after, r.counter.label, r.buzz);
    // No undo banner after a tap (Lorn, 12-3-26). Fix a wrong tap with − or History > Timeline > Void.
    updatePill(id);
    if (focusId === id) renderFocus();
  }

  function showUndo(text) {
    undoBar.querySelector('span').textContent = text;
    undoBar.hidden = false;
    clearTimeout(undoTimer);
    undoTimer = setTimeout(() => { undoBar.hidden = true; }, 5000);
  }

  let resetBatch = null; // { at, ids } — Undo right after "Reset all" puts every counter back at once

  function doUndo() {
    refreshState();
    if (resetBatch && Date.now() - resetBatch.at < 10 * 60000) {
      const batch = resetBatch;
      resetBatch = null;
      let n = 0;
      for (const target of state.recent.filter((e) => batch.ids.includes(e.id))) {
        const v = voidEvent(state, target, { now: Date.now() });
        if (v) { record(v.event); n += 1; }
      }
      showUndo(`Restored ${n} counters`);
      renderList();
      if (focusId) renderFocus();
      return;
    }
    const r = undo(state, { now: Date.now() });
    if (!r) { undoBar.hidden = true; toast('Nothing to undo from the last 10 minutes'); return; }
    record(r.event);
    const d = Number(r.target.delta) || 0;
    showUndo(`Undid ${d > 0 ? '+' : ''}${d} ${r.target.label || ''}`.trim());
    fb.tap('minus', valueOf(state, r.counter, today(state)), null, []);
    renderList();
    if (focusId) renderFocus();
  }

  // Press and hold a card (its middle, not the − / + circles or the quick row):
  //  - after a short hold the card lifts and buzzes once;
  //  - drag it up or down to reorder (12-3-26), let go to drop: the order saves and syncs;
  //  - let go without moving and it opens edit, as before.
  // Moving the finger before the hold finishes is a scroll, so the hold is cancelled.
  const HOLD_MS = 450;
  const SLOP = 10;            // px of finger travel that counts as a scroll before the hold
  let pressTimer = null;
  let pressed = false;        // swallow the click that follows a hold
  let hold = null;            // { pill, id, x0, y0, pointerId, armed, dragging, ... }

  function endHold() {
    clearTimeout(pressTimer);
    pressTimer = null;
    if (hold && hold.raf) cancelAnimationFrame(hold.raf);
    hold = null;
  }

  listEl.addEventListener('pointerdown', (ev) => {
    pressed = false;
    if (ev.button > 0) return;
    const pill = ev.target.closest('.ct-pill');
    if (!pill || ev.target.closest('.ct-circle, .ct-quick')) return;
    endHold();
    hold = { pill, id: pill.dataset.id, x0: ev.clientX, y0: ev.clientY, y: ev.clientY, pointerId: ev.pointerId, armed: false, dragging: false };
    pressTimer = setTimeout(() => {
      if (!hold) return;
      hold.armed = true;
      pressed = true;
      try { pill.setPointerCapture(hold.pointerId); } catch (e) { /* finger already up */ }
      pill.classList.add('is-lifted');
      fb.tap('plus', '', null, []);
    }, HOLD_MS);
  });

  function startDrag() {
    const pills = [...listEl.querySelectorAll('.ct-pill')];
    const from = pills.indexOf(hold.pill);
    hold.dragging = true;
    hold.pills = pills;
    hold.from = from;
    hold.to = from;
    hold.scroll0 = window.scrollY;
    hold.rects = pills.map((el) => { const r = el.getBoundingClientRect(); return { top: r.top + window.scrollY, h: r.height }; });
    const gap = pills.length > 1 ? hold.rects[1].top - (hold.rects[0].top + hold.rects[0].h) : 12;
    hold.step = hold.rects[from].h + gap;
    listEl.classList.add('is-sorting');
    hold.pill.classList.add('is-dragging');
    const tick = () => {
      if (!hold || !hold.dragging) return;
      const edge = 80;
      const vh = window.innerHeight;
      let dy = 0;
      if (hold.y < edge) dy = -Math.ceil((edge - hold.y) / 6);
      else if (hold.y > vh - edge) dy = Math.ceil((hold.y - (vh - edge)) / 6);
      if (dy) { window.scrollBy(0, dy); layoutDrag(); }
      hold.raf = requestAnimationFrame(tick);
    };
    hold.raf = requestAnimationFrame(tick);
  }

  function layoutDrag() {
    const { pills, rects, from } = hold;
    const shift = hold.y - hold.y0 + (window.scrollY - hold.scroll0);
    hold.pill.style.transform = `translateY(${shift}px)`;
    const mid = rects[from].top + rects[from].h / 2 + shift;
    let to = from;
    for (let i = 0; i < rects.length; i++) {
      const m = rects[i].top + rects[i].h / 2;
      if (i < from && mid < m) { to = i; break; }
      if (i > from && mid > m) to = i;
    }
    hold.to = to;
    pills.forEach((el, i) => {
      if (i === from) return;
      let t = 0;
      if (from < to && i > from && i <= to) t = -hold.step;
      if (from > to && i >= to && i < from) t = hold.step;
      el.style.transform = t ? `translateY(${t}px)` : '';
    });
  }

  listEl.addEventListener('pointermove', (ev) => {
    if (!hold || ev.pointerId !== hold.pointerId) return;
    hold.y = ev.clientY;
    if (!hold.armed) {
      if (Math.abs(ev.clientY - hold.y0) > SLOP || Math.abs(ev.clientX - hold.x0) > SLOP) endHold(); // a scroll
      return;
    }
    if (!hold.dragging && Math.abs(ev.clientY - hold.y0) > 6) startDrag();
    if (hold.dragging) layoutDrag();
  });

  // Once a card is lifted, the finger moves the card, not the page.
  document.addEventListener('touchmove', (ev) => { if (hold && hold.armed && ev.cancelable) ev.preventDefault(); }, { passive: false });

  function finishHold(cancelled) {
    if (!hold) return;
    const h = hold;
    if (h.dragging) {
      listEl.classList.remove('is-sorting');
      h.pills.forEach((el) => { el.style.transform = ''; });
      h.pill.classList.remove('is-dragging', 'is-lifted');
      endHold();
      if (!cancelled && h.to !== h.from && moveCounterTo(state, h.id, h.to)) {
        save();
        syncMeta();
        fb.tap('plus', '', null, []);
      }
      renderList();
      return;
    }
    h.pill.classList.remove('is-lifted');
    const open = h.armed && !cancelled;
    endHold();
    if (open) openEdit(h.id);
  }
  listEl.addEventListener('pointerup', (ev) => { if (hold && ev.pointerId === hold.pointerId) finishHold(false); });
  listEl.addEventListener('pointercancel', (ev) => { if (hold && ev.pointerId === hold.pointerId) finishHold(true); });
  listEl.addEventListener('contextmenu', (ev) => ev.preventDefault());

  listEl.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-act]');
    if (btn && btn.dataset.act === 'add') { openEdit(null); return; }
    const pill = ev.target.closest('.ct-pill');
    if (!btn || !pill) return;
    if (pressed) { pressed = false; return; }
    const c = counterById(state, pill.dataset.id);
    if (!c) return;
    const act = btn.dataset.act;
    if (act === 'plus') count(c.id, c.step, 'tap', 'p');
    else if (act === 'minus') count(c.id, -c.stepDown, 'minus', 'm');
    else if (act === 'q5') count(c.id, 5, 'quick', 'q5');
    else if (act === 'q10') count(c.id, 10, 'quick', 'q10');
    else if (act === 'qtype') openAmount(c.id);
    else if (act === 'open') openFocus(c.id);
  });

  // ---------- focus view ----------
  function since(ms) {
    let s = Math.max(0, Math.floor((Date.now() - ms) / 1000));
    const d = Math.floor(s / 86400); s -= d * 86400;
    const h = Math.floor(s / 3600); s -= h * 3600;
    const m = Math.floor(s / 60); s -= m * 60;
    return `${d ? `${d}d ` : ''}${d || h ? `${h}h ` : ''}${m}m ${s}s`;
  }
  function stamp(ms) {
    const d = new Date(ms);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getMonth() + 1}/${d.getDate()}/${String(d.getFullYear()).slice(2)} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }
  /** Daily counters: the later of midnight (day start) and the last manual reset. */
  function resetMoment(c) {
    if (c.kind === 'running') return c.lastResetMs;
    const now = new Date();
    const start = new Date(now);
    start.setHours(Number(state.settings.resetHour) || 0, 0, 0, 0);
    if (start > now) start.setDate(start.getDate() - 1);
    return Math.max(start.getTime(), c.lastResetMs || 0);
  }

  function openFocus(id) {
    focusId = id;
    tapsLocked = false;
    focusEl.hidden = false;
    renderFocus();
    fb.setAwake(true);
    history.pushState({ ct: 'focus' }, '');
  }
  function closeFocus() {
    focusId = null;
    focusEl.hidden = true;
    fb.setAwake(false);
  }

  function renderFocus() {
    const c = counterById(state, focusId);
    if (!c) return closeFocus();
    const day = today(state);
    const value = valueOf(state, c, day);
    const p = progressOf(state, c, day);
    const met = p.met && state.settings.greenFlip;
    const r = resetMoment(c);
    focusEl.style.setProperty('--pill', met ? MET_GREEN : hex(c.color));
    focusEl.innerHTML = `
      <header class="ct-focus-top">
        <button class="ct-icon" data-act="back" aria-label="Back">${I.back}</button>
        <h2>${esc(c.label)}</h2>
        <button class="ct-icon ct-fminus" data-act="fminus" aria-label="Minus one">${I.minus}</button>
        <button class="ct-icon" data-act="freset" aria-label="Reset">${I.reset}</button>
        <button class="ct-icon" data-act="fmenu" aria-label="More">${I.more}</button>
      </header>
      <div class="ct-fmenu" hidden>
        <button data-act="ftype">Type an amount</button>
        <button data-act="fedit">Edit</button>
        <button data-act="fstats">Statistics and history</button>
        <button data-act="flock">${tapsLocked ? 'Unlock taps' : 'Lock taps'}</button>
      </div>
      <button class="ct-big${met ? ' is-met' : ''}${tapsLocked ? ' is-locked' : ''}" data-act="fplus" aria-label="Count ${esc(c.label)}">
        <span class="ct-big-n">${value}</span>
        ${p.min ? `<span class="ct-big-min">of ${p.min}${p.met ? ` ${I.check}` : ''}</span>` : ''}
        ${tapsLocked ? '<span class="ct-big-min">Taps locked · long-press to unlock</span>' : ''}
        ${c.quick ? `<span class="ct-big-quick"><span role="button" data-act="fq5">+5</span><span role="button" data-act="fq10">+10</span><span role="button" data-act="ftype">+ #</span></span>` : ''}
      </button>
      <footer class="ct-focus-foot">
        <span>${r ? stamp(r) : 'Never reset'}</span>
        <span class="ct-since" data-from="${r || ''}">${r ? since(r) : ''}</span>
      </footer>`;
  }

  let fPress = null;
  focusEl.addEventListener('pointerdown', (ev) => {
    if (!tapsLocked || !ev.target.closest('.ct-big')) return;
    fPress = setTimeout(() => { tapsLocked = false; toast('Taps unlocked'); renderFocus(); }, 800);
  });
  focusEl.addEventListener('pointerup', () => clearTimeout(fPress));
  focusEl.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-act]');
    if (!b) return;
    const c = counterById(state, focusId);
    const act = b.dataset.act;
    const fm = focusEl.querySelector('.ct-fmenu');
    if (act !== 'fmenu' && fm) fm.hidden = true;
    if (act === 'back') { history.back(); return; }
    if (!c) return;
    if (act === 'fplus') { if (!tapsLocked) count(c.id, c.step, 'tap', 'p'); }
    else if (act === 'fq5') { if (!tapsLocked) count(c.id, 5, 'quick', 'q5'); }
    else if (act === 'fq10') { if (!tapsLocked) count(c.id, 10, 'quick', 'q10'); }
    else if (act === 'ftype') openAmount(c.id);
    else if (act === 'fminus') count(c.id, -c.stepDown, 'minus', 'm');
    else if (act === 'freset') confirmReset(c.id);
    else if (act === 'fmenu') fm.hidden = !fm.hidden;
    else if (act === 'fedit') openEdit(c.id);
    else if (act === 'fstats') openHistory('counter', c.id);
    else if (act === 'flock') { tapsLocked = !tapsLocked; renderFocus(); }
  });

  function confirmReset(id) {
    const c = counterById(state, id);
    openSheet(`
      <h2>Reset ${esc(c.label)}?</h2>
      <p class="ct-note">Back to ${c.resetTo}. Every tap stays in History, and you can Undo for 5 seconds.</p>
      <div class="ct-row2"><button class="ct-btn" data-act="close">Cancel</button><button class="ct-btn ct-primary" data-act="do-reset" data-id="${esc(id)}">Reset</button></div>`);
  }

  // Volume keys: Chrome on Android most likely never hands these to a web page; counted if it does.
  document.addEventListener('keydown', (ev) => {
    if (!focusId || !state.settings.volumeKeys || tapsLocked) return;
    if (ev.key === 'AudioVolumeUp') { ev.preventDefault(); const c = counterById(state, focusId); count(c.id, c.step, 'volume', 'p'); }
    if (ev.key === 'AudioVolumeDown') { ev.preventDefault(); const c = counterById(state, focusId); count(c.id, -c.stepDown, 'volume', 'm'); }
  });

  // ---------- sheets ----------
  let sheetPushed = false;
  function openSheet(html) {
    sheet.innerHTML = `<div class="ct-handle"></div>${html}`;
    sheet.scrollTop = 0;
    backdrop.hidden = false;
    if (!sheetPushed) { sheetPushed = true; history.pushState({ ct: 'sheet' }, ''); }
    requestAnimationFrame(() => backdrop.classList.add('is-open'));
  }
  function hideSheet() {
    backdrop.classList.remove('is-open');
    setTimeout(() => { if (!backdrop.classList.contains('is-open')) backdrop.hidden = true; }, 220);
  }
  function closeSheet() {
    if (sheetPushed) { sheetPushed = false; history.back(); } else hideSheet();
  }
  backdrop.addEventListener('click', (ev) => { if (ev.target === backdrop) closeSheet(); });

  const sw = (key, label, desc, disabled = false) => `
    <div class="ct-switch-row">
      <span><b>${label}</b><small>${desc}</small></span>
      <button class="ct-switch" role="switch" data-set="${key}" aria-checked="${!!state.settings[key]}" ${disabled ? 'disabled' : ''} aria-label="${label}"><i></i></button>
    </div>`;
  const opt = (v, cur, text) => `<option value="${esc(v)}"${String(v) === String(cur) ? ' selected' : ''}>${esc(text)}</option>`;

  /** A number with big − and + circles (hold to keep going), like the metronome's Custom row. */
  const stepper = (name, label, value, min = 0, hint = '') => `
    <div class="ct-stepper" data-min="${min}">
      <span class="ct-stepper-label">${label}${hint ? `<small>${hint}</small>` : ''}</span>
      <button type="button" class="ct-stepbtn" data-nudge="-1" aria-label="${label} minus">${I.minus}</button>
      <input name="${name}" type="number" inputmode="numeric" value="${value}" aria-label="${label}">
      <button type="button" class="ct-stepbtn" data-nudge="1" aria-label="${label} plus">${I.plus}</button>
    </div>`;

  function nudge(btn) {
    const row = btn.closest('.ct-stepper');
    const input = row.querySelector('input');
    const min = Number(row.dataset.min);
    const next = Math.max(min, (Number(input.value) || 0) + Number(btn.dataset.nudge));
    input.value = String(next);
    try { navigator.vibrate && state.settings.vibrate && navigator.vibrate(8); } catch (e) { /* ignore */ }
  }
  // Tap = one step; hold = keeps going, faster after a moment.
  let holdTimer = null;
  let holdFired = false;
  sheet.addEventListener('pointerdown', (ev) => {
    const btn = ev.target.closest('[data-nudge]');
    if (!btn) return;
    holdFired = false;
    let delay = 380;
    const tick = () => { holdFired = true; nudge(btn); delay = Math.max(50, delay * 0.8); holdTimer = setTimeout(tick, delay); };
    holdTimer = setTimeout(tick, 450);
  });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach((t) => sheet.addEventListener(t, () => clearTimeout(holdTimer)));
  sheet.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-nudge]');
    if (!btn) return;
    if (holdFired) { holdFired = false; return; }
    nudge(btn);
  });

  function openEdit(id) {
    const isNew = !id;
    const c = isNew ? makeCounter({ label: '', every: state.settings.defaultEvery }) : counterById(state, id);
    const day = today(state);
    openSheet(`
      <h2>${isNew ? 'Add counter' : `Edit ${esc(c.label)}`}</h2>
      <form class="ct-form" data-id="${isNew ? '' : esc(c.id)}">
        <label>Label<input name="label" value="${esc(c.label)}" maxlength="28" required autocomplete="off"></label>
        <div class="ct-field"><span>Color</span><div class="ct-swatches">
          ${Object.keys(COLORS).map((k) => `<label class="ct-swatch" style="--sw:${COLORS[k]}"><input type="radio" name="color" value="${esc(k)}"${k === c.color ? ' checked' : ''}><i aria-label="${esc(k)}"></i></label>`).join('')}
        </div></div>
        ${stepper('min', 'Daily minimum', c.min || 0, 0, '0 = none')}
        <button type="button" class="ct-advbtn" data-act="toggle-adv">SHOW ADVANCED SETTINGS</button>
        <div class="ct-adv" hidden>
        ${stepper('setTo', 'Value', isNew ? 0 : valueOf(state, c, day), c.allowNegative ? -99999 : 0)}
        ${stepper('resetTo', 'Reset value', c.resetTo, -99999)}
        ${stepper('step', 'Increase by', c.step, 1)}
        ${stepper('stepDown', 'Decrease by', c.stepDown, 1)}
        <label>Minimum applies<select name="minDays">${opt('all', c.minDays, 'Every day')}${opt('weekdays', c.minDays, 'Weekdays')}${opt('weekends', c.minDays, 'Weekends')}</select></label>
        <div class="ct-grid2">
          <label>Buzz every<select name="every">${[0, 5, 10, 25, 108].map((n) => opt(n, c.every, n ? String(n) : 'Off')).join('')}</select></label>
          <label>Counts toward<select name="kind">${opt('daily', c.kind, 'Today (midnight reset)')}${opt('running', c.kind, 'Running (hand reset)')}</select></label>
        </div>
        <div class="ct-grid2">
          <label>Unit<select name="unit">${['reps', 'rounds', 'breaths', 'holds', 'hangs', 'minutes', 'seconds', 'mantras'].map((u) => opt(u, c.unit, u)).join('')}</select></label>
          <label>Calendar group<select name="group">${['Breath', 'Strength', 'Cardio', 'Mantra', 'Other'].map((g) => opt(g, c.group, g)).join('')}</select></label>
        </div>
        <div class="ct-switch-row"><span><b>+5 and +10 buttons</b></span><button type="button" class="ct-switch" role="switch" data-field="quick" aria-checked="${c.quick}"><i></i></button></div>
        <div class="ct-switch-row"><span><b>Show on calendar</b><small>When calendar logging is turned on in the ledger</small></span><button type="button" class="ct-switch" role="switch" data-field="calendar" aria-checked="${c.calendar}"><i></i></button></div>
        <div class="ct-switch-row"><span><b>Allow below zero</b></span><button type="button" class="ct-switch" role="switch" data-field="allowNegative" aria-checked="${c.allowNegative}"><i></i></button></div>
        ${isNew ? '' : `<div class="ct-row2"><button type="button" class="ct-btn" data-act="move-up">Move up</button><button type="button" class="ct-btn" data-act="move-down">Move down</button></div>
        <div class="ct-row2"><button type="button" class="ct-btn" data-act="add-past">Add to a past day</button><button type="button" class="ct-btn ct-danger" data-act="archive">Archive</button></div>`}
        </div>
        <div class="ct-row2"><button type="button" class="ct-btn" data-act="close">Cancel</button><button type="submit" class="ct-btn ct-primary">Save</button></div>
      </form>`);
  }

  function saveEdit(form) {
    const f = new FormData(form);
    const id = form.dataset.id;
    const label = String(f.get('label') || '').trim();
    if (!label) { toast('Give it a label'); return; }
    const flags = {};
    form.querySelectorAll('[data-field]').forEach((b) => { flags[b.dataset.field] = b.getAttribute('aria-checked') === 'true'; });
    const fields = {
      label, color: f.get('color') || 'dark gray', step: Math.max(1, Number(f.get('step')) || 1), stepDown: Math.max(1, Number(f.get('stepDown')) || 1), min: Math.max(0, Number(f.get('min')) || 0),
      minDays: f.get('minDays'), every: Number(f.get('every')) || 0, kind: f.get('kind'), unit: f.get('unit'), group: f.get('group'),
      resetTo: Number(f.get('resetTo')) || 0, ...flags,
    };
    let c;
    if (!id) {
      c = makeCounter({ ...fields, id: uniqueId(state, label) });
      state.counters.push(c);
    } else {
      c = counterById(state, id);
      Object.assign(c, fields);
    }
    const setTo = f.get('setTo');
    if (setTo !== null && String(setTo).trim() !== '') {
      const r = setCount(state, c.id, Number(setTo), { now: Date.now() });
      if (r) record(r.event);
    }
    save();
    syncMeta();
    closeSheet();
    renderList();
    if (focusId) renderFocus();
  }

  function moveCounter(id, dir) {
    const list = state.counters;
    const i = list.findIndex((c) => c.id === id);
    let j = i + dir;
    while (j >= 0 && j < list.length && list[j].archived) j += dir;
    if (i < 0 || j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    save();
    syncMeta();
    renderList();
  }

  /** Type an amount (run minutes, a messy set): one event, one Undo takes it back. */
  function openAmount(id) {
    const c = counterById(state, id);
    openSheet(`
      <h2>Add to ${esc(c.label)}</h2>
      <form class="ct-form ct-amount" data-id="${esc(id)}">
        <label>How many ${esc(c.unit)}<input name="n" type="number" inputmode="numeric" required autofocus placeholder="e.g. 23"></label>
        <p class="ct-note">Use a minus number to take some off. For an earlier day, use Edit > Add to a past day.</p>
        <div class="ct-row2"><button type="button" class="ct-btn" data-act="close">Cancel</button><button type="submit" class="ct-btn ct-primary">Add</button></div>
      </form>`);
    setTimeout(() => sheet.querySelector('input[name=n]')?.focus(), 250);
  }

  function openAddPast(id) {
    const c = counterById(state, id);
    const y = shiftDay(today(state), -1);
    openSheet(`
      <h2>Add to a past day · ${esc(c.label)}</h2>
      <form class="ct-form ct-past" data-id="${esc(id)}">
        <div class="ct-grid2"><label>Day<input name="day" type="date" value="${y}" max="${today(state)}"></label>
        <label>How many<input name="n" type="number" inputmode="numeric" required></label></div>
        <p class="ct-note">Logged as a manual entry on that day.</p>
        <div class="ct-row2"><button type="button" class="ct-btn" data-act="close">Cancel</button><button type="submit" class="ct-btn ct-primary">Add</button></div>
      </form>`);
  }

  function openSettings() {
    const s = state.settings;
    const ledger = getLedger();
    const st = syncStatus();
    const archived = state.counters.filter((c) => c.archived);
    openSheet(`
      <h2>Settings</h2>
      <h3>Feedback</h3>
      ${sw('click', 'Click sound', 'A sound is played on click')}
      ${sw('vibrate', 'Vibration', 'Device vibrates on click')}
      ${sw('speak', 'Speech output', 'On each click the value is spoken')}
      ${sw('speakName', 'Speak name', "Besides the value, the counter's name is spoken")}
      <h3>Display</h3>
      ${sw('tray', 'Show in the notification bar', 'Pull down to see Counter is open, with the counter you are on. Tap it to come back')}
      ${sw('awake', 'Screen always on', 'Keeps the phone from going to sleep in the counter view')}
      <h3>Input</h3>
      ${sw('volumeKeys', 'Volume keys', 'Use the volume keys to count. Chrome usually keeps them for itself: if they do nothing, this needs the app version')}
      <h3>Milestones</h3>
      ${sw('buzzTarget', 'Buzz at the daily minimum', 'One long buzz when you reach it')}
      ${sw('greenFlip', 'Green at the daily minimum', 'The pill turns green until midnight')}
      <label class="ct-inline">Buzz every (new counters)<select data-setsel="defaultEvery">${[0, 5, 10, 25, 108].map((n) => opt(n, s.defaultEvery, n ? String(n) : 'Off')).join('')}</select></label>
      <h3>Day</h3>
      <label class="ct-inline">New day starts at<select data-setsel="resetHour">${[0, 1, 2, 3, 4, 5].map((h) => opt(h, s.resetHour, h ? `${h}:00 AM` : 'Midnight')).join('')}</select></label>
      <h3>Look</h3>
      <div class="ct-segment">${['dark', 'light', 'system'].map((t) => `<button data-theme-pick="${t}" aria-pressed="${s.theme === t}">${t === 'system' ? 'Follow phone' : t[0].toUpperCase() + t.slice(1)}</button>`).join('')}</div>
      <h3>Sync</h3>
      <p class="ct-note">${ledger ? `Connected to the Activity Ledger. Taps from your other devices show up here within about a minute. ${waiting} waiting. ${st.lastOkMs ? `Last sync ${new Date(st.lastOkMs).toLocaleString('en-US')}.` : ''}${st.lastError ? ` Last problem: ${esc(st.lastError)}.` : ''}` : 'Not connected yet. Every tap is kept on this device and sent once you paste the setup code from the ledger (Activity Ledger sheet, Read me tab). Pasting it here also connects the Interval Timer.'}</p>
      <textarea class="ct-code" rows="2" placeholder="Paste the ledger setup code" autocomplete="off" spellcheck="false"></textarea>
      <div class="ct-row2"><button class="ct-btn ct-primary" data-act="connect">${ledger ? 'Replace setup' : 'Connect ledger'}</button><button class="ct-btn" data-act="test">Test connection</button></div>
      <div class="ct-row2"><button class="ct-btn" data-act="sync-now">Sync now</button><button class="ct-btn" data-act="restore">Restore from ledger</button></div>
      ${ledger ? '<div class="ct-row2"><button class="ct-btn" data-act="copy-setup">Copy setup code</button><button class="ct-btn ct-danger" data-act="disconnect">Disconnect</button></div>' : ''}
      <h3>Data</h3>
      <div class="ct-row2"><button class="ct-btn" data-act="export-days">Daily totals CSV</button><button class="ct-btn" data-act="export-events">Every tap CSV</button></div>
      ${archived.length ? `<h3>Archived counters</h3>${archived.map((c) => `<div class="ct-switch-row"><span><b>${esc(c.label)}</b><small>History kept</small></span><button class="ct-btn ct-small" data-act="unarchive" data-id="${esc(c.id)}">Restore</button></div>`).join('')}` : ''}
      <p class="ct-note ct-about-line">Counter ${VERSION} · <span class="ct-persist">checking storage…</span></p>
      <div class="ct-row2"><button class="ct-btn" data-act="close">Done</button></div>`);
    if (navigator.storage && navigator.storage.persisted) {
      navigator.storage.persisted().then((p) => { const el = sheet.querySelector('.ct-persist'); if (el) el.textContent = `storage kept: ${p ? 'yes' : 'not yet'}`; });
    }
  }

  // ---------- history ----------
  let hTab = 'days';
  let hCounter = null;
  let hDay = null;

  function openHistory(tab = 'days', counterId = null) {
    hTab = tab;
    hCounter = counterId || hCounter || (state.counters[0] && state.counters[0].id);
    hDay = hDay || today(state);
    historyEl.hidden = false;
    renderHistory();
    history.pushState({ ct: 'history' }, '');
  }

  function niceDay(day) {
    const [y, m, d] = day.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  }

  async function renderHistory() {
    const tabs = `<div class="ct-segment">${[['days', 'Days'], ['counter', 'One counter'], ['timeline', 'Timeline']].map(([k, t]) => `<button data-htab="${k}" aria-pressed="${hTab === k}">${t}</button>`).join('')}</div>`;
    let body = '';
    const day = today(state);
    if (hTab === 'days') {
      const days = dayList(state);
      body = days.length ? days.map((d) => `
        <div class="ct-day"><h4>${niceDay(d.day)}</h4>
          ${d.rows.map((r) => `<div class="ct-day-row"><span>${esc(r.label)}</span><span class="${r.met === true ? 'ok' : r.met === false ? 'short' : ''}">${r.min ? (r.met ? `${r.total} ✓` : `${r.total} of ${r.min}`) : r.total}</span></div>`).join('') || '<p class="ct-note">Nothing logged.</p>'}
        </div>`).join('') : '<p class="ct-note">No history yet.</p>';
    } else if (hTab === 'counter') {
      const c = counterById(state, hCounter) || state.counters[0];
      const st = counterStats(state, c.id, day, 30);
      const max = Math.max(1, ...st.series.map((s) => Math.max(s.total, s.min)));
      body = `
        <select class="ct-pick" data-hcounter>${state.counters.map((x) => opt(x.id, c.id, x.label)).join('')}</select>
        <div class="ct-stats">
          <div><b>${valueOf(state, c, day)}</b><small>${c.kind === 'running' ? 'running total' : 'today'}</small></div>
          <div><b>${st.avg7}</b><small>7-day avg</small></div>
          <div><b>${st.avg30}</b><small>30-day avg</small></div>
          <div><b>${st.best ? st.best.total : 0}</b><small>best day</small></div>
          <div><b>${st.streak}</b><small>streak</small></div>
          <div><b>${st.all}</b><small>all taps</small></div>
        </div>
        <div class="ct-bars" style="--pill:${hex(c.color)}">${st.series.map((s) => `<i title="${s.day}: ${s.total}" class="${s.min && s.total >= s.min ? 'ok' : ''}" style="height:${Math.round((s.total / max) * 100)}%"></i>`).join('')}</div>
        <p class="ct-note">Last 30 days${c.min ? ` · minimum ${c.min}` : ''}.</p>`;
    } else {
      let events = [];
      try { events = await store.byDay(hDay); } catch (e) { events = []; }
      events = events.filter((e) => e.app === 'counter' && e.type !== 'counter_meta').sort((a, b) => b.ms - a.ms);
      const undone = new Set(events.filter((e) => e.type === 'undo').map((e) => e.undoes));
      state.voided.forEach((id) => undone.add(id));
      body = `
        <div class="ct-daynav"><button class="ct-btn ct-small" data-hday="-1">‹ Prev</button><b>${niceDay(hDay)}</b><button class="ct-btn ct-small" data-hday="1" ${hDay >= day ? 'disabled' : ''}>Next ›</button></div>
        ${events.length ? events.map((e) => {
          const t = new Date(e.ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit' });
          const d = Number(e.delta) || 0;
          const what = e.type === 'undo' ? `Undo ${e.label || ''}` : e.type === 'reset' ? `Reset ${e.label}` : e.type === 'set' ? `Set ${e.label} to ${e.after}` : `${d > 0 ? '+' : ''}${d} ${e.label}`;
          const canVoid = e.type !== 'undo' && !undone.has(e.id);
          return `<div class="ct-tl${undone.has(e.id) ? ' is-void' : ''}"><span class="t">${t}</span><span>${esc(what)}${e.source === 'manual' ? ' (manual)' : ''}</span>${canVoid ? `<button class="ct-btn ct-small" data-void="${esc(e.id)}">Void</button>` : ''}</div>`;
        }).join('') : '<p class="ct-note">No taps on this phone that day. (Older taps can be restored from the ledger in Settings.)</p>'}`;
    }
    historyEl.innerHTML = `
      <header class="ct-top"><button class="ct-icon" data-act="hback" aria-label="Back">${I.back}</button><h1>History</h1><span></span></header>
      ${tabs}<div class="ct-hbody">${body}</div>`;
  }

  historyEl.addEventListener('click', async (ev) => {
    const t = ev.target.closest('button');
    if (!t) return;
    if (t.dataset.act === 'hback') { history.back(); return; }
    if (t.dataset.htab) { hTab = t.dataset.htab; renderHistory(); }
    if (t.dataset.hday) { hDay = shiftDay(hDay, Number(t.dataset.hday)); renderHistory(); }
    if (t.dataset.void) {
      const target = await store.get(t.dataset.void).catch(() => null);
      if (!target) return;
      const r = voidEvent(state, target, { now: Date.now() });
      if (r) { record(r.event); toast(`Voided ${Number(target.delta) > 0 ? '+' : ''}${target.delta} ${target.label}`); renderList(); renderHistory(); }
    }
  });
  historyEl.addEventListener('change', (ev) => {
    if (ev.target.matches('[data-hcounter]')) { hCounter = ev.target.value; renderHistory(); }
  });

  // ---------- downloads ----------
  function download(name, text, type = 'text/csv') {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }
  async function exportEvents() {
    const all = await store.everything().catch(() => []);
    download(`counter-taps-${today(state)}.csv`, eventsCsv(all.filter((e) => e.app === 'counter' && e.type !== 'counter_meta')));
  }

  // ---------- global clicks ----------
  root.addEventListener('click', async (ev) => {
    const b = ev.target.closest('[data-act], [data-set], [data-field], [data-theme-pick]');
    if (!b || (listEl.contains(b)) || focusEl.contains(b) || historyEl.contains(b)) return;
    if (b.dataset.set) {
      const k = b.dataset.set;
      state.settings[k] = !state.settings[k];
      b.setAttribute('aria-checked', String(state.settings[k]));
      save();
      if (k === 'awake' && focusId) fb.setAwake(true);
      if (k === 'tray') { if (state.settings.tray && tray.permission === 'default') tray.ask().then(updateTray); else updateTray(); }
      if (k === 'volumeKeys' && state.settings[k]) toast('Chrome usually keeps the volume keys. Try it in a counter; if nothing happens, it needs the app version.');
      renderList();
      return;
    }
    if (b.dataset.field) { b.setAttribute('aria-checked', String(b.getAttribute('aria-checked') !== 'true')); return; }
    if (b.dataset.themePick) {
      state.settings.theme = b.dataset.themePick;
      save();
      applyTheme();
      sheet.querySelectorAll('[data-theme-pick]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      return;
    }
    const act = b.dataset.act;
    if (act !== 'menu') menu.hidden = true;
    const form = b.closest('form');
    switch (act) {
      case 'menu': menu.hidden = !menu.hidden; break;
      case 'history': openHistory('days'); break;
      case 'settings': openSettings(); break;
      case 'add': openEdit(null); break;
      case 'undo': doUndo(); break;
      case 'close': closeSheet(); break;
      case 'sync': {
        if (!getLedger()) { openSettings(); break; }
        const r = await outbox.flush({ force: true });
        const g = await pullThenShareSettings({ force: true });
        toast(r.error ? `Not sent yet: ${r.error}` : !g.ok ? `Could not fetch: ${g.error}` : r.sent || g.added ? `Sent ${r.sent}, brought in ${g.added}` : 'Everything is synced');
        renderStatus();
        break;
      }
      case 'reset-all': {
        const day = today(state);
        const n = state.counters.filter((c) => !c.archived && valueOf(state, c, day) !== c.resetTo).length;
        if (!n) { toast('Everything is already at its reset value'); break; }
        openSheet(`
          <h2>Reset all counters?</h2>
          <p class="ct-note">${n} counter${n === 1 ? '' : 's'} go back to their reset value (usually 0). Every tap stays in History, and one Undo puts them all back.</p>
          <div class="ct-row2"><button class="ct-btn" data-act="close">Cancel</button><button class="ct-btn ct-primary" data-act="do-reset-all">Reset all</button></div>`);
        break;
      }
      case 'do-reset-all': {
        const day = today(state);
        const ids = [];
        for (const c of state.counters) {
          if (c.archived || valueOf(state, c, day) === c.resetTo) continue;
          const r = reset(state, c.id, { now: Date.now() });
          if (r) { record(r.event); ids.push(r.event.id); }
        }
        resetBatch = { at: Date.now(), ids };
        closeSheet(); renderList();
        showUndo(`Reset ${ids.length} counters`);
        break;
      }
      case 'do-reset': {
        const r = reset(state, b.dataset.id, { now: Date.now() });
        if (r) { record(r.event); showUndo(`Reset ${r.counter.label} (was ${r.before})`); }
        closeSheet(); renderList(); if (focusId) renderFocus();
        break;
      }
      case 'move-up': moveCounter(form.dataset.id, -1); break;
      case 'move-down': moveCounter(form.dataset.id, 1); break;
      case 'archive': {
        const c = counterById(state, form.dataset.id);
        c.archived = true; save(); syncMeta(); closeSheet();
        if (focusId === c.id) setTimeout(() => history.back(), 50);
        renderList(); toast(`${c.label} archived. History kept; restore it in Settings.`);
        break;
      }
      case 'unarchive': {
        const c = counterById(state, b.dataset.id);
        c.archived = false; save(); syncMeta(); renderList(); openSettings();
        break;
      }
      case 'add-past': openAddPast(form.dataset.id); break;
      case 'toggle-adv': {
        const adv = form.querySelector('.ct-adv');
        adv.hidden = !adv.hidden;
        b.textContent = adv.hidden ? 'SHOW ADVANCED SETTINGS' : 'HIDE ADVANCED SETTINGS';
        break;
      }
      case 'connect': {
        try {
          toast('Connecting…');
          const n = await connect(sheet.querySelector('.ct-code').value);
          openSettings(); renderStatus();
          toast(`Connected ✓ ${n} entries brought in`);
        } catch (e) { toast(e.message); }
        break;
      }
      case 'test': {
        const t = await outbox.test();
        toast(t.ok ? `Ledger reachable ✓ (${t.service || 'activity-ledger'})` : `Test failed: ${t.error}`);
        break;
      }
      case 'sync-now': {
        const r = await outbox.flush({ force: true });
        const g = await pullThenShareSettings({ force: true });
        toast(r.error ? `Not sent yet: ${r.error}` : !g.ok ? `Could not fetch: ${g.error}` : `Sent ${r.sent}, brought in ${g.added}.`);
        openSettings(); renderStatus();
        break;
      }
      case 'restore': {
        const r = await outbox.since(0, 'counter');
        if (!r.ok) { toast(`Restore failed: ${r.error}`); break; }
        await store.putHistory(r.events);
        const local = await store.everything().catch(() => []);
        rebuildFromEvents(state, local);
        save(); renderList(); toast(`Restored ${r.events.length} events from the ledger`);
        break;
      }
      case 'copy-setup': {
        const l = getLedger();
        try { await navigator.clipboard.writeText(encodeSetup(l)); toast('Setup code copied'); } catch (e) { toast('Could not copy'); }
        break;
      }
      case 'disconnect': clearLedger(); openSettings(); renderStatus(); break;
      case 'export-days': download(`counter-daily-${today(state)}.csv`, daysCsv(state)); break;
      case 'export-events': exportEvents(); break;
      case 'about':
        openSheet(`<h2>Counter ${VERSION}</h2><p class="ct-note">Every tap is saved on this device first, with its exact time, then sent to your Activity Ledger sheet, and your other devices pick it up from there. Works offline. Long-press a counter to edit it; tap its name for the big counting view.</p><div class="ct-row2"><button class="ct-btn" data-act="close">Close</button></div>`);
        break;
      default: break;
    }
  });

  root.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const form = ev.target;
    if (form.classList.contains('ct-amount')) {
      const n = Math.round(Number(new FormData(form).get('n')));
      const id = form.dataset.id;
      closeSheet();
      if (n) count(id, n, 'typed', `typed${Date.now()}`);
      return;
    }
    if (form.classList.contains('ct-past')) {
      const f = new FormData(form);
      const r = setCount(state, form.dataset.id, Number(f.get('n')), { now: Date.now(), day: String(f.get('day')) });
      if (r) { record(r.event); toast(`Added ${f.get('n')} to ${f.get('day')}`); }
      closeSheet(); renderList();
      return;
    }
    saveEdit(form);
  });
  root.addEventListener('change', (ev) => {
    const k = ev.target.dataset.setsel;
    if (!k) return;
    state.settings[k] = Number(ev.target.value);
    save();
    renderList();
  });

  // Back button closes the overlay instead of leaving the app.
  addEventListener('popstate', () => {
    if (!backdrop.hidden && backdrop.classList.contains('is-open')) { sheetPushed = false; hideSheet(); return; }
    if (!historyEl.hidden) { historyEl.hidden = true; if (focusId) renderFocus(); return; }
    if (focusId) closeFocus();
  });

  // ---------- clock: midnight rollover + focus footer ----------
  setInterval(() => {
    const d = today(state);
    if (d !== shownDay) { shownDay = d; renderList(); if (focusId) renderFocus(); }
    const sinceEl = focusEl.querySelector('.ct-since');
    if (sinceEl && sinceEl.dataset.from) sinceEl.textContent = since(Number(sinceEl.dataset.from));
  }, 1000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState !== 'visible') return; refreshState(); renderList(); pullThenShareSettings(); });
  addEventListener('focus', () => pullThenShareSettings());
  addEventListener('online', () => pullThenShareSettings({ force: true }));
  setInterval(() => { if (document.visibilityState === 'visible') pullThenShareSettings(); }, 45000);

  applyTheme();
  renderList();
  retryUnsaved().then(() => pullThenShareSettings({ force: true }));
  root.dataset.ready = '1';
  return { get state() { return state; } };
}
