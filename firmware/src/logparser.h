// Streaming parser for the TinyGS station console log (http://<station>/cs).
// Platform independent (no Arduino headers) so it can be unit-tested natively.
#pragma once
#include <stddef.h>
#include <stdint.h>

static const size_t SAT_NAME_LEN = 32;  // incl. terminator
static const size_t MODE_LEN = 8;

struct ListenEvent {
  uint32_t secOfDay;  // station-local time of day
  const char* sat;
  const char* mode;
  float freqMHz;
};

struct PacketEvent {
  uint32_t secOfDay;
  const char* sat;      // "" when unknown
  const char* mode;
  float freqMHz;
  bool hasSignal;       // RSSI/SNR line found right before the packet
  float rssi;
  float snr;
  uint16_t len;
  bool carried;         // sat taken from a session started in a previous poll
};

class LogHandler {
 public:
  virtual ~LogHandler() {}
  virtual void onListen(const ListenEvent& e) = 0;
  virtual void onPacket(const PacketEvent& e) = 0;
};

class LogParser {
 public:
  // carrySat/mode/freq: the session that was active at the end of the previous
  // poll; used for packets whose "Starting to listen" line already scrolled out.
  void begin(LogHandler* h, const char* carrySat, const char* carryMode, float carryFreq);
  void feed(const char* data, size_t n);
  void feed(char c);
  void end();

  // Session active at the end of the log (to carry into the next poll).
  const char* currentSat() const { return sat_; }
  const char* currentMode() const { return mode_; }
  float currentFreq() const { return freq_; }
  uint32_t linesParsed() const { return lines_; }

 private:
  void processLine();
  static bool parseTime(const char* s, uint32_t* out);

  LogHandler* h_ = nullptr;
  char line_[200];
  size_t len_ = 0;
  bool overflow_ = false;
  bool firstLine_ = true;  // first line of a ring buffer may be cut in half

  char sat_[SAT_NAME_LEN] = {0};
  char mode_[MODE_LEN] = {0};
  float freq_ = 0;
  bool carried_ = false;

  bool sigValid_ = false;
  uint32_t sigTime_ = 0;
  float rssi_ = 0, snr_ = 0;
  uint32_t lines_ = 0;
};
