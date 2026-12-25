# Barry Weather

Barry the bighorn sheep reports **temperature, wind, wind chill, and air
pressure at your elevation** — not the nearest airport's numbers, which can
be wildly off in mountain and rural areas.

**Live site:** https://apadresfan.github.io/Barry-Weather/

## What it shows

- **Main** — four big squares: temperature, wind (mph, direction, gusts),
  wind chill, and air pressure. The pressure is the *actual* pressure at
  your elevation (around 23 inHg at 7,000 ft), not the sea-level-adjusted
  number TV weather quotes. Plus tonight's low and the next 12 hours.
- **Hourly** — the next 24 hours, one readable card per hour.
- **Forecast** — the next 7 days, each day with the same four squares.

Barry stays big and animated at the top of every screen.

## Setup

On first open, pick your town and check your elevation in feet (it prefills
from the town; adjust it if you know better — elevation sets the pressure
number). Settings are saved **on that device only** (browser localStorage);
nothing is sent anywhere except the weather lookups themselves. Tap the
gear to change place or elevation later.

Weather is fetched when the page opens or when you tap Refresh — there are
no background checks. The last good reading is kept on the device so the
numbers show instantly on reopen, then refresh.

## Data sources

- [Open-Meteo](https://open-meteo.com/) forecast + geocoding APIs, called
  directly from the browser with your elevation so values are downscaled
  to where you are. `surface_pressure` is the real at-elevation pressure.
- Fallback: [MET Norway](https://api.met.no/) Locationforecast, with
  sea-level pressure converted to your elevation. The footer says which
  source answered.

## Files

Plain static site, no build step: `index.html`, `styles.css`, `app.js`,
`manifest.json`, `sw.js` (offline shell), and `barry-assets.js` — Barry's
artwork and animation loop embedded as base64 so the whole site is text
files that host cleanly on GitHub Pages.

Add it to your Home Screen from the browser menu for an app-like icon
(Barry's head and horns).
