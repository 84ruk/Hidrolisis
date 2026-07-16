#pragma once
#include <Arduino.h>
#include "../config.h"

enum class ReactorState {
    IDLE,
    PRECHECK,
    PREHEAT,
    STABILIZE,
    REACTION,
    INACTIVATION,
    COMPLETE,
};

const char* reactorStateStr(ReactorState s);

/** REQUIRED = sensores obligatorios. COMMISSIONING = banco/demo sin sensores. */
enum class SensorMode : uint8_t {
    Required      = 0,
    Commissioning = 1,
};

struct RecipeParams {
    float    targetTempC          = DEFAULT_TARGET_TEMP_C;
    float    pHMin                = DEFAULT_PH_MIN;
    float    pHMax                = DEFAULT_PH_MAX;
    uint32_t reactionDurMin       = DEFAULT_REACTION_MIN;
    float    inactivationTempC    = DEFAULT_INACTIVATION_TEMP_C;
    uint32_t inactivationDurMin   = DEFAULT_INACTIVATION_MIN;
};

class Heater;
class DosingPump;

/**
 * Controla la secuencia de proceso.
 * sensorMode COMMISSIONING: avanza fases y enciende calentador sin lecturas válidas
 * (solo para puesta en marcha / demo; no usar en planta real).
 */
class ReactorFSM {
public:
    ReactorFSM(Heater& heater, DosingPump& pump)
        : _heater(heater), _pump(pump) {}

    void begin(const RecipeParams& recipe);
    void abort();
    void emergencyStop();

    void setSensorMode(SensorMode mode) { _sensorMode = mode; }
    void setPrecheckTicks(uint8_t ticks) {
        _precheckTicksRequired = ticks < 1 ? 1 : (ticks > 30 ? 30 : ticks);
    }

    SensorMode sensorMode() const { return _sensorMode; }

    bool update(float tempC, float pH, bool mqttConnected);

    ReactorState       state()  const { return _state; }
    const RecipeParams& recipe() const { return _recipe; }

private:
    Heater&      _heater;
    DosingPump&  _pump;
    RecipeParams _recipe;
    ReactorState _state = ReactorState::IDLE;
    SensorMode   _sensorMode = SensorMode::Required;
    uint8_t      _precheckTicksRequired = 3;

    unsigned long _phaseEnteredAt              = 0;
    unsigned long _inactivationTempReachedAt   = 0;
    bool          _inactivationTempReached     = false;
    uint8_t       _precheckTicks               = 0;
    uint8_t       _commissioningTicks           = 0;
    bool          _commissioningPumpPulsed     = false;

    void enterState(ReactorState s);
    void controlHeater(float tempC, float targetTemp);
    bool isCommissioning() const { return _sensorMode == SensorMode::Commissioning; }
};
