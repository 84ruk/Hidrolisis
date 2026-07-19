/**
 * 023-B1b — SafeIoBootstrap OFF → Heater/DosingPump::begin() sin glitch.
 * Modelo: gpio_reset_pin = alta-Z; begin() no debe llamarlo ni escribir ON.
 */
#include <unity.h>
#include "../../src/ota/SafeIoBootstrap.h"
#include "../../src/ota/SafeIoBootstrap.cpp"
#include "../../src/actuators/Heater.h"
#include "../../src/actuators/Heater.cpp"
#include "../../src/actuators/DosingPump.h"
#include "../../src/actuators/DosingPump.cpp"

_SerialStub Serial;

void setUp() { gpio_mock_reset(); }
void tearDown() {}

static bool writeLogContainsOn(uint8_t pin, uint8_t onLevel) {
  for (const auto& ev : _gpio_mock::writeLog()) {
    if (ev.first == pin && ev.second == onLevel) {
      return true;
    }
  }
  return false;
}

static bool anyHighZ(uint8_t pin) {
  // Tras bootstrap+begin, el pin no debe quedar en high-Z ni haber sido reset.
  return _gpio_mock::highZ()[pin];
}

void test_bootstrap_then_begin_keeps_off_no_reset_no_on() {
  const uint8_t off = SafeIoBootstrap::compileTimeOffLevel();
  const uint8_t on = SafeIoBootstrap::compileTimeOnLevel();

  TEST_ASSERT_TRUE(SafeIoBootstrap::driveCompileTimeOff());
  TEST_ASSERT_TRUE(SafeIoBootstrap::verifyOutputsIdle());
  TEST_ASSERT_EQUAL_UINT(0, _gpio_mock::resetCount());

  Heater heater(static_cast<uint8_t>(HEATER_PIN));
  DosingPump pump(static_cast<uint8_t>(PUMP_STEP_PIN));
  heater.begin();
  pump.begin();

  TEST_ASSERT_EQUAL_UINT(0, _gpio_mock::resetCount());
  TEST_ASSERT_FALSE(anyHighZ(static_cast<uint8_t>(HEATER_PIN)));
  TEST_ASSERT_FALSE(anyHighZ(static_cast<uint8_t>(PUMP_STEP_PIN)));

  TEST_ASSERT_EQUAL_INT(OUTPUT,
                        static_cast<int>(_gpio_mock::modes()[HEATER_PIN]));
  TEST_ASSERT_EQUAL_INT(OUTPUT,
                        static_cast<int>(_gpio_mock::modes()[PUMP_STEP_PIN]));

  TEST_ASSERT_EQUAL_UINT8(off, static_cast<uint8_t>(digitalRead(HEATER_PIN)));
  TEST_ASSERT_EQUAL_UINT8(off, static_cast<uint8_t>(digitalRead(PUMP_STEP_PIN)));
  TEST_ASSERT_TRUE(SafeIoBootstrap::verifyOutputsIdle());

  TEST_ASSERT_FALSE(writeLogContainsOn(static_cast<uint8_t>(HEATER_PIN), on));
  TEST_ASSERT_FALSE(writeLogContainsOn(static_cast<uint8_t>(PUMP_STEP_PIN), on));
  TEST_ASSERT_FALSE(heater.isOn());
  TEST_ASSERT_FALSE(pump.isActive());
}

void test_gpio_reset_pin_model_marks_high_z() {
  pinMode(HEATER_PIN, OUTPUT);
  digitalWrite(HEATER_PIN, SafeIoBootstrap::compileTimeOffLevel());
  gpio_reset_pin(HEATER_PIN);
  TEST_ASSERT_EQUAL_UINT(1, _gpio_mock::resetCount());
  TEST_ASSERT_TRUE(_gpio_mock::highZ()[static_cast<uint8_t>(HEATER_PIN)]);
  TEST_ASSERT_EQUAL_INT(INPUT, static_cast<int>(_gpio_mock::modes()[HEATER_PIN]));
  TEST_ASSERT_EQUAL_INT(-1, digitalRead(HEATER_PIN));
}

int main(int argc, char** argv) {
  UNITY_BEGIN();
  RUN_TEST(test_bootstrap_then_begin_keeps_off_no_reset_no_on);
  RUN_TEST(test_gpio_reset_pin_model_marks_high_z);
  return UNITY_END();
}
