// Helpers for scanning HTTP response bodies without buffering them.
#pragma once
#include <Arduino.h>
#include <Client.h>

namespace streamutil {

// Reads one byte, waiting up to timeoutMs. Returns -1 on timeout or closed stream.
int readByte(Client& c, uint32_t timeoutMs);

// Consumes the stream up to and including the first occurrence of pattern.
bool skipPast(Client& c, const char* pattern, uint32_t timeoutMs);

// Copies characters until terminator (exclusive) into out. Returns the length, 0 on failure.
size_t readUntil(Client& c, char terminator, char* out, size_t cap, uint32_t timeoutMs);

}  // namespace streamutil
