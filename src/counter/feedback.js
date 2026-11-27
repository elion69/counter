// feedback.js — vibration, click sound, spoken count, screen awake.

export const BUZZ = {
  plus: [15],
  minus: [15, 60, 15],
  every: [40, 80, 40],
  target: [400],
  mala: [120, 80, 120, 80, 300],
  refuse: [20, 40, 20],
};

export function createFeedback(getSettings) {
  let ctx = null;
  let wake = null;
  let wantAwake = false;

  function vibrate(pattern) {
    if (!getSettings().vibrate) return;
    try { navigator.vibrate && navigator.vibrate(pattern); } catch (e) { /* not allowed */ }
  }

  function click() {
    if (!getSettings().click) return;
    try {
      ctx = ctx || new (window.AudioContext || window.webkitAudioContext)();
      if (ctx.state === 'suspended') ctx.resume();
      const t = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'square';
      osc.frequency.setValueAtTime(1800, t);
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.25, t + 0.002);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.03);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.04);
    } catch (e) { /* no audio */ }
  }

  /** Speaks the latest value; when taps outrun the voice it skips ahead instead of falling behind. */
  function speak(value, name) {
    const s = getSettings();
    if (!s.speak || !('speechSynthesis' in window)) return;
    try {
      const text = s.speakName && name ? `${name} ${value}` : String(value);
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.rate = 1.15;
      speechSynthesis.speak(u);
    } catch (e) { /* no voice */ }
  }

  async function grab() {
    if (!wantAwake || wake || !('wakeLock' in navigator) || document.visibilityState !== 'visible') return;
    try {
      wake = await navigator.wakeLock.request('screen');
      wake.addEventListener('release', () => { wake = null; });
    } catch (e) { wake = null; }
  }

  function setAwake(on) {
    wantAwake = !!on && !!getSettings().awake;
    if (wantAwake) grab();
    else if (wake) { wake.release().catch(() => {}); wake = null; }
  }

  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') grab(); });

  return {
    tap(kind, value, name, buzz = []) {
      if (buzz.includes('mala')) vibrate(BUZZ.mala);
      else if (buzz.includes('target') && getSettings().buzzTarget) vibrate(BUZZ.target);
      else if (buzz.includes('every')) vibrate(BUZZ.every);
      else vibrate(kind === 'minus' ? BUZZ.minus : BUZZ.plus);
      click();
      speak(value, name);
    },
    refuse() { vibrate(BUZZ.refuse); },
    setAwake,
    awakeSupported: () => 'wakeLock' in navigator,
  };
}
