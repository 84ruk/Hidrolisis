#include "DosingPump.h"

void DosingPump::begin() {
    pinMode(_pin, OUTPUT);
    digitalWrite(_pin, LOW);
    _hourStart = millis();
}

void DosingPump::pulse() {
    digitalWrite(_pin, HIGH);
    delay(PUMP_PULSE_MS);
    digitalWrite(_pin, LOW);

    _activeThisCycle = true;
    _pulseCount++;
}

uint16_t DosingPump::pulsesThisHour() {
    // Ventana de 1 hora: reiniciar contador cuando pasa una hora completa
    if (millis() - _hourStart >= 3600000UL) {
        _pulseCount = 0;
        _hourStart  = millis();
    }
    return _pulseCount;
}
