#pragma once
#include <Arduino.h>
#include <stdint.h>

/**
 * Credenciales MQTT obtenidas durante el provisioning.
 * Se persisten en NVS con patrón de dos slots para escritura atómica.
 *
 * Separadas de RuntimeConfig porque tienen ciclos de vida distintos:
 *   - RuntimeConfig: se actualiza por config push del backend.
 *   - MqttCredentials: se obtienen en provisioning y solo se rotan explícitamente.
 */
struct MqttCredentials {
    char     host[128];
    uint16_t port;
    char     username[65];   // deviceId — máx. 64 chars + null
    char     password[129];  // secreto rotable — máx. 128 chars + null
    uint32_t version;        // versión de la credencial (incrementa en cada rotación)
    bool     provisioned;    // false → device necesita provisioning
};

/**
 * Persistencia de MqttCredentials en NVS con escritura atómica por slots.
 *
 * Dos slots intercambiables (namespaces "mqtt_s0" y "mqtt_s1") más un
 * namespace de meta ("mqtt_meta") que indica cuál es el activo.
 *
 * Protocolo de escritura (garantiza que un corte en cualquier punto
 * deja al menos un slot íntegro anterior):
 *
 *   1. Escribir todos los campos en el slot INACTIVO
 *   2. Escribir el marcador "valid"=true en el slot INACTIVO   ← último campo
 *   3. Actualizar meta.activeSlot = slotInactivo
 *   4. Invalidar el slot que era activo (valid=false)
 *
 * Lectura con fallback:
 *   boot → leer slot activo → si valid=true → OK
 *              ↓ (no válido)
 *          → leer slot alterno → si valid=true → OK (recuperación)
 *              ↓ (ninguno válido)
 *          → provisioned=false → modo provisioning
 */
class MqttCredStore {
public:
    /**
     * Carga credenciales del slot activo.
     * Si el slot activo no es válido, intenta el alterno.
     * Si ningún slot es válido, retorna struct con provisioned=false.
     */
    static MqttCredentials load();

    /**
     * Guarda credenciales con escritura atómica de dos slots.
     * @param creds   Credenciales a guardar.
     * @param version Versión de la credencial (ej. timestamp Unix o secuencia).
     * @return true si la escritura fue exitosa.
     */
    static bool save(const MqttCredentials& creds, uint32_t version);

    /**
     * Borra ambos slots y meta. El siguiente boot entra en modo provisioning.
     * Usar para factory reset o deprovisionamiento.
     */
    static void clear();

    /** true si el device tiene credenciales guardadas y válidas. */
    static bool isProvisioned();

private:
    // Namespaces NVS — máximo 15 caracteres
    static constexpr const char* NS_SLOT[2] = {"mqtt_s0", "mqtt_s1"};
    static constexpr const char* NS_META    = "mqtt_meta";

    // Claves dentro de cada slot — máximo 15 caracteres
    static constexpr const char* KEY_HOST    = "host";
    static constexpr const char* KEY_PORT    = "port";
    static constexpr const char* KEY_USER    = "user";
    static constexpr const char* KEY_PASS    = "pass";
    static constexpr const char* KEY_VER     = "ver";
    static constexpr const char* KEY_VALID   = "valid";  // SIEMPRE ÚLTIMO

    // Clave meta
    static constexpr const char* KEY_ACTIVE  = "active";

    static bool    readSlot(uint8_t slot, MqttCredentials& out);
    static bool    writeSlot(uint8_t slot, const MqttCredentials& creds, uint32_t version);
    static uint8_t activeSlot();
    static void    setActiveSlot(uint8_t slot);
    static void    invalidateSlot(uint8_t slot);
};
