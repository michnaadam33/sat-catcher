#include <unity.h>

#include "../../src/schedule.h"

using namespace cfg;

void test_interval_runs_at_boot_then_periodically() {
  Interval i(1000);
  TEST_ASSERT_TRUE(i.due(5));
  TEST_ASSERT_FALSE(i.due(500));
  TEST_ASSERT_TRUE(i.due(1005));
  TEST_ASSERT_FALSE(i.due(1006));
}

void test_interval_trigger() {
  Interval i(1000);
  i.due(0);
  i.trigger();
  TEST_ASSERT_TRUE(i.due(10));
  TEST_ASSERT_FALSE(i.due(20));
}

void test_interval_survives_millis_wrap() {
  Interval i(1000);
  i.due(0xFFFFFF00u);
  TEST_ASSERT_FALSE(i.due(0x00000010u));  // 0x110 ms later
  TEST_ASSERT_TRUE(i.due(0x00000400u));   // 0x500 ms later
}

void test_first_push_waits_for_a_poll() {
  PushPolicy p;
  TEST_ASSERT_FALSE(p.due(0, 0, false));
  TEST_ASSERT_TRUE(p.due(0, 0, true));
}

void test_regular_and_retry_intervals() {
  PushPolicy p;
  p.onPushed(0, true, 0);
  TEST_ASSERT_FALSE(p.due(PUSH_INTERVAL_MS - 1, 0, true));
  TEST_ASSERT_TRUE(p.due(PUSH_INTERVAL_MS, 0, true));
  p.onPushed(PUSH_INTERVAL_MS, false, 0);
  TEST_ASSERT_TRUE(p.due(PUSH_INTERVAL_MS + PUSH_RETRY_MS, 0, true));
}

void test_early_push_when_packets_pile_up() {
  PushPolicy p;
  p.onPushed(0, true, 100);
  // enough packets, but too soon
  TEST_ASSERT_FALSE(p.due(PUSH_EARLY_MIN_MS - 1, 100 + PUSH_EARLY_PACKETS, true));
  // enough time, not enough packets
  TEST_ASSERT_FALSE(p.due(PUSH_EARLY_MIN_MS, 100 + PUSH_EARLY_PACKETS - 1, true));
  TEST_ASSERT_TRUE(p.due(PUSH_EARLY_MIN_MS, 100 + PUSH_EARLY_PACKETS, true));
}

void test_manual_request() {
  PushPolicy p;
  p.onPushed(0, true, 0);
  p.request();
  TEST_ASSERT_TRUE(p.due(1, 0, true));
  p.onPushed(1, true, 0);
  TEST_ASSERT_FALSE(p.due(2, 0, true));
}

int main() {
  UNITY_BEGIN();
  RUN_TEST(test_interval_runs_at_boot_then_periodically);
  RUN_TEST(test_interval_trigger);
  RUN_TEST(test_interval_survives_millis_wrap);
  RUN_TEST(test_first_push_waits_for_a_poll);
  RUN_TEST(test_regular_and_retry_intervals);
  RUN_TEST(test_early_push_when_packets_pile_up);
  RUN_TEST(test_manual_request);
  return UNITY_END();
}
