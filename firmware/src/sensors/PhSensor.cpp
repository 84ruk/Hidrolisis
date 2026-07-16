#include "PhSensor.h"
#include "../config.h"
#include <Wire.h>
#include <math.h>
#include <stdint.h>

bool PhSensor::begin() {
    // Verificar presencia del dispositivo en el bus I2C
    Wire.beginTransmission(PH_I2C_ADDR);
    _initialized = (Wire.endTransmission() == 0);
    return _initialized;
}

float PhSensor::readPH() {
    if (!_initialized) return NAN;

    // 1. Enviar comando "R" para iniciar lectura
    Wire.beginTransmission(PH_I2C_ADDR);
    Wire.write('R');
    if (Wire.endTransmission() != 0) return NAN;

    // 2. Esperar el tiempo de procesamiento requerido por Atlas
    delay(PH_READ_DELAY);

    // 3. Solicitar hasta 20 bytes de respuesta
    Wire.requestFrom((uint8_t)PH_I2C_ADDR, (uint8_t)20, (uint8_t)1);
    if (!Wire.available()) return NAN;

    uint8_t status = (uint8_t)Wire.read();
    if (status != 1) return NAN;  // Cualquier código != 1 es error o dato pendiente

    char buf[20];
    uint8_t i = 0;
    while (Wire.available() && i < 19) {
        char c = Wire.read();
        if (c == 0) break;  // Null terminator enviado por Atlas
        buf[i++] = c;
    }
    buf[i] = '\0';

    float pH = atof(buf);
    if (pH < 0.0f || pH > 14.0f) return NAN;

    return pH;
}
