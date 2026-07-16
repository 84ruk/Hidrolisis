#include "DosingPump.h"
#include <driver/gpio.h>

void DosingPump::writeIdle() {
    pinMode(_pin, OUTPUT);
    digitalWrite(_pin, _activeLow ? HIGH : LOW);
}

void DosingPump::writeActive() {
    pinMode(_pin, OUTPUT);
    digitalWrite(_pin, _activeLow ? LOW : HIGH);
}

void DosingPump::begin() {
    gpio_reset_pin(static_cast<gpio_num_t>(_pin));
    gpio_set_drive_capability(static_cast<gpio_num_t>(_pin), GPIO_DRIVE_CAP_3);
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
