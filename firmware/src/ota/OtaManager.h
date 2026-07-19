#pragma once
#include <Arduino.h>
#include <ArduinoJson.h>
#include "../config.h"

// Forward declaration — evita circular include con MqttManager
class MqttManager;

/**
 * Gestiona actualizaciones OTA seguras (Over-The-Air) para el ESP32.
 *
 * Flujo:
 *   1. El backend publica en reactor/{deviceId}/ota/trigger:
 *        { updateId, version, versionInt, url, sha256 }
 *   2. OtaManager verifica precondiciones:
 *        - Anti-downgrade: versionInt > FIRMWARE_VERSION_INT
 *        - HTTPS obligatorio en env:prod
 *        - Campos requeridos presentes
 *   3. Descarga el binario via HTTPS, verificando SHA256 en streaming.
 *   4. Si hash correcto → escribe en partición OTA inactiva → publica "applying"
 *      → reinicia. El bootloader activa la nueva partición.
 *   5. Si hash incorrecto o error → aborta Update → publica "error".
 *      El firmware anterior queda intacto.
 *
 * Seguridad:
 *   - SHA256 verificado en streaming antes de marcar la partición como activa.
 *   - Anti-downgrade: rechaza versiones <= actual (previene rollback forzado).
 *   - HTTPS obligatorio en producción (misma CA cert que el broker MQTT).
 *   - La partición inactiva se escribe; la activa no se toca hasta el reboot.
 *   - En el primer boot del firmware nuevo, llamar markBootValid() para confirmar
 *     que el firmware arrancó correctamente (cancela rollback automático si habilitado).
 *
 * Uso en main.cpp (023-B1b):
 *   SafeIoBootstrap → NVS tipado → si PENDING_VERIFY: health → markBootValid
 *   o markInvalidAndRollbackAndReboot. Luego Wi‑Fi/MQTT.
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

private:
    MqttManager* _mqtt = nullptr;

    /**
     * Descarga el firmware desde `url`, verifica SHA256 en streaming,
     * y lo escribe en la partición OTA inactiva.
     *
     * @return true si la descarga y escritura fueron exitosas y SHA256 coincide.
     *         false si hubo cualquier error (Update.abort() ya fue llamado).
     */
    bool downloadAndApply(const char* url,
                          const char* expectedSha256,
                          const char* updateId);
};
