// sat-catcher: TinyGS station monitor on a Wemos D1 mini.
// Every 30 s reads the log at http://<station>/cs and updates the statistics (LittleFS),
// every 2 h pushes data/stats.json to GitHub. Status page on port 80, OTA.

#include <ArduinoOTA.h>
#include <ESP8266HTTPClient.h>
#include <ESP8266WebServer.h>
#include <ESP8266WiFi.h>
#include <ESP8266mDNS.h>
#include <LittleFS.h>
#include <time.h>

#include "config.h"
#include "github.h"
#include "logparser.h"
#include "secrets.h"
#include "stats.h"

static Stats stats;
static LogParser parser;
static ESP8266WebServer server(80);

static const char* JSON_PATH = "/stats.json";

struct Status {
  time_t lastPoll = 0;       // last successful /cs poll
  int lastPollCode = 0;
  uint32_t lastPollBytes = 0;
  uint32_t pollOk = 0, pollFail = 0;
  time_t lastDashboard = 0;
  int lastDashboardCode = 0;
  time_t lastPush = 0;       // last successful push
  time_t lastPushTry = 0;
  int lastPushCode = 0;
  uint32_t pushOk = 0, pushFail = 0;
  time_t lastSave = 0;
  char lastError[128] = "";
  time_t lastErrorAt = 0;
} st;

static unsigned long tPoll = 0, tDash = 0, tPush = 0, tSave = 0;
static bool pollNow = true, dashNow = true, pushNow = false, firstPushDone = false;
static uint32_t pushDelayMs = 0;
static uint32_t packetsAtPush = 0;  // totalPackets at the last successful push

static bool timeValid() { return time(nullptr) > 1700000000; }

static void setError(const char* fmt, ...) {
  va_list ap;
  va_start(ap, fmt);
  vsnprintf(st.lastError, sizeof(st.lastError), fmt, ap);
  va_end(ap);
  st.lastErrorAt = time(nullptr);
  Serial.printf("[err] %s\n", st.lastError);
}

// ---------------------------------------------------------------- TinyGS

static void pollConsole() {
  WiFiClient wc;
  HTTPClient http;
  http.useHTTP10(true);  // no chunked encoding -> plain stream
  http.setTimeout(HTTP_TIMEOUT_MS);
  if (!http.begin(wc, "http://" TINYGS_HOST "/cs")) {
    setError("cs: begin failed");
    st.pollFail++;
    return;
  }
  http.setAuthorization(TINYGS_USER, TINYGS_PASS);
  int code = http.GET();
  st.lastPollCode = code;
  if (code != 200) {
    setError("cs: HTTP %d %s", code, code < 0 ? http.errorToString(code).c_str() : "");
    st.pollFail++;
    http.end();
    return;
  }

  const StatsData& d = stats.d();
  stats.beginPoll(time(nullptr));
  parser.begin(&stats, d.carrySat, d.carryMode, d.carryFreq);

  WiFiClient* s = http.getStreamPtr();
  int remaining = http.getSize();  // -1 = nieznany
  uint32_t total = 0;
  char buf[128];
  unsigned long t0 = millis();
  while (http.connected() || s->available()) {
    size_t avail = s->available();
    if (!avail) {
      if (millis() - t0 > HTTP_TIMEOUT_MS) break;
      delay(2);
      continue;
    }
    size_t n = s->readBytes(buf, std::min(avail, sizeof(buf)));
    parser.feed(buf, n);
    total += n;
    t0 = millis();
    if (remaining > 0 && (int)total >= remaining) break;
    yield();
  }
  parser.end();
  stats.endPoll();
  http.end();

  st.lastPoll = time(nullptr);
  st.lastPollBytes = total;
  st.pollOk++;
  if (stats.pollNewPackets() || stats.pollNewSessions())
    Serial.printf("[poll] %u B, +%u packets, +%u sessions\n", (unsigned)total,
                  (unsigned)stats.pollNewPackets(), (unsigned)stats.pollNewSessions());
}

// Finds "Noise floor" in /dashboard and reads the first number after it.
static void pollDashboard() {
  WiFiClient wc;
  HTTPClient http;
  http.useHTTP10(true);
  http.setTimeout(HTTP_TIMEOUT_MS);
  if (!http.begin(wc, "http://" TINYGS_HOST "/dashboard")) return;
  http.setAuthorization(TINYGS_USER, TINYGS_PASS);
  int code = http.GET();
  st.lastDashboardCode = code;
  if (code != 200) {
    setError("dashboard: HTTP %d", code);
    http.end();
    return;
  }
  WiFiClient* s = http.getStreamPtr();
  static const char pat[] = "Noise floor";
  size_t m = 0;
  bool found = false;
  int after = 0;  // characters after the pattern
  char num[16];
  size_t nn = 0;
  unsigned long t0 = millis();
  while ((http.connected() || s->available()) && millis() - t0 < HTTP_TIMEOUT_MS) {
    int c = s->read();
    if (c < 0) {
      delay(2);
      continue;
    }
    if (!found) {
      m = (c == pat[m]) ? m + 1 : (c == pat[0] ? 1 : 0);
      if (m == sizeof(pat) - 1) found = true;
      continue;
    }
    bool numChar = (c >= '0' && c <= '9') || c == '.' || (c == '-' && nn == 0);
    if (numChar && nn < sizeof(num) - 1) {
      num[nn++] = (char)c;
    } else if (nn > 0) {
      break;
    } else if (++after > 200) {
      break;
    }
  }
  http.end();
  num[nn] = 0;
  if (nn > 0) {
    float nf = atof(num);
    if (nf < -50 && nf > -200) {
      stats.setNoiseFloor(nf);
      st.lastDashboard = time(nullptr);
      return;
    }
  }
  setError("dashboard: noise floor not found");
}

// ---------------------------------------------------------------- GitHub

static bool pushStats() {
  time_t now = time(nullptr);
  st.lastPushTry = now;
  if (!stats.writeJsonFile(JSON_PATH, now)) {
    setError("push: cannot write %s", JSON_PATH);
    st.pushFail++;
    return false;
  }
  char msg[64], iso[24];
  formatIso(iso, sizeof(iso), now);
  snprintf(msg, sizeof(msg), "stats: %s", iso);
  uint32_t heap = ESP.getFreeHeap();
  unsigned long t0 = millis();
  int code = githubPutFile(JSON_PATH, GITHUB_PATH, msg);
  st.lastPushCode = code;
  Serial.printf("[push] HTTP %d in %lu ms (heap before %u, min block %u)\n", code, millis() - t0,
                (unsigned)heap, (unsigned)ESP.getMaxFreeBlockSize());
  if (code == 200 || code == 201) {
    st.lastPush = now;
    st.pushOk++;
    return true;
  }
  setError("push: %s", githubLastError);
  st.pushFail++;
  return false;
}

// ---------------------------------------------------------------- web UI

static String ago(time_t t) {
  if (!t) return F("never");
  long s = (long)(time(nullptr) - t);
  char b[40], iso[24];
  formatIso(iso, sizeof(iso), t);
  if (s < 120) snprintf(b, sizeof(b), "%lds ago", s);
  else if (s < 7200) snprintf(b, sizeof(b), "%ld min ago", s / 60);
  else snprintf(b, sizeof(b), "%ld h ago", s / 3600);
  return String(b) + F(" <small>(") + iso + F(")</small>");
}

static bool checkAuth() {
  if (server.authenticate("admin", OTA_PASSWORD)) return true;
  server.requestAuthentication();
  return false;
}

static void handleRoot() {
  const StatsData& d = stats.d();
  String h;
  h.reserve(2600);
  h += F("<!doctype html><html lang=en><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'>"
         "<title>sat-catcher</title><style>body{font:15px system-ui,sans-serif;margin:16px;max-width:640px;"
         "background:#fff;color:#111}td{padding:3px 10px 3px 0;vertical-align:top}small{color:#888}"
         ".e{color:#c00}button{margin:4px 6px 0 0;padding:6px 12px}"
         "@media(prefers-color-scheme:dark){body{background:#111;color:#eee}}</style>"
         "<h2>sat-catcher · " STATION_NAME "</h2><table>");
  auto row = [&](const __FlashStringHelper* k, const String& v) {
    h += F("<tr><td>");
    h += k;
    h += F("</td><td>");
    h += v;
    h += F("</td></tr>");
  };
  char b[64];
  formatIso(b, sizeof(b), time(nullptr));
  row(F("Time"), timeValid() ? String(b) : String(F("<span class=e>no NTP</span>")));
  row(F("Uptime"), String(millis() / 3600000) + F(" h ") + String(millis() / 60000 % 60) + F(" min"));
  row(F("Last /cs poll"), ago(st.lastPoll) + F(" · HTTP ") + st.lastPollCode + F(" · ") +
                                   st.lastPollBytes + F(" B"));
  row(F("Polls OK / failed"), String(st.pollOk) + F(" / ") + st.pollFail);
  row(F("Noise floor"), d.noiseFloor10 ? String(d.noiseFloor10 / 10.0f, 1) + F(" dBm · ") + ago(st.lastDashboard)
                                        : String(F("—")));
  row(F("Packets"), String(d.totalPackets) + F(" (unassigned: ") + d.unknownPackets + F(")"));
  row(F("Satellites caught / listened"), String(stats.satsWithPackets()) + F(" / ") + d.nSats);
  row(F("Current session"), d.carrySat[0] ? String(d.carrySat) + F(" · ") + d.carryMode + F(" · ") +
                                              String(d.carryFreq, 3) + F(" MHz")
                                        : String(F("—")));
  row(F("Last push"), ago(st.lastPush) + F(" · HTTP ") + st.lastPushCode);
  row(F("Pushes OK / failed"), String(st.pushOk) + F(" / ") + st.pushFail);
  row(F("LittleFS save"), ago(st.lastSave) + (stats.dirty() ? F(" · unsaved changes") : F("")));
  snprintf(b, sizeof(b), "%u B (max block %u B, frag. %u%%)", (unsigned)ESP.getFreeHeap(),
           (unsigned)ESP.getMaxFreeBlockSize(), ESP.getHeapFragmentation());
  row(F("Free heap"), b);
  row(F("Wi-Fi"), String(WiFi.RSSI()) + F(" dBm · ") + WiFi.localIP().toString());
  row(F("Reset"), ESP.getResetReason());
  if (st.lastError[0]) row(F("Last error"), String(F("<span class=e>")) + st.lastError + F("</span> · ") + ago(st.lastErrorAt));
  h += F("</table><p><a href=/stats.json>stats.json</a></p>"
         "<form method=post action=/poll style=display:inline><button>Poll now</button></form>"
         "<form method=post action=/push style=display:inline><button>Push to GitHub</button></form>");
  server.send(200, F("text/html; charset=utf-8"), h);
}

static void handleJson() {
  if (!stats.writeJsonFile(JSON_PATH, time(nullptr))) {
    server.send(500, F("text/plain"), F("write failed"));
    return;
  }
  File f = LittleFS.open(JSON_PATH, "r");
  server.streamFile(f, F("application/json"));
  f.close();
}

static void redirectHome() {
  server.sendHeader(F("Location"), F("/"));
  server.send(303);
}

// ---------------------------------------------------------------- setup/loop

void setup() {
  Serial.begin(115200);
  delay(100);
  Serial.println(F("\n\nsat-catcher " STATION_NAME " starting"));

  stats.begin();

  WiFi.persistent(false);
  WiFi.mode(WIFI_STA);
  WiFi.hostname(DEVICE_HOSTNAME);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  Serial.print(F("[wifi] connecting"));
  for (int i = 0; i < 60 && WiFi.status() != WL_CONNECTED; i++) {
    delay(500);
    Serial.print('.');
  }
  Serial.printf("\n[wifi] %s %s\n", WiFi.status() == WL_CONNECTED ? "connected" : "NOT connected",
                WiFi.localIP().toString().c_str());

  configTime(TZ_STRING, NTP1, NTP2);

  ArduinoOTA.setHostname(DEVICE_HOSTNAME);
  ArduinoOTA.setPassword(OTA_PASSWORD);
  ArduinoOTA.onStart([]() {
    if (stats.dirty()) stats.save();
    LittleFS.end();
    Serial.println(F("[ota] start"));
  });
  ArduinoOTA.onError([](ota_error_t e) {
    Serial.printf("[ota] error %u\n", e);
    LittleFS.begin();  // OTA failed -> keep running
  });
  ArduinoOTA.begin();  // also starts mDNS: sat-catcher.local

  server.on("/", handleRoot);
  server.on("/stats.json", handleJson);
  server.on("/poll", HTTP_POST, []() {
    if (!checkAuth()) return;
    pollNow = dashNow = true;
    redirectHome();
  });
  server.on("/push", HTTP_POST, []() {
    if (!checkAuth()) return;
    pushNow = true;
    redirectHome();
  });
  server.begin();
}

void loop() {
  ArduinoOTA.handle();
  server.handleClient();
  MDNS.update();

  if (WiFi.status() != WL_CONNECTED || !timeValid()) {
    delay(10);
    return;
  }
  unsigned long now = millis();

  if (pollNow || now - tPoll >= POLL_INTERVAL_MS) {
    pollNow = false;
    tPoll = now;
    pollConsole();
  }
  if (dashNow || now - tDash >= DASHBOARD_INTERVAL_MS) {
    dashNow = false;
    tDash = now;
    pollDashboard();
  }
  if (stats.dirty() && (st.lastSave == 0 || now - tSave >= SAVE_MIN_INTERVAL_MS)) {
    tSave = now;
    if (stats.save()) st.lastSave = time(nullptr);
    else setError("LittleFS save failed");
  }
  // First push right after the first poll, then every PUSH_INTERVAL_MS
  // (even without new packets: it refreshes "updated" = online status on the site).
  bool due = !firstPushDone ? st.pollOk > 0 : now - tPush >= pushDelayMs;
  // stats.json keeps only the last RECENT_N packets; push early before they roll over
  // (a busy constellation such as Tianqi can deliver ~25 packets per hour)
  bool busy = firstPushDone && stats.d().totalPackets - packetsAtPush >= PUSH_EARLY_PACKETS &&
              now - tPush >= PUSH_EARLY_MIN_MS;
  due = due || busy;
  if (pushNow || due) {
    pushNow = false;
    tPush = now;
    bool ok = pushStats();
    firstPushDone = true;
    pushDelayMs = ok ? PUSH_INTERVAL_MS : PUSH_RETRY_MS;
    if (ok) packetsAtPush = stats.d().totalPackets;
  }
}
