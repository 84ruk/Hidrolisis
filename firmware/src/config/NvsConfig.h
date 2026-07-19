#pragma once
#include <Arduino.h>
#include "../config.h"

/**
 * Configuración operacional del dispositivo.
 * Estos valores se reciben por MQTT y se persisten en NVS (Non-Volatile Storage).
 *
 * Carga tipada (023-B1b): ver NvsLoadStatus — corrupción/lectura fallida
 * NO se convierte silenciosamente en defaults “OK”.
 *
 * NO incluir aquí:
 *   - Pines GPIO (config.h, Capa 1)
 *   - Credenciales WiFi/MQTT (config.h, Capa 2)
 *   - Límites absolutos de seguridad (safety_limits.h, Capa 4)
 */
struct RuntimeConfig {
    // ── Calibración de hardware ───────────────────────────────────────────────
    float    shuntOhms            = SHUNT_OHMS;
    int      adsChannel           = ADS_CHANNEL;
    float    tempRangeMin         = TEMP_RANGE_MIN;
    float    tempRangeMax         = TEMP_RANGE_MAX;
    float    pumpMlPerStep        = PUMP_ML_PER_STEP;

    // ── Operación ─────────────────────────────────────────────────────────────
    uint32_t telemetryIntervalMs  = TELEMETRY_INTERVAL_MS;
    float    safetyTempMaxC       = SAFETY_TEMP_MAX_C;
    uint16_t pumpMaxPulsesHour    = PUMP_MAX_PULSES_HOUR;

    // ── Política de sensores (SaaS / por dispositivo) ──────────────────────────
    // 0 = REQUIRED (default), 1 = COMMISSIONING (sin sensores, banco/demo)
    uint8_t  sensorMode           = 0;
    uint8_t  precheckTicks        = 3;
    /// true = Waveshare (LOW enciende). false = SSR activo-HIGH.
    bool     relaysActiveLow      = RELAYS_ACTIVE_LOW_DEFAULT;

    // ── Defaults de receta ────────────────────────────────────────────────────
    float    defaultTargetTempC       = DEFAULT_TARGET_TEMP_C;
    float    defaultPhMin             = DEFAULT_PH_MIN;
    float    defaultPhMax             = DEFAULT_PH_MAX;
    uint32_t defaultReactionMin       = DEFAULT_REACTION_MIN;
    float    defaultInactivationTempC = DEFAULT_INACTIVATION_TEMP_C;
    uint32_t defaultInactivationMin   = DEFAULT_INACTIVATION_MIN;

    // ── Control de versión ────────────────────────────────────────────────────
    uint32_t configVersion = 0;
};

/**
 * Resultado explícito de carga NVS (023-B1b).
 * Health OTA solo acepta kOkLoaded | kOkDefaultsDocumented.
 */
enum class NvsLoadStatus : int {
    kOkLoaded = 0,              ///< Namespace principal legible con cfgVer > 0
    kOkDefaultsDocumented = 1,  ///< NVS accesible, vacío → defaults de config.h
    kReadFailed = 2,            ///< Preferences/NVS no accesible
    kCorruptOrIncomplete = 3,   ///< Escritura interrumpida u otra corrupción explícita
};

struct NvsLoadResult {
    NvsLoadStatus status = NvsLoadStatus::kReadFailed;
    RuntimeConfig config{};

    bool okForHealth() const {
        return status == NvsLoadStatus::kOkLoaded ||
               status == NvsLoadStatus::kOkDefaultsDocumented;
    }
};

/**
 * Persistencia de RuntimeConfig en NVS usando el módulo Preferences de Arduino.
 *
 * Patrón de escritura atómica (dos namespaces):
 *   1. Escribe todos los campos en namespace temporal "rcfg_new"
 *   2. Copia al namespace principal "rcfg"
 *   3. Borra "rcfg_new"
 *
 * Al boot, si "rcfg_new" tiene marcador → kCorruptOrIncomplete (no defaults OK).
 */
class NvsConfig {
public:
    /** Carga tipada desde NVS. Ver NvsLoadStatus. */
    static NvsLoadResult load();

    /** Guarda config con patrón atómico de dos namespaces. Retorna true si éxito. */
    static bool save(const RuntimeConfig& cfg);

    /** Versión de config actualmente en NVS (0 si nunca se ha guardado). */
    static uint32_t getVersion();
};
