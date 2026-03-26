#include "Heater.h"

void Heater::begin() {
    pinMode(_pin, OUTPUT);
    off();
}

void Heater::on() {
    digitalWrite(_pin, HIGH);
    _on = true;
}

void Heater::off() {
    digitalWrite(_pin, LOW);
    _on = false;
}
