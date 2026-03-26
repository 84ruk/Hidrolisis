#pragma once
#include <Arduino.h>
#include "../config.h"

// ─── Estado del reactor ────────────────────────────────────────────────────────
enum class ReactorState {
    IDLE,
    PRECHECK,
    PREHEAT,
    STABILIZE,
    REACTION,
    INACTIVATION,
    COMPLETE,
};

/** Retorna el nombre de estado como string (coincide con el enum ReactorState del backend). */
const char* reactorStateStr(ReactorState s);

// ─── Parámetros de receta ──────────────────────────────────────────────────────
struct RecipeParams {
    float    targetTempC          = DEFAULT_TARGET_TEMP_C;
    float    pHMin                = DEFAULT_PH_MIN;
    float    pHMax                = DEFAULT_PH_MAX;
    uint32_t reactionDurMin       = DEFAULT_REACTION_MIN;
    float    inactivationTempC    = DEFAULT_INACTIVATION_TEMP_C;
    uint32_t inactivationDurMin   = DEFAULT_INACTIVATION_MIN;
};

// Forward declarations para evitar includes circulares
class Heater;
class DosingPump;

// ─── Máquina de estados del reactor ───────────────────────────────────────────
/**
 * Controla la secuencia de proceso:
 *   IDLE → PRECHECK → PREHEAT → STABILIZE → REACTION → INACTIVATION → COMPLETE
 *
 * Control de calentador: bang-bang con histéresis de ±0.5 °C.
 * Control de pH: pulso de bomba cuando pH < pHMin durante STABILIZE y REACTION.
 *
 * Uso:
 *   - begin(recipe)       — inicia proceso con parámetros de receta
 *   - update(t, pH, mqtt) — llamar cada ciclo de telemetría; retorna true si hubo cambio de estado
 *   - abort()             — parada ordenada → IDLE
 *   - emergencyStop()     — parada inmediata → IDLE
 */
class ReactorFSM {
public:
    ReactorFSM(Heater& heater, DosingPump& pump)
        : _heater(heater), _pump(pump) {}

    void begin(const RecipeParams& recipe);
    void abort();
    void emergencyStop();

    // Actualiza la FSM con las lecturas actuales de sensores.
    // Retorna true si el estado cambió en este ciclo (→ publicar evento MQTT).
    bool update(float tempC, float pH, bool mqttConnected);

    ReactorState       state()  const { return _state; }
    const RecipeParams& recipe() const { return _recipe; }

private:
    Heater&      _heater;
    DosingPump&  _pump;
    RecipeParams _recipe;
    ReactorState _state = ReactorState::IDLE;

    unsigned long _phaseEnteredAt              = 0;
    unsigned long _inactivationTempReachedAt   = 0;
    bool          _inactivationTempReached     = false;
    uint8_t       _precheckTicks               = 0;

    void enterState(ReactorState s);
    void controlHeater(float tempC, float targetTemp);
};
