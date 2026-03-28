#pragma once
#include <WiFi.h>
#include <PubSubClient.h>
#include <ArduinoJson.h>
#include <functional>
#include "../config/NvsConfig.h"

using CommandHandler = std::function<void(const char* cmd, const JsonDocument& payload)>;
using ConfigHandler  = std::function<void(const RuntimeConfig& cfg, int configVersion)>;

/**
 * Gestiona la conexión WiFi + MQTT, publicación y suscripción de mensajes.
 *
 * Patrón:
 *   setup() → begin(...)  → setCommandHandler(cb) → setConfigHandler(cb)
 *   loop()  → mqtt.loop() — mantiene la conexión y procesa mensajes entrantes
 *
 * Reconexión automática en loop() si WiFi o MQTT se pierden.
 * Timestamps ISO 8601 via NTP (sincronización al conectar WiFi).
 *
 * Topics suscritos tras conectar:
 *   reactor/{deviceId}/command    QoS 1
 *   reactor/{deviceId}/config     QoS 1  (retain=true del backend)
 *   reactor/{deviceId}/ota/trigger QoS 1
 */
class MqttManager {
public:
    MqttManager() : _wifiClient(), _client(_wifiClient) {}

    void begin(const char* ssid, const char* wifiPassword,
               const char* broker, uint16_t port,
               const char* mqttUser = nullptr,
               const char* mqttPassword = nullptr);
    void loop();

    bool connected() const { return _client.connected(); }

    void setCommandHandler(CommandHandler handler) { _commandHandler = handler; }
    void setConfigHandler(ConfigHandler handler)   { _configHandler  = handler; }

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

private:
    WiFiClient      _wifiClient;
    PubSubClient    _client;
    CommandHandler  _commandHandler;
    ConfigHandler   _configHandler;

    const char* _ssid         = nullptr;
    const char* _wifiPassword = nullptr;
    const char* _broker       = nullptr;
    uint16_t    _port         = 1883;
    const char* _mqttUser     = nullptr;
    const char* _mqttPassword = nullptr;

    // Singleton estático para el callback C de PubSubClient
    static MqttManager* _instance;
    static void mqttCallback(char* topic, byte* payload, unsigned int length);

    void connectWifi();
    void connectMqtt();
    String getTimestamp();

    void handleCommand(const char* cmd, const JsonDocument& doc);
    void handleConfig(const JsonDocument& doc);
};
