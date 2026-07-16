#pragma once
#include <Arduino.h>

/**
 * Credenciales WiFi recopiladas durante el provisioning (portal SoftAP).
 *
 * Se persisten en NVS para que tras el reinicio el dispositivo pueda
 * conectarse a la red sin volver a abrir el portal.
 *
 * Ciclo de vida:
 *   - Se escriben una sola vez durante el flujo de provisioning.
 *   - Solo se borran con factory reset (WifiCredStore::clear()).
 *   - No se rotan independientemente de las credenciales MQTT.
 */
struct WifiConfig {
    char ssid[33];       // SSID WiFi — máx. 32 chars + null
    char password[65];   // Contraseña WiFi — máx. 64 chars + null
    bool configured;     // false si no hay credenciales válidas en NVS
};

/**
 * Persistencia de WifiConfig en NVS con escritura atómica.
 *
 * Protocolo de escritura (garantiza que un corte en cualquier punto
 * deja el estado anterior intacto o un estado completo):
 *
 *   1. Escribir "configured" = false  ← invalida primero
 *   2. Escribir ssid
 *   3. Escribir password
 *   4. Escribir "configured" = true   ← SIEMPRE AL FINAL
 *
 * Si hay un corte entre los pasos 1 y 4, load() retorna configured=false
 * y el dispositivo entrará en modo provisioning en el siguiente boot.
 */
class WifiCredStore {
public:
    /**
     * Carga las credenciales WiFi de NVS.
     * @return WifiConfig con configured=false si no hay credenciales válidas.
     */
    static WifiConfig load();

    /**
     * Guarda las credenciales WiFi con escritura atómica.
     * @return true si la escritura fue exitosa.
     */
    static bool save(const WifiConfig& cfg);

    /**
     * Borra las credenciales WiFi de NVS.
     * El siguiente boot entrará en modo provisioning.
     */
    static void clear();

    /** true si hay credenciales WiFi válidas en NVS. */
    static bool isConfigured();

private:
    static constexpr const char* NS    = "wifi_cfg";
    static constexpr const char* KEY_SSID  = "ssid";
    static constexpr const char* KEY_PASS  = "pass";
    static constexpr const char* KEY_CFG   = "configured";  // SIEMPRE ÚLTIMO en escritura
};
