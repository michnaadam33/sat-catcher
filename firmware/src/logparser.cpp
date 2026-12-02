#include "logparser.h"

#include <stdlib.h>
#include <string.h>

static void copyStr(char* dst, size_t cap, const char* src, size_t n) {
  if (n >= cap) n = cap - 1;
  memcpy(dst, src, n);
  dst[n] = 0;
}

void LogParser::begin(LogHandler* h, const char* carrySat, const char* carryMode,
                      float carryFreq) {
  h_ = h;
  len_ = 0;
  overflow_ = false;
  firstLine_ = true;
  copyStr(sat_, sizeof(sat_), carrySat ? carrySat : "", carrySat ? strlen(carrySat) : 0);
  copyStr(mode_, sizeof(mode_), carryMode ? carryMode : "", carryMode ? strlen(carryMode) : 0);
  freq_ = carryFreq;
  carried_ = sat_[0] != 0;
  sigValid_ = false;
  lines_ = 0;
}

void LogParser::feed(const char* data, size_t n) {
  for (size_t i = 0; i < n; i++) feed(data[i]);
}

void LogParser::feed(char c) {
  if (c == '\r') return;
  if (c == '\n') {
    line_[len_] = 0;
    if (!overflow_ && !firstLine_) processLine();
    // The first line is only trusted if it starts with a valid timestamp
    // (otherwise it's the tail of a line cut by the ring buffer).
    else if (!overflow_ && firstLine_) {
      uint32_t t;
      if (parseTime(line_, &t)) processLine();
    }
    firstLine_ = false;
    len_ = 0;
    overflow_ = false;
    return;
  }
  if (len_ < sizeof(line_) - 1) {
    line_[len_++] = c;
  } else {
    overflow_ = true;  // long lines are never interesting (hex dumps etc.)
  }
}

void LogParser::end() {
  // A last line without newline may still be being written (e.g. a cut satellite
  // name) -- drop it, it will be read whole on the next poll.
  len_ = 0;
}

bool LogParser::parseTime(const char* s, uint32_t* out) {
  // "HH:MM:SS "
  static const uint8_t digits[] = {0, 1, 3, 4, 6, 7};
  for (uint8_t i : digits)
    if (s[i] < '0' || s[i] > '9') return false;
  if (s[2] != ':' || s[5] != ':' || (s[8] != ' ' && s[8] != 0)) return false;
  uint32_t hh = (s[0] - '0') * 10 + (s[1] - '0');
  uint32_t mm = (s[3] - '0') * 10 + (s[4] - '0');
  uint32_t ss = (s[6] - '0') * 10 + (s[7] - '0');
  if (hh > 23 || mm > 59 || ss > 60) return false;
  *out = hh * 3600 + mm * 60 + ss;
  return true;
}

void LogParser::processLine() {
  uint32_t t;
  if (len_ < 9 || !parseTime(line_, &t)) {
    // Line without a timestamp: continuation of the previous one, e.g. "[SX1278] SNR:\t\t4.000000 dB"
    const char* q = strstr(line_, "SNR:");
    if (q && sigValid_) snr_ = strtof(q + 4, nullptr);
    return;
  }
  lines_++;
  const char* body = line_ + 9;

  // "Starting to listen to FossaSat-2E19 @ LoRa mode @ 401.7000 MHz"
  const char* p = strstr(body, "Starting to listen to ");
  if (p) {
    p += 22;
    const char* at = strstr(p, " @ ");
    size_t nameLen = at ? (size_t)(at - p) : strlen(p);
    while (nameLen > 0 && p[nameLen - 1] == ' ') nameLen--;
    if (nameLen == 0) return;
    copyStr(sat_, sizeof(sat_), p, nameLen);
    mode_[0] = 0;
    freq_ = 0;
    if (at) {
      const char* m = at + 3;
      const char* me = strstr(m, " mode");
      if (!me) me = strchr(m, ' ');
      if (me) copyStr(mode_, sizeof(mode_), m, me - m);
      const char* f = strstr(m, " @ ");
      if (f) freq_ = strtof(f + 3, nullptr);
    }
    carried_ = false;
    sigValid_ = false;
    ListenEvent e{t, sat_, mode_, freq_};
    if (h_) h_->onListen(e);
    return;
  }

  // "[SX1278] RSSI:\t\t-114.000000 dBm" (SNR on the same line or on the next one without a timestamp)
  p = strstr(body, "RSSI:");
  if (p) {
    rssi_ = strtof(p + 5, nullptr);  // strtof skips spaces and tabs
    const char* s = strstr(p, "SNR:");
    snr_ = s ? strtof(s + 4, nullptr) : 0;
    sigTime_ = t;
    sigValid_ = true;
    return;
  }

  // Failed decode: the signal belongs to no packet
  if (strstr(body, "CRC error")) {
    sigValid_ = false;
    return;
  }

  // "Packet (99 bytes):"
  p = strstr(body, "Packet (");
  if (p) {
    char* endp = nullptr;
    long n = strtol(p + 8, &endp, 10);
    if (endp == p + 8 || n <= 0 || n > 65535) return;
    if (!endp || strncmp(endp, " byte", 5) != 0) return;
    PacketEvent e;
    e.secOfDay = t;
    e.sat = sat_;
    e.mode = mode_;
    e.freqMHz = freq_;
    // Signal line is printed in the same second (allow a little slack, incl. midnight wrap).
    uint32_t dt = (t + 86400 - sigTime_) % 86400;
    e.hasSignal = sigValid_ && dt <= 3;
    e.rssi = e.hasSignal ? rssi_ : 0;
    e.snr = e.hasSignal ? snr_ : 0;
    e.len = (uint16_t)n;
    e.carried = carried_;
    sigValid_ = false;
    if (h_) h_->onPacket(e);
  }
}
