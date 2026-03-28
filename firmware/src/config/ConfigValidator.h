#pragma once
#include "NvsConfig.h"
#include "../safety_limits.h"
#include <Arduino.h>

/**
 * Valida una RuntimeConfig candidata contra:
 *   1. Límites absolutos del hardware (safety_limits.h — hardcoded, no modificables remotamente).
 *   2. Coherencia lógica entre campos.
 *
 * Uso:
 *   ConfigValidationResult r = ConfigValidator::validate(candidate);
 *   if (!r.ok) { Serial.println(r.reason); }
 */

struct ConfigValidationResult {
    bool    ok     = true;
    String  reason = "";
    /** Campos específicos que fallaron (nombres JSON que usa el backend). */
    String  rejectedFields = "";  // CSV: "safetyTempMaxC,defaultTargetTempC"
};

class ConfigValidator {
public:
    static ConfigValidationResult validate(const RuntimeConfig& cfg) {
        ConfigValidationResult result;
        String fields;

        // ── 1. Límites absolutos de hardware ──────────────────────────────────

        if (cfg.safetyTempMaxC > FIRMWARE_SAFE_TEMP_MAX_C) {
            append(fields, "safetyTempMaxC");
            result.reason += String("safetyTempMaxC ") + cfg.safetyTempMaxC +
                             " excede limite fisico " + FIRMWARE_SAFE_TEMP_MAX_C + "C. ";
        }

        if (cfg.defaultPhMin < FIRMWARE_SAFE_PH_MIN) {
            append(fields, "defaultPhMin");
            result.reason += String("defaultPhMin ") + cfg.defaultPhMin +
                             " por debajo del limite sensor " + FIRMWARE_SAFE_PH_MIN + ". ";
        }

        if (cfg.defaultPhMax > FIRMWARE_SAFE_PH_MAX) {
            append(fields, "defaultPhMax");
            result.reason += String("defaultPhMax ") + cfg.defaultPhMax +
                             " supera limite sensor " + FIRMWARE_SAFE_PH_MAX + ". ";
        }

        if (cfg.pumpMlPerStep > FIRMWARE_SAFE_PUMP_ML_MAX) {
            append(fields, "pumpMlPerStep");
            result.reason += String("pumpMlPerStep ") + cfg.pumpMlPerStep +
                             " supera volumen maximo " + FIRMWARE_SAFE_PUMP_ML_MAX + " mL. ";
        }

        if (cfg.telemetryIntervalMs < FIRMWARE_SAFE_TELEMETRY_MIN_MS) {
            append(fields, "telemetryIntervalMs");
            result.reason += String("telemetryIntervalMs ") + cfg.telemetryIntervalMs +
                             " por debajo del minimo " + FIRMWARE_SAFE_TELEMETRY_MIN_MS + " ms. ";
        }

        // ── 2. Coherencia lógica ──────────────────────────────────────────────

        if (cfg.defaultTargetTempC >= cfg.defaultInactivationTempC) {
            append(fields, "defaultTargetTempC");
            append(fields, "defaultInactivationTempC");
            result.reason += String("targetTempC (") + cfg.defaultTargetTempC +
                             ") debe ser menor que inactivationTempC (" +
                             cfg.defaultInactivationTempC + "). ";
        }

        // safetyTempMaxC debe ser al menos 5°C mayor que inactivationTempC
        if (cfg.safetyTempMaxC <= cfg.defaultInactivationTempC + 5.0f) {
            append(fields, "safetyTempMaxC");
            result.reason += String("safetyTempMaxC (") + cfg.safetyTempMaxC +
                             ") debe ser > inactivationTempC + 5C (" +
                             (cfg.defaultInactivationTempC + 5.0f) + "). ";
        }

        if (cfg.defaultPhMin >= cfg.defaultPhMax) {
            append(fields, "defaultPhMin");
            append(fields, "defaultPhMax");
            result.reason += String("phMin (") + cfg.defaultPhMin +
                             ") debe ser menor que phMax (" + cfg.defaultPhMax + "). ";
        }

        if (!fields.isEmpty()) {
            result.ok             = false;
            result.rejectedFields = fields;
        }

        return result;
    }

private:
    static void append(String& csv, const char* field) {
        if (!csv.isEmpty()) csv += ",";
        csv += field;
    }
};
