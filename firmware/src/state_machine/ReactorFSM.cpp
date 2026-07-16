#include "ReactorFSM.h"
#include "../actuators/Heater.h"
#include "../actuators/DosingPump.h"
#include <math.h>

static constexpr uint8_t COMMISSIONING_ADVANCE_TICKS = 3;

const char* reactorStateStr(ReactorState s) {
    switch (s) {
        case ReactorState::IDLE:         return "IDLE";
        case ReactorState::PRECHECK:     return "PRECHECK";
        case ReactorState::PREHEAT:      return "PREHEAT";
        case ReactorState::STABILIZE:    return "STABILIZE";
        case ReactorState::REACTION:     return "REACTION";
        case ReactorState::INACTIVATION: return "INACTIVATION";
        case ReactorState::COMPLETE:     return "COMPLETE";
        default:                         return "IDLE";
    }
}

void ReactorFSM::enterState(ReactorState s) {
    _state          = s;
    _phaseEnteredAt = millis();
    _commissioningTicks = 0;

    if (s == ReactorState::STABILIZE) {
        _commissioningPumpPulsed = false;
    }
    if (s == ReactorState::INACTIVATION) {
        _inactivationTempReached   = false;
        _inactivationTempReachedAt = 0;
        // En commissioning sin sensor: iniciar temporizador de inactivación de inmediato.
        if (isCommissioning()) {
            _inactivationTempReached   = true;
            _inactivationTempReachedAt = millis();
        }
    }
    if (s == ReactorState::PRECHECK) {
        _precheckTicks = 0;
    }
}

void ReactorFSM::begin(const RecipeParams& recipe) {
    _recipe = recipe;
    enterState(ReactorState::PRECHECK);
}

void ReactorFSM::abort() {
    _heater.off();
    enterState(ReactorState::IDLE);
}

void ReactorFSM::emergencyStop() {
    _heater.off();
    enterState(ReactorState::IDLE);
}

void ReactorFSM::controlHeater(float tempC, float targetTemp) {
    if (isnan(tempC)) {
        if (isCommissioning()) {
            // Banco sin sensor: mantener calentador ON en fases de calor.
            _heater.on();
        } else {
            _heater.off();
        }
        return;
    }
    if (tempC < targetTemp - 0.5f) {
        _heater.on();
    } else if (tempC > targetTemp + 0.5f) {
        _heater.off();
    }
}

bool ReactorFSM::update(float tempC, float pH, bool /*mqttConnected*/) {
    ReactorState prev = _state;
    unsigned long now = millis();

    switch (_state) {
        case ReactorState::PREHEAT:
        case ReactorState::STABILIZE:
        case ReactorState::REACTION:
            controlHeater(tempC, _recipe.targetTempC);
            break;
        case ReactorState::INACTIVATION:
            controlHeater(tempC, _recipe.inactivationTempC);
            break;
        default:
            _heater.off();
            break;
    }

    if (_state == ReactorState::STABILIZE || _state == ReactorState::REACTION) {
        if (!isnan(pH) && pH < _recipe.pHMin) {
            _pump.pulse();
        } else if (isCommissioning() && isnan(pH) && !_commissioningPumpPulsed) {
            _pump.pulse();
            _commissioningPumpPulsed = true;
        }
    }

    switch (_state) {

        case ReactorState::PRECHECK:
            _precheckTicks++;
            if (_precheckTicks >= _precheckTicksRequired) {
                enterState(ReactorState::PREHEAT);
            }
            break;

        case ReactorState::PREHEAT:
            if (!isnan(tempC) && tempC >= _recipe.targetTempC - 0.5f) {
                enterState(ReactorState::STABILIZE);
            } else if (isCommissioning() && isnan(tempC)) {
                _commissioningTicks++;
                if (_commissioningTicks >= COMMISSIONING_ADVANCE_TICKS) {
                    enterState(ReactorState::STABILIZE);
                }
            }
            break;

        case ReactorState::STABILIZE:
            if (now - _phaseEnteredAt >= STABILIZE_DURATION_MS) {
                enterState(ReactorState::REACTION);
            }
            break;

        case ReactorState::REACTION: {
            unsigned long reactionDurMs = (unsigned long)_recipe.reactionDurMin * 60000UL;
            if (now - _phaseEnteredAt >= reactionDurMs) {
                enterState(ReactorState::INACTIVATION);
            }
            break;
        }

        case ReactorState::INACTIVATION: {
            if (!_inactivationTempReached) {
                if (!isnan(tempC) && tempC >= _recipe.inactivationTempC - 0.5f) {
                    _inactivationTempReached   = true;
                    _inactivationTempReachedAt = now;
                } else if (isCommissioning() && isnan(tempC)) {
                    _inactivationTempReached   = true;
                    _inactivationTempReachedAt = now;
                }
            } else {
                unsigned long inactDurMs = (unsigned long)_recipe.inactivationDurMin * 60000UL;
                if (now - _inactivationTempReachedAt >= inactDurMs) {
                    enterState(ReactorState::COMPLETE);
                }
            }
            break;
        }

        default:
            break;
    }

    return _state != prev;
}
