#include "SafetyRules.h"
#include <math.h>

void SafetyRules::setLimits(float safetyTempMaxC, uint16_t pumpMaxPulsesHour) {
    _safetyTempMaxC = safetyTempMaxC > 0.0f ? safetyTempMaxC : SAFETY_TEMP_MAX_C;
    _pumpMaxPulsesHour = pumpMaxPulsesHour > 0 ? pumpMaxPulsesHour : PUMP_MAX_PULSES_HOUR;
}

bool SafetyRules::checkTemp(float tempC, AlarmInfo& out) {
    if (isnan(tempC)) return false;  // sensor fail — manejado por separado en main

    if (tempC > _safetyTempMaxC) {
        _emergencyStop = true;
        out = {
            "TEMP_OVER_LIMIT",
            "CRITICAL",
            "Temperatura supera el limite de seguridad — parada de emergencia"
        };
        return true;
    }
    return false;
}

bool SafetyRules::checkPH(float pH, float pHMin, float pHMax, AlarmInfo& out) {
    if (isnan(pH)) return false;

    if (pH < pHMin || pH > pHMax) {
        _phOutOfRangeTicks++;

        if (_phOutOfRangeTicks == PH_WARN_TICKS) {
            out = {
                "PH_DOSE_LIMIT",
                "WARNING",
                "pH fuera de rango durante varios ciclos consecutivos"
            };
            return true;
        }
        if (_phOutOfRangeTicks == PH_CRIT_TICKS) {
            out = {
                "PH_DOSE_LIMIT",
                "CRITICAL",
                "pH fuera de rango por mas de 5 minutos — revisar dosificacion"
            };
            return true;
        }
    } else {
        _phOutOfRangeTicks = 0;  // Resetear si pH vuelve al rango
    }
    return false;
}

bool SafetyRules::checkPumpLimit(uint16_t pulsesPerHour, AlarmInfo& out) {
    if (_pumpLimitAlarmed) return false;  // Alarmar solo una vez por hora

    if (pulsesPerHour >= _pumpMaxPulsesHour) {
        _pumpLimitAlarmed = true;
        out = {
            "PH_DOSE_LIMIT",
            "WARNING",
            "Limite de pulsos de dosificacion por hora alcanzado"
        };
        return true;
    }
    return false;
}
