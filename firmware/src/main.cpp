#include <Arduino.h>
#include <Wire.h>
#include <WiFi.h>
#include <cstring>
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
#include "provision/Provisioning.h"
#include "ota/OtaManager.h"
#include "ota/OtaEligibilitySignals.h"
#include "ota/SafeIoBootstrap.h"
#include "ota/OtaLocalHealthcheck.h"
#include "ota/OtaBootConfirmOrder.h"
#include "ota/OtaRemoteConfirmStore.h"
#include "ota/OtaConfirmedStateStore.h"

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
static bool          s_otaRemoteFlushed = false;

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
    // ── 0. Safe I/O bootstrap OFF (placa/compilación; sin NVS ni red) ─────────
    // Obligatoria antes de PENDING_VERIFY y de cargar NVS (023-B1b).
    if (!SafeIoBootstrap::driveCompileTimeOff()) {
        Serial.begin(115200);
        LOG_INFO("[BOOT] SafeIoBootstrap FALLÓ — salidas no confirmadas en OFF\n");
    }

    Serial.begin(115200);
    Serial.println();
    Serial.println("[BOOT] 1 after Serial.begin");
    delay(200);

    Serial.println("[BOOT] 2 before config");
    delay(200);

    delay(500);
    LOG_INFO("\n=== Reactor de Hidrolisis Enzimatica ===\n");
    LOG_INFO("[FW] Version: %s\n", FIRMWARE_VERSION);
    OtaManager::logRunningImageIdentity();

    // ── 1. NVS/config con resultado tipado (023-B1b) ──────────────────────────
    const NvsLoadResult nvsResult = NvsConfig::load();
    if (nvsResult.okForHealth()) {
        runtimeCfg = nvsResult.config;
    } else {
        // Fallo explícito: no fingir health OK. Para operación no-PENDING usamos
        // defaults de compilación (seguros documentados) sin marcar NVS como OK.
        LOG_INFO("[NVS] Carga no OK para health (status=%d) — runtime defaults\n",
                 static_cast<int>(nvsResult.status));
        runtimeCfg = RuntimeConfig{};
    }
    LOG_INFO("[NVS] Config v%d (status=%d)\n",
             runtimeCfg.configVersion, static_cast<int>(nvsResult.status));
    safety.setLimits(runtimeCfg.safetyTempMaxC, runtimeCfg.pumpMaxPulsesHour);
    fsm.setSensorMode(runtimeCfg.sensorMode == 1 ? SensorMode::Commissioning : SensorMode::Required);
    fsm.setPrecheckTicks(runtimeCfg.precheckTicks);
    Serial.println("[BOOT] 3 after config");
    delay(200);

    // ── 1b. Gate OTA PENDING_VERIFY (antes de Wi‑Fi/MQTT/provisioning) ────────
    if (OtaManager::isRunningImagePendingVerify()) {
        LOG_INFO("[OTA] Imagen en PENDING_VERIFY — healthcheck local\n");
        OtaBootConfirmOrder bootOrder;

        const bool safeIoIdle = SafeIoBootstrap::verifyOutputsIdle();
        const bool stabilityOk = OtaLocalHealthcheck::runStartupStabilityWindow();
        OtaLocalHealthcheck::Inputs healthIn;
        healthIn.safeIoIdle = safeIoIdle;
        healthIn.nvsStatus = nvsResult.status;
        healthIn.stabilityWindowPassed = stabilityOk;
        const bool healthOk = OtaLocalHealthcheck::evaluate(healthIn);

        if (healthOk && bootOrder.noteLocalHealthPassed() &&
            bootOrder.confirmLocalBoot()) {
            OtaManager::markBootValid();
            LOG_INFO("[OTA] Boot local confirmado (sin depender de red)\n");
            OtaManager::logRunningImageIdentity();
            const auto rec = OtaConfirmedStateStore::reconcileOnBoot(
                FIRMWARE_VERSION_INT, /*wasPendingVerify=*/true, /*localHealthOk=*/true);
            LOG_INFO("[OTA] ConfirmedOtaState reconcile=%d\n", static_cast<int>(rec));
        } else {
#ifdef OTA_LAB_FORCE_HEALTH_FAIL
            LOG_INFO("[OTA] LAB: health forzado a FAIL (OTA_LAB_FORCE_HEALTH_FAIL)\n");
#endif
            LOG_INFO("[OTA] Health FAIL (safeIo=%d nvs=%d stable=%d) — rollback\n",
                     safeIoIdle ? 1 : 0,
                     static_cast<int>(nvsResult.status),
                     stabilityOk ? 1 : 0);
            (void)OtaConfirmedStateStore::reconcileOnBoot(
                FIRMWARE_VERSION_INT, true, false);
            const OtaRemotePending pend = OtaRemoteConfirmStore::load();
            if (pend.updateId[0] != '\0') {
                (void)OtaRemoteConfirmStore::saveRolledBack(pend.updateId);
            }
            OtaManager::markInvalidAndRollbackAndReboot();  // no retorna
        }
    } else {
        // Brownout / post-rollback: reconciliar pending vs imagen actual.
        const auto rec = OtaConfirmedStateStore::reconcileOnBoot(
            FIRMWARE_VERSION_INT, /*wasPendingVerify=*/false, /*localHealthOk=*/false);
        if (rec == OtaConfirmReconcileResult::kBlockedNeedsReconcile) {
            LOG_INFO("[OTA] ConfirmedOtaState bloqueado tras reconciliación\n");
        }
    }

    // ── 2. Credenciales MQTT y WiFi (NVS) ────────────────────────────────────
    // Provisioning ANTES del hardware restante: el portal SoftAP no requiere sensores I2C.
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

    // T044: fuentes de elegibilidad OTA vivas (post begin + sensorMode ya aplicado).
    // runtimeReady no depende de Wi‑Fi/MQTT — solo de que FSM/actuadores existan.
    ota.setEligibilitySources(&fsm, &heater, &pump);
    ota.setRuntimeReady(true);

    // ── 4. MQTT ───────────────────────────────────────────────────────────────
    mqtt.setCommandHandler(handleCommand);
    mqtt.setConfigHandler(handleConfigPush);
    mqtt.setCredentialsHandler(handleCredentialsRotation);  // F4-B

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
#if !defined(BUILD_ENV_PROD)
    Serial.println("[OTA] LAB serial: LAB_OTA_STATUS | LAB_OTA_SLOTS | LAB_OTA_CANDIDATE | LAB_OTA_HELP");
    Serial.println("[OTA] LAB: verifyRollbackLater=deferred");
#endif
    delay(200);
}

#if !defined(BUILD_ENV_PROD)
/**
 * Comandos serial de laboratorio 023-B1c (no disponibles en prod).
 * Candidatura usa esp_ota_set_boot_partition — no otatool switch.
 */
static void pollLabOtaSerialCommands() {
    static char buf[64];
    static size_t len = 0;

    while (Serial.available() > 0) {
        const int c = Serial.read();
        if (c < 0) {
            break;
        }
        if (c == '\r') {
            continue;
        }
        if (c == '\n') {
            buf[len] = '\0';
            if (len > 0) {
                if (strcmp(buf, "LAB_OTA_HELP") == 0) {
                    Serial.println("[OTA] LAB cmds: LAB_OTA_STATUS | LAB_OTA_SLOTS | "
                                   "LAB_OTA_CANDIDATE | LAB_OTA_HELP");
                    Serial.println("[OTA] LAB: erase otadata (host) → write inactivo → "
                                   "LAB_OTA_CANDIDATE; post_set debe ser NEW");
                } else if (strcmp(buf, "LAB_OTA_STATUS") == 0) {
                    OtaManager::logRunningImageIdentity();
                } else if (strcmp(buf, "LAB_OTA_SLOTS") == 0) {
                    OtaManager::logOtaSlotStates();
                } else if (strcmp(buf, "LAB_OTA_CANDIDATE") == 0) {
                    Serial.println("[OTA] LAB: candidata slot inactivo…");
                    (void)OtaManager::candidateInactiveOtaPartitionAndReboot();
                } else {
                    Serial.printf("[OTA] LAB cmd desconocido: %s\n", buf);
                }
            }
            len = 0;
            continue;
        }
        if (len + 1 < sizeof(buf)) {
            buf[len++] = static_cast<char>(c);
        } else {
            len = 0;  // overflow → descartar línea
        }
    }
}
#endif

// ─── Loop ─────────────────────────────────────────────────────────────────────
void loop() {
#if !defined(BUILD_ENV_PROD)
    pollLabOtaSerialCommands();
#endif
    mqtt.loop();

    // 023-T024: confirm/rolled_back remoto tras health local (cuando MQTT conecta).
    if (!s_otaRemoteFlushed && mqtt.connected()) {
        ota.flushPendingRemoteStatus();
        s_otaRemoteFlushed = true;
    }

    // ── Reconexión tras rotación de credenciales (F4-B) ───────────────────────
    // El flag se activa en handleCredentialsRotation() (dentro del callback MQTT).
    // Aquí estamos fuera del callback, por lo que es seguro desconectar y reconectar.
    if (_credentialsPendingReconnect) {
        _credentialsPendingReconnect = false;
        LOG_INFO("[CRED] Reconectando con nuevas credenciales...\n");
        mqtt.updateCredentials(_pendingNewCreds.host, _pendingNewCreds.port,
                               _pendingNewCreds.username, _pendingNewCreds.password);
    }

    unsigned long now = millis();

    // ── Heartbeat cada 30 s ───────────────────────────────────────────────────
    if (now - lastHeartbeatMs >= HEARTBEAT_INTERVAL_MS) {
        lastHeartbeatMs = now;
        if (mqtt.connected()) {
            // T046: elegibilidad OTA en HB (receivedAt lo asigna el backend).
            const OtaEligibility::Inputs otaIn =
                OtaEligibility::collectInputs(&fsm, &heater, &pump, true);
            const OtaEligibility::Result otaRes = OtaEligibility::derive(otaIn);
            const char* eligibility = OtaEligibility::valueWire(otaRes.value);
            const char* reasons[OtaEligibility::kMaxReasons] = {};
            for (uint8_t i = 0; i < otaRes.reasonCount; ++i) {
                reasons[i] = OtaEligibility::reasonWire(otaRes.reasons[i]);
            }
            mqtt.publishHeartbeat(
                FIRMWARE_VERSION,
                ESP.getFreeHeap(),
                now / 1000,
                runtimeCfg.configVersion,
                eligibility,
                reasons,
                otaRes.reasonCount);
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
