// stats.json export, streamed straight to a file (no DOM: the ESP8266 has ~40 KB of heap).
#include <LittleFS.h>

#include "stats.h"
#include "timeutil.h"

namespace {

// Minimal streaming JSON writer: tracks where commas go, nothing else.
class JsonWriter {
 public:
  explicit JsonWriter(Print& out) : o_(out) {}

  JsonWriter& key(const __FlashStringHelper* k) {
    separate();
    o_.print('"');
    o_.print(k);
    o_.print(F("\":"));
    comma_ = false;
    return *this;
  }
  JsonWriter& beginObject() { return open('{'); }
  JsonWriter& endObject() { return close('}'); }
  JsonWriter& beginArray() { return open('['); }
  JsonWriter& endArray() { return close(']'); }
  JsonWriter& newline() {
    o_.print('\n');  // one array item per line keeps git diffs of stats.json readable
    return *this;
  }

  JsonWriter& null() { return raw(F("null")); }
  JsonWriter& num(uint32_t v) {
    separate();
    o_.print(v);
    comma_ = true;
    return *this;
  }
  JsonWriter& str(const char* s) {
    separate();
    o_.print('"');
    for (; *s; s++) {
      if (*s == '"' || *s == '\\') o_.print('\\');
      if ((uint8_t)*s < 0x20) o_.printf("\\u%04x", *s);
      else o_.print(*s);
    }
    o_.print('"');
    comma_ = true;
    return *this;
  }
  // ISO 8601 UTC, null for 0.
  JsonWriter& time(time_t t) {
    if (!t) return null();
    char b[24];
    timeutil::formatIso(b, sizeof(b), t);
    return str(b);
  }
  // Fixed-point x10 value (-1145 -> -114.5), null when not valid.
  JsonWriter& fixed10(int16_t v, bool valid) {
    if (!valid) return null();
    separate();
    if (v < 0) o_.print('-');
    unsigned a = abs(v);
    o_.printf("%u.%u", a / 10, a % 10);
    comma_ = true;
    return *this;
  }
  // kHz -> MHz with 3 decimals, null for 0.
  JsonWriter& freq(uint32_t khz) {
    if (!khz) return null();
    separate();
    o_.printf("%u.%03u", (unsigned)(khz / 1000), (unsigned)(khz % 1000));
    comma_ = true;
    return *this;
  }

 private:
  void separate() {
    if (comma_) o_.print(',');
  }
  JsonWriter& open(char c) {
    separate();
    o_.print(c);
    comma_ = false;
    return *this;
  }
  JsonWriter& close(char c) {
    o_.print(c);
    comma_ = true;
    return *this;
  }
  JsonWriter& raw(const __FlashStringHelper* s) {
    separate();
    o_.print(s);
    comma_ = true;
    return *this;
  }

  Print& o_;
  bool comma_ = false;
};

void writeDailyDate(Print& o, uint32_t ymd) {
  o.printf("\"%04u-%02u-%02u\":", (unsigned)(ymd / 10000), (unsigned)(ymd / 100 % 100), (unsigned)(ymd % 100));
}

}  // namespace

void Stats::writeJson(Print& o, time_t now) const {
  JsonWriter j(o);
  j.beginObject();

  j.key(F("station")).beginObject();
  j.key(F("name")).str(STATION_NAME);
  j.key(F("updated")).time(now);
  j.key(F("listening"));
  if (d_.carrySat[0]) {
    j.beginObject();
    j.key(F("sat")).str(d_.carrySat);
    j.key(F("mode")).str(d_.carryMode);
    j.key(F("freq")).freq((uint32_t)(d_.carryFreq * 1000 + 0.5f));
    j.key(F("since")).time(d_.carryStart);
    j.endObject();
  } else {
    j.null();
  }
  j.key(F("noise_floor")).fixed10(d_.noiseFloor10, d_.noiseFloor10 != 0);
  j.endObject();

  j.key(F("totals")).beginObject();
  j.key(F("packets")).num(d_.totalPackets);
  j.key(F("satellites")).num(satsWithPackets());
  j.key(F("listened")).num(d_.nSats);
  j.key(F("unknown_packets")).num(d_.unknownPackets);
  j.key(F("since")).time(d_.since);
  j.endObject();

  // satellites with at least one packet
  j.newline().key(F("satellites")).beginArray();
  for (int i = 0; i < d_.nSats; i++) {
    const SatRec& s = d_.sats[i];
    if (!s.count) continue;
    j.newline().beginObject();
    j.key(F("name")).str(s.name);
    j.key(F("count")).num(s.count);
    j.key(F("first")).time(s.first);
    j.key(F("last")).time(s.last);
    j.key(F("best_rssi")).fixed10(s.bestRssi10, s.hasSignal);
    j.key(F("best_snr")).fixed10(s.bestSnr10, s.hasSignal);
    j.key(F("min_snr")).fixed10(s.minSnr10, s.hasSignal);
    j.key(F("freq")).freq(s.freqKHz);
    j.key(F("mode")).str(s.mode);
    j.endObject();
  }
  j.endArray();

  // every satellite the station listened to
  j.newline().key(F("listened")).beginArray();
  for (int i = 0; i < d_.nSats; i++) {
    const SatRec& s = d_.sats[i];
    j.newline().beginObject();
    j.key(F("name")).str(s.name);
    j.key(F("sessions")).num(s.sessions);
    j.key(F("last")).time(s.lastListen);
    j.key(F("freq")).freq(s.freqKHz);
    j.key(F("mode")).str(s.mode);
    j.endObject();
  }
  j.endArray();

  // last packets, newest first
  j.newline().key(F("recent")).beginArray();
  for (int k = 0; k < d_.recentCount; k++) {
    const RecentRec& r = d_.recent[(d_.recentHead + cfg::RECENT_N - 1 - k) % cfg::RECENT_N];
    j.newline().beginObject();
    j.key(F("t")).time(r.t);
    j.key(F("sat")).str(r.sat < d_.nSats ? d_.sats[r.sat].name : "");
    j.key(F("rssi")).fixed10(r.rssi10, r.hasSignal);
    j.key(F("snr")).fixed10(r.snr10, r.hasSignal);
    j.key(F("len")).num(r.len);
    j.endObject();
  }
  j.endArray();

  // packets per local day for the last 30 days, ascending
  // (the ring has at most DAILY_N entries, so repeated selection is cheap enough)
  j.newline().key(F("daily")).beginObject();
  const uint32_t cutoff = timeutil::localYmd(now - 29 * 86400);
  uint32_t prev = 0;
  bool first = true;
  for (size_t n = 0; n < cfg::DAILY_N; n++) {
    const DailyRec* next = nullptr;
    for (const DailyRec& day : d_.daily)
      if (day.ymd > prev && day.ymd >= cutoff && (!next || day.ymd < next->ymd)) next = &day;
    if (!next) break;
    if (!first) o.print(',');
    first = false;
    writeDailyDate(o, next->ymd);
    o.print(next->count);
    prev = next->ymd;
  }
  j.endObject();

  j.endObject();
  o.print('\n');
}

bool Stats::writeJsonFile(const char* path, time_t now) const {
  File f = LittleFS.open(path, "w");
  if (!f) return false;
  writeJson(f, now);
  f.close();
  return true;
}
