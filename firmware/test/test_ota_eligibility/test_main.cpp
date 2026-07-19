/**
 * 023 T040a — matriz de derivación OtaEligibility (T014 §6 / T040.2).
 * Solo función pura; sin MQTT/GPIO/Update/Prisma.
 */
#include <unity.h>

#include "../../src/ota/OtaEligibility.h"

static void assertIdle(const OtaEligibility::Result& r) {
  TEST_ASSERT_EQUAL_UINT8(static_cast<uint8_t>(OtaEligibility::Value::Idle),
                          static_cast<uint8_t>(r.value));
  TEST_ASSERT_EQUAL_UINT8(0, r.reasonCount);
}

static void assertSingleReason(const OtaEligibility::Result& r,
                               OtaEligibility::Value value,
                               OtaEligibility::ReasonCode reason) {
  TEST_ASSERT_EQUAL_UINT8(static_cast<uint8_t>(value),
                          static_cast<uint8_t>(r.value));
  TEST_ASSERT_EQUAL_UINT8(1, r.reasonCount);
  TEST_ASSERT_EQUAL_UINT8(static_cast<uint8_t>(reason),
                          static_cast<uint8_t>(r.reasons[0]));
}

static void assertBothReasons(const OtaEligibility::Result& r) {
  TEST_ASSERT_EQUAL_UINT8(static_cast<uint8_t>(OtaEligibility::Value::Active),
                          static_cast<uint8_t>(r.value));
  TEST_ASSERT_EQUAL_UINT8(2, r.reasonCount);
  TEST_ASSERT_EQUAL_UINT8(
      static_cast<uint8_t>(OtaEligibility::ReasonCode::CommissioningActive),
      static_cast<uint8_t>(r.reasons[0]));
  TEST_ASSERT_EQUAL_UINT8(
      static_cast<uint8_t>(OtaEligibility::ReasonCode::EdgeStateActive),
      static_cast<uint8_t>(r.reasons[1]));
}

void test_not_runtime_ready_is_unknown() {
  OtaEligibility::Inputs in;
  in.runtimeReady = false;
  in.state = ReactorState::IDLE;
  const auto r = OtaEligibility::derive(in);
  assertSingleReason(r, OtaEligibility::Value::Unknown,
                     OtaEligibility::ReasonCode::EdgeStateUnknown);
}

void test_unknown_enum_never_idle() {
  OtaEligibility::Inputs in;
  in.runtimeReady = true;
  in.state = static_cast<ReactorState>(255);
  in.heaterOn = false;
  in.pumpActive = false;
  in.commissioning = false;
  const auto r = OtaEligibility::derive(in);
  assertSingleReason(r, OtaEligibility::Value::Unknown,
                     OtaEligibility::ReasonCode::EdgeStateUnknown);
  TEST_ASSERT_FALSE(OtaEligibility::isKnownReactorState(in.state));
}

void test_idle_clean_is_idle() {
  OtaEligibility::Inputs in;
  in.runtimeReady = true;
  in.state = ReactorState::IDLE;
  const auto r = OtaEligibility::derive(in);
  assertIdle(r);
}

void test_complete_clean_is_idle() {
  OtaEligibility::Inputs in;
  in.runtimeReady = true;
  in.state = ReactorState::COMPLETE;
  const auto r = OtaEligibility::derive(in);
  assertIdle(r);
}

void test_complete_with_heater_is_active() {
  OtaEligibility::Inputs in;
  in.runtimeReady = true;
  in.state = ReactorState::COMPLETE;
  in.heaterOn = true;
  const auto r = OtaEligibility::derive(in);
  assertSingleReason(r, OtaEligibility::Value::Active,
                     OtaEligibility::ReasonCode::EdgeStateActive);
}

void test_complete_with_pump_is_active() {
  OtaEligibility::Inputs in;
  in.runtimeReady = true;
  in.state = ReactorState::COMPLETE;
  in.pumpActive = true;
  const auto r = OtaEligibility::derive(in);
  assertSingleReason(r, OtaEligibility::Value::Active,
                     OtaEligibility::ReasonCode::EdgeStateActive);
}

void test_precheck_is_active() {
  OtaEligibility::Inputs in;
  in.runtimeReady = true;
  in.state = ReactorState::PRECHECK;
  const auto r = OtaEligibility::derive(in);
  assertSingleReason(r, OtaEligibility::Value::Active,
                     OtaEligibility::ReasonCode::EdgeStateActive);
}

void test_preheat_is_active() {
  OtaEligibility::Inputs in;
  in.runtimeReady = true;
  in.state = ReactorState::PREHEAT;
  const auto r = OtaEligibility::derive(in);
  assertSingleReason(r, OtaEligibility::Value::Active,
                     OtaEligibility::ReasonCode::EdgeStateActive);
}

void test_stabilize_is_active() {
  OtaEligibility::Inputs in;
  in.runtimeReady = true;
  in.state = ReactorState::STABILIZE;
  const auto r = OtaEligibility::derive(in);
  assertSingleReason(r, OtaEligibility::Value::Active,
                     OtaEligibility::ReasonCode::EdgeStateActive);
}

void test_reaction_is_active() {
  OtaEligibility::Inputs in;
  in.runtimeReady = true;
  in.state = ReactorState::REACTION;
  const auto r = OtaEligibility::derive(in);
  assertSingleReason(r, OtaEligibility::Value::Active,
                     OtaEligibility::ReasonCode::EdgeStateActive);
}

void test_inactivation_is_active() {
  OtaEligibility::Inputs in;
  in.runtimeReady = true;
  in.state = ReactorState::INACTIVATION;
  const auto r = OtaEligibility::derive(in);
  assertSingleReason(r, OtaEligibility::Value::Active,
                     OtaEligibility::ReasonCode::EdgeStateActive);
}

void test_heater_on_overrides_idle_fsm() {
  OtaEligibility::Inputs in;
  in.runtimeReady = true;
  in.state = ReactorState::IDLE;
  in.heaterOn = true;
  const auto r = OtaEligibility::derive(in);
  assertSingleReason(r, OtaEligibility::Value::Active,
                     OtaEligibility::ReasonCode::EdgeStateActive);
}

void test_pump_active_overrides_idle_fsm() {
  OtaEligibility::Inputs in;
  in.runtimeReady = true;
  in.state = ReactorState::IDLE;
  in.pumpActive = true;
  const auto r = OtaEligibility::derive(in);
  assertSingleReason(r, OtaEligibility::Value::Active,
                     OtaEligibility::ReasonCode::EdgeStateActive);
}

void test_commissioning_idle_only_commissioning_reason() {
  OtaEligibility::Inputs in;
  in.runtimeReady = true;
  in.state = ReactorState::IDLE;
  in.commissioning = true;
  const auto r = OtaEligibility::derive(in);
  assertSingleReason(r, OtaEligibility::Value::Active,
                     OtaEligibility::ReasonCode::CommissioningActive);
}

void test_commissioning_complete_only_commissioning_reason() {
  OtaEligibility::Inputs in;
  in.runtimeReady = true;
  in.state = ReactorState::COMPLETE;
  in.commissioning = true;
  const auto r = OtaEligibility::derive(in);
  assertSingleReason(r, OtaEligibility::Value::Active,
                     OtaEligibility::ReasonCode::CommissioningActive);
}

void test_commissioning_plus_precheck_both_reasons() {
  OtaEligibility::Inputs in;
  in.runtimeReady = true;
  in.state = ReactorState::PRECHECK;
  in.commissioning = true;
  const auto r = OtaEligibility::derive(in);
  assertBothReasons(r);
}

void test_commissioning_plus_heater_both_reasons() {
  OtaEligibility::Inputs in;
  in.runtimeReady = true;
  in.state = ReactorState::IDLE;
  in.heaterOn = true;
  in.commissioning = true;
  const auto r = OtaEligibility::derive(in);
  assertBothReasons(r);
}

void test_commissioning_plus_reaction_both_reasons() {
  OtaEligibility::Inputs in;
  in.runtimeReady = true;
  in.state = ReactorState::REACTION;
  in.commissioning = true;
  const auto r = OtaEligibility::derive(in);
  assertBothReasons(r);
}

void test_reason_wire_literals() {
  TEST_ASSERT_EQUAL_STRING(
      "edge_state_active",
      OtaEligibility::reasonWire(OtaEligibility::ReasonCode::EdgeStateActive));
  TEST_ASSERT_EQUAL_STRING(
      "edge_state_unknown",
      OtaEligibility::reasonWire(OtaEligibility::ReasonCode::EdgeStateUnknown));
  TEST_ASSERT_EQUAL_STRING(
      "commissioning_active",
      OtaEligibility::reasonWire(
          OtaEligibility::ReasonCode::CommissioningActive));
}

// ─── T048: AllowCommissioningWhenOtherwiseIdle ─────────────────────────────

static OtaEligibility::Inputs commissioningOtherwiseIdle() {
  OtaEligibility::Inputs in;
  in.runtimeReady = true;
  in.state = ReactorState::IDLE;
  in.heaterOn = false;
  in.pumpActive = false;
  in.commissioning = true;
  return in;
}

void test_t048_normal_commissioning_idle_still_active() {
  const auto in = commissioningOtherwiseIdle();
  const auto r = OtaEligibility::derive(
      in, OtaEligibility::CommissioningPolicy::BlockCommissioning);
  assertSingleReason(r, OtaEligibility::Value::Active,
                     OtaEligibility::ReasonCode::CommissioningActive);
}

void test_t048_pilot_commissioning_idle_is_idle() {
  const auto in = commissioningOtherwiseIdle();
  const auto r = OtaEligibility::derive(
      in, OtaEligibility::CommissioningPolicy::AllowCommissioningWhenOtherwiseIdle);
  assertIdle(r);
  TEST_ASSERT_TRUE(in.commissioning);  // señal no se oculta
}

void test_t048_pilot_commissioning_complete_is_idle() {
  auto in = commissioningOtherwiseIdle();
  in.state = ReactorState::COMPLETE;
  const auto r = OtaEligibility::derive(
      in, OtaEligibility::CommissioningPolicy::AllowCommissioningWhenOtherwiseIdle);
  assertIdle(r);
}

void test_t048_pilot_commissioning_preheat_never_idle() {
  auto in = commissioningOtherwiseIdle();
  in.state = ReactorState::PREHEAT;
  const auto r = OtaEligibility::derive(
      in, OtaEligibility::CommissioningPolicy::AllowCommissioningWhenOtherwiseIdle);
  assertSingleReason(r, OtaEligibility::Value::Active,
                     OtaEligibility::ReasonCode::EdgeStateActive);
}

void test_t048_pilot_commissioning_heater_never_idle() {
  auto in = commissioningOtherwiseIdle();
  in.heaterOn = true;
  const auto r = OtaEligibility::derive(
      in, OtaEligibility::CommissioningPolicy::AllowCommissioningWhenOtherwiseIdle);
  assertSingleReason(r, OtaEligibility::Value::Active,
                     OtaEligibility::ReasonCode::EdgeStateActive);
}

void test_t048_pilot_commissioning_pump_never_idle() {
  auto in = commissioningOtherwiseIdle();
  in.pumpActive = true;
  const auto r = OtaEligibility::derive(
      in, OtaEligibility::CommissioningPolicy::AllowCommissioningWhenOtherwiseIdle);
  assertSingleReason(r, OtaEligibility::Value::Active,
                     OtaEligibility::ReasonCode::EdgeStateActive);
}

void test_t048_pilot_runtime_invalid_never_idle() {
  auto in = commissioningOtherwiseIdle();
  in.runtimeReady = false;
  const auto r = OtaEligibility::derive(
      in, OtaEligibility::CommissioningPolicy::AllowCommissioningWhenOtherwiseIdle);
  assertSingleReason(r, OtaEligibility::Value::Unknown,
                     OtaEligibility::ReasonCode::EdgeStateUnknown);
}

void test_t048_pilot_unknown_state_never_idle() {
  auto in = commissioningOtherwiseIdle();
  in.state = static_cast<ReactorState>(255);
  const auto r = OtaEligibility::derive(
      in, OtaEligibility::CommissioningPolicy::AllowCommissioningWhenOtherwiseIdle);
  assertSingleReason(r, OtaEligibility::Value::Unknown,
                     OtaEligibility::ReasonCode::EdgeStateUnknown);
}

int main(int argc, char** argv) {
  (void)argc;
  (void)argv;
  UNITY_BEGIN();
  RUN_TEST(test_not_runtime_ready_is_unknown);
  RUN_TEST(test_unknown_enum_never_idle);
  RUN_TEST(test_idle_clean_is_idle);
  RUN_TEST(test_complete_clean_is_idle);
  RUN_TEST(test_complete_with_heater_is_active);
  RUN_TEST(test_complete_with_pump_is_active);
  RUN_TEST(test_precheck_is_active);
  RUN_TEST(test_preheat_is_active);
  RUN_TEST(test_stabilize_is_active);
  RUN_TEST(test_reaction_is_active);
  RUN_TEST(test_inactivation_is_active);
  RUN_TEST(test_heater_on_overrides_idle_fsm);
  RUN_TEST(test_pump_active_overrides_idle_fsm);
  RUN_TEST(test_commissioning_idle_only_commissioning_reason);
  RUN_TEST(test_commissioning_complete_only_commissioning_reason);
  RUN_TEST(test_commissioning_plus_precheck_both_reasons);
  RUN_TEST(test_commissioning_plus_heater_both_reasons);
  RUN_TEST(test_commissioning_plus_reaction_both_reasons);
  RUN_TEST(test_reason_wire_literals);
  RUN_TEST(test_t048_normal_commissioning_idle_still_active);
  RUN_TEST(test_t048_pilot_commissioning_idle_is_idle);
  RUN_TEST(test_t048_pilot_commissioning_complete_is_idle);
  RUN_TEST(test_t048_pilot_commissioning_preheat_never_idle);
  RUN_TEST(test_t048_pilot_commissioning_heater_never_idle);
  RUN_TEST(test_t048_pilot_commissioning_pump_never_idle);
  RUN_TEST(test_t048_pilot_runtime_invalid_never_idle);
  RUN_TEST(test_t048_pilot_unknown_state_never_idle);
  return UNITY_END();
}
