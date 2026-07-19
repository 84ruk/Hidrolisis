#pragma once

/**
 * Orden de confirmación de boot OTA (023-B1a / ADR-B1).
 *
 * Flujo obligatorio:
 *   1) healthcheck local OK (sin Wi‑Fi/MQTT)
 *   2) confirmación local (markBootValid)
 *   3) intento de publicación remota (opcional / posterior)
 *
 * No descarga ni flashea. No llama a esp_ota_*.
 */
class OtaBootConfirmOrder {
public:
  enum class Phase : int {
    kAwaitingLocalHealth = 0,
    kHealthPassed = 1,
    kLocalBootConfirmed = 2,
    kRemotePublishAttempted = 3,
  };

  Phase phase() const { return phase_; }

  bool canConfirmLocalBoot() const {
    return phase_ == Phase::kHealthPassed;
  }

  bool canAttemptRemotePublish() const {
    return phase_ == Phase::kLocalBootConfirmed ||
           phase_ == Phase::kRemotePublishAttempted;
  }

  /** Healthcheck local pasó (safe I/O, NVS, watchdog cycles). */
  bool noteLocalHealthPassed() {
    if (phase_ != Phase::kAwaitingLocalHealth) {
      return false;
    }
    phase_ = Phase::kHealthPassed;
    return true;
  }

  /**
   * Confirmación local de boot (equivalente conceptual a markBootValid).
   * Prohibido antes del healthcheck. No requiere red.
   */
  bool confirmLocalBoot() {
    if (!canConfirmLocalBoot()) {
      return false;
    }
    phase_ = Phase::kLocalBootConfirmed;
    return true;
  }

  /**
   * Intento de publicar resultado remoto. Solo tras confirmación local.
   * Fallo de red no revierte la confirmación local.
   */
  bool noteRemotePublishAttempted() {
    if (phase_ != Phase::kLocalBootConfirmed &&
        phase_ != Phase::kRemotePublishAttempted) {
      return false;
    }
    phase_ = Phase::kRemotePublishAttempted;
    return true;
  }

  bool isLocalBootConfirmed() const {
    return phase_ == Phase::kLocalBootConfirmed ||
           phase_ == Phase::kRemotePublishAttempted;
  }

private:
  Phase phase_ = Phase::kAwaitingLocalHealth;
};
