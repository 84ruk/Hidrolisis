#pragma once

#include <stdint.h>

#include "../state_machine/ReactorFSM.h"

/**
 * Derivación pura de elegibilidad OTA (023 T040a / T014 §6 / T048).
 *
 * Sin MQTT, GPIO, String, heap ni side effects.
 * Entrada: señales ya leídas por el caller. El cálculo usa enum ReactorState
 * (nunca reactorStateStr()).
 *
 * Política de commissioning (T048): parámetro explícito de derive — nunca se
 * oculta poniendo commissioning=false. Default = BlockCommissioning.
 */
namespace OtaEligibility {

enum class Value : uint8_t {
  Idle = 0,
  Active = 1,
  Unknown = 2,
};

/** Códigos tipados (wire strings estables en reasonWire). */
enum class ReasonCode : uint8_t {
  EdgeStateActive = 1,
  EdgeStateUnknown = 2,
  CommissioningActive = 3,
};

/**
 * Política compile-time / de prueba para commissioning (T048).
 * No se configura por MQTT, backend ni NVS.
 */
enum class CommissioningPolicy : uint8_t {
  /** Normal: commissioning → active + commissioning_active. */
  BlockCommissioning = 0,
  /**
   * Piloto sensorless: commissioning puede ser idle solo si FSM IDLE|COMPLETE,
   * heater OFF, pump inactiva y runtime listo. Proceso/salida/unknown siguen
   * fail-closed.
   */
  AllowCommissioningWhenOtherwiseIdle = 1,
};

static constexpr uint8_t kMaxReasons = 2;

struct Inputs {
  bool runtimeReady = false;
  ReactorState state = ReactorState::IDLE;
  bool heaterOn = false;
  bool pumpActive = false;
  bool commissioning = false;
};

struct Result {
  Value value = Value::Unknown;
  ReasonCode reasons[kMaxReasons] = {};
  uint8_t reasonCount = 0;
};

inline bool isKnownReactorState(ReactorState state) {
  switch (state) {
    case ReactorState::IDLE:
    case ReactorState::PRECHECK:
    case ReactorState::PREHEAT:
    case ReactorState::STABILIZE:
    case ReactorState::REACTION:
    case ReactorState::INACTIVATION:
    case ReactorState::COMPLETE:
      return true;
    default:
      return false;
  }
}

inline bool isProcessPhase(ReactorState state) {
  switch (state) {
    case ReactorState::PRECHECK:
    case ReactorState::PREHEAT:
    case ReactorState::STABILIZE:
    case ReactorState::REACTION:
    case ReactorState::INACTIVATION:
      return true;
    default:
      return false;
  }
}

inline const char* reasonWire(ReasonCode code) {
  switch (code) {
    case ReasonCode::EdgeStateActive:
      return "edge_state_active";
    case ReasonCode::EdgeStateUnknown:
      return "edge_state_unknown";
    case ReasonCode::CommissioningActive:
      return "commissioning_active";
    default:
      return "";
  }
}

inline void pushReason(Result& out, ReasonCode code) {
  if (out.reasonCount >= kMaxReasons) {
    return;
  }
  out.reasons[out.reasonCount++] = code;
}

/**
 * Precedencia T014 §6 / T040.2 (+ T048 política):
 * 1) !runtimeReady | estado desconocido → unknown
 * 2) commissioning + BlockCommissioning → active (+ edge si proceso/salida)
 * 2b) commissioning + Allow…Idle + proceso/salida → active + edge_state_active (primaria)
 * 2c) commissioning + Allow…Idle + otherwise idle → continuar (puede ser idle)
 * 3) heater | pump → active
 * 4) FSM proceso (incl. PRECHECK) → active
 * 5) IDLE|COMPLETE + salidas OFF → idle (commissioning ya resuelto arriba)
 */
inline Result derive(
    const Inputs& in,
    CommissioningPolicy policy = CommissioningPolicy::BlockCommissioning) {
  Result out;

  if (!in.runtimeReady || !isKnownReactorState(in.state)) {
    out.value = Value::Unknown;
    pushReason(out, ReasonCode::EdgeStateUnknown);
    return out;
  }

  const bool outputsActive = in.heaterOn || in.pumpActive;
  const bool processActive = outputsActive || isProcessPhase(in.state);

  if (in.commissioning) {
    if (policy == CommissioningPolicy::BlockCommissioning) {
      out.value = Value::Active;
      pushReason(out, ReasonCode::CommissioningActive);
      if (processActive) {
        pushReason(out, ReasonCode::EdgeStateActive);
      }
      return out;
    }
    // AllowCommissioningWhenOtherwiseIdle: no ocultar commissioning=false.
    // Solo omitir el bloqueo temprano si otherwise idle.
    // Si hay proceso/salida, el bloqueo real es edge_state_active (commissioning
    // solo no bastaría para impedir idle en este perfil) → razón primaria edge.
    if (processActive) {
      out.value = Value::Active;
      pushReason(out, ReasonCode::EdgeStateActive);
      return out;
    }
  }

  if (outputsActive) {
    out.value = Value::Active;
    pushReason(out, ReasonCode::EdgeStateActive);
    return out;
  }

  if (isProcessPhase(in.state)) {
    out.value = Value::Active;
    pushReason(out, ReasonCode::EdgeStateActive);
    return out;
  }

  if (in.state == ReactorState::IDLE || in.state == ReactorState::COMPLETE) {
    out.value = Value::Idle;
    out.reasonCount = 0;
    return out;
  }

  out.value = Value::Unknown;
  pushReason(out, ReasonCode::EdgeStateUnknown);
  return out;
}

}  // namespace OtaEligibility
