# sat-catcher — stacja TinyGS KRK_RUCZAJ_433

Monitor mojej stacji [TinyGS](https://tinygs.com) **KRK_RUCZAJ_433** (433 MHz, Kraków-Ruczaj):

- `firmware/` — Wemos D1 mini (ESP8266) w skrzynce stacji: co 30 s czyta log stacji
  (`http://<stacja>/cs`), liczy statystyki i co 2 h wysyła `data/stats.json` do tego repo.
- `site/` — statyczna strona (GitHub Pages): kolekcja złapanych satelitów, ostatnie pakiety,
  wykresy, rekordy, przeloty i mapa.
- `data/` — dane dla strony (`stats.json` pisze D1 mini, `orbits.json` — GitHub Action).
- `.github/workflows/` — publikacja strony (`pages.yml`), TLE i orbity (`orbits.yml`, `scripts/orbits.py`).

## Firmware

Wymaga [PlatformIO](https://platformio.org) (`pipx install platformio`).

```sh
cd firmware
cp include/secrets.example.h include/secrets.h   # uzupełnij Wi-Fi, hasło stacji, token GitHuba
pio test -e native                # testy parsera logu (na PC)
pio run -e d1_mini -t upload      # pierwsze wgranie przez USB (CH340, /dev/ttyUSB0)
pio device monitor                # logi
OTA_PASSWORD=... pio run -e ota -t upload   # kolejne wgrania przez Wi-Fi (sat-catcher.local)
```

**Token GitHuba**: Settings → Developer settings → Fine-grained tokens → dostęp tylko do repo
`sat-catcher`, uprawnienie *Contents: Read and write*. Token ma datę ważności — po wygaśnięciu
trzeba wgrać nowy (OTA).

**Strona statusu**: `http://sat-catcher.local/` — ostatni odczyt, ostatni push, błędy, wolny heap;
przyciski „Odczytaj teraz” / „Wyślij na GitHuba” (login `admin`, hasło = `OTA_PASSWORD`);
`/stats.json` — bieżące dane.

### Jak to działa

- `/cs` to bufor ~4 KB, więc odczyt co 30 s, parsowanie strumieniowe linia po linii.
  Satelita pakietu = ostatnie „Starting to listen to X” przed nim (także z poprzedniego odczytu).
- Log ma tylko godzinę (czas lokalny) — data z NTP; zdarzenie „z przyszłości” = sprzed północy.
- Deduplikacja: zdarzenia są chronologiczne, więc wszystko starsze niż ostatnio przetworzone
  jest pomijane; zdarzenia z tej samej sekundy rozróżnia hash (czas + satelita + rozmiar).
- Statystyki w LittleFS (`/stats.bin`), zapis tylko po zmianie, najczęściej co minutę.
- Push przez GitHub Contents API: JSON generowany do pliku, base64 strumieniowo, HTTPS
  (BearSSL, bufory 512 B dzięki MFLN, weryfikacja certyfikatu — główne CA Sectigo/USERTrust ECC
  w `include/certs.h`).

### Zasilanie

Z przetwornicy LM2596S-ADJ w skrzynce stacji ustawionej na **5 V** → pin **5V** i **GND** D1 mini
(dalej regulator 3,3 V na płytce). Kondensator ~470 µF przy płytce (Wi-Fi pobiera impulsy prądu).
Nie podłączaj jednocześnie USB i zasilania 5V z przetwornicy.

## Strona

Statyczny HTML/CSS/JS w `site/`, bez frameworka. Workflow `pages.yml` składa `site/` + `data/`
i publikuje na GitHub Pages (Settings → Pages → Source: **GitHub Actions**).

Podgląd lokalny (z katalogu repo):

```sh
python3 -m http.server 8000
# http://localhost:8000/site/        — prawdziwe dane
# http://localhost:8000/site/?demo   — dane przykładowe (data/sample/stats.json)
```

Ręcznie uzupełniane pliki:

- `data/sat_meta.json` — moc nadawania (`power_dbm`) i wyjątki konstelacji (`constellation`):
  `{"Tianqi-16": {"power_dbm": 22}, "_constellations": {"Tianqi": {"power_dbm": 22}}, "_aliases": {"Surve": "Surveillance"}}`
- `data/supported.json` (opcjonalnie) — lista satelitów wspieranych przez TinyGS (`["Tianqi-16", ...]`),
  powiększa mianownik kolekcji.
- `site/img/` — zdjęcia (opis w `site/img/README.md`); opisy sprzętu w `site/index.html`.

### Orbity (`.github/workflows/orbits.yml`, `scripts/orbits.py`)

Raz dziennie i po każdym pushu `data/stats.json`: TLE satelitów z `listened` → `data/orbits.json`,
odległość stacja–satelita dla pakietów z `recent` i rekord odległości; potem publikacja strony.

- Źródła TLE: Celestrak (`GROUP=active`, najwyżej raz na ~20 h) + SatNOGS DB jako uzupełnienie.
  Gdy oba zawiodą, zostają poprzednie TLE.
- Nazwa TinyGS → NORAD automatycznie po nazwie; niedopasowane są w `orbits.json` → `unmatched`,
  dopisz je ręcznie do `data/sat_map.json`: `{"Norby-2": 46494}`.
- Pozycja stacji: zmienne repo `STATION_LAT`, `STATION_LON` (opcjonalnie `STATION_ALT`, m n.p.m.).
  Do `orbits.json` (i na stronę) trafia zaokrąglona do 0,01° (~1 km).
- Przeloty (24 h, kulminacja ≥ 10°) i mapa na żywo liczone w przeglądarce (satellite.js, Leaflet).

Konstelacja = nazwa bez końcowego numeru/litery (`Tianqi-16`→`Tianqi`, `ET-001A`→`ET-001`,
`SNIPE B`→`SNIPE`, `Norby-2 FSK`→`Norby`).

## Format `data/stats.json`

```json
{
  "station": { "name": "KRK_RUCZAJ_433", "updated": "ISO-UTC", "noise_floor": -134 },
  "totals":  { "packets": 0, "satellites": 0, "listened": 0, "unknown_packets": 0, "since": "ISO-UTC" },
  "satellites": [ { "name": "", "count": 0, "first": "", "last": "",
                    "best_rssi": 0, "best_snr": 0, "min_snr": 0, "freq": 0, "mode": "LoRa" } ],
  "listened": [ { "name": "", "sessions": 0, "last": "", "freq": 0, "mode": "" } ],
  "recent": [ { "t": "ISO-UTC", "sat": "", "rssi": 0, "snr": 0, "len": 0 } ],
  "daily":  { "YYYY-MM-DD": 0 }
}
```

`satellites` — z co najmniej jednym pakietem; `listened` — wszystkie, których stacja słuchała;
`recent` — 50 ostatnich pakietów (najnowsze pierwsze); `daily` — 30 dni (data lokalna).
RSSI/SNR = `null`, gdy w logu nie było linii z sygnałem.
