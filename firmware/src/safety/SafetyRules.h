#pragma once
#include <Arduino.h>
#include "../config.h"

struct AlarmInfo {
    const char* type;
    const char* severity;
    const char* message;
};

/**
 * Reglas de seguridad del reactor.
 * Mantiene estado entre ciclos (contadores de ticks fuera de rango).
 * Llamar reset() al abortar o detener el proceso.
 */
class SafetyRules {
public:
    /** Aplica límites de runtimeCfg; valores <= 0 conservan compile-time (config.h). */
    void setLimits(float safetyTempMaxC, uint16_t pumpMaxPulsesHour);

    // Temperatura > límite activo → true + rellena alarm + marca emergencyStop
    // Temperatura fuera del rango del sensor  → false (se maneja como sensor fail en main)
    bool checkTemp(float tempC, AlarmInfo& out);

    // pH fuera de rango por PH_OUT_OF_RANGE_TICKS consecutivos → alarm WARNING
    // pH fuera de rango por el doble → alarm CRITICAL
    bool checkPH(float pH, float pHMin, float pHMax, AlarmInfo& out);

    // Pulsos/hora superan límite activo → alarm una sola vez por ciclo
    bool checkPumpLimit(uint16_t pulsesPerHour, AlarmInfo& out);

    // True si algún check marcó parada de emergencia
    bool shouldEmergencyStop() const { return _emergencyStop; }

    void reset() {
        _emergencyStop      = false;
        _phOutOfRangeTicks  = 0;
        _pumpLimitAlarmed   = false;
    }

private:
    float    _safetyTempMaxC     = SAFETY_TEMP_MAX_C;
    uint16_t _pumpMaxPulsesHour  = PUMP_MAX_PULSES_HOUR;
    bool     _emergencyStop      = false;
    uint8_t  _phOutOfRangeTicks  = 0;
    bool     _pumpLimitAlarmed   = false;

    // Cuántos ticks consecutivos fuera de rango antes de alarma WARNING
    static constexpr uint8_t PH_WARN_TICKS = 3;   // ~30 s
    static constexpr uint8_t PH_CRIT_TICKS = 30;  // ~5 min
};
