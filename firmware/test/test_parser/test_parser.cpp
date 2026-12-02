#include <string.h>
#include <unity.h>

#include <string>
#include <vector>

#include "../../src/logparser.h"

struct Rec : LogHandler {
  std::vector<std::string> listens;
  std::vector<PacketEvent> packets;
  std::vector<std::string> packetSats;
  void onListen(const ListenEvent& e) override {
    listens.push_back(std::string(e.sat) + "|" + e.mode + "|" + std::to_string((int)(e.freqMHz * 1000 + 0.5)));
  }
  void onPacket(const PacketEvent& e) override {
    packets.push_back(e);
    packetSats.push_back(e.sat);
  }
};

static const char* LOG =
    "ter in half\n"
    "21:02:48 [SX1278] Starting to listen to FossaSat-2E19 @ LoRa mode @ 401.7000 MHz\n"
    "21:03:05 [SX1278] RSSI: -130.500000 dBm [SX1278] SNR: -11.500000 dB [SX1278] Frequency error: 17934.320312 Hz\n"
    "21:03:05 Packet (99 bytes):\n"
    "21:03:05 -----------------------------------------------------------------\n"
    "21:03:05 46 4F 30 31 39 03 76 D6 0D 6B 03 07 84 00 1A 82 FO019.v..k......\n"
    "21:10:00 [SX1278] Starting to listen to Norby-2 FSK @ FSK mode @ 436.7030 MHz\r\n"
    "21:11:00 Packet (12 bytes):\n"
    "21:12:00 [SX1278] Starting to listen to Tianq";

void test_basic() {
  Rec r;
  LogParser p;
  p.begin(&r, "", "", 0);
  p.feed(LOG, strlen(LOG));
  p.end();
  TEST_ASSERT_EQUAL(2, (int)r.listens.size());
  TEST_ASSERT_EQUAL_STRING("FossaSat-2E19|LoRa|401700", r.listens[0].c_str());
  TEST_ASSERT_EQUAL_STRING("Norby-2 FSK|FSK|436703", r.listens[1].c_str());
  TEST_ASSERT_EQUAL(2, (int)r.packets.size());
  TEST_ASSERT_EQUAL_STRING("FossaSat-2E19", r.packetSats[0].c_str());
  TEST_ASSERT_TRUE(r.packets[0].hasSignal);
  TEST_ASSERT_FLOAT_WITHIN(0.01, -130.5, r.packets[0].rssi);
  TEST_ASSERT_FLOAT_WITHIN(0.01, -11.5, r.packets[0].snr);
  TEST_ASSERT_EQUAL(99, r.packets[0].len);
  TEST_ASSERT_EQUAL(21 * 3600 + 3 * 60 + 5, (int)r.packets[0].secOfDay);
  TEST_ASSERT_FALSE(r.packets[0].carried);
  TEST_ASSERT_EQUAL_STRING("Norby-2 FSK", r.packetSats[1].c_str());
  TEST_ASSERT_FALSE(r.packets[1].hasSignal);
  // unterminated last line must be ignored -> current sat stays Norby
  TEST_ASSERT_EQUAL_STRING("Norby-2 FSK", p.currentSat());
}

void test_carry() {
  Rec r;
  LogParser p;
  p.begin(&r, "Tianqi-16", "LoRa", 400.45f);
  const char* log =
      "21:03:05 [SX1278] RSSI: -120.0 dBm [SX1278] SNR: 2.25 dB\n"
      "21:03:05 Packet (40 bytes):\n";
  p.feed(log, strlen(log));
  p.end();
  TEST_ASSERT_EQUAL(1, (int)r.packets.size());
  TEST_ASSERT_EQUAL_STRING("Tianqi-16", r.packetSats[0].c_str());
  TEST_ASSERT_TRUE(r.packets[0].carried);
  TEST_ASSERT_FLOAT_WITHIN(0.01, 2.25, r.packets[0].snr);
}

void test_cut_first_line() {
  Rec r;
  LogParser p;
  p.begin(&r, "", "", 0);
  // tail of a hex dump line that happens to contain "Packet (" must not count
  const char* log = "x Packet (5 bytes):\n21:00:00 hello\n";
  p.feed(log, strlen(log));
  p.end();
  TEST_ASSERT_EQUAL(0, (int)r.packets.size());
}

// Prawdziwy fragment logu (2026-12-02): tabulatory, SNR w osobnej linii, CRC error.
void test_real_format() {
  Rec r;
  LogParser p;
  p.begin(&r, "", "", 0);
  const char* log =
      "20:35:55 [SX1278] Starting to listen to Tianqi @ LoRa mode @ 400.2622 MHz\n"
      "20:36:09 [SX1278] RSSI:\t\t-114.000000 dBm\n"
      "[SX1278] SNR:\t\t4.000000 dB\n"
      "20:36:09 Packet (100 bytes):\n"
      "20:39:55 [SX1278] Starting to listen to Norby-2 @ LoRa mode @ 436.4973 MHz\n"
      "20:40:32 [SX1278] RSSI:\t\t-134.750000 dBm\n"
      "[SX1278] SNR:\t\t-18.750000 dB\n"
      "20:40:32 [SX1278] CRC error! Data cannot be retrieved\n"
      "20:40:33 Packet (7 bytes):\n";
  p.feed(log, strlen(log));
  p.end();
  TEST_ASSERT_EQUAL(2, (int)r.packets.size());
  TEST_ASSERT_EQUAL_STRING("Tianqi", r.packetSats[0].c_str());
  TEST_ASSERT_TRUE(r.packets[0].hasSignal);
  TEST_ASSERT_FLOAT_WITHIN(0.01, -114.0, r.packets[0].rssi);
  TEST_ASSERT_FLOAT_WITHIN(0.01, 4.0, r.packets[0].snr);
  TEST_ASSERT_EQUAL(100, r.packets[0].len);
  // sygnał z CRC error nie może przejść na kolejny pakiet
  TEST_ASSERT_FALSE(r.packets[1].hasSignal);
}

int main() {
  UNITY_BEGIN();
  RUN_TEST(test_basic);
  RUN_TEST(test_carry);
  RUN_TEST(test_cut_first_line);
  RUN_TEST(test_real_format);
  return UNITY_END();
}
