#include "DosingPump.h"

#if defined(ARDUINO_ARCH_ESP32)
#include <driver/gpio.h>
#endif

void DosingPump::writeIdle() {
    pinMode(_pin, OUTPUT);
    digitalWrite(_pin, _activeLow ? HIGH : LOW);
}

void DosingPump::writeActive() {
    pinMode(_pin, OUTPUT);
    digitalWrite(_pin, _activeLow ? LOW : HIGH);
}

void DosingPump::begin() {
    // 023-B1b: NO gpio_reset_pin — evita alta impedancia / glitch de relé
    // tras SafeIoBootstrap (incluida imagen ya confirmada).
    pinMode(_pin, OUTPUT);
    const uint8_t compileOff =
        RELAYS_ACTIVE_LOW_DEFAULT ? HIGH : LOW;
    digitalWrite(_pin, compileOff);
#if defined(ARDUINO_ARCH_ESP32)
    gpio_set_drive_capability(static_cast<gpio_num_t>(_pin), GPIO_DRIVE_CAP_3);
#endif
    writeIdle();
    _hourStart = millis();
    Serial.printf("[PUMP] begin pin=%u activeLow=%d\n", _pin, (int)_activeLow);
}

void DosingPump::setActiveLow(bool activeLow) {
    _activeLow = activeLow;
    writeIdle();
}

void DosingPump::pulse() {
    writeActive();
    delay(PUMP_PULSE_MS);
    writeIdle();

    _activeThisCycle = true;
    _pulseCount++;
    Serial.printf("[PUMP] pulse pin=%u activeLow=%d\n", _pin, (int)_activeLow);
}

uint16_t DosingPump::pulsesThisHour() {
    if (millis() - _hourStart >= 3600000UL) {
        _pulseCount = 0;
        _hourStart  = millis();
    }
    return _pulseCount;
}
