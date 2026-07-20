#include "OtaManager.h"
#include "OtaEligibility.h"
#include "OtaEligibilitySignals.h"
#include "OtaRemoteConfirmStore.h"
#include "OtaManifestVerify.h"
#include "OtaManifestCanonical.h"
#include "OtaManifestTrigger.h"
#include "OtaRootPublicKeyProvider.h"
#include "OtaConfirmedStateStore.h"
#include "OtaHttpsAllowlist.h"
#include "../actuators/Heater.h"
#include "../actuators/DosingPump.h"
#include "../state_machine/ReactorFSM.h"
#include "../mqtt/MqttManager.h"
#include "../mqtt/topics.h"
#include <HTTPClient.h>
#include <WiFiClient.h>
#include <WiFiClientSecure.h>
#include <Update.h>
#include <esp_ota_ops.h>
#include <esp_app_format.h>
#include <mbedtls/sha256.h>
#include <ctime>
#include <cstring>

// ─── Constantes ───────────────────────────────────────────────────────────────

// Tamaño del buffer de descarga. 4 KB es razonable para ESP32 con heap limitado.
static constexpr size_t OTA_CHUNK_SIZE = 4096;

// Timeout HTTP: conexión/inactividad entre lecturas (T012 / OTA_TIMEOUTS_T012.md).
// NO es techo total de descarga — firmwares ~1–2 MB en WiFi lento siguen OK si hay progreso.
static constexpr int OTA_HTTP_TIMEOUT_MS = 60000;

void OtaManager::setEligibilitySources(ReactorFSM* fsm,
                                       Heater* heater,
                                       DosingPump* pump) {
    _fsm = fsm;
    _heater = heater;
    _pump = pump;
}

bool OtaManager::passEligibilityGateOrSkip(const char* updateId) {
    // T044/T048: misma política compile-time que el heartbeat (deriveFromSources).
    const OtaEligibility::Result result = OtaEligibility::deriveFromSources(
        _fsm, _heater, _pump, _runtimeReady);
    if (result.value == OtaEligibility::Value::Idle) {
        return true;
    }

    const char* detail = "edge_state_unknown";
    if (result.reasonCount > 0) {
        detail = OtaEligibility::reasonWire(result.reasons[0]);
    }
    LOG_INFO("[OTA] Gate local skip — detail=%s\n", detail);
    publishStatus(updateId, "skipped", detail);
    return false;
}

/**
 * T049: drena MQTT en modo commands-only.
 * No despacha config/credentials/ota → no reentra handleTrigger ni muta
 * sensorMode mid-session. START/STOP sí actualizan FSM/actuadores antes del gate.
 */
void OtaManager::pumpMqtt() {
    if (_mqtt == nullptr) {
        return;
    }
    _mqtt->setOtaPumpIngress(true);
    _mqtt->loop();
    _mqtt->setOtaPumpIngress(false);
}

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

/** time_valid fail-closed: exige epoch SNTP; formatea **UTC** (gmtime), no hora local. */
static bool otaTimeValidAndNowIso(char* nowIso, size_t nowIsoCap) {
    if (nowIso == nullptr || nowIsoCap < 25) return false;
    const time_t now = time(nullptr);
    // Antes de SNTP suele ser < 2021-01-01; fail-closed.
    if (now < 1609459200) {
        return false;
    }
    struct tm timeinfo {};
    if (gmtime_r(&now, &timeinfo) == nullptr) {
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
    const char* updateIdHint = doc["updateId"] | "";

    // T049: anti-reentrada — pumpMqtt puede reentregar ota/trigger mid-download.
    if (_otaSession.inProgress()) {
        LOG_INFO("[OTA] Trigger rechazado — sesión OTA en curso (no reentrada)\n");
        if (updateIdHint[0] != '\0') {
            publishStatus(updateIdHint, "skipped", "ota_in_progress");
        }
        return;
    }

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
    // nowIso es resolución de segundo (.000Z); issued/expires traen ms reales.
    // Comparar solo YYYY-MM-DDTHH:MM:SS (19 chars) evita rechazo en el mismo segundo.
    static constexpr size_t kIsoSecondLen = 19;
    if (strncmp(nowIso, fields.issuedAt, kIsoSecondLen) < 0 ||
        strncmp(nowIso, fields.expiresAt, kIsoSecondLen) >= 0) {
        LOG_INFO("[OTA] Manifest fuera de ventana — now=%s issued=%s expires=%s\n",
                 nowIso, fields.issuedAt, fields.expiresAt);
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

    // Poseer sesión solo durante download/apply (validaciones previas no bloquean).
    if (!_otaSession.tryEnter()) {
        LOG_INFO("[OTA] Trigger rechazado — carrera al entrar sesión OTA\n");
        publishStatus(fields.updateId, "skipped", "ota_in_progress");
        return;
    }
    {
        ota_session::ScopedEnter hold(_otaSession);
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
}

// ─── downloadAndApply ─────────────────────────────────────────────────────────

// ─── downloadAndApply ─────────────────────────────────────────────────────────

/** Cuerpo compartido tras http.begin + GET OK. El WiFiClient debe seguir vivo. */
static bool otaFinishDownload(HTTPClient& http,
                              const char* expectedSha256,
                              const char* updateId,
                              int expectedSizeBytes,
                              uint32_t versionInt,
                              OtaManager* self) {
    const int contentLength = http.getSize();
    if (contentLength <= 0) {
        LOG_INFO("[OTA] Error: Content-Length no disponible o inválido (%d)\n", contentLength);
        http.end();
        self->publishStatus(updateId, "error", "Content-Length invalido");
        return false;
    }
    if (expectedSizeBytes > 0 && contentLength != expectedSizeBytes) {
        LOG_INFO("[OTA] sizeBytes mismatch: header=%d manifest=%d — no flash\n",
                 contentLength, expectedSizeBytes);
        http.end();
        self->publishStatus(updateId, "error", "size_mismatch");
        return false;
    }

    LOG_INFO("[OTA] Descargando %d bytes...\n", contentLength);

    // Ventana TOCTOU: tras status "downloading", permitir START→PRECHECK vía MQTT
    // antes de Update.begin (OTA corre dentro del callback MQTT y bloquea el loop).
    for (int i = 0; i < 150; ++i) {
        self->pumpMqtt();
        delay(10);
    }

    // T044: revalidación local inmediatamente antes de Update.begin (T014 §4).
    if (!self->passEligibilityGateOrSkip(updateId)) {
        http.end();
        return false;
    }

    if (!Update.begin(contentLength, U_FLASH)) {
        LOG_INFO("[OTA] Error al iniciar Update: %s\n", Update.errorString());
        http.end();
        self->publishStatus(updateId, "error", Update.errorString());
        return false;
    }

    mbedtls_sha256_context sha256ctx;
    mbedtls_sha256_init(&sha256ctx);
    if (mbedtls_sha256_starts_ret(&sha256ctx, 0) != 0) {
        LOG_INFO("[OTA] Error al inicializar SHA256\n");
        Update.abort();
        http.end();
        mbedtls_sha256_free(&sha256ctx);
        self->publishStatus(updateId, "error", "Error al inicializar SHA256");
        return false;
    }

    // Buffer estático: evita ~4 KB extra en el stack junto a HTTPClient.
    static uint8_t buf[OTA_CHUNK_SIZE];
    WiFiClient* stream = http.getStreamPtr();
    int written = 0;
    int lastPct = -1;

    while (http.connected() && written < contentLength) {
        self->pumpMqtt();
        // Revalidación continua: proceso iniciado mid-download → abort sin apply.
        if ((written % (OTA_CHUNK_SIZE * 8)) < OTA_CHUNK_SIZE) {
            if (!self->passEligibilityGateOrSkip(updateId)) {
                Update.abort();
                http.end();
                mbedtls_sha256_free(&sha256ctx);
                return false;
            }
        }

        const size_t available = stream->available();
        if (available == 0) {
            delay(1);
            continue;
        }

        const size_t toRead = min(available, sizeof(buf));
        const int read = stream->readBytes(buf, toRead);
        if (read <= 0) break;

        mbedtls_sha256_update_ret(&sha256ctx, buf, (size_t)read);

        const size_t writ = Update.write(buf, (size_t)read);
        if (writ != (size_t)read) {
            LOG_INFO("[OTA] Error de escritura en partición: %s\n", Update.errorString());
            Update.abort();
            http.end();
            mbedtls_sha256_free(&sha256ctx);
            self->publishStatus(updateId, "error", Update.errorString());
            return false;
        }

        written += read;
        const int pct = (written * 100) / contentLength;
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
        self->publishStatus(updateId, "error", "Descarga incompleta");
        return false;
    }

    self->publishStatus(updateId, "verifying");

    uint8_t hashBytes[32];
    if (mbedtls_sha256_finish_ret(&sha256ctx, hashBytes) != 0) {
        LOG_INFO("[OTA] Error al finalizar SHA256\n");
        Update.abort();
        mbedtls_sha256_free(&sha256ctx);
        self->publishStatus(updateId, "error", "Error al finalizar SHA256");
        return false;
    }
    mbedtls_sha256_free(&sha256ctx);

    char computedHex[65];
    for (int i = 0; i < 32; i++) {
        snprintf(computedHex + i * 2, 3, "%02x", hashBytes[i]);
    }
    computedHex[64] = '\0';

    if (strcmp(computedHex, expectedSha256) != 0) {
        LOG_INFO("[OTA] SHA256 no coincide!\n  esperado:  %s\n  calculado: %s\n",
                 expectedSha256, computedHex);
        Update.abort();
        self->publishStatus(updateId, "error", "SHA256 no coincide — firmware descartado");
        return false;
    }

    LOG_INFO("[OTA] SHA256 verificado OK\n");
    self->publishStatus(updateId, "applying");

    if (!Update.end(true)) {
        LOG_INFO("[OTA] Error al finalizar Update: %s\n", Update.errorString());
        self->publishStatus(updateId, "error", Update.errorString());
        return false;
    }

    LOG_INFO("[OTA] Firmware aplicado — reiniciando en 2 s...\n");
    OtaImageIdentity candidate{};
    candidate.versionInt = versionInt;
    strncpy(candidate.updateId, updateId, sizeof(candidate.updateId) - 1);
    candidate.updateId[sizeof(candidate.updateId) - 1] = '\0';
    strncpy(candidate.imageSha256, expectedSha256, sizeof(candidate.imageSha256) - 1);
    candidate.imageSha256[sizeof(candidate.imageSha256) - 1] = '\0';
    if (!OtaConfirmedStateStore::savePending(candidate)) {
        LOG_INFO("[OTA] Advertencia: no se pudo persistir pending ConfirmedOtaState\n");
    }
    (void)OtaRemoteConfirmStore::saveBootConfirmed(updateId);
    self->publishStatus(updateId, "rebooting");

    delay(2000);
    ESP.restart();
    return true;
}

bool OtaManager::downloadAndApply(const char* url,
                                   const char* expectedSha256,
                                   const char* updateId,
                                   int expectedSizeBytes,
                                   uint32_t versionInt) {
    HTTPClient http;
    http.setTimeout(OTA_HTTP_TIMEOUT_MS);

    const bool useTls = (strncmp(url, "https://", 8) == 0);

    // Importante: no construir WiFiClientSecure en el path HTTP (stack overflow / panic).
    if (useTls) {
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
        tlsClient.setInsecure();
        LOG_INFO("[OTA] TLS: verificación omitida (lab/non-prod)\n");
  #endif
#endif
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
        return otaFinishDownload(
            http, expectedSha256, updateId, expectedSizeBytes, versionInt, this);
    }

#ifdef BUILD_ENV_PROD
    LOG_INFO("[OTA] HTTP plano prohibido en prod\n");
    publishStatus(updateId, "error", "http_not_allowed_in_prod");
    return false;
#else
    {
        WiFiClient plainClient;
        LOG_INFO("[OTA] Descarga HTTP (sin TLS)\n");
        if (!http.begin(plainClient, url)) {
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
        return otaFinishDownload(
            http, expectedSha256, updateId, expectedSizeBytes, versionInt, this);
    }
#endif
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
