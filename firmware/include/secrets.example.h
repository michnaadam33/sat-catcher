// Skopiuj do secrets.h (jest w .gitignore) i uzupełnij.
#pragma once

// Wi-Fi
#define WIFI_SSID "moja-siec"
#define WIFI_PASS "haslo-wifi"

// Stacja TinyGS. ESP8266 nie rozwiązuje nazw *.local przez HTTPClient,
// więc podaj IP (najlepiej z rezerwacją DHCP na routerze).
#define TINYGS_HOST "192.168.100.32"
#define TINYGS_USER "admin"
#define TINYGS_PASS "haslo-panelu-stacji"

// GitHub: fine-grained token tylko do tego repo, uprawnienie Contents: Read and write.
#define GITHUB_TOKEN "github_pat_..."
#define GITHUB_OWNER "twoj-login"
#define GITHUB_REPO "sat-catcher"
#define GITHUB_BRANCH "main"

// Hasło OTA; to samo chroni akcje na stronie statusu (użytkownik "admin").
#define OTA_PASSWORD "zmien-mnie"
