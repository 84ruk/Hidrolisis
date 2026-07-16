#include "MqttCredentials.h"
#include "../config.h"
#include <Preferences.h>
#include <string.h>

constexpr const char* MqttCredStore::NS_SLOT[2];
constexpr const char* MqttCredStore::NS_META;
constexpr const char* MqttCredStore::NS_PEND;
constexpr const char* MqttCredStore::KEY_HOST;
constexpr const char* MqttCredStore::KEY_PORT;
constexpr const char* MqttCredStore::KEY_USER;
constexpr const char* MqttCredStore::KEY_PASS;
constexpr const char* MqttCredStore::KEY_VER;
constexpr const char* MqttCredStore::KEY_VALID;
constexpr const char* MqttCredStore::KEY_ACTIVE;
constexpr const char* MqttCredStore::KEY_PEND_RID;
constexpr const char* MqttCredStore::KEY_PEND_PASS;
constexpr const char* MqttCredStore::KEY_PEND_CRC;
constexpr const char* MqttCredStore::KEY_PEND_VALID;

// ─── Privados ─────────────────────────────────────────────────────────────────

uint8_t MqttCredStore::activeSlot() {
    Preferences p;
    p.begin(NS_META, true);
    const uint8_t slot = (uint8_t)p.getUChar(KEY_ACTIVE, 0);
    p.end();
    return slot < 2 ? slot : 0;
}

void MqttCredStore::setActiveSlot(uint8_t slot) {
    Preferences p;
    p.begin(NS_META, false);
    p.putUChar(KEY_ACTIVE, slot);
    p.end();
}

void MqttCredStore::invalidateSlot(uint8_t slot) {
    Preferences p;
    p.begin(NS_SLOT[slot], false);
    p.putBool(KEY_VALID, false);
    p.end();
}

bool MqttCredStore::readSlot(uint8_t slot, MqttCredentials& out) {
    Preferences p;
    p.begin(NS_SLOT[slot], true);  // read-only

    // Verificar marcador de integridad antes de leer el resto
    if (!p.getBool(KEY_VALID, false)) {
        p.end();
        return false;
    }

    p.getString(KEY_HOST, out.host,     sizeof(out.host));
    out.port = p.getUShort(KEY_PORT, 1883);
    p.getString(KEY_USER, out.username, sizeof(out.username));
    p.getString(KEY_PASS, out.password, sizeof(out.password));
    out.version     = p.getUInt(KEY_VER, 0);
    out.provisioned = true;

    p.end();
    return true;
}

bool MqttCredStore::writeSlot(uint8_t slot, const MqttCredentials& creds, uint32_t version) {
    Preferences p;
    p.begin(NS_SLOT[slot], false);  // read-write

    // Paso 1: invalidar primero (en caso de escritura parcial previa)
    p.putBool(KEY_VALID, false);

    // Paso 2: escribir todos los campos
    p.putString (KEY_HOST, creds.host);
    p.putUShort (KEY_PORT, creds.port);
    p.putString (KEY_USER, creds.username);
    p.putString (KEY_PASS, creds.password);
    p.putUInt   (KEY_VER,  version);

    // Paso 3: marcar como válido — SIEMPRE AL FINAL
    // Si hay un corte de energía antes de este punto, readSlot() retornará false.
    p.putBool(KEY_VALID, true);

    p.end();
    return true;
}

uint32_t MqttCredStore::computePendingCrc(const char* rotationId, const char* password) {
    // FNV-1a 32-bit — integridad pending sin exponer el secret en logs.
    uint32_t h = 2166136261u;
    if (rotationId) {
        for (const unsigned char* p = (const unsigned char*)rotationId; *p; ++p) {
            h ^= *p;
            h *= 16777619u;
        }
    }
    h ^= (unsigned char)':';
    h *= 16777619u;
    if (password) {
        for (const unsigned char* p = (const unsigned char*)password; *p; ++p) {
            h ^= *p;
            h *= 16777619u;
        }
    }
    return h;
}

bool MqttCredStore::readPendingRaw(char* rotationIdOut, size_t ridLen,
                                   char* passwordOut, size_t passLen,
                                   uint32_t* crcOut) {
    if (!rotationIdOut || ridLen == 0 || !passwordOut || passLen == 0) return false;

    Preferences p;
    p.begin(NS_PEND, true);
    if (!p.getBool(KEY_PEND_VALID, false)) {
        p.end();
        return false;
    }
    p.getString(KEY_PEND_RID, rotationIdOut, ridLen);
    p.getString(KEY_PEND_PASS, passwordOut, passLen);
    const uint32_t storedCrc = p.getUInt(KEY_PEND_CRC, 0);
    p.end();

    if (rotationIdOut[0] == '\0' || passwordOut[0] == '\0') return false;
    if (storedCrc != computePendingCrc(rotationIdOut, passwordOut)) {
        LOG_INFO("[CREDS] Pending CRC mismatch — ignorando mqtt_pend\n");
        return false;
    }
    if (crcOut) *crcOut = storedCrc;
    return true;
}

void MqttCredStore::wipePendingNamespace() {
    Preferences p;
    p.begin(NS_PEND, false);
    p.clear();
    p.end();
}

// ─── Públicos ─────────────────────────────────────────────────────────────────

MqttCredentials MqttCredStore::load() {
    MqttCredentials out{};
    out.provisioned = false;

    const uint8_t active   = activeSlot();
    const uint8_t fallback = active ^ 1;  // 0↔1

    // Intentar slot activo, luego el alterno
    for (uint8_t i = 0; i < 2; i++) {
        const uint8_t slot = (i == 0) ? active : fallback;
        if (readSlot(slot, out)) {
            if (i == 1) {
                // El slot activo estaba inválido — recuperado desde el alterno.
                // Actualizar meta para que el próximo boot no repita el fallback.
                LOG_INFO("[CREDS] Slot %d invalido — recuperado desde slot %d (v%u)\n",
                         active, fallback, out.version);
                setActiveSlot(fallback);
            } else {
                LOG_INFO("[CREDS] Slot %d cargado (v%u)\n", slot, out.version);
            }
            return out;
        }
    }

    LOG_INFO("[CREDS] Sin slots validos — se requiere provisioning\n");
    return out;
}

bool MqttCredStore::save(const MqttCredentials& creds, uint32_t version) {
    const uint8_t active   = activeSlot();
    const uint8_t inactive = active ^ 1;

    // Paso 1: escribir en slot inactivo
    if (!writeSlot(inactive, creds, version)) {
        LOG_INFO("[CREDS] Error al escribir slot %d\n", inactive);
        return false;
    }

    // Paso 2: conmutar slot activo en meta
    setActiveSlot(inactive);

    // Paso 3: invalidar slot anterior
    invalidateSlot(active);

    LOG_INFO("[CREDS] Slot %d activo (v%u)\n", inactive, version);
    return true;
}

void MqttCredStore::clear() {
    for (uint8_t i = 0; i < 2; i++) {
        Preferences p;
        p.begin(NS_SLOT[i], false);
        p.clear();
        p.end();
    }
    Preferences meta;
    meta.begin(NS_META, false);
    meta.clear();
    meta.end();
    wipePendingNamespace();

    LOG_INFO("[CREDS] Credenciales MQTT borradas de NVS\n");
}

bool MqttCredStore::isProvisioned() {
    const uint8_t active   = activeSlot();
    const uint8_t fallback = active ^ 1;

    for (uint8_t i = 0; i < 2; i++) {
        const uint8_t slot = (i == 0) ? active : fallback;
        Preferences p;
        p.begin(NS_SLOT[slot], true);
        const bool valid = p.getBool(KEY_VALID, false);
        p.end();
        if (valid) return true;
    }
    return false;
}

SavePendingResult MqttCredStore::savePending(const char* rotationId, const char* password) {
    if (!rotationId || !password || rotationId[0] == '\0' || password[0] == '\0') {
        return SavePendingResult::InvalidArgs;
    }
    if (strlen(rotationId) != 32) {
        return SavePendingResult::InvalidArgs;
    }
    for (size_t i = 0; i < 32; i++) {
        const char c = rotationId[i];
        const bool hex =
            (c >= '0' && c <= '9') ||
            (c >= 'a' && c <= 'f') ||
            (c >= 'A' && c <= 'F');
        if (!hex) {
            return SavePendingResult::InvalidArgs;
        }
    }
    if (strlen(password) >= 129) {
        return SavePendingResult::InvalidArgs;
    }

    char existingRid[33] = {};
    char existingPass[129] = {};
    if (readPendingRaw(existingRid, sizeof(existingRid),
                       existingPass, sizeof(existingPass), nullptr)) {
        // Comparación case-insensitive del rotationId
        bool same = true;
        for (size_t i = 0; i < 32; i++) {
            char a = existingRid[i];
            char b = rotationId[i];
            if (a >= 'A' && a <= 'F') a = static_cast<char>(a - 'A' + 'a');
            if (b >= 'A' && b <= 'F') b = static_cast<char>(b - 'A' + 'a');
            if (a != b) { same = false; break; }
        }
        if (same) {
            LOG_INFO("[CREDS] Pending idempotente rotation %.8s…\n", rotationId);
            return SavePendingResult::Idempotent;
        }
        LOG_INFO("[CREDS] Pending conflict — otro rotationId activo\n");
        return SavePendingResult::Conflict;
    }

    const uint32_t crc = computePendingCrc(rotationId, password);

    Preferences p;
    p.begin(NS_PEND, false);
    p.putBool(KEY_PEND_VALID, false);
    p.putString(KEY_PEND_RID, rotationId);
    p.putString(KEY_PEND_PASS, password);
    p.putUInt(KEY_PEND_CRC, crc);
    p.putBool(KEY_PEND_VALID, true);  // último — durable mark
    p.end();

    // Verificar lectura
    char checkRid[33] = {};
    char checkPass[129] = {};
    if (!readPendingRaw(checkRid, sizeof(checkRid), checkPass, sizeof(checkPass), nullptr)) {
        LOG_INFO("[CREDS] Pending persist verify failed\n");
        wipePendingNamespace();
        return SavePendingResult::PersistFailed;
    }

    LOG_INFO("[CREDS] Pending saved rotation %.8s…\n", rotationId);
    return SavePendingResult::Saved;
}

bool MqttCredStore::hasValidPending() {
    char rid[33] = {};
    char pass[129] = {};
    return readPendingRaw(rid, sizeof(rid), pass, sizeof(pass), nullptr);
}

bool MqttCredStore::pendingMatches(const char* rotationId) {
    if (!rotationId || strlen(rotationId) != 32) return false;
    char rid[33] = {};
    char pass[129] = {};
    if (!readPendingRaw(rid, sizeof(rid), pass, sizeof(pass), nullptr)) return false;
    for (size_t i = 0; i < 32; i++) {
        char a = rid[i];
        char b = rotationId[i];
        if (a >= 'A' && a <= 'F') a = static_cast<char>(a - 'A' + 'a');
        if (b >= 'A' && b <= 'F') b = static_cast<char>(b - 'A' + 'a');
        if (a != b) return false;
    }
    return true;
}

bool MqttCredStore::loadPending(char* rotationIdOut, size_t rotationIdLen,
                                char* passwordOut, size_t passwordLen) {
    return readPendingRaw(rotationIdOut, rotationIdLen, passwordOut, passwordLen, nullptr);
}

bool MqttCredStore::clearPending(const char* rotationId) {
    if (!hasValidPending()) {
        wipePendingNamespace();
        return true;
    }
    if (!rotationId || !pendingMatches(rotationId)) {
        LOG_INFO("[CREDS] clearPending rejected — rotation mismatch\n");
        return false;
    }
    wipePendingNamespace();
    LOG_INFO("[CREDS] Pending cleared rotation %.8s…\n", rotationId);
    return true;
}

bool MqttCredStore::promotePending(const char* rotationId) {
    char rid[33] = {};
    char pass[129] = {};
    if (!readPendingRaw(rid, sizeof(rid), pass, sizeof(pass), nullptr)) {
        LOG_INFO("[CREDS] promotePending: no valid pending\n");
        return false;
    }
    if (!pendingMatches(rotationId)) {
        LOG_INFO("[CREDS] promotePending: rotation mismatch\n");
        return false;
    }

    MqttCredentials active = load();
    if (!active.provisioned) {
        LOG_INFO("[CREDS] promotePending: no active credentials\n");
        return false;
    }

    MqttCredentials promoted = active;
    strncpy(promoted.password, pass, sizeof(promoted.password) - 1);
    promoted.password[sizeof(promoted.password) - 1] = '\0';
    promoted.provisioned = true;
    const uint32_t newVersion = active.version + 1;

    if (!save(promoted, newVersion)) {
        LOG_INFO("[CREDS] promotePending: dual-slot save failed\n");
        return false;
    }

    wipePendingNamespace();
    LOG_INFO("[CREDS] Pending promoted to active (v%u) rotation %.8s…\n",
             newVersion, rotationId);
    return true;
}
