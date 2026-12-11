#!/usr/bin/env node
// Fills in pinned news that waits for a US inflation (CPI) figure. A pinned item in
// portfolio-tracker/pinned.json with "fill": "us-cpi" and "month": "YYYY-MM" keeps its
// "will be added once published" text until BLS publishes that month; then this script
// rewrites its title and detail with the figures and drops "fill", so it is done once.
// No npm dependencies, Node 18+ only. Source: the BLS public API v1 (no key needed).
// Any failure leaves pinned.json as it was.
const fs = require('fs');
const path = require('path');

const PINNED_PATH = path.join(__dirname, '..', 'portfolio-tracker', 'pinned.json');
const BLS_URL = 'https://api.bls.gov/publicAPI/v1/timeseries/data/';
const FETCH_TIMEOUT_MS = 15000;
// All items, US city average. Year-on-year uses the unadjusted index (as BLS's headline does);
// the change from the month before uses the seasonally adjusted one.
const SERIES = { all: 'CUUR0000SA0', allSA: 'CUSR0000SA0', core: 'CUUR0000SA0L1E' };
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
  'September', 'October', 'November', 'December'];

async function fetchSeries(startYear, endYear) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(BLS_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ seriesid: Object.values(SERIES), startyear: String(startYear), endyear: String(endYear) }),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (data.status !== 'REQUEST_SUCCEEDED') throw new Error(`BLS: ${data.status} ${(data.message || []).join(' ')}`);
    // { seriesId: { 'YYYY-MM': value } }
    const out = {};
    for (const s of data.Results.series) {
      out[s.seriesID] = {};
      for (const p of s.data) {
        if (/^M(0[1-9]|1[0-2])$/.test(p.period)) out[s.seriesID][`${p.year}-${p.period.slice(1)}`] = Number(p.value);
      }
    }
    return out;
  } finally {
    clearTimeout(timer);
  }
}

const shiftMonth = (ym, n) => {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};
const monthName = (ym) => MONTHS[Number(ym.slice(5)) - 1];
const pct = (now, before) => (now / before - 1) * 100;
const one = (n) => (Math.round(n * 10) / 10).toFixed(1);

// Returns { title, detail } for the month, or null while BLS has not published it.
function describe(series, ym) {
  const all = series[SERIES.all] || {}, sa = series[SERIES.allSA] || {}, core = series[SERIES.core] || {};
  const prev = shiftMonth(ym, -1);
  const ok = (v) => Number.isFinite(v) && v > 0;
  const need = [all[ym], all[shiftMonth(ym, -12)], sa[ym], sa[prev], core[ym], core[shiftMonth(ym, -12)]];
  if (!need.every(ok)) return null;
  const yoy = one(pct(all[ym], all[shiftMonth(ym, -12)]));
  const mom = Number(one(pct(sa[ym], sa[prev])));
  const coreYoy = one(pct(core[ym], core[shiftMonth(ym, -12)]));
  // The month before's yearly rate needs two more months; BLS skipped some (October 2025,
  // during the shutdown), so the comparison is left out when one is missing.
  let trend = '';
  if (ok(all[prev]) && ok(all[shiftMonth(prev, -12)])) {
    const yoyPrev = one(pct(all[prev], all[shiftMonth(prev, -12)]));
    trend = yoy === yoyPrev ? `, unchanged from ${monthName(prev)}` : `, ${Number(yoy) > Number(yoyPrev) ? 'up' : 'down'} from ${yoyPrev}% in ${monthName(prev)}`;
  }
  const monthly = mom === 0 ? `Prices were flat from ${monthName(prev)}` : `Prices ${mom > 0 ? 'rose' : 'fell'} ${one(Math.abs(mom))}% from ${monthName(prev)}`;
  return {
    title: `US inflation (CPI) was ${yoy}% in ${monthName(ym)}${trend}`,
    detail: `${monthly} (seasonally adjusted). Core inflation, without food and energy, was ${coreYoy}%.`,
  };
}

async function main() {
  let pinned;
  try {
    pinned = JSON.parse(fs.readFileSync(PINNED_PATH, 'utf8'));
  } catch (e) {
    console.log(`No readable pinned.json (${e.message}), nothing to fill.`);
    return;
  }
  const waiting = (pinned.items || []).filter((it) => it && it.fill === 'us-cpi' && /^\d{4}-\d{2}$/.test(it.month || ''));
  if (!waiting.length) {
    console.log('No pinned item is waiting for a CPI figure.');
    return;
  }
  const months = waiting.map((it) => it.month).sort();
  const startYear = Number(months[0].slice(0, 4)) - 1;
  const endYear = Number(months.at(-1).slice(0, 4));
  let series;
  try {
    series = await fetchSeries(startYear, endYear);
  } catch (e) {
    console.log(`CPI fetch failed, pinned news left as it was: ${e.message}`);
    process.exitCode = 1;
    return;
  }
  let changed = false;
  for (const it of waiting) {
    const text = describe(series, it.month);
    if (!text) {
      console.log(`CPI for ${it.month} not published yet.`);
      continue;
    }
    Object.assign(it, text);
    delete it.fill;
    delete it.month;
    changed = true;
    console.log(`Filled: ${text.title}`);
  }
  if (changed) fs.writeFileSync(PINNED_PATH, JSON.stringify(pinned, null, 2) + '\n');
}

module.exports = { describe, SERIES };
if (require.main === module) main();
