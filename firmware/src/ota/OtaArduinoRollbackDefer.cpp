/**
 * Arduino-ESP32 confirma OTA en initArduino() si verifyRollbackLater() es false
 * (default): ante PENDING_VERIFY llama verifyOta()→true → mark_app_valid
 * *antes* de setup(). Eso ocultaba PENDING_VERIFY en lab B1c.
 *
 * Devolver true aquí difiere la confirmación al path B1b en main.cpp
 * (health local → markBootValid / invalid+reboot).
 *
 * Ref: cores/esp32/esp32-hal-misc.c (CONFIG_APP_ROLLBACK_ENABLE).
 */
extern "C" bool verifyRollbackLater() {
    return true;
}
