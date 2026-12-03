// Minimal GitHub Contents API client (HTTPS via BearSSL).
#pragma once
#include <Arduino.h>

// Uploads a local LittleFS file to the repo as a commit (creates or updates it).
// Returns the HTTP status (200/201 = OK) or a negative error; details in githubLastError.
int githubPutFile(const char* localPath, const char* repoPath, const char* message);

extern char githubLastError[96];
