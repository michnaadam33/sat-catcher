#include "stats.h"

#include <LittleFS.h>
#include <time.h>

static const uint32_t MAGIC = 0x53415443;  // "SATC"
static const uint16_t VERSION = 2;
static const char* STATS_BIN = "/stats.bin";
static const char* STATS_TMP = "/stats.tmp";

void formatIso(char* buf, size_t n, time_t t) {
  struct tm tm;
  gmtime_r(&t, &tm);
  strftime(buf, n, "%Y-%m-%dT%H:%M:%SZ", &tm);
}

static uint32_t localYmd(time_t t) {
  struct tm tm;
  localtime_r(&t, &tm);
  return (tm.tm_year + 1900) * 10000 + (tm.tm_mon + 1) * 100 + tm.tm_mday;
}

static uint32_t fnv(uint32_t h, const void* data, size_t n) {
  const uint8_t* p = (const uint8_t*)data;
  for (size_t i = 0; i < n; i++) h = (h ^ p[i]) * 16777619u;
  return h;
}

static uint32_t eventKey(uint8_t kind, uint32_t t, const char* sat, uint16_t len) {
  uint32_t h = 2166136261u;
  h = fnv(h, &kind, 1);
  h = fnv(h, &t, 4);
  h = fnv(h, sat, strlen(sat));
  h = fnv(h, &len, 2);
  return h ? h : 1;
}

static int16_t to10(float v) {
  float x = v * 10.0f;
  if (x > 32000) x = 32000;
  if (x < -32000) x = -32000;
  return (int16_t)(x < 0 ? x - 0.5f : x + 0.5f);
}

// ---------------------------------------------------------------- storage

void Stats::resetAll() {
  memset(&d_, 0, sizeof(d_));
  d_.magic = MAGIC;
  d_.version = VERSION;
  d_.since = time(nullptr) > 1700000000 ? time(nullptr) : 0;
  dirty_ = true;
}

bool Stats::begin() {
  if (!LittleFS.begin()) {
    Serial.println(F("[fs] mount failed, formatting"));
    LittleFS.format();
    if (!LittleFS.begin()) return false;
  }
  resetAll();
  dirty_ = false;
  File f = LittleFS.open(STATS_BIN, "r");
  if (!f) {
    Serial.println(F("[stats] no saved stats, starting fresh"));
    return true;
  }
  if (f.size() != sizeof(StatsData)) {
    Serial.printf("[stats] size mismatch (%u != %u), starting fresh\n", (unsigned)f.size(),
                  (unsigned)sizeof(StatsData));
    f.close();
    return true;
  }
  size_t n = f.read((uint8_t*)&d_, sizeof(d_));
  f.close();
  if (n != sizeof(d_) || d_.magic != MAGIC || d_.version != VERSION || d_.nSats > MAX_SATS) {
    Serial.println(F("[stats] bad file, starting fresh"));
    resetAll();
    dirty_ = false;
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

// ---------------------------------------------------------------- parsing

void Stats::beginPoll(time_t nowUtc) {
  now_ = nowUtc;
  pollPackets_ = pollSessions_ = 0;
  if (d_.since == 0) {
    d_.since = nowUtc;
    dirty_ = true;
  }
}

void Stats::endPoll() {}

// Log time (local HH:MM:SS, no date) -> epoch UTC.
// If it lands "in the future", the event happened before midnight.
time_t Stats::resolveTime(uint32_t secOfDay) const {
  struct tm tm;
  localtime_r(&now_, &tm);
  tm.tm_hour = secOfDay / 3600;
  tm.tm_min = (secOfDay / 60) % 60;
  tm.tm_sec = secOfDay % 60;
  tm.tm_isdst = -1;
  time_t t = mktime(&tm);
  if (t > now_ + 600) {
    tm.tm_mday -= 1;
    tm.tm_isdst = -1;
    t = mktime(&tm);
  }
  return t;
}

bool Stats::isNew(uint32_t t, uint32_t key) {
  if (t < d_.hwm) return false;
  if (t == d_.hwm) {
    for (uint8_t i = 0; i < DEDUP_N; i++)
      if (d_.dedup[i] == key) return false;
  }
  d_.hwm = t;
  d_.dedup[d_.dedupHead] = key;
  d_.dedupHead = (d_.dedupHead + 1) % DEDUP_N;
  return true;
}

int Stats::findOrAddSat(const char* name) {
  for (int i = 0; i < d_.nSats; i++)
    if (strcmp(d_.sats[i].name, name) == 0) return i;
  if (d_.nSats >= MAX_SATS) return -1;
  SatRec& s = d_.sats[d_.nSats];
  memset(&s, 0, sizeof(s));
  strncpy(s.name, name, sizeof(s.name) - 1);
  return d_.nSats++;
}

void Stats::onListen(const ListenEvent& e) {
  time_t t = resolveTime(e.secOfDay);
  // The session active at the end of a poll carries over to the next one (even if already seen).
  strncpy(d_.carrySat, e.sat, sizeof(d_.carrySat) - 1);
  strncpy(d_.carryMode, e.mode, sizeof(d_.carryMode) - 1);
  d_.carryFreq = e.freqMHz;
  d_.carryStart = t;

  if (!isNew(t, eventKey('L', t, e.sat, 0))) return;
  int i = findOrAddSat(e.sat);
  if (i < 0) return;
  SatRec& s = d_.sats[i];
  s.sessions++;
  s.lastListen = t;
  if (e.mode[0]) strncpy(s.mode, e.mode, sizeof(s.mode) - 1);
  if (e.freqMHz > 0) s.freqKHz = (uint32_t)(e.freqMHz * 1000 + 0.5f);
  pollSessions_++;
  dirty_ = true;
  Serial.printf("[listen] %s %s %.4f MHz\n", e.sat, e.mode, e.freqMHz);
}

void Stats::onPacket(const PacketEvent& e) {
  time_t t = resolveTime(e.secOfDay);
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
  if (!s.mode[0] && e.mode[0]) strncpy(s.mode, e.mode, sizeof(s.mode) - 1);
  if (!s.freqKHz && e.freqMHz > 0) s.freqKHz = (uint32_t)(e.freqMHz * 1000 + 0.5f);
  s.count++;
  if (!s.first) s.first = t;
  s.last = t;
  if (e.hasSignal) {
    int16_t r = to10(e.rssi), n = to10(e.snr);
    if (!s.hasSignal) {
      s.bestRssi10 = r;
      s.bestSnr10 = n;
      s.minSnr10 = n;
      s.hasSignal = 1;
    } else {
      if (r > s.bestRssi10) s.bestRssi10 = r;
      if (n > s.bestSnr10) s.bestSnr10 = n;
      if (n < s.minSnr10) s.minSnr10 = n;
    }
  }
  RecentRec& rr = d_.recent[d_.recentHead];
  rr.t = t;
  rr.sat = (uint8_t)i;
  rr.hasSignal = e.hasSignal;
  rr.len = e.len;
  rr.rssi10 = to10(e.rssi);
  rr.snr10 = to10(e.snr);
  d_.recentHead = (d_.recentHead + 1) % RECENT_N;
  if (d_.recentCount < RECENT_N) d_.recentCount++;

  addDaily(t);
  d_.totalPackets++;
  pollPackets_++;
  Serial.printf("[packet] %s %u B rssi %.1f snr %.1f\n", e.sat, e.len, e.rssi, e.snr);
}

void Stats::addDaily(time_t t) {
  uint32_t ymd = localYmd(t);
  int oldest = 0;
  for (int i = 0; i < DAILY_N; i++) {
    if (d_.daily[i].ymd == ymd) {
      d_.daily[i].count++;
      return;
    }
    if (d_.daily[i].ymd < d_.daily[oldest].ymd) oldest = i;
  }
  if (d_.daily[oldest].ymd > ymd) return;  // older than everything in the ring
  d_.daily[oldest].ymd = ymd;
  d_.daily[oldest].count = 1;
}

void Stats::setNoiseFloor(float nf) {
  int16_t v = to10(nf);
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

// ---------------------------------------------------------------- JSON

static void jsonStr(Print& o, const char* s) {
  o.print('"');
  for (; *s; s++) {
    char c = *s;
    if (c == '"' || c == '\\') {
      o.print('\\');
      o.print(c);
    } else if ((uint8_t)c < 0x20) {
      o.printf("\\u%04x", c);
    } else {
      o.print(c);
    }
  }
  o.print('"');
}

static void jsonTime(Print& o, time_t t) {
  if (!t) {
    o.print(F("null"));
    return;
  }
  char b[24];
  formatIso(b, sizeof(b), t);
  o.print('"');
  o.print(b);
  o.print('"');
}

static void json10(Print& o, int16_t v10, bool valid) {
  if (!valid) {
    o.print(F("null"));
    return;
  }
  if (v10 < 0) {
    o.print('-');
    v10 = -v10;
  }
  o.printf("%d.%d", v10 / 10, v10 % 10);
}

static void jsonFreq(Print& o, uint32_t khz) {
  if (!khz) {
    o.print(F("null"));
    return;
  }
  o.printf("%u.%03u", (unsigned)(khz / 1000), (unsigned)(khz % 1000));
}

void Stats::writeJson(Print& o, time_t now) const {
  o.print(F("{\"station\":{\"name\":"));
  jsonStr(o, STATION_NAME);
  o.print(F(",\"updated\":"));
  jsonTime(o, now);
  o.print(F(",\"listening\":"));
  if (d_.carrySat[0]) {
    o.print(F("{\"sat\":"));
    jsonStr(o, d_.carrySat);
    o.print(F(",\"mode\":"));
    jsonStr(o, d_.carryMode);
    o.print(F(",\"freq\":"));
    jsonFreq(o, (uint32_t)(d_.carryFreq * 1000 + 0.5f));
    o.print(F(",\"since\":"));
    jsonTime(o, d_.carryStart);
    o.print('}');
  } else {
    o.print(F("null"));
  }
  o.print(F(",\"noise_floor\":"));
  json10(o, d_.noiseFloor10, d_.noiseFloor10 != 0);
  o.print(F("},\"totals\":{\"packets\":"));
  o.print(d_.totalPackets);
  o.print(F(",\"satellites\":"));
  o.print(satsWithPackets());
  o.print(F(",\"listened\":"));
  o.print(d_.nSats);
  o.print(F(",\"unknown_packets\":"));
  o.print(d_.unknownPackets);
  o.print(F(",\"since\":"));
  jsonTime(o, d_.since);

  o.print(F("},\n\"satellites\":["));
  bool first = true;
  for (int i = 0; i < d_.nSats; i++) {
    const SatRec& s = d_.sats[i];
    if (!s.count) continue;
    if (!first) o.print(',');
    first = false;
    o.print(F("\n{\"name\":"));
    jsonStr(o, s.name);
    o.printf(",\"count\":%u,\"first\":", (unsigned)s.count);
    jsonTime(o, s.first);
    o.print(F(",\"last\":"));
    jsonTime(o, s.last);
    o.print(F(",\"best_rssi\":"));
    json10(o, s.bestRssi10, s.hasSignal);
    o.print(F(",\"best_snr\":"));
    json10(o, s.bestSnr10, s.hasSignal);
    o.print(F(",\"min_snr\":"));
    json10(o, s.minSnr10, s.hasSignal);
    o.print(F(",\"freq\":"));
    jsonFreq(o, s.freqKHz);
    o.print(F(",\"mode\":"));
    jsonStr(o, s.mode);
    o.print('}');
  }

  o.print(F("],\n\"listened\":["));
  for (int i = 0; i < d_.nSats; i++) {
    const SatRec& s = d_.sats[i];
    if (i) o.print(',');
    o.print(F("\n{\"name\":"));
    jsonStr(o, s.name);
    o.printf(",\"sessions\":%u,\"last\":", (unsigned)s.sessions);
    jsonTime(o, s.lastListen);
    o.print(F(",\"freq\":"));
    jsonFreq(o, s.freqKHz);
    o.print(F(",\"mode\":"));
    jsonStr(o, s.mode);
    o.print('}');
  }

  o.print(F("],\n\"recent\":["));
  for (int k = 0; k < d_.recentCount; k++) {
    int idx = (d_.recentHead + RECENT_N - 1 - k) % RECENT_N;  // najnowsze pierwsze
    const RecentRec& r = d_.recent[idx];
    if (k) o.print(',');
    o.print(F("\n{\"t\":"));
    jsonTime(o, r.t);
    o.print(F(",\"sat\":"));
    jsonStr(o, r.sat < d_.nSats ? d_.sats[r.sat].name : "");
    o.print(F(",\"rssi\":"));
    json10(o, r.rssi10, r.hasSignal);
    o.print(F(",\"snr\":"));
    json10(o, r.snr10, r.hasSignal);
    o.printf(",\"len\":%u}", r.len);
  }

  o.print(F("],\n\"daily\":{"));
  uint32_t cutoff = localYmd(now - 29 * 86400);
  uint32_t prev = 0;
  bool firstDay = true;
  // ascending order (the ring has <= 31 entries, selection is enough)
  for (int n = 0; n < DAILY_N; n++) {
    int best = -1;
    for (int i = 0; i < DAILY_N; i++) {
      uint32_t y = d_.daily[i].ymd;
      if (y > prev && y >= cutoff && (best < 0 || y < d_.daily[best].ymd)) best = i;
    }
    if (best < 0) break;
    const DailyRec& dr = d_.daily[best];
    if (!firstDay) o.print(',');
    firstDay = false;
    o.printf("\"%04u-%02u-%02u\":%u", (unsigned)(dr.ymd / 10000), (unsigned)(dr.ymd / 100 % 100),
             (unsigned)(dr.ymd % 100), (unsigned)dr.count);
    prev = dr.ymd;
  }
  o.print(F("}}\n"));
}

bool Stats::writeJsonFile(const char* path, time_t now) const {
  File f = LittleFS.open(path, "w");
  if (!f) return false;
  writeJson(f, now);
  f.close();
  return true;
}
