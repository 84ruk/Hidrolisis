#include "MqttManager.h"
#include "topics.h"
#include <time.h>

// ─── Singleton estático ────────────────────────────────────────────────────────
MqttManager* MqttManager::_instance = nullptr;

// ─── Callback estático para PubSubClient ──────────────────────────────────────
void MqttManager::mqttCallback(char* topic, byte* payload, unsigned int length) {
    if (!_instance || !_instance->_handler) return;

    JsonDocument doc;
    DeserializationError err = deserializeJson(doc, payload, length);
    if (err) {
        Serial.printf("[MQTT] JSON parse error: %s\n", err.c_str());
        return;
    }

    const char* cmd = doc["command"];
    if (!cmd) return;

    _instance->_handler(cmd, doc);
}

// ─── begin ────────────────────────────────────────────────────────────────────
void MqttManager::begin(const char* ssid, const char* password,
                         const char* broker, uint16_t port) {
    _instance = this;
    _ssid     = ssid;
    _password = password;
    _broker   = broker;
    _port     = port;

    _client.setServer(_broker, _port);
    _client.setCallback(mqttCallback);
    _client.setKeepAlive(60);

    connectWifi();
    connectMqtt();
}

// ─── loop ─────────────────────────────────────────────────────────────────────
void MqttManager::loop() {
    if (WiFi.status() != WL_CONNECTED) {
        connectWifi();
    }
    if (!_client.connected()) {
        connectMqtt();
    }
    _client.loop();
}

// ─── WiFi ─────────────────────────────────────────────────────────────────────
void MqttManager::connectWifi() {
    if (WiFi.status() == WL_CONNECTED) return;

    Serial.printf("[WiFi] Conectando a %s", _ssid);
    WiFi.begin(_ssid, _password);

    int attempts = 0;
    while (WiFi.status() != WL_CONNECTED && attempts < 20) {
        delay(500);
        Serial.print(".");
        attempts++;
    }

    if (WiFi.status() == WL_CONNECTED) {
        Serial.printf("\n[WiFi] Conectado: %s\n", WiFi.localIP().toString().c_str());
        // Sincronizar tiempo NTP (necesario para timestamps ISO 8601)
        configTime(0, 0, "pool.ntp.org", "time.nist.gov");
        Serial.println("[NTP] Sincronizando tiempo...");
    } else {
        Serial.println("\n[WiFi] Fallo de conexión");
    }
}

// ─── MQTT ─────────────────────────────────────────────────────────────────────
void MqttManager::connectMqtt() {
    if (_client.connected()) return;
    if (WiFi.status() != WL_CONNECTED) return;

    Serial.printf("[MQTT] Conectando a %s:%d...", _broker, _port);
    if (_client.connect(MQTT_CLIENT_ID)) {
        Serial.println(" OK");
        _client.subscribe(topicCommand().c_str(), 1);  // QoS 1 para comandos
        Serial.printf("[MQTT] Suscrito a %s\n", topicCommand().c_str());
    } else {
        Serial.printf(" error (rc=%d)\n", _client.state());
    }
}

// ─── Timestamp ────────────────────────────────────────────────────────────────
String MqttManager::getTimestamp() {
    time_t now;
    struct tm timeinfo;
    time(&now);
    gmtime_r(&now, &timeinfo);

    char buf[25];
    strftime(buf, sizeof(buf), "%Y-%m-%dT%H:%M:%S.000Z", &timeinfo);
    return String(buf);
}

// ─── Publicaciones ────────────────────────────────────────────────────────────

void MqttManager::publishTelemetry(float tempC, float pH,
                                    bool heaterOn, bool pumpActive,
                                    const char* state) {
    if (!_client.connected()) return;

    JsonDocument doc;
    doc["deviceId"]   = DEVICE_ID;
    doc["timestamp"]  = getTimestamp();
    doc["tempC"]      = roundf(tempC * 100) / 100.0f;
    doc["pH"]         = roundf(pH   * 100) / 100.0f;
    doc["heaterOn"]   = heaterOn;
    doc["pumpActive"] = pumpActive;
    doc["state"]      = state;

    char buf[256];
    serializeJson(doc, buf, sizeof(buf));
    _client.publish(topicTelemetry().c_str(), buf);  // QoS 0
}

void MqttManager::publishAlarm(const char* type, const char* severity,
                                 const char* message) {
    if (!_client.connected()) return;

    JsonDocument doc;
    doc["deviceId"]  = DEVICE_ID;
    doc["timestamp"] = getTimestamp();
    doc["type"]      = type;
    doc["severity"]  = severity;
    doc["message"]   = message;

    char buf[256];
    serializeJson(doc, buf, sizeof(buf));
    _client.publish(topicAlarm().c_str(), buf, true);  // QoS 1 (retain=false)
}

void MqttManager::publishEvent(const char* state) {
    if (!_client.connected()) return;

    JsonDocument doc;
    doc["deviceId"]  = DEVICE_ID;
    doc["timestamp"] = getTimestamp();
    doc["state"]     = state;

    char buf[128];
    serializeJson(doc, buf, sizeof(buf));
    _client.publish(topicEvent().c_str(), buf, true);  // QoS 1
}
