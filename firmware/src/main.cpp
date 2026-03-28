#include <Arduino.h>
#include <Wire.h>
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

// ─── Instancias globales ───────────────────────────────────────────────────────
static TemperatureSensor tempSensor;
static PhSensor          phSensor;
static Heater            heater(HEATER_PIN);
static DosingPump        pump(PUMP_STEP_PIN);
static ReactorFSM        fsm(heater, pump);
static MqttManager       mqtt;
static SafetyRules       safety;
static NvsConfig         nvsConfig;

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

    mqtt.publishConfigAck(configVersion, "applied");
    Serial.printf("[CFG] Config v%d aplicada OK\n", configVersion);
}

// ─── Handler de comandos MQTT ─────────────────────────────────────────────────
static void handleCommand(const char* cmd, const JsonDocument& doc) {
    Serial.printf("[CMD] %s\n", cmd);

    if (strcmp(cmd, "START") == 0) {
        if (fsm.state() != ReactorState::IDLE) {
            Serial.println("[CMD] Ignorado: reactor no está en IDLE");
            return;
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
    }
}

// ─── Setup ────────────────────────────────────────────────────────────────────
void setup() {
    Serial.begin(115200);
    delay(500);
    Serial.println("\n=== Reactor de Hidrolisis Enzimatica ===");
    Serial.printf("[FW] Version: %s\n", FIRMWARE_VERSION);

    // ── 1. Cargar config de NVS ───────────────────────────────────────────────
    runtimeCfg = nvsConfig.load();
    Serial.printf("[NVS] Config v%d cargada\n", runtimeCfg.configVersion);

    // ── 2. Hardware ───────────────────────────────────────────────────────────
    Wire.begin(I2C_SDA, I2C_SCL);
    heater.begin();
    pump.begin();
    pump.calibrate(runtimeCfg.pumpMlPerStep);

    bool tempOk = tempSensor.begin();
    bool phOk   = phSensor.begin();
    Serial.printf("[SENSOR] Temperatura: %s\n", tempOk ? "OK" : "NO DETECTADO");
    Serial.printf("[SENSOR] pH:          %s\n", phOk   ? "OK" : "NO DETECTADO");

    // ── 3. MQTT ───────────────────────────────────────────────────────────────
    mqtt.setCommandHandler(handleCommand);
    mqtt.setConfigHandler(handleConfigPush);

    const char* mqttUser = (strlen(MQTT_USERNAME) > 0) ? MQTT_USERNAME : nullptr;
    const char* mqttPass = (strlen(MQTT_PASSWORD) > 0) ? MQTT_PASSWORD : nullptr;
    mqtt.begin(WIFI_SSID, WIFI_PASSWORD, MQTT_BROKER, MQTT_PORT, mqttUser, mqttPass);

    Serial.println("[OK] Setup completo");
}

// ─── Loop ─────────────────────────────────────────────────────────────────────
void loop() {
    mqtt.loop();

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
