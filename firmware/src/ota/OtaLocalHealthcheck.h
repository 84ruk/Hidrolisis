#pragma once
#include "../config/NvsConfig.h"

/**
 * Healthcheck local de boot OTA (023-B1b / ADR-B1 §5).
 *
 * MUST NOT depender de Wi‑Fi/MQTT. No es un task watchdog (slice aparte).
 * Usa “startup stability window” corta y local.
 */
namespace OtaLocalHealthcheck {

struct Inputs {
  bool safeIoIdle = false;
  NvsLoadStatus nvsStatus = NvsLoadStatus::kReadFailed;
  bool stabilityWindowPassed = false;
};

/** true solo si safe I/O idle + NVS OK para health + stability window. */
inline bool evaluate(const Inputs& in) {
#ifdef OTA_LAB_FORCE_HEALTH_FAIL
  // Imagen de laboratorio B: fallo local intencional (023-B1c). Sin red.
  (void)in;
  return false;
#else
  const bool nvsOk = in.nvsStatus == NvsLoadStatus::kOkLoaded ||
                     in.nvsStatus == NvsLoadStatus::kOkDefaultsDocumented;
  return in.safeIoIdle && nvsOk && in.stabilityWindowPassed;
#endif
}

/**
 * Ventana corta de estabilidad de arranque (no WDT).
 * En host/native: no-op que retorna true (inyectar false en tests).
 * En ESP32: N ciclos con delay acotado + sanity de heap.
 */
bool runStartupStabilityWindow(uint8_t cycles = 3, uint32_t cycleDelayMs = 20);

}  // namespace OtaLocalHealthcheck
