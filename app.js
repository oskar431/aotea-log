/**
 * Aotea Fishing — app.
 *
 * PLAN is the primary screen and answers the question that actually matters:
 * what to target, where, and when. LOG and SPOTS support it.
 *
 * Tide and light are exact and offline. Weather comes from a cached Open-Meteo
 * pull and degrades to an explicit "no forecast" rather than to a guess.
 */

import {
  allSessions, catchesFor, exportAll, getMeta, importAll,
  putCatch, putSession, setMeta,
} from './db.js';
import {
  addObservation, cpueBySpecies, endSession, newId, pauseEffort,
  resumeEffort, startSession, summariseSession, switchEffort,
} from './lib/log/session.js';
import { SCHEMA_VERSION } from './lib/log/types.js';
import { lightFeaturesAt } from './lib/astro.js';
import {
  findWindows, initTide, leaveTimeFor, planAt, spotsForSite, tideAt, tideCurve, windowFor,
} from './planner.js';
import { describeWeather, getForecast, weatherAt } from './weather.js';
import {
  SEABED_TYPES, confirmSpot, deleteSpot, loadSpots, newSpot, originLabel, upsertSpot,
} from './spots.js';
import { readChart } from './bathymetry.js';
import { dayCurve, peakOf, scoreAt, weekOutlook, windowAround } from './outlook.js';
import { bearingDistance } from './map.js';
import { islandSvg } from './island.js';
import { rankSides, sideConditions, sideReason, spotsOnSide, SIDES } from './sides.js';
import { compassOf } from './map.js';

const SITES = {
  medlands: { id: 'medlands', name: 'Medlands Beach', lat: -36.2667, lon: 175.4833 },
  'blind-bay': { id: 'blind-bay', name: 'Blind Bay', lat: -36.19, lon: 175.36 },
};

const SPECIES = [
  { id: 'snapper', name: 'Snapper', short: 'SNAP' },
  { id: 'kingfish', name: 'Kingfish', short: 'KING' },
  { id: 'trevally', name: 'Trevally', short: 'TREV' },
  { id: 'kahawai', name: 'Kahawai', short: 'KAHA' },
  { id: 'johnDory', name: 'John dory', short: 'JD' },
  { id: 'gurnard', name: 'Gurnard', short: 'GURN' },
  { id: 'hapuku', name: 'Hāpuku', short: 'HAPU' },
  { id: 'bass', name: 'Bass', short: 'BASS' },
  { id: 'bluenose', name: 'Bluenose', short: 'BLUE' },
  { id: 'tarakihi', name: 'Tarakihi', short: 'TARA' },
  { id: 'marlin', name: 'Marlin', short: 'MARL' },
  { id: 'tuna', name: 'Tuna', short: 'TUNA' },
];

const METHODS = [
  ['liveBait','Live bait'],['softPlastic','Soft plastic'],['strayline','Strayline'],
  ['slowJig','Slow jig'],['mechanicalJig','Mech jig'],['topwater','Topwater'],
  ['trolling','Trolling'],['ledgerRig','Ledger'],['deepDrop','Deep drop'],['other','Other'],
];

const OBSERVATIONS = [
  ['follow','Follow'],['workup','Workup'],['baitSchool','Bait'],
  ['birdsWorking','Birds'],['currentLine','Current line'],['dirtyWater','Dirty water'],
];

const $ = (id) => document.getElementById(id);
const S = {
  tab: 'Plan', siteId: 'medlands', mode: 'inshore', species: 'any',
  dayStart: null, at: null, dragging: false,
  selectedSpotId: null, showDetail: false,
  sideId: null, autoSide: true,
  spots: [], wx: null, wxMeta: null, session: null, catches: [],
  pendingSpecies: null, pendingKept: true, editingSpot: null,
};

/* ---------------------------------------------------------------- */

async function boot() {
  try { await initTide(); }
  catch { banner('Tide data failed to load — recommendations unavailable'); }

  S.siteId = (await getMeta('lastSite')) || 'medlands';
  S.spots = await loadSpots();

  const activeId = await getMeta('activeSessionId');
  if (activeId) {
    const s = (await allSessions()).find((x) => x.id === activeId && !x.endTime);
    if (s) { S.session = s; S.catches = await catchesFor(s.id); }
  }

  wireUi();
  render();
  await refreshWeather(false);
  render();
  setInterval(() => { if (S.tab === 'Log' && S.session) renderLog(); }, 20_000);
}

function banner(msg) { const el = $('wxNote'); if (el) el.innerHTML = `<span class="caution">${msg}</span>`; }
function flash(msg) {
  const el = $('toast'); el.textContent = msg; el.hidden = false;
  clearTimeout(el._t); el._t = setTimeout(() => (el.hidden = true), 1800);
}
const site = () => SITES[S.siteId] ?? SITES.medlands;
const NZ = 'Pacific/Auckland';
/**
 * All times are New Zealand time, always. Formatting from the device's own
 * timezone looks right when you are at Aotea and is silently an hour or more
 * out the moment you are not — or when the phone has not caught up with
 * daylight saving. One island, one clock.
 */
const clock = (ms) => new Date(ms).toLocaleTimeString('en-NZ',
  { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: NZ });
const dayName = (ms) => new Date(ms).toLocaleDateString('en-NZ', { weekday: 'short', timeZone: NZ });

/** Epoch ms of NZ midnight for the day containing `ms`, offset by `addDays`. */
function nzMidnight(ms, addDays = 0) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: NZ, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date(ms));
  const g = (t) => Number(parts.find((p) => p.type === t).value);
  const guess = Date.UTC(g('year'), g('month') - 1, g('day') + addDays, 12);
  // Solve for the instant whose NZ wall clock is 00:00 on that date.
  const off = nzOffsetMs(guess);
  return Date.UTC(g('year'), g('month') - 1, g('day') + addDays) - off;
}

/** NZ UTC offset in ms at an instant, read from the runtime's own tz database. */
function nzOffsetMs(ms) {
  const d = new Date(ms);
  const local = new Date(d.toLocaleString('en-US', { timeZone: NZ }));
  const utc = new Date(d.toLocaleString('en-US', { timeZone: 'UTC' }));
  return local.getTime() - utc.getTime();
}
const fmt = (ms) => { const m = Math.floor(ms / 60000); return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`; };

/* ---------------------------------------------------------------- */

function wireUi() {
  document.querySelectorAll('nav button').forEach((b) => {
    b.onclick = () => {
      S.tab = b.dataset.tab;
      document.querySelectorAll('nav button').forEach((x) => x.classList.toggle('on', x === b));
      render();
    };
  });

  const siteOpts = Object.values(SITES).map((s) => `<option value="${s.id}">${s.name}</option>`).join('');
  $('logSite').innerHTML = siteOpts;
  $('logSite').value = S.siteId;
  $('logSite').onchange = (e) => { S.siteId = e.target.value; };

  $('whyBtn').onclick = () => openDrawer('why');
  $('altBtn').onclick = () => openDrawer('alts');
  $('planBtn').onclick = () => openDrawer('plan');

  const targetHtml = SPECIES.slice(0, 9).map((s) => `<button class="chip" data-target="${s.id}">${s.name}</button>`).join('');
  $('targetGrid').innerHTML = targetHtml;
  $('switchTargets').innerHTML = targetHtml;
  for (const g of ['targetGrid', 'switchTargets']) {
    $(g).onclick = (e) => { const b = e.target.closest('[data-target]'); if (b) b.classList.toggle('on'); };
  }
  const mOpts = '<option value="">Method…</option>' + METHODS.map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
  $('methodSelect').innerHTML = mOpts; $('switchMethod').innerHTML = mOpts;

  $('speciesGrid').innerHTML = SPECIES.map((s) =>
    `<button class="species" data-species="${s.id}"><b>${s.short}</b><span>${s.name}</span></button>`).join('');
  $('speciesGrid').onclick = (e) => { const b = e.target.closest('[data-species]'); if (b) openCatch(b.dataset.species); };

  $('obsGrid').innerHTML = OBSERVATIONS.map(([v, l]) => `<button class="chip" data-obs="${v}">${l}</button>`).join('');
  $('obsGrid').onclick = (e) => { const b = e.target.closest('[data-obs]'); if (b) logObservation(b.dataset.obs); };

  $('startBtn').onclick = doStart;
  $('endBtn').onclick = doEnd;
  $('pauseBtn').onclick = doPauseResume;
  $('switchBtn').onclick = () => ($('switchPanel').hidden = !$('switchPanel').hidden);
  $('applySwitch').onclick = doSwitch;
  $('saveCatch').onclick = saveCatch;
  $('cancelCatch').onclick = () => ($('catchSheet').hidden = true);
  $('quickKeep').onclick = () => toggleKeep(true);
  $('quickRelease').onclick = () => toggleKeep(false);
  $('exportBtn').onclick = doExport;
  $('importFile').onchange = doImport;

  $('spSeabed').innerHTML = SEABED_TYPES.map((t) => `<option value="${t}">${t}</option>`).join('');
  $('addSpot').onclick = () => openSpot(newSpot());
  $('spCancel').onclick = () => ($('spotSheet').hidden = true);
  $('spSave').onclick = saveSpot;
  $('spDelete').onclick = removeSpot;
  $('spReadChart').onclick = doReadChart;
  $('spUseGps').onclick = async () => {
    $('spChartOut').textContent = 'Getting a fix…';
    const p = await position();
    if (!p) { $('spChartOut').innerHTML = '<span class="caution">No GPS fix.</span>'; return; }
    $('spLat').value = p.lat.toFixed(4); $('spLon').value = p.lon.toFixed(4);
    $('spChartOut').textContent = `Position set (±${Math.round(p.accuracyM)} m). Now read the seabed.`;
  };

  buildSpeciesBar();

}


/* ---------------------------------------------------------------- */

async function refreshWeather(force) {
  const s = site();
  const r = await getForecast(s.lat, s.lon, { force });
  S.wx = r.data; S.wxMeta = r;
}

/** The instant currently being examined. Defaults to now. */
function selectedTime() {
  if (S.at == null) S.at = Date.now();
  return S.at;
}

function render() {
  $('tabPlan').hidden = S.tab !== 'Plan';
  $('tabLog').hidden = S.tab !== 'Log';
  $('tabSpots').hidden = S.tab !== 'Spots';
  $('hdrPlace').textContent = { Plan: 'Aotea', Log: 'Logbook', Spots: 'Spots' }[S.tab];
  if (S.tab !== 'Plan') $('hdrWhen').textContent =
    new Date().toLocaleDateString('en-NZ', { weekday: 'short', day: 'numeric', month: 'short', timeZone: NZ });
  if (S.tab === 'Plan') renderPlan();
  if (S.tab === 'Log') renderLog();
  if (S.tab === 'Spots') renderSpots();
}

/**
 * Score presentation.
 *
 * The engine works in 0-1. We show 0-10 because a number you can argue with is
 * more useful than a band you cannot. The mapping is mildly expansive at the
 * top so good days separate from very good ones.
 *
 * It is NOT calibrated against a real distribution of days yet — that needs a
 * year of conditions and your own results. Treat it as a strong ranking, not a
 * probability. The dot under it marks how much the engine actually knew.
 */
const outOfTen = (score) => Math.max(0, Math.min(10, Math.round(Math.pow(score, 0.72) * 10 * 10) / 10));

function tideCurveSvg(coast, dayStart, win, nowT) {
  const pts = tideCurve(coast, dayStart);
  if (!pts.length) return '';
  const W = 340, H = 104, PAD = 6;
  const hs = pts.map((p) => p.h);
  const lo = Math.min(...hs), hi = Math.max(...hs);
  const x = (t) => PAD + ((t - dayStart) / 86_400_000) * (W - PAD * 2);
  const y = (h) => H - 18 - ((h - lo) / (hi - lo || 1)) * (H - 34);
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.h).toFixed(1)}`).join('');
  const area = `${d}L${x(pts[pts.length-1].t).toFixed(1)},${H-18}L${x(pts[0].t).toFixed(1)},${H-18}Z`;

  const band = win
    ? `<rect x="${x(win.start).toFixed(1)}" y="2" width="${Math.max(2,(x(win.end)-x(win.start))).toFixed(1)}"
         height="${H-20}" fill="var(--buff)" opacity=".16"/>`
    : '';
  const nowLine = `<line x1="${x(nowT).toFixed(1)}" y1="2" x2="${x(nowT).toFixed(1)}" y2="${H-18}"
      stroke="var(--caution)" stroke-width="1.5" stroke-dasharray="3 3"/>`;
  const ticks = [0,6,12,18,24].map((h) => {
    const t = dayStart + h*3_600_000;
    return `<text x="${x(t).toFixed(1)}" y="${H-4}" fill="var(--dim)" font-size="9"
      font-family="var(--mono)" text-anchor="${h===0?'start':h===24?'end':'middle'}">${String(h%24).padStart(2,'0')}</text>`;
  }).join('');

  return `<svg class="curve" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img"
    aria-label="Tide curve for the day with the fishing window shaded">
    ${band}
    <path d="${area}" fill="var(--line)" opacity=".55"/>
    <path d="${d}" fill="none" stroke="var(--buff)" stroke-width="1.75" stroke-linejoin="round"/>
    ${nowLine}${ticks}
  </svg>`;
}

/* ---- the chain ---------------------------------------------------
   One answer, in the order the decision is actually made:
   what it is doing now -> which side -> what to target -> where and when.
   Everything else lives behind Why / Other options / Plan ahead.
   ------------------------------------------------------------------ */

function renderChain(t) {
  const s = site();
  const wx = weatherAt(S.wx, t);
  const ranked = rankSides(wx);
  if (S.autoSide) S.sideId = ranked[0]?.side.id ?? 'east';
  const chosenSide = ranked.find((r) => r.side.id === S.sideId) || ranked[0];

  const onSide = spotsOnSide(spotsForSite(S.spots, S.siteId), S.sideId);
  const species = bestSpeciesOnSide(onSide);
  if (S.species !== 'any' && !species.some((x) => x.id === S.species)) S.species = 'any';
  const target = S.species === 'any' ? species[0] : species.find((x) => x.id === S.species);

  const curve = currentCurve();
  const peak = peakOf(curve);
  const win = peak && peak.score > 0 ? windowAround(curve, peak.t) : null;
  const spot = peak ? onSide.find((x) => x.id === peak.spotId) : null;
  const leave = win && spot ? leaveTimeFor(s, spot, win.start) : null;
  const bd = spot ? bearingDistance(s, spot) : null;
  const pick = spot && peak ? planAt([spot], peak.t, S.wx, S.mode).find((r) => r.speciesId === peak.speciesId) : null;

  // 0 — what it is doing
  const nowLine = wx
    ? `<span class="big">${compassOf(wx.windFromDeg)} ${Math.round(wx.windSpeedKt)} kt</span>
       <span class="sm">${(wx.swellHeightM ?? 0).toFixed(1)} m ${compassOf(wx.swellFromDeg)}${
         wx.sstC !== undefined ? ' · ' + wx.sstC.toFixed(1) + '°' : ''}</span>`
    : `<span class="big">No forecast</span><span class="sm">tide and light only</span>`;

  const sideSub = chosenSide?.cond
    ? `${chosenSide.cond.shelter.label} — ${sideReason(chosenSide.side, chosenSide.cond, wx)}`
    : 'no forecast yet';

  const html = `
    <div class="now">${nowLine}</div>

    <div class="link done">
      <span class="n">1</span>
      <button class="chg" data-open="sides">change</button>
      <span class="k">Fish the</span>
      <span class="v">${chosenSide ? chosenSide.side.name : '—'}</span>
      <span class="sub">${sideSub}</span>
    </div>

    <div class="link ${target ? 'done' : ''}">
      <span class="n">2</span>
      ${species.length > 1 ? '<button class="chg" data-open="species">change</button>' : ''}
      <span class="k">Target</span>
      <span class="v">${target ? target.name : 'nothing scoring here'}</span>
      <span class="sub">${target ? targetReason(target) : 'add a spot on this side to see options'}</span>
    </div>

    <div class="link final ${spot ? 'done' : ''}">
      <span class="n">3</span>
      <span class="k">Go to</span>
      <span class="v"><em>${spot ? spot.name : '—'}</em></span>
      ${win ? `<span class="when">${clock(win.start)} – ${clock(win.end)}</span>` : ''}
      <span class="go">${[
        leave ? `leave ${clock(leave.time)}` : null,
        bd ? `${bd.nm.toFixed(1)} nm ${bd.compass}` : null,
        pick ? `${pick.depthRangeM[0]}–${pick.depthRangeM[1]} m` : null,
        pick ? pick.suggestedMethods[0] : null,
      ].filter(Boolean).join(' · ')}</span>
    </div>`;

  $('chain').innerHTML = html;
  $('chain').onclick = (e) => {
    const b = e.target.closest('[data-open]'); if (!b) return;
    openDrawer(b.dataset.open);
  };

  return { ranked, species, target, spot, win, pick, peak, wx };
}

/** The day's score curve for the chosen side and species. */
function currentCurve() {
  const onSide = spotsOnSide(spotsForSite(S.spots, S.siteId), S.sideId);
  return dayCurve(onSide.length ? onSide : spotsForSite(S.spots, S.siteId),
    S.dayStart, S.wx, S.mode, S.species, S.siteId + S.sideId);
}

/** Best achievable score per species on a side, across the whole day. */
function bestSpeciesOnSide(onSide) {
  if (!onSide.length) return [];
  const per = new Map();
  for (let hr = 0; hr <= 24; hr++) {
    const at = S.dayStart + hr * 3_600_000;
    for (const r of planAt(onSide, at, S.wx, S.mode)) {
      const cur = per.get(r.speciesId);
      if (!cur || r.score > cur.score) {
        per.set(r.speciesId, { score: r.score, at, name: r.speciesName, spot: r.spot, pick: r });
      }
    }
  }
  return [...per.entries()].map(([id, v]) => ({ id, ...v })).sort((a, b) => b.score - a.score);
}

function targetReason(x) {
  const bits = [`best around ${clock(x.at)}`];
  const t0 = x.pick.positives[0];
  if (t0) bits.push(reasonText(t0, tideAt(x.spot.coast, x.at).features, weatherAt(S.wx, x.at)).toLowerCase());
  return bits.join(' · ');
}

/* ---- the drawer: everything that is not the answer ---- */

function openDrawer(which) {
  if (S.drawer === which) { S.drawer = null; $('drawer').hidden = true; syncMoreBar(); return; }
  S.drawer = which;
  $('drawer').hidden = false;
  syncMoreBar();
  renderDrawer();
}

function syncMoreBar() {
  for (const [id, key] of [['whyBtn', 'why'], ['altBtn', 'alts'], ['planBtn', 'plan']]) {
    $(id).classList.toggle('on', S.drawer === key);
  }
}

function renderDrawer() {
  const t = selectedTime();
  const d = $('drawer');
  const wx = weatherAt(S.wx, t);

  if (S.drawer === 'sides') {
    const ranked = rankSides(wx);
    d.innerHTML = ranked.map(({ side, cond }) => `
      <button class="opt ${side.id === S.sideId ? 'on' : ''}" data-side="${side.id}">
        <span><span class="a">${side.name}</span><span class="b">${sideReason(side, cond, wx)}</span></span>
        <span class="c">${cond ? cond.combinedSeaM.toFixed(1) + 'm' : '—'}</span></button>`).join('');
    d.onclick = (e) => {
      const b = e.target.closest('[data-side]'); if (!b) return;
      S.sideId = b.dataset.side; S.autoSide = false; S.species = 'any';
      S.drawer = null; $('drawer').hidden = true; renderPlan();
    };
    return;
  }

  if (S.drawer === 'species') {
    const list = bestSpeciesOnSide(spotsOnSide(spotsForSite(S.spots, S.siteId), S.sideId));
    d.innerHTML = list.map((x) => `
      <button class="opt ${x.id === S.species ? 'on' : ''}" data-sp="${x.id}">
        <span><span class="a">${x.name}</span><span class="b">${targetReason(x)}</span></span>
        <span class="c">${outOfTen(x.score).toFixed(1)}</span></button>`).join('');
    d.onclick = (e) => {
      const b = e.target.closest('[data-sp]'); if (!b) return;
      S.species = b.dataset.sp; S.drawer = null; $('drawer').hidden = true; renderPlan();
    };
    return;
  }

  if (S.drawer === 'why') {
    const c = renderChain(t);
    if (!c.pick) { d.innerHTML = '<p class="note">Nothing to explain yet.</p>'; return; }
    const tide = tideAt(c.spot.coast, c.peak.t).features;
    d.innerHTML = `<div class="why">
      ${c.pick.positives.slice(0, 4).map((x) => `<div class="plus"><span class="m">+</span><span>${reasonText(x, tide, c.wx)}</span></div>`).join('')}
      ${c.pick.negatives.slice(0, 3).map((x) => `<div class="minus"><span class="m">&minus;</span><span>${reasonText(x, tide, c.wx)}</span></div>`).join('')}
      </div>
      <p class="note" style="margin-top:12px">Scored ${outOfTen(c.peak.score).toFixed(1)}/10 ·
      confidence ${c.pick.confidence}. Every weight here is still an estimate — it gets better once you have logged a season.</p>`;
    d.onclick = null;
    return;
  }

  if (S.drawer === 'alts') {
    const onSide = spotsOnSide(spotsForSite(S.spots, S.siteId), S.sideId);
    const rows = planAt(onSide, t, S.wx, S.mode)
      .filter((r) => S.species === 'any' || r.speciesId === S.species).slice(0, 6);
    d.innerHTML = rows.length ? rows.map((r) => {
      const w = windowAround(dayCurve([r.spot], S.dayStart, S.wx, S.mode, r.speciesId, S.siteId + r.spot.id), t);
      return `<button class="opt" data-spot="${r.spot.id}">
        <span><span class="a">${r.speciesName} · ${r.spotName}</span>
        <span class="b">${w ? clock(w.start) + '–' + clock(w.end) : 'no clear window'} · ${r.depthRangeM[0]}–${r.depthRangeM[1]} m</span></span>
        <span class="c">${outOfTen(r.score).toFixed(1)}</span></button>`;
    }).join('') : '<p class="note">No other options on this side.</p>';
    d.onclick = null;
    return;
  }

  if (S.drawer === 'plan') {
    const onSide = spotsOnSide(spotsForSite(S.spots, S.siteId), S.sideId);
    const week = weekOutlook(onSide.length ? onSide : spotsForSite(S.spots, S.siteId),
      nzMidnight(Date.now()), S.wx, S.mode, S.species, S.siteId + S.sideId);
    const best = Math.max(...week.map((x) => x.peak), 0.001);
    d.innerHTML = week.map((x) => `
      <button class="opt ${x.dayStart === S.dayStart ? 'on' : ''}" data-day="${x.dayStart}">
        <span><span class="a">${new Date(x.dayStart).toLocaleDateString('en-NZ', { weekday: 'long', day: 'numeric', month: 'short', timeZone: NZ })}</span>
        <span class="b">${x.peak > 0 ? `best ${clock(x.at)} · ${x.speciesName ?? ''} ${x.spotName ?? ''}` : 'nothing scoring'}</span></span>
        <span class="c">${outOfTen(x.peak).toFixed(1)}</span></button>`).join('');
    d.onclick = (e) => {
      const b = e.target.closest('[data-day]'); if (!b) return;
      S.dayStart = Number(b.dataset.day);
      const c = currentCurve(); const pk = peakOf(c);
      S.at = pk ? pk.t : S.dayStart + 6 * 3_600_000;
      S.drawer = null; $('drawer').hidden = true; renderPlan();
    };
  }
}

function renderPlan() {
  if (S.dayStart == null) S.dayStart = nzMidnight(Date.now());
  const t = selectedTime();
  $('hdrWhen').innerHTML = `${dayName(t)} <b>${clock(t)}</b> NZ`;

  renderChain(t);
  if (S.drawer) renderDrawer();

  const m = S.wxMeta;
  $('wxNote').innerHTML = !m || !m.data
    ? `<span class="caution">No weather — tap refresh while you have signal.</span>`
    : `${m.stale ? 'Cached' : 'Forecast'} ${clock(m.fetchedAt)} NZ · <button id="refreshWx"
        style="padding:4px 10px;font:400 11px var(--mono);border-radius:12px">refresh</button>`;
  const rb = document.getElementById('refreshWx');
  if (rb) rb.onclick = async () => { flash('Fetching…'); await refreshWeather(true); renderPlan(); };
}

const speciesName = (id) => (SPECIES.find((x) => x.id === id) || {}).name || id;

/** Turn a driver into something worth reading, using live values where we have them. */
function reasonText(d, tide, wx) {
  const pct = Math.round(d.suitability * 100);
  switch (d.key) {
    case 'current':
    case 'tidalMovement':
      return tide
        ? `Tide ${tide.direction === 'flood' ? 'running in' : 'running out'} at ${Math.round(tide.rateNormalised*100)}% of peak flow`
        : `Tidal flow ${pct}%`;
    case 'lowLight':
      return pct > 60 ? 'Inside the low-light window' : 'Light is up — past the best of it';
    case 'sst':
      return wx?.sstC !== undefined ? `Water ${wx.sstC.toFixed(1)}°C` : `Water temperature ${pct}%`;
    case 'windSea':
      return wx?.swellHeightM !== undefined ? `Sea ${wx.swellHeightM.toFixed(1)} m` : `Sea state ${pct}%`;
    case 'depth': return `${pct > 80 ? 'Right depth band' : 'Depth is workable'}`;
    case 'structure': return 'Hard on the structure';
    case 'slope': return 'Steep ground';
    case 'seabed': return 'Bottom suits';
    case 'season': return 'Out of their best months';
    case 'driftControl': return wx?.windSpeedKt !== undefined ? `Drift ${Math.round(wx.windSpeedKt)} kt wind` : 'Drift control';
    case 'pressureTrend': return 'Pressure steady';
    default: return `${d.label} ${pct}%`;
  }
}

/* ---------------------------------------------------------------- */

function renderSpots() {
  $('spotList').innerHTML = S.spots.map((s) => `
    <div class="hrow" data-spot="${s.id}">
      <div><b>${s.name}</b><br><span class="note">${s.depthM} m · ${s.seabed}${
        s.slopeDeg !== undefined ? ` · ${s.slopeDeg}° slope` : ''} · current ×${s.currentAmplification}</span></div>
      <span class="tag ${s.bathySource === 'chart' ? '' : 'est'}">${s.bathySource === 'chart' ? 'from chart' : originLabel(s)}</span>
    </div>`).join('');
  $('spotList').onclick = (e) => {
    const r = e.target.closest('[data-spot]'); if (!r) return;
    openSpot(S.spots.find((x) => x.id === r.dataset.spot));
  };
}

/**
 * Read real seabed shape from the chart contour service.
 *
 * Only fills what the chart can actually tell us. Bottom type is an inference
 * from shape, so it is offered but flagged — if you already set it, yours wins.
 */
async function doReadChart() {
  const lat = Number($('spLat').value), lon = Number($('spLon').value);
  if (!lat || !lon) { $('spChartOut').innerHTML = '<span class="caution">Set a position first.</span>'; return; }
  $('spChartOut').textContent = 'Reading contours…';
  try {
    const sea = await readChart(lat, lon);
    if (!sea) {
      $('spChartOut').innerHTML = '<span class="caution">Too few contours here to say anything useful. Enter values yourself.</span>';
      return;
    }
    $('spDepth').value = sea.depthM;
    $('spSeabed').value = sea.seabed;
    $('spCurrent').value = sea.currentAmplification;
    S.editingSpot = { ...S.editingSpot, slopeDeg: sea.slopeDeg, distToStructureM: sea.distToStructureM, rugosity: sea.rugosity, bathySource: 'chart' };
    $('spChartOut').innerHTML =
      `Chart: <b>${sea.depthM} m</b>, slope <b>${sea.slopeDeg}°</b>, biggest drop-off nearby <b>${sea.dropOffM} m</b>,
       structure <b>${sea.distToStructureM} m</b> away. Bottom type is inferred from shape — change it if you know better.`;
  } catch (err) {
    $('spChartOut').innerHTML = `<span class="caution">Couldn't reach the chart service (${err.message}). Needs signal.</span>`;
  }
}

function openSpot(spot) {
  S.editingSpot = spot;
  $('spLat').value = spot.lat.toFixed(4); $('spLon').value = spot.lon.toFixed(4);
  $('spChartOut').textContent = spot.bathySource === 'chart'
    ? 'Depth and slope came from chart contours.'
    : 'Pulls real depth contours for this position and fills the fields below.';
  $('spName').value = spot.name; $('spCoast').value = spot.coast;
  $('spDepth').value = spot.depthM; $('spSeabed').value = spot.seabed;
  $('spCurrent').value = spot.currentAmplification;
  $('spDelete').hidden = spot.origin !== 'yours';
  $('spotSheet').hidden = false;
}

async function saveSpot() {
  const s = confirmSpot({
    ...S.editingSpot,
    name: $('spName').value || S.editingSpot.name,
    lat: Number($('spLat').value) || S.editingSpot.lat,
    lon: Number($('spLon').value) || S.editingSpot.lon,
    coast: $('spCoast').value,
    depthM: Number($('spDepth').value) || S.editingSpot.depthM,
    seabed: $('spSeabed').value,
    currentAmplification: Number($('spCurrent').value) || 1,
  });
  S.spots = await upsertSpot(s);
  $('spotSheet').hidden = true; flash('Spot saved'); render();
}

async function removeSpot() {
  if (!confirm('Delete this spot?')) return;
  S.spots = await deleteSpot(S.editingSpot.id);
  $('spotSheet').hidden = true; render();
}

/* ---------------------------------------------------------------- */

function conditionsSnapshot(time = Date.now()) {
  const s = site();
  const snap = { capturedAt: Date.now(), source: 'live', missing: [] };
  const tf = tideAt('east', time).features;
  if (tf) {
    snap.tideHeightM = +tf.height.toFixed(2);
    snap.tidalMovement = +tf.rateNormalised.toFixed(3);
    snap.tidalDirection = tf.direction;
    snap.springNeapIndex = +tf.springNeapIndex.toFixed(3);
    snap.hoursFromHW = +tf.hoursFromHW.toFixed(2);
    snap.tideTimingUncertaintyMin = tf.timingUncertaintyMin;
  } else snap.missing.push('tide');

  const lf = lightFeaturesAt(time, s.lat, s.lon);
  snap.sunAltitudeDeg = +lf.sunAltitude.toFixed(2);
  snap.lowLightScore = +lf.lowLightScore.toFixed(3);
  snap.moonFraction = +lf.moonFraction.toFixed(3);
  snap.moonUp = lf.moonUp;

  const w = weatherAt(S.wx, time);
  if (w) {
    for (const k of ['sstC','windSpeedKt','windFromDeg','swellHeightM','swellFromDeg','swellPeriodS','pressureHpa','cloudPct']) {
      if (w[k] !== undefined) snap[k] = w[k];
    }
  } else {
    snap.missing.push('sstC', 'windSpeedKt', 'swellHeightM', 'pressureHpa');
  }
  return snap;
}

function position(timeout = 8000) {
  return new Promise((res) => {
    if (!navigator.geolocation) return res(undefined);
    navigator.geolocation.getCurrentPosition(
      (p) => res({ lat: p.coords.latitude, lon: p.coords.longitude, accuracyM: p.coords.accuracy, precision: 'exact' }),
      () => res(undefined), { enableHighAccuracy: true, timeout, maximumAge: 30_000 });
  });
}

const persist = () => (S.session ? putSession(S.session) : Promise.resolve());

async function doStart() {
  const targets = [...$('targetGrid').querySelectorAll('.on')].map((b) => b.dataset.target);
  S.session = startSession({
    launchSiteId: S.siteId, targetSpeciesIds: targets,
    method: $('methodSelect').value || undefined,
    intensity: $('intensitySelect').value || 'normal',
  });
  S.session.conditions = conditionsSnapshot(S.session.startTime);

  // Record what the engine predicted, so it can grade itself later.
  const picks = planAt(spotsForSite(S.spots, S.siteId), Date.now(), S.wx, S.mode).slice(0, 3);
  if (picks.length) {
    S.session.prediction = {
      madeAt: Date.now(), engineVersion: 'scoring-1.0',
      entries: picks.map((p) => ({
        speciesId: p.speciesId, spotId: p.spot.id,
        score: p.score, band: p.band, confidence: p.confidence,
      })),
    };
  }
  S.catches = [];
  await persist(); await setMeta('activeSessionId', S.session.id);
  position().then(async (pos) => { if (pos && S.session) { S.session.segments[0].position = pos; await persist(); } });
  renderLog();
}

async function doEnd() {
  if (!S.session || !confirm('End this session?')) return;
  S.session = endSession(S.session);
  S.session.note = $('debriefNote').value || undefined;
  const r = Number($('ratingSelect').value); if (r) S.session.subjectiveRating = r;
  await persist(); await setMeta('activeSessionId', null);
  const sum = summariseSession(S.session, S.catches);
  S.session = null; S.catches = []; $('debriefNote').value = '';
  renderLog();
  alert([
    `Duration ${sum.durationHours.toFixed(1)} h · rod in water ${sum.effortHours.toFixed(1)} h`,
    `${sum.totalCatches} fish`,
    ...sum.species.map((c) => `${c.speciesId}: ${c.count} in ${c.targetedHours.toFixed(1)} targeted h = ${c.cpue.toFixed(2)}/h`),
    sum.blankWithContact ? 'Blank, but contact was made — presentation, not absence.' : '',
  ].filter(Boolean).join('\n'));
}

async function doPauseResume() {
  const paused = S.session.segments.every((x) => x.endTime !== undefined);
  S.session = paused ? resumeEffort(S.session) : pauseEffort(S.session);
  await persist(); renderLog();
}

async function doSwitch() {
  const targets = [...$('switchTargets').querySelectorAll('.on')].map((b) => b.dataset.target);
  const change = {};
  if (targets.length) change.targetSpeciesIds = targets;
  if ($('switchMethod').value) change.method = $('switchMethod').value;
  S.session = switchEffort(S.session, change);
  await persist(); $('switchPanel').hidden = true; renderLog();
}

async function logObservation(kind) {
  if (!S.session) return;
  const speciesId = kind === 'follow' ? (prompt('Which species followed?') || undefined) : undefined;
  S.session = addObservation(S.session, { time: Date.now(), kind, speciesId });
  await persist(); renderLog(); flash(`${kind} logged`);
}

function openCatch(id) {
  if (!S.session) { flash('Start a session first'); return; }
  S.pendingSpecies = id;
  $('catchTitle').textContent = SPECIES.find((s) => s.id === id)?.name ?? id;
  $('catchLength').value = ''; $('catchDepth').value = ''; $('catchLure').value = '';
  toggleKeep(true); $('catchSheet').hidden = false;
}

function toggleKeep(k) {
  S.pendingKept = k;
  $('quickKeep').classList.toggle('on', k);
  $('quickRelease').classList.toggle('on', !k);
}

async function saveCatch() {
  const time = Date.now();
  const open = S.session.segments.filter((x) => x.endTime === undefined);
  const segmentId = (open.length ? open[open.length - 1] : S.session.segments[S.session.segments.length - 1]).id;
  const rec = {
    id: newId('cat'), schemaVersion: SCHEMA_VERSION, sessionId: S.session.id, segmentId,
    time, speciesId: S.pendingSpecies, kept: S.pendingKept, conditions: conditionsSnapshot(time),
  };
  const len = Number($('catchLength').value); if (len) rec.lengthCm = len;
  const dep = Number($('catchDepth').value); if (dep) rec.depthM = dep;
  const lure = $('catchLure').value.trim(); if (lure) rec.lure = lure;
  await putCatch(rec); S.catches.push(rec);
  $('catchSheet').hidden = true; renderLog(); flash(`${rec.speciesId} logged`);
  position().then(async (p) => { if (p) { rec.position = p; await putCatch(rec); } });
}

function renderLog() {
  const active = Boolean(S.session);
  $('preSession').hidden = active; $('inSession').hidden = !active;
  if (!active) { renderHistory(); return; }

  const sum = summariseSession(S.session, S.catches);
  const paused = S.session.segments.every((x) => x.endTime !== undefined);
  $('elapsed').textContent = fmt(Date.now() - S.session.startTime);
  $('effort').textContent = `${sum.effortHours.toFixed(1)} h rod in water`;
  $('catchCount').textContent = String(sum.totalCatches);
  $('pauseBtn').textContent = paused ? 'RESUME' : 'PAUSE';
  const seg = S.session.segments[S.session.segments.length - 1];
  $('currentTarget').textContent =
    seg.targetSpeciesIds.map((i) => SPECIES.find((x) => x.id === i)?.name || i).join(', ') || 'Opportunistic';
  $('cpueList').innerHTML = cpueBySpecies(S.session, S.catches).map((c) =>
    `<div class="cpue"><span>${c.speciesId}</span><span>${c.count} in ${c.targetedHours.toFixed(1)}h — <b>${c.cpue.toFixed(2)}/h</b></span></div>`).join('')
    || '<div class="muted">No effort recorded yet</div>';
  const obs = Object.entries(sum.observationCounts);
  $('obsSummary').textContent = obs.length ? obs.map(([k, v]) => `${k} ×${v}`).join(', ') : 'none';
}

async function renderHistory() {
  const sessions = (await allSessions()).slice(0, 20);
  if (!sessions.length) { $('history').innerHTML = '<div class="muted">No sessions logged yet.</div>'; return; }
  const rows = await Promise.all(sessions.map(async (s) => {
    const sum = summariseSession(s, await catchesFor(s.id));
    const d = new Date(s.startTime);
    const tag = sum.blankWithContact ? '<span class="tag contact">blank + contact</span>'
      : sum.isBlank ? '<span class="tag blank">blank</span>' : `<span class="tag">${sum.totalCatches} fish</span>`;
    return `<div class="hrow"><div><b>${d.toLocaleDateString('en-NZ', { timeZone: NZ })}</b> ${clock(s.startTime)}
      <br><span class="muted">${sum.effortHours.toFixed(1)} h</span></div>${tag}</div>`;
  }));
  $('history').innerHTML = rows.join('');
  $('historyNote').textContent = `${sessions.length} sessions. Blanks count — they are the records the model needs most.`;
}

async function doExport() {
  const blob = new Blob([JSON.stringify(await exportAll(), null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `aotea-log-${new Date().toISOString().slice(0, 10)}.json`;
  a.click(); URL.revokeObjectURL(a.href);
}

async function doImport(e) {
  const f = e.target.files && e.target.files[0]; if (!f) return;
  try { const r = await importAll(JSON.parse(await f.text())); flash(`Imported ${r.sessions} sessions`); render(); }
  catch (err) { alert(`Import failed: ${err.message}`); }
  e.target.value = '';
}

if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
boot();
