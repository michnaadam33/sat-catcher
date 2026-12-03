// sat-catcher: TinyGS ground station monitor on a Wemos D1 mini (ESP8266).
//
//   every 30 s   read the station console log (/cs) and update the statistics
//   every 5 min  read the noise floor (/dashboard)
//   every 2 h    push data/stats.json to GitHub (earlier when packets pile up)
//
// Statistics persist in LittleFS. Status page on port 80, firmware updates over the air.

#include <ArduinoOTA.h>
#include <ESP8266WiFi.h>
#include <ESP8266mDNS.h>
#include <LittleFS.h>

#include "config.h"
#include "diagnostics.h"
#include "github.h"
#include "schedule.h"
#include "secrets.h"
#include "station_client.h"
#include "stats.h"
#include "status_page.h"
#include "timeutil.h"

Diagnostics diag;

namespace {

const char* const PUSH_JSON_PATH = "/stats.json";

Stats stats;
Interval pollTimer(cfg::POLL_INTERVAL_MS);
Interval noiseTimer(cfg::DASHBOARD_INTERVAL_MS);
PushPolicy pushPolicy;
uint32_t lastSaveMs = 0;

bool pushStats() {
  time_t now = time(nullptr);
  if (!stats.writeJsonFile(PUSH_JSON_PATH, now)) {
    reportError("push: cannot write %s", PUSH_JSON_PATH);
    diag.pushFail++;
    return false;
  }
  char iso[24], message[48];
  timeutil::formatIso(iso, sizeof(iso), now);
  snprintf(message, sizeof(message), "stats: %s", iso);

  uint32_t t0 = millis();
  int code = githubPutFile(PUSH_JSON_PATH, GITHUB_PATH, message);
  diag.lastPushCode = code;
  Serial.printf("[push] HTTP %d in %u ms (heap %u, max block %u)\n", code, (unsigned)(millis() - t0),
                (unsigned)ESP.getFreeHeap(), (unsigned)ESP.getMaxFreeBlockSize());
  if (code == 200 || code == 201) {
    diag.lastPush = now;
    diag.pushOk++;
    return true;
  }
  reportError("push: %s", githubLastError);
  diag.pushFail++;
  return false;
}

// Flash has limited write cycles: save at most once per SAVE_MIN_INTERVAL_MS.
void saveIfNeeded(uint32_t nowMs) {
  if (!stats.dirty()) return;
  if (diag.lastSave && nowMs - lastSaveMs < cfg::SAVE_MIN_INTERVAL_MS) return;
  lastSaveMs = nowMs;
  if (stats.save()) diag.lastSave = time(nullptr);
  else reportError("LittleFS save failed");
}

void connectWifi() {
  WiFi.persistent(false);  // do not wear the flash with credentials
  WiFi.mode(WIFI_STA);
  WiFi.hostname(DEVICE_HOSTNAME);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  Serial.print(F("[wifi] connecting"));
  uint32_t t0 = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - t0 < cfg::WIFI_CONNECT_TIMEOUT_MS) {
    delay(500);
    Serial.print('.');
  }
  // Not fatal: auto-reconnect keeps trying and loop() waits for the connection.
  Serial.printf("\n[wifi] %s %s\n", WiFi.status() == WL_CONNECTED ? "connected" : "NOT connected",
                WiFi.localIP().toString().c_str());
}

void setupOta() {
  ArduinoOTA.setHostname(DEVICE_HOSTNAME);  // also starts mDNS: sat-catcher.local
  ArduinoOTA.setPassword(OTA_PASSWORD);
  ArduinoOTA.onStart([]() {
    if (stats.dirty()) stats.save();
    LittleFS.end();
    Serial.println(F("[ota] start"));
  });
  ArduinoOTA.onError([](ota_error_t e) {
    Serial.printf("[ota] error %u\n", e);
    LittleFS.begin();  // the update failed, keep running
  });
  ArduinoOTA.begin();
}

}  // namespace

void reportError(const char* fmt, ...) {
  va_list ap;
  va_start(ap, fmt);
  vsnprintf(diag.lastError, sizeof(diag.lastError), fmt, ap);
  va_end(ap);
  diag.lastErrorAt = time(nullptr);
  Serial.printf("[err] %s\n", diag.lastError);
}

void setup() {
  Serial.begin(115200);
  Serial.println(F("\n\nsat-catcher " STATION_NAME " starting"));

  stats.begin();
  connectWifi();
  configTime(TZ_STRING, NTP_SERVER_1, NTP_SERVER_2);
  setupOta();

  statuspage::Actions actions;
  actions.pollNow = [] {
    pollTimer.trigger();
    noiseTimer.trigger();
  };
  actions.pushNow = [] { pushPolicy.request(); };
  statuspage::begin(stats, actions);
}

void loop() {
  ArduinoOTA.handle();
  statuspage::handle();
  MDNS.update();

  // Log times can only be dated once NTP has synced.
  if (WiFi.status() != WL_CONNECTED || !timeutil::clockValid()) {
    delay(10);
    return;
  }

  uint32_t now = millis();
  if (pollTimer.due(now)) station::pollConsole(stats);
  if (noiseTimer.due(now)) station::pollNoiseFloor(stats);
  saveIfNeeded(now);

  if (pushPolicy.due(now, stats.d().totalPackets, diag.pollOk > 0)) {
    bool ok = pushStats();
    pushPolicy.onPushed(now, ok, stats.d().totalPackets);
  }
}
