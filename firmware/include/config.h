#pragma once

#define STATION_NAME "KRK_RUCZAJ_433"
#define DEVICE_HOSTNAME "sat-catcher"

// Europe/Warsaw (czas w logu stacji jest lokalny)
#define TZ_STRING "CET-1CEST,M3.5.0,M10.5.0/3"
#define NTP1 "pool.ntp.org"
#define NTP2 "time.google.com"

#define POLL_INTERVAL_MS (30UL * 1000)            // /cs
#define DASHBOARD_INTERVAL_MS (5UL * 60 * 1000)   // /dashboard (noise floor)
#define PUSH_INTERVAL_MS (2UL * 3600 * 1000)      // stats.json -> GitHub
#define PUSH_RETRY_MS (10UL * 60 * 1000)          // po nieudanym pushu
#define SAVE_MIN_INTERVAL_MS (60UL * 1000)        // zapis do LittleFS najczęściej co minutę

#define GITHUB_PATH "data/stats.json"
#define HTTP_TIMEOUT_MS 8000

#define MAX_SATS 96
#define RECENT_N 50
#define DAILY_N 31
