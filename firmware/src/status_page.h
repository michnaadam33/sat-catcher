// Local web UI on port 80: a status page, live /stats.json and manual poll/push actions.
#pragma once
#include <functional>

#include "stats.h"

namespace statuspage {

struct Actions {
  std::function<void()> pollNow;
  std::function<void()> pushNow;
};

void begin(const Stats& stats, Actions actions);
void handle();

}  // namespace statuspage
