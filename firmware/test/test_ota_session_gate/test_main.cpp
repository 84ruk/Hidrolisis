/**
 * 023 T049 — Sesión OTA + ingress pump + START→skip→STOP→reset.
 */
#include <unity.h>
#include <cstring>

#include "../../src/ota/OtaSessionGate.h"
#include "../../src/ota/OtaMqttPumpIngress.h"
#include "../../src/ota/OtaEligibility.h"
#include "../test_ota_local_revalidate/local_revalidate_harness.h"

// ── Session gate ─────────────────────────────────────────────────────────────

void test_second_trigger_cannot_enter_or_alter_session() {
  ota_session::Gate gate;
  TEST_ASSERT_TRUE(gate.tryEnter());
  TEST_ASSERT_TRUE(gate.inProgress());
  // Segundo trigger: no adquiere, no altera (sigue inProgress del primero).
  TEST_ASSERT_FALSE(gate.tryEnter());
  TEST_ASSERT_TRUE(gate.inProgress());
  gate.exit();
  TEST_ASSERT_FALSE(gate.inProgress());
}

void test_scoped_enter_releases_on_skip_error_return() {
  ota_session::Gate gate;
  TEST_ASSERT_TRUE(gate.tryEnter());
  bool skipped = false;
  {
    ota_session::ScopedEnter hold(gate);
    // Simula gate local skip / error dentro de downloadAndApply.
    skipped = true;
    TEST_ASSERT_TRUE(gate.inProgress());
    TEST_ASSERT_FALSE(gate.tryEnter());  // 2º trigger aún bloqueado
  }
  TEST_ASSERT_TRUE(skipped);
  // Liberación en todos los retornos de scope (skip/error/ok).
  TEST_ASSERT_FALSE(gate.inProgress());
  TEST_ASSERT_TRUE(gate.tryEnter());  // reset: nueva sesión posible
  gate.exit();
}

void test_session_reset_after_error_allows_new_download() {
  ota_session::Gate gate;
  {
    TEST_ASSERT_TRUE(gate.tryEnter());
    ota_session::ScopedEnter hold(gate);
    // error path — no Update.begin; sesión debe liberarse al salir
  }
  TEST_ASSERT_FALSE(gate.inProgress());
  TEST_ASSERT_TRUE(gate.tryEnter());
  gate.exit();
}

// ── Ingress: qué procesa pumpMqtt ────────────────────────────────────────────

void test_pump_allows_only_command() {
  using K = ota_mqtt_pump::TopicKind;
  TEST_ASSERT_TRUE(ota_mqtt_pump::allowDuringOtaPump(K::Command));
  TEST_ASSERT_FALSE(ota_mqtt_pump::allowDuringOtaPump(K::Config));
  TEST_ASSERT_FALSE(ota_mqtt_pump::allowDuringOtaPump(K::Credentials));
  TEST_ASSERT_FALSE(ota_mqtt_pump::allowDuringOtaPump(K::OtaTrigger));
  TEST_ASSERT_FALSE(ota_mqtt_pump::allowDuringOtaPump(K::Other));
}

void test_pump_drops_ota_trigger_no_recursive_handler() {
  // Contrato: OtaTrigger no permitido → mqttCallback no llama handleOta.
  TEST_ASSERT_FALSE(
      ota_mqtt_pump::allowDuringOtaPump(ota_mqtt_pump::TopicKind::OtaTrigger));
}

void test_pump_drops_config_cannot_mutate_eligibility_policy() {
  // sensorMode llega por config; al ignorarlo, commissioning no cambia mid-OTA.
  TEST_ASSERT_FALSE(
      ota_mqtt_pump::allowDuringOtaPump(ota_mqtt_pump::TopicKind::Config));
}

// ── START → revalidate → skip; STOP → idle; sin Update.begin ─────────────────

struct FakeProcess {
  ReactorState state = ReactorState::IDLE;
  bool heaterOn = false;
  bool pumpActive = false;

  void applyCommand(const char* cmd) {
    if (std::strcmp(cmd, "START") == 0) {
      state = ReactorState::PRECHECK;
    } else if (std::strcmp(cmd, "STOP") == 0) {
      state = ReactorState::IDLE;
      heaterOn = false;
      pumpActive = false;
    }
  }
};

static OtaEligibility::Inputs inputsFrom(const FakeProcess& p, bool commissioning) {
  OtaEligibility::Inputs in;
  in.runtimeReady = true;
  in.state = p.state;
  in.heaterOn = p.heaterOn;
  in.pumpActive = p.pumpActive;
  in.commissioning = commissioning;
  return in;
}

void test_start_during_download_skips_before_update_begin() {
  FakeProcess proc;
  FakeUpdater updater;
  FakeStatusSink sink;
  ota_session::Gate gate;

  TEST_ASSERT_TRUE(gate.tryEnter());
  {
    ota_session::ScopedEnter hold(gate);

    // pumpMqtt permitiría command; START actualiza FSM antes del gate.
    TEST_ASSERT_TRUE(
        ota_mqtt_pump::allowDuringOtaPump(ota_mqtt_pump::TopicKind::Command));
    proc.applyCommand("START");

    // Revalidación inmediata pre-Update.begin (mismo seam que OtaManager).
    runPreUpdateBeginRevalidate(
        inputsFrom(proc, /*commissioning=*/true), updater, sink,
        OtaEligibility::CommissioningPolicy::AllowCommissioningWhenOtherwiseIdle);

    TEST_ASSERT_EQUAL_INT(0, updater.beginCalls);
    TEST_ASSERT_TRUE(sink.published);
    TEST_ASSERT_EQUAL_STRING("skipped", sink.status);
    TEST_ASSERT_EQUAL_STRING("edge_state_active", sink.detail);
    // Segundo trigger aún no puede entrar.
    TEST_ASSERT_FALSE(gate.tryEnter());
  }
  TEST_ASSERT_FALSE(gate.inProgress());
}

void test_stop_after_skip_restores_idle_and_session_reset() {
  FakeProcess proc;
  FakeUpdater updater;
  FakeStatusSink sink;
  ota_session::Gate gate;

  TEST_ASSERT_TRUE(gate.tryEnter());
  {
    ota_session::ScopedEnter hold(gate);
    proc.applyCommand("START");
    runPreUpdateBeginRevalidate(
        inputsFrom(proc, true), updater, sink,
        OtaEligibility::CommissioningPolicy::AllowCommissioningWhenOtherwiseIdle);
    TEST_ASSERT_EQUAL_INT(0, updater.beginCalls);
  }
  // Sesión liberada tras skip.
  TEST_ASSERT_FALSE(gate.inProgress());

  proc.applyCommand("STOP");
  TEST_ASSERT_EQUAL(ReactorState::IDLE, proc.state);
  TEST_ASSERT_FALSE(proc.heaterOn);
  TEST_ASSERT_FALSE(proc.pumpActive);

  updater.reset();
  sink.reset();
  runPreUpdateBeginRevalidate(
      inputsFrom(proc, true), updater, sink,
      OtaEligibility::CommissioningPolicy::AllowCommissioningWhenOtherwiseIdle);
  // Tras STOP, piloto+commissioning+IDLE permite begin (camino permitido).
  TEST_ASSERT_EQUAL_INT(1, updater.beginCalls);
  TEST_ASSERT_FALSE(sink.published);

  // Nueva sesión OTA puede adquirirse.
  TEST_ASSERT_TRUE(gate.tryEnter());
  gate.exit();
}

void test_no_double_update_begin_across_pump_and_gate() {
  FakeUpdater updater;
  FakeStatusSink sink;
  FakeProcess proc;
  // pump no llama Update.begin; solo el gate idle lo haría.
  proc.applyCommand("START");
  runPreUpdateBeginRevalidate(
      inputsFrom(proc, true), updater, sink,
      OtaEligibility::CommissioningPolicy::AllowCommissioningWhenOtherwiseIdle);
  TEST_ASSERT_EQUAL_INT(0, updater.beginCalls);
}

void setUp() {}
void tearDown() {}

int main(int argc, char** argv) {
  UNITY_BEGIN();
  RUN_TEST(test_second_trigger_cannot_enter_or_alter_session);
  RUN_TEST(test_scoped_enter_releases_on_skip_error_return);
  RUN_TEST(test_session_reset_after_error_allows_new_download);
  RUN_TEST(test_pump_allows_only_command);
  RUN_TEST(test_pump_drops_ota_trigger_no_recursive_handler);
  RUN_TEST(test_pump_drops_config_cannot_mutate_eligibility_policy);
  RUN_TEST(test_start_during_download_skips_before_update_begin);
  RUN_TEST(test_stop_after_skip_restores_idle_and_session_reset);
  RUN_TEST(test_no_double_update_begin_across_pump_and_gate);
  return UNITY_END();
}
