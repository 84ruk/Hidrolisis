#pragma once
#include <Arduino.h>

/**
 * Datos recopilados por el portal SoftAP durante el provisioning completo.
 */
struct ProvisionInput {
    char wifiSsid[33];       // SSID de la red WiFi del operador (máx. 32 + null)
    char wifiPassword[65];   // Contraseña WiFi (máx. 64 + null)
    char claimToken[26];     // Legacy 8 chars o firmado XXXXXXXX.HHHHHHHHHHHHHHHH
    char provisionUrl[129];  // URL del backend (ej. http://192.168.0.15:3001/provision)
};

/**
 * Portal cautivo WPA2 para provisioning del dispositivo.
 *
 * MODO COMPLETO: WiFi + token + URL del backend.
 * MODO TOKEN: token (+ URL opcional si hay que corregir el host).
 */
class SoftApServer {
public:
    /**
     * @param defaultProvisionUrl Prefill del campo URL (NVS o compile-time). Puede ser "".
     */
    static bool waitForInput(ProvisionInput& out,
                             const char* defaultProvisionUrl = "",
                             uint32_t timeoutMs = 600000UL);

    /**
     * @param outProvisionUrl Buffer opcional para URL (mín. 129). Si null, no se recopila URL.
     */
    static bool waitForToken(char* outToken, size_t tokenLen,
                             const char* configuredSsid,
                             const char* defaultProvisionUrl = "",
                             char* outProvisionUrl = nullptr,
                             size_t outProvisionUrlLen = 0,
                             uint32_t timeoutMs = 600000UL);

private:
    static String buildSsid();
    static String startAp();
    static void stopAp();
};
