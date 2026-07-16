#include "Heater.h"
#include <driver/gpio.h>

void Heater::begin() {
    gpio_reset_pin(static_cast<gpio_num_t>(_pin));
    pinMode(_pin, OUTPUT);
    gpio_set_drive_capability(static_cast<gpio_num_t>(_pin), GPIO_DRIVE_CAP_3);
    _on = false;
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
