#include <Arduino.h>
#include <Wire.h>
#include <WiFi.h>
#include "config.h"
#include "safety_limits.h"
#include "sensors/TemperatureSensor.h"
#include "sensors/PhSensor.h"
#include "actuators/Heater.h"
#include "actuators/DosingPump.h"
#include "state_machine/ReactorFSM.h"
#include "mqtt/MqttManager.h"
#include "safety/SafetyRules.h"
#include "config/NvsConfig.h"
#include "config/ConfigValidator.h"
#include "config/MqttCredentials.h"
#include "config/WifiCredentials.h"
#include "mqtt/CredentialLifecyclePolicy.h"
#include "provision/Provisioning.h"
#include "ota/OtaManager.h"

// ─── Instancias globales ───────────────────────────────────────────────────────
static TemperatureSensor tempSensor;
static PhSensor          phSensor;
static Heater            heater(HEATER_PIN);
static DosingPump        pump(PUMP_STEP_PIN);
static ReactorFSM        fsm(heater, pump);
static MqttManager       mqtt;
static SafetyRules       safety;
static NvsConfig         nvsConfig;
static OtaManager        ota;

// ─── Config en runtime ────────────────────────────────────────────────────────
// Se carga de NVS al boot. Se actualiza cuando llega un config push del backend.
static RuntimeConfig runtimeCfg;

static unsigned long lastTelemetryMs  = 0;
static unsigned long lastHeartbeatMs  = 0;

#define HEARTBEAT_INTERVAL_MS  30000UL  // 30 segundos

// ─── Handler de config MQTT ───────────────────────────────────────────────────
/**
 * Invocado por MqttManager cuando llega un mensaje en reactor/{id}/config.
 * Flujo:
 *   1. Validar contra safety_limits.h y coherencia lógica (ConfigValidator)
 *   2. Si rechazada → publishConfigAck(rejected) y retornar
 *   3. Si ya aplicada (misma versión) → publishConfigAck(already_applied)
 *   4. Si nueva → guardar en NVS → publicar ACK(applied) → actualizar runtimeCfg
 */
static void handleConfigPush(const RuntimeConfig& candidate, int configVersion) {
    const int currentVersion = nvsConfig.getVersion();

    // ── Versión ya aplicada ───────────────────────────────────────────────────
    if (configVersion == currentVersion) {
        Serial.printf("[CFG] Config v%d ya aplicada — ignorando\n", configVersion);
        mqtt.publishConfigAck(configVersion, "already_applied");
        return;
    }

    // ── Validación ────────────────────────────────────────────────────────────
    ConfigValidationResult result = ConfigValidator::validate(candidate);
    if (!result.ok) {
        Serial.printf("[CFG] Config v%d RECHAZADA: %s\n", configVersion, result.reason.c_str());
        mqtt.publishConfigAck(configVersion, "rejected",
                              result.reason.c_str(),
                              result.rejectedFields.c_str());
        return;
    }

    // ── Persistir en NVS (escritura atómica de dos namespaces) ───────────────
    if (!nvsConfig.save(candidate)) {
        Serial.printf("[CFG] Error al guardar config v%d en NVS\n", configVersion);
        mqtt.publishConfigAck(configVersion, "rejected",
                              "Error al escribir en NVS",
                              nullptr);
        return;
    }

    // ── Aplicar en runtime ────────────────────────────────────────────────────
    runtimeCfg = candidate;
    pump.calibrate(runtimeCfg.pumpMlPerStep);
    safety.setLimits(runtimeCfg.safetyTempMaxC, runtimeCfg.pumpMaxPulsesHour);
    fsm.setSensorMode(runtimeCfg.sensorMode == 1 ? SensorMode::Commissioning : SensorMode::Required);
    fsm.setPrecheckTicks(runtimeCfg.precheckTicks);
    heater.setActiveLow(runtimeCfg.relaysActiveLow);
    pump.setActiveLow(runtimeCfg.relaysActiveLow);
    if (runtimeCfg.sensorMode == 1) {
        Serial.println("[CFG] sensorMode=COMMISSIONING — proceso permitido sin sensores (solo banco/demo)");
    }
    Serial.printf("[CFG] relaysActiveLow=%s (GPIO%d calentador, GPIO%d bomba)\n",
                  runtimeCfg.relaysActiveLow ? "true" : "false",
                  HEATER_PIN, PUMP_STEP_PIN);

    mqtt.publishConfigAck(configVersion, "applied");
    Serial.printf("[CFG] Config v%d aplicada OK\n", configVersion);
}

// ─── Handler de rotación de credenciales MQTT (F4-B) ─────────────────────────
/**
 * Invocado cuando el backend envía nuevas credenciales MQTT.
 *
 * Flujo:
 *   1. Guardar nuevas credenciales en NVS (slot atómico)
 *   2. Publicar ACK ("saved") para que el backend revoque las antiguas
 *   3. Marcar pendiente de reconexión — se procesa en loop() en el siguiente tick
 *
 * La reconexión no ocurre aquí directamente porque estamos dentro del callback
 * de PubSubClient, y llamar a _client.disconnect() dentro del callback puede
 * causar comportamiento indefinido.
 */
static bool _credentialsPendingReconnect = false;
static MqttCredentials _pendingNewCreds{};

// ── F4 credential lifecycle (NVS-A) ───────────────────────────────────────────
static CredentialLifecycleState _lifeState{};
static bool _lifeReconnectPending = false;
static bool _lifePublishConnectedPending = false;
static char _lifeConnectedRid[33] = {};
static MqttCredentials _lifeReconnectCreds{};

static void handleLifecyclePrepare(const char* rotationId, const char* password) {
    const SavePendingResult sp = MqttCredStore::savePending(rotationId, password);
    if (sp == SavePendingResult::Conflict ||
        sp == SavePendingResult::InvalidArgs ||
        sp == SavePendingResult::PersistFailed) {
        mqtt.publishCredentialsSaved(rotationId, "error");
        return;
    }
    // Saved o Idempotent — activo intacto; responder saved
    credentialLifecycleOnPrepare(_lifeState, rotationId, true);
    mqtt.publishCredentialsSaved(rotationId, "saved");
}

static void handleLifecycleCommit(const char* rotationId) {
    const auto pol = credentialLifecycleOnCommit(_lifeState, rotationId, millis());
    if (!pol.accepted) {
        LOG_INFO("[LIFE] commit ignorado\n");
        return;
    }

    char rid[33] = {};
    char pass[129] = {};
    if (!MqttCredStore::loadPending(rid, sizeof(rid), pass, sizeof(pass))) {
        LOG_INFO("[LIFE] commit: pending no disponible\n");
        return;
    }

    const MqttCredentials active = MqttCredStore::load();
    if (!active.provisioned) {
        LOG_INFO("[LIFE] commit: sin credenciales activas\n");
        return;
    }

    _lifeReconnectCreds = active;
    strncpy(_lifeReconnectCreds.password, pass, sizeof(_lifeReconnectCreds.password) - 1);
    _lifeReconnectCreds.password[sizeof(_lifeReconnectCreds.password) - 1] = '\0';
    strncpy(_lifeConnectedRid, rotationId, sizeof(_lifeConnectedRid) - 1);
    _lifeConnectedRid[sizeof(_lifeConnectedRid) - 1] = '\0';
    _lifeReconnectPending = true;
    _lifePublishConnectedPending = true;
}

static void handleLifecycleFinalize(const char* rotationId) {
    // Orden obligatorio: promote durable ANTES de finalized
    const bool promoted = MqttCredStore::promotePending(rotationId);
    const auto pol = credentialLifecycleOnFinalize(_lifeState, rotationId, promoted);
    if (!pol.emitFinalized) {
        LOG_INFO("[LIFE] finalize sin emit (promote=%d)\n", promoted ? 1 : 0);
        return;
    }
    mqtt.publishCredentialsFinalized(rotationId);
    // Alinear in-memory reconnect a activo promovido
    _lifeReconnectCreds = MqttCredStore::load();
}

static void handleLifecycleAbort(const char* rotationId) {
    if (!MqttCredStore::clearPending(rotationId)) {
        LOG_INFO("[LIFE] abort rechazado (mismatch)\n");
        return;
    }
    credentialLifecycleOnAbort(_lifeState, rotationId);
    _lifePublishConnectedPending = false;
    _lifeReconnectCreds = MqttCredStore::load();
    if (_lifeReconnectCreds.provisioned) {
        _lifeReconnectPending = true;
    }
}

static void handleCredentialsRotation(const char* rotationId,
                                       const char* newUsername,
                                       const char* newPassword,
                                       const char* newHost,
                                       uint16_t    newPort) {
    // Construir nuevas credenciales
    MqttCredentials newCreds{};
    strncpy(newCreds.host,     newHost,     sizeof(newCreds.host)     - 1);
    strncpy(newCreds.username, newUsername, sizeof(newCreds.username) - 1);
    strncpy(newCreds.password, newPassword, sizeof(newCreds.password) - 1);
    newCreds.port        = newPort;
    newCreds.provisioned = true;

    // Obtener versión actual para incrementar
    const uint32_t newVersion = (uint32_t)nvsConfig.getVersion() + 1;

    if (!MqttCredStore::save(newCreds, newVersion)) {
        LOG_INFO("[CRED] Error guardando nuevas credenciales en NVS\n");
        mqtt.publishCredentialsAck(rotationId, "error");
        return;
    }

    LOG_INFO("[CRED] Nuevas credenciales guardadas en NVS v%u\n", newVersion);

    // Publicar ACK — el backend procederá a revocar las credenciales antiguas en EMQX
    mqtt.publishCredentialsAck(rotationId, "saved");

    // Guardar para reconexión y marcar flag — se procesa en loop()
    _pendingNewCreds             = newCreds;
    _credentialsPendingReconnect = true;
}

// ─── Handler de comandos MQTT ─────────────────────────────────────────────────
static void handleCommand(const char* cmd, const JsonDocument& doc) {
    // cmd ya viene normalizado a MAYÚSCULAS desde MqttManager.
    Serial.printf("[CMD] %s\n", cmd);

    if (strcmp(cmd, "START") == 0) {
        // Si ya hay proceso, reiniciar: detener limpio y arrancar de nuevo.
        // Evita el callejón "[CMD] Ignorado: no IDLE" cuando la UI reenvía START.
        if (fsm.state() != ReactorState::IDLE) {
            Serial.printf("[CMD] START con estado %s — reiniciando proceso\n",
                          reactorStateStr(fsm.state()));
            fsm.abort();
            safety.reset();
            mqtt.publishEvent("IDLE");
        }
        RecipeParams recipe;
        recipe.targetTempC        = doc["targetTempC"]            | runtimeCfg.defaultTargetTempC;
        recipe.pHMin              = doc["pHMin"]                  | runtimeCfg.defaultPhMin;
        recipe.pHMax              = doc["pHMax"]                  | runtimeCfg.defaultPhMax;
        recipe.reactionDurMin     = doc["reactionDurationMin"]    | runtimeCfg.defaultReactionMin;
        recipe.inactivationTempC  = doc["inactivationTempC"]      | runtimeCfg.defaultInactivationTempC;
        recipe.inactivationDurMin = doc["inactivationDurationMin"]| runtimeCfg.defaultInactivationMin;
        safety.reset();
        fsm.begin(recipe);
        mqtt.publishEvent("PRECHECK");
        Serial.printf("[FSM] Iniciado — %.1f°C | pH %.1f-%.1f | %d min\n",
                      recipe.targetTempC, recipe.pHMin, recipe.pHMax, recipe.reactionDurMin);

    } else if (strcmp(cmd, "STOP") == 0) {
        fsm.abort();
        safety.reset();
        mqtt.publishEvent("IDLE");
        Serial.println("[FSM] Proceso detenido");

    } else if (strcmp(cmd, "EMERGENCY_STOP") == 0) {
        fsm.emergencyStop();
        safety.reset();
        mqtt.publishAlarm("EMERGENCY_STOP", "CRITICAL",
                          "Parada de emergencia activada desde panel de control");
        mqtt.publishEvent("IDLE");
        Serial.println("[FSM] PARADA DE EMERGENCIA");

    } else if (strcmp(cmd, "CALIBRATE_PUMP") == 0) {
        float mlPerStep = doc["mlPerStep"] | runtimeCfg.pumpMlPerStep;
        pump.calibrate(mlPerStep);
        Serial.printf("[PUMP] Calibracion: %.4f mL/pulso\n", mlPerStep);

    } else if (strcmp(cmd, "TEST_RELAY") == 0) {
        // Pulso de prueba hardware (commissioning). channel: "heater" | "pump" | "both"
        const char* channel = doc["channel"] | "both";
        const uint32_t ms = (uint32_t)constrain((int)(doc["ms"] | 1000), 100, 5000);
        Serial.printf("[CMD] TEST_RELAY channel=%s ms=%lu activeLow=%d heaterPin=%d pumpPin=%d\n",
                      channel, (unsigned long)ms, (int)runtimeCfg.relaysActiveLow,
                      HEATER_PIN, PUMP_STEP_PIN);
        Serial.println("[CMD] Waveshare 6CH: CH1=GPIO1 CH2=GPIO2 | activo-HIGH (relaysActiveLow=false)");
        Serial.println("[CMD] Modulo externo: cablea IN a esos GPIO + GND comun + VCC");
        if (strcmp(channel, "pump") == 0 || strcmp(channel, "both") == 0) {
            Serial.println("[CMD] TEST bomba: pulso activo");
            pump.pulse();
            delay(ms);
        }
        if (strcmp(channel, "heater") == 0 || strcmp(channel, "both") == 0) {
            Serial.println("[CMD] TEST calentador: ON");
            heater.on();
            delay(ms);
            heater.off();
            Serial.println("[CMD] TEST calentador: OFF");
        }
        // Barrido crudo por si la polaridad configurada no coincide con el hardware
        if (doc["sweep"] | false) {
            Serial.println("[CMD] TEST sweep raw GPIO (escucha clicks)");
            for (uint8_t pin : { (uint8_t)HEATER_PIN, (uint8_t)PUMP_STEP_PIN }) {
                pinMode(pin, OUTPUT);
                digitalWrite(pin, HIGH);
                Serial.printf("[CMD] GPIO%u=HIGH\n", pin);
                delay(800);
                digitalWrite(pin, LOW);
                Serial.printf("[CMD] GPIO%u=LOW\n", pin);
                delay(800);
                pinMode(pin, INPUT);
            }
            heater.setActiveLow(runtimeCfg.relaysActiveLow);
            pump.setActiveLow(runtimeCfg.relaysActiveLow);
            heater.off();
        }
    }
}

// ─── Helpers de provisioning ──────────────────────────────────────────────────

/**
 * Flujo de provisioning inicial via portal SoftAP captivo.
 *
 * El operador conecta su teléfono al AP "reactor-setup-XXYY",
 * ingresa WiFi, token y URL del backend (http://IP:3001/provision).
 * La URL se guarda en NVS — no hace falta reflash al cambiar de IP.
 */
static void runProvisioningAndRestart() {
    LOG_INFO("[PROVISION] Primer arranque — sin credenciales MQTT en NVS\n");
    LOG_INFO("[PROVISION] Abriendo portal de configuracion...\n");

    // PROVISION_URL compile-time es solo hint/prefill; SoftAP + NVS mandan.
    const bool ok = Provisioning::run(PROVISION_URL);

    if (ok) {
        LOG_INFO("[PROVISION] Exito. Reiniciando con nuevas credenciales...\n");
        delay(1000);
        ESP.restart();
    } else {
        LOG_INFO("[PROVISION] Fallo. Reiniciando en 60s para volver al portal o esperar accion del operador...\n");
        delay(60000);
        ESP.restart();
    }
}

static bool isLoopbackHost(const char* host) {
    return host &&
           (strcmp(host, "localhost") == 0 ||
            strcmp(host, "127.0.0.1") == 0 ||
            strcmp(host, "::1") == 0);
}

// ─── Setup ────────────────────────────────────────────────────────────────────
void setup() {
    Serial.begin(115200);
    Serial.println();
    Serial.println("[BOOT] 1 after Serial.begin");
    delay(200);

    Serial.println("[BOOT] 2 before config");
    delay(200);

    delay(500);
    LOG_INFO("\n=== Reactor de Hidrolisis Enzimatica ===\n");
    LOG_INFO("[FW] Version: %s\n", FIRMWARE_VERSION);

    // Marcar firmware como válido en el sistema OTA del ESP32.
    // Cancela el rollback automático si BOOTLOADER_APP_ROLLBACK_ENABLE está habilitado.
    // En firmware de fábrica (sin OTA previa) es un no-op seguro.
    OtaManager::markBootValid();

    // ── 1. Cargar config de NVS ───────────────────────────────────────────────
    runtimeCfg = nvsConfig.load();
    LOG_INFO("[NVS] Config v%d cargada\n", runtimeCfg.configVersion);
    safety.setLimits(runtimeCfg.safetyTempMaxC, runtimeCfg.pumpMaxPulsesHour);
    fsm.setSensorMode(runtimeCfg.sensorMode == 1 ? SensorMode::Commissioning : SensorMode::Required);
    fsm.setPrecheckTicks(runtimeCfg.precheckTicks);
    Serial.println("[BOOT] 3 after config");
    delay(200);

    // ── 2. Credenciales MQTT y WiFi (NVS) ────────────────────────────────────
    // Provisioning ANTES del hardware: el portal SoftAP no requiere sensores I2C.
    // Primer arranque → provisioning via portal SoftAP captivo.
    // Arranques subsiguientes → credenciales desde NVS.
    //
    // Las credenciales se declaran static para que sus direcciones sean estables
    // durante toda la ejecución del programa. MqttManager almacena punteros
    // a estos campos (host, username, password) y los usa en loop(). Si fueran
    // variables locales de setup(), los punteros quedarían colgados tras retornar.
    static MqttCredentials s_creds;
    static WifiConfig       s_wifi;

    s_creds = MqttCredStore::load();
    Serial.println("[BOOT] 4 after mqtt creds load");
    delay(200);
    if (!s_creds.provisioned) {
        Serial.println("[BOOT] 4A before provisioning");
        delay(200);
        runProvisioningAndRestart();
        return;  // ESP.restart() dentro de runProvisioningAndRestart() — no llega aquí
    }

    s_wifi = WifiCredStore::load();
    Serial.println("[BOOT] 5 after wifi creds load");
    delay(200);
    if (!s_wifi.configured) {
        // Credenciales MQTT existen pero WiFi fue borrado — estado inconsistente.
        // Borrar MQTT también y re-provisionar limpianamente.
        LOG_INFO("[SETUP] WiFi no configurado — re-provisionando...\n");
        MqttCredStore::clear();
        runProvisioningAndRestart();
        return;
    }

    // Usuario/deviceId es operativo (no sensible); password nunca se imprime
    LOG_INFO("[CREDS] Credenciales cargadas — broker: %s:%d deviceId: %s\n",
             s_creds.host, s_creds.port, s_creds.username);
    LOG_SENSITIVE("mqttPassword", s_creds.password);
    LOG_INFO("[WIFI] Red configurada — SSID: %s\n", s_wifi.ssid);

    if (isLoopbackHost(s_creds.host)) {
        LOG_INFO("[CREDS] Broker MQTT loopback invalido para ESP32 (%s) — borrando credenciales MQTT y re-provisionando\n",
                 s_creds.host);
        MqttCredStore::clear();
        runProvisioningAndRestart();
        return;
    }

    Serial.println("[BOOT] 6 after provisioning state");
    delay(200);

    // ── 3. Hardware (solo tras provisioning exitoso) ──────────────────────────
    Wire.begin(I2C_SDA, I2C_SCL);
    heater.begin();
    pump.begin();
    // Waveshare / opto: activo en LOW por defecto (config.h / NVS / MQTT).
    heater.setActiveLow(runtimeCfg.relaysActiveLow);
    pump.setActiveLow(runtimeCfg.relaysActiveLow);
    Serial.printf("[BOOT] relaysActiveLow=%s heater=GPIO%d pump=GPIO%d\n",
                  runtimeCfg.relaysActiveLow ? "true" : "false",
                  HEATER_PIN, PUMP_STEP_PIN);
    Serial.println("[BOOT] Waveshare Relay-6CH: CH1=GPIO1 CH2=GPIO2 activo-HIGH");
    pump.calibrate(runtimeCfg.pumpMlPerStep);

    bool tempOk = tempSensor.begin();
    bool phOk   = phSensor.begin();
    LOG_INFO("[SENSOR] Temperatura: %s\n", tempOk ? "OK" : "NO DETECTADO");
    LOG_INFO("[SENSOR] pH:          %s\n", phOk   ? "OK" : "NO DETECTADO");
    Serial.println("[BOOT] 7 after sensors");
    delay(200);

    // ── 4. MQTT ───────────────────────────────────────────────────────────────
    mqtt.setCommandHandler(handleCommand);
    mqtt.setConfigHandler(handleConfigPush);
    mqtt.setCredentialsHandler(handleCredentialsRotation);  // F4-B legacy
    mqtt.setLifecyclePrepareHandler(handleLifecyclePrepare);
    mqtt.setLifecycleCommitHandler(handleLifecycleCommit);
    mqtt.setLifecycleFinalizeHandler(handleLifecycleFinalize);
    mqtt.setLifecycleAbortHandler(handleLifecycleAbort);
    credentialLifecycleReset(_lifeState);
    {
        char rid[33] = {};
        char pass[129] = {};
        if (MqttCredStore::loadPending(rid, sizeof(rid), pass, sizeof(pass))) {
            credentialLifecycleOnPrepare(_lifeState, rid, true);
            LOG_INFO("[LIFE] pending recuperado de NVS rotation %.8s…\n", rid);
        }
    }
    // OTA (F6-A): registrar handler. Cuando el backend envíe un trigger en
    // reactor/{id}/ota/trigger, MqttManager llamará ota.handleTrigger(doc).
    // El proceso es bloqueante: download + SHA256 + write + reboot.
    ota.setMqttManager(&mqtt);
    mqtt.setOtaHandler([](const JsonDocument& doc) {
        ota.handleTrigger(doc);
    });

    // s_wifi y s_creds son static — sus punteros internos son válidos para
    // toda la vida del programa. MqttManager los almacena internamente.
    mqtt.begin(s_wifi.ssid, s_wifi.password,
               s_creds.host, s_creds.port,
               s_creds.username, s_creds.password);
    Serial.println("[BOOT] 8 after mqtt init");
    delay(200);

    LOG_INFO("[OK] Setup completo\n");
    Serial.println("[BOOT] 9 setup complete");
    delay(200);
}

// ─── Loop ─────────────────────────────────────────────────────────────────────
void loop() {
    mqtt.loop();

    // ── Reconexión tras rotación de credenciales (F4-B) ───────────────────────
    // El flag se activa en handleCredentialsRotation() (dentro del callback MQTT).
    // Aquí estamos fuera del callback, por lo que es seguro desconectar y reconectar.
    if (_credentialsPendingReconnect) {
        _credentialsPendingReconnect = false;
        LOG_INFO("[CRED] Reconectando con nuevas credenciales...\n");
        mqtt.updateCredentials(_pendingNewCreds.host, _pendingNewCreds.port,
                               _pendingNewCreds.username, _pendingNewCreds.password);
    }

    // ── F4 lifecycle: timeout / reconnect / connected ─────────────────────────
    {
        const unsigned long nowLife = millis();
        const auto to = credentialLifecycleOnTimeout(_lifeState, nowLife);
        if (to.changed) {
            // Volver a activo viejo; pending NVS se conserva para finalize tardío
            LOG_INFO("[LIFE] timeout — fallback a credenciales activas\n");
            _lifeReconnectCreds = MqttCredStore::load();
            _lifePublishConnectedPending = false;
            if (_lifeReconnectCreds.provisioned) {
                _lifeReconnectPending = true;
            }
        }
    }

    if (_lifeReconnectPending) {
        _lifeReconnectPending = false;
        LOG_INFO("[LIFE] Reconectando MQTT (lifecycle)\n");
        mqtt.updateCredentials(_lifeReconnectCreds.host, _lifeReconnectCreds.port,
                               _lifeReconnectCreds.username, _lifeReconnectCreds.password);
    }

    if (_lifePublishConnectedPending && mqtt.connected() && _lifeConnectedRid[0] != '\0') {
        _lifePublishConnectedPending = false;
        mqtt.publishCredentialsConnected(_lifeConnectedRid);
    }

    unsigned long now = millis();

    // ── Heartbeat cada 30 s ───────────────────────────────────────────────────
    if (now - lastHeartbeatMs >= HEARTBEAT_INTERVAL_MS) {
        lastHeartbeatMs = now;
        if (mqtt.connected()) {
            mqtt.publishHeartbeat(
                FIRMWARE_VERSION,
                ESP.getFreeHeap(),
                now / 1000,
                runtimeCfg.configVersion
            );
        }
    }

    // ── Telemetría según intervalo configurable ───────────────────────────────
    if (now - lastTelemetryMs < (unsigned long)runtimeCfg.telemetryIntervalMs) return;
    lastTelemetryMs = now;

    // 1. Leer sensores
    float tempC     = tempSensor.readCelsius();
    float pH        = phSensor.readPH();
    bool  tempValid = !isnan(tempC);
    bool  phValid   = !isnan(pH);

    // 2. Checks de seguridad
    AlarmInfo alarm;
    if (tempValid && safety.checkTemp(tempC, alarm)) {
        mqtt.publishAlarm(alarm.type, alarm.severity, alarm.message);
    }
    if (safety.shouldEmergencyStop()) {
        fsm.emergencyStop();
        mqtt.publishEvent("IDLE");
        safety.reset();
    }

    ReactorState currentState = fsm.state();
    bool activePH = (currentState == ReactorState::STABILIZE ||
                     currentState == ReactorState::REACTION);

    if (activePH) {
        if (phValid && safety.checkPH(pH, fsm.recipe().pHMin, fsm.recipe().pHMax, alarm)) {
            mqtt.publishAlarm(alarm.type, alarm.severity, alarm.message);
        }
        if (safety.checkPumpLimit(pump.pulsesThisHour(), alarm)) {
            mqtt.publishAlarm(alarm.type, alarm.severity, alarm.message);
        }
    }

    // 3. Actualizar FSM
    pump.resetCycleFlag();
    bool stateChanged = fsm.update(tempC, pH, mqtt.connected());
    if (stateChanged) {
        const char* newStateStr = reactorStateStr(fsm.state());
        mqtt.publishEvent(newStateStr);
        Serial.printf("[FSM] Estado → %s\n", newStateStr);
    }

    // 4. Alarmas de fallo de sensor
    if (!tempValid) {
        mqtt.publishAlarm("TEMP_SENSOR_FAIL", "WARNING",
                          "Lectura de temperatura fuera de rango o sensor desconectado");
    }
    if (!phValid && activePH) {
        mqtt.publishAlarm("PH_SENSOR_FAIL", "WARNING",
                          "Lectura de pH invalida o sensor desconectado");
    }

    // 5. Publicar telemetría
    if (mqtt.connected()) {
        mqtt.publishTelemetry(
            tempValid ? tempC : 0.0f,
            phValid   ? pH   : 0.0f,
            heater.isOn(),
            pump.isActive(),
            reactorStateStr(fsm.state())
        );
    }

    Serial.printf("[%s] T=%.1f°C pH=%.2f | calentador=%s bomba=%s heap=%u\n",
                  reactorStateStr(fsm.state()),
                  tempValid ? tempC : 0.0f,
                  phValid   ? pH   : 0.0f,
                  heater.isOn()    ? "ON" : "OFF",
                  pump.isActive()  ? "ON" : "OFF",
                  ESP.getFreeHeap());
}
