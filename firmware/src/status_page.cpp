#include "status_page.h"

#include <ESP8266WebServer.h>
#include <ESP8266WiFi.h>
#include <LittleFS.h>

#include "diagnostics.h"
#include "secrets.h"
#include "timeutil.h"

namespace statuspage {
namespace {

ESP8266WebServer server(80);
const Stats* stats = nullptr;
Actions actions;

const char* const LIVE_JSON_PATH = "/live.json";

const char PAGE_HEAD[] PROGMEM =
    "<!doctype html><html lang=en><meta charset=utf-8>"
    "<meta name=viewport content='width=device-width,initial-scale=1'><title>sat-catcher</title><style>"
    "body{font:15px system-ui,sans-serif;margin:16px;max-width:640px;background:#fff;color:#111}"
    "td{padding:3px 10px 3px 0;vertical-align:top}small{color:#888}.e{color:#c00}"
    "button{margin:4px 6px 0 0;padding:6px 12px}"
    "@media(prefers-color-scheme:dark){body{background:#111;color:#eee}}</style>"
    "<h2>sat-catcher · " STATION_NAME "</h2><table>";

const char PAGE_TAIL[] PROGMEM =
    "</table><p><a href=/stats.json>stats.json</a></p>"
    "<form method=post action=/poll style=display:inline><button>Poll now</button></form>"
    "<form method=post action=/push style=display:inline><button>Push to GitHub</button></form>";

// "5 min ago (2026-12-03T10:17:35Z)"
String ago(time_t t) {
  if (!t) return F("never");
  long s = (long)(time(nullptr) - t);
  char b[24], iso[24];
  timeutil::formatIso(iso, sizeof(iso), t);
  if (s < 120) snprintf(b, sizeof(b), "%lds ago", s);
  else if (s < 7200) snprintf(b, sizeof(b), "%ld min ago", s / 60);
  else snprintf(b, sizeof(b), "%ld h ago", s / 3600);
  return String(b) + F(" <small>(") + iso + F(")</small>");
}

void handleRoot() {
  const StatsData& d = stats->d();
  String h;
  h.reserve(2600);
  h += FPSTR(PAGE_HEAD);
  auto row = [&h](const __FlashStringHelper* label, const String& value) {
    h += F("<tr><td>");
    h += label;
    h += F("</td><td>");
    h += value;
    h += F("</td></tr>");
  };
  char b[64];

  timeutil::formatIso(b, sizeof(b), time(nullptr));
  row(F("Time"), timeutil::clockValid() ? String(b) : String(F("<span class=e>no NTP</span>")));
  row(F("Uptime"), String(millis() / cfg::HOUR_MS) + F(" h ") + String(millis() / cfg::MINUTE_MS % 60) + F(" min"));
  row(F("Last /cs poll"), ago(diag.lastPoll) + F(" · HTTP ") + diag.lastPollCode + F(" · ") + diag.lastPollBytes + F(" B"));
  row(F("Polls OK / failed"), String(diag.pollOk) + F(" / ") + diag.pollFail + F(" · connect retries ") +
                                  diag.connectRetries);
  row(F("Noise floor"), d.noiseFloor10 ? String(d.noiseFloor10 / 10.0f, 1) + F(" dBm · ") + ago(diag.lastDashboard)
                                       : String(F("—")));
  row(F("Packets"), String(d.totalPackets) + F(" (unassigned: ") + d.unknownPackets + F(")"));
  row(F("Satellites caught / listened"), String(stats->satsWithPackets()) + F(" / ") + d.nSats);
  row(F("Current session"), d.carrySat[0] ? String(d.carrySat) + F(" · ") + d.carryMode + F(" · ") +
                                                String(d.carryFreq, 3) + F(" MHz")
                                          : String(F("—")));
  row(F("Last push"), ago(diag.lastPush) + F(" · HTTP ") + diag.lastPushCode);
  row(F("Pushes OK / failed"), String(diag.pushOk) + F(" / ") + diag.pushFail);
  row(F("LittleFS save"), ago(diag.lastSave) + (stats->dirty() ? F(" · unsaved changes") : F("")));
  snprintf(b, sizeof(b), "%u B (max block %u B, frag. %u%%)", (unsigned)ESP.getFreeHeap(),
           (unsigned)ESP.getMaxFreeBlockSize(), ESP.getHeapFragmentation());
  row(F("Free heap"), b);
  row(F("Wi-Fi"), String(WiFi.RSSI()) + F(" dBm · ") + WiFi.localIP().toString());
  row(F("Reset"), ESP.getResetReason());
  if (diag.lastError[0])
    row(F("Last error"), String(F("<span class=e>")) + diag.lastError + F("</span> · ") + ago(diag.lastErrorAt));
  h += FPSTR(PAGE_TAIL);
  server.send(200, F("text/html; charset=utf-8"), h);
}

void handleJson() {
  if (!stats->writeJsonFile(LIVE_JSON_PATH, time(nullptr))) {
    server.send(500, F("text/plain"), F("write failed"));
    return;
  }
  File f = LittleFS.open(LIVE_JSON_PATH, "r");
  server.streamFile(f, F("application/json"));
  f.close();
}

// POST actions change state, so they need the admin password (= OTA password).
void onAuthorizedPost(const char* path, const std::function<void()>& action) {
  server.on(path, HTTP_POST, [action]() {
    if (!server.authenticate("admin", OTA_PASSWORD)) return server.requestAuthentication();
    if (action) action();
    server.sendHeader(F("Location"), F("/"));
    server.send(303);
  });
}

}  // namespace

void begin(const Stats& s, Actions a) {
  stats = &s;
  actions = std::move(a);
  server.on("/", handleRoot);
  server.on("/stats.json", handleJson);
  onAuthorizedPost("/poll", actions.pollNow);
  onAuthorizedPost("/push", actions.pushNow);
  server.begin();
}

void handle() { server.handleClient(); }

}  // namespace statuspage
