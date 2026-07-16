#pragma once
#include <WiFi.h>
#include <WiFiClient.h>
#include <WiFiClientSecure.h>
#include <PubSubClient.h>
#include <ArduinoJson.h>
#include <functional>
#include "../config/NvsConfig.h"

using CommandHandler      = std::function<void(const char* cmd, const JsonDocument& payload)>;
using ConfigHandler       = std::function<void(const RuntimeConfig& cfg, int configVersion)>;
/**
 * Invocado cuando el backend envía nuevas credenciales MQTT (F4-B).
 *
 * El handler debe:
 *   1. Guardar las nuevas credenciales en NVS (MqttCredStore::save).
 *   2. Llamar a mqtt.publishCredentialsAck(rotationId, "saved").
 *   3. Programar un reinicio del cliente MQTT (o reconectar).
 *
 * Firma: rotationId, newUsername, newPassword, newHost, newPort
 */
using CredentialsHandler  = std::function<void(const char* rotationId,
                                                const char* newUsername,
                                                const char* newPassword,
                                                const char* newHost,
                                                uint16_t    newPort)>;

/** F4 lifecycle: prepare {rotationId, password} — no loguear password. */
using LifecyclePrepareHandler  = std::function<void(const char* rotationId, const char* password)>;
using LifecycleCommitHandler   = std::function<void(const char* rotationId)>;
using LifecycleFinalizeHandler = std::function<void(const char* rotationId)>;
using LifecycleAbortHandler    = std::function<void(const char* rotationId)>;

/**
 * Invocado cuando el backend envía un trigger OTA (F6-A).
 * El handler recibe el payload completo para validar versión, URL y SHA256.
 */
using OtaHandler = std::function<void(const JsonDocument& payload)>;

/**
 * Gestiona la conexión WiFi + MQTT, publicación y suscripción.
 *
 * Transporte MQTT:
 *   env:dev  + puerto 1883 → WiFiClient plano.
 *   env:prod o puerto 8883 → WiFiClientSecure con TLS.
 *
 * Patrón:
 *   setup() → begin(...)  → setCommandHandler(cb) → setConfigHandler(cb)
 *   loop()  → mqtt.loop() — mantiene la conexión y procesa mensajes entrantes
 *
 * Topics suscritos tras conectar:
 *   reactor/{deviceId}/command      QoS 1
 *   reactor/{deviceId}/config       QoS 1
 *   reactor/{deviceId}/ota/trigger  QoS 1
 */
class MqttManager {
public:
    MqttManager() : _plainClient(), _tlsClient(), _client(_plainClient) {}

    void begin(const char* ssid, const char* wifiPassword,
               const char* broker, uint16_t port,
               const char* mqttUser     = nullptr,
               const char* mqttPassword = nullptr);

    /**
     * Actualiza las credenciales MQTT y fuerza reconexión.
     * No re-inicializa WiFi — asume que ya está conectada.
     * Usar tras una rotación de credenciales (F4-B).
     */
    void updateCredentials(const char* broker, uint16_t port,
                           const char* mqttUser, const char* mqttPassword);

    void loop();

    bool connected() { return _client.connected(); }

    void setCommandHandler(CommandHandler handler)           { _commandHandler      = handler; }
    void setConfigHandler(ConfigHandler handler)             { _configHandler       = handler; }
    void setCredentialsHandler(CredentialsHandler handler)   { _credentialsHandler  = handler; }
    void setLifecyclePrepareHandler(LifecyclePrepareHandler h)   { _lifecyclePrepareHandler  = h; }
    void setLifecycleCommitHandler(LifecycleCommitHandler h)     { _lifecycleCommitHandler   = h; }
    void setLifecycleFinalizeHandler(LifecycleFinalizeHandler h) { _lifecycleFinalizeHandler = h; }
    void setLifecycleAbortHandler(LifecycleAbortHandler h)       { _lifecycleAbortHandler    = h; }
    void setOtaHandler(OtaHandler handler)                   { _otaHandler          = handler; }

    // ── Proceso ───────────────────────────────────────────────────────────────
    void publishTelemetry(float tempC, float pH,
                          bool heaterOn, bool pumpActive,
                          const char* state);
    void publishAlarm(const char* type, const char* severity, const char* message);
    void publishEvent(const char* state);

    // ── Gestión de dispositivos ───────────────────────────────────────────────

    /** Publica heartbeat en reactor/{deviceId}/heartbeat (QoS 0). */
    void publishHeartbeat(const char* firmwareVersion,
                          uint32_t freeHeapBytes,
                          uint32_t uptimeSeconds,
                          int configVersion);

    /**
     * Publica ACK de config en reactor/{deviceId}/config/ack (QoS 1).
     * status: "applied" | "rejected" | "already_applied"
     */
    void publishConfigAck(int configVersion,
                          const char* status,
                          const char* reason         = nullptr,
                          const char* rejectedFields = nullptr);

    /**
     * Publica ACK de rotación de credenciales en reactor/{deviceId}/credentials/ack (QoS 1).
     * status: "saved" | "error"
     * Llamar DESPUÉS de guardar las nuevas credenciales en NVS.
     */
    void publishCredentialsAck(const char* rotationId, const char* status);

    /** F4: device → backend credentials/saved|connected|finalized (QoS 1, retain=false). */
    void publishCredentialsSaved(const char* rotationId, const char* status);
    void publishCredentialsConnected(const char* rotationId);
    void publishCredentialsFinalized(const char* rotationId);

    /**
     * Publica el estado de un proceso OTA en reactor/{deviceId}/ota/status (QoS 1).
     * Llamado por OtaManager durante el proceso de actualización.
     *
     * @param updateId  ID del update (del trigger original)
     * @param status    "downloading" | "verifying" | "applying" | "rebooting" | "error" | "skipped"
     * @param detail    Mensaje opcional adicional (ej: razón del error)
     */
    void publishOtaStatus(const char* updateId, const char* status, const char* detail = nullptr);

private:
    WiFiClient       _plainClient;
    WiFiClientSecure _tlsClient;
    PubSubClient     _client;
    CommandHandler      _commandHandler;
    ConfigHandler       _configHandler;
    CredentialsHandler  _credentialsHandler;
    LifecyclePrepareHandler  _lifecyclePrepareHandler;
    LifecycleCommitHandler   _lifecycleCommitHandler;
    LifecycleFinalizeHandler _lifecycleFinalizeHandler;
    LifecycleAbortHandler    _lifecycleAbortHandler;
    OtaHandler          _otaHandler;

    const char* _ssid         = nullptr;
    const char* _wifiPassword = nullptr;
    const char* _broker       = nullptr;
    uint16_t    _port         = MQTT_PORT_DEFAULT;
    const char* _mqttUser     = nullptr;
    const char* _mqttPassword = nullptr;

    // Hash del último config recibido — se incluye automáticamente en el próximo publishConfigAck()
    String _pendingConfigHash;

    // Anti-replay: ventana máxima de aceptación para issuedAt (30 min)
    static constexpr uint32_t CONFIG_MAX_AGE_MS = 30UL * 60 * 1000;

    // Singleton estático para el callback C de PubSubClient
    static MqttManager* _instance;
    static void mqttCallback(char* topic, byte* payload, unsigned int length);

    bool useTls() const;
    void configureTls();
    void connectWifi();
    void connectMqtt();
    String getTimestamp();

    void handleCommand(const char* cmd, const JsonDocument& doc);
    void handleConfig(const JsonDocument& doc);
    void handleCredentials(const JsonDocument& doc);
    void handleLifecyclePrepare(const JsonDocument& doc);
    void handleLifecycleCommit(const JsonDocument& doc);
    void handleLifecycleFinalize(const JsonDocument& doc);
    void handleLifecycleAbort(const JsonDocument& doc);
    void handleOta(const JsonDocument& doc);
};
