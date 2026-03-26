#pragma once

/**
 * Sensor Atlas Scientific EZO-pH en modo I2C (dirección 0x63).
 * Comparte bus I2C con el ADS1115 (0x48) — sin conflicto de dirección.
 *
 * Protocolo:
 *   1. Enviar comando "R" al dispositivo.
 *   2. Esperar 900 ms (requerido por Atlas).
 *   3. Leer respuesta: byte de estado + string ASCII con el valor.
 *   Byte de estado: 1=éxito · 2=error sintaxis · 254=procesando · 255=sin datos
 */
class PhSensor {
public:
    bool  begin();
    float readPH();             // Retorna NAN si la lectura es inválida
    bool  isValid() const { return _initialized; }

private:
    bool _initialized = false;
};
