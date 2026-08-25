# Aotea Fishing

Three tabs. **Plan** is the point of the app.

## Plan

Answers *what to target, where, and when*. Pick a launch site, a mode
(inshore / deep drop) and a time — now, +3h, +6h, or dawn on any of the next
three days. It ranks species-and-spot pairings and shows **why**, positives and
negatives both.

Underneath: tide from bundled LINZ predictions, light and moon computed from
astronomy, weather from Open-Meteo. Tide and light need **no network** and are
exact. Weather is cached for 7 days, so load it at the house and you have the
full forecast offline on the water. When weather is missing the app says so
rather than guessing.

**Best windows** scans the next 72 hours and surfaces the runs worth launching
for — grouped where the same species and spot holds near its own local peak.

## Spots

Seeded with real named areas around Aotea. **Their depth and bottom type are
estimates**, badged as such. Correct them and the recommendations sharpen
immediately — you know these places, the app does not. Add your own; those stay
private on the device.

## Log

The capture layer. Session-first, effort segmented by target so catch-per-hour
has the right denominator. Blanks are complete records. A logged follow becomes
`blank + contact` — the fish were there and the presentation was wrong, which
is a different signal from nothing being home.

Starting a session also snapshots what the engine predicted, so forecast skill
can be measured later rather than assumed.

## Honest limits

- **Scores are not calibrated.** Bands come from guessed thresholds, not from a
  real distribution of days. Trust the ranking and the reasons, not any implied
  absolute quality.
- **Every weight is a prior.** Nothing has been tested against your outcomes
  yet. Confidence reads `low` throughout and that is correct.
- **Current is inferred from tide**, not measured. No current data exists at
  this resolution for Aotea.
- **Gamefish are absent.** Marlin and tuna need SST as a spatial gradient
  (Copernicus), not a point value. A seasonal calendar dressed as a forecast
  would be worse than nothing.
- Seed spot positions are approximate. They are named areas, not marks.

## Run

Static files, no build. Any HTTPS host. HTTPS is required for the service
worker and GPS.

Attribution: tide data LINZ CC BY 4.0. Weather Open-Meteo CC BY 4.0.
Not for navigation.
