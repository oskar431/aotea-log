/**
 * Weather layer — Open-Meteo.
 *
 * Free, no API key, CC BY 4.0, and CORS-enabled so it works straight from the
 * browser with no server in between.
 *
 * Two calls: the forecast API for wind, pressure and cloud, and the marine API
 * for swell and sea surface temperature. Both are fetched for a 7-day window
 * and cached in IndexedDB, so once you have loaded it at the house you have a
 * full week of forecast available offline on the water.
 *
 * PRIVACY: coordinates are rounded to 0.05 degrees (~5 km) before being sent.
 * Open-Meteo never receives a precise position, and the coarse grid means all
 * spots on one side of the island share a cache entry.
 */

import { getMeta, setMeta } from './db.js';

const FORECAST = 'https://api.open-meteo.com/v1/forecast';
const MARINE = 'https://marine-api.open-meteo.com/v1/marine';
const MAX_AGE_MS = 3 * 3_600_000; // refetch after 3 hours when online

const snap = (x) => Math.round(x / 0.05) * 0.05;

function cacheKey(lat, lon) {
  return `wx:${snap(lat).toFixed(2)}:${snap(lon).toFixed(2)}`;
}

async function fetchJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} from ${new URL(url).hostname}`);
  return res.json();
}

/**
 * Fetch and cache a 7-day forecast for a position.
 *
 * Returns `{ data, stale, fetchedAt }`. Never throws on network failure if a
 * cached copy exists — offline is the normal case here, not an error.
 */
export async function getForecast(lat, lon, { force = false } = {}) {
  const key = cacheKey(lat, lon);
  const cached = await getMeta(key);
  const age = cached ? Date.now() - cached.fetchedAt : Infinity;

  if (cached && !force && age < MAX_AGE_MS) {
    return { data: cached.data, stale: false, fetchedAt: cached.fetchedAt };
  }

  try {
    const la = snap(lat).toFixed(2);
    const lo = snap(lon).toFixed(2);
    const [wx, sea] = await Promise.all([
      fetchJson(
        `${FORECAST}?latitude=${la}&longitude=${lo}` +
          `&hourly=temperature_2m,pressure_msl,cloud_cover,wind_speed_10m,wind_direction_10m,wind_gusts_10m,precipitation` +
          `&wind_speed_unit=kn&timezone=Pacific%2FAuckland&forecast_days=7`,
      ),
      fetchJson(
        `${MARINE}?latitude=${la}&longitude=${lo}` +
          `&hourly=wave_height,wave_direction,wave_period,swell_wave_height,swell_wave_direction,swell_wave_period,sea_surface_temperature` +
          `&timezone=Pacific%2FAuckland&forecast_days=7`,
      ),
    ]);

    const data = mergeHourly(wx, sea);
    await setMeta(key, { data, fetchedAt: Date.now() });
    return { data, stale: false, fetchedAt: Date.now() };
  } catch (err) {
    if (cached) {
      return { data: cached.data, stale: true, fetchedAt: cached.fetchedAt, error: err.message };
    }
    return { data: null, stale: true, fetchedAt: null, error: err.message };
  }
}

/** Flatten both responses into one time-indexed array. */
function mergeHourly(wx, sea) {
  const times = wx?.hourly?.time ?? [];
  const seaIndex = new Map((sea?.hourly?.time ?? []).map((t, i) => [t, i]));

  return times.map((t, i) => {
    const j = seaIndex.get(t);
    const h = wx.hourly;
    const s = sea?.hourly;
    return {
      // The API returns Pacific/Auckland wall time. Date.parse without a zone
      // uses the DEVICE zone, which is wrong whenever the phone is not on NZ
      // time. Attach the correct offset explicitly.
      t: parseNzWallTime(t),
      iso: t,
      airTempC: h.temperature_2m?.[i],
      pressureHpa: h.pressure_msl?.[i],
      cloudPct: h.cloud_cover?.[i],
      windSpeedKt: h.wind_speed_10m?.[i],
      windFromDeg: h.wind_direction_10m?.[i],
      windGustKt: h.wind_gusts_10m?.[i],
      rainMm: h.precipitation?.[i],
      waveHeightM: j !== undefined ? s.wave_height?.[j] : undefined,
      swellHeightM: j !== undefined ? s.swell_wave_height?.[j] : undefined,
      swellFromDeg: j !== undefined ? s.swell_wave_direction?.[j] : undefined,
      swellPeriodS: j !== undefined ? s.swell_wave_period?.[j] : undefined,
      sstC: j !== undefined ? s.sea_surface_temperature?.[j] : undefined,
    };
  });
}

/** Parse a Pacific/Auckland wall-clock string (YYYY-MM-DDTHH:mm) to epoch ms. */
export function parseNzWallTime(str) {
  const naive = Date.parse(str + ':00Z'); // treat as UTC first
  // NZ is UTC+12 or +13; resolve which by asking the tz database.
  const probe = new Date(naive);
  const asNz = new Date(probe.toLocaleString('en-US', { timeZone: 'Pacific/Auckland' }));
  const asUtc = new Date(probe.toLocaleString('en-US', { timeZone: 'UTC' }));
  return naive - (asNz.getTime() - asUtc.getTime());
}

/** Nearest hourly row to a time, or null. */
export function weatherAt(rows, time) {
  if (!rows || !rows.length) return null;
  let best = null;
  let bestGap = Infinity;
  for (const r of rows) {
    const gap = Math.abs(r.t - time);
    if (gap < bestGap) {
      bestGap = gap;
      best = r;
    }
  }
  return bestGap <= 2 * 3_600_000 ? best : null;
}

/** 3-hour pressure tendency in hPa, the only pressure term the model uses. */
export function pressureTrend(rows, time) {
  const now = weatherAt(rows, time);
  const then = weatherAt(rows, time - 3 * 3_600_000);
  if (!now?.pressureHpa || !then?.pressureHpa) return undefined;
  return Number((now.pressureHpa - then.pressureHpa).toFixed(1));
}

export function describeWeather(w) {
  if (!w) return 'no forecast';
  const bits = [];
  if (w.windSpeedKt !== undefined) {
    bits.push(`${compass(w.windFromDeg)} ${Math.round(w.windSpeedKt)}kt`);
  }
  if (w.swellHeightM !== undefined) {
    bits.push(`${w.swellHeightM.toFixed(1)}m${w.swellPeriodS ? '/' + Math.round(w.swellPeriodS) + 's' : ''} ${compass(w.swellFromDeg)}`);
  }
  if (w.sstC !== undefined) bits.push(`${w.sstC.toFixed(1)}°C`);
  return bits.join(' · ');
}

export function compass(deg) {
  if (deg === undefined || deg === null) return '';
  const pts = ['N','NNE','NE','ENE','E','ESE','SE','SSE','S','SSW','SW','WSW','W','WNW','NW','NNW'];
  return pts[Math.round(deg / 22.5) % 16];
}
