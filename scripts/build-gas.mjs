// Makes gas/Core.gs from src/activity/activity-core.js (Apps Script has no modules: drop "export").
import { readFileSync, writeFileSync } from 'node:fs';

const src = readFileSync(new URL('../src/activity/activity-core.js', import.meta.url), 'utf8');
const out = '// GENERATED from src/activity/activity-core.js by scripts/build-gas.mjs — do not edit here.\n'
  + src.replace(/^export /gm, '');
writeFileSync(new URL('../gas/Core.gs', import.meta.url), out);
