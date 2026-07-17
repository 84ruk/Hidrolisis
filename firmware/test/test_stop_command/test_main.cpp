/**
 * C2/C3 — contrato native para STOP idempotente.
 *
 * La implementación debe conservar abort/reset en cada STOP,
 * pero emitir IDLE y el log de transición solo si el estado previo no era IDLE.
 * EMERGENCY_STOP queda fuera de este helper y no cambia en este slice.
 */

#include <unity.h>
#include "../../src/state_machine/StopCommandHandler.h"

_SerialStub Serial;

struct StopEffectsSpy {
    uint32_t abortCalls = 0;
    uint32_t safetyResetCalls = 0;
    uint32_t idleConfirmationCalls = 0;
    uint32_t stoppedLogCalls = 0;
};

static void executeWithSpy(ReactorState previousState, StopEffectsSpy& spy) {
    handleStopCommand(
        previousState,
        [&spy]() { spy.abortCalls++; },
        [&spy]() { spy.safetyResetCalls++; },
        [&spy]() { spy.idleConfirmationCalls++; },
        [&spy]() { spy.stoppedLogCalls++; });
}

void setUp() {}
void tearDown() {}

void test_stop_from_active_state_applies_safety_and_confirms_once() {
    StopEffectsSpy spy;

    executeWithSpy(ReactorState::PREHEAT, spy);

    TEST_ASSERT_EQUAL_UINT32(1, spy.abortCalls);
    TEST_ASSERT_EQUAL_UINT32(1, spy.safetyResetCalls);
    TEST_ASSERT_EQUAL_UINT32(1, spy.idleConfirmationCalls);
    TEST_ASSERT_EQUAL_UINT32(1, spy.stoppedLogCalls);
}

void test_stop_from_idle_reapplies_safety_without_extra_confirmation() {
    StopEffectsSpy spy;

    executeWithSpy(ReactorState::IDLE, spy);

    TEST_ASSERT_EQUAL_UINT32(1, spy.abortCalls);
    TEST_ASSERT_EQUAL_UINT32(1, spy.safetyResetCalls);
    TEST_ASSERT_EQUAL_UINT32(0, spy.idleConfirmationCalls);
    TEST_ASSERT_EQUAL_UINT32(0, spy.stoppedLogCalls);
}

void test_ten_stops_from_idle_reapply_safety_without_confirmation_noise() {
    StopEffectsSpy spy;

    for (uint8_t i = 0; i < 10; i++) {
        executeWithSpy(ReactorState::IDLE, spy);
    }

    TEST_ASSERT_EQUAL_UINT32(10, spy.abortCalls);
    TEST_ASSERT_EQUAL_UINT32(10, spy.safetyResetCalls);
    TEST_ASSERT_EQUAL_UINT32(0, spy.idleConfirmationCalls);
    TEST_ASSERT_EQUAL_UINT32(0, spy.stoppedLogCalls);
}

int main(int argc, char** argv) {
    (void)argc;
    (void)argv;
    UNITY_BEGIN();
    RUN_TEST(test_stop_from_active_state_applies_safety_and_confirms_once);
    RUN_TEST(test_stop_from_idle_reapplies_safety_without_extra_confirmation);
    RUN_TEST(test_ten_stops_from_idle_reapply_safety_without_confirmation_noise);
    return UNITY_END();
}
