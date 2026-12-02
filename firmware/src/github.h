#pragma once
#include <Arduino.h>

// Uploads a local (LittleFS) file to the repo via the GitHub Contents API.
// Returns the HTTP status (200/201 = OK) or a negative error; details in githubLastError.
int githubPutFile(const char* localPath, const char* repoPath, const char* message);

extern char githubLastError[96];
extern char githubSha[48];
