// Timing decisions for the main loop. Header-only and platform independent (unit-tested natively).
// All times are millis() values; unsigned subtraction keeps them correct across the 49-day wrap.
#pragma once
#include <stdint.h>

#include "config.h"

// A periodic task that can also be triggered on demand.
class Interval {
 public:
  explicit Interval(uint32_t periodMs) : period_(periodMs) {}

  // True when the task should run now; the next run is then a full period away.
  bool due(uint32_t nowMs) {
    if (!triggered_ && nowMs - last_ < period_) return false;
    triggered_ = false;
    last_ = nowMs;
    return true;
  }
  void trigger() { triggered_ = true; }

 private:
  uint32_t period_;
  uint32_t last_ = 0;
  bool triggered_ = true;  // run right after boot
};

// When to push stats.json to GitHub:
// - right after the first successful poll (the site shows fresh data after a reboot),
// - then every PUSH_INTERVAL_MS, even without new packets ("updated" = online status on the site),
// - PUSH_RETRY_MS after a failure,
// - early when PUSH_EARLY_PACKETS arrived since the last push, so that the RECENT_N packet list
//   never rolls over between pushes (a busy constellation brings ~25 packets an hour),
// - on request (status page button).
class PushPolicy {
 public:
  bool due(uint32_t nowMs, uint32_t totalPackets, bool havePolled) const {
    if (requested_) return true;
    if (!started_) return havePolled;
    uint32_t since = nowMs - lastTry_;
    if (since >= delay_) return true;
    return totalPackets - packetsAtPush_ >= cfg::PUSH_EARLY_PACKETS && since >= cfg::PUSH_EARLY_MIN_MS;
  }

  void onPushed(uint32_t nowMs, bool ok, uint32_t totalPackets) {
    requested_ = false;
    started_ = true;
    lastTry_ = nowMs;
    delay_ = ok ? cfg::PUSH_INTERVAL_MS : cfg::PUSH_RETRY_MS;
    if (ok) packetsAtPush_ = totalPackets;
  }

  void request() { requested_ = true; }

 private:
  bool requested_ = false;
  bool started_ = false;
  uint32_t lastTry_ = 0;
  uint32_t delay_ = 0;
  uint32_t packetsAtPush_ = 0;
};
