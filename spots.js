/**
 * Spots.
 *
 * PROVENANCE IS EXPLICIT AND SHOWN IN THE UI. Three classes:
 *
 *   'named'    — a real, publicly known geographic feature around Aotea. The
 *                position is approximate and the depth and bottom type are
 *                ESTIMATES, not survey data. They are marked `provisional` and
 *                the UI badges them until you confirm or correct them.
 *
 *   'yours'    — a spot you created. Position from GPS, characteristics from
 *                your own knowledge. These are the ones worth trusting.
 *
 *   'derived'  — computed from LINZ bathymetry. Not implemented yet; the
 *                coastline and depth import is still outstanding.
 *
 * No spot here is a fishing mark. They are named areas, seeded so the app does
 * something useful before you have entered your own. Your marks stay private
 * on the device and are never transmitted.
 */

import { getMeta, setMeta } from './db.js';

/**
 * Seed areas. Positions are approximate centres of well-known named features.
 * depthM / seabed / currentAmplification are ESTIMATES pending your correction.
 */
const SEED = [
  { id: 'miners-head', name: 'Miners Head', lat: -36.10, lon: 175.34, coast: 'west',
    depthM: 30, seabed: 'reefEdge', slopeDeg: 18, distToStructureM: 60, currentAmplification: 1.8 },
  { id: 'needles', name: 'The Needles', lat: -36.05, lon: 175.40, coast: 'north',
    depthM: 35, seabed: 'foul', slopeDeg: 22, distToStructureM: 40, currentAmplification: 2.0 },
  { id: 'rakitu', name: 'Rakitu / Arid Island', lat: -36.13, lon: 175.55, coast: 'east',
    depthM: 28, seabed: 'reefEdge', slopeDeg: 15, distToStructureM: 80, currentAmplification: 1.5 },
  { id: 'cape-barrier', name: 'Cape Barrier', lat: -36.42, lon: 175.47, coast: 'south',
    depthM: 32, seabed: 'foul', slopeDeg: 20, distToStructureM: 50, currentAmplification: 1.9 },
  { id: 'broken-islands', name: 'Broken Islands', lat: -36.19, lon: 175.35, coast: 'west',
    depthM: 22, seabed: 'reefEdge', slopeDeg: 12, distToStructureM: 70, currentAmplification: 1.3 },
  { id: 'medlands-sand', name: 'Medlands sand', lat: -36.27, lon: 175.51, coast: 'east',
    depthM: 20, seabed: 'sand', slopeDeg: 2, distToStructureM: 1500, currentAmplification: 0.7 },
  { id: 'tryphena-flats', name: 'Tryphena flats', lat: -36.32, lon: 175.49, coast: 'south',
    depthM: 18, seabed: 'mud', slopeDeg: 2, distToStructureM: 1200, currentAmplification: 0.6 },
  { id: 'shelf-east', name: 'Shelf edge (east)', lat: -36.20, lon: 175.85, coast: 'east',
    depthM: 250, seabed: 'foul', slopeDeg: 22, distToStructureM: 100, currentAmplification: 1.2 },
].map((s) => ({ ...s, origin: 'named', provisional: true }));

const KEY = 'spots:v1';

export async function loadSpots() {
  const saved = await getMeta(KEY);
  if (saved?.length) return saved;
  await setMeta(KEY, SEED);
  return SEED;
}

export async function saveSpots(spots) {
  await setMeta(KEY, spots);
  return spots;
}

export async function upsertSpot(spot) {
  const spots = await loadSpots();
  const i = spots.findIndex((s) => s.id === spot.id);
  if (i >= 0) spots[i] = spot;
  else spots.push(spot);
  return saveSpots(spots);
}

export async function deleteSpot(id) {
  const spots = (await loadSpots()).filter((s) => s.id !== id);
  return saveSpots(spots);
}

export function newSpot(partial = {}) {
  return {
    id: `spot_${Date.now().toString(36)}`,
    name: 'New spot',
    lat: -36.25,
    lon: 175.45,
    coast: 'east',
    depthM: 25,
    seabed: 'reefEdge',
    slopeDeg: 10,
    distToStructureM: 100,
    currentAmplification: 1.0,
    origin: 'yours',
    provisional: false,
    ...partial,
  };
}

/** Confirming a seeded spot's characteristics clears the provisional flag. */
export function confirmSpot(spot) {
  return { ...spot, provisional: false, origin: spot.origin === 'named' ? 'named' : spot.origin };
}

export const SEABED_TYPES = ['reefEdge', 'reef', 'foul', 'sand', 'mud'];

export function originLabel(spot) {
  if (spot.origin === 'yours') return 'your spot';
  if (spot.provisional) return 'estimate — tap to correct';
  return 'named area';
}
