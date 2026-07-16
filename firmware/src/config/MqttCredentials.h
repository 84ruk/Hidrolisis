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
 *
 * NVS-A (F4): namespace `mqtt_pend` guarda password pending + rotationId sin
 * tocar mqtt_s0/mqtt_s1 hasta promotePending().
 */
struct MqttCredentials {
    char     host[128];
    uint16_t port;
    char     username[65];   // deviceId — máx. 64 chars + null
    char     password[129];  // secreto rotable — máx. 128 chars + null
    uint32_t version;        // versión de la credencial (incrementa en cada rotación)
    bool     provisioned;    // false → device necesita provisioning
};

/** Resultado de savePending (F4 lifecycle). */
enum class SavePendingResult {
    Saved,          // pending escrito de forma durable
    Idempotent,     // mismo rotationId ya válido — sin reescritura
    Conflict,       // pending válido con otro rotationId — no sobrescribe
    InvalidArgs,
    PersistFailed,
};

/**
 * Persistencia de MqttCredentials en NVS con escritura atómica por slots.
 *
 * Dos slots intercambiables (namespaces "mqtt_s0" y "mqtt_s1") más un
 * namespace de meta ("mqtt_meta") que indica cuál es el activo.
 *
 * Pending lifecycle (namespace "mqtt_pend"): password + rotationId + CRC + valid.
 * El slot activo NUNCA se borra en prepare/saved/commit.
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
     * Borra ambos slots, meta y pending. El siguiente boot entra en modo provisioning.
     */
    static void clear();

    /** true si el device tiene credenciales guardadas y válidas. */
    static bool isProvisioned();

    // ── NVS-A pending (F4) ────────────────────────────────────────────────────

    /**
     * Escribe password pending de forma durable. Activo intacto.
     * Mismo rotationId → Idempotent (sin reescritura).
     * Otro rotationId con pending válido → Conflict.
     * Nunca loguea el password.
     */
    static SavePendingResult savePending(const char* rotationId, const char* password);

    /** true si mqtt_pend es válido (valid + CRC). */
    static bool hasValidPending();

    /** true si pending válido coincide con rotationId. */
    static bool pendingMatches(const char* rotationId);

    /**
     * Carga pending válido. Out buffers; no loguea password.
     * @return false si no hay pending válido.
     */
    static bool loadPending(char* rotationIdOut, size_t rotationIdLen,
                            char* passwordOut, size_t passwordLen);

    /**
     * Limpia pending solo si rotationId coincide (o no hay pending).
     * @return false si hay pending válido con otro rotationId.
     */
    static bool clearPending(const char* rotationId);

    /**
     * Valida pending, escribe nueva credencial vía dual-slot activo, limpia pending.
     * Solo tras éxito durable el caller puede emitir finalized.
     * Host/user/port se toman del activo; password del pending.
     */
    static bool promotePending(const char* rotationId);

private:
    // Namespaces NVS — máximo 15 caracteres
    static constexpr const char* NS_SLOT[2] = {"mqtt_s0", "mqtt_s1"};
    static constexpr const char* NS_META    = "mqtt_meta";
    static constexpr const char* NS_PEND    = "mqtt_pend";

    // Claves dentro de cada slot — máximo 15 caracteres
    static constexpr const char* KEY_HOST    = "host";
    static constexpr const char* KEY_PORT    = "port";
    static constexpr const char* KEY_USER    = "user";
    static constexpr const char* KEY_PASS    = "pass";
    static constexpr const char* KEY_VER     = "ver";
    static constexpr const char* KEY_VALID   = "valid";  // SIEMPRE ÚLTIMO

    // Clave meta
    static constexpr const char* KEY_ACTIVE  = "active";

    // Claves pending
    static constexpr const char* KEY_PEND_RID  = "rid";
    static constexpr const char* KEY_PEND_PASS = "pass";
    static constexpr const char* KEY_PEND_CRC  = "crc";
    static constexpr const char* KEY_PEND_VALID = "valid";

    static bool    readSlot(uint8_t slot, MqttCredentials& out);
    static bool    writeSlot(uint8_t slot, const MqttCredentials& creds, uint32_t version);
    static uint8_t activeSlot();
    static void    setActiveSlot(uint8_t slot);
    static void    invalidateSlot(uint8_t slot);

    static uint32_t computePendingCrc(const char* rotationId, const char* password);
    static bool     readPendingRaw(char* rotationIdOut, size_t ridLen,
                                   char* passwordOut, size_t passLen,
                                   uint32_t* crcOut);
    static void     wipePendingNamespace();
};
