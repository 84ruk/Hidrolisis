/**
 * 023-B1b — health local + SafeIoBootstrap (sin red / sin WDT).
 */
#include <unity.h>
#include <Preferences.h>
#include "../../src/ota/SafeIoBootstrap.h"
#include "../../src/ota/SafeIoBootstrap.cpp"
#include "../../src/ota/OtaLocalHealthcheck.h"
#include "../../src/ota/OtaLocalHealthcheck.cpp"
#include "../../src/ota/OtaBootConfirmOrder.h"
#include "../../src/config/NvsConfig.h"

_SerialStub Serial;

void setUp() {
  gpio_mock_reset();
  prefs_mock_reset();
}

void tearDown() {}

void test_safe_io_bootstrap_drives_compile_time_off() {
  TEST_ASSERT_TRUE(SafeIoBootstrap::driveCompileTimeOff());
  TEST_ASSERT_TRUE(SafeIoBootstrap::verifyOutputsIdle());
  const uint8_t off = SafeIoBootstrap::compileTimeOffLevel();
  TEST_ASSERT_EQUAL_UINT8(off, static_cast<uint8_t>(digitalRead(HEATER_PIN)));
  TEST_ASSERT_EQUAL_UINT8(off, static_cast<uint8_t>(digitalRead(PUMP_STEP_PIN)));
  TEST_ASSERT_TRUE(off != SafeIoBootstrap::compileTimeOnLevel());
}

void test_health_ok_requires_all_inputs() {
  OtaLocalHealthcheck::Inputs ok{true, NvsLoadStatus::kOkDefaultsDocumented, true};
  TEST_ASSERT_TRUE(OtaLocalHealthcheck::evaluate(ok));

  OtaLocalHealthcheck::Inputs badIo{false, NvsLoadStatus::kOkLoaded, true};
  TEST_ASSERT_FALSE(OtaLocalHealthcheck::evaluate(badIo));

  OtaLocalHealthcheck::Inputs badNvs{true, NvsLoadStatus::kCorruptOrIncomplete, true};
  TEST_ASSERT_FALSE(OtaLocalHealthcheck::evaluate(badNvs));

  OtaLocalHealthcheck::Inputs badStable{true, NvsLoadStatus::kOkLoaded, false};
  TEST_ASSERT_FALSE(OtaLocalHealthcheck::evaluate(badStable));
}

void test_pending_fail_never_confirms_local_boot() {
  OtaBootConfirmOrder order;
  // Simula health FAIL: no noteLocalHealthPassed → no confirm.
  TEST_ASSERT_FALSE(order.confirmLocalBoot());
  TEST_ASSERT_FALSE(order.isLocalBootConfirmed());
}

void test_pending_ok_confirms_without_network_hook() {
  OtaBootConfirmOrder order;
  TEST_ASSERT_TRUE(SafeIoBootstrap::driveCompileTimeOff());
  OtaLocalHealthcheck::Inputs in{
      SafeIoBootstrap::verifyOutputsIdle(),
      NvsLoadStatus::kOkLoaded,
      true,  // stability window inyectada (native no afirma WDT)
  };
  TEST_ASSERT_TRUE(OtaLocalHealthcheck::evaluate(in));
  TEST_ASSERT_TRUE(order.noteLocalHealthPassed());
  TEST_ASSERT_TRUE(order.confirmLocalBoot());
  TEST_ASSERT_TRUE(order.isLocalBootConfirmed());
  // Remoto es posterior y opcional — no requisito de confirm local.
  TEST_ASSERT_TRUE(order.canAttemptRemotePublish());
}

void test_stability_window_native_passes() {
  TEST_ASSERT_TRUE(OtaLocalHealthcheck::runStartupStabilityWindow(2, 0));
  TEST_ASSERT_FALSE(OtaLocalHealthcheck::runStartupStabilityWindow(0, 0));
}

int main(int argc, char** argv) {
  UNITY_BEGIN();
  RUN_TEST(test_safe_io_bootstrap_drives_compile_time_off);
  RUN_TEST(test_health_ok_requires_all_inputs);
  RUN_TEST(test_pending_fail_never_confirms_local_boot);
  RUN_TEST(test_pending_ok_confirms_without_network_hook);
  RUN_TEST(test_stability_window_native_passes);
  return UNITY_END();
}
