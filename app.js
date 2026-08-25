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
import { bearingDistance, hasMapCache, loadMapContours, mapSvg } from './map.js';
import { rankSides, sideConditions, sideReason, spotsOnSide, SIDES } from './sides.js';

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
  mapLines: null, selectedSpotId: null, showDetail: false,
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
  // Bring back a previously downloaded chart without asking again.
  try { if (await hasMapCache()) { S.mapLines = await loadMapContours(); } } catch {}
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
  $('siteSelect').innerHTML = siteOpts;
  $('logSite').innerHTML = siteOpts;
  $('siteSelect').value = S.siteId;
  $('logSite').value = S.siteId;
  $('siteSelect').onchange = async (e) => {
    S.siteId = e.target.value; $('logSite').value = S.siteId;
    await setMeta('lastSite', S.siteId); await refreshWeather(false); render();
  };
  $('logSite').onchange = (e) => { S.siteId = e.target.value; $('siteSelect').value = S.siteId; };
  $('modeSelect').onchange = (e) => { S.mode = e.target.value; S.species = 'any'; renderPlan(); };
  $('refreshWx').onclick = async () => { flash('Fetching forecast…'); await refreshWeather(true); renderPlan(); };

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

  wireScrub();
  $('detailToggle').onclick = () => {
    S.showDetail = !S.showDetail;
    $('detail').hidden = !S.showDetail;
    $('detailToggle').setAttribute('aria-expanded', String(S.showDetail));
    $('detailToggle').textContent = S.showDetail ? 'Hide the detail' : 'Show the detail';
    if (S.showDetail) renderPlan();
  };
  $('loadMap').onclick = doLoadMap;
  $('nowBtn').onclick = () => { S.dayStart = nzMidnight(Date.now()); S.at = Date.now(); renderPlan(); };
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

/* ---- step 1: which side ---- */

/**
 * The side decision comes first because it is the one that can rule everything
 * else out. No amount of tide or season helps if the coast you would fish is
 * blown out.
 */
function renderSides(t) {
  const wx = weatherAt(S.wx, t);
  const ranked = rankSides(wx);

  // Follow the conditions unless the angler has overridden.
  if (S.autoSide) S.sideId = ranked[0]?.side.id ?? 'east';

  $('sideList').innerHTML = ranked.map(({ side, cond }) => {
    const on = side.id === S.sideId;
    const lv = cond ? cond.shelter.level : 2;
    return `<button class="sideRow ${on ? 'on' : ''}" data-side="${side.id}" aria-pressed="${on}">
      <span class="nm">${side.name}<span class="rs">${sideReason(side, cond, wx)}</span></span>
      <span class="sea lv${lv}">${cond ? cond.combinedSeaM.toFixed(1) + ' m' : '—'}
        <span class="lb">${cond ? cond.shelter.label : 'no forecast'}</span></span>
    </button>`;
  }).join('');

  $('sideList').onclick = (e) => {
    const b = e.target.closest('[data-side]'); if (!b) return;
    S.sideId = b.dataset.side;
    S.autoSide = false;          // you have chosen; stop moving it under you
    S.selectedSpotId = null;
    renderPlan();
  };

  return ranked;
}

/* ---- step 2: what to target on that side ---- */

function renderSpeciesStep(t) {
  const onSide = spotsOnSide(spotsForSite(S.spots, S.siteId), S.sideId);
  if (!onSide.length) {
    $('speciesList').innerHTML = `<p class="note">No spots saved on this side yet —
      add one on the Spots tab and it will start ranking here.</p>`;
    return [];
  }

  // Best achievable score per species on this side, across the whole day.
  const day = dayCurve(onSide, S.dayStart, S.wx, S.mode, 'any', S.siteId + S.sideId);
  const perSpecies = new Map();
  for (let hr = 0; hr <= 24; hr += 1) {
    const at = S.dayStart + hr * 3_600_000;
    for (const r of planAt(onSide, at, S.wx, S.mode)) {
      const cur = perSpecies.get(r.speciesId);
      if (!cur || r.score > cur.score) {
        perSpecies.set(r.speciesId, { score: r.score, at, name: r.speciesName, spot: r.spot, pick: r });
      }
    }
  }
  const list = [...perSpecies.entries()]
    .map(([id, v]) => ({ id, ...v }))
    .sort((a, b) => b.score - a.score);

  if (!list.length) { $('speciesList').innerHTML = '<p class="note">Nothing scoring on this side today.</p>'; return []; }

  if (S.species !== 'any' && !list.some((x) => x.id === S.species)) S.species = 'any';
  const chosen = S.species === 'any' ? list[0].id : S.species;

  $('speciesList').innerHTML = list.slice(0, 4).map((x) => {
    const on = x.id === chosen;
    const top = x.pick.positives[0];
    return `<button class="tgtRow ${on ? 'on' : ''}" data-sp="${x.id}" aria-pressed="${on}">
      <span class="nm">${x.name}<span class="rs">best around ${clock(x.at)}${
        top ? ' · ' + reasonText(top, tideAt(x.spot.coast, x.at).features, weatherAt(S.wx, x.at)).toLowerCase() : ''}</span></span>
      <span class="sc">${outOfTen(x.score).toFixed(1)}</span>
    </button>`;
  }).join('');

  $('speciesList').onclick = (e) => {
    const b = e.target.closest('[data-sp]'); if (!b) return;
    S.species = b.dataset.sp;
    S.selectedSpotId = null;
    renderPlan();
  };

  return list;
}

/* ---- the answer: plain language, before any chart ---- */

/**
 * Verdict.
 *
 * The score alone never answered "should I go" because it has no reference.
 * Comparing today's peak against the week's gives it one, and that comparison
 * is the thing worth saying out loud.
 */
function verdictFor(todayPeak, weekPeaks) {
  const best = Math.max(...weekPeaks, 0.0001);
  const ratio = todayPeak / best;
  if (ratio >= 0.95) return { cls: 'go', text: 'Best of the week' };
  if (ratio >= 0.8) return { cls: 'go', text: 'Worth going' };
  if (ratio >= 0.6) return { cls: 'ok', text: 'Fishable' };
  return { cls: 'wait', text: 'Better days coming' };
}

function renderAnswer(t) {
  const s = site();
  const usable = spotsOnSide(spotsForSite(S.spots, S.siteId), S.sideId);
  if (!usable.length) { $('answer').innerHTML = ''; return null; }
  const curve = dayCurve(usable, S.dayStart, S.wx, S.mode, S.species, S.siteId + S.sideId);
  const dayPeak = peakOf(curve);

  if (!dayPeak || dayPeak.score <= 0) {
    $('answer').innerHTML = `<p class="lead">Nothing scoring here today.
      Try the other trip type, or add a spot you actually fish on the Spots tab.</p>`;
    return null;
  }

  // Anchor the day against the week.
  const week = weekOutlook(usable, nzMidnight(Date.now()), S.wx, S.mode, S.species, S.siteId + S.sideId);
  const v = verdictFor(dayPeak.score, week.map((d) => d.peak));

  const win = windowAround(curve, dayPeak.t);
  const spot = usable.find((x) => x.id === dayPeak.spotId) || usable[0];
  const bd = bearingDistance(s, spot);
  const leave = win ? leaveTimeFor(s, spot, win.start) : null;
  const pick = planAt([spot], dayPeak.t, S.wx, S.mode).find((r) => r.speciesId === dayPeak.speciesId);

  const sameDay = S.dayStart === nzMidnight(Date.now());
  const whenWord = sameDay ? 'today' : dayName(S.dayStart);

  $('answer').innerHTML = `
    <div class="verdict ${v.cls}">${v.text}</div>
    <p class="lead"><span class="where">${dayPeak.spotName}</span>${
      win ? `, between <b>${clock(win.start)}</b> and <b>${clock(win.end)}</b> ${whenWord}` : ` ${whenWord}`}.</p>
    <div class="facts">
      ${leave ? `<div class="fact">Leave <b>${clock(leave.time)}</b></div>` : ''}
      <div class="fact"><b>${bd.nm.toFixed(1)} nm</b> ${bd.compass}</div>
      ${pick ? `<div class="fact">Fish <b>${pick.depthRangeM[0]}–${pick.depthRangeM[1]} m</b></div>` : ''}
      ${pick ? `<div class="fact">${pick.suggestedMethods[0]}</div>` : ''}
      <div class="fact"><b>${outOfTen(dayPeak.score).toFixed(1)}</b>/10</div>
    </div>
    ${pick && pick.positives.length ? `<div class="why" style="margin-top:12px">
      ${pick.positives.slice(0, 2).map((d) => `<div class="plus"><span class="m">+</span><span>${
        reasonText(d, tideAt(spot.coast, dayPeak.t).features, weatherAt(S.wx, dayPeak.t))}</span></div>`).join('')}
      ${pick.negatives.slice(0, 1).map((d) => `<div class="minus"><span class="m">&minus;</span><span>${
        reasonText(d, tideAt(spot.coast, dayPeak.t).features, weatherAt(S.wx, dayPeak.t))}</span></div>`).join('')}
    </div>` : ''}`;

  return { spot, dayPeak, win };
}

/* ---- the map ---- */

async function doLoadMap() {
  const out = document.getElementById('mapEmpty');
  if (out) out.textContent = 'Downloading…';
  try {
    S.mapLines = await loadMapContours();
    renderPlan();
    flash('Chart contours added');
  } catch (err) {
    // Say which failure it is. "Blocked" and "offline" need different responses
    // and a generic message leaves you guessing.
    const blocked = err.message === 'blocked-or-offline';
    if (out) {
      out.innerHTML = blocked
        ? `The chart service won't allow the download from this site. The map still
           works — it just shows relative positions rather than seabed shape.`
        : `Chart download failed (${err.message}). The map still works without it.`;
      out.className = 'note caution';
    }
  }
}

function renderMap(selectedId) {
  const usable = spotsForSite(S.spots, S.siteId);
  $('mapBody').innerHTML = mapSvg(S.mapLines, usable, { site: site(), selectedId })
    + (S.mapLines ? '' : `<div style="padding:10px 12px 12px">
        <button id="loadMap" style="width:100%">Add chart contours</button>
        <p class="note" id="mapEmpty" style="margin:8px 0 0">Optional. Adds seabed shape when you have signal.</p>
      </div>`);
  const btn = document.getElementById('loadMap');
  if (btn) btn.onclick = doLoadMap;
  $('mapBody').onclick = (e) => {
    const g = e.target.closest('[data-spot]'); if (!g) return;
    S.selectedSpotId = g.dataset.spot;
    renderPlan();
  };
}

/* ---- the day scrubber: direct manipulation beats discrete chips ---- */

const SCRUB_W = 360, SCRUB_H = 150, SCRUB_PAD = 4;

function wireScrub() {
  const svg = $('scrubSvg');
  const posToTime = (clientX) => {
    const r = svg.getBoundingClientRect();
    const f = Math.min(1, Math.max(0, (clientX - r.left) / r.width));
    return S.dayStart + f * 86_400_000;
  };
  const move = (e) => {
    if (!S.dragging) return;
    const x = e.touches ? e.touches[0].clientX : e.clientX;
    S.at = posToTime(x);
    drawScrub();          // cheap: redraw only the marker layer
    updateScrubHead();
    e.preventDefault();
  };
  const up = () => { if (!S.dragging) return; S.dragging = false; renderPlan(); };

  const down = (e) => {
    S.dragging = true;
    const x = e.touches ? e.touches[0].clientX : e.clientX;
    S.at = posToTime(x); drawScrub(); updateScrubHead();
  };
  svg.addEventListener('mousedown', down);
  svg.addEventListener('touchstart', down, { passive: true });
  window.addEventListener('mousemove', move);
  window.addEventListener('touchmove', move, { passive: false });
  window.addEventListener('mouseup', up);
  window.addEventListener('touchend', up);

  // Keyboard: 15-minute steps, so the control is usable without a pointer.
  svg.addEventListener('keydown', (e) => {
    const d = { ArrowLeft: -1, ArrowRight: 1, ArrowDown: -4, ArrowUp: 4 }[e.key];
    if (!d) return;
    S.at = Math.min(S.dayStart + 86_400_000, Math.max(S.dayStart, S.at + d * 15 * 60_000));
    renderPlan(); e.preventDefault();
  });
}

function currentCurve() {
  const onSide = spotsOnSide(spotsForSite(S.spots, S.siteId), S.sideId);
  return dayCurve(onSide.length ? onSide : spotsForSite(S.spots, S.siteId),
    S.dayStart, S.wx, S.mode, S.species, S.siteId + S.sideId);
}

function updateScrubHead() {
  const curve = currentCurve();
  $('scrubTime').textContent = clock(S.at);
  $('scrubDay').textContent = dayName(S.at);
  const v = outOfTen(scoreAt(curve, S.at));
  $('scrubScore').innerHTML = `${v.toFixed(1)}<small>/10</small>`;
}

/**
 * Draw the day: night shading, the fishing-score curve, the tide beneath it,
 * the window shaded, and the scrub marker.
 *
 * Night shading is the detail that makes it readable at a glance — you can see
 * the dawn window sitting on the light transition rather than having to work
 * out where sunrise falls.
 */
function drawScrub() {
  const svg = $('scrubSvg');
  const curve = currentCurve();
  const s = site();
  const X = (t) => SCRUB_PAD + ((t - S.dayStart) / 86_400_000) * (SCRUB_W - SCRUB_PAD * 2);

  // score band occupies the top, tide a strip beneath it
  const SY0 = 8, SY1 = 96, TY0 = 104, TY1 = 132;
  const peak = peakOf(curve);
  const maxScore = Math.max(0.12, peak ? peak.score : 0.12);
  const sy = (v) => SY1 - (v / maxScore) * (SY1 - SY0);

  const scorePath = curve.map((p, i) => `${i ? 'L' : 'M'}${X(p.t).toFixed(1)},${sy(p.score).toFixed(1)}`).join('');
  const scoreArea = `${scorePath}L${X(curve[curve.length - 1].t).toFixed(1)},${SY1}L${X(curve[0].t).toFixed(1)},${SY1}Z`;

  const tide = tideCurve(S.species === 'any' ? 'east' : (bestSpotCoast() || 'east'), S.dayStart);
  let tidePath = '';
  if (tide.length) {
    const hs = tide.map((p) => p.h), lo = Math.min(...hs), hi = Math.max(...hs);
    const ty = (h) => TY1 - ((h - lo) / (hi - lo || 1)) * (TY1 - TY0);
    tidePath = tide.map((p, i) => `${i ? 'L' : 'M'}${X(p.t).toFixed(1)},${ty(p.h).toFixed(1)}`).join('');
  }

  // night bands from real solar altitude
  let night = '';
  let runStart = null;
  for (let t = S.dayStart; t <= S.dayStart + 86_400_000; t += 20 * 60_000) {
    const dark = lightFeaturesAt(t, s.lat, s.lon).sunAltitude < -6;
    if (dark && runStart === null) runStart = t;
    if ((!dark || t >= S.dayStart + 86_400_000) && runStart !== null) {
      night += `<rect x="${X(runStart).toFixed(1)}" y="${SY0}" width="${Math.max(1, X(t) - X(runStart)).toFixed(1)}" height="${TY1 - SY0}" fill="#000" opacity=".22"/>`;
      runStart = null;
    }
  }

  const win = windowAround(curve, S.at);
  const band = win
    ? `<rect x="${X(win.start).toFixed(1)}" y="${SY0}" width="${Math.max(2, X(win.end) - X(win.start)).toFixed(1)}"
         height="${SY1 - SY0}" fill="var(--buff)" opacity=".22"/>` : '';

  const nowX = X(Math.min(Math.max(Date.now(), S.dayStart), S.dayStart + 86_400_000));
  const showNow = Date.now() >= S.dayStart && Date.now() <= S.dayStart + 86_400_000;
  const atX = X(S.at);

  const ticks = [0, 6, 12, 18, 24].map((h) => {
    const t = S.dayStart + h * 3_600_000;
    return `<text x="${X(t).toFixed(1)}" y="147" fill="var(--dim)" font-size="9" font-family="ui-monospace,monospace"
      text-anchor="${h === 0 ? 'start' : h === 24 ? 'end' : 'middle'}">${String(h % 24).padStart(2, '0')}</text>`;
  }).join('');

  svg.innerHTML = `
    ${night}${band}
    <path d="${scoreArea}" fill="var(--buff)" opacity=".13"/>
    <path d="${scorePath}" fill="none" stroke="var(--buff)" stroke-width="2" stroke-linejoin="round"/>
    ${tidePath ? `<path d="${tidePath}" fill="none" stroke="var(--dim)" stroke-width="1.25" opacity=".85"/>` : ''}
    ${showNow ? `<line x1="${nowX.toFixed(1)}" y1="${SY0}" x2="${nowX.toFixed(1)}" y2="${TY1}"
        stroke="var(--caution)" stroke-width="1" stroke-dasharray="2 3" opacity=".8"/>` : ''}
    <line x1="${atX.toFixed(1)}" y1="${SY0 - 4}" x2="${atX.toFixed(1)}" y2="${TY1 + 2}" stroke="var(--paper)" stroke-width="1.5"/>
    <circle cx="${atX.toFixed(1)}" cy="${sy(scoreAt(curve, S.at)).toFixed(1)}" r="5" fill="var(--paper)"/>
    ${ticks}`;
}

function bestSpotCoast() {
  const c = currentCurve();
  const p = peakOf(c);
  if (!p?.spotId) return null;
  return (S.spots.find((x) => x.id === p.spotId) || {}).coast;
}

/** Seven days at a glance — this is what gives the score a reference point. */
function drawWeek() {
  const first = nzMidnight(Date.now());
  const week = weekOutlook(spotsForSite(S.spots, S.siteId), first, S.wx, S.mode, S.species, S.siteId);
  const best = Math.max(...week.map((d) => d.peak), 0.001);
  $('weekStrip').innerHTML = week.map((d) => {
    const h = Math.max(3, Math.round((d.peak / best) * 34));
    const on = d.dayStart === S.dayStart;
    return `<button data-day="${d.dayStart}" class="${on ? 'on' : ''} ${d.peak >= best * 0.999 ? 'best' : ''}"
      aria-label="${dayName(d.dayStart)}, peak ${outOfTen(d.peak).toFixed(1)} out of 10">
      <span class="d">${dayName(d.dayStart)}</span>
      <span class="bar"><span class="fill" style="height:${h}px"></span></span>
      <span class="v">${outOfTen(d.peak).toFixed(1)}</span></button>`;
  }).join('');
  $('weekStrip').onclick = (e) => {
    const b = e.target.closest('[data-day]'); if (!b) return;
    S.dayStart = Number(b.dataset.day);
    const c = dayCurve(spotsForSite(S.spots, S.siteId), S.dayStart, S.wx, S.mode, S.species, S.siteId);
    const pk = peakOf(c);
    S.at = pk ? pk.t : S.dayStart + 6 * 3_600_000;   // land on the day's best
    renderPlan();
  };
}

function renderPlan() {
  if (S.dayStart == null) S.dayStart = nzMidnight(Date.now());
  const t = selectedTime();
  const s = site();
  const usable = spotsForSite(S.spots, S.siteId);
  const all = planAt(usable, t, S.wx, S.mode);

  $('hdrWhen').innerHTML = `${dayName(t)} <b>${clock(t)}</b> NZ`;

  renderSides(t);
  renderSpeciesStep(t);
  const answer = renderAnswer(t);
  renderMap(S.selectedSpotId || answer?.spot?.id);

  if (S.showDetail) {
    drawScrub();
    updateScrubHead();
    if (!S.dragging) requestAnimationFrame(() => { try { drawWeek(); } catch {} });
  }

  // Filter to the species you asked for. 'any' keeps the best pairing per spot.
  let rows;
  if (S.species === 'any') {
    const seen = new Set();
    rows = all.filter((r) => (seen.has(r.spot.id) ? false : seen.add(r.spot.id)));
  } else {
    rows = all.filter((r) => r.speciesId === S.species);
  }
  rows = rows.slice(0, 6);

  if (!rows.length) {
    const name = S.species === 'any' ? 'anything' : speciesName(S.species);
    $('resultsWrap').innerHTML = `<div class="card"><p class="note">
      No ${name} scoring here at this time — out of season, wrong water temperature,
      or no spot in the right depth. Try another time or the other trip type.</p></div>`;
    return;
  }

  $('resultsWrap').innerHTML = rows.map((r, i) => {
    const win = windowFor(r.spot, r.speciesId, t, S.wx, S.mode);
    const leave = win ? leaveTimeFor(s, r.spot, win.start) : null;
    const tide = tideAt(r.spot.coast, t).features;
    const wx = weatherAt(S.wx, t);
    const est = r.spot.provisional ? ' <span class="tag est">est</span>' : '';
    const why = [
      ...r.positives.slice(0, 3).map((d) => `<div class="plus"><span class="m">+</span><span>${reasonText(d, tide, wx)}</span></div>`),
      ...r.negatives.slice(0, 2).map((d) => `<div class="minus"><span class="m">&minus;</span><span>${reasonText(d, tide, wx)}</span></div>`),
    ].join('');
    return `<div class="res" data-i="${i}" aria-expanded="${i === 0}" tabindex="0" role="button">
      <div class="head">
        <div>
          ${S.species === 'any' ? `<div class="sp">${r.speciesName}</div>` : ''}
          <div class="place">${r.spotName}${est}</div>
        </div>
        <div class="val">${outOfTen(r.score).toFixed(1)}</div>
      </div>
      <div class="meta">
        <span>${win ? `${clock(win.start)}–${clock(win.end)}` : 'no clear window'}</span>
        <span>${r.depthRangeM[0]}–${r.depthRangeM[1]} m</span>
      </div>
      <div class="body">
        <div class="spec" style="margin:12px 0 6px">
          <div><span>Leave</span> ${leave ? clock(leave.time) : '—'}</div>
          <div><span>Run</span> ${leave ? leave.nm.toFixed(1) + ' nm' : '—'}</div>
          <div><span>Method</span> ${r.suggestedMethods[0]}</div>
        </div>
        ${i === 0 ? `<div class="curveKey"><span>Tide — ${tideAt(r.spot.coast, t).port.name}</span><span>window shaded</span></div>
          ${tideCurveSvg(r.spot.coast, nzMidnight(t), win, Date.now())}` : ''}
        <div class="why">${why}</div>
      </div>
      <div class="chev">${i === 0 ? '' : 'tap for detail'}</div>
    </div>`;
  }).join('');

  $('resultsWrap').onclick = (e) => {
    const row = e.target.closest('.res'); if (!row) return;
    const open = row.getAttribute('aria-expanded') === 'true';
    row.setAttribute('aria-expanded', String(!open));
    row.querySelector('.chev').textContent = open ? 'tap for detail' : '';
  };

  const m = S.wxMeta;
  $('wxNote').innerHTML = !m || !m.data
    ? `<span class="caution">No weather yet — tide and light only. Tap refresh while you have signal.</span>`
    : `${m.stale ? '<span class="caution">Cached forecast</span>' : 'Forecast'} ${clock(m.fetchedAt)} · NZ time · ranking, not a probability`;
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
