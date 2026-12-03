#include "stats.h"

#include <LittleFS.h>

#include "timeutil.h"

namespace {

constexpr uint32_t MAGIC = 0x53415443;  // "SATC"
constexpr uint16_t VERSION = 2;
const char* const STATS_BIN = "/stats.bin";
const char* const STATS_TMP = "/stats.tmp";

// A log time later than "now" by more than this belongs to the previous day.
constexpr time_t MIDNIGHT_SLACK_S = 600;

uint32_t fnv1a(uint32_t h, const void* data, size_t n) {
  const uint8_t* p = static_cast<const uint8_t*>(data);
  for (size_t i = 0; i < n; i++) h = (h ^ p[i]) * 16777619u;
  return h;
}

// Identifies a log event for dedup: kind ('L'isten / 'P'acket) + time + satellite + size.
uint32_t eventKey(uint8_t kind, uint32_t t, const char* sat, uint16_t len) {
  uint32_t h = 2166136261u;
  h = fnv1a(h, &kind, 1);
  h = fnv1a(h, &t, 4);
  h = fnv1a(h, sat, strlen(sat));
  h = fnv1a(h, &len, 2);
  return h ? h : 1;  // 0 marks an empty dedup slot
}

int16_t toFixed10(float v) {
  float x = constrain(v * 10.0f, -32000.0f, 32000.0f);
  return (int16_t)(x < 0 ? x - 0.5f : x + 0.5f);
}

uint32_t mhzToKhz(float mhz) { return mhz > 0 ? (uint32_t)(mhz * 1000 + 0.5f) : 0; }

void copyName(char* dst, size_t cap, const char* src) {
  strncpy(dst, src, cap - 1);
  dst[cap - 1] = 0;
}

}  // namespace

// ---------------------------------------------------------------- storage

void Stats::reset() {
  memset(&d_, 0, sizeof(d_));
  d_.magic = MAGIC;
  d_.version = VERSION;
  time_t now = time(nullptr);
  d_.since = timeutil::clockValid(now) ? now : 0;
}

bool Stats::begin() {
  if (!LittleFS.begin()) {
    Serial.println(F("[fs] mount failed, formatting"));
    LittleFS.format();
    if (!LittleFS.begin()) return false;
  }
  reset();
  dirty_ = false;

  File f = LittleFS.open(STATS_BIN, "r");
  if (!f) {
    Serial.println(F("[stats] no saved stats, starting fresh"));
    return true;
  }
  bool ok = f.size() == sizeof(StatsData) && f.read((uint8_t*)&d_, sizeof(d_)) == sizeof(d_) &&
            d_.magic == MAGIC && d_.version == VERSION && d_.nSats <= cfg::MAX_SATS;
  f.close();
  if (!ok) {
    Serial.println(F("[stats] saved stats incompatible, starting fresh"));
    reset();
    return true;
  }
  Serial.printf("[stats] loaded: %u packets, %u sats\n", (unsigned)d_.totalPackets, d_.nSats);
  return true;
}

bool Stats::save() {
  File f = LittleFS.open(STATS_TMP, "w");
  if (!f) return false;
  size_t n = f.write((const uint8_t*)&d_, sizeof(d_));
  f.close();
  if (n != sizeof(d_)) return false;
  LittleFS.remove(STATS_BIN);
  if (!LittleFS.rename(STATS_TMP, STATS_BIN)) return false;
  dirty_ = false;
  return true;
}

// ---------------------------------------------------------------- log events

void Stats::beginPoll(time_t nowUtc) {
  now_ = nowUtc;
  pollPackets_ = pollSessions_ = 0;
  if (d_.since == 0) {
    d_.since = nowUtc;
    dirty_ = true;
  }
}

// Log time (local HH:MM:SS, no date) -> epoch UTC.
// A time "in the future" means the event happened before midnight.
time_t Stats::resolveTime(uint32_t secOfDay) const {
  struct tm tm;
  localtime_r(&now_, &tm);
  tm.tm_hour = secOfDay / 3600;
  tm.tm_min = (secOfDay / 60) % 60;
  tm.tm_sec = secOfDay % 60;
  tm.tm_isdst = -1;
  time_t t = mktime(&tm);
  if (t > now_ + MIDNIGHT_SLACK_S) {
    tm.tm_mday -= 1;
    tm.tm_isdst = -1;
    t = mktime(&tm);
  }
  return t;
}

bool Stats::isNew(uint32_t t, uint32_t key) {
  if (t < d_.hwm) return false;
  if (t == d_.hwm) {
    for (uint32_t k : d_.dedup)
      if (k == key) return false;
  }
  d_.hwm = t;
  d_.dedup[d_.dedupHead] = key;
  d_.dedupHead = (d_.dedupHead + 1) % DEDUP_N;
  return true;
}

int Stats::findOrAddSat(const char* name) {
  for (int i = 0; i < d_.nSats; i++)
    if (strcmp(d_.sats[i].name, name) == 0) return i;
  if (d_.nSats >= cfg::MAX_SATS) return -1;
  SatRec& s = d_.sats[d_.nSats];
  memset(&s, 0, sizeof(s));
  copyName(s.name, sizeof(s.name), name);
  return d_.nSats++;
}

void Stats::onListen(const ListenEvent& e) {
  time_t t = resolveTime(e.secOfDay);
  // The session active at the end of a poll carries over to the next one (even if already seen).
  copyName(d_.carrySat, sizeof(d_.carrySat), e.sat);
  copyName(d_.carryMode, sizeof(d_.carryMode), e.mode);
  d_.carryFreq = e.freqMHz;
  d_.carryStart = t;

  if (!isNew(t, eventKey('L', t, e.sat, 0))) return;
  int i = findOrAddSat(e.sat);
  if (i < 0) return;
  SatRec& s = d_.sats[i];
  s.sessions++;
  s.lastListen = t;
  if (e.mode[0]) copyName(s.mode, sizeof(s.mode), e.mode);
  if (e.freqMHz > 0) s.freqKHz = mhzToKhz(e.freqMHz);
  pollSessions_++;
  dirty_ = true;
  Serial.printf("[listen] %s %s %.4f MHz\n", e.sat, e.mode, e.freqMHz);
}

void Stats::onPacket(const PacketEvent& e) {
  time_t t = resolveTime(e.secOfDay);
  // A carried-over session only explains packets received after it started.
  bool known = e.sat[0] && !(e.carried && t < (time_t)d_.carryStart);
  if (!isNew(t, eventKey('P', t, known ? e.sat : "", e.len))) return;
  dirty_ = true;
  if (!known) {
    d_.unknownPackets++;
    Serial.printf("[packet] %u B from unknown satellite\n", e.len);
    return;
  }
  int i = findOrAddSat(e.sat);
  if (i < 0) return;

  SatRec& s = d_.sats[i];
  if (s.sessions == 0) {  // the session started before the first poll
    s.sessions = 1;
    s.lastListen = t;
  }
  if (!s.mode[0] && e.mode[0]) copyName(s.mode, sizeof(s.mode), e.mode);
  if (!s.freqKHz) s.freqKHz = mhzToKhz(e.freqMHz);
  s.count++;
  if (!s.first) s.first = t;
  s.last = t;
  if (e.hasSignal) {
    int16_t rssi = toFixed10(e.rssi), snr = toFixed10(e.snr);
    if (!s.hasSignal) {
      s.bestRssi10 = rssi;
      s.bestSnr10 = s.minSnr10 = snr;
      s.hasSignal = 1;
    } else {
      s.bestRssi10 = max(s.bestRssi10, rssi);
      s.bestSnr10 = max(s.bestSnr10, snr);
      s.minSnr10 = min(s.minSnr10, snr);
    }
  }
  addRecent(t, (uint8_t)i, e);
  addDaily(t);
  d_.totalPackets++;
  pollPackets_++;
  Serial.printf("[packet] %s %u B rssi %.1f snr %.1f\n", e.sat, e.len, e.rssi, e.snr);
}

void Stats::addRecent(uint32_t t, uint8_t sat, const PacketEvent& e) {
  RecentRec& r = d_.recent[d_.recentHead];
  r.t = t;
  r.sat = sat;
  r.hasSignal = e.hasSignal;
  r.len = e.len;
  r.rssi10 = toFixed10(e.rssi);
  r.snr10 = toFixed10(e.snr);
  d_.recentHead = (d_.recentHead + 1) % cfg::RECENT_N;
  if (d_.recentCount < cfg::RECENT_N) d_.recentCount++;
}

// Ring of per-day counters; a new day replaces the oldest one.
void Stats::addDaily(time_t t) {
  uint32_t ymd = timeutil::localYmd(t);
  DailyRec* oldest = &d_.daily[0];
  for (DailyRec& day : d_.daily) {
    if (day.ymd == ymd) {
      day.count++;
      return;
    }
    if (day.ymd < oldest->ymd) oldest = &day;
  }
  if (oldest->ymd > ymd) return;  // older than every day in the ring
  oldest->ymd = ymd;
  oldest->count = 1;
}

void Stats::setNoiseFloor(float dBm) {
  int16_t v = toFixed10(dBm);
  if (v != d_.noiseFloor10) {
    d_.noiseFloor10 = v;
    dirty_ = true;
  }
}

uint16_t Stats::satsWithPackets() const {
  uint16_t n = 0;
  for (int i = 0; i < d_.nSats; i++)
    if (d_.sats[i].count) n++;
  return n;
}
