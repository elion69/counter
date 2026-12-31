# Counter

Tap counters with daily minimums, for the Samsung S24 Ultra (Chrome, installed as an app). Sister app of
[Interval Timer](https://github.com/elion69/interval-timer); same look, dark by default with a light switch, works offline.

Every tap is saved on the device first with its exact time, then sent to the Activity Ledger; other connected devices pull it from there (src/counter/sync.js)
(a Google Sheet + Apps Script web app in Lorn's Google account). Pasting the ledger's setup code in
Settings > Sync connects this app and the Interval Timer on the same phone.

- `src/activity/` shared with the Interval Timer (keep identical): event format, outbox (IndexedDB "activity-log").
- `src/counter/` the app: model (pure), screens, feedback.
- `gas/` the ledger script. `Core.gs` is generated from `src/activity/activity-core.js` (`npm run gas`).
- `npm test` runs everything, including the ledger script against fakes of Google's services.

Lives at elion69.github.io/counter/ (its own folder, so neither app's offline cache controls the other).
