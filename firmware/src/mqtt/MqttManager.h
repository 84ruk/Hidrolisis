#pragma once
#include <WiFi.h>
#include <PubSubClient.h>
#include <ArduinoJson.h>
#include <functional>

using CommandHandler = std::function<void(const char* cmd, const JsonDocument& payload)>;

/**
 * Gestiona la conexión WiFi + MQTT y la publicación de mensajes.
 *
 * Patrón:
 *   setup() → begin(...)  → setCommandHandler(cb)
 *   loop()  → mqtt.loop() — mantiene la conexión y procesa mensajes entrantes
 *
 * Reconexión automática en loop() si WiFi o MQTT se pierden.
 * Timestamps ISO 8601 via NTP (sincronización al conectar WiFi).
 */
class MqttManager {
public:
    MqttManager() : _wifiClient(), _client(_wifiClient) {}

    void begin(const char* ssid, const char* password,
               const char* broker, uint16_t port);
    void loop();

    bool connected() const { return _client.connected(); }

    void setCommandHandler(CommandHandler handler) { _handler = handler; }

    // Publica telemetría en reactor/{deviceId}/telemetry (QoS 0)
    void publishTelemetry(float tempC, float pH,
                          bool heaterOn, bool pumpActive,
                          const char* state);

    // Publica alarma en reactor/{deviceId}/alarm (QoS 1)
    void publishAlarm(const char* type, const char* severity, const char* message);

    // Publica evento de cambio de estado en reactor/{deviceId}/event (QoS 1)
    void publishEvent(const char* state);

private:
    WiFiClient    _wifiClient;
    PubSubClient  _client;
    CommandHandler _handler;

    const char* _ssid     = nullptr;
    const char* _password = nullptr;
    const char* _broker   = nullptr;
    uint16_t    _port     = 1883;

    // Patrón singleton estático para el callback de PubSubClient (C API)
    static MqttManager* _instance;
    static void mqttCallback(char* topic, byte* payload, unsigned int length);

    void connectWifi();
    void connectMqtt();
    String getTimestamp();
};
