#include "MqttManager.h"
#include "topics.h"
#include "../config.h"
#include <time.h>

// ─── Singleton estático ────────────────────────────────────────────────────────
MqttManager* MqttManager::_instance = nullptr;

// ─── Callback estático para PubSubClient (API C) ──────────────────────────────
void MqttManager::mqttCallback(char* topic, byte* payload, unsigned int length) {
    if (!_instance) return;

    JsonDocument doc;
    DeserializationError err = deserializeJson(doc, payload, length);
    if (err) {
        Serial.printf("[MQTT] JSON parse error en %s: %s\n", topic, err.c_str());
        return;
    }

    String topicStr(topic);

    if (topicStr == topicCommand()) {
        const char* cmd = doc["command"];
        if (cmd && _instance->_commandHandler) {
            _instance->_commandHandler(cmd, doc);
        }
    } else if (topicStr == topicConfig()) {
        // Mensaje vacío = limpieza de retained anterior (ignorar)
        if (length == 0) return;
        _instance->handleConfig(doc);
    }
    // topicOtaTrigger: reservado para Sprint 2
}

// ─── begin ────────────────────────────────────────────────────────────────────
void MqttManager::begin(const char* ssid, const char* wifiPassword,
                         const char* broker, uint16_t port,
                         const char* mqttUser, const char* mqttPassword) {
    _instance     = this;
    _ssid         = ssid;
    _wifiPassword = wifiPassword;
    _broker       = broker;
    _port         = port;
    _mqttUser     = mqttUser;
    _mqttPassword = mqttPassword;

    _client.setServer(_broker, _port);
    _client.setCallback(mqttCallback);
    _client.setKeepAlive(60);
    _client.setBufferSize(1024);  // Config payloads pueden ser grandes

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
    WiFi.begin(_ssid, _wifiPassword);

    int attempts = 0;
    while (WiFi.status() != WL_CONNECTED && attempts < 20) {
        delay(500);
        Serial.print(".");
        attempts++;
    }

    if (WiFi.status() == WL_CONNECTED) {
        Serial.printf("\n[WiFi] Conectado: %s\n", WiFi.localIP().toString().c_str());
        configTime(0, 0, "pool.ntp.org", "time.nist.gov");
        Serial.println("[NTP] Sincronizando tiempo...");
    } else {
        Serial.println("\n[WiFi] Fallo de conexion");
    }
}

// ─── MQTT ─────────────────────────────────────────────────────────────────────
void MqttManager::connectMqtt() {
    if (_client.connected()) return;
    if (WiFi.status() != WL_CONNECTED) return;

    Serial.printf("[MQTT] Conectando a %s:%d...", _broker, _port);

    bool ok;
    if (_mqttUser && _mqttPassword) {
        ok = _client.connect(MQTT_CLIENT_ID, _mqttUser, _mqttPassword);
    } else {
        ok = _client.connect(MQTT_CLIENT_ID);
    }

    if (ok) {
        Serial.println(" OK");
        // Proceso
        _client.subscribe(topicCommand().c_str(), 1);
        // Gestión de dispositivos
        _client.subscribe(topicConfig().c_str(),     1);  // Config push con retain
        _client.subscribe(topicOtaTrigger().c_str(), 1);  // OTA trigger (Sprint 2)
        Serial.printf("[MQTT] Suscrito a %s, %s\n",
                      topicConfig().c_str(), topicCommand().c_str());
    } else {
        Serial.printf(" error (rc=%d)\n", _client.state());
    }
}

// ─── Timestamp ISO 8601 ───────────────────────────────────────────────────────
String MqttManager::getTimestamp() {
    time_t now;
    struct tm timeinfo;
    time(&now);
    gmtime_r(&now, &timeinfo);

    char buf[25];
    strftime(buf, sizeof(buf), "%Y-%m-%dT%H:%M:%S.000Z", &timeinfo);
    return String(buf);
}

// ─── handleConfig ─────────────────────────────────────────────────────────────
void MqttManager::handleConfig(const JsonDocument& doc) {
    if (!_configHandler) {
        Serial.println("[CFG] Config recibida pero no hay handler registrado");
        return;
    }

    RuntimeConfig candidate;
    int configVersion = doc["configVersion"] | 0;

    candidate.shuntOhms               = doc["shuntOhms"]               | candidate.shuntOhms;
    candidate.adsChannel               = doc["adsChannel"]               | candidate.adsChannel;
    candidate.tempRangeMin             = doc["tempRangeMin"]             | candidate.tempRangeMin;
    candidate.tempRangeMax             = doc["tempRangeMax"]             | candidate.tempRangeMax;
    candidate.pumpMlPerStep            = doc["pumpMlPerStep"]            | candidate.pumpMlPerStep;
    candidate.telemetryIntervalMs      = doc["telemetryIntervalMs"]      | candidate.telemetryIntervalMs;
    candidate.safetyTempMaxC           = doc["safetyTempMaxC"]           | candidate.safetyTempMaxC;
    candidate.pumpMaxPulsesHour        = doc["pumpMaxPulsesHour"]        | candidate.pumpMaxPulsesHour;
    candidate.defaultTargetTempC       = doc["defaultTargetTempC"]       | candidate.defaultTargetTempC;
    candidate.defaultPhMin             = doc["defaultPhMin"]             | candidate.defaultPhMin;
    candidate.defaultPhMax             = doc["defaultPhMax"]             | candidate.defaultPhMax;
    candidate.defaultReactionMin       = doc["defaultReactionMin"]       | candidate.defaultReactionMin;
    candidate.defaultInactivationTempC = doc["defaultInactivationTempC"] | candidate.defaultInactivationTempC;
    candidate.defaultInactivationMin   = doc["defaultInactivationMin"]   | candidate.defaultInactivationMin;
    candidate.configVersion            = configVersion;

    Serial.printf("[CFG] Config recibida v%d\n", configVersion);
    _configHandler(candidate, configVersion);
}

// ─── Publicaciones de proceso ──────────────────────────────────────────────────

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
    _client.publish(topicAlarm().c_str(), buf, false);  // QoS 0 (PubSubClient no soporta QoS 1 aqui)
}

void MqttManager::publishEvent(const char* state) {
    if (!_client.connected()) return;

    JsonDocument doc;
    doc["deviceId"]  = DEVICE_ID;
    doc["timestamp"] = getTimestamp();
    doc["state"]     = state;

    char buf[128];
    serializeJson(doc, buf, sizeof(buf));
    _client.publish(topicEvent().c_str(), buf, false);
}

// ─── Publicaciones de gestión ──────────────────────────────────────────────────

void MqttManager::publishHeartbeat(const char* firmwareVersion,
                                    uint32_t freeHeapBytes,
                                    uint32_t uptimeSeconds,
                                    int configVersion) {
    if (!_client.connected()) return;

    JsonDocument doc;
    doc["deviceId"]       = DEVICE_ID;
    doc["timestamp"]      = getTimestamp();
    doc["firmwareVersion"]= firmwareVersion;
    doc["freeHeapBytes"]  = freeHeapBytes;
    doc["uptimeSeconds"]  = uptimeSeconds;
    doc["configVersion"]  = configVersion;
    doc["ipAddress"]      = WiFi.localIP().toString();
    doc["macAddress"]     = WiFi.macAddress();

    char buf[384];
    serializeJson(doc, buf, sizeof(buf));
    _client.publish(topicHeartbeat().c_str(), buf);  // QoS 0
    Serial.printf("[HB] Heartbeat enviado v%d heap=%u\n", configVersion, freeHeapBytes);
}

void MqttManager::publishConfigAck(int configVersion,
                                    const char* status,
                                    const char* reason,
                                    const char* rejectedFields) {
    if (!_client.connected()) return;

    JsonDocument doc;
    doc["deviceId"]      = DEVICE_ID;
    doc["configVersion"] = configVersion;
    doc["status"]        = status;
    doc["timestamp"]     = getTimestamp();
    doc["firmwareVersion"] = FIRMWARE_VERSION;

    if (reason && strlen(reason) > 0) {
        doc["reason"] = reason;
    }
    if (rejectedFields && strlen(rejectedFields) > 0) {
        doc["rejectedFields"] = rejectedFields;
    }

    char buf[512];
    serializeJson(doc, buf, sizeof(buf));
    _client.publish(topicConfigAck().c_str(), buf, false);
    Serial.printf("[CFG] ACK enviado: %s v%d\n", status, configVersion);
}
