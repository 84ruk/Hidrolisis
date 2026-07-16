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
 * Uso en main.cpp:
 *   static OtaManager ota;
 *   // en setup():
 *   ota.setMqttManager(&mqtt);
 *   OtaManager::markBootValid();
 *   // en MqttManager se registra el handler OTA y llama ota.handleTrigger(doc)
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
     * Marca el firmware actual como válido en el sistema OTA del ESP32.
     *
     * Debe llamarse al inicio de setup() después de inicializar los componentes
     * críticos. Cancela el rollback automático del bootloader (si está habilitado
     * mediante BOOTLOADER_APP_ROLLBACK_ENABLE en sdkconfig).
     *
     * Sin esta llamada, algunos bootloaders revertirán al firmware anterior
     * en el próximo reboot si detectan que el nuevo no se confirmó.
     */
    static void markBootValid();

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
