#pragma once
/**
 * Política pura del credential lifecycle F4 (firmware).
 * Sin passwords, Preferences, MQTT ni NVS — solo fase + rotationId + deadline.
 *
 * Fases:
 *   Active           — credencial activa; sin pending usable
 *   Pending          — prepare persistido; sigue usando active hasta commit
 *   AwaitingFinalize — commit habilitó pending; deadline local; fallback a active
 *
 * Regla finalize: emitir `finalized` SOLO si la promoción durable reportó OK.
 */

#include <stdint.h>
#include <string.h>

static constexpr uint32_t CREDENTIAL_LIFECYCLE_ROTATION_ID_LEN = 32;
static constexpr uint32_t CREDENTIAL_LIFECYCLE_DEFAULT_FINALIZE_TIMEOUT_MS = 60000UL;

enum class CredentialLifecyclePhase {
    Active,
    Pending,
    AwaitingFinalize,
};

struct CredentialLifecycleState {
    CredentialLifecyclePhase phase;
    char rotationId[CREDENTIAL_LIFECYCLE_ROTATION_ID_LEN + 1];
    bool pendingPresent;
    bool pendingEnabled;
    bool fallbackAllowed;
    uint32_t finalizeDeadlineMs;
};

struct CredentialLifecycleApplyResult {
    bool accepted;
    bool changed;
    bool emitSaved;
    bool emitFinalized;
};

inline void credentialLifecycleReset(CredentialLifecycleState& s) {
    s.phase = CredentialLifecyclePhase::Active;
    s.rotationId[0] = '\0';
    s.pendingPresent = false;
    s.pendingEnabled = false;
    s.fallbackAllowed = true;
    s.finalizeDeadlineMs = 0;
}

inline bool credentialLifecycleRotationIdValid(const char* rotationId) {
    if (!rotationId) return false;
    size_t n = 0;
    while (rotationId[n] != '\0') {
        const char c = rotationId[n];
        const bool hex =
            (c >= '0' && c <= '9') ||
            (c >= 'a' && c <= 'f') ||
            (c >= 'A' && c <= 'F');
        if (!hex) return false;
        n++;
        if (n > CREDENTIAL_LIFECYCLE_ROTATION_ID_LEN) return false;
    }
    return n == CREDENTIAL_LIFECYCLE_ROTATION_ID_LEN;
}

inline bool credentialLifecycleSameRotation(
    const CredentialLifecycleState& s,
    const char* rotationId
) {
    if (!credentialLifecycleRotationIdValid(rotationId)) return false;
    if (s.rotationId[0] == '\0') return false;
    for (uint32_t i = 0; i < CREDENTIAL_LIFECYCLE_ROTATION_ID_LEN; i++) {
        char a = s.rotationId[i];
        char b = rotationId[i];
        if (b >= 'A' && b <= 'F') b = static_cast<char>(b - 'A' + 'a');
        if (a != b) return false;
    }
    return rotationId[CREDENTIAL_LIFECYCLE_ROTATION_ID_LEN] == '\0';
}

inline void credentialLifecycleSetRotation(CredentialLifecycleState& s, const char* rotationId) {
    for (uint32_t i = 0; i < CREDENTIAL_LIFECYCLE_ROTATION_ID_LEN; i++) {
        const char c = rotationId[i];
        s.rotationId[i] = (c >= 'A' && c <= 'F') ? static_cast<char>(c - 'A' + 'a') : c;
    }
    s.rotationId[CREDENTIAL_LIFECYCLE_ROTATION_ID_LEN] = '\0';
}

inline void credentialLifecycleClearPending(CredentialLifecycleState& s) {
    s.pendingPresent = false;
    s.pendingEnabled = false;
    s.finalizeDeadlineMs = 0;
    s.rotationId[0] = '\0';
}

/**
 * prepare: requiere persistencia OK del pending (caller).
 * persistOk=false modela power-loss / fallo NVS antes de durable write → no avanza.
 * Idempotente si mismo rotationId ya en Pending / AwaitingFinalize.
 */
inline CredentialLifecycleApplyResult credentialLifecycleOnPrepare(
    CredentialLifecycleState& s,
    const char* rotationId,
    bool persistOk
) {
    CredentialLifecycleApplyResult r{};
    if (!credentialLifecycleRotationIdValid(rotationId)) {
        return r;
    }

    if (credentialLifecycleSameRotation(s, rotationId) &&
        (s.phase == CredentialLifecyclePhase::Pending ||
         s.phase == CredentialLifecyclePhase::AwaitingFinalize) &&
        s.pendingPresent) {
        r.accepted = true;
        r.emitSaved = true;  // re-ACK idempotente; no corrompe
        return r;
    }

    if (s.phase != CredentialLifecyclePhase::Active) {
        // Otra rotación en curso: no reemplazar
        return r;
    }

    if (!persistOk) {
        // Power-loss conceptual / fallo de persistencia: permanece Active
        r.accepted = false;
        return r;
    }

    credentialLifecycleSetRotation(s, rotationId);
    s.phase = CredentialLifecyclePhase::Pending;
    s.pendingPresent = true;
    s.pendingEnabled = false;
    s.fallbackAllowed = true;
    s.finalizeDeadlineMs = 0;
    r.accepted = true;
    r.changed = true;
    r.emitSaved = true;
    return r;
}

/**
 * commit: habilita pending para la próxima conexión y arma deadline local.
 */
inline CredentialLifecycleApplyResult credentialLifecycleOnCommit(
    CredentialLifecycleState& s,
    const char* rotationId,
    uint32_t nowMs,
    uint32_t timeoutMs = CREDENTIAL_LIFECYCLE_DEFAULT_FINALIZE_TIMEOUT_MS
) {
    CredentialLifecycleApplyResult r{};
    if (!credentialLifecycleSameRotation(s, rotationId) || !s.pendingPresent) {
        return r;
    }

    if (s.phase == CredentialLifecyclePhase::AwaitingFinalize && s.pendingEnabled) {
        r.accepted = true;  // duplicado
        return r;
    }

    if (s.phase != CredentialLifecyclePhase::Pending) {
        return r;
    }

    s.phase = CredentialLifecyclePhase::AwaitingFinalize;
    s.pendingEnabled = true;
    s.fallbackAllowed = true;
    s.finalizeDeadlineMs = nowMs + timeoutMs;
    r.accepted = true;
    r.changed = true;
    return r;
}

/**
 * Timeout local sin finalize → vuelve a Active (old), conserva fallback desactivado
 * solo en el sentido de dejar de usar pending.
 */
inline CredentialLifecycleApplyResult credentialLifecycleOnTimeout(
    CredentialLifecycleState& s,
    uint32_t nowMs
) {
    CredentialLifecycleApplyResult r{};
    if (s.phase != CredentialLifecyclePhase::AwaitingFinalize) {
        return r;
    }
    if (s.finalizeDeadlineMs == 0 || nowMs < s.finalizeDeadlineMs) {
        return r;
    }

    s.phase = CredentialLifecyclePhase::Active;
    credentialLifecycleClearPending(s);
    s.fallbackAllowed = true;
    r.accepted = true;
    r.changed = true;
    return r;
}

/**
 * finalize: promote durable primero (persistOk). Solo entonces emite finalized.
 * persistOk=false → no emite, no corrompe (sigue AwaitingFinalize).
 */
inline CredentialLifecycleApplyResult credentialLifecycleOnFinalize(
    CredentialLifecycleState& s,
    const char* rotationId,
    bool promotePersistOk
) {
    CredentialLifecycleApplyResult r{};
    if (!credentialLifecycleSameRotation(s, rotationId)) {
        return r;
    }

    // Ya completado: duplicado post-promote
    if (s.phase == CredentialLifecyclePhase::Active &&
        !s.pendingPresent &&
        s.rotationId[0] == '\0') {
        return r;
    }

    if (s.phase != CredentialLifecyclePhase::AwaitingFinalize || !s.pendingPresent) {
        // finalize temprano (aún Pending) o estado inválido → ignorar
        return r;
    }

    r.accepted = true;
    if (!promotePersistOk) {
        // Fallo de persistencia: no emitir finalized; pending sigue
        return r;
    }

    s.phase = CredentialLifecyclePhase::Active;
    s.pendingPresent = false;
    s.pendingEnabled = false;
    s.fallbackAllowed = false;  // promote OK: ya no hay fallback a old
    s.finalizeDeadlineMs = 0;
    // Conserva rotationId solo hasta clear tras emit; limpia identidad de pending
    s.rotationId[0] = '\0';
    r.changed = true;
    r.emitFinalized = true;
    return r;
}

/**
 * abort: descarta pending; conserva/restaura Active (old).
 * Idempotente si ya Active sin pending.
 */
inline CredentialLifecycleApplyResult credentialLifecycleOnAbort(
    CredentialLifecycleState& s,
    const char* rotationId
) {
    CredentialLifecycleApplyResult r{};

    if (s.phase == CredentialLifecyclePhase::Active && !s.pendingPresent) {
        r.accepted = true;  // no-op idempotente
        return r;
    }

    if (rotationId && rotationId[0] != '\0') {
        if (!credentialLifecycleSameRotation(s, rotationId)) {
            return r;
        }
    }

    s.phase = CredentialLifecyclePhase::Active;
    credentialLifecycleClearPending(s);
    s.fallbackAllowed = true;
    r.accepted = true;
    r.changed = true;
    return r;
}

inline bool credentialLifecycleShouldUsePending(const CredentialLifecycleState& s) {
    return s.phase == CredentialLifecyclePhase::AwaitingFinalize &&
           s.pendingPresent &&
           s.pendingEnabled;
}

inline const char* credentialLifecyclePhaseName(CredentialLifecyclePhase phase) {
    switch (phase) {
        case CredentialLifecyclePhase::Active:           return "active";
        case CredentialLifecyclePhase::Pending:          return "pending";
        case CredentialLifecyclePhase::AwaitingFinalize: return "awaiting_finalize";
    }
    return "unknown";
}
