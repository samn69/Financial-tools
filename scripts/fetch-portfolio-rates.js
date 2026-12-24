#!/usr/bin/env node
// Writes portfolio-tracker/rates.json for the Overview's "Rates & Inflation" card: the US and
// euro area interest rates and inflation, each with the figure before it. No npm dependencies,
// Node 18+ only, no keys. Sources: New York Fed (Fed target range), ECB Data Portal (deposit
// rate), BLS (US CPI) and Eurostat (euro area HICP). A source that fails keeps its last figures.
const fs = require('fs');
const path = require('path');

const RATES_PATH = path.join(__dirname, '..', 'portfolio-tracker', 'rates.json');
const FETCH_TIMEOUT_MS = 15000;
const LOOKBACK_DAYS = 800; // far enough back to find the rate before the current one
const day = (d) => d.toISOString().slice(0, 10);

async function get(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res;
}

// [{date, value}] oldest first -> the latest value, the day it started and the value before it
function lastChange(rows) {
  if (!rows.length) throw new Error('no data');
  let i = rows.length - 1;
  const value = rows[i].value;
  while (i > 0 && rows[i - 1].value === value) i--;
  // i === 0: no change inside the window, so the real start is unknown
  return i > 0 ? { value, since: rows[i].date, prev: rows[i - 1].value } : { value };
}

const shiftYear = (ym) => `${+ym.slice(0, 4) - 1}${ym.slice(4)}`;
// { 'YYYY-MM': yearly % } -> the latest month and the one published before it
function lastTwo(byMonth) {
  const months = Object.keys(byMonth).filter((m) => Number.isFinite(byMonth[m])).sort();
  if (!months.length) throw new Error('no data');
  const month = months.at(-1), prevMonth = months.at(-2);
  return { value: byMonth[month], month, ...(prevMonth ? { prev: byMonth[prevMonth], prevMonth } : {}) };
}

function parseFed(json) {
  const rows = json.refRates
    .filter((r) => Number.isFinite(r.targetRateFrom) && Number.isFinite(r.targetRateTo))
    .map((r) => ({ date: r.effectiveDate, value: `${r.targetRateFrom.toFixed(2)}–${r.targetRateTo.toFixed(2)}` }))
    .sort((a, b) => (a.date < b.date ? -1 : 1));
  return lastChange(rows);
}
function parseEcb(csv) {
  const [head, ...lines] = csv.trim().split(/\r?\n/).map((l) => l.split(','));
  const d = head.indexOf('TIME_PERIOD'), v = head.indexOf('OBS_VALUE');
  if (d < 0 || v < 0) throw new Error('unexpected format');
  return lastChange(lines.filter((l) => l[v] !== '' && Number.isFinite(Number(l[v])))
    .map((l) => ({ date: l[d], value: Number(l[v]).toFixed(2) })).sort((a, b) => (a.date < b.date ? -1 : 1)));
}
// The yearly rate from the unadjusted index, as in the BLS headline. BLS has no October 2025
// (shutdown), so a month that lacks its year-before month is skipped.
function parseUsCpi(json) {
  if (json.status !== 'REQUEST_SUCCEEDED') throw new Error(`BLS: ${json.status}`);
  const index = {}, yearly = {};
  for (const p of json.Results.series[0].data) {
    if (/^M(0[1-9]|1[0-2])$/.test(p.period) && Number(p.value) > 0) index[`${p.year}-${p.period.slice(1)}`] = Number(p.value);
  }
  for (const m of Object.keys(index)) {
    const before = index[shiftYear(m)];
    if (before) yearly[m] = Math.round((index[m] / before - 1) * 1000) / 10;
  }
  return lastTwo(yearly);
}
function parseEuCpi(json) {
  const byMonth = {};
  for (const [m, i] of Object.entries(json.dimension.time.category.index)) {
    if (json.value[i] !== undefined) byMonth[m] = json.value[i];
  }
  return lastTwo(byMonth);
}

async function main() {
  const now = new Date(), from = day(new Date(now - LOOKBACK_DAYS * 86400000));
  const sources = {
    usRate: async () => parseFed(await (await get(`https://markets.newyorkfed.org/api/rates/unsecured/effr/search.json?startDate=${from}&endDate=${day(now)}`)).json()),
    euRate: async () => parseEcb(await (await get(`https://data-api.ecb.europa.eu/service/data/FM/D.U2.EUR.4F.KR.DFR.LEV?startPeriod=${from}&format=csvdata&detail=dataonly`)).text()),
    usCpi: async () => parseUsCpi(await (await get('https://api.bls.gov/publicAPI/v1/timeseries/data/CUUR0000SA0')).json()),
    euCpi: async () => parseEuCpi(await (await get('https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/prc_hicp_minr?format=JSON&geo=EA&coicop18=TOTAL&unit=RCH_A&lastTimePeriod=6')).json()),
  };
  let old = {};
  try { old = JSON.parse(fs.readFileSync(RATES_PATH, 'utf8')); } catch (e) { /* first run */ }
  const out = { checkedAt: old.checkedAt || null };
  let failed = 0;
  await Promise.all(Object.entries(sources).map(async ([key, load]) => {
    try { out[key] = await load(); } catch (e) {
      failed++;
      console.warn(`[warn] ${key}: ${e.message}, keeping the last figures`);
      if (old[key]) out[key] = old[key];
    }
  }));
  if (!failed) out.checkedAt = now.toISOString();
  const ordered = { checkedAt: out.checkedAt };
  for (const key of Object.keys(sources)) if (out[key]) ordered[key] = out[key];
  fs.writeFileSync(RATES_PATH, JSON.stringify(ordered, null, 2) + '\n');
  console.log(JSON.stringify(ordered));
  if (failed) process.exitCode = 1;
}

module.exports = { lastChange, lastTwo, parseFed, parseEcb, parseUsCpi, parseEuCpi };
if (require.main === module) main();
