#include "SafeIoBootstrap.h"

namespace SafeIoBootstrap {
namespace {

bool drivePinOff(uint8_t pin) {
  const uint8_t off = compileTimeOffLevel();
  pinMode(pin, OUTPUT);
  digitalWrite(pin, off);
  return static_cast<uint8_t>(digitalRead(pin)) == off;
}

}  // namespace

bool driveCompileTimeOff() {
  const bool heaterOk = drivePinOff(static_cast<uint8_t>(HEATER_PIN));
  const bool pumpOk = drivePinOff(static_cast<uint8_t>(PUMP_STEP_PIN));
  return heaterOk && pumpOk;
}

bool verifyOutputsIdle() {
  const uint8_t off = compileTimeOffLevel();
  const bool heaterIdle =
      static_cast<uint8_t>(digitalRead(static_cast<uint8_t>(HEATER_PIN))) == off;
  const bool pumpIdle =
      static_cast<uint8_t>(digitalRead(static_cast<uint8_t>(PUMP_STEP_PIN))) == off;
  return heaterIdle && pumpIdle;
}

}  // namespace SafeIoBootstrap
