#include "TemperatureSensor.h"
#include "../config.h"
#include <math.h>

bool TemperatureSensor::begin() {
    _ads.setGain(GAIN_TWO);  // ±2.048 V — cubre 0.4 V (4 mA) a 2.0 V (20 mA) con 100 Ω
    _initialized = _ads.begin(ADS_I2C_ADDR);
    return _initialized;
}

float TemperatureSensor::readCelsius() {
    if (!_initialized) return NAN;

    int16_t raw     = _ads.readADC_SingleEnded(ADS_CHANNEL);
    float   voltage = _ads.computeVolts(raw);

    // Convertir voltaje → corriente → temperatura
    float currentA = voltage / SHUNT_OHMS;

    // Verificar rango válido (pequeño margen por tolerancias del circuito)
    if (currentA < 0.003f || currentA > 0.021f) return NAN;

    float tempC = (currentA - CURRENT_MIN_A) / (CURRENT_MAX_A - CURRENT_MIN_A)
                  * (TEMP_RANGE_MAX - TEMP_RANGE_MIN) + TEMP_RANGE_MIN;

    return tempC;
}
