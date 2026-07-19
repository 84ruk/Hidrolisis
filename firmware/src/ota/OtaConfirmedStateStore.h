#pragma once

#include <cstdint>

/**
 * ConfirmedOtaState persistido (023 ADR-B1 §6 / T030 OK formal).
 *
 * - confirmed: último boot OTA confirmado (anti-rollback floor).
 * - pending: candidato tras apply, antes de promoción post-health.
 * - blockNewOta: corte entre confirm local y promoción → bloquear OTA
 *   hasta reconciliar identidad/health.
 *
 * MUST NOT usar solo FIRMWARE_VERSION_INT como política anti-rollback.
 */
struct OtaImageIdentity {
  uint32_t versionInt = 0;
  char updateId[48];
  char imageSha256[65];  // hex minúscula + NUL
};

enum class OtaConfirmReconcileResult : int {
  kOk = 0,
  kPromotedPending = 1,
  kDiscardedPendingRollback = 2,
  kBlockedNeedsReconcile = 3,
  kBootstrappedFactory = 4,
};

class OtaConfirmedStateStore {
public:
  /** Carga confirmed; valid=false si vacío/corrupto. */
  static bool loadConfirmed(OtaImageIdentity* out);

  /** Carga pending candidato. */
  static bool loadPending(OtaImageIdentity* out);

  /** Registra candidato tras apply exitoso (antes de reboot). */
  static bool savePending(const OtaImageIdentity& candidate);

  /** Promueve pending → confirmed y borra pending. */
  static bool promotePendingToConfirmed();

  /** Descarta pending; conserva confirmed. */
  static void discardPending();

  static bool isNewOtaBlocked();
  static void setNewOtaBlocked(bool blocked);

  /**
   * Floor anti-rollback: confirmed.versionInt si existe.
   * Si no hay confirmed, retorna 0 (caller debe bootstrap/reconcile antes).
   */
  static uint32_t confirmedVersionIntOrZero();

  /**
   * Reconciliación en boot (llamar desde setup tras conocer PENDING_VERIFY / health).
   *
   * @param runningVersionInt identidad compilada de la imagen en ejecución
   * @param wasPendingVerify  imagen arrancó en PENDING_VERIFY
   * @param localHealthOk     health local pasó y se llamó / va a llamar markBootValid
   */
  static OtaConfirmReconcileResult reconcileOnBoot(
      uint32_t runningVersionInt,
      bool wasPendingVerify,
      bool localHealthOk);

  /**
   * Bootstrap factory: si no hay confirmed, persiste identidad de la imagen actual
   * (versionInt compilado; updateId/sha vacíos o placeholders no secretos).
   */
  static bool bootstrapConfirmedFromRunning(uint32_t runningVersionInt);

private:
  static constexpr const char* NS = "ota_cfm";

  static constexpr const char* KEY_CF_OK = "cf_ok";
  static constexpr const char* KEY_CF_V = "cf_v";
  static constexpr const char* KEY_CF_UID = "cf_uid";
  static constexpr const char* KEY_CF_SHA = "cf_sha";

  static constexpr const char* KEY_PD_OK = "pd_ok";
  static constexpr const char* KEY_PD_V = "pd_v";
  static constexpr const char* KEY_PD_UID = "pd_uid";
  static constexpr const char* KEY_PD_SHA = "pd_sha";

  static constexpr const char* KEY_BLOCK = "blk";

  static bool writeIdentity(
      bool confirmed,
      const OtaImageIdentity& id);
};
