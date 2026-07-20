#pragma once
#include <Arduino.h>
#include <ArduinoJson.h>
#include "../config.h"
#include "OtaSessionGate.h"

// Forward declaration — evita circular include con MqttManager
class MqttManager;
class ReactorFSM;
class Heater;
class DosingPump;

/**
 * Gestiona actualizaciones OTA seguras (Over-The-Air) para el ESP32.
 *
 * Flujo (023 firmado):
 *   1. Backend publica manifest firmado + url (url no firmada).
 *   2. Verifica firma ECDSA, deviceId, time_valid, anti-downgrade — antes de flash.
 *   3. Descarga HTTPS, sizeBytes + SHA256; revalida elegibilidad local; solo entonces Update.begin.
 *
 * Seguridad:
 *   - SHA256 verificado en streaming antes de marcar la partición como activa.
 *   - Anti-downgrade: rechaza versiones <= actual (previene rollback forzado).
 *   - HTTPS obligatorio en producción (misma CA cert que el broker MQTT).
 *   - La partición inactiva se escribe; la activa no se toca hasta el reboot.
 *   - En el primer boot del firmware nuevo, llamar markBootValid() para confirmar
 *     que el firmware arrancó correctamente (cancela rollback automático si habilitado).
 *
 * Uso en main.cpp (023-B1b / T044):
 *   SafeIoBootstrap → NVS tipado → si PENDING_VERIFY: health → markBootValid
 *   o markInvalidAndRollbackAndReboot. Luego Wi‑Fi/MQTT.
 *   ota.setEligibilitySources(&fsm, &heater, &pump);
 *   ota.setRuntimeReady(true);
 *   ota.setMqttManager(&mqtt);
 */
class OtaManager {
public:
    /**
     * Procesa el payload JSON de un trigger OTA recibido via MQTT.
     * Bloquea hasta que la descarga termina o falla.
     * Si la aplicación es exitosa, llama a ESP.restart() y no retorna.
     */
    void handleTrigger(const JsonDocument& doc);

    /**
     * Publica el estado actual del proceso OTA en reactor/{deviceId}/ota/status.
     *
     * @param updateId  ID del update (del trigger del backend)
     * @param status    "downloading" | "verifying" | "applying" | "rebooting" | "error" | "skipped"
     * @param detail    Mensaje opcional adicional (ej: razón del error)
     */
    void publishStatus(const char* updateId, const char* status, const char* detail = nullptr);

    /**
     * Establece referencia al MQTT manager para publicar estados OTA.
     * Llamar antes de que llegue cualquier trigger.
     */
    void setMqttManager(MqttManager* mqtt) { _mqtt = mqtt; }

    /**
     * Punteros no propietarios a fuentes de elegibilidad (T044).
     * Llamar tras begin() de actuadores y config FSM; antes del handler OTA MQTT.
     */
    void setEligibilitySources(ReactorFSM* fsm, Heater* heater, DosingPump* pump);

    /**
     * Marca que las fuentes locales están vivas para derivar elegibilidad.
     * Default false. No se infiere de Wi‑Fi/MQTT.
     */
    void setRuntimeReady(bool ready) { _runtimeReady = ready; }

    /**
     * true si la partición en ejecución está en ESP_OTA_IMG_PENDING_VERIFY.
     * Si no se puede leer el estado, retorna false (no confirmar por este path).
     */
    static bool isRunningImagePendingVerify();

    /**
     * Loguea por Serial la identidad OTA de la imagen en ejecución:
     * label (ota_0/ota_1), offset, estado (NEW/PENDING_VERIFY/VALID/…),
     * FIRMWARE_VERSION / FIRMWARE_VERSION_INT. Para bitácora de laboratorio (023-B1c).
     */
    static void logRunningImageIdentity();

    /**
     * Marca el firmware actual como válido (cancela rollback).
     * Solo tras healthcheck local OK en PENDING_VERIFY (023-B1b).
     */
    static void markBootValid();

    /**
     * Diagnóstico local fallido en PENDING_VERIFY: marca inválida y reinicia.
     * Guard: si la partición NO está en PENDING_VERIFY, no invalida ni reinicia.
     * Si la API de invalidación falla → esp_restart. Nunca halt indefinido.
     */
    static void markInvalidAndRollbackAndReboot();

    /**
     * Laboratorio 023-B1c: candidata el slot OTA inactivo vía
     * esp_ota_set_boot_partition() (escribe NEW si rollback ON) y reinicia.
     *
     * No usa otatool switch ni MQTT/Update. Fail-closed si:
     *   - no hay partición inactiva / imagen inválida en el slot destino,
     *   - la imagen en ejecución está en PENDING_VERIFY,
     *   - set_boot falla.
     *
     * Tras set_boot exitoso loguea el estado del target (espera NEW) antes del reboot.
     *
     * @return false si no candidató (no reinicia). true no se observa (reinicia).
     */
    static bool candidateInactiveOtaPartitionAndReboot();

    /**
     * Laboratorio: loguea estado OTA de running + next_update (slots).
     */
    static void logOtaSlotStates();

    /**
     * 023-T024: si hay informe remoto pendiente en NVS y MQTT está up,
     * publica ota/status (success / error+rolled_back) y limpia NVS.
     * No-op sin updateId o sin MQTT. No revierte markBootValid.
     */
    void flushPendingRemoteStatus();

    /**
     * Revalidación local inmediatamente antes de Update.begin (T044 / T014 §4).
     * Invocado desde la ruta de descarga (mismo TU). Público para que el helper
     * estático de finish pueda llamarlo sin friend.
     * @return true si Idle (permitir flash); false si ya publicó "skipped".
     */
    bool passEligibilityGateOrSkip(const char* updateId);

    /**
     * T049: procesa MQTT entrante (p.ej. START/STOP) mientras OTA bloquea el loop.
     * No inicia OTA por sí mismo; un segundo ota/trigger reentrante es rechazado
     * por `_otaSession` dentro de handleTrigger.
     */
    void pumpMqtt();

    /** true mientras downloadAndApply (o su scope de sesión) está activo. */
    bool isOtaSessionActive() const { return _otaSession.inProgress(); }

private:
    MqttManager* _mqtt = nullptr;
    ReactorFSM*  _fsm = nullptr;
    Heater*      _heater = nullptr;
    DosingPump*  _pump = nullptr;
    bool         _runtimeReady = false;
    ota_session::Gate _otaSession;

    /**
     * Descarga el firmware desde `url`, verifica SHA256 en streaming,
     * y lo escribe en la partición OTA inactiva.
     *
     * @return true si la descarga y escritura fueron exitosas y SHA256 coincide.
     *         false si hubo cualquier error (Update.abort() ya fue llamado).
     */
    bool downloadAndApply(const char* url,
                          const char* expectedSha256,
                          const char* updateId,
                          int expectedSizeBytes,
                          uint32_t versionInt);
};
