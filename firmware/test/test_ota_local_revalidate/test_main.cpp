/**
 * 023 T043 — Tests native: contrato de revalidación local pre-Update.begin.
 *
 * Wire firmware: status "skipped" (backend mapea a GATE_SKIPPED).
 * No enlaza OtaManager; el harness es el seam de contrato para T044.
 */
#include <unity.h>

#include "local_revalidate_harness.h"

static FakeUpdater g_updater;
static FakeStatusSink g_sink;

static void resetHarness() {
  g_updater.reset();
  g_sink.reset();
}

static OtaEligibility::Inputs cleanIdle() {
  OtaEligibility::Inputs in;
  in.runtimeReady = true;
  in.state = ReactorState::IDLE;
  in.heaterOn = false;
  in.pumpActive = false;
  in.commissioning = false;
  return in;
}

static void assertAllowOnce() {
  TEST_ASSERT_EQUAL_INT(1, g_updater.beginCalls);
  TEST_ASSERT_FALSE(g_sink.published);
}

static void assertSkipped(const char* expectedDetail) {
  TEST_ASSERT_EQUAL_INT(0, g_updater.beginCalls);
  TEST_ASSERT_TRUE(g_sink.published);
  TEST_ASSERT_EQUAL_STRING("skipped", g_sink.status);
  TEST_ASSERT_EQUAL_STRING(expectedDetail, g_sink.detail);
}

void test_idle_clean_allows_begin() {
  resetHarness();
  runPreUpdateBeginRevalidate(cleanIdle(), g_updater, g_sink);
  assertAllowOnce();
}

void test_complete_clean_allows_begin() {
  resetHarness();
  OtaEligibility::Inputs in = cleanIdle();
  in.state = ReactorState::COMPLETE;
  runPreUpdateBeginRevalidate(in, g_updater, g_sink);
  assertAllowOnce();
}

void test_preheat_skips_edge_state_active() {
  resetHarness();
  OtaEligibility::Inputs in = cleanIdle();
  in.state = ReactorState::PREHEAT;
  runPreUpdateBeginRevalidate(in, g_updater, g_sink);
  assertSkipped("edge_state_active");
}

void test_reaction_skips_edge_state_active() {
  resetHarness();
  OtaEligibility::Inputs in = cleanIdle();
  in.state = ReactorState::REACTION;
  runPreUpdateBeginRevalidate(in, g_updater, g_sink);
  assertSkipped("edge_state_active");
}

void test_idle_heater_on_skips_edge_state_active() {
  resetHarness();
  OtaEligibility::Inputs in = cleanIdle();
  in.heaterOn = true;
  runPreUpdateBeginRevalidate(in, g_updater, g_sink);
  assertSkipped("edge_state_active");
}

void test_idle_pump_active_skips_edge_state_active() {
  resetHarness();
  OtaEligibility::Inputs in = cleanIdle();
  in.pumpActive = true;
  runPreUpdateBeginRevalidate(in, g_updater, g_sink);
  assertSkipped("edge_state_active");
}

void test_runtime_not_ready_skips_edge_state_unknown() {
  resetHarness();
  OtaEligibility::Inputs in = cleanIdle();
  in.runtimeReady = false;
  runPreUpdateBeginRevalidate(in, g_updater, g_sink);
  assertSkipped("edge_state_unknown");
}

void test_invalid_enum_skips_edge_state_unknown() {
  resetHarness();
  OtaEligibility::Inputs in = cleanIdle();
  in.state = static_cast<ReactorState>(255);
  runPreUpdateBeginRevalidate(in, g_updater, g_sink);
  assertSkipped("edge_state_unknown");
}

void test_commissioning_idle_skips_commissioning_active() {
  resetHarness();
  OtaEligibility::Inputs in = cleanIdle();
  in.commissioning = true;
  runPreUpdateBeginRevalidate(in, g_updater, g_sink);
  assertSkipped("commissioning_active");
}

void test_commissioning_plus_process_primary_is_commissioning_active() {
  resetHarness();
  OtaEligibility::Inputs in = cleanIdle();
  in.commissioning = true;
  in.state = ReactorState::REACTION;
  runPreUpdateBeginRevalidate(in, g_updater, g_sink);
  // T040a: reasons[0]=commissioning_active, reasons[1]=edge_state_active
  assertSkipped("commissioning_active");
}

void test_t048_pilot_commissioning_idle_allows_begin() {
  resetHarness();
  OtaEligibility::Inputs in = cleanIdle();
  in.commissioning = true;
  runPreUpdateBeginRevalidate(
      in, g_updater, g_sink,
      OtaEligibility::CommissioningPolicy::AllowCommissioningWhenOtherwiseIdle);
  assertAllowOnce();
}

void test_t048_pilot_commissioning_preheat_skips() {
  resetHarness();
  OtaEligibility::Inputs in = cleanIdle();
  in.commissioning = true;
  in.state = ReactorState::PREHEAT;
  runPreUpdateBeginRevalidate(
      in, g_updater, g_sink,
      OtaEligibility::CommissioningPolicy::AllowCommissioningWhenOtherwiseIdle);
  assertSkipped("commissioning_active");
}

void test_t048_pilot_commissioning_heater_skips() {
  resetHarness();
  OtaEligibility::Inputs in = cleanIdle();
  in.commissioning = true;
  in.heaterOn = true;
  runPreUpdateBeginRevalidate(
      in, g_updater, g_sink,
      OtaEligibility::CommissioningPolicy::AllowCommissioningWhenOtherwiseIdle);
  assertSkipped("commissioning_active");
}

void test_t048_pilot_runtime_not_ready_skips() {
  resetHarness();
  OtaEligibility::Inputs in = cleanIdle();
  in.commissioning = true;
  in.runtimeReady = false;
  runPreUpdateBeginRevalidate(
      in, g_updater, g_sink,
      OtaEligibility::CommissioningPolicy::AllowCommissioningWhenOtherwiseIdle);
  assertSkipped("edge_state_unknown");
}

void test_toctou_idle_context_but_pre_begin_inputs_active() {
  // (a) instante inicial idle demostrado por derive; (b) pre-begin ya active.
  resetHarness();

  OtaEligibility::Inputs initialInputs;
  initialInputs.runtimeReady = true;
  initialInputs.state = ReactorState::IDLE;
  initialInputs.heaterOn = false;
  initialInputs.pumpActive = false;
  initialInputs.commissioning = false;

  const OtaEligibility::Result initial =
      OtaEligibility::derive(initialInputs);
  TEST_ASSERT_EQUAL_UINT8(
      static_cast<uint8_t>(OtaEligibility::Value::Idle),
      static_cast<uint8_t>(initial.value));
  TEST_ASSERT_EQUAL_UINT8(0, initial.reasonCount);

  OtaEligibility::Inputs preBeginInputs = initialInputs;
  preBeginInputs.state = ReactorState::PREHEAT;

  runPreUpdateBeginRevalidate(preBeginInputs, g_updater, g_sink);
  assertSkipped("edge_state_active");
}

int main(int argc, char** argv) {
  (void)argc;
  (void)argv;
  UNITY_BEGIN();
  RUN_TEST(test_idle_clean_allows_begin);
  RUN_TEST(test_complete_clean_allows_begin);
  RUN_TEST(test_preheat_skips_edge_state_active);
  RUN_TEST(test_reaction_skips_edge_state_active);
  RUN_TEST(test_idle_heater_on_skips_edge_state_active);
  RUN_TEST(test_idle_pump_active_skips_edge_state_active);
  RUN_TEST(test_runtime_not_ready_skips_edge_state_unknown);
  RUN_TEST(test_invalid_enum_skips_edge_state_unknown);
  RUN_TEST(test_commissioning_idle_skips_commissioning_active);
  RUN_TEST(test_commissioning_plus_process_primary_is_commissioning_active);
  RUN_TEST(test_t048_pilot_commissioning_idle_allows_begin);
  RUN_TEST(test_t048_pilot_commissioning_preheat_skips);
  RUN_TEST(test_t048_pilot_commissioning_heater_skips);
  RUN_TEST(test_t048_pilot_runtime_not_ready_skips);
  RUN_TEST(test_toctou_idle_context_but_pre_begin_inputs_active);
  return UNITY_END();
}
