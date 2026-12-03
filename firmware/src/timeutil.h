// Small time helpers shared by the modules.
#pragma once
#include <stddef.h>
#include <stdint.h>
#include <time.h>

namespace timeutil {

// Before NTP sync the clock starts at 1970; anything earlier than this is "not set yet".
constexpr time_t MIN_VALID_EPOCH = 1700000000;  // 2023-11-14

inline bool clockValid(time_t t) { return t >= MIN_VALID_EPOCH; }
inline bool clockValid() { return clockValid(time(nullptr)); }

// "2026-12-02T20:03:05Z"
void formatIso(char* buf, size_t n, time_t t);

// Local calendar date as a number: 20261202.
uint32_t localYmd(time_t t);

}  // namespace timeutil
