#include "NvsConfig.h"
#include <Preferences.h>

// Namespaces NVS — máximo 15 caracteres (limitación de NVS ESP32)
static constexpr const char* NS_MAIN    = "rcfg";
static constexpr const char* NS_PENDING = "rcfg_new";

// ──────────────────────────────────────────────────────────────────────────────
// Helpers privados
// ──────────────────────────────────────────────────────────────────────────────

static void writeToNamespace(const char* ns, const RuntimeConfig& cfg) {
    Preferences p;
    p.begin(ns, false);

    p.putFloat("shuntOhms",   cfg.shuntOhms);
    p.putInt  ("adsCh",       cfg.adsChannel);
    p.putFloat("tRangeMin",   cfg.tempRangeMin);
    p.putFloat("tRangeMax",   cfg.tempRangeMax);
    p.putFloat("pumpMl",      cfg.pumpMlPerStep);
    p.putUInt ("telIntMs",    cfg.telemetryIntervalMs);
    p.putFloat("safeTempMax", cfg.safetyTempMaxC);
    p.putUInt ("pumpMaxPph",  cfg.pumpMaxPulsesHour);
    p.putUChar("sensorMode",  cfg.sensorMode);
    p.putUChar("precheckTk",  cfg.precheckTicks);
    // Clave nueva: ignora valores viejos de relayActLow (p.ej. false residual).
    p.putBool ("rlyActLow", cfg.relaysActiveLow);
    p.putFloat("defTempC",    cfg.defaultTargetTempC);
    p.putFloat("defPhMin",    cfg.defaultPhMin);
    p.putFloat("defPhMax",    cfg.defaultPhMax);
    p.putUInt ("defRxMin",    cfg.defaultReactionMin);
    p.putFloat("defInactC",   cfg.defaultInactivationTempC);
    p.putUInt ("defInactMin", cfg.defaultInactivationMin);
    p.putUInt ("cfgVer",      cfg.configVersion);  // SIEMPRE AL FINAL (marcador de integridad)

    p.end();
}

static RuntimeConfig readFromNamespace(const char* ns) {
    RuntimeConfig cfg;
    Preferences p;
    p.begin(ns, true);  // read-only

    cfg.shuntOhms             = p.getFloat("shuntOhms",   SHUNT_OHMS);
    cfg.adsChannel            = p.getInt  ("adsCh",        ADS_CHANNEL);
    cfg.tempRangeMin          = p.getFloat("tRangeMin",   TEMP_RANGE_MIN);
    cfg.tempRangeMax          = p.getFloat("tRangeMax",   TEMP_RANGE_MAX);
    cfg.pumpMlPerStep         = p.getFloat("pumpMl",      PUMP_ML_PER_STEP);
    cfg.telemetryIntervalMs   = p.getUInt ("telIntMs",    TELEMETRY_INTERVAL_MS);
    cfg.safetyTempMaxC        = p.getFloat("safeTempMax", SAFETY_TEMP_MAX_C);
    cfg.pumpMaxPulsesHour     = p.getUInt ("pumpMaxPph",  PUMP_MAX_PULSES_HOUR);
    cfg.sensorMode            = (uint8_t)p.getUChar("sensorMode", 0);
    cfg.precheckTicks         = (uint8_t)p.getUChar("precheckTk", 3);
    if (cfg.precheckTicks < 1) cfg.precheckTicks = 1;
    if (cfg.precheckTicks > 30) cfg.precheckTicks = 30;
    cfg.relaysActiveLow       = p.getBool("rlyActLow", RELAYS_ACTIVE_LOW_DEFAULT);
    cfg.defaultTargetTempC    = p.getFloat("defTempC",    DEFAULT_TARGET_TEMP_C);
    cfg.defaultPhMin          = p.getFloat("defPhMin",    DEFAULT_PH_MIN);
    cfg.defaultPhMax          = p.getFloat("defPhMax",    DEFAULT_PH_MAX);
    cfg.defaultReactionMin    = p.getUInt ("defRxMin",    DEFAULT_REACTION_MIN);
    cfg.defaultInactivationTempC = p.getFloat("defInactC", DEFAULT_INACTIVATION_TEMP_C);
    cfg.defaultInactivationMin   = p.getUInt ("defInactMin", DEFAULT_INACTIVATION_MIN);
    cfg.configVersion         = p.getUInt ("cfgVer",      0);

    p.end();
    return cfg;
}

// ──────────────────────────────────────────────────────────────────────────────
// Implementación pública
// ──────────────────────────────────────────────────────────────────────────────

NvsLoadResult NvsConfig::load() {
    NvsLoadResult result;

    // ── Detectar escritura incompleta (corrupción explícita) ─────────────────
    {
        Preferences check;
        if (!check.begin(NS_PENDING, true)) {
            Serial.println("[NVS] kReadFailed — no se pudo abrir rcfg_new");
            result.status = NvsLoadStatus::kReadFailed;
            return result;
        }
        const bool pendingExists = check.getUInt("cfgVer", 0) > 0;
        check.end();

        if (pendingExists) {
            Serial.println("[NVS] kCorruptOrIncomplete — escritura interrumpida en rcfg_new");
            Preferences cleanup;
            if (cleanup.begin(NS_PENDING, false)) {
                cleanup.clear();
                cleanup.end();
            }
            // NO devolver defaults como OK: health debe fallar si PENDING_VERIFY.
            result.status = NvsLoadStatus::kCorruptOrIncomplete;
            result.config = RuntimeConfig{};
            return result;
        }
    }

    // ── Namespace principal ──────────────────────────────────────────────────
    {
        Preferences check;
        if (!check.begin(NS_MAIN, true)) {
            Serial.println("[NVS] kReadFailed — no se pudo abrir rcfg");
            result.status = NvsLoadStatus::kReadFailed;
            return result;
        }
        const bool hasData = check.getUInt("cfgVer", 0) > 0;
        check.end();

        if (!hasData) {
            Serial.println("[NVS] kOkDefaultsDocumented — sin config; defaults config.h");
            result.status = NvsLoadStatus::kOkDefaultsDocumented;
            result.config = RuntimeConfig{};
            return result;
        }
    }

    Preferences reader;
    if (!reader.begin(NS_MAIN, true)) {
        Serial.println("[NVS] kReadFailed — lectura principal");
        result.status = NvsLoadStatus::kReadFailed;
        return result;
    }
    reader.end();

    result.config = readFromNamespace(NS_MAIN);
    result.status = NvsLoadStatus::kOkLoaded;
    Serial.printf("[NVS] kOkLoaded — config v%u\n", result.config.configVersion);
    return result;
}

bool NvsConfig::save(const RuntimeConfig& cfg) {
    // 1. Escribir en namespace temporal (si el ESP32 se apaga aquí, load() lo detecta)
    writeToNamespace(NS_PENDING, cfg);

    // 2. Escribir en namespace principal
    writeToNamespace(NS_MAIN, cfg);

    // 3. Limpiar temporal — confirma que la escritura fue completa
    Preferences cleanup;
    cleanup.begin(NS_PENDING, false);
    cleanup.clear();
    cleanup.end();

    Serial.printf("[NVS] Configuracion v%u guardada\n", cfg.configVersion);
    return true;
}

uint32_t NvsConfig::getVersion() {
    Preferences p;
    if (!p.begin(NS_MAIN, true)) {
        return 0;
    }
    const uint32_t v = p.getUInt("cfgVer", 0);
    p.end();
    return v;
}
