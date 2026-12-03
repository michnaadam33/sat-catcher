#include "station_client.h"

#include <ESP8266HTTPClient.h>
#include <ESP8266WiFi.h>

#include "diagnostics.h"
#include "secrets.h"
#include "streamutil.h"

namespace station {
namespace {

LogParser parser;

// GET http://<station><path> with the panel's basic auth. On success the body is ready to stream.
bool get(HTTPClient& http, WiFiClient& wc, const char* path, int* codeOut = nullptr) {
  http.useHTTP10(true);  // no chunked transfer encoding -> the body is a plain stream
  http.setTimeout(cfg::HTTP_TIMEOUT_MS);
  String url = String(F("http://" TINYGS_HOST)) + path;
  if (!http.begin(wc, url)) {
    reportError("%s: begin failed", path);
    return false;
  }
  http.setAuthorization(TINYGS_USER, TINYGS_PASS);
  int code = http.GET();
  if (codeOut) *codeOut = code;
  if (code != HTTP_CODE_OK) {
    reportError("%s: HTTP %d %s", path, code, code < 0 ? http.errorToString(code).c_str() : "");
    http.end();
    return false;
  }
  return true;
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
