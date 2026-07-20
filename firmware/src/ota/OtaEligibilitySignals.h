/**
 * Señales de elegibilidad OTA (023 T046 / T048).
 * Collector compartido heartbeat + OtaManager — sin heap ni std::function.
 * La matriz permanece solo en OtaEligibility::derive.
 * Política de commissioning: compile-time (PILOT_SENSORLESS_OTA), no MQTT/NVS.
 */
#pragma once

#include "OtaEligibility.h"
#include "../actuators/Heater.h"
#include "../actuators/DosingPump.h"

#include <cstdio>
#include <cstring>

namespace OtaEligibility {

/** Wire string para Value (T014 / T042). */
inline const char* valueWire(Value v) {
  switch (v) {
    case Value::Idle:
      return "idle";
    case Value::Active:
      return "active";
    case Value::Unknown:
      return "unknown";
    default:
      return "unknown";
  }
}

/**
 * Política efectiva del build (T048).
 * Solo lab_ota_sensorless define PILOT_SENSORLESS_OTA=1.
 */
inline CommissioningPolicy compileTimeCommissioningPolicy() {
#if defined(PILOT_SENSORLESS_OTA) && (PILOT_SENSORLESS_OTA != 0)
  return CommissioningPolicy::AllowCommissioningWhenOtherwiseIdle;
#else
  return CommissioningPolicy::BlockCommissioning;
#endif
}

/**
 * Fuentes null o runtimeReady=false → Inputs con runtimeReady=false
 * (derive → unknown + edge_state_unknown). Nunca fuerza idle.
 * commissioning se reporta tal cual (no se oculta).
 */
inline Inputs collectInputs(ReactorFSM* fsm,
                            Heater* heater,
                            DosingPump* pump,
                            bool runtimeReady) {
  Inputs in;
  if (!runtimeReady || fsm == nullptr || heater == nullptr || pump == nullptr) {
    in.runtimeReady = false;
    return in;
  }
  in.runtimeReady = true;
  in.state = fsm->state();
  in.heaterOn = heater->isOn();
  in.pumpActive = pump->isActive();
  in.commissioning = (fsm->sensorMode() == SensorMode::Commissioning);
  return in;
}

/**
 * Collector + política del build — mismo resultado para HB (T046) y gate (T044).
 */
inline Result deriveFromSources(ReactorFSM* fsm,
                                Heater* heater,
                                DosingPump* pump,
                                bool runtimeReady) {
  return derive(collectInputs(fsm, heater, pump, runtimeReady),
                compileTimeCommissioningPolicy());
}

/** Capacidad recomendada para serialize heartbeat + elegibilidad (T046). */
static constexpr size_t kHeartbeatJsonCapacity = 512;

/**
 * Serializa el payload heartbeat completo (incl. OTA eligibility).
 * @return true si cupo en buf (NUL-terminated); false si truncaría.
 * @param outLen bytes escritos sin contar NUL (solo si return true).
 */
inline bool fillHeartbeatJson(char* buf,
                              size_t cap,
                              size_t* outLen,
                              const char* deviceId,
                              const char* timestamp,
                              const char* firmwareVersion,
                              uint32_t freeHeapBytes,
                              uint32_t uptimeSeconds,
                              int configVersion,
                              const char* ipAddress,
                              const char* macAddress,
                              const char* otaEligibility,
                              const char* const* reasons,
                              uint8_t reasonCount) {
  if (buf == nullptr || cap < 2 || outLen == nullptr) {
    return false;
  }
  if (deviceId == nullptr) deviceId = "";
  if (timestamp == nullptr) timestamp = "";
  if (firmwareVersion == nullptr) firmwareVersion = "";
  if (ipAddress == nullptr) ipAddress = "";
  if (macAddress == nullptr) macAddress = "";
  if (otaEligibility == nullptr) otaEligibility = "unknown";
  if (reasonCount > kMaxReasons) {
    reasonCount = kMaxReasons;
  }

  // reasons JSON array
  char reasonsJson[128];
  size_t rj = 0;
  reasonsJson[rj++] = '[';
  for (uint8_t i = 0; i < reasonCount; ++i) {
    const char* r = (reasons && reasons[i]) ? reasons[i] : "";
    if (i > 0) {
      if (rj + 1 >= sizeof(reasonsJson)) {
        return false;
      }
      reasonsJson[rj++] = ',';
    }
    const int n = std::snprintf(reasonsJson + static_cast<int>(rj),
                                sizeof(reasonsJson) - rj, "\"%s\"", r);
    if (n < 0 || static_cast<size_t>(n) >= sizeof(reasonsJson) - rj) {
      return false;
    }
    rj += static_cast<size_t>(n);
  }
  if (rj + 1 >= sizeof(reasonsJson)) {
    return false;
  }
  reasonsJson[rj++] = ']';
  reasonsJson[rj] = '\0';

  const int written = std::snprintf(
      buf, cap,
      "{\"deviceId\":\"%s\",\"timestamp\":\"%s\",\"firmwareVersion\":\"%s\","
      "\"freeHeapBytes\":%lu,\"uptimeSeconds\":%lu,\"configVersion\":%d,"
      "\"ipAddress\":\"%s\",\"macAddress\":\"%s\","
      "\"otaEligibility\":\"%s\",\"otaEligibilityReasons\":%s}",
      deviceId, timestamp, firmwareVersion,
      static_cast<unsigned long>(freeHeapBytes),
      static_cast<unsigned long>(uptimeSeconds), configVersion, ipAddress,
      macAddress, otaEligibility, reasonsJson);

  if (written < 0 || static_cast<size_t>(written) >= cap) {
    if (cap > 0) {
      buf[0] = '\0';
    }
    return false;
  }
  *outLen = static_cast<size_t>(written);
  return true;
}

}  // namespace OtaEligibility
