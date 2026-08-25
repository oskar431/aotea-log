/**
 * Aotea fishing log — UI.
 *
 * Design constraints, in priority order:
 *   1. Logging a catch takes under five seconds with wet hands on a moving boat.
 *   2. Nothing requires network.
 *   3. Nothing is lost if the phone dies mid-session — state persists on every
 *      mutation, not at END SESSION.
 *
 * Deliberately ugly. Every minute spent on styling before November is a minute
 * not spent collecting data that cannot be recovered later.
 */

import {
  allSessions, catchesFor, exportAll, getMeta, importAll,
  putCatch, putSession, setMeta,
} from './db.js';
import {
  LAUNCH_SITES, captureConditions, currentPosition,
  describeConditions, initTide, siteById,
} from './conditions.js';
import {
  addObservation, cpueBySpecies, endSession, newId, pauseEffort,
  resumeEffort, startSession, summariseSession, switchEffort,
} from './lib/log/session.js';
import { SCHEMA_VERSION } from './lib/log/types.js';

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
  ['liveBait', 'Live bait'], ['softPlastic', 'Soft plastic'],
  ['strayline', 'Strayline'], ['slowJig', 'Slow jig'],
  ['mechanicalJig', 'Mech jig'], ['topwater', 'Topwater'],
  ['trolling', 'Trolling'], ['ledgerRig', 'Ledger'],
  ['deepDrop', 'Deep drop'], ['other', 'Other'],
];

const OBSERVATIONS = [
  ['follow', 'Follow'], ['workup', 'Workup'], ['baitSchool', 'Bait'],
  ['birdsWorking', 'Birds'], ['currentLine', 'Current line'],
  ['dirtyWater', 'Dirty water'],
];

const $ = (id) => document.getElementById(id);
const state = { session: null, catches: [], siteId: 'medlands', pendingSpecies: null };

/* ------------------------------------------------------------------ */

async function boot() {
  try {
    await initTide();
  } catch (e) {
    banner('Tide data failed to load — conditions will be incomplete', 'warn');
  }

  state.siteId = (await getMeta('lastSite')) || 'medlands';

  const activeId = await getMeta('activeSessionId');
  if (activeId) {
    const sessions = await allSessions();
    const s = sessions.find((x) => x.id === activeId && !x.endTime);
    if (s) {
      state.session = s;
      state.catches = await catchesFor(s.id);
    }
  }

  buildStaticUi();
  render();
  setInterval(render, 15_000);
}

function banner(msg, kind = 'info') {
  const el = $('banner');
  el.textContent = msg;
  el.className = `banner ${kind}`;
  el.hidden = false;
}

/* ------------------------------------------------------------------ */

function buildStaticUi() {
  $('siteSelect').innerHTML = LAUNCH_SITES.map(
    (s) => `<option value="${s.id}">${s.name}</option>`,
  ).join('');
  $('siteSelect').value = state.siteId;
  $('siteSelect').onchange = async (e) => {
    state.siteId = e.target.value;
    await setMeta('lastSite', state.siteId);
    render();
  };

  $('targetGrid').innerHTML = SPECIES.slice(0, 9)
    .map((s) => `<button class="chip" data-target="${s.id}">${s.name}</button>`)
    .join('');
  $('targetGrid').onclick = (e) => {
    const b = e.target.closest('[data-target]');
    if (b) b.classList.toggle('on');
  };

  $('methodSelect').innerHTML =
    '<option value="">Method…</option>' +
    METHODS.map(([v, l]) => `<option value="${v}">${l}</option>`).join('');

  $('speciesGrid').innerHTML = SPECIES.map(
    (s) =>
      `<button class="species" data-species="${s.id}"><b>${s.short}</b><span>${s.name}</span></button>`,
  ).join('');
  $('speciesGrid').onclick = (e) => {
    const b = e.target.closest('[data-species]');
    if (b) openCatch(b.dataset.species);
  };

  $('obsGrid').innerHTML = OBSERVATIONS.map(
    ([v, l]) => `<button class="chip" data-obs="${v}">${l}</button>`,
  ).join('');
  $('obsGrid').onclick = (e) => {
    const b = e.target.closest('[data-obs]');
    if (b) logObservation(b.dataset.obs);
  };

  $('startBtn').onclick = doStart;
  $('endBtn').onclick = doEnd;
  $('pauseBtn').onclick = doPauseResume;
  $('switchBtn').onclick = () => $('switchPanel').hidden = !$('switchPanel').hidden;
  $('applySwitch').onclick = doSwitch;
  $('saveCatch').onclick = saveCatch;
  $('cancelCatch').onclick = () => ($('catchSheet').hidden = true);
  $('exportBtn').onclick = doExport;
  $('importFile').onchange = doImport;
  $('quickKeep').onclick = () => toggleKeep(true);
  $('quickRelease').onclick = () => toggleKeep(false);
}

/* ------------------------------------------------------------------ */

async function persist() {
  if (state.session) await putSession(state.session);
}

async function doStart() {
  const targets = [...$('targetGrid').querySelectorAll('.on')].map(
    (b) => b.dataset.target,
  );
  const intensity = $('intensitySelect').value || 'normal';
  const method = $('methodSelect').value || undefined;

  state.session = startSession({
    launchSiteId: state.siteId,
    targetSpeciesIds: targets,
    method,
    intensity,
  });
  state.session.conditions = captureConditions(state.siteId, state.session.startTime);
  state.catches = [];

  await persist();
  await setMeta('activeSessionId', state.session.id);

  currentPosition().then(async (pos) => {
    if (!pos || !state.session) return;
    state.session.segments[0].position = pos;
    await persist();
  });

  render();
}

async function doEnd() {
  if (!state.session) return;
  if (!confirm('End this session?')) return;
  state.session = endSession(state.session);
  state.session.note = $('debriefNote').value || undefined;
  const rating = Number($('ratingSelect').value);
  if (rating) state.session.subjectiveRating = rating;
  await persist();
  await setMeta('activeSessionId', null);
  const summary = summariseSession(state.session, state.catches);
  state.session = null;
  state.catches = [];
  $('debriefNote').value = '';
  render();
  showSummary(summary);
}

async function doPauseResume() {
  if (!state.session) return;
  const paused = state.session.segments.every((s) => s.endTime !== undefined);
  state.session = paused
    ? resumeEffort(state.session)
    : pauseEffort(state.session);
  await persist();
  render();
}

async function doSwitch() {
  if (!state.session) return;
  const targets = [...$('switchTargets').querySelectorAll('.on')].map(
    (b) => b.dataset.target,
  );
  const change = {};
  if (targets.length) change.targetSpeciesIds = targets;
  const m = $('switchMethod').value;
  if (m) change.method = m;
  const d = Number($('switchDepth').value);
  if (d) change.depthM = d;
  state.session = switchEffort(state.session, change);
  await persist();
  $('switchPanel').hidden = true;
  render();
}

async function logObservation(kind) {
  if (!state.session) return;
  const speciesId =
    kind === 'follow'
      ? prompt('Which species followed? (leave blank if unsure)') || undefined
      : undefined;
  state.session = addObservation(state.session, {
    time: Date.now(),
    kind,
    speciesId,
  });
  await persist();
  render();
  flash(`${kind} logged`);
}

/* ------------------------------------------------------------------ */

function openCatch(speciesId) {
  if (!state.session) return;
  state.pendingSpecies = speciesId;
  state.pendingKept = true;
  const sp = SPECIES.find((s) => s.id === speciesId);
  $('catchTitle').textContent = sp ? sp.name : speciesId;
  $('catchLength').value = '';
  $('catchDepth').value = '';
  $('catchLure').value = '';
  toggleKeep(true);
  $('catchSheet').hidden = false;
  $('catchLength').focus();
}

function toggleKeep(kept) {
  state.pendingKept = kept;
  $('quickKeep').classList.toggle('on', kept);
  $('quickRelease').classList.toggle('on', !kept);
}

async function saveCatch() {
  if (!state.session || !state.pendingSpecies) return;
  const time = Date.now();
  const openSeg = state.session.segments.filter((s) => s.endTime === undefined);
  const segmentId = openSeg.length
    ? openSeg[openSeg.length - 1].id
    : state.session.segments[state.session.segments.length - 1].id;

  const record = {
    id: newId('cat'),
    schemaVersion: SCHEMA_VERSION,
    sessionId: state.session.id,
    segmentId,
    time,
    speciesId: state.pendingSpecies,
    kept: state.pendingKept,
    conditions: captureConditions(state.siteId, time),
  };
  const len = Number($('catchLength').value);
  if (len) record.lengthCm = len;
  const dep = Number($('catchDepth').value);
  if (dep) record.depthM = dep;
  const lure = $('catchLure').value.trim();
  if (lure) record.lure = lure;

  await putCatch(record);
  state.catches.push(record);
  $('catchSheet').hidden = true;
  render();
  flash(`${record.speciesId} logged`);

  // GPS is attached afterwards so it never delays the save.
  currentPosition().then(async (pos) => {
    if (!pos) return;
    record.position = pos;
    await putCatch(record);
  });
}

/* ------------------------------------------------------------------ */

function render() {
  const active = Boolean(state.session);
  $('preSession').hidden = active;
  $('inSession').hidden = !active;

  const cond = captureConditions(state.siteId);
  $('conditionsLine').textContent = describeConditions(cond) || 'conditions unavailable';

  if (!active) {
    renderHistory();
    return;
  }

  const s = state.session;
  const sum = summariseSession(s, state.catches);
  const paused = s.segments.every((x) => x.endTime !== undefined);

  $('elapsed').textContent = fmtDuration(Date.now() - s.startTime);
  $('effort').textContent = `${sum.effortHours.toFixed(1)} h rod in water`;
  $('catchCount').textContent = String(sum.totalCatches);
  $('pauseBtn').textContent = paused ? 'RESUME' : 'PAUSE';
  $('pauseBtn').classList.toggle('paused', paused);

  const seg = s.segments[s.segments.length - 1];
  const names = seg.targetSpeciesIds
    .map((id) => SPECIES.find((x) => x.id === id)?.name || id)
    .join(', ');
  $('currentTarget').textContent = names || 'Opportunistic';

  $('cpueList').innerHTML = cpueBySpecies(s, state.catches)
    .map(
      (c) =>
        `<div class="cpue"><span>${c.speciesId}</span><span>${c.count} in ${c.targetedHours.toFixed(
          1,
        )}h — <b>${c.cpue.toFixed(2)}/h</b></span></div>`,
    )
    .join('') || '<div class="muted">No effort recorded yet</div>';

  const obs = Object.entries(sum.observationCounts);
  $('obsSummary').textContent = obs.length
    ? obs.map(([k, v]) => `${k} ×${v}`).join(', ')
    : 'none';

  if (!$('switchTargets').innerHTML) {
    $('switchTargets').innerHTML = SPECIES.slice(0, 9)
      .map((x) => `<button class="chip" data-target="${x.id}">${x.name}</button>`)
      .join('');
    $('switchTargets').onclick = (e) => {
      const b = e.target.closest('[data-target]');
      if (b) b.classList.toggle('on');
    };
    $('switchMethod').innerHTML =
      '<option value="">Method…</option>' +
      METHODS.map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
  }
}

async function renderHistory() {
  const sessions = (await allSessions()).slice(0, 20);
  if (!sessions.length) {
    $('history').innerHTML = '<div class="muted">No sessions logged yet.</div>';
    return;
  }
  const rows = await Promise.all(
    sessions.map(async (s) => {
      const cs = await catchesFor(s.id);
      const sum = summariseSession(s, cs);
      const d = new Date(s.startTime);
      const tag = sum.blankWithContact
        ? '<span class="tag contact">blank + contact</span>'
        : sum.isBlank
          ? '<span class="tag blank">blank</span>'
          : `<span class="tag">${sum.totalCatches} fish</span>`;
      return `<div class="hrow"><div><b>${d.toLocaleDateString('en-NZ')}</b> ${d.toLocaleTimeString(
        'en-NZ',
        { hour: '2-digit', minute: '2-digit' },
      )}<br><span class="muted">${sum.effortHours.toFixed(1)} h · ${
        siteById(s.launchSiteId).name
      }</span></div>${tag}</div>`;
    }),
  );
  $('history').innerHTML = rows.join('');
  const blanks = sessions.filter((s) => s.endTime).length;
  $('historyNote').textContent = `${blanks} sessions logged. Blanks count — they are the records the model needs most.`;
}

function showSummary(sum) {
  const lines = [
    `Duration ${sum.durationHours.toFixed(1)} h · rod in water ${sum.effortHours.toFixed(1)} h`,
    `${sum.totalCatches} fish`,
    ...sum.species.map(
      (c) => `${c.speciesId}: ${c.count} in ${c.targetedHours.toFixed(1)} targeted h = ${c.cpue.toFixed(2)}/h`,
    ),
  ];
  if (sum.blankWithContact) lines.push('Blank, but contact was made — presentation, not absence.');
  alert(lines.join('\n'));
}

/* ------------------------------------------------------------------ */

async function doExport() {
  const data = await exportAll();
  const blob = new Blob([JSON.stringify(data, null, 2)], {
    type: 'application/json',
  });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `aotea-log-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
}

async function doImport(e) {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    const r = await importAll(JSON.parse(await file.text()));
    flash(`Imported ${r.sessions} sessions, ${r.catches} catches`);
    render();
  } catch (err) {
    alert(`Import failed: ${err.message}`);
  }
  e.target.value = '';
}

function flash(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(el._t);
  el._t = setTimeout(() => (el.hidden = true), 1800);
}

function fmtDuration(ms) {
  const m = Math.floor(ms / 60000);
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

boot();
