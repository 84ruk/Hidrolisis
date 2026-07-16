#include "MqttCredentials.h"
#include "../config.h"
#include <Preferences.h>

constexpr const char* MqttCredStore::NS_SLOT[2];
constexpr const char* MqttCredStore::NS_META;
constexpr const char* MqttCredStore::KEY_HOST;
constexpr const char* MqttCredStore::KEY_PORT;
constexpr const char* MqttCredStore::KEY_USER;
constexpr const char* MqttCredStore::KEY_PASS;
constexpr const char* MqttCredStore::KEY_VER;
constexpr const char* MqttCredStore::KEY_VALID;
constexpr const char* MqttCredStore::KEY_ACTIVE;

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
