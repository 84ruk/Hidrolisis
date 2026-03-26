#pragma once
#include <Arduino.h>

/**
 * Control del calentador vía SSR (Solid State Relay).
 * Salida digital HIGH = calentador encendido.
 */
class Heater {
public:
    explicit Heater(uint8_t pin) : _pin(pin) {}

    void begin();
    void on();
    void off();
    bool isOn() const { return _on; }

private:
    uint8_t _pin;
    bool    _on = false;
};
