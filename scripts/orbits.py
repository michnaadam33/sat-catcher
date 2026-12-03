#!/usr/bin/env python3
"""Builds data/orbits.json: TLEs of the satellites the station listened to, plus packet distances.

- TinyGS name -> NORAD ID: from data/sat_map.json when listed there, otherwise matched by name
  against the Celestrak catalog (GROUP=active), SatNOGS DB TLEs and SatNOGS satellite names,
  with a Celestrak NAME= query as the last resort.
- TLEs are refreshed at most every ~20 h (Celestrak asks clients not to download more often than
  the data changes); in between only the distances of new packets are computed.
- Distance record: the largest station-satellite distance at the moment a packet was received.
- Constellations logged under one generic name (TinyGS logs just "Tianqi"): each packet is
  attributed to the member that was highest above the station at that moment (an estimate).

Environment: STATION_LAT, STATION_LON (required), STATION_ALT in metres (optional).
For offline runs: SAT_DATA_DIR, CELESTRAK_FILE, SATNOGS_FILE, SATNOGS_SATS_FILE.
"""
from __future__ import annotations

import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = Path(os.environ.get("SAT_DATA_DIR") or ROOT / "data")

CELESTRAK = "https://celestrak.org/NORAD/elements/gp.php"
SATNOGS_TLES = "https://db.satnogs.org/api/tle/?format=json"
SATNOGS_SATS = "https://db.satnogs.org/api/satellites/?format=json"
USER_AGENT = {"User-Agent": "sat-catcher-orbits (GitHub Action)"}

REFRESH_AFTER = timedelta(hours=20)
# a newly heard satellite triggers a refresh, but not more often than this
LOOKUP_COOLDOWN = timedelta(hours=2)
DEFAULT_ALT_M = 220
# degrees; below this no constellation member was really in view of the station
MIN_ATTRIBUTION_EL = -2.0
# degrees; a packet "received" from further below the horizon points to a wrong TLE match
MIN_RECORD_EL = -5.0

MODE_SUFFIX = re.compile(r"[\s_-]+(FSK|GFSK|GMSK|LORA|BPSK|AFSK)$", re.I)
# TinyGS listening modes, not satellites
NOT_SATELLITES = re.compile(r"^(Surv[\w-]*|unknown)$", re.I)
# Generic TinyGS names standing for a whole constellation -> catalog name pattern of its members.
GROUPS = {"Tianqi": re.compile(r"^TIANQI[\s-]?(\d+)\b", re.I)}

Tle = tuple[str, str, str]  # (catalog name, line 1, line 2)


# ---------------------------------------------------------------- helpers

def iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_iso(s: str) -> datetime:
    return datetime.strptime(s, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)


def load_json(name: str, default):
    try:
        return json.loads((DATA / name).read_text())
    except (FileNotFoundError, json.JSONDecodeError):
        return default


def norm(name: str) -> str:
    """Name key for matching: 'Norby-2 FSK' and 'NORBY 2' -> 'NORBY2'."""
    return re.sub(r"[^A-Z0-9]", "", MODE_SUFFIX.sub("", name.strip()).upper())


ALPHA5 = "ABCDEFGHJKLMNPQRSTUVWXYZ"  # Alpha-5 letters (no I and O)


def norad_of(line1: str) -> int:
    """Catalog number from TLE line 1, including the Alpha-5 format (A1157 = 101157)."""
    f = line1[2:7]
    if f[0].isalpha():
        return (ALPHA5.index(f[0].upper()) + 10) * 10000 + int(f[1:])
    return int(f)


def parse_tle(text: str | None) -> list[Tle]:
    """Three-line TLE text -> [(name, line1, line2)]."""
    if not text:
        return []
    lines = [l.rstrip() for l in text.splitlines() if l.strip()]
    return [
        (lines[i].strip(), lines[i + 1], lines[i + 2])
        for i in range(len(lines) - 2)
        if lines[i + 1].startswith("1 ") and lines[i + 2].startswith("2 ") and not lines[i].startswith(("1 ", "2 "))
    ]


def tle_entry(tle: Tle, norad: int | None = None, **extra) -> dict:
    name, l1, l2 = tle
    return {"cat_name": name, "norad": norad if norad is not None else norad_of(l1), "tle1": l1, "tle2": l2, **extra}


# ---------------------------------------------------------------- sources

def http_get(url: str) -> str:
    req = urllib.request.Request(url, headers=USER_AGENT)
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read().decode("utf-8", "replace")


def fetch_celestrak(**params) -> list[Tle]:
    """Celestrak GP query; [] on error (HTTP 403 = already downloaded from this IP, common on CI)."""
    if "GROUP" in params and os.environ.get("CELESTRAK_FILE"):
        return parse_tle(Path(os.environ["CELESTRAK_FILE"]).read_text())
    try:
        return parse_tle(http_get(CELESTRAK + "?" + urllib.parse.urlencode({**params, "FORMAT": "tle"})))
    except Exception as ex:  # noqa: BLE001 - a missing source must not fail the run
        print(f"  Celestrak {params}: {ex}")
        return []


def fetch_json(url: str, env_file: str, label: str):
    try:
        if os.environ.get(env_file):
            return json.loads(Path(os.environ[env_file]).read_text())
        return json.loads(http_get(url))
    except Exception as ex:  # noqa: BLE001
        print(f"  {label}: {ex}")
        return []


def fetch_satnogs_tles() -> list[Tle]:
    """SatNOGS DB: TLEs of amateur satellites, complementing Celestrak."""
    data = fetch_json(SATNOGS_TLES, "SATNOGS_FILE", "SatNOGS")
    return [(re.sub(r"^0 ", "", e["tle0"]).strip(), e["tle1"], e["tle2"]) for e in data if e.get("tle1")]


def fetch_satnogs_names() -> dict[str, int]:
    """SatNOGS DB satellite names (incl. alternative names) -> NORAD ID.

    Freshly launched objects are often listed in TLE catalogs only as 'OBJECT K'; SatNOGS knows
    them by mission name. Its temporary IDs (98xxx/99xxx) are replaced by the real catalog
    number in norad_follow_id once it is known.
    """
    out: dict[str, int] = {}
    for e in fetch_json(SATNOGS_SATS, "SATNOGS_SATS_FILE", "SatNOGS satellites"):
        norad = e.get("norad_follow_id") or e.get("norad_cat_id")
        if e.get("status") == "re-entered" or not norad:
            continue
        for name in [e.get("name") or "", *(e.get("names") or "").split(",")]:
            if name.strip():
                out.setdefault(norm(name), int(norad))
    return out


@dataclass
class Catalog:
    """All TLE sources merged; Celestrak entries take precedence over SatNOGS."""

    tles: list[Tle]
    satnogs_names: dict[str, int] = field(default_factory=dict)

    def __post_init__(self):
        self.by_name: dict[str, dict] = {}
        self.by_norad: dict[int, Tle] = {}
        for tle in self.tles:
            entry = tle_entry(tle)
            # 'FOSSASAT-2E19 (TAT-E)' is indexed under both names
            base = re.sub(r"\s*\(.*\)\s*$", "", tle[0])
            self.by_name.setdefault(norm(base), entry)
            alt = re.search(r"\((.*)\)", tle[0])
            if alt:
                self.by_name.setdefault(norm(alt.group(1)), entry)
            self.by_norad.setdefault(entry["norad"], tle)

    @classmethod
    def download(cls) -> Catalog:
        celestrak = fetch_celestrak(GROUP="active")
        satnogs = fetch_satnogs_tles()
        print(f"  Celestrak: {len(celestrak)} objects, SatNOGS: {len(satnogs)}")
        return cls(celestrak + satnogs, fetch_satnogs_names() if celestrak or satnogs else {})

    def tle_by_norad(self, norad: int) -> Tle | None:
        if norad in self.by_norad:
            return self.by_norad[norad]
        got = fetch_celestrak(CATNR=norad)  # outside GROUP=active, e.g. just launched
        return got[0] if got else None

    def find(self, name: str, sat_map: dict) -> dict | None:
        """TLE entry for a TinyGS satellite name, or None."""
        mapped = sat_map.get(name) or sat_map.get(MODE_SUFFIX.sub("", name))  # "Norby-2 FSK" -> "Norby-2"
        if mapped:
            tle = self.tle_by_norad(int(mapped))
            return tle_entry(tle, int(mapped), source="sat_map") if tle else None

        entry = self.by_name.get(norm(name))
        if entry is None and (norad := self.satnogs_names.get(norm(name))):
            # known to SatNOGS by its mission name -> TLE by catalog number
            tle = self.tle_by_norad(norad)
            entry = tle_entry(tle, norad) if tle else None
        if entry is None:
            # query by name (also finds objects outside GROUP=active)
            got = fetch_celestrak(NAME=MODE_SUFFIX.sub("", name))
            time.sleep(1)
            exact = [t for t in got if norm(re.sub(r"\s*\(.*\)", "", t[0])) == norm(name)]
            entry = tle_entry(exact[0]) if exact else None
        return dict(entry, source="auto") if entry else None

    def members(self, group: str) -> dict[str, dict]:
        """Catalog entries of a constellation, named like TinyGS names them: TIANQI-23 -> Tianqi-23."""
        out: dict[str, dict] = {}
        for tle in self.tles:
            m = GROUPS[group].match(tle[0].strip())
            if m:
                out.setdefault(f"{group}-{int(m.group(1))}", tle_entry(tle, source="constellation"))
        return out


# ---------------------------------------------------------------- satellites

def listened_names(stats: dict) -> tuple[list[str], list[str]]:
    """(satellite names, generic constellation names) the station listened to."""
    names: list[str] = []
    for s in stats.get("listened", []) + stats.get("satellites", []):
        n = s["name"]
        if n not in names and not NOT_SATELLITES.match(n):
            names.append(n)
    return [n for n in names if n not in GROUPS], [g for g in GROUPS if g in names]


def refresh_reason(prev: dict, names: list[str], groups: list[str], sat_map: dict, now: datetime) -> str | None:
    """Why the TLEs must be downloaded again, or None when the previous ones are good enough."""
    prev_sats = {s["name"]: s for s in prev.get("sats", [])}
    fetched = prev.get("tle_fetched")
    age = now - parse_iso(fetched) if fetched else None
    if age is None or age > REFRESH_AFTER:
        return "stale"
    if "checked" not in prev:  # written by an older version of this script
        return "no lookup history"
    if any(prev_sats.get(n, {}).get("norad") != int(v) for n, v in sat_map.items() if n in names):
        return "sat_map.json changed"
    # constellation members come from the catalog, so a group without members needs a refresh
    if any(not any(s.get("member_of") == g for s in prev_sats.values()) for g in groups):
        return "constellation without members"
    unknown = [n for n in names if n not in prev_sats and n not in prev["checked"]]
    if unknown and age > LOOKUP_COOLDOWN:
        return f"new satellites: {', '.join(unknown)}"
    return None


def resolve_satellites(catalog: Catalog, names, groups, sat_map, prev_sats) -> tuple[dict, list[str]]:
    """TLE entries for the listened satellites and constellation members; names left unmatched."""
    sats: dict[str, dict] = {}
    unmatched: list[str] = []
    for n in names:
        # a satellite temporarily missing from the catalog keeps its previous TLE
        entry = catalog.find(n, sat_map) or prev_sats.get(n)
        if entry:
            sats[n] = dict(entry, name=n)
        else:
            unmatched.append(n)
    for g in groups:
        for member, entry in catalog.members(g).items():
            if member in sats:
                sats[member]["member_of"] = g  # also listened to under its own name
            else:
                sats[member] = dict(entry, name=member, member_of=g)
    return sats, unmatched


# ---------------------------------------------------------------- distances

def _extreme(pick, current, value):
    return value if current is None else pick(current, value)


@dataclass
class Distances:
    """Station-satellite distance at the reception of each packet in stats.json's "recent" list."""

    station: object  # skyfield GeographicPosition
    sats: dict
    groups: list[str]
    distances: dict
    record: dict | None
    inferred: dict  # per-member statistics of attributed constellation packets

    def __post_init__(self):
        from skyfield.api import EarthSatellite, load

        self._ts = load.timescale()
        self._earth_satellite = EarthSatellite
        self._objects: dict[str, object] = {}

    def look(self, name: str, t) -> tuple[float, float]:
        """(distance km, elevation degrees) of a satellite at time t."""
        if name not in self._objects:
            s = self.sats[name]
            self._objects[name] = self._earth_satellite(s["tle1"], s["tle2"], name, self._ts)
        el, _, dist = (self._objects[name] - self.station).at(t).altaz()
        return round(float(dist.km), 1), round(float(el.degrees), 1)

    def add_packets(self, recent: list[dict]):
        for p in recent:
            key = f'{p["t"]}|{p["sat"]}'
            if key in self.distances:
                continue
            t = self._ts.from_datetime(parse_iso(p["t"]))
            if p["sat"] in self.groups:
                result = self._attribute(p, t)
            elif p["sat"] in self.sats:
                km, el = self.look(p["sat"], t)
                result = {"km": km, "el": el}
            else:
                continue
            if result is None:
                continue
            self.distances[key] = result
            if "km" not in result:
                continue
            sat_name = result.get("sat", p["sat"])
            print(f"  {key}: {sat_name} {result['km']} km, elevation {result['el']}°")
            if result["el"] > MIN_RECORD_EL and (not self.record or result["km"] > self.record["km"]):
                self.record = {"km": result["km"], "sat": sat_name, "t": p["t"], "el": result["el"]}
                if result.get("est"):
                    self.record["est"] = True

        # keep only packets still in "recent"
        keep = {f'{p["t"]}|{p["sat"]}' for p in recent}
        self.distances = {k: v for k, v in self.distances.items() if k in keep}

    def _attribute(self, p: dict, t) -> dict | None:
        """A generic constellation packet -> the member highest above the station."""
        members = [n for n, s in self.sats.items() if s.get("member_of") == p["sat"]]
        if not members:
            return None  # retried once the members are known
        name, km, el = max(((n, *self.look(n, t)) for n in members), key=lambda x: x[2])
        if el < MIN_ATTRIBUTION_EL:
            return {"sat": None}  # processed, but no member was in view
        stats = self.inferred.setdefault(name, {"count": 0, "first": p["t"], "last": p["t"],
                                                "best_rssi": None, "best_snr": None, "min_snr": None})
        stats["count"] += 1
        stats["first"], stats["last"] = min(stats["first"], p["t"]), max(stats["last"], p["t"])
        if p.get("rssi") is not None:
            stats["best_rssi"] = _extreme(max, stats["best_rssi"], p["rssi"])
        if p.get("snr") is not None:
            stats["best_snr"] = _extreme(max, stats["best_snr"], p["snr"])
            stats["min_snr"] = _extreme(min, stats["min_snr"], p["snr"])
        return {"km": km, "el": el, "sat": name, "est": True}


# ---------------------------------------------------------------- main

def station_position() -> tuple[float, float, float]:
    lat, lon = os.environ.get("STATION_LAT"), os.environ.get("STATION_LON")
    if not lat or not lon:
        sys.exit("Missing STATION_LAT / STATION_LON (Settings → Secrets and variables → Actions → Variables)")
    return float(lat), float(lon), float(os.environ.get("STATION_ALT") or DEFAULT_ALT_M)


def main():
    from skyfield.api import wgs84

    lat, lon, alt = station_position()
    stats = load_json("stats.json", {})
    sat_map = {k: v for k, v in load_json("sat_map.json", {}).items() if not k.startswith("_")}
    prev = load_json("orbits.json", {})
    now = datetime.now(timezone.utc)

    names, groups = listened_names(stats)
    prev_sats = {s["name"]: s for s in prev.get("sats", [])}
    fetched = prev.get("tle_fetched")
    checked = set(prev.get("checked", []))

    reason = refresh_reason(prev, names, groups, sat_map, now)
    catalog = None
    if reason:
        print(f"Fetching TLEs ({reason})")
        catalog = Catalog.download()
        if not catalog.tles:
            print("::warning::Could not fetch TLEs from any source, keeping the previous ones")
            catalog = None
    else:
        print("TLEs are fresh, only computing distances")

    if catalog:
        sats, unmatched = resolve_satellites(catalog, names, groups, sat_map, prev_sats)
        fetched = iso(now)
        checked = set(names)
    else:
        sats = {n: s for n, s in prev_sats.items() if n in names or s.get("member_of") in groups}
        unmatched = [n for n in names if n not in sats]
    for n in unmatched:
        print(f"  no NORAD ID for: {n} (add it to data/sat_map.json)")

    dist = Distances(
        station=wgs84.latlon(lat, lon, elevation_m=alt),
        sats=sats,
        groups=groups,
        distances=dict(prev.get("distances", {})),
        record=prev.get("record_distance"),
        inferred={k: v for k, v in prev.get("inferred", {}).items() if sats.get(k, {}).get("member_of")},
    )
    dist.add_packets(stats.get("recent", []))

    out = {
        "updated": iso(now),
        "tle_fetched": fetched,
        # rounded to ~1 km: this file and the site are public
        "station": {"lat": round(lat, 2), "lon": round(lon, 2), "alt": round(alt)},
        "sats": sorted(
            ({k: s[k] for k in ("name", "norad", "cat_name", "source", "member_of", "tle1", "tle2") if k in s}
             for s in sats.values()),
            key=lambda s: s["name"],
        ),
        "unmatched": sorted(unmatched),
        "checked": sorted(checked & set(names)),
        "record_distance": dist.record,
        "distances": dist.distances,
        "groups": {g: sorted(n for n, s in sats.items() if s.get("member_of") == g) for g in groups},
        "inferred": dict(sorted(dist.inferred.items())),
    }
    # do not rewrite the file (and commit) if only the timestamp would change
    if dict(prev, updated=None) == dict(out, updated=None):
        print("No changes")
        return
    (DATA / "orbits.json").write_text(json.dumps(out, indent=1, ensure_ascii=False) + "\n")
    print(f"Wrote orbits.json: {len(sats)} satellites, {len(unmatched)} without NORAD ID, record: {dist.record}")


if __name__ == "__main__":
    main()
