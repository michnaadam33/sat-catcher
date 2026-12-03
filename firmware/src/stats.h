// Station statistics: fed by LogParser events, persisted in LittleFS, exported as stats.json.
#pragma once
#include <Arduino.h>

#include "config.h"
#include "logparser.h"

// Signal values are stored as fixed-point x10 (e.g. -114.5 dBm -> -1145) to keep records small.

struct SatRec {
  char name[SAT_NAME_LEN];
  char mode[MODE_LEN];
  uint32_t freqKHz;      // last heard frequency
  uint32_t sessions;     // listening sessions
  uint32_t lastListen;   // epoch UTC
  uint32_t count;        // packets
  uint32_t first, last;  // epoch UTC of the first/last packet
  int16_t bestRssi10;    // valid only when hasSignal
  int16_t bestSnr10;
  int16_t minSnr10;
  uint8_t hasSignal;
  uint8_t _pad;
};

struct RecentRec {
  uint32_t t;
  uint8_t sat;  // index into sats[]
  uint8_t hasSignal;
  uint16_t len;
  int16_t rssi10, snr10;
};

struct DailyRec {
  uint32_t ymd;  // local date, 20261202
  uint32_t count;
};

constexpr uint8_t DEDUP_N = 16;

// Persisted as a raw binary blob; bump Stats' VERSION whenever the layout changes.
struct StatsData {
  uint32_t magic;
  uint16_t version;
  uint16_t nSats;
  uint32_t since;           // epoch UTC of the first run
  uint32_t totalPackets;
  uint32_t unknownPackets;  // packets with no known satellite (not counted per satellite)
  int16_t noiseFloor10;     // 0 = unknown
  uint8_t recentHead, recentCount;
  // Dedup: log events are chronological, so anything older than hwm was already seen;
  // the key ring tells apart events within the same second.
  uint32_t hwm;
  uint32_t dedup[DEDUP_N];
  uint8_t dedupHead;
  uint8_t _pad[3];
  // Session active at the end of the previous poll.
  char carrySat[SAT_NAME_LEN];
  char carryMode[MODE_LEN];
  float carryFreq;
  uint32_t carryStart;  // epoch UTC
  SatRec sats[cfg::MAX_SATS];
  RecentRec recent[cfg::RECENT_N];
  DailyRec daily[cfg::DAILY_N];
};

class Stats : public LogHandler {
 public:
  bool begin();  // mounts LittleFS and loads saved data (or starts fresh)
  bool save();   // atomic: write a temp file, then rename

  // Wraps one /cs poll; nowUtc resolves the log's local times of day to dates.
  void beginPoll(time_t nowUtc);

  void onListen(const ListenEvent& e) override;
  void onPacket(const PacketEvent& e) override;

  void setNoiseFloor(float dBm);

  // stats.json (format documented in README.md).
  void writeJson(Print& out, time_t nowUtc) const;
  bool writeJsonFile(const char* path, time_t nowUtc) const;

  bool dirty() const { return dirty_; }
  const StatsData& d() const { return d_; }
  uint16_t satsWithPackets() const;
  uint32_t pollNewPackets() const { return pollPackets_; }
  uint32_t pollNewSessions() const { return pollSessions_; }

 private:
  void reset();
  time_t resolveTime(uint32_t secOfDay) const;
  int findOrAddSat(const char* name);
  bool isNew(uint32_t t, uint32_t key);
  void addRecent(uint32_t t, uint8_t sat, const PacketEvent& e);
  void addDaily(time_t t);

  StatsData d_;
  bool dirty_ = false;
  time_t now_ = 0;
  uint32_t pollPackets_ = 0, pollSessions_ = 0;
};
