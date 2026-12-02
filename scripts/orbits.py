#!/usr/bin/env python3
"""Buduje data/orbits.json: TLE satelitów słuchanych przez stację + odległości pakietów.

- nazwa TinyGS -> NORAD: ręcznie z data/sat_map.json, inaczej automatycznie po nazwie
  w katalogu Celestrak (GROUP=active), a dla brakujących zapytanie NAME=.
- TLE odświeżane najwyżej raz na ~20 h (Celestrak prosi, by nie pobierać częściej niż się zmieniają);
  pomiędzy tylko przeliczane są odległości dla nowych pakietów.
- rekord odległości = największa odległość stacja–satelita w chwili odebranego pakietu.

Wymaga: STATION_LAT, STATION_LON (opcjonalnie STATION_ALT w metrach) w zmiennych środowiskowych.
"""
import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

from skyfield.api import EarthSatellite, load, wgs84

ROOT = Path(__file__).resolve().parent.parent
DATA = Path(os.environ.get("SAT_DATA_DIR") or ROOT / "data")
CELESTRAK = "https://celestrak.org/NORAD/elements/gp.php"
SATNOGS = "https://db.satnogs.org/api/tle/?format=json"
UA = {"User-Agent": "sat-catcher-orbits (GitHub Action)"}
REFRESH_H = 20
MODE_SUFFIX = re.compile(r"[\s_-]+(FSK|GFSK|GMSK|LORA|BPSK|AFSK)$", re.I)
# Tryby nasłuchu TinyGS, a nie satelity
NOT_SATELLITES = re.compile(r"^(Surve|Surveillance)", re.I)


def now_utc():
    return datetime.now(timezone.utc)


def iso(dt):
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_iso(s):
    return datetime.strptime(s, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)


def load_json(name, default):
    p = DATA / name
    try:
        return json.loads(p.read_text())
    except (FileNotFoundError, json.JSONDecodeError):
        return default


def norm(name):
    name = MODE_SUFFIX.sub("", name.strip())
    return re.sub(r"[^A-Z0-9]", "", name.upper())


def http_get(url):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read().decode("utf-8", "replace")


def fetch(params):
    """Celestrak; None przy błędzie (403 = te dane już pobrano z tego IP, częste na runnerach)."""
    if params.get("GROUP") and os.environ.get("CELESTRAK_FILE"):  # testy lokalne
        return Path(os.environ["CELESTRAK_FILE"]).read_text()
    try:
        return http_get(CELESTRAK + "?" + urllib.parse.urlencode(params))
    except Exception as ex:  # noqa: BLE001
        print(f"  Celestrak {params}: {ex}")
        return None


def fetch_satnogs():
    """SatNOGS DB: TLE satelitów amatorskich, jako uzupełnienie Celestrak."""
    try:
        if os.environ.get("SATNOGS_FILE"):
            data = json.loads(Path(os.environ["SATNOGS_FILE"]).read_text())
        else:
            data = json.loads(http_get(SATNOGS))
    except Exception as ex:  # noqa: BLE001
        print(f"  SatNOGS: {ex}")
        return []
    return [(re.sub(r"^0 ", "", e["tle0"]).strip(), e["tle1"], e["tle2"]) for e in data if e.get("tle1")]


def parse_tle(text):
    if not text:
        return []
    lines = [l.rstrip() for l in text.splitlines() if l.strip()]
    out = []
    for i in range(0, len(lines) - 2, 1):
        if lines[i + 1].startswith("1 ") and lines[i + 2].startswith("2 ") and not lines[i].startswith(("1 ", "2 ")):
            out.append((lines[i].strip(), lines[i + 1], lines[i + 2]))
    return out


ALPHA5 = "ABCDEFGHJKLMNPQRSTUVWXYZ"  # bez I i O


def norad_of(l1):
    """Numer katalogowy z linii 1 TLE, także w formacie Alpha-5 (A1157 = 101157)."""
    f = l1[2:7]
    if f[0].isalpha():
        return (ALPHA5.index(f[0].upper()) + 10) * 10000 + int(f[1:])
    return int(f)


def index_catalog(entries):
    """norm(nazwa) -> wpis; indeksuje też nazwę w nawiasie: 'FOSSASAT-2E19 (TAT-E)'."""
    idx = {}
    for name, l1, l2 in entries:
        e = {"cat_name": name, "norad": norad_of(l1), "tle1": l1, "tle2": l2}
        base = re.sub(r"\s*\(.*\)\s*$", "", name)
        idx.setdefault(norm(base), e)
        m = re.search(r"\((.*)\)", name)
        if m:
            idx.setdefault(norm(m.group(1)), e)
    return idx


def main():
    lat = os.environ.get("STATION_LAT")
    lon = os.environ.get("STATION_LON")
    if not lat or not lon:
        sys.exit("Brak STATION_LAT / STATION_LON (Settings → Secrets and variables → Actions → Variables)")
    lat, lon = float(lat), float(lon)
    alt = float(os.environ.get("STATION_ALT") or 220)

    stats = load_json("stats.json", {})
    sat_map = {k: v for k, v in load_json("sat_map.json", {}).items() if not k.startswith("_")}
    prev = load_json("orbits.json", {})
    now = now_utc()

    names = []
    for s in stats.get("listened", []) + stats.get("satellites", []):
        n = s["name"]
        if n not in names and not NOT_SATELLITES.match(n):
            names.append(n)

    prev_sats = {s["name"]: s for s in prev.get("sats", [])}
    fetched = prev.get("tle_fetched")
    stale = not fetched or now - parse_iso(fetched) > timedelta(hours=REFRESH_H)
    unknown = [n for n in names if n not in prev_sats and n not in prev.get("unmatched", [])]
    changed_map = any(prev_sats.get(n, {}).get("norad") != int(v) for n, v in sat_map.items() if n in names)
    refresh = stale or changed_map or (unknown and (not fetched or now - parse_iso(fetched) > timedelta(hours=2)))

    sats = {}
    unmatched = []
    if refresh:
        print(f"Pobieram TLE z Celestrak (stale={stale}, nowe={unknown}, mapa={changed_map})")
        celestrak = parse_tle(fetch({"GROUP": "active", "FORMAT": "tle"}))
        satnogs = fetch_satnogs()
        print(f"  Celestrak: {len(celestrak)} obiektów, SatNOGS: {len(satnogs)}")
        if not celestrak and not satnogs:
            print("::warning::Nie udało się pobrać TLE z żadnego źródła, zostają poprzednie")
            sats = {n: prev_sats[n] for n in names if n in prev_sats}
            unmatched = [n for n in names if n not in sats]
        else:
            catalog = celestrak + satnogs  # Celestrak ma pierwszeństwo (setdefault)
            idx = index_catalog(catalog)
            by_norad = {}
            for n_, l1, l2 in catalog:
                by_norad.setdefault(norad_of(l1), (n_, l1, l2))
            for n in names:
                e = None
                mapped = sat_map.get(n) or sat_map.get(MODE_SUFFIX.sub("", n))  # "Norby-2 FSK" -> "Norby-2"
                if mapped:
                    norad = int(mapped)
                    got = [by_norad[norad]] if norad in by_norad else parse_tle(fetch({"CATNR": norad, "FORMAT": "tle"}))
                    if got:
                        cn, l1, l2 = got[0]
                        e = {"cat_name": cn, "norad": norad, "tle1": l1, "tle2": l2, "source": "sat_map"}
                else:
                    e = idx.get(norm(n))
                    if e is None:
                        # zapytanie po nazwie (także obiekty spoza GROUP=active)
                        got = parse_tle(fetch({"NAME": MODE_SUFFIX.sub("", n), "FORMAT": "tle"}))
                        time.sleep(1)
                        exact = [g for g in got if norm(re.sub(r"\s*\(.*\)", "", g[0])) == norm(n)]
                        if exact:
                            cn, l1, l2 = exact[0]
                            e = {"cat_name": cn, "norad": norad_of(l1), "tle1": l1, "tle2": l2}
                    if e:
                        e = dict(e, source="auto")
                if not e and n in prev_sats:
                    e = prev_sats[n]  # chwilowo niedostępne -> stare TLE
                if e:
                    sats[n] = dict(e, name=n)
                else:
                    unmatched.append(n)
            fetched = iso(now)
    else:
        print("TLE aktualne, przeliczam tylko odległości")
        sats = {n: prev_sats[n] for n in names if n in prev_sats}
        unmatched = [n for n in names if n not in sats]

    for n in unmatched:
        print(f"  brak NORAD dla: {n} (dopisz do data/sat_map.json)")

    # ---- odległości pakietów
    ts = load.timescale()
    station = wgs84.latlon(lat, lon, elevation_m=alt)
    distances = dict(prev.get("distances", {}))
    record = prev.get("record_distance")
    objs = {}
    for p in stats.get("recent", []):
        key = f'{p["t"]}|{p["sat"]}'
        if key in distances or p["sat"] not in sats:
            continue
        s = sats[p["sat"]]
        if p["sat"] not in objs:
            objs[p["sat"]] = EarthSatellite(s["tle1"], s["tle2"], s["name"], ts)
        t = ts.from_datetime(parse_iso(p["t"]))
        topo = (objs[p["sat"]] - station).at(t)
        el, _, dist = topo.altaz()
        km, elev = round(float(dist.km), 1), round(float(el.degrees), 1)
        distances[key] = {"km": km, "el": elev}
        print(f"  {key}: {km} km, elewacja {elev}°")
        # elewacja < -5° = raczej złe dopasowanie TLE, nie bierzemy do rekordu
        if elev > -5 and (not record or km > record["km"]):
            record = {"km": km, "sat": p["sat"], "t": p["t"], "el": elev}

    # tylko pakiety, które są jeszcze w "recent"
    keep = {f'{p["t"]}|{p["sat"]}' for p in stats.get("recent", [])}
    distances = {k: v for k, v in distances.items() if k in keep}

    out = {
        "updated": iso(now),
        "tle_fetched": fetched,
        # ~1 km: pozycja na stronie jest publiczna
        "station": {"lat": round(lat, 2), "lon": round(lon, 2), "alt": round(alt)},
        "sats": sorted(
            ({k: s[k] for k in ("name", "norad", "cat_name", "source", "tle1", "tle2") if k in s} for s in sats.values()),
            key=lambda s: s["name"],
        ),
        "unmatched": sorted(unmatched),
        "record_distance": record,
        "distances": distances,
    }
    # nie zmieniaj pliku, jeśli zmieniłby się tylko znacznik czasu
    old = dict(prev, updated=None)
    if old == dict(out, updated=None):
        print("Bez zmian")
        return
    (DATA / "orbits.json").write_text(json.dumps(out, indent=1, ensure_ascii=False) + "\n")
    print(f"Zapisano orbits.json: {len(sats)} satelitów, {len(unmatched)} bez NORAD, rekord: {record}")


if __name__ == "__main__":
    main()
