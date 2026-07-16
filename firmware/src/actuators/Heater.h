#pragma once
#include <Arduino.h>
#include "../config.h"

/**
 * Control del calentador vía relé / SSR.
 *
 * Waveshare ESP32-S3-Relay-6CH (default): active-HIGH — ON=GPIO HIGH.
 * Módulos opto “Arduino”: setActiveLow(true) vía MQTT `relaysActiveLow=true`.
 */
class Heater {
public:
    explicit Heater(uint8_t pin) : _pin(pin) {}

    void begin();
    void on();
    void off();
    bool isOn() const { return _on; }

    /** true = LOW enciende. false = HIGH enciende (Waveshare 6CH). */
    void setActiveLow(bool activeLow);

private:
    uint8_t _pin;
    bool    _on = false;
    bool    _activeLow = RELAYS_ACTIVE_LOW_DEFAULT;

    void applyPin();
};
