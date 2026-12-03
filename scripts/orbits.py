#!/usr/bin/env python3
"""Builds data/orbits.json: TLEs of the satellites the station listened to + packet distances.

- TinyGS name -> NORAD ID: manually from data/sat_map.json, otherwise automatically by name
  in the Celestrak catalog (GROUP=active) and SatNOGS DB, with a NAME= query for the rest.
- TLEs are refreshed at most every ~20 h (Celestrak asks not to download more often than they
  change); in between only the distances of new packets are computed.
- distance record = the largest station-satellite distance at the moment a packet was received.

Requires STATION_LAT, STATION_LON (optionally STATION_ALT in metres) environment variables.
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
SATNOGS_SATS = "https://db.satnogs.org/api/satellites/?format=json"
UA = {"User-Agent": "sat-catcher-orbits (GitHub Action)"}
REFRESH_H = 20
MODE_SUFFIX = re.compile(r"[\s_-]+(FSK|GFSK|GMSK|LORA|BPSK|AFSK)$", re.I)
# TinyGS listening modes, not satellites
NOT_SATELLITES = re.compile(r"^(Surv[\w-]*|unknown)$", re.I)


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
    """Celestrak; None on error (403 = this data was already downloaded from this IP, common on CI runners)."""
    if params.get("GROUP") and os.environ.get("CELESTRAK_FILE"):  # local tests
        return Path(os.environ["CELESTRAK_FILE"]).read_text()
    try:
        return http_get(CELESTRAK + "?" + urllib.parse.urlencode(params))
    except Exception as ex:  # noqa: BLE001
        print(f"  Celestrak {params}: {ex}")
        return None


def fetch_satnogs():
    """SatNOGS DB: TLEs of amateur satellites, as a complement to Celestrak."""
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


def fetch_satnogs_names():
    """SatNOGS DB satellite names (incl. alternative names) -> NORAD ID.

    Freshly launched objects are often listed in TLE catalogs only as 'OBJECT K'; SatNOGS
    knows them by mission name. Its temporary IDs (98xxx/99xxx) are replaced by the real
    catalog number in norad_follow_id once it is known.
    """
    try:
        if os.environ.get("SATNOGS_SATS_FILE"):
            data = json.loads(Path(os.environ["SATNOGS_SATS_FILE"]).read_text())
        else:
            data = json.loads(http_get(SATNOGS_SATS))
    except Exception as ex:  # noqa: BLE001
        print(f"  SatNOGS satellites: {ex}")
        return {}
    out = {}
    for e in data:
        if e.get("status") == "re-entered":
            continue
        norad = e.get("norad_follow_id") or e.get("norad_cat_id")
        if not norad:
            continue
        for name in [e.get("name") or ""] + (e.get("names") or "").split(","):
            if name.strip():
                out.setdefault(norm(name), int(norad))
    return out


ALPHA5 = "ABCDEFGHJKLMNPQRSTUVWXYZ"  # without I and O


def norad_of(l1):
    """Catalog number from TLE line 1, including the Alpha-5 format (A1157 = 101157)."""
    f = l1[2:7]
    if f[0].isalpha():
        return (ALPHA5.index(f[0].upper()) + 10) * 10000 + int(f[1:])
    return int(f)


def index_catalog(entries):
    """norm(name) -> entry; also indexes the name in parentheses: 'FOSSASAT-2E19 (TAT-E)'."""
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
        sys.exit("Missing STATION_LAT / STATION_LON (Settings → Secrets and variables → Actions → Variables)")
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
    # names looked up in a catalog at least once (older orbits.json files lack this list)
    checked = set(prev.get("checked", []))
    unknown = [n for n in names if n not in prev_sats and n not in checked]
    changed_map = any(prev_sats.get(n, {}).get("norad") != int(v) for n, v in sat_map.items() if n in names)
    recent_fetch = fetched and now - parse_iso(fetched) < timedelta(hours=2)
    refresh = stale or changed_map or "checked" not in prev or (unknown and not recent_fetch)

    sats = {}
    unmatched = []
    if refresh:
        print(f"Fetching TLEs (stale={stale}, new={unknown}, map changed={changed_map})")
        celestrak = parse_tle(fetch({"GROUP": "active", "FORMAT": "tle"}))
        satnogs = fetch_satnogs()
        satnogs_names = fetch_satnogs_names()
        print(f"  Celestrak: {len(celestrak)} objects, SatNOGS: {len(satnogs)}")
        if not celestrak and not satnogs:
            print("::warning::Could not fetch TLEs from any source, keeping the previous ones")
            sats = {n: prev_sats[n] for n in names if n in prev_sats}
            unmatched = [n for n in names if n not in sats]
        else:
            catalog = celestrak + satnogs  # Celestrak takes precedence (setdefault)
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
                    norad = satnogs_names.get(norm(n))
                    if e is None and norad:
                        # known to SatNOGS under its mission name -> TLE by catalog number
                        got = [by_norad[norad]] if norad in by_norad else parse_tle(fetch({"CATNR": norad, "FORMAT": "tle"}))
                        if got:
                            cn, l1, l2 = got[0]
                            e = {"cat_name": cn, "norad": norad, "tle1": l1, "tle2": l2}
                    if e is None:
                        # query by name (also finds objects outside GROUP=active)
                        got = parse_tle(fetch({"NAME": MODE_SUFFIX.sub("", n), "FORMAT": "tle"}))
                        time.sleep(1)
                        exact = [g for g in got if norm(re.sub(r"\s*\(.*\)", "", g[0])) == norm(n)]
                        if exact:
                            cn, l1, l2 = exact[0]
                            e = {"cat_name": cn, "norad": norad_of(l1), "tle1": l1, "tle2": l2}
                    if e:
                        e = dict(e, source="auto")
                if not e and n in prev_sats:
                    e = prev_sats[n]  # temporarily unavailable -> keep the old TLE
                if e:
                    sats[n] = dict(e, name=n)
                else:
                    unmatched.append(n)
            fetched = iso(now)
            checked = set(names)
    else:
        print(f"TLEs are fresh, only computing distances (not looked up yet: {unknown})")
        sats = {n: prev_sats[n] for n in names if n in prev_sats}
        unmatched = [n for n in names if n not in sats]

    for n in unmatched:
        print(f"  no NORAD ID for: {n} (add it to data/sat_map.json)")

    # ---- packet distances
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
        print(f"  {key}: {km} km, elevation {elev}°")
        # elevation < -5° most likely means a wrong TLE match, skip it for the record
        if elev > -5 and (not record or km > record["km"]):
            record = {"km": km, "sat": p["sat"], "t": p["t"], "el": elev}

    # keep only packets that are still in "recent"
    keep = {f'{p["t"]}|{p["sat"]}' for p in stats.get("recent", [])}
    distances = {k: v for k, v in distances.items() if k in keep}

    out = {
        "updated": iso(now),
        "tle_fetched": fetched,
        # ~1 km: the position on the site is public
        "station": {"lat": round(lat, 2), "lon": round(lon, 2), "alt": round(alt)},
        "sats": sorted(
            ({k: s[k] for k in ("name", "norad", "cat_name", "source", "tle1", "tle2") if k in s} for s in sats.values()),
            key=lambda s: s["name"],
        ),
        "unmatched": sorted(unmatched),
        "checked": sorted(checked & set(names)),
        "record_distance": record,
        "distances": distances,
    }
    # do not rewrite the file if only the timestamp would change
    old = dict(prev, updated=None)
    if old == dict(out, updated=None):
        print("No changes")
        return
    (DATA / "orbits.json").write_text(json.dumps(out, indent=1, ensure_ascii=False) + "\n")
    print(f"Wrote orbits.json: {len(sats)} satellites, {len(unmatched)} without NORAD ID, record: {record}")


if __name__ == "__main__":
    main()
