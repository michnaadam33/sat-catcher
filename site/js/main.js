// Entry point of the KRK_RUCZAJ_433 station page. Plain ES modules, no build step.
import { renderDaily, renderRecent, renderRecords } from './activity.js';
import { buildCollection } from './collection.js';
import { renderCollection } from './collection-view.js';
import { DEMO, loadData } from './data.js';
import { initOrbits } from './orbits.js';
import { starfield } from './starfield.js';
import { renderCounters, renderHeader } from './summary.js';
import { $ } from './util.js';

async function main() {
  starfield($('#stars'));
  $('#demo-banner').hidden = !DEMO;

  let data;
  try {
    data = await loadData();
  } catch (e) {
    $('#progress-text').textContent = `Could not load data (${e.message}).`;
    return;
  }
  const { stats, supported, orbits } = data;
  const coll = buildCollection(data);

  renderHeader(stats, orbits);
  renderCounters(stats, coll, orbits);
  renderCollection(coll, supported);
  renderRecent(stats, orbits);
  renderDaily(stats);
  renderRecords(stats, coll, orbits);
  // passes and the map need satellite.js from a CDN; the rest of the page does not wait for it
  initOrbits(orbits, coll);
}

main();
