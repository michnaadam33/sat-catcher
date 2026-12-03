# sat-catcher — TinyGS station KRK_RUCZAJ_433

[![ci](https://github.com/michnaadam33/sat-catcher/actions/workflows/ci.yml/badge.svg)](https://github.com/michnaadam33/sat-catcher/actions/workflows/ci.yml)

A monitor and a public page for my [TinyGS](https://tinygs.com) ground station **KRK_RUCZAJ_433**
(433 MHz LoRa, Kraków, Poland): **https://michnaadam33.github.io/sat-catcher/**

The station itself (a LILYGO LoRa32 running the TinyGS firmware) only exposes a small web panel
with a rolling console log. sat-catcher turns that log into a persistent history of every
satellite the station has heard, and publishes it as a static site — with no server to run.

```
 TinyGS station ──HTTP /cs──▶ Wemos D1 mini ──GitHub Contents API──▶ data/stats.json
 (ESP32+SX1278)   every 30 s   parse, dedup,     every 2 h (or after          │
                               keep stats         40 new packets)             ▼
                                                              GitHub Action "orbits"
                                                              TLEs (Celestrak, SatNOGS),
                                                              distances, constellation attribution
                                                                              │
                                                                              ▼
                                                              GitHub Pages: site/ + data/
                                                              passes and live map computed
                                                              in the browser (SGP4)
```

| Path | What |
|---|---|
| `firmware/` | Wemos D1 mini (ESP8266, PlatformIO, Arduino C++) in the station enclosure |
| `scripts/orbits.py` | TLE lookup, packet distances and constellation attribution → `data/orbits.json` |
| `site/` | static page, plain ES modules, no build step |
| `data/` | site data: `stats.json` (from the D1 mini), `orbits.json` (from the Action), hand-edited JSON |
| `tests/` | Python and JavaScript unit tests (firmware tests live in `firmware/test/`) |
| `.github/workflows/` | `ci.yml` (build + tests), `orbits.yml` (orbits → publish), `pages.yml` (deploy) |

## Firmware

Requires [PlatformIO](https://platformio.org) (`pipx install platformio`).

```sh
cd firmware
cp include/secrets.example.h include/secrets.h   # fill in Wi-Fi, station password, GitHub token
pio test -e native                # unit tests on the PC (log parser, scheduling)
pio run -e d1_mini -t upload      # first upload over USB (CH340, /dev/ttyUSB0)
pio device monitor                # serial logs
pio run -e ota -t upload          # later uploads over Wi-Fi (sat-catcher.local)
```

A `"` inside a password in `secrets.h` must be escaped as `\"`. OTA uploads read the password from
`secrets.h` (or the `OTA_PASSWORD` env variable) via `ota_upload.py`, which calls espota without a
shell, so characters like `$ * ?` in the password are fine.

**GitHub token**: Settings → Developer settings → Fine-grained tokens → access to the `sat-catcher`
repo only, permission *Contents: Read and write*. Tokens expire — upload a new one over OTA.

**Status page**: `http://sat-catcher.local/` — last poll, last push, errors, free heap; buttons
"Poll now" / "Push to GitHub" (user `admin`, password = `OTA_PASSWORD`); `/stats.json` — live data.

### Code layout

| File | Responsibility |
|---|---|
| `src/main.cpp` | setup and the main loop: Wi-Fi, NTP, OTA, timers |
| `src/station_client.*` | HTTP client for the station panel: `/cs` log, `/dashboard` noise floor |
| `src/logparser.*` | streaming, platform-independent parser of the console log (unit-tested) |
| `src/stats.*`, `src/stats_json.cpp` | statistics model, LittleFS persistence, streamed `stats.json` export |
| `src/schedule.h` | poll intervals and the push policy (unit-tested) |
| `src/github.*` | GitHub Contents API client over BearSSL with streamed base64 upload |
| `src/status_page.*` | local status page and manual actions |
| `src/timeutil.*`, `src/streamutil.*`, `src/diagnostics.h` | small shared helpers |

The ESP8266 has ~40 KB of free heap, so nothing is buffered whole: the log is parsed as it
streams in, `stats.json` is written to flash by a streaming JSON writer and uploaded as base64 in
192-byte chunks, and TLS uses 512-byte buffers (MFLN).

### How it works

- `/cs` is a ~4 KB ring buffer, so it is polled every 30 s and parsed line by line as a stream.
  A packet belongs to the last "Starting to listen to X" before it (also from the previous poll).
  RSSI and SNR are on separate lines (SNR without a timestamp); "CRC error" lines are not packets.
- The log only has the local time of day — the date comes from NTP; an event "in the future"
  happened before midnight.
- Dedup: events are chronological, so anything older than the last processed event is skipped;
  events within the same second are told apart by a hash (time + satellite + size).
- Statistics live in LittleFS (`/stats.bin`), saved only on change, at most once a minute.
- `stats.json` is pushed every 2 h, and earlier (at most every 15 min) after 40 new packets,
  so the 50-packet `recent` list never rolls over between pushes.
- The noise floor is read from `/dashboard` every 5 minutes.
- Push via the GitHub Contents API: JSON is written to a file and streamed as base64 over HTTPS
  (BearSSL, 512 B buffers thanks to MFLN, certificate verification — Sectigo/USERTrust ECC roots
  in `include/certs.h`).

### Power

From the LM2596S-ADJ buck converter in the station enclosure, set to **5 V** → the D1 mini **5V** and
**GND** pins (the on-board regulator makes 3.3 V). A ~470 µF capacitor next to the board (Wi-Fi draws
current spikes). Do not connect USB and the 5 V supply at the same time.

## Site

Static HTML/CSS and plain ES modules in `site/js/`, no framework and no build step. GitHub Pages
source: **GitHub Actions** (Settings → Pages).

| Module | Responsibility |
|---|---|
| `main.js` | entry point: load data, render sections |
| `data.js` | fetches the JSON files (`?demo` switches to `data/sample/`) |
| `collection.js` | pure model: merges listened/caught satellites, constellations, attribution (unit-tested) |
| `summary.js`, `collection-view.js`, `activity.js` | hero chips and counters; collection; catch log, chart, records |
| `orbits.js` | passes and the Leaflet map; satellite.js and Leaflet are loaded lazily from CDNs |
| `starfield.js`, `util.js` | background animation; formatting and DOM helpers |

Local preview (from the repo root):

```sh
python3 -m http.server 8000
# http://localhost:8000/site/        — real data
# http://localhost:8000/site/?demo   — sample data (data/sample/)
```

Files edited by hand:

- `data/sat_meta.json` — transmit power (`power_dbm`) and constellation overrides (`constellation`):
  `{"Tianqi-16": {"power_dbm": 22}, "_constellations": {"Tianqi": {"power_dbm": 22}}, "_aliases": {"Surve": "Surveillance"}}`
- `data/supported.json` (optional) — satellites supported by TinyGS (`["Tianqi-16", ...]`);
  enlarges the collection total.
- `data/sat_map.json` — TinyGS name → NORAD ID for satellites the automatic match misses: `{"Norby-2": 12345}`.
- `site/img/` — photos (see `site/img/README.md`); hardware descriptions in `site/index.html`.

Constellation = the name without the trailing number/letter (`Tianqi-16`→`Tianqi`, `ET-001A`→`ET-001`,
`SNIPE B`→`SNIPE`, `Norby-2 FSK`→`Norby`).

### Orbits (`.github/workflows/orbits.yml`, `scripts/orbits.py`)

Once a day and after every push of `data/stats.json`: TLEs for the satellites in `listened` →
`data/orbits.json`, the station–satellite distance for packets in `recent` and the distance record;
then the site is published.

- TLE sources: Celestrak (`GROUP=active`, at most every ~20 h) plus SatNOGS DB. If both fail,
  the previous TLEs are kept.
- TinyGS name → NORAD ID by name; unmatched names are listed in `orbits.json` → `unmatched`,
  add them to `data/sat_map.json`.
- Station position: repo variables `STATION_LAT`, `STATION_LON` (optional `STATION_ALT`, metres).
  `orbits.json` and the site only get it rounded to 0.01° (~1 km).
- Constellations listened to as one (TinyGS logs just `Tianqi`): every packet is attributed to the
  member that was highest above the station at reception (an estimate, marked ≈ on the site).
  Members come from the catalog (`TIANQI-N`); per-member counts accumulate in `orbits.json` →
  `inferred`, older packets stay as "Tianqi (unidentified)".
- Passes (24 h, peak ≥ 10°) and the live map are computed in the browser (satellite.js, Leaflet).

## Tests

```sh
cd firmware && pio test -e native    # C++: log parser, scheduling
pip install -r scripts/requirements.txt pytest && pytest tests/   # Python: orbits.py
npm test                             # JavaScript: site collection model (Node 18+, no dependencies)
```

All three run in CI (`.github/workflows/ci.yml`), together with a firmware build.

## `data/stats.json` format

```json
{
  "station": { "name": "KRK_RUCZAJ_433", "updated": "ISO-UTC", "noise_floor": -134,
               "listening": { "sat": "", "mode": "LoRa", "freq": 0, "since": "ISO-UTC" } },
  "totals":  { "packets": 0, "satellites": 0, "listened": 0, "unknown_packets": 0, "since": "ISO-UTC" },
  "satellites": [ { "name": "", "count": 0, "first": "", "last": "",
                    "best_rssi": 0, "best_snr": 0, "min_snr": 0, "freq": 0, "mode": "LoRa" } ],
  "listened": [ { "name": "", "sessions": 0, "last": "", "freq": 0, "mode": "" } ],
  "recent": [ { "t": "ISO-UTC", "sat": "", "rssi": 0, "snr": 0, "len": 0 } ],
  "daily":  { "YYYY-MM-DD": 0 }
}
```

`satellites` — satellites with at least one packet; `listened` — every satellite the station listened
to; `recent` — the last 50 packets (newest first); `daily` — 30 days (local date).
RSSI/SNR are `null` when the log had no signal line.
