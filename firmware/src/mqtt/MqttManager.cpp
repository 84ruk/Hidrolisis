#include "MqttManager.h"
#include "topics.h"
#include "../config.h"
#include <time.h>

// ─── Singleton estático ────────────────────────────────────────────────────────
MqttManager* MqttManager::_instance = nullptr;

// ─── Callback estático para PubSubClient (API C) ──────────────────────────────
void MqttManager::mqttCallback(char* topic, byte* payload, unsigned int length) {
    if (!_instance) return;

    String topicStr(topic);
    const char* id = _instance->_mqttUser;

    // Limpieza retained (payload vacío) — no es un error.
    if (length == 0 || payload == nullptr) {
        return;
    }
    // Algunos brokers envían un solo byte nulo / espacio al limpiar retain.
    if (length <= 2) {
        bool onlyWhitespace = true;
        for (unsigned int i = 0; i < length; i++) {
            const char c = static_cast<char>(payload[i]);
            if (c != '\0' && c != ' ' && c != '\n' && c != '\r' && c != '\t') {
                onlyWhitespace = false;
                break;
            }
        }
        if (onlyWhitespace) return;
    }

    JsonDocument doc;
    DeserializationError err = deserializeJson(doc, payload, length);
    if (err) {
        LOG_INFO("[MQTT] JSON parse error en %s: %s\n", topic, err.c_str());
        return;
    }

    if (topicStr == topicCommand(id)) {
        const char* cmdRaw = doc["command"];
        if (cmdRaw && _instance->_commandHandler) {
            // Normalizar a MAYÚSCULAS: el panel envía "start"/"stop",
            // el firmware histórico espera "START"/"STOP".
            char cmd[32];
            size_t i = 0;
            for (; cmdRaw[i] && i + 1 < sizeof(cmd); i++) {
                const char c = cmdRaw[i];
                cmd[i] = (c >= 'a' && c <= 'z') ? static_cast<char>(c - 32) : c;
            }
            cmd[i] = '\0';
            _instance->_commandHandler(cmd, doc);
        }
    } else if (topicStr == topicConfig(id)) {
        _instance->handleConfig(doc);
    } else if (topicStr == topicCredentialsPrepare(id)) {
        _instance->handleLifecyclePrepare(doc);
    } else if (topicStr == topicCredentialsCommit(id)) {
        _instance->handleLifecycleCommit(doc);
    } else if (topicStr == topicCredentialsFinalize(id)) {
        _instance->handleLifecycleFinalize(doc);
    } else if (topicStr == topicCredentialsAbort(id)) {
        _instance->handleLifecycleAbort(doc);
    } else if (topicStr == topicCredentials(id)) {
        _instance->handleCredentials(doc);
    } else if (topicStr == topicOtaTrigger(id)) {
        _instance->handleOta(doc);
    }
}

bool MqttManager::useTls() const {
#ifdef BUILD_ENV_PROD
    return true;
#else
    return _port == 8883;
#endif
}

// ─── configureTls ─────────────────────────────────────────────────────────────
void MqttManager::configureTls() {
    if (!useTls()) {
        _client.setClient(_plainClient);
        LOG_INFO("[MQTT] Transporte TCP plano habilitado\n");
        return;
    }

    _client.setClient(_tlsClient);

#ifdef BUILD_ENV_PROD
    // Producción: verificación estricta del certificado del broker.
    // TLS_CA_CERT debe contener el certificado PEM de la CA raíz.
    _tlsClient.setCACert(TLS_CA_CERT);
    LOG_INFO("[TLS] Verificacion de certificado habilitada\n");
#else
    // Desarrollo: si hay CA cert configurada, usarla. Si no, skip verify.
  #ifdef TLS_DEV_SKIP_VERIFY
    if (TLS_DEV_SKIP_VERIFY) {
        _tlsClient.setInsecure();  // solo permitido en env:dev
        LOG_INFO("[TLS] ADVERTENCIA: verificacion de certificado deshabilitada (DEV)\n");
    } else {
        _tlsClient.setCACert(TLS_CA_CERT);
        LOG_INFO("[TLS] Verificacion de certificado habilitada (DEV con CA)\n");
    }
  #else
    _tlsClient.setCACert(TLS_CA_CERT);
  #endif
#endif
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

    configureTls();

    _client.setServer(_broker, _port);
    _client.setCallback(mqttCallback);
    _client.setKeepAlive(60);
    _client.setBufferSize(1024);

    connectWifi();
    connectMqtt();
}

// ─── updateCredentials ────────────────────────────────────────────────────────
void MqttManager::updateCredentials(const char* broker, uint16_t port,
                                    const char* mqttUser, const char* mqttPassword) {
    _broker       = broker;
    _port         = port;
    _mqttUser     = mqttUser;
    _mqttPassword = mqttPassword;

    // Desconectar limpiamente para que connectMqtt() use las nuevas credenciales
    if (_client.connected()) {
        _client.disconnect();
    }
    configureTls();
    _client.setServer(_broker, _port);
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

    LOG_INFO("[WiFi] Conectando a '%s'", _ssid);
    WiFi.begin(_ssid, _wifiPassword);

    int attempts = 0;
    while (WiFi.status() != WL_CONNECTED && attempts < 20) {
        delay(500);
        LOG_INFO(".");
        attempts++;
    }

    if (WiFi.status() == WL_CONNECTED) {
        LOG_INFO("\n[WiFi] Conectado — IP: %s\n", WiFi.localIP().toString().c_str());
        configTime(0, 0, "pool.ntp.org", "time.nist.gov");
        LOG_VERBOSE("[NTP] Sincronizando tiempo...\n");
    } else {
        LOG_INFO("\n[WiFi] Fallo de conexion\n");
    }
}

// ─── MQTT ─────────────────────────────────────────────────────────────────────
void MqttManager::connectMqtt() {
    if (_client.connected()) return;
    if (WiFi.status() != WL_CONNECTED) return;

    // El clientId MQTT debe ser único por dispositivo y estable entre reconexiones.
    // Usamos _mqttUser (= deviceId) como clientId. Si por alguna razón no está
    // disponible, generamos uno desde el MAC para evitar colisión con otro dispositivo.
    char clientId[24];
    if (_mqttUser && strlen(_mqttUser) > 0) {
        strncpy(clientId, _mqttUser, sizeof(clientId) - 1);
        clientId[sizeof(clientId) - 1] = '\0';
    } else {
        uint8_t mac[6];
        WiFi.macAddress(mac);
        snprintf(clientId, sizeof(clientId), "reactor-%02X%02X%02X", mac[3], mac[4], mac[5]);
    }

    LOG_INFO("[MQTT] Conectando a %s:%d (id: %s)...", _broker, _port, clientId);

    bool ok;
    if (_mqttUser && _mqttPassword) {
        ok = _client.connect(clientId, _mqttUser, _mqttPassword);
    } else {
        ok = _client.connect(clientId);
    }

    if (ok) {
        LOG_INFO(" OK\n");
        _client.subscribe(topicCommand(_mqttUser).c_str(),     1);
        _client.subscribe(topicConfig(_mqttUser).c_str(),      1);
        _client.subscribe(topicOtaTrigger(_mqttUser).c_str(),  1);
        _client.subscribe(topicCredentials(_mqttUser).c_str(), 1);  // F4-B legacy
        _client.subscribe(topicCredentialsPrepare(_mqttUser).c_str(),  1);
        _client.subscribe(topicCredentialsCommit(_mqttUser).c_str(),   1);
        _client.subscribe(topicCredentialsFinalize(_mqttUser).c_str(), 1);
        _client.subscribe(topicCredentialsAbort(_mqttUser).c_str(),    1);
        LOG_VERBOSE("[MQTT] Suscrito a command/config/ota/credentials(+lifecycle)\n");
    } else {
        LOG_INFO(" error (rc=%d)\n", _client.state());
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
        LOG_INFO("[CFG] Config recibida pero no hay handler registrado\n");
        return;
    }

    const int configVersion = doc["configVersion"] | 0;

    // ── Anti-replay: verificar issuedAt ──────────────────────────────────────
    // Protege contra retained messages muy antiguos que el broker reenvía
    // tras un reinicio o reconexión. Si NTP no está sincronizado, omitir.
    const char* issuedAt = doc["issuedAt"] | "";
    if (strlen(issuedAt) > 0) {
        struct tm tm{};
        // Formato esperado: "2026-03-28T12:00:00.000Z"
        if (strptime(issuedAt, "%Y-%m-%dT%H:%M:%S", &tm)) {
            time_t issuedEpoch = mktime(&tm);
            time_t now         = time(nullptr);
            // Solo verificar si NTP está sincronizado (epoch > año 2020)
            if (now > 1577836800L) {
                const long ageSec = (long)difftime(now, issuedEpoch);
                if (ageSec > (long)(CONFIG_MAX_AGE_MS / 1000)) {
                    LOG_INFO("[CFG] Config v%d RECHAZADA: issuedAt demasiado antiguo (%ld s)\n",
                             configVersion, ageSec);
                    const int ackVersion = configVersion > 0 ? configVersion : 1;
                    publishConfigAck(ackVersion, "rejected", "issuedAt too old", nullptr);
                    return;
                }
            }
        }
    }

    // ── Extraer hash del payload ──────────────────────────────────────────────
    // El device lo devuelve en el ACK para que el backend verifique integridad.
    _pendingConfigHash = doc["configHash"].as<String>();

    // ── Parsear campos de configuración ──────────────────────────────────────
    RuntimeConfig candidate;
    candidate.shuntOhms               = doc["shuntOhms"]               | candidate.shuntOhms;
    candidate.adsChannel               = doc["adsChannel"]               | candidate.adsChannel;
    candidate.tempRangeMin             = doc["tempRangeMin"]             | candidate.tempRangeMin;
    candidate.tempRangeMax             = doc["tempRangeMax"]             | candidate.tempRangeMax;
    candidate.pumpMlPerStep            = doc["pumpMlPerStep"]            | candidate.pumpMlPerStep;
    candidate.telemetryIntervalMs      = doc["telemetryIntervalMs"]      | candidate.telemetryIntervalMs;
    candidate.safetyTempMaxC           = doc["safetyTempMaxC"]           | candidate.safetyTempMaxC;
    candidate.pumpMaxPulsesHour        = doc["pumpMaxPulsesHour"]        | candidate.pumpMaxPulsesHour;
    {
        const char* mode = doc["sensorMode"] | "REQUIRED";
        candidate.sensorMode = (strcmp(mode, "COMMISSIONING") == 0) ? 1 : 0;
    }
    candidate.precheckTicks            = (uint8_t)constrain((int)(doc["precheckTicks"] | 3), 1, 30);
    // No usar `doc[x] | true`: con bool, `false | true` queda true en C++.
    if (doc["relaysActiveLow"].is<bool>()) {
        candidate.relaysActiveLow = doc["relaysActiveLow"].as<bool>();
    } else {
        candidate.relaysActiveLow = RELAYS_ACTIVE_LOW_DEFAULT;
    }
    candidate.defaultTargetTempC       = doc["defaultTargetTempC"]       | candidate.defaultTargetTempC;
    candidate.defaultPhMin             = doc["defaultPhMin"]             | candidate.defaultPhMin;
    candidate.defaultPhMax             = doc["defaultPhMax"]             | candidate.defaultPhMax;
    candidate.defaultReactionMin       = doc["defaultReactionMin"]       | candidate.defaultReactionMin;
    candidate.defaultInactivationTempC = doc["defaultInactivationTempC"] | candidate.defaultInactivationTempC;
    candidate.defaultInactivationMin   = doc["defaultInactivationMin"]   | candidate.defaultInactivationMin;
    candidate.configVersion            = configVersion;

    LOG_INFO("[CFG] Config v%d recibida (hash: %.8s...)\n",
             configVersion, _pendingConfigHash.c_str());
    _configHandler(candidate, configVersion);
}

// ─── Publicaciones de proceso ──────────────────────────────────────────────────

void MqttManager::publishTelemetry(float tempC, float pH,
                                    bool heaterOn, bool pumpActive,
                                    const char* state) {
    if (!_client.connected()) return;

    JsonDocument doc;
    doc["deviceId"]   = _mqttUser;
    doc["timestamp"]  = getTimestamp();
    doc["tempC"]      = roundf(tempC * 100) / 100.0f;
    doc["pH"]         = roundf(pH   * 100) / 100.0f;
    doc["heaterOn"]   = heaterOn;
    doc["pumpActive"] = pumpActive;
    doc["state"]      = state;

    char buf[256];
    serializeJson(doc, buf, sizeof(buf));
    _client.publish(topicTelemetry(_mqttUser).c_str(), buf);  // QoS 0
}

void MqttManager::publishAlarm(const char* type, const char* severity,
                                 const char* message) {
    if (!_client.connected()) return;

    JsonDocument doc;
    doc["deviceId"]  = _mqttUser;
    doc["timestamp"] = getTimestamp();
    doc["type"]      = type;
    doc["severity"]  = severity;
    doc["message"]   = message;

    char buf[256];
    serializeJson(doc, buf, sizeof(buf));
    _client.publish(topicAlarm(_mqttUser).c_str(), buf, false);
}

void MqttManager::publishEvent(const char* state) {
    if (!_client.connected()) return;

    JsonDocument doc;
    doc["deviceId"]  = _mqttUser;
    doc["timestamp"] = getTimestamp();
    doc["state"]     = state;

    char buf[128];
    serializeJson(doc, buf, sizeof(buf));
    _client.publish(topicEvent(_mqttUser).c_str(), buf, false);
}

// ─── Publicaciones de gestión ──────────────────────────────────────────────────

void MqttManager::publishHeartbeat(const char* firmwareVersion,
                                    uint32_t freeHeapBytes,
                                    uint32_t uptimeSeconds,
                                    int configVersion) {
    if (!_client.connected()) return;

    JsonDocument doc;
    doc["deviceId"]        = _mqttUser;
    doc["timestamp"]       = getTimestamp();
    doc["firmwareVersion"] = firmwareVersion;
    doc["freeHeapBytes"]   = freeHeapBytes;
    doc["uptimeSeconds"]   = uptimeSeconds;
    doc["configVersion"]   = configVersion;
    doc["ipAddress"]       = WiFi.localIP().toString();
    // MAC se incluye en heartbeat para identificación de dispositivo — no es secreto
    doc["macAddress"]      = WiFi.macAddress();

    char buf[384];
    serializeJson(doc, buf, sizeof(buf));
    _client.publish(topicHeartbeat(_mqttUser).c_str(), buf);  // QoS 0
    LOG_INFO("[HB] Heartbeat v%d heap=%u\n", configVersion, freeHeapBytes);
}

// ─── handleCredentials ────────────────────────────────────────────────────────
/**
 * Invocado cuando el backend envía nuevas credenciales MQTT (F4-B).
 *
 * Protocolo:
 *   1. Backend publica { rotationId, username, password, host, port }
 *      en reactor/{id}/credentials (QoS 1, NOT retained).
 *   2. El device guarda en NVS (via _credentialsHandler, que usa atomic slots).
 *   3. El device publica ACK con publishCredentialsAck(rotationId, "saved").
 *   4. El backend recibe ACK → actualiza EMQX → el device reconecta.
 *
 * Si el handler no está registrado, se ignora el mensaje y no se publica ACK.
 * El backend reintentará si no recibe ACK dentro del timeout configurado.
 */
void MqttManager::handleCredentials(const JsonDocument& doc) {
    const char* rotationId = doc["rotationId"] | "";
    const char* username   = doc["username"]   | "";
    const char* password   = doc["password"]   | "";
    const char* host       = doc["host"]       | "";
    const int   port       = doc["port"]       | (int)MQTT_PORT_DEFAULT;

    if (strlen(rotationId) == 0 || strlen(username) == 0 ||
        strlen(password)   == 0 || strlen(host)     == 0) {
        LOG_INFO("[CRED] Payload de credenciales incompleto — ignorando\n");
        return;
    }

    LOG_INFO("[CRED] Rotacion recibida (rotationId: %.8s...) host: %s:%d usuario: %s\n",
             rotationId, host, port, username);
    LOG_SENSITIVE("newPassword", password);

    if (!_credentialsHandler) {
        LOG_INFO("[CRED] Sin handler registrado — ignorando rotacion\n");
        return;
    }

    _credentialsHandler(rotationId, username, password, host, (uint16_t)port);
    // El handler es responsable de llamar publishCredentialsAck() y reconectar.
}

void MqttManager::publishCredentialsAck(const char* rotationId, const char* status) {
    if (!_client.connected()) return;

    JsonDocument doc;
    doc["deviceId"]        = _mqttUser;
    doc["rotationId"]      = rotationId;
    doc["status"]          = status;
    doc["timestamp"]       = getTimestamp();
    doc["firmwareVersion"] = FIRMWARE_VERSION;

    char buf[256];
    serializeJson(doc, buf, sizeof(buf));
    _client.publish(topicCredentialsAck(_mqttUser).c_str(), buf, false);
    LOG_INFO("[CRED] ACK: %s (rotationId: %.8s...)\n", status, rotationId);
}

void MqttManager::handleLifecyclePrepare(const JsonDocument& doc) {
    const char* rotationId = doc["rotationId"] | "";
    const char* password   = doc["password"]   | "";
    if (strlen(rotationId) == 0 || strlen(password) == 0) {
        LOG_INFO("[LIFE] prepare incompleto — ignorando\n");
        return;
    }
    // Nunca loguear password
    LOG_INFO("[LIFE] prepare rotation %.8s…\n", rotationId);
    if (!_lifecyclePrepareHandler) {
        LOG_INFO("[LIFE] sin prepare handler\n");
        return;
    }
    _lifecyclePrepareHandler(rotationId, password);
}

void MqttManager::handleLifecycleCommit(const JsonDocument& doc) {
    const char* rotationId = doc["rotationId"] | "";
    if (strlen(rotationId) == 0) return;
    LOG_INFO("[LIFE] commit rotation %.8s…\n", rotationId);
    if (_lifecycleCommitHandler) _lifecycleCommitHandler(rotationId);
}

void MqttManager::handleLifecycleFinalize(const JsonDocument& doc) {
    const char* rotationId = doc["rotationId"] | "";
    if (strlen(rotationId) == 0) return;
    LOG_INFO("[LIFE] finalize rotation %.8s…\n", rotationId);
    if (_lifecycleFinalizeHandler) _lifecycleFinalizeHandler(rotationId);
}

void MqttManager::handleLifecycleAbort(const JsonDocument& doc) {
    const char* rotationId = doc["rotationId"] | "";
    if (strlen(rotationId) == 0) return;
    LOG_INFO("[LIFE] abort rotation %.8s…\n", rotationId);
    if (_lifecycleAbortHandler) _lifecycleAbortHandler(rotationId);
}

void MqttManager::publishCredentialsSaved(const char* rotationId, const char* status) {
    if (!_client.connected()) return;
    JsonDocument doc;
    doc["rotationId"] = rotationId;
    doc["status"]     = status;
    char buf[192];
    serializeJson(doc, buf, sizeof(buf));
    _client.publish(topicCredentialsSaved(_mqttUser).c_str(), buf, false);
    LOG_INFO("[LIFE] saved status=%s rotation %.8s…\n", status, rotationId);
}

void MqttManager::publishCredentialsConnected(const char* rotationId) {
    if (!_client.connected()) return;
    JsonDocument doc;
    doc["rotationId"] = rotationId;
    char buf[128];
    serializeJson(doc, buf, sizeof(buf));
    _client.publish(topicCredentialsConnected(_mqttUser).c_str(), buf, false);
    LOG_INFO("[LIFE] connected rotation %.8s…\n", rotationId);
}

void MqttManager::publishCredentialsFinalized(const char* rotationId) {
    if (!_client.connected()) return;
    JsonDocument doc;
    doc["rotationId"] = rotationId;
    char buf[128];
    serializeJson(doc, buf, sizeof(buf));
    _client.publish(topicCredentialsFinalized(_mqttUser).c_str(), buf, false);
    LOG_INFO("[LIFE] finalized rotation %.8s…\n", rotationId);
}

// ─── handleOta ────────────────────────────────────────────────────────────────
/**
 * Invocado cuando el backend envía un trigger OTA (F6-A).
 *
 * Protocolo (backend → device):
 *   Topic: reactor/{deviceId}/ota/trigger (QoS 1, NOT retained)
 *   Payload: { updateId, version, versionInt, url, sha256 }
 *
 * Si el handler OTA no está registrado, se ignora y se loguea un aviso.
 * OtaManager publica el estado vía publishOtaStatus() durante el proceso.
 */
void MqttManager::handleOta(const JsonDocument& doc) {
    if (!_otaHandler) {
        LOG_INFO("[OTA] Trigger recibido pero no hay handler registrado\n");
        return;
    }
    const char* updateId = doc["updateId"] | "unknown";
    LOG_INFO("[OTA] Trigger recibido (updateId: %.8s...)\n", updateId);
    _otaHandler(doc);
}

void MqttManager::publishOtaStatus(const char* updateId,
                                    const char* status,
                                    const char* detail) {
    if (!_client.connected()) return;

    JsonDocument doc;
    doc["deviceId"]        = _mqttUser;
    doc["updateId"]        = updateId;
    doc["status"]          = status;
    doc["firmwareVersion"] = FIRMWARE_VERSION;
    doc["timestamp"]       = getTimestamp();

    if (detail && strlen(detail) > 0) {
        doc["detail"] = detail;
    }

    char buf[300];
    serializeJson(doc, buf, sizeof(buf));
    _client.publish(topicOtaStatus(_mqttUser).c_str(), buf, false);
    LOG_INFO("[OTA] Status publicado: %s (updateId: %.8s...)\n", status, updateId);
}

void MqttManager::publishConfigAck(int configVersion,
                                    const char* status,
                                    const char* reason,
                                    const char* rejectedFields) {
    if (!_client.connected()) return;

    JsonDocument doc;
    doc["deviceId"]        = _mqttUser;
    doc["configVersion"]   = configVersion;
    doc["status"]          = status;
    doc["timestamp"]       = getTimestamp();
    doc["firmwareVersion"] = FIRMWARE_VERSION;

    if (reason && strlen(reason) > 0) {
        doc["reason"] = reason;
    }
    if (rejectedFields && strlen(rejectedFields) > 0) {
        doc["rejectedFields"] = rejectedFields;
    }

    // Incluir hash del config recibido para que el backend verifique integridad.
    // Se consume una sola vez: la próxima llamada no lo incluirá si no hay nuevo config.
    if (_pendingConfigHash.length() > 0) {
        doc["configHash"]    = _pendingConfigHash;
        _pendingConfigHash   = "";
    }

    char buf[512];
    serializeJson(doc, buf, sizeof(buf));
    _client.publish(topicConfigAck(_mqttUser).c_str(), buf, false);
    LOG_INFO("[CFG] ACK: %s v%d\n", status, configVersion);
}
