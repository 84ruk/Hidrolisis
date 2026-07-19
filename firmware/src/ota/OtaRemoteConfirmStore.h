#pragma once
#include <Arduino.h>

/**
 * Persistencia de informe OTA remoto pendiente (023-T024 / FR-004).
 *
 * Tras health local + markBootValid (o health FAIL → rollback), el device
 * puede no tener MQTT aún. Se guarda un informe mínimo en NVS y se publica
 * en ota/status cuando haya conectividad — sin deshacer la confirmación local.
 *
 * No guarda URLs ni tokens.
 */
enum class OtaRemotePendingKind : uint8_t {
    None = 0,
    BootConfirmed = 1,  // health OK + markBootValid → status "success"
    RolledBack = 2,     // health FAIL → status "error" detail rolled_back
};

struct OtaRemotePending {
    OtaRemotePendingKind kind = OtaRemotePendingKind::None;
    char updateId[48];
};

class OtaRemoteConfirmStore {
public:
    /** Carga pendiente; kind=None si vacío o inválido. */
    static OtaRemotePending load();

    /**
     * Guarda confirmación remota pendiente (tras apply OTA o tras markBootValid).
     * updateId vacío → no-op (p. ej. candidatura lab sin trigger).
     */
    static bool saveBootConfirmed(const char* updateId);

    /**
     * Guarda informe de rollback local (antes de invalid+reboot).
     * updateId vacío → no-op.
     */
    static bool saveRolledBack(const char* updateId);

    static void clear();

private:
    static constexpr const char* NS = "ota_rmt";
    static constexpr const char* KEY_KIND = "kind";
    static constexpr const char* KEY_UID = "uid";
    static constexpr const char* KEY_OK = "ok";  // último en escritura
};
