#include "OtaConfirmedStateStore.h"
#include "../config.h"
#include <Arduino.h>
#include <Preferences.h>
#include <cstring>

namespace {

void clearIdentity(OtaImageIdentity* id) {
  if (id == nullptr) return;
  id->versionInt = 0;
  id->updateId[0] = '\0';
  id->imageSha256[0] = '\0';
}

bool readIdentity(
    Preferences& p,
    const char* keyOk,
    const char* keyV,
    const char* keyUid,
    const char* keySha,
    OtaImageIdentity* out) {
  clearIdentity(out);
  if (!p.getBool(keyOk, false)) {
    return false;
  }
  out->versionInt = p.getUInt(keyV, 0);
  p.getString(keyUid, out->updateId, sizeof(out->updateId));
  p.getString(keySha, out->imageSha256, sizeof(out->imageSha256));
  if (out->versionInt == 0) {
    clearIdentity(out);
    return false;
  }
  return true;
}

}  // namespace

bool OtaConfirmedStateStore::loadConfirmed(OtaImageIdentity* out) {
  if (out == nullptr) return false;
  Preferences p;
  if (!p.begin(NS, true)) {
    clearIdentity(out);
    return false;
  }
  const bool ok = readIdentity(
      p, KEY_CF_OK, KEY_CF_V, KEY_CF_UID, KEY_CF_SHA, out);
  p.end();
  return ok;
}

bool OtaConfirmedStateStore::loadPending(OtaImageIdentity* out) {
  if (out == nullptr) return false;
  Preferences p;
  if (!p.begin(NS, true)) {
    clearIdentity(out);
    return false;
  }
  const bool ok = readIdentity(
      p, KEY_PD_OK, KEY_PD_V, KEY_PD_UID, KEY_PD_SHA, out);
  p.end();
  return ok;
}

bool OtaConfirmedStateStore::writeIdentity(bool confirmed, const OtaImageIdentity& id) {
  if (id.versionInt == 0) return false;
  if (strlen(id.updateId) >= sizeof(OtaImageIdentity::updateId)) return false;
  if (strlen(id.imageSha256) >= sizeof(OtaImageIdentity::imageSha256)) return false;

  Preferences p;
  if (!p.begin(NS, false)) return false;

  if (confirmed) {
    p.putBool(KEY_CF_OK, false);
    p.putUInt(KEY_CF_V, id.versionInt);
    p.putString(KEY_CF_UID, id.updateId);
    p.putString(KEY_CF_SHA, id.imageSha256);
    p.putBool(KEY_CF_OK, true);
  } else {
    p.putBool(KEY_PD_OK, false);
    p.putUInt(KEY_PD_V, id.versionInt);
    p.putString(KEY_PD_UID, id.updateId);
    p.putString(KEY_PD_SHA, id.imageSha256);
    p.putBool(KEY_PD_OK, true);
  }
  p.end();
  return true;
}

bool OtaConfirmedStateStore::savePending(const OtaImageIdentity& candidate) {
  return writeIdentity(false, candidate);
}

bool OtaConfirmedStateStore::promotePendingToConfirmed() {
  OtaImageIdentity pending{};
  if (!loadPending(&pending)) {
    return false;
  }
  if (!writeIdentity(true, pending)) {
    return false;
  }
  discardPending();
  setNewOtaBlocked(false);
  LOG_INFO("[OTA] ConfirmedOtaState promovido versionInt=%lu updateId=%.8s...\n",
           static_cast<unsigned long>(pending.versionInt), pending.updateId);
  return true;
}

void OtaConfirmedStateStore::discardPending() {
  Preferences p;
  if (!p.begin(NS, false)) return;
  p.putBool(KEY_PD_OK, false);
  p.end();
  LOG_INFO("[OTA] ConfirmedOtaState pending descartado (confirmed intacto)\n");
}

bool OtaConfirmedStateStore::isNewOtaBlocked() {
  Preferences p;
  if (!p.begin(NS, true)) return true;  // fail-closed: sin NVS → bloquear
  const bool blocked = p.getBool(KEY_BLOCK, false);
  p.end();
  return blocked;
}

void OtaConfirmedStateStore::setNewOtaBlocked(bool blocked) {
  Preferences p;
  if (!p.begin(NS, false)) return;
  p.putBool(KEY_BLOCK, blocked);
  p.end();
  if (blocked) {
    LOG_INFO("[OTA] Nuevas OTA BLOQUEADAS hasta reconciliar ConfirmedOtaState\n");
  }
}

uint32_t OtaConfirmedStateStore::confirmedVersionIntOrZero() {
  OtaImageIdentity c{};
  if (!loadConfirmed(&c)) return 0;
  return c.versionInt;
}

bool OtaConfirmedStateStore::bootstrapConfirmedFromRunning(uint32_t runningVersionInt) {
  if (runningVersionInt == 0) return false;
  OtaImageIdentity existing{};
  if (loadConfirmed(&existing)) {
    return true;
  }
  OtaImageIdentity factory{};
  factory.versionInt = runningVersionInt;
  factory.updateId[0] = '\0';
  strncpy(factory.updateId, "factory", sizeof(factory.updateId) - 1);
  factory.imageSha256[0] = '\0';
  if (!writeIdentity(true, factory)) return false;
  LOG_INFO("[OTA] ConfirmedOtaState bootstrap factory versionInt=%lu\n",
           static_cast<unsigned long>(runningVersionInt));
  return true;
}

OtaConfirmReconcileResult OtaConfirmedStateStore::reconcileOnBoot(
    uint32_t runningVersionInt,
    bool wasPendingVerify,
    bool localHealthOk) {
  (void)bootstrapConfirmedFromRunning(runningVersionInt);

  OtaImageIdentity pending{};
  const bool hasPending = loadPending(&pending);

  if (wasPendingVerify && localHealthOk) {
    // Tras markBootValid: promover si pending coincide con imagen en ejecución.
    if (hasPending && pending.versionInt == runningVersionInt) {
      if (promotePendingToConfirmed()) {
        return OtaConfirmReconcileResult::kPromotedPending;
      }
      setNewOtaBlocked(true);
      return OtaConfirmReconcileResult::kBlockedNeedsReconcile;
    }
    if (hasPending && pending.versionInt != runningVersionInt) {
      // Desalineación típica de lab: manifest.versionInt ≠ FIRMWARE_VERSION_INT del bin.
      // Health OK en PENDING_VERIFY ⇒ la imagen en ejecución es la candidata real.
      if (pending.updateId[0] != '\0') {
        pending.versionInt = runningVersionInt;
        if (writeIdentity(false, pending) && promotePendingToConfirmed()) {
          LOG_INFO(
              "[OTA] ConfirmedOtaState heal: pending.versionInt≠run → floor=%lu\n",
              static_cast<unsigned long>(runningVersionInt));
          return OtaConfirmReconcileResult::kPromotedPending;
        }
      }
      setNewOtaBlocked(true);
      return OtaConfirmReconcileResult::kBlockedNeedsReconcile;
    }
    // Sin pending (p. ej. candidatura lab): no bloquear.
    return OtaConfirmReconcileResult::kOk;
  }

  if (wasPendingVerify && !localHealthOk) {
    // Rollback inminente: no promover; pending se descartará al volver imagen vieja.
    return OtaConfirmReconcileResult::kOk;
  }

  // No PENDING_VERIFY (imagen ya VALID / rollback completado).
  if (!hasPending) {
    setNewOtaBlocked(false);
    return OtaConfirmReconcileResult::kOk;
  }

  // Brownout: pending quedó; imagen ya no PENDING_VERIFY.
  if (pending.versionInt == runningVersionInt) {
    // Confirm local probablemente ocurrió; completar promoción.
    if (promotePendingToConfirmed()) {
      return OtaConfirmReconcileResult::kPromotedPending;
    }
    setNewOtaBlocked(true);
    return OtaConfirmReconcileResult::kBlockedNeedsReconcile;
  }

  // Imagen anterior volvió (rollback) u otra identidad → descartar pending.
  OtaImageIdentity confirmed{};
  loadConfirmed(&confirmed);
  discardPending();
  setNewOtaBlocked(false);
  LOG_INFO("[OTA] pending descartado tras imagen previa (run=%lu pend=%lu conf=%lu)\n",
           static_cast<unsigned long>(runningVersionInt),
           static_cast<unsigned long>(pending.versionInt),
           static_cast<unsigned long>(confirmed.versionInt));
  return OtaConfirmReconcileResult::kDiscardedPendingRollback;
}
