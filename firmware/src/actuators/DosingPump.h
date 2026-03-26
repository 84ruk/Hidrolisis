#pragma once
#include <Arduino.h>
#include "../config.h"

/**
 * Bomba dosificadora peristáltica — control por pulsos digitales.
 *
 * Cada pulso dispensa mlPerStep mL de ácido/base.
 * La calibración puede actualizarse en runtime vía comando MQTT CALIBRATE_PUMP.
 *
 * Seguimiento de pulsos/hora para disparar la alarma PH_DOSE_LIMIT.
 */
class DosingPump {
public:
    explicit DosingPump(uint8_t stepPin) : _pin(stepPin) {}

    void begin();

    // Dispensa un paso (mlPerStep mL)
    void pulse();

    // Actualiza la calibración: mL reales dispensados por pulso
    void calibrate(float mlPerStep) { _mlPerStep = mlPerStep; }

    float mlPerStep() const { return _mlPerStep; }

    // Flag que indica si la bomba actuó en el ciclo de telemetría actual
    bool isActive() const   { return _activeThisCycle; }
    void resetCycleFlag()   { _activeThisCycle = false; }

    // Retorna pulsos en la última hora (ventana deslizante simple)
    uint16_t pulsesThisHour();

private:
    uint8_t       _pin;
    float         _mlPerStep     = PUMP_ML_PER_STEP;
    bool          _activeThisCycle = false;
    uint16_t      _pulseCount    = 0;
    unsigned long _hourStart     = 0;
};
