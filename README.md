# Aotea Fishing Log — PWA

The thinnest thing that captures data properly. Deliberately ugly: every hour
spent styling before November is an hour not spent collecting data that cannot
be recovered later.

## Run it

Any static host works — it is plain files, no build step.

```bash
cd app && python3 -m http.server 8080
```

Then open `http://localhost:8080` on the phone (same wifi, use the machine's
LAN IP). For real use, put the folder on any HTTPS host — Netlify drop,
GitHub Pages, Cloudflare Pages. **HTTPS is required** for the service worker
and for GPS.

Install to the home screen: iOS Safari → Share → Add to Home Screen.
Android Chrome → menu → Install app.

## Why it works with no reception

Tide and light need **no network at all**.

Tide comes from the LINZ Marsden Point CSV bundled in `data/`, offset to
Korotiti Bay or Nagle Cove by the almanac method. Light and moon are computed
from astronomy. Both are exact and both run offline.

So every session logged from day one carries real tidal state, real light
state and real moon state, even in a dead spot at Miners Head. Only weather is
missing, and it backfills cleanly later because every snapshot records
`source: 'live' | 'backfilled'` and lists what it could not resolve.

**Logging can start now and lose nothing.**

## What it captures

Automatically, on every catch and at session start:
tide height, flow rate, flood/ebb, spring/neap index, hours from high water,
tide timing uncertainty, sun altitude, low-light score, moon fraction, moon up.

By hand, all optional: length, depth, lure, kept/released.
A catch with nothing but a species tap is still a valid record.

GPS is attached *after* the save so it never delays the tap.

## The three things that make it different

**Blanks are first-class.** A session with no fish is a complete record and
shows in history as `blank`. These are the records the model needs most and
the ones every social fishing app throws away.

**Effort is segmented.** SWITCH TARGET closes one effort segment and opens
another, so catch-per-hour divides by the hours actually spent on that species.
The live readout shows both the correct CPUE and the naive one for comparison —
they routinely differ by 2-3x.

**Observations are logged.** A follow means the fish were there and the
presentation was wrong. That shows as `blank + contact`, which is a different
signal from `blank` and points at a different fix.

## Data

Everything is in IndexedDB on the device. Nothing is transmitted anywhere.

**Export is your only backup until sync exists.** Do it often. The JSON round-
trips through Import.

## Known gaps

- Weather fields are empty until Open-Meteo ingestion exists. Listed in each
  snapshot's `missing` array, ready to backfill.
- No photos yet.
- No track recording yet.
- Tide data covers 2026 only. Drop the 2027 CSV into `data/` and update the
  path in `conditions.js` when it is published.
- Species list is a superset of the modelled species — log anything, the
  scoring engine only covers some of them so far.
