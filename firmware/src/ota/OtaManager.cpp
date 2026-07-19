#include "OtaManager.h"
#include "OtaRemoteConfirmStore.h"
#include "OtaManifestVerify.h"
#include "OtaManifestCanonical.h"
#include "OtaManifestTrigger.h"
#include "OtaRootPublicKeyProvider.h"
#include "OtaConfirmedStateStore.h"
#include "OtaHttpsAllowlist.h"
#include "../mqtt/MqttManager.h"
#include "../mqtt/topics.h"
#include <HTTPClient.h>
#include <WiFiClientSecure.h>
#include <Update.h>
#include <esp_ota_ops.h>
#include <esp_app_format.h>
#include <mbedtls/sha256.h>
#include <ctime>

// ─── Constantes ───────────────────────────────────────────────────────────────

// Tamaño del buffer de descarga. 4 KB es razonable para ESP32 con heap limitado.
static constexpr size_t OTA_CHUNK_SIZE = 4096;

// Timeout HTTP para la descarga del firmware (ms). 60 s es conservador para
// firmwares de ~1.9 MB sobre WiFi doméstico.
static constexpr int OTA_HTTP_TIMEOUT_MS = 60000;

// ─── Boot confirmation / rollback (023-B1b / B1c) ─────────────────────────────

static const char* otaImgStateName(esp_ota_img_states_t state) {
    switch (state) {
        case ESP_OTA_IMG_NEW:             return "NEW";
        case ESP_OTA_IMG_PENDING_VERIFY:  return "PENDING_VERIFY";
        case ESP_OTA_IMG_VALID:           return "VALID";
        case ESP_OTA_IMG_INVALID:         return "INVALID";
        case ESP_OTA_IMG_ABORTED:         return "ABORTED";
        case ESP_OTA_IMG_UNDEFINED:       return "UNDEFINED";
        default:                          return "UNKNOWN";
    }
}

/** Loguea label + estado OTA de una partición (diagnóstico lab). */
static void logPartitionOtaState(const char* tag, const esp_partition_t* part) {
    if (part == nullptr) {
        LOG_INFO("[OTA] %s=<none> state=UNAVAILABLE\n", tag);
        return;
    }
    const char* label = (part->label[0] != '\0') ? part->label : "(no-label)";
    esp_ota_img_states_t state = ESP_OTA_IMG_UNDEFINED;
    const esp_err_t err = esp_ota_get_state_partition(part, &state);
    if (err != ESP_OK) {
        LOG_INFO("[OTA] %s=%s addr=0x%08lx state=READ_FAIL err=%d\n",
                 tag, label, static_cast<unsigned long>(part->address),
                 static_cast<int>(err));
        return;
    }
    LOG_INFO("[OTA] %s=%s addr=0x%08lx state=%s (raw=0x%lx)\n",
             tag, label, static_cast<unsigned long>(part->address),
             otaImgStateName(state), static_cast<unsigned long>(state));
}

bool OtaManager::isRunningImagePendingVerify() {
    const esp_partition_t* running = esp_ota_get_running_partition();
    if (running == nullptr) {
        LOG_INFO("[OTA] No se pudo obtener partición en ejecución\n");
        return false;
    }
    esp_ota_img_states_t state;
    const esp_err_t err = esp_ota_get_state_partition(running, &state);
    if (err != ESP_OK) {
        LOG_INFO("[OTA] esp_ota_get_state_partition error: %d — no PENDING_VERIFY\n", err);
        return false;
    }
    return state == ESP_OTA_IMG_PENDING_VERIFY;
}

void OtaManager::logRunningImageIdentity() {
    const esp_partition_t* running = esp_ota_get_running_partition();
    if (running == nullptr) {
        LOG_INFO("[OTA] running=<none> state=UNAVAILABLE ver=%s verInt=%u\n",
                 FIRMWARE_VERSION, static_cast<unsigned>(FIRMWARE_VERSION_INT));
        return;
    }

    const char* label =
        (running->label[0] != '\0') ? running->label : "(no-label)";

    esp_ota_img_states_t state = ESP_OTA_IMG_UNDEFINED;
    const esp_err_t err = esp_ota_get_state_partition(running, &state);
    const char* stateName = (err == ESP_OK) ? otaImgStateName(state) : "READ_FAIL";

    LOG_INFO("[OTA] running=%s addr=0x%08lx size=0x%lx state=%s ver=%s verInt=%u\n",
             label,
             static_cast<unsigned long>(running->address),
             static_cast<unsigned long>(running->size),
             stateName,
             FIRMWARE_VERSION,
             static_cast<unsigned>(FIRMWARE_VERSION_INT));
#ifdef OTA_LAB_FORCE_HEALTH_FAIL
    LOG_INFO("[OTA] LAB_IMAGE=health_fail (OTA_LAB_FORCE_HEALTH_FAIL)\n");
#endif
}

void OtaManager::markBootValid() {
    // Cancela el rollback automático del bootloader.
    // Es un no-op si BOOTLOADER_APP_ROLLBACK_ENABLE no está habilitado,
    // por lo que es seguro llamarla cuando el health local ya pasó.
    esp_err_t err = esp_ota_mark_app_valid_cancel_rollback();
    if (err == ESP_OK) {
        LOG_VERBOSE("[OTA] Firmware marcado como válido (rollback cancelado)\n");
    } else if (err == ESP_ERR_NOT_SUPPORTED) {
        LOG_VERBOSE("[OTA] Rollback no habilitado en bootloader — markBootValid es no-op\n");
    } else {
        LOG_INFO("[OTA] Advertencia: esp_ota_mark_app_valid_cancel_rollback error: %d\n", err);
    }
}

void OtaManager::markInvalidAndRollbackAndReboot() {
    if (!isRunningImagePendingVerify()) {
        LOG_INFO("[OTA] markInvalidAndRollbackAndReboot ignorado — no PENDING_VERIFY\n");
        return;
    }
    LOG_INFO("[OTA] Health local FAIL en PENDING_VERIFY — invalidando y reiniciando\n");
    const esp_err_t err = esp_ota_mark_app_invalid_rollback_and_reboot();
    // Éxito: no retorna (reinicia). Fallo: fallback explícito (nunca halt).
    LOG_INFO("[OTA] mark_app_invalid_rollback_and_reboot falló (%d) — esp_restart\n",
             static_cast<int>(err));
    esp_restart();
}

bool OtaManager::candidateInactiveOtaPartitionAndReboot() {
    if (isRunningImagePendingVerify()) {
        LOG_INFO("[OTA] LAB candidata rechazada — running aún PENDING_VERIFY\n");
        return false;
    }

    const esp_partition_t* running = esp_ota_get_running_partition();
    if (running == nullptr) {
        LOG_INFO("[OTA] LAB candidata rechazada — sin partición running\n");
        return false;
    }

    // Misma selección que usaría una OTA en vuelo: el slot inactivo.
    const esp_partition_t* target = esp_ota_get_next_update_partition(nullptr);
    if (target == nullptr) {
        LOG_INFO("[OTA] LAB candidata rechazada — sin slot OTA inactivo\n");
        return false;
    }
    if (target->address == running->address) {
        LOG_INFO("[OTA] LAB candidata rechazada — next_update == running (%s)\n",
                 running->label);
        return false;
    }

    esp_app_desc_t desc;
    const esp_err_t descErr = esp_ota_get_partition_description(target, &desc);
    if (descErr != ESP_OK) {
        LOG_INFO("[OTA] LAB candidata rechazada — imagen inválida/ausente en %s (err=%d). "
                 "Escriba el .bin al slot inactivo antes de candidatar.\n",
                 target->label, static_cast<int>(descErr));
        return false;
    }

    LOG_INFO("[OTA] LAB candidata: running=%s → target=%s app_desc.ver=%s — "
             "esp_ota_set_boot_partition (espera NEW→PENDING_VERIFY)\n",
             running->label, target->label, desc.version);
#if defined(CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE) && CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE
    LOG_INFO("[OTA] LAB app-build: CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE=1 "
             "(bootloader en flash puede diferir)\n");
#else
    LOG_INFO("[OTA] LAB app-build: CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE unset/0 "
             "→ set_boot escribirá UNDEFINED, no NEW\n");
#endif

    logPartitionOtaState("pre_set target", target);

    const esp_err_t setErr = esp_ota_set_boot_partition(target);
    if (setErr != ESP_OK) {
        LOG_INFO("[OTA] LAB candidata falló set_boot (%d)\n", static_cast<int>(setErr));
        return false;
    }

    // Diagnóstico crítico: si rollback ON en la API de app, aquí debe verse NEW.
    logPartitionOtaState("post_set target", target);
    logPartitionOtaState("post_set running", running);
    LOG_INFO("[OTA] LAB candidata OK target=%s — reiniciando en 200ms "
             "(boot debe promover NEW→PENDING_VERIFY)\n",
             target->label);
    Serial.flush();
    delay(200);
    esp_restart();  // no retorna
    return true;
}

void OtaManager::logOtaSlotStates() {
    logPartitionOtaState("running", esp_ota_get_running_partition());
    logPartitionOtaState("next_update", esp_ota_get_next_update_partition(nullptr));
#if defined(CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE) && CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE
    LOG_INFO("[OTA] LAB app-build: CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE=1\n");
#else
    LOG_INFO("[OTA] LAB app-build: CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE unset/0\n");
#endif
}

// ─── handleTrigger ────────────────────────────────────────────────────────────

static bool sha256LooksLowerHex(const char* hex) {
    if (hex == nullptr) return false;
    const size_t n = strlen(hex);
    if (n != 64) return false;
    for (size_t i = 0; i < n; ++i) {
        const char c = hex[i];
        if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) return false;
    }
    return true;
}

static bool artifactRefMatchesSha(const char* artifactRef, const char* sha256) {
    if (artifactRef == nullptr || sha256 == nullptr) return false;
    char expected[80];
    const int n = snprintf(
        expected, sizeof(expected), "fw:sha256:%s", sha256);
    if (n <= 0 || static_cast<size_t>(n) >= sizeof(expected)) return false;
    return strcmp(artifactRef, expected) == 0;
}

/** time_valid fail-closed: exige SNTP/`getLocalTime` (no reutilizar fail-open de config). */
static bool otaTimeValidAndNowIso(char* nowIso, size_t nowIsoCap) {
    if (nowIso == nullptr || nowIsoCap < 25) return false;
    struct tm timeinfo {};
    // timeout 0: no esperar; si NTP no sincronizó → false (fail-closed).
    if (!getLocalTime(&timeinfo, 0)) {
        return false;
    }
    const int n = snprintf(
        nowIso, nowIsoCap, "%04d-%02d-%02dT%02d:%02d:%02d.000Z",
        timeinfo.tm_year + 1900, timeinfo.tm_mon + 1, timeinfo.tm_mday,
        timeinfo.tm_hour, timeinfo.tm_min, timeinfo.tm_sec);
    return n > 0 && static_cast<size_t>(n) < nowIsoCap;
}

void OtaManager::handleTrigger(const JsonDocument& doc) {
    const char* url = doc["url"] | "";
    const char* signature = doc["signature"] | "";

    ota_manifest::ManifestFields fields{};
    if (!ota_manifest::extractFieldsFromTrigger(doc, &fields)) {
        LOG_INFO("[OTA] Trigger incompleto (manifest firmado requerido) — ignorando\n");
        return;
    }
    if (url[0] == '\0' || signature[0] == '\0') {
        LOG_INFO("[OTA] Trigger sin url o signature — ignorando\n");
        return;
    }
    if (!sha256LooksLowerHex(fields.sha256)) {
        LOG_INFO("[OTA] sha256 no es hex minúscula de 64 chars — rechazado\n");
        publishStatus(fields.updateId, "error", "sha256_invalid");
        return;
    }
    if (!artifactRefMatchesSha(fields.artifactRef, fields.sha256)) {
        LOG_INFO("[OTA] artifactRef != fw:sha256:<sha256> — rechazado\n");
        publishStatus(fields.updateId, "error", "artifact_ref_mismatch");
        return;
    }

    LOG_INFO("[OTA] Trigger firmado — version: %s versionInt: %d updateId: %.8s...\n",
             fields.version, fields.versionInt, fields.updateId);

    if (OtaConfirmedStateStore::isNewOtaBlocked()) {
        LOG_INFO("[OTA] Bloqueado: ConfirmedOtaState requiere reconciliación\n");
        publishStatus(fields.updateId, "skipped", "ota_state_blocked");
        return;
    }

    // ── Binding deviceId ──────────────────────────────────────────────────────
    const char* localId = (_mqtt != nullptr) ? _mqtt->deviceId() : nullptr;
    if (localId == nullptr || localId[0] == '\0' ||
        strcmp(localId, fields.deviceId) != 0) {
        LOG_INFO("[OTA] deviceId mismatch — local=%s manifest=%s\n",
                 localId ? localId : "(null)", fields.deviceId);
        publishStatus(fields.updateId, "error", "device_id_mismatch");
        return;
    }

    // ── Firma ECDSA antes de cualquier flash ──────────────────────────────────
#if defined(OTA_SIGNED_MANIFEST_DISABLED)
    // BUILD_ENV_PROD sin OTA_PROD_SIGNED: no aceptar manifests (golden bloqueada).
    LOG_INFO("[OTA] Signed OTA disabled in this build (no prod root key)\n");
    publishStatus(fields.updateId, "error", "signed_ota_disabled");
    return;
#else
    char material[1024];
    const size_t materialLen =
        ota_manifest::buildCanonicalMaterial(fields, material, sizeof(material));
    if (materialLen == 0) {
        publishStatus(fields.updateId, "error", "canonical_build_failed");
        return;
    }

    const auto verifySt = ota_manifest::verifyEcdsaP256Sha256(
        material, materialLen, signature, OTA_ROOT_PUBLIC_KEY_PEM);
    if (verifySt != ota_manifest::VerifyStatus::kOk) {
        LOG_INFO("[OTA] Firma inválida (status=%d) — no se flashea\n",
                 static_cast<int>(verifySt));
        publishStatus(fields.updateId, "error", "signature_invalid");
        return;
    }
    publishStatus(fields.updateId, "verifying");
#endif

    // ── time_valid fail-closed + ventana issuedAt/expiresAt ───────────────────
    char nowIso[32];
    if (!otaTimeValidAndNowIso(nowIso, sizeof(nowIso))) {
        LOG_INFO("[OTA] time_valid=false (SNTP) — rechazado antes de flash\n");
        publishStatus(fields.updateId, "skipped", "time_valid_false");
        return;
    }
    if (fields.issuedAt[0] == '\0' || fields.expiresAt[0] == '\0') {
        publishStatus(fields.updateId, "skipped", "manifest_time_missing");
        return;
    }
    if (strcmp(nowIso, fields.issuedAt) < 0 ||
        strcmp(nowIso, fields.expiresAt) >= 0) {
        LOG_INFO("[OTA] Manifest fuera de ventana issued/expires — rechazado\n");
        publishStatus(fields.updateId, "skipped", "manifest_expired");
        return;
    }

    // ── Anti-rollback vía ConfirmedOtaState (no solo FIRMWARE_VERSION_INT) ────
    (void)OtaConfirmedStateStore::bootstrapConfirmedFromRunning(FIRMWARE_VERSION_INT);
    const uint32_t floor = OtaConfirmedStateStore::confirmedVersionIntOrZero();
    if (floor == 0 ||
        static_cast<uint32_t>(fields.versionInt) <= floor) {
        LOG_INFO("[OTA] Rechazado: versionInt %d no supera confirmed=%lu\n",
                 fields.versionInt, static_cast<unsigned long>(floor));
        publishStatus(fields.updateId, "skipped", "Version no superior a la confirmada");
        return;
    }

    if (!ota_https::isUrlAllowed(url, OTA_HTTPS_HOST_ALLOWLIST)) {
        LOG_INFO("[OTA] URL host no permitido / no HTTPS — rechazado\n");
        publishStatus(fields.updateId, "error", "url_host_not_allowed");
        return;
    }

    publishStatus(fields.updateId, "downloading");

    const bool ok = downloadAndApply(
        url,
        fields.sha256,
        fields.updateId,
        fields.sizeBytes,
        static_cast<uint32_t>(fields.versionInt));

    if (!ok) {
        LOG_INFO("[OTA] Proceso OTA fallido — firmware anterior intacto\n");
    }
}

// ─── downloadAndApply ─────────────────────────────────────────────────────────

bool OtaManager::downloadAndApply(const char* url,
                                   const char* expectedSha256,
                                   const char* updateId,
                                   int expectedSizeBytes,
                                   uint32_t versionInt) {
    // ── Configurar TLS ────────────────────────────────────────────────────────
    WiFiClientSecure tlsClient;
#ifdef BUILD_ENV_PROD
    tlsClient.setCACert(TLS_CA_CERT);
    LOG_INFO("[OTA] TLS: verificación de certificado habilitada\n");
#else
  #ifdef TLS_DEV_SKIP_VERIFY
    if (TLS_DEV_SKIP_VERIFY) {
        tlsClient.setInsecure();
        LOG_INFO("[OTA] TLS: verificación omitida (DEV)\n");
    } else {
        tlsClient.setCACert(TLS_CA_CERT);
    }
  #else
    tlsClient.setCACert(TLS_CA_CERT);
  #endif
#endif

    HTTPClient http;
    http.setTimeout(OTA_HTTP_TIMEOUT_MS);

    if (!http.begin(tlsClient, url)) {
        LOG_INFO("[OTA] Error: no se pudo inicializar HTTPClient para %s\n", url);
        publishStatus(updateId, "error", "No se pudo inicializar HTTPClient");
        return false;
    }

    const int httpCode = http.GET();
    if (httpCode != HTTP_CODE_OK) {
        LOG_INFO("[OTA] Error HTTP: %d\n", httpCode);
        http.end();
        publishStatus(updateId, "error", "HTTP error en descarga");
        return false;
    }

    const int contentLength = http.getSize();
    if (contentLength <= 0) {
        LOG_INFO("[OTA] Error: Content-Length no disponible o inválido (%d)\n", contentLength);
        http.end();
        publishStatus(updateId, "error", "Content-Length invalido");
        return false;
    }
    if (expectedSizeBytes > 0 && contentLength != expectedSizeBytes) {
        LOG_INFO("[OTA] sizeBytes mismatch: header=%d manifest=%d — no flash\n",
                 contentLength, expectedSizeBytes);
        http.end();
        publishStatus(updateId, "error", "size_mismatch");
        return false;
    }

    LOG_INFO("[OTA] Descargando %d bytes...\n", contentLength);

    // ── Inicializar Update (solo tras firma + size OK) ─────────────────────────
    if (!Update.begin(contentLength, U_FLASH)) {
        LOG_INFO("[OTA] Error al iniciar Update: %s\n", Update.errorString());
        http.end();
        publishStatus(updateId, "error", Update.errorString());
        return false;
    }

    // ── Inicializar SHA256 en streaming ───────────────────────────────────────
    mbedtls_sha256_context sha256ctx;
    mbedtls_sha256_init(&sha256ctx);
    if (mbedtls_sha256_starts_ret(&sha256ctx, 0) != 0) {
        LOG_INFO("[OTA] Error al inicializar SHA256\n");
        Update.abort();
        http.end();
        mbedtls_sha256_free(&sha256ctx);
        publishStatus(updateId, "error", "Error al inicializar SHA256");
        return false;
    }

    // ── Descargar y escribir en chunks ────────────────────────────────────────
    WiFiClient* stream = http.getStreamPtr();
    uint8_t     buf[OTA_CHUNK_SIZE];
    int         written = 0;

    while (http.connected() && written < contentLength) {
        const size_t available = stream->available();
        if (available == 0) {
            delay(1);
            continue;
        }

        const size_t toRead = min(available, sizeof(buf));
        const int    read   = stream->readBytes(buf, toRead);
        if (read <= 0) break;

        mbedtls_sha256_update_ret(&sha256ctx, buf, (size_t)read);

        const size_t writ = Update.write(buf, (size_t)read);
        if (writ != (size_t)read) {
            LOG_INFO("[OTA] Error de escritura en partición: %s\n", Update.errorString());
            Update.abort();
            http.end();
            mbedtls_sha256_free(&sha256ctx);
            publishStatus(updateId, "error", Update.errorString());
            return false;
        }

        written += read;

        // Log de progreso cada 10%
        const int pct = (written * 100) / contentLength;
        static int lastPct = -1;
        if (pct / 10 > lastPct / 10) {
            lastPct = pct;
            LOG_INFO("[OTA] Progreso: %d%%\n", pct);
        }
    }

    http.end();

    if (written != contentLength) {
        LOG_INFO("[OTA] Error: descarga incompleta (%d/%d bytes)\n", written, contentLength);
        Update.abort();
        mbedtls_sha256_free(&sha256ctx);
        publishStatus(updateId, "error", "Descarga incompleta");
        return false;
    }

    // ── Verificar SHA256 ──────────────────────────────────────────────────────
    publishStatus(updateId, "verifying");

    uint8_t hashBytes[32];
    if (mbedtls_sha256_finish_ret(&sha256ctx, hashBytes) != 0) {
        LOG_INFO("[OTA] Error al finalizar SHA256\n");
        Update.abort();
        mbedtls_sha256_free(&sha256ctx);
        publishStatus(updateId, "error", "Error al finalizar SHA256");
        return false;
    }
    mbedtls_sha256_free(&sha256ctx);

    // Convertir hash a hex para comparar con el esperado
    char computedHex[65];
    for (int i = 0; i < 32; i++) {
        snprintf(computedHex + i * 2, 3, "%02x", hashBytes[i]);
    }
    computedHex[64] = '\0';

    // Comparación estricta minúscula (ADR-B1)
    if (strcmp(computedHex, expectedSha256) != 0) {
        LOG_INFO("[OTA] SHA256 no coincide!\n  esperado:  %s\n  calculado: %s\n",
                 expectedSha256, computedHex);
        Update.abort();
        publishStatus(updateId, "error", "SHA256 no coincide — firmware descartado");
        return false;
    }

    LOG_INFO("[OTA] SHA256 verificado OK\n");

    // ── Aplicar update ────────────────────────────────────────────────────────
    publishStatus(updateId, "applying");

    if (!Update.end(true)) {  // true = marca la nueva partición como boot activo
        LOG_INFO("[OTA] Error al finalizar Update: %s\n", Update.errorString());
        publishStatus(updateId, "error", Update.errorString());
        return false;
    }

    LOG_INFO("[OTA] Firmware aplicado — reiniciando en 2 s...\n");
    // Candidato ConfirmedOtaState (pending) antes del reboot.
    OtaImageIdentity candidate{};
    candidate.versionInt = versionInt;
    strncpy(candidate.updateId, updateId, sizeof(candidate.updateId) - 1);
    candidate.updateId[sizeof(candidate.updateId) - 1] = '\0';
    strncpy(candidate.imageSha256, expectedSha256, sizeof(candidate.imageSha256) - 1);
    candidate.imageSha256[sizeof(candidate.imageSha256) - 1] = '\0';
    if (!OtaConfirmedStateStore::savePending(candidate)) {
        LOG_INFO("[OTA] Advertencia: no se pudo persistir pending ConfirmedOtaState\n");
    }
    // Confirm remota (T024): updateId en NVS aparte.
    (void)OtaRemoteConfirmStore::saveBootConfirmed(updateId);
    publishStatus(updateId, "rebooting");

    delay(2000);
    ESP.restart();

    return true;
}

void OtaManager::flushPendingRemoteStatus() {
    if (_mqtt == nullptr) {
        return;
    }

    const OtaRemotePending pending = OtaRemoteConfirmStore::load();
    if (pending.kind == OtaRemotePendingKind::None) {
        return;
    }

    if (pending.kind == OtaRemotePendingKind::BootConfirmed) {
        publishStatus(pending.updateId, "success", "boot_confirmed_local");
        LOG_INFO("[OTA] Confirmación remota publicada (post-health local)\n");
    } else if (pending.kind == OtaRemotePendingKind::RolledBack) {
        publishStatus(pending.updateId, "error", "rolled_back_local_health");
        LOG_INFO("[OTA] Informe remoto rolled_back publicado\n");
    }

    OtaRemoteConfirmStore::clear();
}

// ─── publishStatus ────────────────────────────────────────────────────────────

void OtaManager::publishStatus(const char* updateId,
                                const char* status,
                                const char* detail) {
    if (!_mqtt) return;
    _mqtt->publishOtaStatus(updateId, status, detail);
}
