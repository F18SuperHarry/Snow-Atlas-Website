/* Rebuilds the site's weather file. Run by .github/workflows/weather.yml every 3 hours.
   Usage: node tools/update-weather.js <previous weather.json, may be missing> <output file>
   Uses the same code as the web page, so both work out snow the same way.
   Exit codes: 0 = written, 3 = nothing written (already fresh, or the weather service refused; the old copy stays). */
'use strict';
process.env.TZ = 'America/Denver';            // "today" for the middle of the ski country, not the server's clock
const fs = require('fs'), path = require('path'), vm = require('vm');
const [, , before, out] = process.argv, FRESH = 90 * 6e4, OLD = 24 * 36e5;
globalThis.window = globalThis;
const load = f => vm.runInThisContext(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'), { filename: f });
['data/resorts.js', 'data/stations.js', 'data/snapshot.js', 'js/model.js'].forEach(load);

let prev = null; try { prev = JSON.parse(fs.readFileSync(before, 'utf8')); } catch (e) { console.log('No earlier weather file; starting from the snapshot.'); }
if (prev && prev.at > SNAPSHOT.at && prev.days.length === RESORTS.length) globalThis.SNAPSHOT = prev;
load('js/data.js');

(async () => {
  const D = SnowData; D.init();
  const age = () => Date.now() - D.fetched, hours = () => (age() / 36e5).toFixed(1);
  if (age() < FRESH && process.env.FORCE !== 'true') { console.log(`Already fresh (${hours()} hours old).`); process.exit(3); }
  const r = await D.refresh();
  if (!r.weather) {
    console.log(`::warning::Weather service did not answer (${r.why}). Keeping the copy from ${hours()} hours ago.`);
    process.exit(age() > OLD && process.env.LAST === 'true' ? 1 : 3);      // only a full day without weather counts as a failure
  }
  const w = D.dump();
  const bad = w.days.length !== RESORTS.length || D.horizon() < D.now + 13 || w.days.some(d => d.some(x => x.some(v => typeof v !== 'number' || !Number.isFinite(v))));
  if (bad) { console.log('::error::The new weather looks incomplete. Not publishing it.'); process.exit(1); }
  fs.writeFileSync(out, JSON.stringify(w));
  console.log(`Wrote weather for ${w.days.length} mountains, ${w.start} to ${D.add(D.start, D.horizon())}. Snow stations: ${r.stations ? Object.keys(w.obs).length : 'not reached'}.`);
})().catch(e => { console.error(e); process.exit(1); });
