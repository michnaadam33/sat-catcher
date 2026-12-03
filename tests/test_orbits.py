"""Unit tests of scripts/orbits.py (offline): `pytest tests/`."""
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))

import orbits  # noqa: E402

L1 = "1 57179U 23091H   26336.50000000  .00010000  00000-0  50000-3 0  9991"
L2 = "2 57179  97.5000 100.0000 0010000  90.0000 270.0000 15.20000000 12345"


def tle(name, norad):
    return (name, L1.replace("57179", f"{norad:05d}" if isinstance(norad, int) else norad), L2)


def test_norad_of_plain_and_alpha5():
    assert orbits.norad_of(L1) == 57179
    assert orbits.norad_of(L1.replace("57179", "A1157")) == 101157
    assert orbits.norad_of(L1.replace("57179", "Z9999")) == 339999


def test_norm_ignores_case_separators_and_mode_suffix():
    assert orbits.norm("Norby-2 FSK") == orbits.norm("NORBY 2") == "NORBY2"


def test_parse_tle_skips_junk():
    text = f"garbage\nNORBY-2\n{L1}\n{L2}\n\n"
    assert orbits.parse_tle(text) == [("NORBY-2", L1, L2)]
    assert orbits.parse_tle(None) == []


def test_listened_names_split_groups_and_pseudo_satellites():
    stats = {"listened": [{"name": "Tianqi"}, {"name": "Norby-2"}, {"name": "Surv_CSTP_1"}, {"name": "unknown"}],
             "satellites": [{"name": "Norby-2"}]}
    assert orbits.listened_names(stats) == (["Norby-2"], ["Tianqi"])


def test_catalog_matches_by_name_alt_name_and_sat_map():
    cat = orbits.Catalog([tle("NORBY-2", 57179), tle("FOSSASAT-2E19 (TAT-E)", 50000), tle("OBJECT K", 61744)],
                         satnogs_names={"MISSIONX": 50000})
    assert cat.find("Norby-2 FSK", {})["norad"] == 57179
    assert cat.find("TAT-E", {})["cat_name"] == "FOSSASAT-2E19 (TAT-E)"
    assert cat.find("MissionX", {})["norad"] == 50000  # via SatNOGS names
    hit = cat.find("CSTP-2.11", {"CSTP-2.11": 61744})
    assert hit["source"] == "sat_map" and hit["cat_name"] == "OBJECT K"


def test_catalog_constellation_members():
    cat = orbits.Catalog([tle("TIANQI-23", 50001), tle("TIANQI 5", 50002), tle("NORBY-2", 57179)])
    assert sorted(cat.members("Tianqi")) == ["Tianqi-23", "Tianqi-5"]


def test_refresh_reason():
    now = datetime(2026, 12, 3, 12, tzinfo=timezone.utc)
    fresh = orbits.iso(now - timedelta(hours=3))
    prev = {"tle_fetched": fresh, "checked": ["Norby-2"],
            "sats": [{"name": "Norby-2", "norad": 57179}, {"name": "Tianqi-1", "member_of": "Tianqi"}]}
    assert orbits.refresh_reason(prev, ["Norby-2"], ["Tianqi"], {}, now) is None
    assert orbits.refresh_reason(prev, ["Norby-2", "New-1"], [], {}, now).startswith("new satellites")
    assert orbits.refresh_reason(prev, ["Norby-2"], [], {"Norby-2": 1}, now) == "sat_map.json changed"
    assert orbits.refresh_reason({**prev, "sats": []}, [], ["Tianqi"], {}, now) == "constellation without members"
    stale = {**prev, "tle_fetched": orbits.iso(now - timedelta(hours=21))}
    assert orbits.refresh_reason(stale, ["Norby-2"], [], {}, now) == "stale"
