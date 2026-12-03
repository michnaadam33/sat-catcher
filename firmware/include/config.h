#pragma once

#define STATION_NAME "KRK_RUCZAJ_433"
#define DEVICE_HOSTNAME "sat-catcher"

// Europe/Warsaw (the station log uses local time)
#define TZ_STRING "CET-1CEST,M3.5.0,M10.5.0/3"
#define NTP1 "pool.ntp.org"
#define NTP2 "time.google.com"

#define POLL_INTERVAL_MS (30UL * 1000)            // /cs
#define DASHBOARD_INTERVAL_MS (5UL * 60 * 1000)   // /dashboard (noise floor)
#define PUSH_INTERVAL_MS (2UL * 3600 * 1000)      // stats.json -> GitHub
#define PUSH_RETRY_MS (10UL * 60 * 1000)          // after a failed push
#define PUSH_EARLY_PACKETS 40                     // push early after this many new packets...
#define PUSH_EARLY_MIN_MS (15UL * 60 * 1000)      // ...but not more often than this
#define SAVE_MIN_INTERVAL_MS (60UL * 1000)        // LittleFS writes at most once a minute

#define GITHUB_PATH "data/stats.json"
#define HTTP_TIMEOUT_MS 8000

#define MAX_SATS 96
#define RECENT_N 50
#define DAILY_N 31
