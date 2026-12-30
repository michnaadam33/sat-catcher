// Build-time configuration (non-secret). Secrets live in secrets.h.
#pragma once
#include <stddef.h>
#include <stdint.h>

// String settings stay macros: they are concatenated into F("...") literals.
#define STATION_NAME "KRK_RUCZAJ_433"
#define DEVICE_HOSTNAME "sat-catcher"
#define GITHUB_PATH "data/stats.json"

// Europe/Warsaw: the station log uses local time without a date.
#define TZ_STRING "CET-1CEST,M3.5.0,M10.5.0/3"
#define NTP_SERVER_1 "pool.ntp.org"
#define NTP_SERVER_2 "time.google.com"

namespace cfg {

constexpr uint32_t SECOND_MS = 1000;
constexpr uint32_t MINUTE_MS = 60 * SECOND_MS;
constexpr uint32_t HOUR_MS = 60 * MINUTE_MS;

constexpr uint32_t POLL_INTERVAL_MS = 30 * SECOND_MS;      // /cs (the log is a ~4 KB ring buffer)
constexpr uint32_t DASHBOARD_INTERVAL_MS = 5 * MINUTE_MS;  // /dashboard (noise floor)
constexpr uint32_t PUSH_INTERVAL_MS = 2 * HOUR_MS;         // stats.json -> GitHub
constexpr uint32_t PUSH_RETRY_MS = 10 * MINUTE_MS;         // after a failed push
constexpr uint32_t PUSH_EARLY_PACKETS = 40;                // push early after this many new packets...
constexpr uint32_t PUSH_EARLY_MIN_MS = 15 * MINUTE_MS;     // ...but not more often than this
constexpr uint32_t SAVE_MIN_INTERVAL_MS = 1 * MINUTE_MS;   // limits LittleFS (flash) writes
constexpr uint32_t HTTP_TIMEOUT_MS = 8 * SECOND_MS;
constexpr uint32_t TLS_HANDSHAKE_TIMEOUT_MS = 15 * SECOND_MS;  // GitHub itself gives up after ~10 s
constexpr uint32_t WIFI_CONNECT_TIMEOUT_MS = 30 * SECOND_MS;

constexpr size_t MAX_SATS = 96;  // satellites ever listened to
constexpr size_t RECENT_N = 50;  // packets kept in the "recent" list
constexpr size_t DAILY_N = 31;   // days kept for the per-day chart

}  // namespace cfg
