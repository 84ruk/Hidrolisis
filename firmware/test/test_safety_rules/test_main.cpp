/**
 * Tests unitarios para SafetyRules con límites runtime (F2-020).
 *
 * Native: PlatformIO native no provee setup()/loop() ni compila src/ completo;
 * se usa int main() e include manual de SafetyRules.cpp (mismo patrón que
 * test_mqtt_cred_slots).
 */

#include <unity.h>
#include "../../src/safety/SafetyRules.h"
#include "../../src/safety/SafetyRules.cpp"

_SerialStub Serial;

void setUp() {}
void tearDown() {}

void test_compile_time_temp_limit_by_default() {
    SafetyRules safety;
    AlarmInfo alarm{};

    TEST_ASSERT_FALSE(safety.checkTemp(SAFETY_TEMP_MAX_C - 1.0f, alarm));
    TEST_ASSERT_TRUE(safety.checkTemp(SAFETY_TEMP_MAX_C + 1.0f, alarm));
    TEST_ASSERT_TRUE(safety.shouldEmergencyStop());
}

void test_runtime_temp_limit_overrides_compile_time() {
    SafetyRules safety;
    safety.setLimits(80.0f, PUMP_MAX_PULSES_HOUR);
    AlarmInfo alarm{};

    TEST_ASSERT_FALSE(safety.checkTemp(79.0f, alarm));
    TEST_ASSERT_TRUE(safety.checkTemp(81.0f, alarm));
}

void test_invalid_runtime_limits_fallback_to_compile_time() {
    SafetyRules safety;
    safety.setLimits(0.0f, 0);
    AlarmInfo alarm{};

    TEST_ASSERT_FALSE(safety.checkTemp(SAFETY_TEMP_MAX_C - 0.5f, alarm));
    TEST_ASSERT_TRUE(safety.checkTemp(SAFETY_TEMP_MAX_C + 0.5f, alarm));
}

void test_runtime_pump_limit() {
    SafetyRules safety;
    safety.setLimits(SAFETY_TEMP_MAX_C, 5);
    AlarmInfo alarm{};

    TEST_ASSERT_FALSE(safety.checkPumpLimit(4, alarm));
    TEST_ASSERT_TRUE(safety.checkPumpLimit(5, alarm));
    TEST_ASSERT_FALSE(safety.checkPumpLimit(6, alarm));  // solo una vez por ciclo
}

int main(int argc, char** argv) {
    (void)argc;
    (void)argv;
    UNITY_BEGIN();
    RUN_TEST(test_compile_time_temp_limit_by_default);
    RUN_TEST(test_runtime_temp_limit_overrides_compile_time);
    RUN_TEST(test_invalid_runtime_limits_fallback_to_compile_time);
    RUN_TEST(test_runtime_pump_limit);
    return UNITY_END();
}
