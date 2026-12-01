// tray.js: one quiet, ongoing notification in the Android pull-down tray while the app is
// running something, or is open in the background. Tapping it brings the app back (see the
// notificationclick handler in sw.js). The same file is used by the Interval Timer, the
// Metronome and the Counter.
//
// It never makes a sound or buzzes: the text is updated in place (same tag, silent, no
// renotify), so it reads like a status line rather than an alert.

export function createTray({ tag, icon = './icons/icon-192.png', badge = './icons/badge-96.png' } = {}) {
  const supported = typeof Notification !== 'undefined'
    && typeof navigator !== 'undefined'
    && 'serviceWorker' in navigator;
  let shown = '';
  let reg = null;

  async function registration() {
    if (!supported) return null;
    if (reg) return reg;
    try {
      reg = await Promise.race([
        navigator.serviceWorker.ready,
        new Promise((resolve) => setTimeout(() => resolve(null), 4000)),
      ]);
    } catch {
      reg = null;
    }
    return reg;
  }

  function allowed() {
    return supported && Notification.permission === 'granted';
  }

  /** Ask once, from a tap. Returns true when notifications are allowed. */
  async function ask() {
    if (!supported) return false;
    if (Notification.permission === 'default') {
      try {
        await Notification.requestPermission();
      } catch {
        /* the browser said no */
      }
    }
    return allowed();
  }

  /** Show or update the tray line. Same text as last time does nothing. */
  async function show(title, body) {
    if (!allowed()) return false;
    const key = `${title}\n${body}`;
    if (key === shown) return true;
    const r = await registration();
    if (!r) return false;
    try {
      await r.showNotification(title, {
        tag,
        body,
        icon: new URL(icon, location.href).href,
        badge: new URL(badge, location.href).href,
        silent: true,
        renotify: false,
        requireInteraction: true,
        data: { url: location.href },
      });
      shown = key;
      return true;
    } catch {
      return false;
    }
  }

  async function clear() {
    shown = '';
    const r = await registration();
    if (!r) return;
    try {
      const list = await r.getNotifications({ tag });
      for (const n of list) n.close();
    } catch {
      /* nothing to close */
    }
  }

  /** Forget what was shown, so the next show() redraws it (e.g. after it was swiped away). */
  function reset() {
    shown = '';
  }

  return {
    supported,
    allowed,
    ask,
    show,
    clear,
    reset,
    get permission() {
      return supported ? Notification.permission : 'unsupported';
    },
  };
}

/** "7:52 AM" for a time `ms` from now. */
export function clockIn(ms, now = Date.now()) {
  try {
    return new Date(now + ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  } catch {
    return '';
  }
}
