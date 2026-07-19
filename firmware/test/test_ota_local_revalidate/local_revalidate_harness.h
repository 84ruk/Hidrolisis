/**
 * Harness solo de test (T043) — contrato de revalidación local pre-Update.begin.
 *
 * Modela el seam que T044 cableará en OtaManager: derive → Idle? begin : skipped.
 * No enlaza OtaManager / MQTT / Update real.
 */
#pragma once

#include <cstring>

#include "../../src/ota/OtaEligibility.h"

struct FakeUpdater {
  int beginCalls = 0;

  void begin() { ++beginCalls; }

  void reset() { beginCalls = 0; }
};

struct FakeStatusSink {
  bool published = false;
  char status[32] = {};
  char detail[64] = {};

  void reset() {
    published = false;
    status[0] = '\0';
    detail[0] = '\0';
  }

  void publish(const char* wireStatus, const char* wireDetail) {
    published = true;
    std::strncpy(status, wireStatus ? wireStatus : "", sizeof(status) - 1);
    status[sizeof(status) - 1] = '\0';
    std::strncpy(detail, wireDetail ? wireDetail : "", sizeof(detail) - 1);
    detail[sizeof(detail) - 1] = '\0';
  }
};

/**
 * Punto exacto “inmediatamente antes de Update.begin”.
 * Idle → fake begin() una vez. Otro valor → no begin; status "skipped" + razón primaria.
 */
inline void runPreUpdateBeginRevalidate(
    const OtaEligibility::Inputs& inputs,
    FakeUpdater& updater,
    FakeStatusSink& sink,
    OtaEligibility::CommissioningPolicy policy =
        OtaEligibility::CommissioningPolicy::BlockCommissioning) {
  const OtaEligibility::Result result = OtaEligibility::derive(inputs, policy);

  if (result.value == OtaEligibility::Value::Idle) {
    updater.begin();
    return;
  }

  const char* primaryDetail = "edge_state_unknown";
  if (result.reasonCount > 0) {
    // Orden congelado T040a: commissioning precede a edge_state_active en reasons[0].
    primaryDetail = OtaEligibility::reasonWire(result.reasons[0]);
  }
  sink.publish("skipped", primaryDetail);
}
