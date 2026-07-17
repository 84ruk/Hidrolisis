#pragma once

#include "ReactorFSM.h"

/**
 * Orquesta STOP: siempre abort + safety reset.
 * Confirma IDLE / log de transición solo si el estado previo no era IDLE.
 * No es un framework de comandos — solo la política de confirmación de STOP.
 */
template <typename AbortFn, typename SafetyResetFn, typename IdleConfirmFn, typename StoppedLogFn>
inline void handleStopCommand(ReactorState previousState,
                              AbortFn abortFn,
                              SafetyResetFn safetyResetFn,
                              IdleConfirmFn idleConfirmFn,
                              StoppedLogFn stoppedLogFn) {
    const bool wasActive = previousState != ReactorState::IDLE;
    abortFn();
    safetyResetFn();
    if (wasActive) {
        idleConfirmFn();
        stoppedLogFn();
    }
}
