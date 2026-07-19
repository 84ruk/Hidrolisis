/**
 * 023 T046 — Contrato heartbeat otaEligibility / otaEligibilityReasons.
 * Native: collector + serialize (sin MQTT/WiFi).
 */
#include <unity.h>
#include <cstring>

#include "../../src/ota/OtaEligibilitySignals.h"
#include "../../src/actuators/Heater.h"
#include "../../src/actuators/Heater.cpp"
#include "../../src/actuators/DosingPump.h"
#include "../../src/actuators/DosingPump.cpp"
#include "../../src/state_machine/ReactorFSM.h"
#include "../../src/state_machine/ReactorFSM.cpp"

_SerialStub Serial;

void setUp() { gpio_mock_reset(); }
void tearDown() {}

static bool payloadHas(const char* json, const char* needle) {
  return std::strstr(json, needle) != nullptr;
}

static void fillFromResult(const OtaEligibility::Result& r,
                           char* buf,
                           size_t cap,
                           size_t* len) {
  const char* eligibility = OtaEligibility::valueWire(r.value);
  const char* reasons[OtaEligibility::kMaxReasons] = {};
  for (uint8_t i = 0; i < r.reasonCount; ++i) {
    reasons[i] = OtaEligibility::reasonWire(r.reasons[i]);
  }
  TEST_ASSERT_TRUE(OtaEligibility::fillHeartbeatJson(
      buf, cap, len, "reactor-t046", "2026-07-19T21:00:00.000Z", "1.0.3",
      120000u, 42u, 7, "192.168.1.10", "AA:BB:CC:DD:EE:FF", eligibility,
      reasons, r.reasonCount));
}

void test_idle_serializes_empty_reasons() {
  Heater heater(static_cast<uint8_t>(HEATER_PIN));
  DosingPump pump(static_cast<uint8_t>(PUMP_STEP_PIN));
  ReactorFSM fsm(heater, pump);
  heater.begin();
  pump.begin();

  const auto in =
      OtaEligibility::collectInputs(&fsm, &heater, &pump, true);
  const auto r = OtaEligibility::derive(in);
  TEST_ASSERT_EQUAL_UINT8(static_cast<uint8_t>(OtaEligibility::Value::Idle),
                          static_cast<uint8_t>(r.value));

  char buf[OtaEligibility::kHeartbeatJsonCapacity];
  size_t len = 0;
  fillFromResult(r, buf, sizeof(buf), &len);

  TEST_ASSERT_TRUE(payloadHas(buf, "\"otaEligibility\":\"idle\""));
  TEST_ASSERT_TRUE(payloadHas(buf, "\"otaEligibilityReasons\":[]"));
  TEST_ASSERT_TRUE(payloadHas(buf, "\"deviceId\":\"reactor-t046\""));
  TEST_ASSERT_TRUE(payloadHas(buf, "\"firmwareVersion\":\"1.0.3\""));
  TEST_ASSERT_TRUE(payloadHas(buf, "\"freeHeapBytes\":120000"));
  TEST_ASSERT_TRUE(payloadHas(buf, "\"uptimeSeconds\":42"));
  TEST_ASSERT_TRUE(payloadHas(buf, "\"configVersion\":7"));
  TEST_ASSERT_TRUE(payloadHas(buf, "\"ipAddress\":\"192.168.1.10\""));
  TEST_ASSERT_TRUE(payloadHas(buf, "\"macAddress\":\"AA:BB:CC:DD:EE:FF\""));
  TEST_ASSERT_FALSE(payloadHas(buf, "receivedAt"));
  TEST_ASSERT_EQUAL_UINT(len, std::strlen(buf));
}

void test_active_serializes_stable_reason() {
  Heater heater(static_cast<uint8_t>(HEATER_PIN));
  DosingPump pump(static_cast<uint8_t>(PUMP_STEP_PIN));
  ReactorFSM fsm(heater, pump);
  heater.begin();
  pump.begin();
  // START-like: entrar PREHEAT sin MQTT — fsm.begin
  RecipeParams recipe;
  fsm.begin(recipe);
  // Advance past PRECHECK
  for (int i = 0; i < 5; ++i) {
    fsm.update(25.0f, 7.0f, false);
  }

  const auto in =
      OtaEligibility::collectInputs(&fsm, &heater, &pump, true);
  const auto r = OtaEligibility::derive(in);
  TEST_ASSERT_EQUAL_UINT8(static_cast<uint8_t>(OtaEligibility::Value::Active),
                          static_cast<uint8_t>(r.value));

  char buf[OtaEligibility::kHeartbeatJsonCapacity];
  size_t len = 0;
  fillFromResult(r, buf, sizeof(buf), &len);
  TEST_ASSERT_TRUE(payloadHas(buf, "\"otaEligibility\":\"active\""));
  TEST_ASSERT_TRUE(payloadHas(buf, "\"edge_state_active\""));
  TEST_ASSERT_FALSE(payloadHas(buf, "\"otaEligibilityReasons\":[]"));
}

void test_commissioning_primary_reason() {
  Heater heater(static_cast<uint8_t>(HEATER_PIN));
  DosingPump pump(static_cast<uint8_t>(PUMP_STEP_PIN));
  ReactorFSM fsm(heater, pump);
  fsm.setSensorMode(SensorMode::Commissioning);
  heater.begin();
  pump.begin();
  RecipeParams recipe;
  fsm.begin(recipe);
  for (int i = 0; i < 5; ++i) {
    fsm.update(25.0f, 7.0f, false);
  }

  const auto in =
      OtaEligibility::collectInputs(&fsm, &heater, &pump, true);
  const auto r = OtaEligibility::derive(in);  // default BlockCommissioning
  TEST_ASSERT_EQUAL_UINT8(static_cast<uint8_t>(OtaEligibility::Value::Active),
                          static_cast<uint8_t>(r.value));
  TEST_ASSERT_TRUE(r.reasonCount >= 1);
  TEST_ASSERT_EQUAL_STRING(
      "commissioning_active",
      OtaEligibility::reasonWire(r.reasons[0]));

  char buf[OtaEligibility::kHeartbeatJsonCapacity];
  size_t len = 0;
  fillFromResult(r, buf, sizeof(buf), &len);
  // Primera razón en el array JSON
  TEST_ASSERT_TRUE(payloadHas(
      buf, "\"otaEligibilityReasons\":[\"commissioning_active\""));
}

void test_t048_pilot_commissioning_idle_hb_matches_revalidate() {
  // HB path (serialize) y gate path (derive) deben coincidir bajo Allow…
  Heater heater(static_cast<uint8_t>(HEATER_PIN));
  DosingPump pump(static_cast<uint8_t>(PUMP_STEP_PIN));
  ReactorFSM fsm(heater, pump);
  fsm.setSensorMode(SensorMode::Commissioning);
  heater.begin();
  pump.begin();

  const auto in =
      OtaEligibility::collectInputs(&fsm, &heater, &pump, true);
  TEST_ASSERT_TRUE(in.commissioning);
  TEST_ASSERT_EQUAL_INT(static_cast<int>(ReactorState::IDLE),
                        static_cast<int>(in.state));

  const auto policy =
      OtaEligibility::CommissioningPolicy::AllowCommissioningWhenOtherwiseIdle;
  const auto rHb = OtaEligibility::derive(in, policy);
  const auto rGate = OtaEligibility::derive(in, policy);
  TEST_ASSERT_EQUAL_UINT8(static_cast<uint8_t>(rHb.value),
                          static_cast<uint8_t>(rGate.value));
  TEST_ASSERT_EQUAL_UINT8(static_cast<uint8_t>(OtaEligibility::Value::Idle),
                          static_cast<uint8_t>(rHb.value));
  TEST_ASSERT_EQUAL_UINT8(0, rHb.reasonCount);

  char buf[OtaEligibility::kHeartbeatJsonCapacity];
  size_t len = 0;
  fillFromResult(rHb, buf, sizeof(buf), &len);
  TEST_ASSERT_TRUE(payloadHas(buf, "\"otaEligibility\":\"idle\""));
  TEST_ASSERT_TRUE(payloadHas(buf, "\"otaEligibilityReasons\":[]"));
}

void test_t048_normal_commissioning_idle_hb_active() {
  Heater heater(static_cast<uint8_t>(HEATER_PIN));
  DosingPump pump(static_cast<uint8_t>(PUMP_STEP_PIN));
  ReactorFSM fsm(heater, pump);
  fsm.setSensorMode(SensorMode::Commissioning);
  heater.begin();
  pump.begin();

  const auto in =
      OtaEligibility::collectInputs(&fsm, &heater, &pump, true);
  const auto r = OtaEligibility::derive(
      in, OtaEligibility::CommissioningPolicy::BlockCommissioning);
  TEST_ASSERT_EQUAL_UINT8(static_cast<uint8_t>(OtaEligibility::Value::Active),
                          static_cast<uint8_t>(r.value));

  char buf[OtaEligibility::kHeartbeatJsonCapacity];
  size_t len = 0;
  fillFromResult(r, buf, sizeof(buf), &len);
  TEST_ASSERT_TRUE(payloadHas(buf, "\"otaEligibility\":\"active\""));
  TEST_ASSERT_TRUE(payloadHas(buf, "commissioning_active"));
}

void test_null_sources_fail_closed_unknown() {
  const auto in =
      OtaEligibility::collectInputs(nullptr, nullptr, nullptr, true);
  const auto r = OtaEligibility::derive(in);
  TEST_ASSERT_EQUAL_UINT8(
      static_cast<uint8_t>(OtaEligibility::Value::Unknown),
      static_cast<uint8_t>(r.value));
  TEST_ASSERT_EQUAL_STRING(
      "edge_state_unknown",
      OtaEligibility::reasonWire(r.reasons[0]));

  char buf[OtaEligibility::kHeartbeatJsonCapacity];
  size_t len = 0;
  fillFromResult(r, buf, sizeof(buf), &len);
  TEST_ASSERT_TRUE(payloadHas(buf, "\"otaEligibility\":\"unknown\""));
  TEST_ASSERT_TRUE(
      payloadHas(buf, "\"otaEligibilityReasons\":[\"edge_state_unknown\"]"));
  TEST_ASSERT_FALSE(payloadHas(buf, "\"otaEligibility\":\"idle\""));
}

void test_runtime_not_ready_fail_closed_unknown() {
  Heater heater(static_cast<uint8_t>(HEATER_PIN));
  DosingPump pump(static_cast<uint8_t>(PUMP_STEP_PIN));
  ReactorFSM fsm(heater, pump);
  heater.begin();
  pump.begin();

  const auto in =
      OtaEligibility::collectInputs(&fsm, &heater, &pump, false);
  const auto r = OtaEligibility::derive(in);
  TEST_ASSERT_EQUAL_UINT8(
      static_cast<uint8_t>(OtaEligibility::Value::Unknown),
      static_cast<uint8_t>(r.value));

  char buf[OtaEligibility::kHeartbeatJsonCapacity];
  size_t len = 0;
  fillFromResult(r, buf, sizeof(buf), &len);
  TEST_ASSERT_TRUE(payloadHas(buf, "\"otaEligibility\":\"unknown\""));
  TEST_ASSERT_TRUE(
      payloadHas(buf, "\"otaEligibilityReasons\":[\"edge_state_unknown\"]"));
}

void test_max_payload_fits_without_truncation() {
  // Máximo razonable: deviceId/version/ip largos + 2 reasons
  const char* reasons[2] = {"commissioning_active", "edge_state_active"};
  char buf[OtaEligibility::kHeartbeatJsonCapacity];
  size_t len = 0;
  const char* longId =
      "reactor-device-with-a-quite-long-stable-identifier-001";
  const char* longFw = "1.2.3-build.20260719.signed.channel.stable";
  TEST_ASSERT_TRUE(OtaEligibility::fillHeartbeatJson(
      buf, sizeof(buf), &len, longId, "2026-07-19T21:00:00.123Z", longFw,
      999999u, 999999u, 9999, "255.255.255.255", "FF:FF:FF:FF:FF:FF", "active",
      reasons, 2));
  TEST_ASSERT_TRUE(len < OtaEligibility::kHeartbeatJsonCapacity);
  TEST_ASSERT_EQUAL_UINT(len, std::strlen(buf));
  TEST_ASSERT_TRUE(payloadHas(buf, "commissioning_active"));
  TEST_ASSERT_TRUE(payloadHas(buf, "edge_state_active"));

  // Capacidad antigua 384 debe fallar con payload máximo (justifica 512).
  char small[384];
  size_t smallLen = 0;
  const bool fit384 = OtaEligibility::fillHeartbeatJson(
      small, sizeof(small), &smallLen, longId, "2026-07-19T21:00:00.123Z",
      longFw, 999999u, 999999u, 9999, "255.255.255.255", "FF:FF:FF:FF:FF:FF",
      "active", reasons, 2);
  TEST_ASSERT_FALSE(fit384);
}

int main(int argc, char** argv) {
  (void)argc;
  (void)argv;
  UNITY_BEGIN();
  RUN_TEST(test_idle_serializes_empty_reasons);
  RUN_TEST(test_active_serializes_stable_reason);
  RUN_TEST(test_commissioning_primary_reason);
  RUN_TEST(test_t048_pilot_commissioning_idle_hb_matches_revalidate);
  RUN_TEST(test_t048_normal_commissioning_idle_hb_active);
  RUN_TEST(test_null_sources_fail_closed_unknown);
  RUN_TEST(test_runtime_not_ready_fail_closed_unknown);
  RUN_TEST(test_max_payload_fits_without_truncation);
  return UNITY_END();
}
