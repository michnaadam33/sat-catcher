#pragma once
#include <Arduino.h>

#include "config.h"
#include "logparser.h"

struct SatRec {
  char name[SAT_NAME_LEN];
  char mode[MODE_LEN];
  uint32_t freqKHz;      // last heard frequency
  uint32_t sessions;     // number of listening sessions
  uint32_t lastListen;   // epoch UTC
  uint32_t count;        // pakiety
  uint32_t first, last;  // epoch UTC of the first/last packet
  int16_t bestRssi10;    // x10, only when hasSignal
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
  uint32_t ymd;  // 20261202 (local date)
  uint32_t count;
};

static const uint8_t DEDUP_N = 16;

struct StatsData {
  uint32_t magic;
  uint16_t version;
  uint16_t nSats;
  uint32_t since;          // epoch UTC of the first run
  uint32_t totalPackets;
  uint32_t unknownPackets; // packets with no known satellite (not counted)
  int16_t noiseFloor10;    // x10, 0 = unknown
  uint8_t recentHead, recentCount;
  // dedup: log events are chronological -> anything older than hwm was
  // already seen; the key ring resolves events within the same second
  uint32_t hwm;
  uint32_t dedup[DEDUP_N];
  uint8_t dedupHead;
  uint8_t _pad[3];
  // session active at the end of the previous poll
  char carrySat[SAT_NAME_LEN];
  char carryMode[MODE_LEN];
  float carryFreq;
  uint32_t carryStart;  // epoch UTC when it started
  SatRec sats[MAX_SATS];
  RecentRec recent[RECENT_N];
  DailyRec daily[DAILY_N];
};

class Stats : public LogHandler {
 public:
  bool begin();          // mounts LittleFS and loads the data
  bool save();           // save (tmp + rename)
  void resetAll();

  // One /cs poll. nowUtc = current time (NTP).
  void beginPoll(time_t nowUtc);
  void endPoll();

  void onListen(const ListenEvent& e) override;
  void onPacket(const PacketEvent& e) override;

  void setNoiseFloor(float nf);

  // Writes stats.json to a stream.
  void writeJson(Print& out, time_t nowUtc) const;
  bool writeJsonFile(const char* path, time_t nowUtc) const;

  bool dirty() const { return dirty_; }
  void markDirty() { dirty_ = true; }
  const StatsData& d() const { return d_; }
  uint16_t satsWithPackets() const;
  uint32_t pollNewPackets() const { return pollPackets_; }
  uint32_t pollNewSessions() const { return pollSessions_; }

 private:
  time_t resolveTime(uint32_t secOfDay) const;
  int findOrAddSat(const char* name);
  bool isNew(uint32_t t, uint32_t key);
  void addDaily(time_t t);

  StatsData d_;
  bool dirty_ = false;
  time_t now_ = 0;
  uint32_t pollPackets_ = 0, pollSessions_ = 0;
};

void formatIso(char* buf, size_t n, time_t t);  // "2026-12-02T20:03:05Z"
