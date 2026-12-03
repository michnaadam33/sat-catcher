#include "streamutil.h"

namespace streamutil {

int readByte(Client& c, uint32_t timeoutMs) {
  uint32_t t0 = millis();
  while (millis() - t0 < timeoutMs) {
    int ch = c.read();
    if (ch >= 0) return ch;
    if (!c.connected() && !c.available()) return -1;
    delay(2);
  }
  return -1;
}

bool skipPast(Client& c, const char* pattern, uint32_t timeoutMs) {
  const size_t len = strlen(pattern);
  size_t matched = 0;
  int ch;
  // Simple matcher: fine for patterns without a repeated prefix ("Noise floor", "\"sha\":\"").
  while ((ch = readByte(c, timeoutMs)) >= 0) {
    if (ch == pattern[matched]) {
      if (++matched == len) return true;
    } else {
      matched = (ch == pattern[0]) ? 1 : 0;
    }
  }
  return false;
}

size_t readUntil(Client& c, char terminator, char* out, size_t cap, uint32_t timeoutMs) {
  size_t n = 0;
  int ch;
  while (n < cap - 1 && (ch = readByte(c, timeoutMs)) >= 0 && ch != terminator) out[n++] = (char)ch;
  out[n] = 0;
  return n;
}

}  // namespace streamutil
