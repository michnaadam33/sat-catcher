#include "station_client.h"

#include <ESP8266HTTPClient.h>
#include <ESP8266WiFi.h>
#include <lwip/etharp.h>
#include <lwip/netif.h>

#include "diagnostics.h"
#include "secrets.h"
#include "streamutil.h"

namespace station {
namespace {

LogParser parser;

constexpr uint32_t ARP_WAIT_MS = 5000;
constexpr uint32_t ARP_RETRY_MS = 250;
constexpr int CONNECT_ATTEMPTS = 2;

// Makes sure the station's MAC address is in the ARP cache before connecting. After a reboot the
// cache is empty and lwIP drops the TCP SYN that triggers the ARP request instead of queueing it,
// so the first connection depends on a SYN retransmission. Returns false if still unresolved.
bool resolveStation() {
  ip4_addr_t ip;
  if (!ip4addr_aton(TINYGS_HOST, &ip) || !netif_default) return false;
  struct eth_addr* mac;
  const ip4_addr_t* cached;
  uint32_t t0 = millis();
  while (etharp_find_addr(netif_default, &ip, &mac, &cached) < 0) {
    if (millis() - t0 >= ARP_WAIT_MS) return false;
    etharp_request(netif_default, &ip);
    delay(ARP_RETRY_MS);  // also yields to the Wi-Fi stack, which delivers the reply
  }
  return true;
}

// GET http://<station><path> with the panel's basic auth. On success the body is ready to stream.
//
// The station (an ESP32 with Wi-Fi power save) occasionally does not answer a connection attempt,
// mostly right after this board reboots; one fresh attempt nearly always succeeds, so a failed
// connect is retried once before it is reported.
bool get(HTTPClient& http, WiFiClient& wc, const char* path, int* codeOut = nullptr) {
  const String url = String(F("http://" TINYGS_HOST)) + path;
  int code = 0;
  for (int attempt = 1; attempt <= CONNECT_ATTEMPTS; attempt++) {
    bool arpOk = resolveStation();
    http.useHTTP10(true);  // no chunked transfer encoding -> the body is a plain stream
    http.setTimeout(cfg::HTTP_TIMEOUT_MS);
    if (!http.begin(wc, url)) {
      reportError("%s: begin failed", path);
      return false;
    }
    http.setAuthorization(TINYGS_USER, TINYGS_PASS);
    uint32_t t0 = millis();
    code = http.GET();
    if (codeOut) *codeOut = code;
    if (code == HTTP_CODE_OK) return true;
    http.end();
    if (code == HTTPC_ERROR_CONNECTION_FAILED && attempt < CONNECT_ATTEMPTS) {
      diag.connectRetries++;
      Serial.printf("[station] %s: connect failed after %u ms (ARP %s), retrying\n", path,
                    (unsigned)(millis() - t0), arpOk ? "ok" : "unresolved");
      continue;
    }
    reportError("%s: HTTP %d %s (after %u ms, ARP %s)", path, code,
                code < 0 ? http.errorToString(code).c_str() : "", (unsigned)(millis() - t0),
                arpOk ? "ok" : "unresolved");
    return false;
  }
  return false;
}

}  // namespace

bool pollConsole(Stats& stats) {
  WiFiClient wc;
  HTTPClient http;
  if (!get(http, wc, "/cs", &diag.lastPollCode)) {
    diag.pollFail++;
    return false;
  }

  const StatsData& d = stats.d();
  stats.beginPoll(time(nullptr));
  parser.begin(&stats, d.carrySat, d.carryMode, d.carryFreq);

  WiFiClient* body = http.getStreamPtr();
  const int size = http.getSize();  // -1 = unknown
  uint32_t total = 0;
  uint32_t lastData = millis();
  char buf[128];
  while (http.connected() || body->available()) {
    size_t avail = body->available();
    if (!avail) {
      if (millis() - lastData > cfg::HTTP_TIMEOUT_MS) break;
      delay(2);
      continue;
    }
    size_t n = body->readBytes(buf, std::min(avail, sizeof(buf)));
    parser.feed(buf, n);
    total += n;
    lastData = millis();
    if (size > 0 && (int)total >= size) break;
    yield();
  }
  parser.end();
  http.end();

  diag.lastPoll = time(nullptr);
  diag.lastPollBytes = total;
  diag.pollOk++;
  if (stats.pollNewPackets() || stats.pollNewSessions())
    Serial.printf("[poll] %u B, +%u packets, +%u sessions\n", (unsigned)total, (unsigned)stats.pollNewPackets(),
                  (unsigned)stats.pollNewSessions());
  return true;
}

// The dashboard is a large HTML page; only the first number after "Noise floor" is needed.
bool pollNoiseFloor(Stats& stats) {
  WiFiClient wc;
  HTTPClient http;
  if (!get(http, wc, "/dashboard")) return false;

  WiFiClient& body = *http.getStreamPtr();
  char num[16];
  size_t n = 0;
  if (streamutil::skipPast(body, "Noise floor", cfg::HTTP_TIMEOUT_MS)) {
    // skip markup up to the number, then read it
    for (int skipped = 0, ch; skipped < 200 && (ch = streamutil::readByte(body, cfg::HTTP_TIMEOUT_MS)) >= 0;) {
      bool numChar = isdigit(ch) || ch == '.' || (ch == '-' && n == 0);
      if (numChar && n < sizeof(num) - 1) num[n++] = (char)ch;
      else if (n > 0) break;
      else skipped++;
    }
  }
  http.end();
  num[n] = 0;

  float dBm = n ? atof(num) : 0;
  if (dBm > -200 && dBm < -50) {  // sanity range for an SX1278 noise floor
    stats.setNoiseFloor(dBm);
    diag.lastDashboard = time(nullptr);
    return true;
  }
  reportError("dashboard: noise floor not found");
  return false;
}

}  // namespace station
