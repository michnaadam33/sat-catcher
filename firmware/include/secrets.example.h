// Copy to secrets.h (it is in .gitignore) and fill in.
#pragma once

// Wi-Fi
#define WIFI_SSID "my-network"
#define WIFI_PASS "wifi-password"

// TinyGS station. The ESP8266 HTTPClient cannot resolve *.local names,
// so use the IP address (ideally with a DHCP reservation on the router).
#define TINYGS_HOST "192.168.100.32"
#define TINYGS_USER "admin"
#define TINYGS_PASS "station-panel-password"

// GitHub: fine-grained token for this repo only, permission Contents: Read and write.
#define GITHUB_TOKEN "github_pat_..."
#define GITHUB_OWNER "your-login"
#define GITHUB_REPO "sat-catcher"
#define GITHUB_BRANCH "main"

// OTA password; also protects the actions on the status page (user "admin").
#define OTA_PASSWORD "change-me"
