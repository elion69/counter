import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// A manifest id resolves against the site root, not the app folder, so "./" would give
// every app on elion69.github.io the same identity and Chrome would merge them into one.
test('the installed app has its own identity and stays in its own folder', () => {
  const m = JSON.parse(readFileSync(new URL('../public/manifest.webmanifest', import.meta.url), 'utf8'));
  const home = 'https://elion69.github.io/counter/';
  const manifestUrl = new URL('manifest.webmanifest', home);
  const start = new URL(m.start_url, manifestUrl);
  assert.equal(start.href, home);
  assert.equal(new URL(m.scope, manifestUrl).href, home);
  assert.equal(new URL(m.id, start.origin).href, home);
});
