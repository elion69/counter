import '@fontsource/roboto/latin-400.css';
import '@fontsource/roboto/latin-500.css';
import '@fontsource/roboto/latin-700.css';
import './styles.css';
import { mountCounter } from './counter/app.js';

const app = document.getElementById('app');
try {
  window.__counter = mountCounter(app);
} catch (err) {
  app.innerHTML = `<p id="boot">Counter could not start: ${String(err && err.message).replace(/</g, '&lt;')}</p>`;
}

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  addEventListener('load', () => {
    navigator.serviceWorker.register(new URL('sw.js', location.href), { scope: './', updateViaCache: 'none' })
      .then((reg) => reg.update())
      .catch(() => {});
  });
}
