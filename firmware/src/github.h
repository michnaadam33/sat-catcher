#pragma once
#include <Arduino.h>

// Wysyła lokalny plik (LittleFS) do repo przez GitHub Contents API.
// Zwraca kod HTTP (200/201 = OK) albo ujemny błąd; opis w lastError.
int githubPutFile(const char* localPath, const char* repoPath, const char* message);

extern char githubLastError[96];
extern char githubSha[48];
