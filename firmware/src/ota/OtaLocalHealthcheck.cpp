#include "OtaLocalHealthcheck.h"
#include <Arduino.h>

#if defined(ARDUINO_ARCH_ESP32)
#include <Esp.h>
#endif

namespace OtaLocalHealthcheck {

bool runStartupStabilityWindow(uint8_t cycles, uint32_t cycleDelayMs) {
  if (cycles == 0) {
    return false;
  }
  for (uint8_t i = 0; i < cycles; ++i) {
    delay(cycleDelayMs);
#if defined(ARDUINO_ARCH_ESP32)
    // Sanity local: heap colapsado ⇒ no confirmar imagen nueva.
    if (ESP.getFreeHeap() < 8192U) {
      return false;
    }
#endif
  }
  return true;
}

}  // namespace OtaLocalHealthcheck
