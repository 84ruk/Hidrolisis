#pragma once
#include <Arduino.h>

/**
 * URL del endpoint POST /provision.
 *
 * Se captura en el portal SoftAP (no depende de un IP hardcodeado en el binario).
 * Persistida en NVS para reintentos / flujo token-only sin reflash.
 *
 * Fallback compile-time: PROVISION_URL (opcional, vía -D en PlatformIO).
 */
struct ProvisionUrlConfig {
    char url[129];   // máx. 128 + null (ej. http://192.168.0.15:3001/provision)
    bool configured;
};

class ProvisionUrlStore {
public:
    static ProvisionUrlConfig load();
    static bool save(const char* url);
    static void clear();
    static bool isConfigured();

    /**
     * Resuelve la URL efectiva:
     *   1) candidate (SoftAP) si no vacío
     *   2) NVS si configurada
     *   3) PROVISION_URL compile-time si no vacío
     * Escribe en out (mín. 129 bytes). Retorna false si no hay ninguna.
     */
    static bool resolve(const char* candidate, char* out, size_t outLen);

private:
    static constexpr const char* NS      = "provurl";
    static constexpr const char* KEY_CFG = "configured";
    static constexpr const char* KEY_URL = "url";
};
