// Runtime counters and the last error, shown on the status page.
#pragma once
#include <time.h>

#include <cstdint>

struct Diagnostics {
  time_t lastPoll = 0;  // last successful /cs poll (epoch UTC)
  int lastPollCode = 0;
  uint32_t lastPollBytes = 0;
  uint32_t pollOk = 0, pollFail = 0;
  uint32_t connectRetries = 0;  // station connections that succeeded only on a second attempt
  time_t lastDashboard = 0;  // last noise floor reading
  time_t lastPush = 0;       // last successful push
  int lastPushCode = 0;
  uint32_t pushOk = 0, pushFail = 0;
  time_t lastSave = 0;
  char lastError[128] = "";
  time_t lastErrorAt = 0;
};

extern Diagnostics diag;

// printf-style; also logged to Serial.
void reportError(const char* fmt, ...) __attribute__((format(printf, 1, 2)));
