// Reads the TinyGS station web panel over HTTP.
#pragma once
#include "stats.h"

namespace station {

// Streams the console log (/cs) through the log parser into stats. Returns true on HTTP 200.
bool pollConsole(Stats& stats);

// Reads the noise floor from /dashboard into stats. Returns true when it was found.
bool pollNoiseFloor(Stats& stats);

}  // namespace station
