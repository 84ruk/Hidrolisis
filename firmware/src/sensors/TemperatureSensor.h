#pragma once
#include <Adafruit_ADS1X15.h>

/**
 * Sensor de temperatura vía transmisor Pt100 (4-20 mA) conectado al ADS1115.
 * Conversión: I(mA) → V(V) → °C usando la resistencia de carga (shunt) definida en config.h.
 */
class TemperatureSensor {
public:
    bool  begin();
    float readCelsius();        // Retorna NAN si la lectura es inválida
    bool  isValid() const { return _initialized; }

private:
    Adafruit_ADS1115 _ads;
    bool             _initialized = false;
};
