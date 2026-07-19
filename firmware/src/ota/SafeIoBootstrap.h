#pragma once
#include <Arduino.h>
#include "../config.h"

/**
 * Bootstrap de salidas seguras (023-B1b).
 *
 * Debe ejecutarse ANTES de NVS y de consultar PENDING_VERIFY.
 * Polaridad y pines: solo placa/compilación (RELAYS_ACTIVE_LOW_DEFAULT,
 * HEATER_PIN, PUMP_STEP_PIN). Prohibido leer NVS/MQTT aquí.
 *
 * No usa gpio_reset_pin ni Heater/DosingPump::begin() (glitch no aceptado
 * sin prueba física).
 */
namespace SafeIoBootstrap {

/** Nivel GPIO de OFF según polaridad de compilación. */
inline uint8_t compileTimeOffLevel() {
  // active-LOW → OFF = HIGH; active-HIGH (Waveshare) → OFF = LOW
  return RELAYS_ACTIVE_LOW_DEFAULT ? HIGH : LOW;
}

inline uint8_t compileTimeOnLevel() {
  return RELAYS_ACTIVE_LOW_DEFAULT ? LOW : HIGH;
}

/**
 * Fuerza heater + pump a OFF con pinMode OUTPUT + digitalWrite.
 * @return true si digitalRead confirma OFF en ambos pines.
 */
bool driveCompileTimeOff();

/** Relee pines y confirma que siguen en nivel OFF de compilación. */
bool verifyOutputsIdle();

}  // namespace SafeIoBootstrap
