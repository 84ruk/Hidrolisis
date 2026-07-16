#pragma once
#include <Arduino.h>
#include "../config.h"

/**
 * Bomba dosificadora — pulsos digitales.
 * Polaridad igual que Heater (active-LOW por defecto para Waveshare).
 */
class DosingPump {
public:
    explicit DosingPump(uint8_t stepPin) : _pin(stepPin) {}

    void begin();
    void pulse();
    void calibrate(float mlPerStep) { _mlPerStep = mlPerStep; }
    float mlPerStep() const { return _mlPerStep; }

    bool isActive() const   { return _activeThisCycle; }
    void resetCycleFlag()   { _activeThisCycle = false; }

    uint16_t pulsesThisHour();

    void setActiveLow(bool activeLow);

private:
    uint8_t       _pin;
    float         _mlPerStep       = PUMP_ML_PER_STEP;
    bool          _activeThisCycle = false;
    bool          _activeLow       = RELAYS_ACTIVE_LOW_DEFAULT;
    uint16_t      _pulseCount      = 0;
    unsigned long _hourStart       = 0;

    void writeIdle();
    void writeActive();
};
