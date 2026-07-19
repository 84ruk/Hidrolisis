#include "Heater.h"

#if defined(ARDUINO_ARCH_ESP32)
#include <driver/gpio.h>
#endif

void Heater::begin() {
    // 023-B1b: NO gpio_reset_pin — evita alta impedancia / glitch de relé
    // tras SafeIoBootstrap (incluida imagen ya confirmada).
    pinMode(_pin, OUTPUT);
    const uint8_t compileOff =
        RELAYS_ACTIVE_LOW_DEFAULT ? HIGH : LOW;
    digitalWrite(_pin, compileOff);
    _on = false;
#if defined(ARDUINO_ARCH_ESP32)
    gpio_set_drive_capability(static_cast<gpio_num_t>(_pin), GPIO_DRIVE_CAP_3);
#endif
    // Reafirma OFF con la polaridad de instancia (default = compile-time).
    applyPin();
    Serial.printf("[HEATER] begin pin=%u activeLow=%d level=%d\n",
                  _pin, (int)_activeLow, (int)digitalRead(_pin));
}

void Heater::setActiveLow(bool activeLow) {
    _activeLow = activeLow;
    applyPin();
}

void Heater::applyPin() {
    // Push-pull: Waveshare Relay-6CH = active HIGH; módulos opto clásicos = active LOW.
    pinMode(_pin, OUTPUT);
    const uint8_t level = _on
        ? (_activeLow ? LOW : HIGH)
        : (_activeLow ? HIGH : LOW);
    digitalWrite(_pin, level);
}

void Heater::on() {
    if (_on) return;
    _on = true;
    applyPin();
    Serial.printf("[HEATER] ON pin=%u level=%d read=%d\n",
                  _pin, (int)digitalRead(_pin), (int)digitalRead(_pin));
}

void Heater::off() {
    if (!_on) {
        applyPin();
        return;
    }
    _on = false;
    applyPin();
    Serial.printf("[HEATER] OFF pin=%u level=%d read=%d\n",
                  _pin, (int)digitalRead(_pin), (int)digitalRead(_pin));
}
